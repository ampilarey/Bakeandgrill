<?php

declare(strict_types=1);

namespace App\Domains\Inventory\Bills;

use App\Models\InventoryItem;
use App\Models\Purchase;
use App\Models\PurchaseBill;
use App\Models\PurchaseReceipt;
use App\Models\Supplier;
use App\Services\UnitConversionService;
use App\Support\MetricUnits;
use Carbon\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Throwable;

/**
 * A supplier's bill, sent in as a photo, scan or PDF, read into the boxes of a manual
 * purchase order (owner, 2026-11-15: "I have a pile of bills to enter. But I have no
 * time… so admin just needs to check and approve").
 *
 * Nothing here makes a purchase. A bill is read into `purchase_bills.data`, a person
 * checks it on the manual PO form, and PurchaseController::store makes the purchase
 * through the one path every manual PO takes, then calls `used()`.
 */
class BillReader
{
    /** A reading that started this long ago and never finished was killed: it goes back in the queue. */
    public const STALE_MINUTES = 5;

    /** How long Test waits for the service: under what a web host allows a request. */
    public const TRIAL_SECONDS = 40;

    /** The long edge a photo is sent at: enough for small print, well under the API's limits. */
    private const MAX_EDGE = 2200;

    /** A line this many times dearer or cheaper per unit than the item's last purchase is pointed out. */
    public const PRICE_OFF = 5.0;

    /** What a brand-new inventory item can be counted in, offered where the bill is approved. */
    public const NEW_UNITS = ['g', 'kg', 'ml', 'l', 'piece', 'packet', 'bottle', 'can'];

    public function __construct(private readonly BillVision $vision) {}

    public function enabled(): bool
    {
        return $this->vision->enabled();
    }

    /** Bills are read by Tesseract in the browser of whoever opens the list: the server reads none. */
    public function inBrowser(): bool
    {
        return app(BillReaderSettings::class)->ocrInBrowser();
    }

    /**
     * A bill whose text the browser read (Tesseract, owner 2026-11-27): the same claim, tidy and telling as read(),
     * with BillText's plain rules in the reader's place.
     *
     * @param list<string> $lines
     */
    public function readText(PurchaseBill $bill, array $lines): PurchaseBill
    {
        $claimed = PurchaseBill::query()->whereKey($bill->id)
            ->whereIn('status', [PurchaseBill::QUEUED, PurchaseBill::FAILED])
            ->update(['status' => PurchaseBill::READING, 'reading_at' => now(), 'error' => null]);
        if ($claimed === 0) {
            return $bill->refresh();
        }
        try {
            $data = $this->tidy(app(BillText::class)->read($lines));
            if (!$data['is_bill'] || $data['lines'] === []) {
                throw new BillUnreadable($data['note'] !== '' ? $data['note'] : 'Nothing on this could be read as a bill. Try a clearer photo, or type it.');
            }
            $bill->forceFill(['status' => PurchaseBill::READY, 'data' => $data, 'error' => null])->save();
        } catch (BillUnreadable $e) {
            $bill->forceFill(['status' => PurchaseBill::FAILED, 'error' => mb_substr($e->getMessage(), 0, 500)])->save();
        } catch (Throwable $e) {
            Log::error('Bill text reading broke', ['bill' => $bill->id, 'error' => $e->getMessage()]);
            report($e);
            $bill->forceFill(['status' => PurchaseBill::FAILED, 'error' => 'This bill could not be read. Try it again, or type it.'])->save();
        }
        $bill->refresh();
        if ($bill->telegram_link_id !== null) {
            app(\App\Domains\Telegram\Services\TelegramBills::class)->tell($bill);
        }

        return $bill;
    }

    /**
     * Read one bill, unless someone else is already reading it. Returns the row as it
     * stands afterwards: ready, failed, or still reading elsewhere.
     */
    public function read(PurchaseBill $bill): PurchaseBill
    {
        // Read in the browser: it stays waiting until someone opens the list and its text is sent to readText().
        if ($this->inBrowser()) {
            return $bill->refresh();
        }
        // One reader per bill: the screen that uploaded it and the scheduler both ask.
        $claimed = PurchaseBill::query()->whereKey($bill->id)
            ->whereIn('status', [PurchaseBill::QUEUED, PurchaseBill::FAILED])
            ->update(['status' => PurchaseBill::READING, 'reading_at' => now(), 'error' => null]);
        if ($claimed === 0) {
            return $bill->refresh();
        }

        try {
            [$bytes, $mime] = $this->fileFor($bill);
            $data = $this->tidy($this->vision->read($bytes, $mime, $this->context()));
            if (!$data['is_bill'] || $data['lines'] === []) {
                throw new BillUnreadable($data['note'] !== '' ? $data['note'] : 'Nothing on this could be read as a bill. Try a clearer photo, or type it.');
            }
            $bill->forceFill(['status' => PurchaseBill::READY, 'data' => $data, 'error' => null])->save();
        } catch (BillUnreadable $e) {
            $bill->forceFill(['status' => PurchaseBill::FAILED, 'error' => mb_substr($e->getMessage(), 0, 500)])->save();
        } catch (Throwable $e) {
            Log::error('Bill reading broke', ['bill' => $bill->id, 'error' => $e->getMessage()]);
            report($e);
            $bill->forceFill(['status' => PurchaseBill::FAILED, 'error' => 'This bill could not be read. Try it again, or type it.'])->save();
        }

        $bill->refresh();
        // Sent to the staff bot as a photo: the reading goes back to that chat.
        if ($bill->telegram_link_id !== null) {
            app(\App\Domains\Telegram\Services\TelegramBills::class)->tell($bill);
        }

        return $bill;
    }

    /**
     * Keep one bill's file as a queued row. The same file is not taken twice.
     *
     * @throws BillUnreadable when this very file was sent before
     */
    public function keep(string $bytes, string $name, string $mime, ?int $userId, ?int $telegramLinkId = null): PurchaseBill
    {
        $hash = sha1($bytes);
        $same = PurchaseBill::query()->where('file_hash', $hash)->latest('id')->first();
        if ($same !== null) {
            throw new BillUnreadable($same->status === PurchaseBill::DONE
                ? 'This bill was already entered on ' . $same->updated_at?->format('j M Y') . '.'
                : 'This bill is already on the list.');
        }
        $ext = ['application/pdf' => 'pdf', 'image/png' => 'png', 'image/webp' => 'webp'][$mime] ?? 'jpg';
        $path = 'purchase-receipts/bills/' . now()->format('Y/m') . '/' . bin2hex(random_bytes(16)) . '.' . $ext;
        Storage::disk('local')->put($path, $bytes);

        return PurchaseBill::create([
            'user_id' => $userId,
            'telegram_link_id' => $telegramLinkId,
            'file_path' => $path,
            'file_name' => mb_substr($name, 0, 255) ?: 'bill.' . $ext,
            'mime_type' => $mime,
            'file_hash' => $hash,
            'status' => PurchaseBill::QUEUED,
        ]);
    }

    /**
     * What stands between a read bill and a purchase, sorted by who can settle it.
     *
     * `blocking` needs the form in Admin (a figure hard to read, lines that do not add
     * up, an unknown product for someone who may not add items). The rest can be settled
     * where the bill is being approved: `new_items` are lines whose product is not on
     * file but has a name and a unit to add it by, `new_packs` are lines sold in a pack
     * the item does not have whose size the bill gave, and `ask_packs` are such lines
     * whose size the person has to say. `ask_units` are new products whose own unit nobody
     * has confirmed yet (owner, 2026-11-30: a new item is asked for its unit, never given one
     * silently), and `price_off` are lines far dearer or cheaper per unit than the item's last
     * purchase, until a person says the prices are right. A weight or a volume (kg on an item
     * counted in g) is neither a new pack nor a question: it converts. Each is a list of line
     * positions.
     *
     * @return array{blocking: list<string>, new_items: list<int>, new_packs: list<int>, ask_packs: list<int>, ask_units: list<int>, price_off: list<int>}
     */
    public function review(PurchaseBill $bill, bool $mayAddItems = false): array
    {
        $out = ['blocking' => [], 'new_items' => [], 'new_packs' => [], 'ask_packs' => [], 'ask_units' => [], 'price_off' => [], 'same_bill' => [], 'size_off' => []];
        $data = $this->present($bill)['data'];
        if (!is_array($data) || $bill->status !== PurchaseBill::READY) {
            $out['blocking'][] = 'It has not been read.';

            return $out;
        }
        if (trim((string) $data['shop']) === '') {
            $out['blocking'][] = 'The shop could not be read.';
        }
        if (empty($data['date'])) {
            $out['blocking'][] = 'The date could not be read.';
        }
        // It may be a bill already entered: asked about where it is approved, until someone says it is another.
        if (!empty($data['seen_before']) && empty($data['different_ok'])) {
            $out['same_bill'][] = (string) $data['seen_before']['why'];
        }
        $noItem = 0;
        // Which lines, by their number on the card: "1 line was hard to read" left the person looking for it.
        $unsure = [];
        foreach ($data['lines'] as $i => $line) {
            if (!empty($line['unsure'])) {
                $unsure[] = $i + 1;
            }
            // A charge is paid for and never stocked: no item, no unit, no pack to ask about.
            if (!empty($line['charge'])) {
                continue;
            }
            $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? '')));
            if (empty($line['item'])) {
                if (!$mayAddItems || trim((string) $line['new_name']) === '') {
                    $noItem++;

                    continue;
                }
                $out['new_items'][] = $i;
                // Its own unit is the person's to say; what one pack holds is asked once that is known.
                if (empty($line['unit_ok']) || trim((string) $line['new_unit']) === '') {
                    $out['ask_units'][] = $i;

                    continue;
                }
                $own = mb_strtolower(trim((string) $line['new_unit']));
            }
            if ($line['unit'] !== '' && self::unitWord($line['unit']) !== self::unitWord($own) && $this->converts($line['unit'], $own) === null
                && (empty($line['item']) || $this->packFor($line) === null)) {
                $out[$this->unitsIn($line) !== null ? 'new_packs' : 'ask_packs'][] = $i;
            }
            if ($this->sizeOff($line) !== null) {
                $out['size_off'][] = $i;
            }
            if (empty($data['prices_ok']) && ($line['check']['price_off'] ?? null) !== null) {
                $out['price_off'][] = $i;
            }
        }
        if ($noItem > 0) {
            $out['blocking'][] = $noItem === 1 ? '1 line is not in your inventory.' : "{$noItem} lines are not in your inventory.";
        }
        if ($unsure !== []) {
            $out['blocking'][] = (count($unsure) === 1 ? 'Item ' . $unsure[0] . ' was' : 'Items ' . implode(', ', $unsure) . ' were')
                . ' hard to read (marked ⚠). Tap Fix something, then the item: put it right, or tap It is right as read.';
        }
        if ($data['total'] > 0 && abs($data['total'] - $data['lines_total']) > 0.05) {
            $out['blocking'][] = 'The items come to MVR ' . number_format($data['lines_total'], 2) . ' but the bill says MVR ' . number_format($data['total'], 2) . '. Tap which one is right.';
        }

        return $out;
    }

    /** Nothing left for a person to decide: `purchasePayload()` can be saved as it is. */
    public function ready(array $review): bool
    {
        return $review['blocking'] === [] && $review['new_items'] === [] && $review['new_packs'] === [] && $review['ask_packs'] === []
            && ($review['ask_units'] ?? []) === [] && ($review['price_off'] ?? []) === [] && ($review['same_bill'] ?? []) === []
            && ($review['size_off'] ?? []) === [];
    }

    /** Spellings of one counting unit: a bill's "BTL" is the item's "bottle". */
    private const SAME_UNIT = [
        'btl' => 'bottle', 'btls' => 'bottle', 'bot' => 'bottle', 'bottles' => 'bottle',
        'pc' => 'piece', 'pcs' => 'piece', 'pieces' => 'piece', 'nos' => 'piece', 'no' => 'piece', 'ea' => 'piece', 'each' => 'piece', 'unit' => 'piece', 'units' => 'piece',
        'pkt' => 'packet', 'pkts' => 'packet', 'packets' => 'packet', 'pack' => 'packet', 'packs' => 'packet',
        'cans' => 'can', 'tin' => 'can', 'tins' => 'can',
        'ctn' => 'carton', 'ctns' => 'carton', 'cartons' => 'carton',
        'box' => 'box', 'boxes' => 'box', 'bx' => 'box',
    ];

    /** A unit as one word however it is spelt, so "btl" and "bottle", "Kgs" and "kg" compare equal. */
    public static function unitWord(?string $unit): string
    {
        $u = trim(mb_strtolower((string) $unit), " .\t");

        return MetricUnits::canon($u) ?? self::SAME_UNIT[$u] ?? $u;
    }

    /** The unit a new product is counted in, as the person picked it. */
    public function setNewUnit(PurchaseBill $bill, int $line, string $unit): void
    {
        $data = $bill->data;
        $unit = mb_substr(mb_strtolower(trim($unit)), 0, 40);
        if (isset($data['lines'][$line]) && $unit !== '') {
            // The quantity was read in the unit the bill suggested: "1 bottle" stays one bottle when
            // the item is to be counted in g, and what a bottle holds is worked out or asked.
            $was = mb_strtolower(trim((string) ($data['lines'][$line]['new_unit'] ?? '')));
            if (($data['lines'][$line]['unit'] ?? '') === '' && $was !== '' && self::unitWord($was) !== self::unitWord($unit)) {
                $data['lines'][$line]['unit'] = $was;
            }
            $data['lines'][$line]['new_unit'] = $unit;
            $data['lines'][$line]['unit_ok'] = true;
            $bill->forceFill(['data' => $data])->save();
        }
    }

    /** A person looked at the lines whose price is far from last time's and says they are right. */
    /**
     * The lines and the bill's total disagree and a person says which is right (owner, 2026-12-06: a cafe receipt
     * whose rows were before GST and service charge, 105.00 against 115.00, with nothing to tap). `total`: what was
     * paid is the bill's total, so every line takes its share of the difference and its price follows. `lines`: the
     * items are right as read, so the total is theirs.
     */
    public function settleTotal(PurchaseBill $bill, string $trust): bool
    {
        $data = $bill->data;
        $sum = round(array_sum(array_column($data['lines'], 'amount')), 2);
        $total = (float) $data['total'];
        if ($total <= 0 || abs($total - $sum) <= 0.05) {
            return false;
        }
        if ($trust === 'lines') {
            $data['total'] = $sum;
        } else {
            $with = array_keys(array_filter($data['lines'], fn (array $line): bool => $line['amount'] > 0));
            if ($with === [] || $sum <= 0) {
                return false;
            }
            $left = $total;
            foreach ($with as $n => $i) {
                $amount = $n === count($with) - 1 ? round($left, 2) : round($total * $data['lines'][$i]['amount'] / $sum, 2);
                $left -= $amount;
                $data['lines'][$i]['amount'] = $amount;
                if ($data['lines'][$i]['quantity'] > 0) {
                    $data['lines'][$i]['unit_price'] = round($amount / $data['lines'][$i]['quantity'], 4);
                }
            }
            // A price that moved is looked at again.
            $data['prices_ok'] = false;
        }
        $data['lines_total'] = round(array_sum(array_column($data['lines'], 'amount')), 2);
        $bill->forceFill(['data' => $data])->save();

        return true;
    }

    /**
     * What one of the line's unit holds as the bill itself spells it, as [count, unit]: [10, 'kg'] for
     * "Garlic Fresh White 10kg Bag", from the reader's make-up or from a weight or volume written in the
     * bill's words. Only when it turns into the item's own unit; null when the bill says nothing clear
     * ("24X340 GM" is a carton, left to sized()).
     *
     * @return array{0: float, 1: string}|null
     */
    public function stated(array $line): ?array
    {
        $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));
        if ($own === '' || MetricUnits::canon($own) === null) {
            return null;
        }
        $size = (float) ($line['each_size'] ?? 0);
        $eu = MetricUnits::canon((string) ($line['each_unit'] ?? ''));
        if ($size > 0 && $eu !== null && MetricUnits::factor($eu, $own) !== null) {
            return [round(max((float) ($line['inner_per_unit'] ?? 0), 1.0) * $size, 4), $eu];
        }
        $text = (string) ($line['name'] ?? '');
        if (preg_match('/\d\s*[x×*]\s*\d/iu', $text)) {
            return null;
        }
        preg_match_all('/(\d+(?:[.,]\d+)?)\s*(kgs?|kilos?|kilograms?|grams?|gms?|grm|gr|g|litres?|liters?|ltrs?|lts?|l|mls?)(?![a-z])/iu', $text, $hits, PREG_SET_ORDER);
        $found = null;
        foreach ($hits as $hit) {
            $unit = MetricUnits::canon($hit[2]);
            $value = (float) str_replace(',', '.', $hit[1]);
            $factor = MetricUnits::factor($unit, $own);
            if ($unit === null || $factor === null || $value <= 0) {
                continue;
            }
            $inOwn = $value * $factor;
            // Two different sizes in one wording: not clear, so not used.
            if ($found !== null && abs($found[2] - $inOwn) > 0.001 * $inOwn) {
                return null;
            }
            $found ??= [$value, $unit, $inOwn];
        }

        return $found === null ? null : [$found[0], $found[1]];
    }

    /**
     * The bill's own size for one of the line's unit, in the item's unit, when what the bot would put on
     * the shelf differs from it (owner, 2026-12-09: a 10 kg bag of garlic went in as 9000 g because the
     * item's pack of that name said 9000). Null when they agree or the bill says nothing.
     */
    public function sizeOff(array $line): ?float
    {
        if (!empty($line['size_ok']) || ($line['unit'] ?? '') === '' || MetricUnits::canon((string) $line['unit']) !== null) {
            return null;
        }
        $stated = $this->stated($line);
        if ($stated === null) {
            return null;
        }
        $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));
        $inOwn = $stated[0] * (float) MetricUnits::factor($stated[1], $own);
        [$per] = $this->how($line);

        return $per !== null && $inOwn > 0 && abs($per - $inOwn) > 0.02 * $inOwn ? $inOwn : null;
    }

    /**
     * Take the bill's size: the line is written again in the bill's weight or volume (1 bag of 10 kg is
     * 10 kg at 49.00), so no pack stands between the bill and the shelf. A line already in a weight or a
     * volume counts as one pack.
     */
    public function useStated(PurchaseBill $bill, int $i): bool
    {
        $data = $bill->data;
        $line = $this->present($bill)['data']['lines'][$i] ?? null;
        $stated = $line === null ? null : $this->stated($line);
        if ($stated === null || !isset($data['lines'][$i])) {
            return false;
        }
        $packs = MetricUnits::canon((string) $data['lines'][$i]['unit']) !== null ? 1.0 : max((float) $data['lines'][$i]['quantity'], 0.0001);
        $quantity = round($packs * $stated[0], 4);
        $data['lines'][$i]['quantity'] = $quantity;
        $data['lines'][$i]['unit'] = $stated[1];
        $data['lines'][$i]['unit_price'] = round((float) $data['lines'][$i]['amount'] / $quantity, 4);
        $data['lines'][$i]['pack_size'] = 0.0;
        $data['lines'][$i]['pack_ok'] = false;
        $data['lines'][$i]['size_ok'] = true;
        $data['prices_ok'] = false;
        $bill->forceFill(['data' => $data])->save();

        return true;
    }

    /**
     * One rule for an item counted by weight or volume (owner, 2026-12-11, "COOKING OIL 18 LTR, Qty 1, 650.00"
     * went in as 1 ml: "18L should be converted to ml and entered to the stock"): **the size the bill states
     * comes first**. A line with no unit, or sold by a pack word, is written again in the bill's own weight or
     * volume (1 × 18 l is 18 l at 36.11), so it converts to the item's unit like any other; a pack of the item
     * that says something else is kept beside it (`pack_was`) and only pointed out. With no size on the bill, a
     * bare quantity stands for the item's usual pack. Neither is done when the last purchase price says the
     * line was right as read and would be wrong after. What was read is kept in `read`.
     *
     * @param array<string, mixed> $data
     * @param \Illuminate\Support\Collection<int, InventoryItem> $items
     * @return array<string, mixed>
     */
    private function settleSizes(array $data, $items): array
    {
        foreach ($data['lines'] ?? [] as $i => $line) {
            $item = !empty($line['item_id']) ? $items->get($line['item_id']) : null;
            if ($item === null || !empty($line['charge']) || !empty($line['size_ok']) || !empty($line['sized_from'])) {
                continue;
            }
            $own = mb_strtolower(trim((string) $item->unit));
            $unit = (string) ($line['unit'] ?? '');
            $qty = (float) ($line['quantity'] ?? 0);
            $amount = (float) ($line['amount'] ?? 0);
            if (MetricUnits::canon($own) === null || MetricUnits::canon($unit) !== null || $qty <= 0) {
                continue;
            }
            $probe = $line + ['item' => $item->toArray()];
            $probe['item'] = $item->toArray();
            [$perNow, $howNow] = $this->how($probe);
            $last = $this->lastCost($item);
            $off = function (?float $per) use ($last, $amount, $qty): bool {
                if ($last === null || $per === null || $per <= 0 || $amount <= 0) {
                    return false;
                }
                $ratio = ($amount / ($qty * $per)) / $last;

                return $ratio >= self::PRICE_OFF || $ratio <= 1 / self::PRICE_OFF;
            };
            $read = ['quantity' => $qty, 'unit' => $unit, 'unit_price' => (float) ($line['unit_price'] ?? 0)];

            $stated = $this->stated($probe);
            if ($stated !== null) {
                $inOwn = $stated[0] * (float) MetricUnits::factor($stated[1], $own);
                $same = $perNow !== null && abs($perNow - $inOwn) <= 0.02 * $inOwn;
                if ($same || $inOwn <= 0 || (!$off($perNow) && $off($inOwn))) {
                    continue;
                }
                $quantity = round($qty * $stated[0], 4);
                $data['lines'][$i] = array_merge($line, [
                    'read' => $read,
                    'pack_was' => in_array($howNow, ['pack', 'typed'], true) && $perNow !== null ? ['name' => $unit, 'size' => $perNow] : null,
                    'sized_from' => 'bill',
                    'sized_each' => [$stated[0], $stated[1]],
                    'quantity' => $quantity,
                    'unit' => $stated[1],
                    'unit_price' => round($amount / $quantity, 4),
                    'pack_size' => 0.0,
                    'pack_ok' => false,
                ]);

                continue;
            }
            if ($unit === '' && !empty($item->usual_purchase_unit_id)) {
                $pack = \App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $item->id)->find($item->usual_purchase_unit_id);
                $name = mb_strtolower(trim((string) ($pack?->name ?? '')));
                $size = (float) ($pack?->base_units ?? 0);
                if ($name === '' || $size <= 0 || (!$off(1.0) && $off($size))) {
                    continue;
                }
                $data['lines'][$i] = array_merge($line, ['read' => $read, 'sized_from' => 'usual', 'unit' => $name]);
            }
        }
        $data['sized'] = true;

        return $data;
    }

    /**
     * What an item arrives as is remembered from the bill just approved: the size the bill stated becomes a
     * pack of the item ("18 l" = 18000 ml) when it has none of that size, and the item's usual pack when it
     * has none yet, so a later bill that prints only "Qty 1" still goes in right.
     */
    private function learnUsual(PurchaseBill $bill): void
    {
        foreach (($bill->data['lines'] ?? []) as $line) {
            $item = !empty($line['item_id']) && empty($line['charge']) ? InventoryItem::query()->find($line['item_id']) : null;
            if ($item === null) {
                continue;
            }
            $own = mb_strtolower(trim((string) $item->unit));
            $packs = \App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $item->id)->get();
            $pack = null;
            if (($line['sized_from'] ?? '') === 'bill' && !empty($line['sized_each'])) {
                [$count, $unit] = $line['sized_each'];
                $size = (float) $count * (float) (MetricUnits::factor((string) $unit, $own) ?? 0);
                if ($size <= 0) {
                    continue;
                }
                $pack = $packs->first(fn ($p) => abs((float) $p->base_units - $size) <= 0.001 * $size);
                if ($pack === null) {
                    $name = rtrim(rtrim(number_format((float) $count, 3, '.', ''), '0'), '.') . ' ' . $unit;
                    try {
                        $pack = \App\Models\InventoryPurchaseUnit::create(['inventory_item_id' => $item->id, 'name' => $name, 'base_units' => $size]);
                    } catch (Throwable $e) {
                        report($e);

                        continue;
                    }
                }
            } elseif (($line['unit'] ?? '') !== '') {
                $pack = $packs->first(fn ($p) => mb_strtolower(trim((string) $p->name)) === $line['unit']);
            }
            if ($pack !== null && empty($item->usual_purchase_unit_id)) {
                $item->forceFill(['usual_purchase_unit_id' => $pack->id])->save();
            }
        }
    }

    /** The person says the item's own pack is right and the bill's size is not: the line is as it was read. */
    public function keepPack(PurchaseBill $bill, int $i): void
    {
        $data = $bill->data;
        if (isset($data['lines'][$i])) {
            if (!empty($data['lines'][$i]['read'])) {
                $data['lines'][$i] = array_merge($data['lines'][$i], $data['lines'][$i]['read'], ['sized_from' => null, 'pack_was' => null]);
                $data['prices_ok'] = false;
            }
            $data['lines'][$i]['size_ok'] = true;
            $bill->forceFill(['data' => $data])->save();
        }
    }

    /**
     * The units a line may be in, as buttons (owner, 2026-12-09: "Always minimum writing"): the item's own
     * unit, the weights or volumes that turn into it, and the item's packs. Worked out the same way on
     * the press, so a button names its unit by its place.
     *
     * @return list<array{label: string, value: string}>
     */
    public function unitChoices(array $line): array
    {
        $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));
        $out = [];
        if ($own !== '') {
            $out[] = ['label' => $own, 'value' => 'own'];
        }
        foreach (array_keys(MetricUnits::others($own)) as $unit) {
            $out[] = ['label' => $unit, 'value' => $unit];
        }
        if (!empty($line['item']['id'])) {
            $packs = \App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $line['item']['id'])
                ->orderBy('id')->limit(6)->get(['name', 'base_units']);
            foreach ($packs as $pack) {
                $name = mb_strtolower(trim((string) $pack->name));
                if ($name !== '' && $name !== $own) {
                    $out[] = ['label' => $name . ' (' . rtrim(rtrim(number_format((float) $pack->base_units, 3, '.', ''), '0'), '.') . ' ' . $own . ')', 'value' => $name];
                }
            }
        }

        return $out;
    }

    public function pricesChecked(PurchaseBill $bill): void
    {
        $data = $bill->data;
        $data['prices_ok'] = true;
        $bill->forceFill(['data' => $data])->save();
    }

    /**
     * How many of $own one $unit holds without anybody saying: by weight or volume (a kilo is a
     * thousand grams), else by Inventory → Unit Conversions. Null when neither knows.
     */
    private function converts(string $unit, string $own): ?float
    {
        if ($unit === '' || $own === '') {
            return null;
        }

        return MetricUnits::factor($unit, $own) ?? app(UnitConversionService::class)->factor($unit, $own);
    }

    /** How many of the item's own unit one of a line's packs holds, as the person said. */
    public function setPackSize(PurchaseBill $bill, int $line, float $size): void
    {
        $data = $bill->data;
        if (isset($data['lines'][$line]) && $size > 0) {
            $data['lines'][$line]['pack_size'] = round($size, 4);
            // A person's own figure: it wins over anything worked out from the bill.
            $data['lines'][$line]['pack_ok'] = true;
            $bill->forceFill(['data' => $data])->save();
        }
    }

    /** How many of the item's own unit one inner pack holds (10 sausages in a 340 g pack), as the person said. */
    public function setEachHolds(PurchaseBill $bill, int $line, float $count): void
    {
        $data = $bill->data;
        if (isset($data['lines'][$line]) && $count > 0) {
            $data['lines'][$line]['each_holds'] = round($count, 4);
            $bill->forceFill(['data' => $data])->save();
        }
    }

    /**
     * The bill says what the pack is made of, in a unit the item is not counted in: a carton of
     * 24 packs of 340 g for an item counted in pieces. What one inner pack holds is the one thing to ask.
     */
    public function asksInner(array $line): bool
    {
        $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));

        return ($line['inner_per_unit'] ?? 0) > 0 && ($line['each_size'] ?? 0) > 0
            && MetricUnits::factor((string) ($line['each_unit'] ?? ''), $own) === null;
    }

    /** "340 g pack": the inner pack as the card and the item's pack list name it. */
    public function innerName(array $line): string
    {
        return rtrim(rtrim(number_format((float) ($line['each_size'] ?? 0), 3, '.', ''), '0'), '.') . ' ' . ($line['each_unit'] ?? '') . ' pack';
    }

    /**
     * The inner pack as a person is asked about it: "bottle (3 kg)" when the line was bought by the
     * single one (owner, 2026-11-30: the bill's unit is BTL, so ask about a bottle, not a "3 kg pack"),
     * "340 g pack" for the packs inside a carton.
     */
    public function innerLabel(array $line): string
    {
        $size = rtrim(rtrim(number_format((float) ($line['each_size'] ?? 0), 3, '.', ''), '0'), '.') . ' ' . ($line['each_unit'] ?? '');
        $unit = self::unitWord((string) ($line['unit'] ?? ''));

        return ($line['inner_per_unit'] ?? 0) <= 1 && $unit !== '' && MetricUnits::canon($unit) === null
            ? $unit . ' (' . $size . ')'
            : $this->innerName($line);
    }

    /**
     * A weight on the bill for an item counted by volume, or the other way round: what one inner pack
     * holds if a kilo is a litre, which is close for water, vinegar, milk, juice and sauces and is only
     * ever offered, never assumed. Null when it is not that case.
     */
    public function liquidGuess(array $line): ?float
    {
        $own = (string) ($line['item']['unit'] ?? $line['new_unit'] ?? '');
        $each = (string) ($line['each_unit'] ?? '');
        if (!$this->asksInner($line)) {
            return null;
        }
        $from = MetricUnits::factor($each, 'g') ?? MetricUnits::factor($each, 'ml');
        $to = MetricUnits::factor($own, 'g') ?? MetricUnits::factor($own, 'ml');

        return $from === null || $to === null || $to <= 0 ? null : round((float) $line['each_size'] * $from / $to, 4);
    }

    /**
     * How many of $own one of the line's unit holds, from what the bill says the pack is made of:
     * by weight or volume straight away (24 × 340 g), by count once someone has said what one
     * inner pack holds, now or on an earlier bill. Null when the bill gives no make-up or that is not known.
     */
    private function sized(array $line, string $own): ?float
    {
        $n = (float) ($line['inner_per_unit'] ?? 0);
        $size = (float) ($line['each_size'] ?? 0);
        if ($n <= 0 || $size <= 0 || $own === '') {
            return null;
        }
        $factor = MetricUnits::factor((string) ($line['each_unit'] ?? ''), $own);
        if ($factor !== null) {
            return $n * $size * $factor;
        }
        $holds = (float) ($line['each_holds'] ?? 0);
        if ($holds <= 0 && !empty($line['item'])) {
            // Said on an earlier bill and kept as the item's inner pack.
            $name = mb_strtolower($this->innerName($line));
            $holds = (float) (\App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $line['item']['id'])->get(['name', 'base_units'])
                ->first(fn ($p) => mb_strtolower(trim((string) $p->name)) === $name)?->base_units ?? 0);
        }

        // A can of 330 ml is one can: nothing to ask, and a typed figure or a kept pack still wins.
        if ($holds <= 0 && $this->oneEach($line, $own)) {
            $holds = 1.0;
        }

        return $holds > 0 ? $n * $holds : null;
    }

    /** Units that are the container itself: an inner pack sized by weight or volume is one of them. */
    private const CONTAINERS = ['can', 'bottle', 'packet', 'jar', 'sachet', 'tub', 'pouch', 'cup', 'bag'];

    /**
     * The inner pack is one of the item's own unit (owner, 2026-12-04, of "Bitter Lemon 330ml x 24 can"
     * for an item counted in cans: "Clearly it says 24 can"). True when the item is counted by its
     * container and the bill sizes each one by weight or volume; an item counted in pieces is still
     * asked, since a 340 g pack of sausages is ten.
     */
    public function oneEach(array $line, ?string $own = null): bool
    {
        $own ??= mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));

        return in_array(self::unitWord($own), self::CONTAINERS, true)
            && ($line['inner_per_unit'] ?? 0) > 0 && ($line['each_size'] ?? 0) > 0
            && MetricUnits::canon(self::unitWord((string) ($line['each_unit'] ?? ''))) !== null;
    }

    /**
     * The new items the bill suggested a unit for are counted as suggested: one yes for all of them
     * (owner, 2026-12-04: "If its clear why enter every thing but just can ask for confirmation").
     */
    public function acceptNewUnits(PurchaseBill $bill): int
    {
        $data = $bill->data;
        $done = 0;
        foreach ($data['lines'] ?? [] as $i => $line) {
            if (empty($line['item_id']) && empty($line['unit_ok']) && trim((string) ($line['new_unit'] ?? '')) !== '' && trim((string) ($line['new_name'] ?? '')) !== '') {
                $data['lines'][$i]['unit_ok'] = true;
                $done++;
            }
        }
        unset($data['units_by_hand']);
        $bill->forceFill(['data' => $data])->save();

        return $done;
    }

    /**
     * A line is a charge and not stock, or is stock after all (owner, 2026-12-05: a shop's bag
     * charge was read as a new item to keep). The reader's guess, and a person's to change.
     */
    public function setCharge(PurchaseBill $bill, int $line, bool $charge): void
    {
        $data = $bill->data;
        if (isset($data['lines'][$line])) {
            $data['lines'][$line]['charge'] = $charge;
            if ($charge) {
                $data['lines'][$line]['item_id'] = null;
                $data['lines'][$line]['unsure'] = false;
            }
            $bill->forceFill(['data' => $data])->save();
        }
    }

    /**
     * The line's own words say it is a charge ("Plastic Bag Fee 2/-", "Delivery charge", "Service charge"),
     * whatever the reader made of it and whichever reader it was (owner, 2026-12-05, a second receipt).
     * Only a fee or charge word beside what it is for: "Woven Fabric Bags" alone is left to the reader.
     */
    public static function saysCharge(string $name): bool
    {
        return (bool) preg_match('/\b(bags?|carry|delivery|service|handling|packing|packaging)\b.*\b(fees?|charges?)\b|\b(fees?|charges?)\b.*\b(bags?|delivery|service|handling|packing|packaging)\b/iu', $name);
    }

    /** The person wants to pick each new item's unit themselves. */
    public function unitsByHand(PurchaseBill $bill): void
    {
        $data = $bill->data;
        $data['units_by_hand'] = true;
        $bill->forceFill(['data' => $data])->save();
    }

    /**
     * Do what `review()` said could be done here: add the new products to the inventory
     * (an item already on file under that name is used, never doubled) and define the
     * packs whose size is known. Stock is not touched: the purchase puts it in.
     *
     * @param array{new_items: list<int>, new_packs: list<int>} $review
     */
    public function settle(PurchaseBill $bill, array $review): void
    {
        \Illuminate\Support\Facades\DB::transaction(function () use ($bill, $review) {
            $data = $bill->data;
            foreach ($review['new_items'] as $i) {
                $line = $data['lines'][$i] ?? null;
                if ($line === null || !empty($line['item_id']) || empty($line['unit_ok']) || trim((string) $line['new_unit']) === '') {
                    continue;
                }
                $name = trim((string) $line['new_name']);
                $item = InventoryItem::query()->where('is_active', true)
                    ->whereRaw('LOWER(TRIM(name)) = ?', [mb_strtolower($name)])->first()
                    ?? InventoryItem::create(['name' => $name, 'unit' => trim((string) $line['new_unit']), 'current_stock' => 0, 'is_active' => true]);
                $data['lines'][$i]['item_id'] = $item->id;
            }
            $bill->forceFill(['data' => $data])->save();
            // Sizes are worked out against the items as they now are, the new ones included.
            $lines = $this->present($bill)['data']['lines'];
            foreach ($review['new_packs'] as $i) {
                $line = $lines[$i] ?? null;
                $itemId = (int) ($line['item_id'] ?? 0);
                $size = $line === null || $itemId === 0 ? null : $this->unitsIn($line);
                if ($size === null || $size <= 0) {
                    continue;
                }
                $packs = [mb_convert_case($line['unit'], MB_CASE_TITLE) => $size];
                // What one inner pack holds, kept too: three loose packs next time need no question.
                if ($this->asksInner($line) && ($line['inner_per_unit'] ?? 0) > 1 && ($line['each_holds'] ?? 0) > 0) {
                    $packs[$this->innerName($line)] = (float) $line['each_holds'];
                }
                $have = \App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $itemId)->get(['name'])
                    ->map(fn ($p) => mb_strtolower(trim((string) $p->name)))->all();
                foreach ($packs as $name => $holds) {
                    if (!in_array(mb_strtolower($name), $have, true)) {
                        \App\Models\InventoryPurchaseUnit::create(['inventory_item_id' => $itemId, 'brand_key' => '', 'name' => $name, 'base_units' => round($holds, 6)]);
                    }
                }
            }
        });
    }

    /**
     * The bill as the manual order's payload, for a bill whose `review()` is `ready()`.
     *
     * @return array<string, mixed>
     */
    public function purchasePayload(PurchaseBill $bill, bool $paid): array
    {
        $data = $this->present($bill)['data'];
        $gstBp = app(\App\Domains\Gst\Services\GstSettingsService::class)->defaultTaxRateBp();
        $items = [];
        foreach ($data['lines'] as $line) {
            if (!empty($line['charge'])) {
                // In the order and its total, as it is on the bill and in what was paid; nothing goes on the shelf.
                $items[] = [
                    'name' => $line['new_name'] !== '' ? $line['new_name'] : $line['name'],
                    'charge' => true,
                    'quantity' => $line['quantity'],
                    'unit_cost' => $line['unit_price'],
                    'gst_rate_bp' => $line['gst'] ? $gstBp : 0,
                ];

                continue;
            }
            $pack = $line['unit'] !== '' ? $this->packFor($line) : null;
            $items[] = array_filter([
                'inventory_item_id' => $line['item']['id'],
                'name' => $line['item']['name'],
                'quantity' => $line['quantity'],
                'unit_cost' => $line['unit_price'],
                'purchase_unit_id' => $pack,
                // The bill's unit: with no pack by that name, kg on an item counted in g converts where the order is made.
                // Left out when it is only another spelling of the item's own unit ("btl" for bottle).
                'unit' => $line['unit'] !== '' && $this->how($line)[1] !== 'own' ? $line['unit'] : null,
                'brand' => ($line['brand'] ?? '') !== '' ? $line['brand'] : null,
                // What the bill called it, so the wording is remembered for the next bill.
                'bill_name' => $line['name'] !== '' ? $line['name'] : null,
                // The stored GST rate, not a figure typed here: a change of rate is followed.
                'gst_rate_bp' => $line['gst'] ? $gstBp : 0,
            ], fn ($v) => $v !== null);
        }

        return array_filter([
            'supplier_name_text' => $data['shop'],
            'purchase_date' => $data['date'],
            'supplier_invoice_no' => $data['bill_no'] !== '' ? $data['bill_no'] : null,
            'bill_id' => $bill->id,
            // The bill is in hand, so the goods are on the shelf: stock goes in with the order,
            // unless the owner has approvals saved as drafts to look over first.
            'status' => app(BillReaderSettings::class)->approveAs(),
            'items' => $items,
            'paid' => $paid ? 'full' : 'none',
            'paid_method' => $paid ? 'cash' : null,
        ], fn ($v) => $v !== null);
    }

    /**
     * How many of the item's own unit one of the line's unit holds: 1 when it is bought
     * in its own unit, the pack's size when the item has that pack, a weight or volume
     * converted (1 kg is 1000 g), else the size read off the bill or typed, and null when
     * nobody knows yet.
     */
    public function unitsIn(array $line): ?float
    {
        return $this->how($line)[0];
    }

    /**
     * unitsIn(), with how it was come by: own, pack, converted, typed or unknown.
     *
     * @return array{0: ?float, 1: string}
     */
    private function how(array $line): array
    {
        $own = mb_strtolower(trim((string) ($line['item']['unit'] ?? $line['new_unit'] ?? '')));
        if ($line['unit'] === '' || self::unitWord($line['unit']) === self::unitWord($own)) {
            return [1.0, 'own'];
        }
        if (!empty($line['item'])) {
            $pack = \App\Models\InventoryPurchaseUnit::query()->where('inventory_item_id', $line['item']['id'])->get(['name', 'base_units'])
                ->first(fn ($p) => mb_strtolower(trim((string) $p->name)) === $line['unit']);
            if ($pack !== null) {
                return [(float) $pack->base_units, 'pack'];
            }
        }
        $factor = $this->converts($line['unit'], $own);
        if ($factor !== null && $factor > 0) {
            return [$factor, $factor == 1.0 ? 'own' : 'converted'];
        }

        if (!empty($line['pack_ok']) && ($line['pack_size'] ?? 0) > 0) {
            return [(float) $line['pack_size'], 'typed'];
        }
        $sized = $this->sized($line, $own);
        if ($sized !== null) {
            return [$sized, 'sized'];
        }
        $stated = $this->stated($line);
        if ($stated !== null) {
            return [$stated[0] * (float) MetricUnits::factor($stated[1], $own), 'sized'];
        }

        // The reader's own pack size counts only when the bill did not spell the pack out in another unit.
        return ($line['pack_size'] ?? 0) > 0 && !$this->asksInner($line) ? [(float) $line['pack_size'], 'typed'] : [null, 'unknown'];
    }

    /**
     * What a line puts on the shelf, in the item's own unit, and how its price stands
     * beside the last purchase of that item: what the person checks before approving.
     *
     * @return array{own: string, per: ?float, how: string, quantity: ?float, unit_cost: ?float, last_cost: ?float, price_off: ?string, times: ?float}
     */
    private function check(array $line, ?float $last): array
    {
        [$per, $how] = $this->how($line);
        $quantity = $per !== null ? round($line['quantity'] * $per, 4) : null;
        $cost = $quantity !== null && $quantity > 0 ? round($line['amount'] / $quantity, 6) : null;
        $off = $times = null;
        if ($cost !== null && $cost > 0 && $last !== null && $last > 0) {
            $ratio = $cost / $last;
            if ($ratio >= self::PRICE_OFF) {
                [$off, $times] = ['high', round($ratio, 1)];
            } elseif ($ratio <= 1 / self::PRICE_OFF) {
                [$off, $times] = ['low', round(1 / $ratio, 1)];
            }
        }

        return [
            'own' => (string) ($line['item']['unit'] ?? $line['new_unit'] ?? ''),
            'per' => $per, 'how' => $how, 'quantity' => $quantity, 'unit_cost' => $cost,
            'last_cost' => $last, 'price_off' => $off, 'times' => $times,
        ];
    }

    /** What one of the item's own unit cost the last time it was bought, if it ever was. */
    private function lastCost(InventoryItem $item): ?float
    {
        $cost = \App\Models\PurchaseItem::query()->where('inventory_item_id', $item->id)->where('unit_cost', '>', 0)->latest('id')->value('unit_cost');
        $cost = $cost !== null ? (float) $cost : (float) ($item->last_purchase_price ?? 0);

        return $cost > 0 ? $cost : null;
    }

    /** The id of the item's pack the line's unit names, if it has one by that name. */
    private function packFor(array $line): ?int
    {
        $id = \App\Models\InventoryPurchaseUnit::query()
            ->where('inventory_item_id', $line['item']['id'])
            ->get(['id', 'name'])
            ->first(fn ($p) => mb_strtolower(trim((string) $p->name)) === $line['unit'])?->id;

        return $id === null ? null : (int) $id;
    }

    /**
     * A made-up bill drawn here and sent to a service, to prove its key and model work
     * (the Test button on System → Integrations → API keys). Costs one small read.
     *
     * @return array{shop: string, lines: int, total: float}
     *
     * @throws BillUnreadable
     */
    public function trial(string $provider): array
    {
        $image = imagecreatetruecolor(700, 420);
        imagefill($image, 0, 0, 0xFFFFFF);
        foreach ([
            'CORNER SHOP PVT LTD', 'Cash bill no. 1001', '',
            'RICE 5KG BAG        2 x 85.00     170.00',
            'COOKING OIL 2L      1 x 64.00      64.00', '',
            'TOTAL MVR                         234.00',
        ] as $i => $row) {
            imagestring($image, 5, 30, 30 + $i * 48, $row, 0x000000);
        }
        ob_start();
        imagejpeg($image, null, 90);
        $jpeg = (string) ob_get_clean();

        // The key is what is being tried, not the matching: no inventory list goes with it, and the wait is
        // short, so a slow answer is a message on the screen and never the host cutting the request off.
        $data = $this->tidy($this->vision->read($jpeg, 'image/jpeg', 'This is a test bill. Nothing is on file: give every line a name and no item id.', $provider, self::TRIAL_SECONDS));

        return ['shop' => $data['shop'], 'lines' => count($data['lines']), 'total' => $data['total']];
    }

    /** Bills nobody is reading: queued ones, and ones whose reader was killed. For the scheduler. */
    public function readWaiting(int $limit = 5): int
    {
        if ($this->inBrowser()) {
            return 0;
        }
        PurchaseBill::query()->where('status', PurchaseBill::READING)
            ->where('reading_at', '<', now()->subMinutes(self::STALE_MINUTES))
            // Dated back, so it is past the minute's grace below and is read in this run.
            ->update(['status' => PurchaseBill::QUEUED, 'updated_at' => now()->subMinutes(2)]);

        $done = 0;
        // A minute's grace: the screen that sent a bill reads it itself straight away.
        $bills = PurchaseBill::query()->where('status', PurchaseBill::QUEUED)
            ->where('updated_at', '<', now()->subMinute())
            ->orderBy('id')->limit($limit)->get();
        foreach ($bills as $bill) {
            $this->read($bill);
            $done++;
        }

        return $done;
    }

    /** The bill became this purchase: its file is the purchase's receipt and it leaves the list. */
    public function used(PurchaseBill $bill, Purchase $purchase, ?int $userId): void
    {
        PurchaseReceipt::create([
            'purchase_id' => $purchase->id,
            'user_id' => $userId,
            'file_path' => $bill->file_path,
            'file_name' => $bill->file_name,
            'mime_type' => $bill->mime_type,
        ]);
        $bill->forceFill(['status' => PurchaseBill::DONE, 'purchase_id' => $purchase->id])->save();
        try {
            $this->learnUsual($bill);
        } catch (Throwable $e) {
            // Remembering is a help for the next bill, never a reason for this order to fail.
            report($e);
        }
    }

    /**
     * The row as the screen gets it.
     *
     * @return array<string, mixed>
     */
    public function present(PurchaseBill $bill): array
    {
        $data = $bill->data;
        if (is_array($data)) {
            // The items as they are now, not as they were when the bill was read.
            $ids = array_values(array_filter(array_column($data['lines'] ?? [], 'item_id')));
            $items = InventoryItem::query()->whereIn('id', $ids)->where('is_active', true)->get()->keyBy('id');
            if (empty($data['sized']) && $bill->status === PurchaseBill::READY) {
                // The bill's own sizes first, once, and kept: every screen then reads the same line.
                $data = $this->settleSizes($data, $items);
                $bill->forceFill(['data' => $data])->save();
            }
            $data['lines'] = array_map(function (array $line) use ($items) {
                $line['charge'] = !empty($line['charge']);
                $item = $line['item_id'] && !$line['charge'] ? $items->get($line['item_id']) : null;
                $line['item_id'] = $item?->id;
                $line['item'] = $item?->toArray();
                $line['check'] = $this->check($line, $item !== null ? $this->lastCost($item) : null);
                // Matched by one of the item's other names ("Kundi Big" is Bread crumbs): said on the card.
                $line['other_name'] = $item !== null && BillNames::key((string) $line['name']) !== BillNames::key((string) $item->name)
                    && app(BillNames::class)->itemFor((string) $line['name']) === (int) $item->id;

                return $line;
            }, $data['lines'] ?? []);
            $data['seen_before'] = $this->seenBefore($data, $bill->id);
            $data['approve_as'] = app(BillReaderSettings::class)->approveAs();
        }

        return [
            'id' => $bill->id,
            'status' => $bill->status,
            'file_name' => $bill->file_name,
            'is_image' => str_starts_with($bill->mime_type, 'image/'),
            'error' => $bill->error,
            'sent_at' => $bill->created_at?->toIso8601String(),
            'data' => $data,
        ];
    }

    /**
     * This bill may already have been entered (owner, 2026-11-30: "if the date and all the items and
     * prices match, notify and ask to check"): a purchase with its bill number (`why` number), a purchase
     * of the same day whose lines come to the same amounts (`same`, which catches a second photo of a
     * handwritten bill with no number), or another copy still waiting on the list (`waiting`). It is
     * pointed out and asked about, never decided here: two real bills can look alike.
     *
     * @return array{why: string, purchase_id: ?int, purchase_number: ?string, purchase_date: ?string, shop: ?string, total: ?float, bill_id: ?int}|null
     */
    private function seenBefore(array $data, ?int $billId = null): ?array
    {
        $found = fn (Purchase $p, string $why): array => [
            'why' => $why,
            'purchase_id' => $p->id,
            'purchase_number' => $p->purchase_number,
            'purchase_date' => $p->purchase_date ? Carbon::parse($p->purchase_date)->toDateString() : null,
            'shop' => $p->supplier?->name ?? $p->supplier_name_text,
            'total' => round((float) $p->total, 2),
            'bill_id' => null,
        ];
        $no = trim((string) ($data['bill_no'] ?? ''));
        if ($no !== '') {
            $purchase = Purchase::query()->where('supplier_invoice_no', $no)->latest('id')->first();
            if ($purchase !== null) {
                return $found($purchase, 'number');
            }
        }

        $date = $data['date'] ?? null;
        $amounts = $this->amounts(array_column($data['lines'] ?? [], 'amount'));
        if (empty($date) || $amounts === []) {
            return null;
        }
        $total = array_sum($amounts) / 100;
        $purchases = Purchase::query()->with(['items', 'supplier'])->whereDate('purchase_date', $date)
            ->whereBetween('total', [$total - 0.05, $total + 0.05])->where('status', '!=', 'cancelled')->latest('id')->limit(20)->get();
        foreach ($purchases as $purchase) {
            if ($this->amounts($purchase->items->pluck('total_cost')->all()) === $amounts) {
                return $found($purchase, 'same');
            }
        }
        // The same bill photographed twice, neither entered yet: the older copy is the one to keep.
        $others = PurchaseBill::query()->where('status', PurchaseBill::READY)
            ->when($billId !== null, fn ($q) => $q->where('id', '<', $billId))->latest('id')->limit(50)->get();
        foreach ($others as $other) {
            $theirs = is_array($other->data) ? $other->data : [];
            if (($theirs['date'] ?? null) === $date && $this->amounts(array_column($theirs['lines'] ?? [], 'amount')) === $amounts) {
                return ['why' => 'waiting', 'purchase_id' => null, 'purchase_number' => null, 'purchase_date' => $date,
                    'shop' => (string) ($theirs['shop'] ?? ''), 'total' => round($total, 2), 'bill_id' => $other->id];
            }
        }

        return null;
    }

    /** Line amounts as a sorted list of whole laari, so two bills' lines compare whatever their order. */
    private function amounts(array $values): array
    {
        $out = array_map(fn ($v) => (int) round((float) $v * 100), $values);
        sort($out);

        return $out;
    }

    /** A person looked and says this is another bill than the one it resembles. */
    public function differentBill(PurchaseBill $bill): void
    {
        $data = $bill->data;
        $data['different_ok'] = true;
        $bill->forceFill(['data' => $data])->save();
    }

    /** What is on file, so a line can be matched to an item and a shop to a supplier. */
    public function context(): string
    {
        $items = InventoryItem::query()->where('is_active', true)->with('purchaseUnits')->orderBy('id')->get();
        $rows = $items->map(function (InventoryItem $item) {
            $packs = $item->purchaseUnits
                ->map(fn ($p) => trim($p->name) . ' = ' . rtrim(rtrim((string) $p->base_units, '0'), '.') . ' ' . $item->unit)
                ->unique()->values()->all();

            return $item->id . ' | ' . $item->name . ' | ' . $item->unit . ($packs === [] ? '' : ' | packs: ' . implode('; ', $packs));
        })->all();
        $suppliers = Supplier::query()->orderBy('name')->pluck('name')->filter()->unique()->values()->all();

        return 'Our own names (the buyer on a bill, never the shop): ' . implode('; ', app(BillReaderSettings::class)->ourNames())
            . "\n\nInventory items (id | name | own unit | packs):\n" . ($rows === [] ? '(none yet)' : implode("\n", $rows))
            . "\n\nSuppliers on file:\n" . ($suppliers === [] ? '(none yet)' : implode("\n", $suppliers))
            . "\n\n" . app(BillNames::class)->hints();
    }

    /**
     * Claude's answer, held to what the form can take: known items only, a real date
     * that is not in the future, figures that are numbers, and a line whose sum does
     * not come to its amount marked for the person's eye.
     *
     * @param array<string, mixed> $raw
     * @return array<string, mixed>
     */
    /**
     * A bill whose Amount column is before GST, with the GST in a column or a row of its own: the lines come to the
     * total less the GST. The GST is put into the lines that carry it (all of them when none is marked), by their
     * share, so each line is what was paid for it and the order comes to the bill's total.
     *
     * @param list<array<string, mixed>> $lines
     * @return list<array<string, mixed>>
     */
    public static function gstIntoLines(array $lines, float $total, float $gst): array
    {
        $sum = round(array_sum(array_column($lines, 'amount')), 2);
        if ($total <= 0 || $gst <= 0 || abs($total - $sum) <= 0.05 || abs($total - $sum - $gst) > 0.05) {
            return $lines;
        }
        $taxed = array_keys(array_filter($lines, fn (array $line): bool => (bool) $line['gst'] && $line['amount'] > 0));
        if ($taxed === []) {
            $taxed = array_keys(array_filter($lines, fn (array $line): bool => $line['amount'] > 0));
        }
        $base = array_sum(array_map(fn (int $i): float => (float) $lines[$i]['amount'], $taxed));
        if ($base <= 0) {
            return $lines;
        }
        $left = $gst;
        foreach ($taxed as $n => $i) {
            // The last line takes what rounding left, so the whole GST is added and not a laari more.
            $add = $n === count($taxed) - 1 ? round($left, 2) : round($gst * $lines[$i]['amount'] / $base, 2);
            $left -= $add;
            $lines[$i]['amount'] = round($lines[$i]['amount'] + $add, 2);
            $lines[$i]['gst'] = true;
            if ($lines[$i]['quantity'] > 0) {
                $lines[$i]['unit_price'] = round($lines[$i]['amount'] / $lines[$i]['quantity'], 4);
            }
        }

        return $lines;
    }

    public function tidy(array $raw): array
    {
        $known = InventoryItem::query()->where('is_active', true)->pluck('id')->flip();
        $names = app(BillNames::class);
        $num = fn ($v): float => is_numeric($v) && (float) $v > 0 ? round((float) $v, 4) : 0.0;
        $text = fn ($v, int $max = 255): string => mb_substr(trim((string) (is_scalar($v) ? $v : '')), 0, $max);

        $lines = [];
        foreach (is_array($raw['lines'] ?? null) ? $raw['lines'] : [] as $line) {
            if (!is_array($line)) {
                continue;
            }
            $id = (int) ($line['item_id'] ?? 0);
            // A wording a person settled on an earlier bill is that item again, whatever was guessed.
            $id = $names->itemFor((string) ($line['name'] ?? '')) ?? $id;
            $qty = $num($line['quantity'] ?? 0);
            $price = $num($line['unit_price'] ?? 0);
            $amount = $num($line['amount'] ?? 0);
            $unsure = (bool) ($line['unsure'] ?? false);
            if ($qty <= 0) {
                $qty = 1.0;
                $unsure = true;
            }
            if ($price <= 0 && $amount > 0) {
                $price = round($amount / $qty, 4);
            }
            if ($amount <= 0) {
                $amount = round($qty * $price, 2);
            }
            if ($price <= 0 || abs($qty * $price - $amount) > max(0.05, $amount * 0.005)) {
                $unsure = true;
            }
            $name = $text($line['name'] ?? '');
            if ($name === '' && $id === 0) {
                continue;
            }
            $unit = mb_strtolower($text($line['unit'] ?? '', 40));
            // "Kgs." and "kilo" are kg: one spelling, so the form's unit box and the conversion both know it.
            $unit = MetricUnits::canon($unit) ?? $unit;
            // A bill that prints no unit, for a wording a person last bought by the kilo, is by the kilo again.
            if ($unit === '' && $known->has($id)) {
                $unit = (string) ($names->unitFor($name, $id) ?? '');
            }
            $lines[] = [
                'name' => $name,
                'item_id' => $known->has($id) ? $id : null,
                'brand' => $text($line['brand'] ?? '', 120),
                'new_name' => $text($line['new_name'] ?? '') ?: $name,
                'new_unit' => $text($line['new_unit'] ?? '', 40),
                'quantity' => $qty,
                'unit' => $unit,
                'pack_size' => $num($line['pack_size'] ?? 0),
                // What a pack is made of, as the bill prints it: "(24X340 GM)" is 24 inner packs of 340 g.
                'inner_per_unit' => $num($line['inner_per_unit'] ?? 0),
                'each_size' => $num($line['each_size'] ?? 0),
                'each_unit' => MetricUnits::canon($text($line['each_unit'] ?? '', 20)) ?? mb_strtolower($text($line['each_unit'] ?? '', 20)),
                'unit_price' => $price,
                'amount' => round($amount, 2),
                'gst' => (bool) ($line['gst'] ?? false),
                'unsure' => $unsure,
                // Not goods: a bag charge, delivery, a service fee. Paid for, never stocked. An item we keep is never one.
                'charge' => ((bool) ($line['charge'] ?? false) || self::saysCharge($name)) && !$known->has($id),
            ];
        }

        $lines = self::gstIntoLines($lines, round($num($raw['total'] ?? 0), 2), round($num($raw['gst_total'] ?? 0), 2));

        $date = $text($raw['date'] ?? '', 10);
        try {
            $parsed = preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ? Carbon::createFromFormat('Y-m-d', $date) : null;
            $date = $parsed !== null && $parsed->format('Y-m-d') === $date && !$parsed->isAfter(now()->endOfDay()) ? $date : null;
        } catch (Throwable) {
            $date = null;
        }

        return [
            'is_bill' => (bool) ($raw['is_bill'] ?? false),
            // The shop as the bill wrote it, kept so a name the person corrects is remembered.
            'shop_as_read' => $text($raw['shop'] ?? ''),
            // A branch's own name, once settled, is the supplier on file.
            'shop' => $names->shopFor($text($raw['shop'] ?? '')) ?? $text($raw['shop'] ?? ''),
            'bill_no' => $text($raw['bill_no'] ?? '', 64),
            'date' => $date,
            'total' => round($num($raw['total'] ?? 0), 2),
            'gst_total' => round($num($raw['gst_total'] ?? 0), 2),
            'note' => $text($raw['note'] ?? '', 300),
            'lines' => $lines,
            'lines_total' => round(array_sum(array_column($lines, 'amount')), 2),
        ];
    }

    /**
     * The file as it is sent: a PDF as it came, a photo turned the right way up and
     * brought down to a size that reads well.
     *
     * @return array{0: string, 1: string} bytes and media type
     */
    private function fileFor(PurchaseBill $bill): array
    {
        $bytes = Storage::disk('local')->get($bill->file_path);
        if ($bytes === null || $bytes === '') {
            throw new BillUnreadable('The file for this bill is gone. Send it again.');
        }
        if ($bill->mime_type === 'application/pdf') {
            return [$bytes, 'application/pdf'];
        }

        $image = @imagecreatefromstring($bytes);
        if ($image === false) {
            throw new BillUnreadable('This picture could not be opened. Send it as a JPG, a PNG or a PDF.');
        }
        $image = $this->upright($image, $bytes);
        $w = imagesx($image);
        $h = imagesy($image);
        $scale = min(1, self::MAX_EDGE / max($w, $h));
        if ($scale < 1) {
            $small = imagescale($image, (int) round($w * $scale), (int) round($h * $scale), IMG_BICUBIC);
            if ($small !== false) {
                $image = $small;
            }
        }
        ob_start();
        imagejpeg($image, null, 88);
        $jpeg = (string) ob_get_clean();

        return [$jpeg, 'image/jpeg'];
    }

    /** A phone photo says which way up it is in its EXIF; GD ignores that. */
    private function upright(\GdImage $image, string $bytes): \GdImage
    {
        if (!function_exists('exif_read_data')) {
            return $image;
        }
        $exif = @exif_read_data('data://image/jpeg;base64,' . base64_encode($bytes));
        $turn = match ((int) ($exif['Orientation'] ?? 1)) {
            3 => 180, 6 => -90, 8 => 90, default => 0,
        };
        if ($turn === 0) {
            return $image;
        }
        $turned = imagerotate($image, $turn, 0);

        return $turned === false ? $image : $turned;
    }
}
