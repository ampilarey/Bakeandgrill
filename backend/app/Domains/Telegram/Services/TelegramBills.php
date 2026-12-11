<?php

declare(strict_types=1);

namespace App\Domains\Telegram\Services;

use App\Domains\Inventory\Bills\BillReader;
use App\Domains\Inventory\Bills\BillUnreadable;
use App\Domains\Telegram\Exceptions\TelegramApiException;
use App\Domains\Telegram\Support\TelegramText;
use App\Http\Controllers\Api\PurchaseController;
use App\Http\Requests\StorePurchaseRequest;
use App\Models\PurchaseBill;
use App\Models\TelegramLink;
use App\Models\User;
use App\Support\DeferAfterResponse;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;
use Throwable;

/**
 * Supplier bills through the staff bot (owner, 2026-11-15: "Can I upload and approve
 * slip via Telegram").
 *
 * Send the bot a photo or a PDF of a bill: it is kept as a purchase_bills row like one
 * sent from Admin, read after the webhook has answered (the scheduler reads it if that
 * is cut short), and the reading comes back to the chat. BillReader::review() sorts what
 * is left to decide: a product not on file is added to the inventory at Approve (for
 * someone with `inventory.manage`), a pack with no size is defined from the bill or asked
 * for here, and only what truly needs the form (a figure hard to read, lines that do not
 * add up) sends the person to Admin. Approve makes the purchase through the one manual
 * path. Everything asks `suppliers.purchases`, on the photo and again on every button.
 */
class TelegramBills
{
    private const PERMISSION = 'suppliers.purchases';

    /** Adding a product to the inventory, as on the manual order's "Item not on the list". */
    private const ADD_ITEMS = 'inventory.manage';

    private const MIMES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

    /** Telegram lets a bot fetch files up to 20 MB; a bill is far smaller. */
    private const MAX_BYTES = 10 * 1024 * 1024;

    public function __construct(
        private readonly TelegramClient $client,
        private readonly TelegramCommands $commands,
    ) {}

    /** @param array<string, mixed> $message Telegram's message, with a photo or a document */
    public function receive(TelegramLink $link, array $message): void
    {
        $user = $link->user;
        if ($user === null || !$this->commands->can($user, self::PERMISSION)) {
            $this->commands->send($link, 'A photo here is read as a supplier\'s bill, and your account cannot enter purchases.');

            return;
        }
        $reader = app(BillReader::class);
        if (!$reader->enabled()) {
            $this->commands->send($link, 'Reading bills is not set up yet. Add a key in Admin: System → Integrations → API keys.');

            return;
        }

        // A photo comes in several sizes, the largest last; a document says what it is.
        $doc = is_array($message['document'] ?? null) ? $message['document'] : null;
        $photo = is_array($message['photo'] ?? null) ? end($message['photo']) : null;
        $fileId = (string) ($doc['file_id'] ?? $photo['file_id'] ?? '');
        $mime = $doc !== null ? (string) ($doc['mime_type'] ?? '') : 'image/jpeg';
        $size = (int) ($doc['file_size'] ?? $photo['file_size'] ?? 0);
        if ($fileId === '' || !in_array($mime, self::MIMES, true)) {
            $this->commands->send($link, 'Send the bill as a photo, or as a PDF, JPG or PNG file.');

            return;
        }
        if ($size > self::MAX_BYTES) {
            $this->commands->send($link, 'That file is over 10 MB. Send a photo of the bill instead.');

            return;
        }

        try {
            $file = $this->client->download($link->bot, $fileId);
            $bill = $reader->keep($file['bytes'], (string) ($doc['file_name'] ?? ('telegram-' . now()->format('Ymd-His') . '.jpg')), $mime, $user->id, $link->id);
        } catch (BillUnreadable $e) {
            $this->commands->send($link, TelegramText::e($e->getMessage()));

            return;
        } catch (TelegramApiException $e) {
            Log::warning('telegram: could not fetch a bill', ['error' => $e->getMessage()]);
            $this->commands->send($link, 'The file could not be fetched from Telegram. Send it again.');

            return;
        }

        // Tesseract reads in a browser, and the bot has none: the bill is kept and waits for the Admin's list.
        if ($reader->inBrowser()) {
            $this->commands->send($link, '🧾 Got the bill and kept it. Bills are set to be read by Tesseract, which runs in the Admin: open Purchasing → Orders → Bills to check and it is read there. The result comes here once it is.');

            return;
        }
        $this->commands->send($link, '🧾 Got the bill. Reading it now: the result comes here in a moment.');
        // Reading takes several seconds and Telegram waits for the webhook's answer:
        // read once the answer has gone. Cut short, the scheduler reads it within minutes.
        $id = $bill->id;
        DeferAfterResponse::run(static function () use ($id): void {
            $bill = PurchaseBill::find($id);
            if ($bill !== null) {
                \App\Support\TimeLimit::allow(180);
                app(BillReader::class)->read($bill);
            }
        }, 'telegram bill read', always: true);
    }

    /** The reading goes back to the chat the bill came from. Once per reading. */
    public function tell(PurchaseBill $bill): void
    {
        if (!in_array($bill->status, [PurchaseBill::READY, PurchaseBill::FAILED], true)) {
            return;
        }
        $link = TelegramLink::query()->with(['bot', 'user.role'])->find($bill->telegram_link_id);
        if ($link === null || !$link->isUsable()) {
            return;
        }
        try {
            [$html, $buttons] = $this->card($bill, $link->user);
            $this->client->sendMessage($link->bot, $link->chat_id, $html, $buttons);
            $bill->forceFill(['telegram_told_at' => now()])->save();
        } catch (Throwable $e) {
            // The bill is still on the list in Admin; a lost message must not fail the reading.
            Log::warning('telegram: could not send a bill reading', ['bill' => $bill->id, 'error' => $e->getMessage()]);
        }
    }

    /**
     * @return array{0: string, 1: array<int, array<int, array<string, string>>>|null}
     */
    public function card(PurchaseBill $bill, ?User $user = null): array
    {
        $reader = app(BillReader::class);
        $admin = rtrim((string) config('app.url'), '/') . '/admin/purchasing/orders?bills=1';
        $open = ['text' => 'Open in Admin', 'url' => $admin];
        $remove = ['text' => '🗑 Remove', 'callback_data' => 'pbr:' . $bill->id];
        $fix = ['text' => '✏️ Fix something', 'callback_data' => 'pbf:' . $bill->id];

        if ($bill->status === PurchaseBill::FAILED) {
            return ["🧾 <b>This bill could not be read</b>\n" . TelegramText::e((string) $bill->error) . "\n\nSend a clearer photo, or type it in Admin.", [[$open, $remove]]];
        }

        // Laid out as the manual order's form is: who, when, each line with what it puts
        // on the shelf, the total against the bill's, then Did you pay? as the buttons.
        $data = $reader->present($bill)['data'];
        $money = fn (float $v): string => 'MVR ' . number_format($v, 2);
        $qty = fn (float $v): string => rtrim(rtrim(number_format($v, 3, '.', ''), '0'), '.');
        // The price of one gram is cents and less: shown with the decimals it needs.
        $small = fn (float $v): string => 'MVR ' . ($v >= 1 || $v == 0.0 ? number_format($v, 2) : rtrim(rtrim(number_format($v, 4, '.', ''), '0'), '.'));
        $e = fn (?string $v): string => TelegramText::e((string) $v);
        $date = $data['date'] ?? null;
        $lines = [
            '🧾 <b>Purchase order from a bill</b>',
            '',
            '<b>Bought from:</b> ' . ($data['shop'] !== '' ? $e($data['shop']) : '⚠ not read'),
            '<b>Purchase date:</b> ' . ($date !== null ? \Carbon\Carbon::parse($date)->format('D j M Y') : '⚠ not read'),
        ];
        // No limit on how old a bill may be, so an old date is said out loud: most often it is a year read wrong.
        if ($date !== null && \Carbon\Carbon::parse($date)->lt(now()->subDays(\App\Domains\Inventory\Services\BackdatePolicy::OLD_AFTER_DAYS))) {
            $lines[] = '⚠ This date is ' . \Carbon\Carbon::parse($date)->diffForHumans(now(), ['syntax' => \Carbon\CarbonInterface::DIFF_ABSOLUTE, 'parts' => 1]) . ' back. If the year or month was read wrong, tap Fix something, then The date.';
        }
        if ($data['bill_no'] !== '') {
            $lines[] = '<b>Bill no.:</b> ' . $e($data['bill_no']);
        }
        $lines[] = '';
        $lines[] = '<b>Items (' . count($data['lines']) . ')</b>';
        foreach (array_slice($data['lines'], 0, 20) as $i => $line) {
            // A charge on the bill (a bag, delivery): in the total, never on the shelf.
            if (!empty($line['charge'])) {
                $lines[] = '';
                $lines[] = '<b>' . ($i + 1) . '. ' . $e($line['new_name'] !== '' ? $line['new_name'] : $line['name']) . '</b> · extra charge, not stock'
                    . (!empty($line['unsure']) ? ' · ⚠ check this line' : '');
                $lines[] = '   ' . ($line['quantity'] != 1.0 ? $qty($line['quantity']) . ' × ' . $money($line['unit_price']) . ' = ' : '') . '<b>' . $money($line['amount']) . '</b>'
                    . ($line['gst'] ? ' · 8% GST inside' : '');
                $lines[] = '   Kept in the order total. Nothing goes into your inventory.';

                continue;
            }
            $known = $line['item'] !== null;
            $own = (string) ($line['item']['unit'] ?? $line['new_unit']);
            $unit = $line['unit'] !== '' ? $line['unit'] : $own;
            $in = $reader->unitsIn($line);
            $check = $line['check'];
            $lines[] = '';
            $lines[] = '<b>' . ($i + 1) . '. ' . $e($known ? $line['item']['name'] : ($line['new_name'] !== '' ? $line['new_name'] : $line['name'])) . '</b>'
                . ($known ? '' : ' · 🆕 not in inventory') . (!empty($line['unsure']) ? ' · ⚠ check this line' : '');
            $lines[] = '   ' . $qty($line['quantity']) . ' ' . $e($unit) . ' × ' . $money($line['unit_price']) . ' = <b>' . $money($line['amount']) . '</b>'
                . ($line['gst'] ? ' · 8% GST inside' : '');
            if (($line['brand'] ?? '') !== '') {
                $lines[] = '   Brand: ' . $e($line['brand']);
            }
            // The working, so a wrong line shows at a glance: what the bill printed, and what it was taken as.
            if (!empty($line['read'])) {
                $was = $qty((float) $line['read']['quantity']) . ($line['read']['unit'] !== '' ? ' ' . $e($line['read']['unit']) : '');
                $lines[] = ($line['sized_from'] ?? '') === 'usual'
                    ? '   On the bill: ' . $was . ', taken as your usual pack'
                    : '   On the bill: ' . $was . ' × ' . $qty((float) $line['sized_each'][0]) . ' ' . $e($line['sized_each'][1]) . ' each';
            }
            if (!empty($line['pack_was'])) {
                $lines[] = '   ℹ Your pack "' . $e($line['pack_was']['name']) . '" is set to ' . $qty((float) $line['pack_was']['size']) . ' ' . $e($own)
                    . '. The bill\'s size is used. Change the pack in Inventory if it is wrong.';
            }
            // What the bill says the pack is made of: "(24X340 GM)".
            if (empty($line['sized_from']) && ($line['inner_per_unit'] ?? 0) > 0 && ($line['each_size'] ?? 0) > 0) {
                $each = $qty((float) $line['each_size']) . ' ' . $e($line['each_unit']);
                $lines[] = $line['inner_per_unit'] > 1
                    ? '   On the bill: 1 ' . $e($unit) . ' = ' . $qty((float) $line['inner_per_unit']) . ' packs of ' . $each
                    : '   On the bill: each is ' . $each;
            }
            if ($in === null && $reader->asksInner($line)) {
                $lines[] = '   Pack: how many ' . $e($own) . ' in one ' . $e($reader->innerLabel($line)) . ' is not known yet';
            } elseif ($in === null) {
                $lines[] = '   Pack: how many ' . $e($own) . ' in one ' . $e($unit) . ' is not known yet';
            } elseif ($check['how'] === 'converted') {
                // A weight or a volume: said in the item's own unit, as it will be recorded.
                $lines[] = '   Goes in as <b>' . $qty((float) $check['quantity']) . ' ' . $e($own) . '</b> at ' . $small((float) $check['unit_cost']) . ' a ' . $e($own)
                    . ($check['last_cost'] !== null && $check['price_off'] === null ? ' (last time ' . $small((float) $check['last_cost']) . ')' : '');
            } elseif ($in != 1.0) {
                $units = $line['quantity'] * $in;
                $lines[] = '   Pack: 1 ' . $e($unit) . ' = ' . $qty($in) . ' ' . $e($own) . ', so ' . $qty($units) . ' ' . $e($own)
                    . ' at ' . $small($units > 0 ? $line['amount'] / $units : 0) . ' each';
            }
            if ($check['price_off'] !== null) {
                $lines[] = '   ⚠ Last time it cost ' . $small((float) $check['last_cost']) . ' a ' . $e($own) . ': this is about '
                    . $qty((float) $check['times']) . ' times ' . ($check['price_off'] === 'high' ? 'more' : 'less') . '. Check the quantity and the unit.';
            }
            if (mb_strtolower($line['name']) !== mb_strtolower((string) ($line['item']['name'] ?? ''))) {
                $lines[] = '   <i>On the bill: ' . $e(mb_strimwidth($line['name'], 0, 80, '…')) . '</i>'
                    . (!empty($line['other_name']) ? ', another name of ' . $e($line['item']['name']) : '');
            }
        }
        if (count($data['lines']) > 20) {
            $lines[] = '';
            $lines[] = '… and ' . (count($data['lines']) - 20) . ' more lines. Open it in Admin to see them all.';
        }
        $lines[] = '';
        $lines[] = '<b>Order total: ' . $money($data['lines_total']) . '</b>';
        if ($data['total'] > 0) {
            $lines[] = abs($data['total'] - $data['lines_total']) <= 0.05
                ? '✓ The same as the bill\'s total.'
                : '⚠ The bill\'s total is ' . $money($data['total']) . '.';
        }
        if ($data['gst_total'] > 0) {
            $lines[] = 'GST on the bill: ' . $money($data['gst_total']);
        }
        $seen = $data['seen_before'] ?? null;
        $seenWords = null;
        if ($seen !== null) {
            $what = $seen['purchase_number'] !== null
                ? 'purchase order ' . $e($seen['purchase_number']) . ' (' . $e((string) $seen['shop']) . ', ' . \Carbon\Carbon::parse($seen['purchase_date'])->format('j M Y') . ', ' . $money((float) $seen['total']) . ')'
                : 'another bill waiting on your list (' . $e((string) $seen['shop']) . ', ' . $money((float) $seen['total']) . ')';
            $seenWords = match ($seen['why']) {
                'number' => '⚠ <b>This may already be entered.</b> The same bill number is on ' . $what . '.',
                'same' => '⚠ <b>This may already be entered.</b> The same date and the same item amounts are on ' . $what . '.',
                default => '⚠ <b>This may be the same bill sent twice.</b> The same date and item amounts are on ' . $what . '.',
            };
            $lines[] = $seenWords;
        }
        if ($data['note'] !== '') {
            $lines[] = '<i>' . $e($data['note']) . '</i>';
        }

        $review = $reader->review($bill, $user !== null && $this->commands->can($user, self::ADD_ITEMS));
        if ($review['blocking'] !== []) {
            $lines[] = '';
            $lines[] = '<b>Before this can be approved:</b>';
            foreach ($review['blocking'] as $reason) {
                $lines[] = '• ' . TelegramText::e($reason);
            }
            $lines[] = 'Fix it here, or open it in Admin.';
            // Lines and total disagree: one tap says which is right, nothing to type.
            $off = $data['total'] > 0 && abs($data['total'] - $data['lines_total']) > 0.05;
            if ($off) {
                $lines[] = '';
                $lines[] = 'If you paid <b>' . $money($data['total']) . '</b>, tap that: the difference (GST, a service charge) is shared over the items. If the items are right as shown, tap the other.';
            }

            return [implode("\n", $lines), [
                ...($off ? [
                    [['text' => 'I paid ' . $money($data['total']) . ': fit the items', 'callback_data' => 'pbt:' . $bill->id . '.0.total']],
                    [['text' => 'The items are right: ' . $money($data['lines_total']), 'callback_data' => 'pbt:' . $bill->id . '.0.lines']],
                ] : []),
                [$fix], [$open, $remove],
            ]];
        }

        // Maybe entered already: a person looks before anything else is asked.
        if ($review['same_bill'] !== []) {
            $lines[] = '';
            $lines[] = 'Check before you go on. If it is the same bill, tap Remove: nothing is entered from this one. If it is really another bill, say so.';

            return [implode("\n", $lines), [
                [$remove],
                [['text' => 'It is a different bill', 'callback_data' => 'pbd:' . $bill->id]],
                [$open],
            ]];
        }

        // What the bot settles itself, said before it is done.
        $unitOf = fn (array $line): string => (string) ($line['item']['unit'] ?? $line['new_unit']);
        $nameOf = fn (array $line): string => (string) ($line['item']['name'] ?? $line['new_name']);
        $adds = [];
        // A new product's own unit is the person's to say, one at a time (owner, 2026-11-30).
        // One item at a time, in the card's order (owner, 2026-11-30): item 1's question before item 2's.
        $unitFirst = $review['ask_units'] !== [] && ($review['ask_packs'] === [] || $review['ask_units'][0] < $review['ask_packs'][0]);
        // The bill said what each new item is: one yes for all of them, not a question an item (owner, 2026-12-04).
        $suggested = array_values(array_filter($review['ask_units'], fn (int $i) => trim((string) $data['lines'][$i]['new_unit']) !== ''));
        if ($unitFirst && $suggested !== [] && empty($data['units_by_hand'])) {
            $lines[] = '';
            $lines[] = '👇 <b>' . (count($suggested) === 1 ? '1 item is new' : count($suggested) . ' items are new') . '.</b> From the bill, ' . (count($suggested) === 1 ? 'it' : 'they') . ' will be counted on the shelf like this:';
            foreach ($suggested as $i) {
                $line = $data['lines'][$i];
                $in = $reader->unitsIn($line);
                $lines[] = '• ' . ($i + 1) . '. ' . TelegramText::e($line['new_name']) . ': <b>' . TelegramText::e($line['new_unit']) . '</b>'
                    . ($in !== null && $in != 1.0 && $line['unit'] !== '' ? ' (1 ' . TelegramText::e($line['unit']) . ' = ' . $qty($in) . ' ' . TelegramText::e($line['new_unit']) . ')' : '');
            }
            $lines[] = 'Every later bill for them is turned into these units. If you already have one under another name, tap Fix something, then that item, then It is another item.';

            return [implode("\n", $lines), [
                [['text' => '✓ Yes, that is right', 'callback_data' => 'pby:' . $bill->id]],
                [['text' => 'Let me pick the units', 'callback_data' => 'pbw:' . $bill->id]],
                [$fix],
                [$open, $remove],
            ]];
        }
        if ($unitFirst) {
            $i = $review['ask_units'][0];
            $line = $data['lines'][$i];
            $lines[] = '';
            $lines[] = '👇 <b>The buttons below are for item ' . ($i + 1) . ', ' . TelegramText::e($line['new_name']) . '.</b> It is new. What will you count it in on the shelf? '
                . 'Every later bill for it is turned into this unit.'
                . ($line['new_unit'] !== '' ? ' The bill suggests ' . TelegramText::e($line['new_unit']) . '.' : '')
                . ' If you already have it under another name, tap Fix something, then this item, then It is another item.';
            $units = BillReader::NEW_UNITS;
            if ($line['new_unit'] !== '' && !in_array($line['new_unit'], $units, true) && strlen($line['new_unit']) <= 20) {
                $units[] = $line['new_unit'];
            }
            $rows = array_chunk(array_map(fn (string $u) => ['text' => ($i + 1) . ': ' . $u, 'callback_data' => 'pbu:' . $bill->id . '.' . $i . '.' . $u], $units), 4);

            return [implode("\n", $lines), [...$rows, [$fix], [$open, $remove]]];
        }
        foreach ($review['new_items'] as $i) {
            $line = $data['lines'][$i];
            $adds[] = '• New item in your inventory: <b>' . TelegramText::e($line['new_name']) . '</b>, counted in ' . TelegramText::e($line['new_unit']);
        }
        foreach ($review['new_packs'] as $i) {
            $line = $data['lines'][$i];
            $adds[] = '• 1 ' . TelegramText::e($line['unit']) . ' of ' . TelegramText::e($nameOf($line)) . ' = ' . $qty((float) $reader->unitsIn($line)) . ' ' . TelegramText::e($unitOf($line));
        }

        // A pack whose size the bill does not give: asked for, one at a time.
        if ($review['ask_packs'] !== []) {
            $i = $review['ask_packs'][0];
            $line = $data['lines'][$i];
            $lines[] = '';
            // The bill spelt the pack out: only what one inner pack holds is asked, and the rest is worked out.
            $one = $reader->asksInner($line) ? $reader->innerLabel($line) : $line['unit'];
            $lines[] = '👇 <b>Item ' . ($i + 1) . ', ' . TelegramText::e($nameOf($line)) . '.</b> Before this can be approved: how many ' . TelegramText::e($unitOf($line)) . ' are in one <b>' . TelegramText::e($one) . '</b> of ' . TelegramText::e($nameOf($line)) . '?'
                . ($reader->asksInner($line) && $line['inner_per_unit'] > 1
                    ? ' The ' . TelegramText::e($line['unit']) . ' of ' . $qty((float) $line['inner_per_unit']) . ' is worked out from it, and both are remembered.'
                    : '');
            // By weight on the bill, by volume on the shelf: a kilo of a liquid is about a litre, offered as one tap.
            $guess = $reader->liquidGuess($line);
            $rows = [];
            // Often one inner pack is one of them (a 200 ml carton is one piece): a tap, never assumed.
            if ($guess === null && $reader->asksInner($line)) {
                $rows[] = [['text' => 'One ' . $one . ' is 1 ' . $unitOf($line), 'callback_data' => 'pbo:' . $bill->id . '.' . $i]];
            }
            if ($guess !== null) {
                $lines[] = 'For a liquid like water, vinegar or juice, ' . $qty((float) $line['each_size']) . ' ' . TelegramText::e($line['each_unit']) . ' is about ' . $qty($guess) . ' ' . TelegramText::e($unitOf($line)) . '.';
                $rows[] = [['text' => 'It is ' . $qty($guess) . ' ' . $unitOf($line), 'callback_data' => 'pbv:' . $bill->id . '.' . $i]];
            }

            return [implode("\n", $lines), [
                ...$rows,
                [['text' => ($rows !== [] ? 'Another number' : 'Say how many in one ' . $one), 'callback_data' => 'pbs:' . $bill->id . '.' . $i]],
                [$fix],
                [$open, $remove],
            ]];
        }

        // The bill's own size against the item's pack of that name (owner, 2026-12-09: a 10 kg bag went in as 9000 g).
        if (($review['size_off'] ?? []) !== []) {
            $i = $review['size_off'][0];
            $line = $data['lines'][$i];
            $own = (string) ($line['item']['unit'] ?? $line['new_unit']);
            [$count, $unit] = $reader->stated($line);
            $num = fn (float $v): string => rtrim(rtrim(number_format($v, 3, '.', ''), '0'), '.');
            $billSays = $num($count) . ' ' . $unit;
            $packSays = $num((float) $reader->unitsIn($line)) . ' ' . $own;
            $lines[] = '';
            $lines[] = '⚠ <b>Item ' . ($i + 1) . ', ' . TelegramText::e($nameOf($line)) . ':</b> the bill says one '
                . TelegramText::e($line['unit']) . ' is <b>' . TelegramText::e($billSays) . '</b>, but your pack "' . TelegramText::e($line['unit'])
                . '" is set to <b>' . TelegramText::e($packSays) . '</b>. Which is right?';

            return [implode("\n", $lines), [
                [['text' => ($i + 1) . ': the bill, ' . $billSays, 'callback_data' => 'pbz:' . $bill->id . '.' . $i . '.bill']],
                [['text' => ($i + 1) . ': my pack, ' . $packSays, 'callback_data' => 'pbz:' . $bill->id . '.' . $i . '.keep']],
                [$fix],
                [$open, $remove],
            ]];
        }

        // A price far from the last purchase is most often a unit read wrong: a person looks first.
        if ($review['price_off'] !== []) {
            $lines[] = '';
            $lines[] = '<b>Check the prices marked ⚠ first</b> (line ' . implode(', ', array_map(fn (int $i) => $i + 1, $review['price_off'])) . '). '
                . 'If the quantity or the unit is wrong, tap Fix something and then the item. If they are right, say so.';

            // A bare number far off the last price is most often one pack, not one ml: its packs, a tap each.
            $packRows = [];
            $first = $review['price_off'][0];
            $offLine = $data['lines'][$first];
            if (($offLine['unit'] ?? '') === '' && !empty($offLine['item'])) {
                foreach ($reader->unitChoices($offLine) as $k => $choice) {
                    if (str_contains($choice['label'], '(') && count($packRows) < 3) {
                        $packRows[] = [['text' => ($first + 1) . ': each is ' . mb_strimwidth($choice['label'], 0, 34, '…'), 'callback_data' => "pbq:{$bill->id}.{$first}.{$k}"]];
                    }
                }
            }

            return [implode("\n", $lines), [
                ...$packRows,
                [$fix],
                [['text' => 'The prices are right', 'callback_data' => 'pbk:' . $bill->id]],
                [$open, $remove],
            ]];
        }

        $lines[] = '';
        if ($adds !== []) {
            $lines[] = '<b>Approving also sets up:</b>';
            array_push($lines, ...$adds);
            $lines[] = '';
        }
        $lines[] = '<b>Did you pay?</b> Check the shop, each item, its quantity and unit against the bill, then choose. '
            . (($data['approve_as'] ?? 'received') === 'draft'
                ? 'Approving saves the purchase order as a draft: the stock goes in when it is received in Admin.'
                : 'Approving makes the purchase order as received, so the stock goes in.');
        $word = $adds !== [] ? '✅ Add and approve' : '✅ Approve';

        return [implode("\n", $lines), [
            [['text' => $word . ': paid in cash', 'callback_data' => 'pba:' . $bill->id]],
            [['text' => $word . ': not paid yet', 'callback_data' => 'pbn:' . $bill->id]],
            [$fix],
            [$open, $remove],
        ]];
    }

    /**
     * Fix something, step 1: what is wrong, as buttons (owner, 2026-11-30: "Still confused. Can't you make
     * it more easy. One item at a time").
     *
     * @return array{0: string, 1: array<int, array<int, array<string, string>>>}
     */
    private function fixMenu(PurchaseBill $bill): array
    {
        $id = $bill->id;
        $rows = [[
            ['text' => 'The shop', 'callback_data' => "pbm:{$id}.0.shop"],
            ['text' => 'The date', 'callback_data' => "pbm:{$id}.0.date"],
            ['text' => 'The bill no.', 'callback_data' => "pbm:{$id}.0.bill"],
        ], [
            ['text' => 'The bill\'s total', 'callback_data' => "pbm:{$id}.0.total"],
        ]];
        foreach (array_slice(app(BillReader::class)->present($bill)['data']['lines'], 0, 20) as $i => $line) {
            $rows[] = [['text' => ($i + 1) . '. ' . mb_strimwidth((string) ($line['item']['name'] ?? $line['new_name']), 0, 40, '…'), 'callback_data' => "pbi:{$id}.{$i}"]];
        }

        return ['✏️ <b>What is wrong?</b> Tap it.', $rows];
    }

    /**
     * The bill's date by taps: the last days first, since most bills are days old, then year, month and day.
     * Never a day that has not come yet.
     *
     * @return array{0: string, 1: array<int, array<int, array<string, string>>>}
     */
    private function datePicker(PurchaseBill $bill, string $step): array
    {
        $id = $bill->id;
        $today = now()->startOfDay();
        $b = fn (string $text, string $value): array => ['text' => $text, 'callback_data' => "pbc:{$id}.0.{$value}"];
        $back = fn (string $value): array => ['text' => '‹ Back', 'callback_data' => $value === '' ? "pbm:{$id}.0.date" : "pbc:{$id}.0.{$value}"];

        if (preg_match('/^m(\d{4})-(\d{2})$/', $step, $m)) {
            $month = Carbon::create((int) $m[1], (int) $m[2], 1)->startOfDay();
            $last = $month->isSameMonth($today) ? $today->day : $month->daysInMonth;
            $days = array_map(fn (int $d) => $b((string) $d, 'd' . $month->copy()->day($d)->format('Y-m-d')), range(1, $last));

            return ['📅 <b>' . $month->format('F Y') . '</b>: which day?', [...array_chunk($days, 7), [$back('y' . $m[1])]]];
        }
        if (preg_match('/^y(\d{4})$/', $step, $m)) {
            $last = (int) $m[1] === $today->year ? $today->month : 12;
            $months = array_map(fn (int $n) => $b(Carbon::create((int) $m[1], $n, 1)->format('M'), sprintf('m%s-%02d', $m[1], $n)), range(1, $last));

            return ['📅 <b>' . $m[1] . '</b>: which month?', [...array_chunk($months, 4), [$back('y')]]];
        }
        if ($step === 'y') {
            return ['📅 Which year?', [
                array_map(fn (int $y) => $b((string) $y, 'y' . $y), [$today->year, $today->year - 1, $today->year - 2]),
                [$back('')],
            ]];
        }

        $recent = [];
        foreach (range(0, 7) as $ago) {
            $day = $today->copy()->subDays($ago);
            $recent[] = $b(match ($ago) {
                0 => 'Today', 1 => 'Yesterday', default => $day->format('D j M')
            }, 'd' . $day->format('Y-m-d'));
        }
        $now = $bill->data['date'] ?? null;

        return ['📅 <b>The bill\'s date.</b> Tap the day.' . ($now ? ' Now it is ' . Carbon::parse($now)->format('D j M Y') . '.' : ''), [
            ...array_chunk($recent, 2),
            [$b('This month', 'm' . $today->format('Y-m')), $b('Last month', 'm' . $today->copy()->subMonthNoOverflow()->format('Y-m'))],
            [$b('Another month or year', 'y')],
        ]];
    }

    /**
     * Fix something, step 2: what about this item.
     *
     * @return array{0: string, 1: array<int, array<int, array<string, string>>>}
     */
    private function fixItem(PurchaseBill $bill, int $i, array $line): array
    {
        $reader = app(BillReader::class);
        $id = $bill->id;
        $inner = $reader->asksInner($line);
        $b = fn (string $text, string $field): array => ['text' => $text, 'callback_data' => "pbm:{$id}.{$i}.{$field}"];
        if (!empty($line['charge'])) {
            return ['✏️ <b>' . ($i + 1) . '. ' . TelegramText::e((string) $line['new_name']) . '</b> is read as a charge, not stock: it stays in the total and nothing goes into your inventory. What is wrong? Tap it.', [
                ...(!empty($line['unsure']) ? [[$b('✓ It is right as read', 'ok')]] : []),
                [$b('It is stock: I keep it', 'stock')],
                [$b('Price of one', 'price'), $b('Quantity', 'qty')],
                [$b('🗑 Take this item off', 'remove'), ['text' => '‹ Back', 'callback_data' => "pbf:{$id}"]],
            ]];
        }
        $stated = $reader->stated($line);
        $rows = [];
        if ($stated !== null && ($line['sized_from'] ?? '') !== 'bill') {
            $rows[] = [$b('As the bill says: ' . rtrim(rtrim(number_format($stated[0], 3, '.', ''), '0'), '.') . ' ' . $stated[1] . ' each', 'stated')];
        }
        if (!empty($line['pack_was'])) {
            $rows[] = [['text' => 'Use my pack: ' . mb_strimwidth((string) $line['pack_was']['name'], 0, 30, '…'), 'callback_data' => "pbz:{$id}.{$i}.keep"]];
        }
        $rows = [
            ...$rows,
            [$b('It is another item', 'item'), $b('Quantity', 'qty')],
            [$b('Unit', 'unit'), $b('Price of one', 'price')],
            [$b($inner ? 'How many in one ' . $reader->innerLabel($line) : 'How many in one pack', $inner ? 'each' : 'pack')],
        ];
        if (!empty($line['unsure'])) {
            $rows[] = [$b('✓ It is right as read', 'ok')];
        }
        // A bag the shop charged for, delivery, a fee: paid for, not kept.
        $rows[] = [$b('It is a charge, not stock', 'charge')];
        $rows[] = [$b('🗑 Take this item off', 'remove'), ['text' => '‹ Back', 'callback_data' => "pbf:{$id}"]];

        return ['✏️ <b>' . ($i + 1) . '. ' . TelegramText::e((string) ($line['item']['name'] ?? $line['new_name'])) . '</b>: what is wrong? Tap it.', $rows];
    }

    public function tap(TelegramLink $link, User $user, string $callbackId, int $messageId, string $action, string $arg): void
    {
        $parts = array_pad(explode('.', $arg, 3), 3, '');
        [$billId, $lineNo] = [(int) $parts[0], (int) $parts[1]];
        $bot = $link->bot;
        if (!$this->commands->can($user, self::PERMISSION)) {
            $this->client->answerCallback($bot, $callbackId, 'Your account cannot enter purchases.', true);

            return;
        }
        $bill = PurchaseBill::query()->find($billId);
        if ($bill === null || !in_array($bill->status, PurchaseBill::WAITING, true)) {
            $this->client->answerCallback($bot, $callbackId, $bill?->status === PurchaseBill::DONE ? 'This bill was already entered.' : 'This bill is no longer on the list.', true);

            return;
        }

        if ($action === 'pbr') {
            Storage::disk('local')->delete($bill->file_path);
            $bill->delete();
            $this->client->answerCallback($bot, $callbackId, 'Removed.');
            $this->client->editMessage($bot, $link->chat_id, $messageId, '🗑 Bill removed. Nothing was entered from it.');

            return;
        }

        $reader = app(BillReader::class);
        $mayAdd = $this->commands->can($user, self::ADD_ITEMS);

        if ($action === 'pbf') {
            if ($bill->status !== PurchaseBill::READY) {
                $this->client->answerCallback($bot, $callbackId, 'This bill was not read: send a clearer photo.', true);

                return;
            }
            $this->client->answerCallback($bot, $callbackId);
            // Rows typed the long way ("2 qty 5") are still taken, for those who know them.
            $this->commands->awaitReply($link, ['action' => 'bill_fix', 'bill' => $bill->id]);
            [$html, $buttons] = $this->fixMenu($bill);
            $this->client->sendMessage($bot, $link->chat_id, $html, $buttons);

            return;
        }

        // Fix, step 2: one item's parts as buttons.
        if ($action === 'pbi') {
            $line = $reader->present($bill)['data']['lines'][$lineNo] ?? null;
            if ($line === null) {
                $this->client->answerCallback($bot, $callbackId, 'That item is no longer on the bill.', true);

                return;
            }
            $this->client->answerCallback($bot, $callbackId);
            [$html, $buttons] = $this->fixItem($bill, $lineNo, $line);
            $this->client->editMessage($bot, $link->chat_id, $messageId, $html, $buttons);

            return;
        }

        if ($action === 'pbz' || $action === 'pbq') {
            $line = $reader->present($bill)['data']['lines'][$lineNo] ?? null;
            if ($line === null) {
                $this->client->answerCallback($bot, $callbackId, 'That item is no longer on the bill.', true);

                return;
            }
            if ($action === 'pbz') {
                $parts[2] === 'bill' ? $reader->useStated($bill, $lineNo) : $reader->keepPack($bill, $lineNo);
                $this->client->answerCallback($bot, $callbackId, 'Noted.');
                [$html, $buttons] = $this->card($bill->refresh(), $user);
                $this->client->editMessage($bot, $link->chat_id, $messageId, $html, $buttons);

                return;
            }
            $choice = $reader->unitChoices($line)[(int) $parts[2]] ?? null;
            if ($choice === null) {
                $this->client->answerCallback($bot, $callbackId, 'That unit is no longer offered.', true);

                return;
            }
            app(\App\Domains\Inventory\Bills\BillFix::class)->apply($bill, ($lineNo + 1) . ' unit ' . $choice['value']);
            $this->client->answerCallback($bot, $callbackId, 'Unit set.');
            $this->client->editMessage($bot, $link->chat_id, $messageId, '✓ Item ' . ($lineNo + 1) . ' is counted in ' . TelegramText::e($choice['label']) . '.');
            [$html, $buttons] = $this->card($bill->refresh(), $user);
            $this->client->sendMessage($bot, $link->chat_id, $html, $buttons);

            return;
        }

        // The date is picked, never typed (owner, 2026-12-06: "cant u add to pick year, month, day instead of writing").
        if ($action === 'pbc' || ($action === 'pbm' && $parts[2] === 'date')) {
            $pick = $action === 'pbc' ? $parts[2] : '';
            if (preg_match('/^d(\d{4}-\d{2}-\d{2})$/', $pick, $m)) {
                $set = app(\App\Domains\Inventory\Bills\BillFix::class)->apply($bill, 'date ' . $m[1])['done'] > 0;
                $this->client->answerCallback($bot, $callbackId, $set ? 'Date set.' : 'That date cannot be used.', !$set);
                if ($set) {
                    $this->client->editMessage($bot, $link->chat_id, $messageId, '✓ The date is ' . Carbon::parse($m[1])->format('D j M Y') . '.');
                    [$html, $buttons] = $this->card($bill->refresh(), $user);
                    $this->client->sendMessage($bot, $link->chat_id, $html, $buttons);
                }

                return;
            }
            $this->client->answerCallback($bot, $callbackId);
            [$html, $buttons] = $this->datePicker($bill, $pick);
            $this->client->editMessage($bot, $link->chat_id, $messageId, $html, $buttons);

            return;
        }

        // Fix, step 3: the one thing to change. Removed or right-as-read at once; anything else is asked for.
        if ($action === 'pbm') {
            $field = $parts[2];
            $line = $reader->present($bill)['data']['lines'][$lineNo] ?? null;
            $n = $lineNo + 1;
            if (!in_array($field, ['shop', 'date', 'bill', 'total'], true) && $line === null) {
                $this->client->answerCallback($bot, $callbackId, 'That item is no longer on the bill.', true);

                return;
            }
            if ($field === 'stated') {
                $done = $reader->useStated($bill, $lineNo);
                $this->client->answerCallback($bot, $callbackId, $done ? 'Done.' : 'The bill gives no size for it.', !$done);
                if ($done) {
                    $this->client->editMessage($bot, $link->chat_id, $messageId, '✓ Item ' . $n . ' goes in as the bill says.');
                    [$html, $buttons] = $this->card($bill->refresh(), $user);
                    $this->client->sendMessage($bot, $link->chat_id, $html, $buttons);
                }

                return;
            }
            if ($field === 'unit') {
                $rows = [];
                foreach ($reader->unitChoices($line) as $k => $choice) {
                    $rows[] = ['text' => mb_strimwidth($choice['label'], 0, 40, '…'), 'callback_data' => "pbq:{$bill->id}.{$lineNo}.{$k}"];
                }
                $rows = array_chunk($rows, 2);
                $rows[] = [['text' => 'Another unit: type it', 'callback_data' => "pbm:{$bill->id}.{$lineNo}.unitx"], ['text' => '‹ Back', 'callback_data' => "pbi:{$bill->id}.{$lineNo}"]];
                $this->client->answerCallback($bot, $callbackId);
                $this->client->editMessage($bot, $link->chat_id, $messageId, '✏️ ' . TelegramText::e((string) ($line['item']['name'] ?? $line['new_name']))
                    . ': which unit is the quantity (' . rtrim(rtrim(number_format((float) $line['quantity'], 3, '.', ''), '0'), '.') . ') in? Tap it.', $rows);

                return;
            }
            if (in_array($field, ['remove', 'ok', 'charge', 'stock'], true)) {
                app(\App\Domains\Inventory\Bills\BillFix::class)->apply($bill, $n . ' ' . $field);
                $this->client->answerCallback($bot, $callbackId, $field === 'remove' ? 'Taken off.' : 'Noted.');
                $this->client->editMessage($bot, $link->chat_id, $messageId, match ($field) {
                    'remove' => '🗑 Item ' . $n . ' taken off the bill.',
                    'charge' => '✓ Item ' . $n . ' is a charge, not stock. It stays in the total.',
                    'stock' => '✓ Item ' . $n . ' is stock.',
                    default => '✓ Item ' . $n . ' is right as read.',
                });
                [$html, $buttons] = $this->card($bill->refresh(), $user);
                $this->client->sendMessage($bot, $link->chat_id, $html, $buttons);

                return;
            }
            $name = $line === null ? '' : TelegramText::e((string) ($line['item']['name'] ?? $line['new_name']));
            $own = $line === null ? '' : TelegramText::e((string) ($line['item']['unit'] ?? $line['new_unit']));
            $num = fn (float $v): string => rtrim(rtrim(number_format($v, 3, '.', ''), '0'), '.');
            [$prefix, $ask] = match ($field) {
                'shop' => ['shop ', 'Type the shop\'s right name.'],
                'date' => ['date ', 'Type the right date, like 2026-11-29.'],
                'bill' => ['bill ', 'Type the right bill number.'],
                'total' => ['total ', 'Type the bill\'s right total, like 105.00. Now it is ' . number_format((float) ($bill->data['total'] ?? 0), 2) . '.'],
                'item' => [$n . ' item ', 'Which item of yours is line ' . $n . ' (' . $name . ')? Type its name as it is in your inventory. For a new item, type <b>new</b> and then its name.'],
                'qty' => [$n . ' qty ', $name . ': type the right quantity. Now it is ' . $num((float) $line['quantity']) . '.'],
                'unitx' => [$n . ' unit ', $name . ': type the unit it was bought in, like kg, g, ctn, bottle, packet.'],
                'price' => [$n . ' price ', $name . ': type the right price of one. Now it is ' . number_format((float) $line['unit_price'], 2) . '.'],
                'each' => [$n . ' each ', $name . ': how many ' . $own . ' are in one ' . TelegramText::e($reader->innerLabel($line)) . '? Type just the number, like 10.'],
                default => [$n . ' pack ', $name . ': how many ' . $own . ' are in one ' . TelegramText::e($line['unit'] !== '' ? $line['unit'] : 'pack') . '? Type just the number, like 24.'],
            };
            $this->client->answerCallback($bot, $callbackId);
            $this->commands->awaitReply($link, ['action' => 'bill_fix', 'bill' => $bill->id, 'prefix' => $prefix]);
            $this->client->editMessage($bot, $link->chat_id, $messageId, '✏️ ' . $ask);

            return;
        }

        if (in_array($action, ['pbu', 'pbk', 'pbv', 'pbd', 'pby', 'pbw', 'pbo', 'pbt'], true)) {
            if ($action === 'pbt') {
                if (!$reader->settleTotal($bill, ($parts[2] ?? '') === 'lines' ? 'lines' : 'total')) {
                    $this->client->answerCallback($bot, $callbackId, 'The items and the total already agree.', true);

                    return;
                }
            } elseif ($action === 'pbd') {
                $reader->differentBill($bill);
            } elseif ($action === 'pby') {
                $reader->acceptNewUnits($bill);
            } elseif ($action === 'pbw') {
                $reader->unitsByHand($bill);
            } elseif ($action === 'pbo') {
                if (!$reader->asksInner($reader->present($bill)['data']['lines'][$lineNo] ?? ['unit' => ''])) {
                    $this->client->answerCallback($bot, $callbackId, 'That item is no longer waiting for this.', true);

                    return;
                }
                $reader->setEachHolds($bill, $lineNo, 1.0);
            } elseif ($action === 'pbv') {
                // The offered size (a kilo of a liquid as a litre), worked out again here, never taken from the button.
                $guess = $reader->liquidGuess($reader->present($bill)['data']['lines'][$lineNo] ?? []);
                if ($guess === null) {
                    $this->client->answerCallback($bot, $callbackId, 'That item is no longer waiting for this.', true);

                    return;
                }
                $reader->setEachHolds($bill, $lineNo, $guess);
            } elseif ($action === 'pbu') {
                $reader->setNewUnit($bill, $lineNo, $parts[2]);
            } else {
                $reader->pricesChecked($bill);
            }
            $this->client->answerCallback($bot, $callbackId, $action === 'pbu' ? 'Counted in ' . $parts[2] . '.' : 'Noted.');
            [$html, $buttons] = $this->card($bill->refresh(), $user);
            $this->client->editMessage($bot, $link->chat_id, $messageId, $html, $buttons);

            return;
        }

        if ($action === 'pbs') {
            $line = $reader->present($bill)['data']['lines'][$lineNo] ?? null;
            if ($line === null) {
                $this->client->answerCallback($bot, $callbackId, 'That line is no longer on the bill.', true);

                return;
            }
            $this->client->answerCallback($bot, $callbackId);
            $inner = $reader->asksInner($line);
            $this->commands->awaitReply($link, ['action' => 'bill_pack', 'bill' => $bill->id, 'line' => $lineNo, 'inner' => $inner]);
            $this->commands->send($link, 'How many ' . TelegramText::e((string) ($line['item']['unit'] ?? $line['new_unit'])) . ' are in one ' . TelegramText::e($inner ? $reader->innerLabel($line) : $line['unit']) . '? Send just the number, like ' . ($inner ? '10' : '24') . '.');

            return;
        }

        // Asked again at the press: an item may have been switched off since the card was sent.
        $review = $reader->review($bill, $mayAdd);
        if ($review['blocking'] !== [] || $review['ask_packs'] !== [] || $review['ask_units'] !== [] || $review['price_off'] !== [] || $review['same_bill'] !== [] || ($review['size_off'] ?? []) !== []) {
            $this->client->answerCallback($bot, $callbackId, match (true) {
                $review['blocking'] !== [] => 'Not yet: ' . $review['blocking'][0],
                $review['same_bill'] !== [] => 'This may already be entered. Check the card first.',
                $review['ask_units'] !== [] => 'Say what the new item is counted in first.',
                $review['ask_packs'] !== [] => 'Say how many are in one pack first.',
                ($review['size_off'] ?? []) !== [] => 'Say which size is right first.',
                default => 'Check the prices marked on the card first.',
            }, true);

            return;
        }
        // New products and packs first, then the bill is like any other.
        $reader->settle($bill, $review);
        $bill->refresh();
        if (!$reader->ready($reader->review($bill, $mayAdd))) {
            $this->client->answerCallback($bot, $callbackId, 'This one needs checking in Admin.', true);

            return;
        }

        try {
            $payload = Validator::make($reader->purchasePayload($bill, $action === 'pba'), (new StorePurchaseRequest)->rules(), (new StorePurchaseRequest)->messages())->validate();
            $purchase = app(PurchaseController::class)->createManual($payload, $this->commands->requestAs($user));
        } catch (ValidationException $e) {
            $this->client->answerCallback($bot, $callbackId, mb_substr((string) collect($e->errors())->flatten()->first(), 0, 180) . ' Open it in Admin.', true);

            return;
        }

        $this->client->answerCallback($bot, $callbackId, 'Purchase order made.');
        $draft = $purchase->status !== 'received';
        $this->client->editMessage($bot, $link->chat_id, $messageId, sprintf(
            $draft
                ? "📝 <b>Purchase order %s saved as a draft</b>\n%s · MVR %s · %s\nNo stock has moved. Open Purchasing → Orders in Admin to look it over and receive it. The bill is kept with the order as its receipt."
                : "✅ <b>Purchase order %s made and received</b>\n%s · MVR %s · %s\nThe stock is in, and the bill is kept with the order as its receipt.",
            TelegramText::e((string) $purchase->purchase_number),
            TelegramText::e((string) ($purchase->supplier?->name ?? $purchase->supplier_name_text ?? '')),
            number_format((float) $purchase->total, 2),
            $action === 'pba' ? 'paid in cash' : 'not paid yet',
        ));
    }

    /**
     * The number typed after "Say how many in one …": kept on the bill, and the card
     * comes again, now with Approve (or the next pack to ask about).
     *
     * @param array<string, mixed> $await
     */
    public function answerAwait(TelegramLink $link, User $user, array $await, string $text): bool
    {
        if (!in_array($await['action'] ?? '', ['bill_pack', 'bill_fix'], true)) {
            return false;
        }
        $bill = PurchaseBill::query()->whereIn('status', PurchaseBill::WAITING)->find((int) ($await['bill'] ?? 0));
        if ($bill === null || !$this->commands->can($user, self::PERMISSION)) {
            $this->commands->send($link, 'That bill is no longer on the list.');

            return true;
        }
        if ($await['action'] === 'bill_fix') {
            // From the buttons: only the value was typed, and what it is for comes from the button tapped.
            if (($await['prefix'] ?? '') !== '') {
                $value = trim((string) strtok(trim($text), "\n"));
                $prefix = (string) $await['prefix'];
                if (str_ends_with($prefix, ' item ') && preg_match('/^new\s+(.+)$/iu', $value, $m)) {
                    [$prefix, $value] = [str_replace(' item ', ' new ', $prefix), $m[1]];
                }
                $text = $prefix . $value;
            }
            $result = app(\App\Domains\Inventory\Bills\BillFix::class)->apply($bill, $text);
            if ($result['failed'] !== []) {
                $this->commands->send($link, implode("\n", array_map(fn (string $why) => '• ' . TelegramText::e($why), $result['failed'])));
            }
            if ($result['done'] === 0) {
                // Nothing changed: the next message is still a fix.
                $this->commands->awaitReply($link, $await);

                return true;
            }
            [$html, $buttons] = $this->card($bill->refresh(), $user);
            $this->client->sendMessage($link->bot, $link->chat_id, $html, $buttons);

            return true;
        }
        $number = (float) str_replace(',', '', trim($text));
        if (!is_numeric(str_replace(',', '', trim($text))) || $number <= 0 || $number > 100000) {
            $this->commands->awaitReply($link, $await);
            $this->commands->send($link, 'Just the number, please, like 24.');

            return true;
        }
        if (!empty($await['inner'])) {
            app(BillReader::class)->setEachHolds($bill, (int) ($await['line'] ?? -1), $number);
        } else {
            app(BillReader::class)->setPackSize($bill, (int) ($await['line'] ?? -1), $number);
        }
        [$html, $buttons] = $this->card($bill->refresh(), $user);
        $this->client->sendMessage($link->bot, $link->chat_id, $html, $buttons);

        return true;
    }
}
