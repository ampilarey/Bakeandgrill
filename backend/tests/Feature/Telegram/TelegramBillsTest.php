<?php

declare(strict_types=1);

namespace Tests\Feature\Telegram;

use App\Domains\Inventory\Bills\BillUnreadable;
use App\Domains\Inventory\Bills\BillVision;
use App\Models\InventoryItem;
use App\Models\Purchase;
use App\Models\PurchaseBill;
use App\Models\PurchaseReceipt;
use App\Models\TelegramBot;
use App\Models\User;
use App\Support\DeferAfterResponse;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Owner, 2026-11-15: "Can I upload and approve slip via Telegram". A photo of a
 * supplier's bill sent to the staff bot is read and comes back with Approve.
 */
class TelegramBillsTest extends TestCase
{
    use FakesTelegram;
    use RefreshDatabase;

    private TelegramBot $theBot;

    private User $owner;

    private InventoryItem $flour;

    protected function setUp(): void
    {
        parent::setUp();
        $this->roles();
        $this->fakeTelegram();
        Storage::fake('local');
        $this->theBot = $this->bot();
        $this->owner = $this->staff('owner', '+9607820288', 'Ahmed');
        $this->link($this->theBot, $this->owner, '5550001');
        $this->flour = InventoryItem::create(['name' => 'Flour', 'unit' => 'kg', 'unit_cost' => 10, 'is_active' => true]);
    }

    /** Each photo is a different file. */
    public static int $n = 0;

    private function reader(array|BillUnreadable $answer, bool $enabled = true): void
    {
        $this->app->instance(BillVision::class, new class($answer, $enabled) extends BillVision
        {
            public function __construct(private array|BillUnreadable $answer, private bool $on) {}

            public function enabled(): bool
            {
                return $this->on;
            }

            public function read(string $bytes, string $mime, string $context, ?string $provider = null, int $timeout = 150): array
            {
                if ($this->answer instanceof BillUnreadable) {
                    throw $this->answer;
                }

                return $this->answer;
            }
        });
    }

    private function answer(array $lines = [], array $over = []): array
    {
        return array_merge([
            'is_bill' => true, 'shop' => 'Agora', 'bill_no' => 'INV-77', 'date' => now()->subDay()->toDateString(),
            'total' => 110.0, 'gst_total' => 0, 'note' => '',
            'lines' => $lines ?: [
                ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => false],
            ],
        ], $over);
    }

    private function photo(string $chat = '5550001'): void
    {
        self::$n++;
        $this->postJson('/api/telegram/webhook/' . $this->theBot->id, [
            'update_id' => 900000 + self::$n,
            'message' => [
                'message_id' => 7000 + self::$n,
                'chat' => ['id' => (int) $chat, 'type' => 'private'],
                'from' => ['id' => (int) $chat, 'first_name' => 'Tester'],
                'photo' => [['file_id' => 'small', 'file_size' => 900], ['file_id' => 'big-' . self::$n, 'file_size' => 90000]],
            ],
        ], ['X-Telegram-Bot-Api-Secret-Token' => $this->theBot->webhook_secret])->assertOk();
        DeferAfterResponse::flushTestingCallbacks();
    }

    /** The card as last redrawn in place. */
    private function lastEdit(): array
    {
        $edits = array_values(array_filter($this->telegramCalls, fn (array $c) => $c['method'] === 'editMessageText'));

        return end($edits)['params'];
    }

    private function press(string $data, string $chat = '5550001'): void
    {
        $this->telegramButton($this->theBot, $chat, $data)->assertOk();
        DeferAfterResponse::flushTestingCallbacks();
    }

    public function test_a_photo_is_read_and_comes_back_with_approve(): void
    {
        $this->reader($this->answer());
        $this->photo();

        $bill = PurchaseBill::firstOrFail();
        $this->assertSame('ready', $bill->status);
        $this->assertNotNull($bill->telegram_told_at);
        // The largest size of the photo was the one fetched.
        $this->assertContains('big-' . self::$n, array_map(fn ($c) => $c['params']['file_id'] ?? null, $this->telegramCalls));

        $sent = $this->sent('5550001');
        $this->assertStringContainsString('Got the bill', $sent[count($sent) - 2]['text']);
        $card = end($sent);
        // Laid out as the manual order's form: who, when, the lines, the total, Did you pay?
        $this->assertStringContainsString('<b>Bought from:</b> Agora', $card['text']);
        $this->assertStringContainsString('<b>Purchase date:</b> ' . now()->subDay()->format('D j M Y'), $card['text']);
        $this->assertStringContainsString('<b>Bill no.:</b> INV-77', $card['text']);
        $this->assertStringContainsString('<b>1. Flour</b>', $card['text']);
        $this->assertStringContainsString('5 kg × MVR 22.00 = <b>MVR 110.00</b>', $card['text']);
        $this->assertStringContainsString('On the bill: WHEAT FLOUR 1KG', $card['text']);
        $this->assertStringContainsString('<b>Order total: MVR 110.00</b>', $card['text']);
        $this->assertStringContainsString('The same as the bill', $card['text']);
        $this->assertStringContainsString('<b>Did you pay?</b>', $card['text']);
        $buttons = collect($card['reply_markup']['inline_keyboard'])->flatten(1);
        $this->assertSame('pba:' . $bill->id, $buttons->firstWhere('text', '✅ Approve: paid in cash')['callback_data']);
        $this->assertNotNull($buttons->firstWhere('text', 'Open in Admin')['url']);
    }

    public function test_approve_makes_the_purchase_received_and_paid_with_the_bill_as_its_receipt(): void
    {
        $this->reader($this->answer());
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pba:' . $bill->id);

        $purchase = Purchase::with('items')->firstOrFail();
        $this->assertSame('received', $purchase->status);
        $this->assertEquals(110, $purchase->total);
        $this->assertEquals(110, $purchase->paid_amount);
        $this->assertSame('INV-77', $purchase->supplier_invoice_no);
        $this->assertSame($this->owner->id, $purchase->user_id);
        $this->assertEquals(5, $this->flour->fresh()->current_stock);
        $this->assertSame('done', $bill->fresh()->status);
        $this->assertSame($bill->file_path, PurchaseReceipt::where('purchase_id', $purchase->id)->value('file_path'));
        $edit = collect($this->telegramCalls)->last(fn ($c) => $c['method'] === 'editMessageText');
        $this->assertStringContainsString('made and received', $edit['params']['text']);

        // A second press makes nothing more.
        $this->press('pba:' . $bill->id);
        $this->assertSame(1, Purchase::count());
    }

    public function test_not_paid_yet_leaves_it_owed(): void
    {
        $this->reader($this->answer());
        $this->photo();
        $this->press('pbn:' . PurchaseBill::firstOrFail()->id);

        $purchase = Purchase::firstOrFail();
        $this->assertSame('received', $purchase->status);
        $this->assertEquals(0, (float) $purchase->paid_amount);
    }

    public function test_a_bill_that_needs_a_person_has_no_approve_and_a_forged_press_is_refused(): void
    {
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => true],
        ], ['total' => 300]));
        $this->photo();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('Before this can be approved', $card['text']);
        $this->assertStringContainsString('Item 1 was hard to read (marked ⚠)', $card['text']);
        $this->assertStringContainsString('The items come to MVR 110.00 but the bill says MVR 300.00', $card['text']);
        $this->assertStringNotContainsString('pba:', json_encode($card['reply_markup']));

        $this->press('pba:' . PurchaseBill::firstOrFail()->id);
        $this->assertSame(0, Purchase::count());
    }

    /** Owner, 2026-11-15: a bill for a product not in the inventory sent them to Admin. */
    public function test_a_new_product_in_a_pack_the_bill_sizes_is_added_and_approved_in_one_tap(): void
    {
        $this->reader($this->answer([
            ['name' => 'Microwave PP Round Container 525ml -50pcs', 'item_id' => 0, 'new_name' => 'Microwave container 525ml', 'new_unit' => 'piece', 'quantity' => 1, 'unit' => 'bundle', 'pack_size' => 50, 'unit_price' => 135, 'amount' => 135, 'gst' => false, 'unsure' => false],
        ], ['shop' => 'Guest Box', 'total' => 135]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        // A new item's unit is the bill's guess, said with its pack, and waits for one yes (owner, 2026-12-04).
        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('1 item is new', $card['text']);
        $this->assertStringContainsString('1. Microwave container 525ml: <b>piece</b> (1 bundle = 50 piece)', $card['text']);
        $this->assertStringNotContainsString('pba:', json_encode($card['reply_markup']));
        $this->press('pba:' . $bill->id);
        $this->assertSame(0, Purchase::count());
        $this->press('pby:' . $bill->id);
        $card = $this->lastEdit();
        $this->assertStringContainsString('Approving also sets up', $card['text']);
        $this->assertStringContainsString('New item in your inventory: <b>Microwave container 525ml</b>, counted in piece', $card['text']);
        $this->assertStringContainsString('1 bundle of Microwave container 525ml = 50 piece', $card['text']);
        $this->assertStringContainsString('<b>1. Microwave container 525ml</b> · 🆕 not in inventory', $card['text']);
        $this->assertStringContainsString('Pack: 1 bundle = 50 piece, so 50 piece at MVR 2.70 each', $card['text']);
        $this->assertSame('pba:' . $bill->id, collect($card['reply_markup']['inline_keyboard'])->flatten(1)->firstWhere('text', '✅ Add and approve: paid in cash')['callback_data']);
        // Nothing is added until the press.
        $this->assertSame(1, InventoryItem::count());

        $this->press('pba:' . $bill->id);

        $item = InventoryItem::where('name', 'Microwave container 525ml')->firstOrFail();
        $this->assertSame('piece', $item->unit);
        $this->assertEquals(50, $item->purchaseUnits()->where('name', 'Bundle')->value('base_units'));
        $purchase = Purchase::firstOrFail();
        $this->assertSame('received', $purchase->status);
        $this->assertEquals(135, $purchase->total);
        $this->assertEquals(50, $item->fresh()->current_stock);
        $this->assertSame('done', $bill->fresh()->status);
    }

    public function test_a_pack_the_bill_does_not_size_is_asked_for_and_then_approved(): void
    {
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR SACK', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 2, 'unit' => 'sack', 'pack_size' => 0, 'unit_price' => 500, 'amount' => 1000, 'gst' => false, 'unsure' => false],
        ], ['total' => 1000]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('how many kg are in one <b>sack</b> of Flour?', $card['text']);
        $this->assertStringNotContainsString('pba:', json_encode($card['reply_markup']));
        // Approve before the size is said makes nothing.
        $this->press('pba:' . $bill->id);
        $this->assertSame(0, Purchase::count());

        $this->press('pbs:' . $bill->id . '.0');
        $this->assertStringContainsString('Send just the number', $this->lastText('5550001'));
        $this->telegramText($this->theBot, '5550001', 'fifty')->assertOk();
        $this->assertStringContainsString('Just the number, please', $this->lastText('5550001'));
        $this->telegramText($this->theBot, '5550001', '25')->assertOk();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('1 sack of Flour = 25 kg', $card['text']);
        $this->press('pba:' . $bill->id);

        $this->assertEquals(25, $this->flour->purchaseUnits()->where('name', 'Sack')->value('base_units'));
        $this->assertEquals(50, $this->flour->fresh()->current_stock);
        $this->assertEquals(1000, Purchase::firstOrFail()->total);
    }

    public function test_someone_who_may_not_add_inventory_items_is_sent_to_admin_for_a_new_product(): void
    {
        $this->reader($this->answer([
            ['name' => 'CONTAINER', 'item_id' => 0, 'new_name' => 'Container', 'new_unit' => 'piece', 'quantity' => 1, 'unit' => '', 'pack_size' => 0, 'unit_price' => 135, 'amount' => 135, 'gst' => false, 'unsure' => false],
        ], ['total' => 135]));
        $buyer = $this->staff('staff', '+9607001009', 'Buyer');
        $buyer->grantPermission('suppliers.purchases');
        $this->link($this->theBot, $buyer, '5550009');

        $this->photo('5550009');

        $card = $this->lastText('5550009');
        $this->assertStringContainsString('Before this can be approved', $card);
        $this->assertStringContainsString('1 line is not in your inventory.', $card);
        $this->press('pba:' . PurchaseBill::firstOrFail()->id, '5550009');
        $this->assertSame(0, Purchase::count());
        $this->assertSame(1, InventoryItem::count());
    }

    public function test_a_bill_that_cannot_be_read_says_so_and_remove_takes_it_away(): void
    {
        $this->reader(new BillUnreadable('Nothing on this could be read as a bill.'));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertSame('failed', $bill->status);
        $this->assertStringContainsString('could not be read', $this->lastText('5550001'));

        $this->press('pbr:' . $bill->id);
        $this->assertSame(0, PurchaseBill::count());
        Storage::disk('local')->assertMissing($bill->file_path);
    }

    public function test_someone_who_cannot_enter_purchases_is_told_and_nothing_is_kept(): void
    {
        $this->reader($this->answer());
        $cashier = $this->staff('staff', '+9607001001', 'Mariyam');
        $this->link($this->theBot, $cashier, '5550002');

        $this->photo('5550002');
        $this->assertSame(0, PurchaseBill::count());
        $this->assertStringContainsString('cannot enter purchases', $this->lastText('5550002'));

        // Nor can they press a button on someone else's bill.
        $this->photo();
        $this->press('pba:' . PurchaseBill::firstOrFail()->id, '5550002');
        $this->assertSame(0, Purchase::count());
    }

    public function test_without_a_key_the_bot_says_where_to_set_one(): void
    {
        $this->reader($this->answer(), enabled: false);
        $this->photo();
        $this->assertSame(0, PurchaseBill::count());
        $this->assertStringContainsString('System → Integrations → API keys', $this->lastText('5550001'));
    }

    /** Owner, 2026-11-30: "many items are listed in kg but in the system I use gram". */
    public function test_a_bill_in_kilos_goes_onto_an_item_counted_in_grams_with_no_pack_and_no_question(): void
    {
        $sugar = InventoryItem::create(['name' => 'Sugar', 'unit' => 'g', 'is_active' => true]);
        $this->reader($this->answer([
            ['name' => 'SUGAR WHITE', 'item_id' => $sugar->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 2, 'unit' => 'Kgs', 'pack_size' => 0, 'unit_price' => 90, 'amount' => 180, 'gst' => false, 'unsure' => false],
        ], ['total' => 180]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('2 kg × MVR 90.00', $card);
        $this->assertStringContainsString('Goes in as <b>2000 g</b> at MVR 0.09 a g', $card);
        $this->assertStringNotContainsString('how many g are in one', $card);

        $this->press('pba:' . $bill->id);

        $this->assertEquals(2000, $sugar->fresh()->current_stock);
        $this->assertSame(0, $sugar->purchaseUnits()->count());
        $line = Purchase::firstOrFail()->items()->firstOrFail();
        $this->assertEquals(2000, $line->quantity);
        $this->assertEquals(0.09, (float) $line->unit_cost);
        $this->assertEquals(180, (float) $line->total_cost);
    }

    public function test_a_price_far_from_last_time_stops_approve_until_it_is_fixed_and_the_unit_is_remembered(): void
    {
        $sugar = InventoryItem::create(['name' => 'Sugar', 'unit' => 'g', 'is_active' => true]);
        $before = Purchase::create(['purchase_number' => 'PO-OLD', 'status' => 'received', 'purchase_date' => now()->subWeek()->toDateString(), 'subtotal' => 90, 'tax_amount' => 0, 'total' => 90]);
        $before->items()->create(['inventory_item_id' => $sugar->id, 'quantity' => 1000, 'unit_cost' => 0.09, 'total_cost' => 90]);
        // The bill prints no unit: read as 2 g at MVR 90 each.
        $line = ['name' => 'SUGAR WHITE', 'item_id' => $sugar->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 2, 'unit' => '', 'pack_size' => 0, 'unit_price' => 90, 'amount' => 180, 'gst' => false, 'unsure' => false];
        $this->reader($this->answer([$line], ['total' => 180]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('⚠ Last time it cost MVR 0.09 a g: this is about 1000 times more', $card['text']);
        $this->assertStringContainsString('Check the prices marked ⚠ first', $card['text']);
        $this->assertStringNotContainsString('pba:', json_encode($card['reply_markup']));
        $this->press('pba:' . $bill->id);
        $this->assertSame(1, Purchase::count());

        // Fix by buttons: what is wrong, which part, then only the value is typed.
        $this->press('pbf:' . $bill->id);
        $menu = $this->sent('5550001');
        $menu = end($menu);
        $this->assertStringContainsString('What is wrong?', $menu['text']);
        $this->assertSame('pbi:' . $bill->id . '.0', collect($menu['reply_markup']['inline_keyboard'])->flatten(1)->firstWhere('text', '1. Sugar')['callback_data']);
        $this->press('pbi:' . $bill->id . '.0');
        $this->assertStringContainsString('<b>1. Sugar</b>: what is wrong?', $this->lastEdit()['text']);
        $this->assertStringContainsString('pbm:' . $bill->id . '.0.unit', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbm:' . $bill->id . '.0.unit');
        $this->assertStringContainsString('Sugar: which unit is the quantity (2) in? Tap it.', $this->lastEdit()['text']);
        $this->assertStringContainsString('"kg"', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbq:' . $bill->id . '.0.1');
        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('Goes in as <b>2000 g</b>', $card['text']);
        $this->assertStringNotContainsString('⚠ Last time', $card['text']);
        $this->press('pba:' . $bill->id);
        $this->assertEquals(2000, $sugar->fresh()->current_stock);

        // The same wording with no unit on the next bill is by the kilo again.
        $this->reader($this->answer([$line], ['total' => 180, 'bill_no' => 'INV-78']));
        $this->photo();
        $this->assertSame('kg', PurchaseBill::query()->latest('id')->firstOrFail()->data['lines'][0]['unit']);
    }

    public function test_prices_that_are_right_are_said_so_and_then_approved(): void
    {
        $before = Purchase::create(['purchase_number' => 'PO-OLD', 'status' => 'received', 'purchase_date' => now()->subWeek()->toDateString(), 'subtotal' => 10, 'tax_amount' => 0, 'total' => 10]);
        $before->items()->create(['inventory_item_id' => $this->flour->id, 'quantity' => 5, 'unit_cost' => 2, 'total_cost' => 10]);
        $this->reader($this->answer());
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertStringContainsString('11 times more', $this->lastText('5550001'));

        $this->press('pbk:' . $bill->id);
        $this->assertStringContainsString('pba:' . $bill->id, json_encode($this->lastEdit()['reply_markup']));
        $this->press('pba:' . $bill->id);
        $this->assertSame(2, Purchase::count());
    }

    public function test_fix_changes_the_shop_the_item_and_the_figures_and_says_what_it_did_not_understand(): void
    {
        $rice = InventoryItem::create(['name' => 'Basmati rice', 'unit' => 'kg', 'is_active' => true]);
        InventoryItem::create(['name' => 'Red rice', 'unit' => 'kg', 'is_active' => true]);
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => true],
            ['name' => 'B/RICE', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 1, 'unit' => '', 'pack_size' => 0, 'unit_price' => 40, 'amount' => 40, 'gst' => false, 'unsure' => false],
            ['name' => 'CARRIER BAG', 'item_id' => 0, 'new_name' => 'Carrier bag', 'new_unit' => 'piece', 'quantity' => 1, 'unit' => '', 'pack_size' => 0, 'unit_price' => 2, 'amount' => 2, 'gst' => false, 'unsure' => false],
        ], ['total' => 152]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        // Hard to read: Fix is offered where it used to say only "open Admin".
        $card = $this->sent('5550001');
        $this->assertStringContainsString('pbf:' . $bill->id, json_encode(end($card)['reply_markup']));

        $this->press('pbf:' . $bill->id);
        $this->telegramText($this->theBot, '5550001', "shop STO Trading\n1 ok\n2 item rice\n2 qty 2\n3 remove\n9 qty 4\nhello there")->assertOk();

        $texts = array_column($this->sent('5550001'), 'text');
        $said = html_entity_decode($texts[count($texts) - 2]);
        $this->assertStringContainsString('several items fit "rice": Basmati rice, Red rice', $said);
        $this->assertStringContainsString('There is no line 9.', $said);
        $this->assertStringContainsString('Not understood: "hello there"', $said);
        $data = $bill->fresh()->data;
        $this->assertSame('STO Trading', $data['shop']);
        $this->assertFalse($data['lines'][0]['unsure']);
        $this->assertCount(2, $data['lines']);
        $this->assertEquals(80, $data['lines'][1]['amount']);
        $this->assertEquals(190, $data['lines_total']);

        $this->press('pbf:' . $bill->id);
        $this->telegramText($this->theBot, '5550001', "2 item basmati rice\ntotal 190")->assertOk();
        $this->assertSame($rice->id, $bill->fresh()->data['lines'][1]['item_id']);
        $this->press('pba:' . $bill->id);
        $purchase = Purchase::firstOrFail();
        $this->assertEquals(190, (float) $purchase->total);
        $this->assertEquals(2, $rice->fresh()->current_stock);
    }

    public function test_approve_saves_a_draft_when_the_owner_set_it_so(): void
    {
        app(\App\Domains\Inventory\Bills\BillReaderSettings::class)->setApproveAs('draft');
        $this->reader($this->answer());
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertStringContainsString('saves the purchase order as a draft', $this->lastText('5550001'));

        $this->press('pba:' . $bill->id);

        $purchase = Purchase::firstOrFail();
        $this->assertSame('draft', $purchase->status);
        $this->assertEquals(0, (float) $this->flour->fresh()->current_stock);
        $this->assertStringContainsString('saved as a draft', $this->lastEdit()['text']);
        $this->assertSame('done', $bill->fresh()->status);
    }

    /** Owner, 2026-11-30: "(24X340 GM)… it didn't say how many sausages is one pack. Its 10. Its unit is pcs." */
    public function test_a_carton_the_bill_spells_out_asks_only_what_one_inner_pack_holds(): void
    {
        $sausage = InventoryItem::create(['name' => 'Chicken Sausage', 'unit' => 'piece', 'is_active' => true]);
        $line = ['name' => 'CHICKEN SAUSAGES FRANGOSUL (24X340 GM)', 'item_id' => $sausage->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 1, 'unit' => 'ctn', 'pack_size' => 24,
            'inner_per_unit' => 24, 'each_size' => 340, 'each_unit' => 'GM', 'unit_price' => 480, 'amount' => 480, 'gst' => true, 'unsure' => false];
        $this->reader($this->answer([$line], ['total' => 480]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('On the bill: 1 ctn = 24 packs of 340 g', $card);
        // The reader's "24" is packs, not sausages: it is not taken as the carton's size.
        $this->assertStringContainsString('how many piece are in one <b>340 g pack</b> of Chicken Sausage?', $card);
        $this->press('pba:' . $bill->id);
        $this->assertSame(0, Purchase::count());

        // Fix something says the very line to send for this bill, and it works.
        // By Fix: the item, then "How many in one 340 g pack", then just the number.
        $this->press('pbf:' . $bill->id);
        $this->press('pbi:' . $bill->id . '.0');
        $this->assertStringContainsString('How many in one 340 g pack', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbm:' . $bill->id . '.0.each');
        $this->assertStringContainsString('how many piece are in one 340 g pack? Type just the number', $this->lastEdit()['text']);
        $this->telegramText($this->theBot, '5550001', '10')->assertOk();
        $this->assertStringContainsString('Pack: 1 ctn = 240 piece, so 240 piece at MVR 2.00 each', $this->lastText('5550001'));
        $this->press('pba:' . $bill->id);

        $this->assertEquals(240, $sausage->fresh()->current_stock);
        $this->assertEquals(240, $sausage->purchaseUnits()->where('name', 'Ctn')->value('base_units'));
        $this->assertEquals(10, $sausage->purchaseUnits()->where('name', '340 g pack')->value('base_units'));

        // A box of 12 of the same packs later: nothing is asked.
        $this->reader($this->answer([array_merge($line, ['unit' => 'box', 'pack_size' => 0, 'inner_per_unit' => 12, 'unit_price' => 240, 'amount' => 240])], ['total' => 240, 'bill_no' => 'INV-90']));
        $this->photo();
        $this->assertStringContainsString('Pack: 1 box = 120 piece', $this->lastText('5550001'));
    }

    public function test_a_new_item_counted_by_weight_takes_its_size_from_the_bill(): void
    {
        $this->reader($this->answer([
            ['name' => 'SYNTHETIC VINEGAR YAKIN (6X3 KG)', 'item_id' => 0, 'new_name' => 'Synthetic Vinegar', 'new_unit' => 'bottle', 'quantity' => 1, 'unit' => '', 'pack_size' => 0,
                'inner_per_unit' => 1, 'each_size' => 3, 'each_unit' => 'kg', 'unit_price' => 95, 'amount' => 95, 'gst' => true, 'unsure' => false],
        ], ['total' => 95]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertStringContainsString('On the bill: each is 3 kg', $this->lastText('5550001'));

        // Counted in grams: the one bottle stays one bottle, of 3000 g.
        $this->press('pbu:' . $bill->id . '.0.g');
        $card = $this->lastEdit();
        $this->assertStringContainsString('1 bottle of Synthetic Vinegar = 3000 g', $card['text']);
        $this->press('pba:' . $bill->id);

        $item = InventoryItem::where('name', 'Synthetic Vinegar')->firstOrFail();
        $this->assertSame('g', $item->unit);
        $this->assertEquals(3000, $item->fresh()->current_stock);
        $this->assertEquals(95, (float) Purchase::firstOrFail()->total);
    }

    /** Owner, 2026-11-30: "This bottom part (g, kg ....) is for item 1 or 2?", and "btl" was not taken as a bottle. */
    public function test_the_unit_buttons_say_which_item_they_are_for_and_btl_is_a_bottle(): void
    {
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => false],
            ['name' => 'SYNTHETIC VINEGAR YAKIN (6X3 KG)', 'item_id' => 0, 'new_name' => 'Synthetic Vinegar', 'new_unit' => 'bottle', 'quantity' => 1, 'unit' => 'BTL', 'pack_size' => 0,
                'inner_per_unit' => 1, 'each_size' => 3, 'each_unit' => 'kg', 'unit_price' => 95, 'amount' => 95, 'gst' => true, 'unsure' => false],
        ], ['total' => 205]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        // Picking by hand is still there behind the one yes.
        $this->press('pbw:' . $bill->id);
        $card = $this->lastEdit();
        $this->assertStringContainsString('The buttons below are for item 2, Synthetic Vinegar.', $card['text']);
        $this->assertStringNotContainsString('is not known yet', $card['text']);
        $this->assertSame('2: bottle', collect($card['reply_markup']['inline_keyboard'])->flatten(1)->firstWhere('callback_data', 'pbu:' . $bill->id . '.1.bottle')['text']);

        $this->press('pbu:' . $bill->id . '.1.bottle');
        $this->press('pba:' . $bill->id);
        $item = InventoryItem::where('name', 'Synthetic Vinegar')->firstOrFail();
        $this->assertEquals(1, $item->fresh()->current_stock);
        $this->assertSame(0, $item->purchaseUnits()->count());
    }

    /** Owner, 2026-11-30: "One item at a time. Or when clicked fix, what to fix, then I can write easily". */
    public function test_questions_go_item_by_item_and_fix_is_buttons_then_one_value(): void
    {
        $sausage = InventoryItem::create(['name' => 'Chicken Sausage', 'unit' => 'piece', 'is_active' => true]);
        $rice = InventoryItem::create(['name' => 'Basmati rice', 'unit' => 'kg', 'is_active' => true]);
        $this->reader($this->answer([
            ['name' => 'CHICKEN SAUSAGES (24X340 GM)', 'item_id' => $sausage->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 1, 'unit' => 'ctn', 'pack_size' => 0,
                'inner_per_unit' => 24, 'each_size' => 340, 'each_unit' => 'g', 'unit_price' => 480, 'amount' => 480, 'gst' => true, 'unsure' => false],
            ['name' => 'VINEGAR', 'item_id' => 0, 'new_name' => 'Vinegar', 'new_unit' => 'bottle', 'quantity' => 1, 'unit' => 'btl', 'pack_size' => 0, 'unit_price' => 95, 'amount' => 95, 'gst' => true, 'unsure' => false],
        ], ['total' => 575]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        // Item 1's question comes before item 2's.
        $card = $this->lastText('5550001');
        $this->assertStringContainsString('Item 1, Chicken Sausage.', $card);
        $this->assertStringNotContainsString('The buttons below are for item 2', $card);

        // The shop, by its button.
        $this->press('pbf:' . $bill->id);
        $this->press('pbm:' . $bill->id . '.0.shop');
        $this->assertStringContainsString('right name', $this->lastEdit()['text']);
        $this->telegramText($this->theBot, '5550001', 'Happy Market')->assertOk();
        $this->assertSame('Happy Market', $bill->fresh()->data['shop']);

        // Item 2 is one already on file, then a new one again by typing "new".
        $this->press('pbf:' . $bill->id);
        $this->press('pbi:' . $bill->id . '.1');
        $this->press('pbm:' . $bill->id . '.1.item');
        $this->telegramText($this->theBot, '5550001', 'basmati rice')->assertOk();
        $this->assertSame($rice->id, $bill->fresh()->data['lines'][1]['item_id']);
        $this->press('pbm:' . $bill->id . '.1.item');
        $this->telegramText($this->theBot, '5550001', 'new White vinegar')->assertOk();
        $this->assertNull($bill->fresh()->data['lines'][1]['item_id']);
        $this->assertSame('White vinegar', $bill->fresh()->data['lines'][1]['new_name']);

        // Take it off with one tap.
        $this->press('pbm:' . $bill->id . '.1.remove');
        $this->assertCount(1, $bill->fresh()->data['lines']);
    }

    /** Owner, 2026-11-30: "it clearly says uom is btl, and qty is 1. So can ask how many ml in 3 kg bottles". */
    public function test_a_bottle_sized_by_weight_for_an_item_counted_in_ml_is_asked_as_a_bottle_with_the_litre_offered(): void
    {
        $this->reader($this->answer([
            ['name' => 'SYNTHETIC VINEGAR YAKIN (6X3 KG)', 'item_id' => 0, 'new_name' => 'Synthetic Vinegar', 'new_unit' => 'bottle', 'quantity' => 1, 'unit' => 'BTL', 'pack_size' => 0,
                'inner_per_unit' => 1, 'each_size' => 3, 'each_unit' => 'kg', 'unit_price' => 95, 'amount' => 95, 'gst' => true, 'unsure' => false],
        ], ['total' => 95]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pbu:' . $bill->id . '.0.ml');
        $card = $this->lastEdit();
        $this->assertStringContainsString('how many ml are in one <b>bottle (3 kg)</b> of Synthetic Vinegar?', $card['text']);
        $this->assertStringContainsString('3 kg is about 3000 ml', $card['text']);
        $this->assertStringNotContainsString('3 kg pack', $card['text']);
        $this->assertSame('pbv:' . $bill->id . '.0', collect($card['reply_markup']['inline_keyboard'])->flatten(1)->firstWhere('text', 'It is 3000 ml')['callback_data']);

        $this->press('pbv:' . $bill->id . '.0');
        $this->assertStringContainsString('= 3000 ml', $this->lastEdit()['text']);
        $this->press('pba:' . $bill->id);
        $item = InventoryItem::where('name', 'Synthetic Vinegar')->firstOrFail();
        $this->assertSame('ml', $item->unit);
        $this->assertEquals(3000, $item->fresh()->current_stock);
    }

    /** Owner, 2026-11-30: "If the date and all the items and prices match, notify and ask to check". */
    public function test_a_second_photo_of_a_bill_is_pointed_out_and_asked_about_before_anything_is_entered(): void
    {
        // A handwritten bill: no number to go by.
        $answer = $this->answer([], ['bill_no' => '']);
        $this->reader($answer);
        $this->photo();
        $first = PurchaseBill::firstOrFail();
        $this->press('pba:' . $first->id);
        $purchase = Purchase::firstOrFail();

        // The same bill photographed again: same day, same line amounts.
        $this->photo();
        $second = PurchaseBill::query()->latest('id')->firstOrFail();
        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('This may already be entered.', $card['text']);
        $this->assertStringContainsString('The same date and the same item amounts are on purchase order ' . $purchase->purchase_number, $card['text']);
        $this->assertStringNotContainsString('pba:', json_encode($card['reply_markup']));
        $this->press('pba:' . $second->id);
        $this->assertSame(1, Purchase::count());

        // Really another bill: said so, and it goes on as any bill does.
        $this->press('pbd:' . $second->id);
        $this->assertStringContainsString('pba:' . $second->id, json_encode($this->lastEdit()['reply_markup']));
        $this->press('pba:' . $second->id);
        $this->assertSame(2, Purchase::count());
    }

    public function test_the_same_bill_number_asks_too_and_two_copies_waiting_point_at_each_other(): void
    {
        $this->reader($this->answer());
        $this->photo();
        $this->photo();
        [$one, $two] = PurchaseBill::query()->orderBy('id')->get()->all();
        // Neither is entered yet: the later copy says the earlier is waiting.
        $this->assertStringContainsString('This may be the same bill sent twice.', $this->lastText('5550001'));
        $this->assertSame([], app(\App\Domains\Inventory\Bills\BillReader::class)->review($one)['same_bill']);

        $this->press('pba:' . $one->id);
        $this->assertSame('number', app(\App\Domains\Inventory\Bills\BillReader::class)->review($two->fresh())['same_bill'][0]);
        $this->press('pba:' . $two->id);
        $this->assertSame(1, Purchase::count());

        // A different day and different amounts is no match.
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 3, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 66, 'gst' => false, 'unsure' => false],
        ], ['bill_no' => '', 'total' => 66]));
        $this->photo();
        $this->assertStringNotContainsString('This may', $this->lastText('5550001'));
    }

    /** Owner, 2026-12-02: "Remove 90 days limit", of a bill from the year before that the bot refused. */
    public function test_a_year_old_bill_is_approved_with_its_date_pointed_out(): void
    {
        $old = now()->subDays(380)->toDateString();
        $this->reader($this->answer([], ['date' => $old]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertStringContainsString('⚠ This date is 1 year back.', $this->lastText('5550001'));

        $this->press('pba:' . $bill->id);

        $purchase = Purchase::firstOrFail();
        $this->assertSame($old, \Carbon\Carbon::parse($purchase->purchase_date)->toDateString());
        $this->assertEquals(5, $this->flour->fresh()->current_stock);
    }

    /** Owner, 2026-12-04, of "Bitter Lemon 330ml x 24 can": "Clearly it says 24 can… just can ask for confirmation". */
    public function test_cases_of_cans_are_new_items_with_one_yes_and_no_question_about_the_can(): void
    {
        $can = fn (string $name, string $new, int $n, int $ml, float $price) => ['name' => $name, 'item_id' => 0, 'new_name' => $new, 'new_unit' => 'can', 'quantity' => 1, 'unit' => 'case', 'pack_size' => 0,
            'inner_per_unit' => $n, 'each_size' => $ml, 'each_unit' => 'ml', 'unit_price' => $price, 'amount' => $price, 'gst' => true, 'unsure' => false];
        $this->reader($this->answer([
            $can('Bitter Lemon 330ml x 24 can', 'Bitter Lemon 330 ml', 24, 330, 300),
            $can('Fanta Orange 185ml x 28 can', 'Fanta Orange 185 ml', 28, 185, 220),
        ], ['total' => 520]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        // One question for both, with what the bill says about each.
        $card = $this->lastText('5550001');
        $this->assertStringContainsString('2 items are new', $card);
        $this->assertStringContainsString('1. Bitter Lemon 330 ml: <b>can</b> (1 case = 24 can)', $card);
        $this->assertStringContainsString('2. Fanta Orange 185 ml: <b>can</b> (1 case = 28 can)', $card);
        $this->assertStringNotContainsString('is not known yet', $card);

        $this->press('pby:' . $bill->id);
        $card = $this->lastEdit()['text'];
        // Nothing asked about what a 330 ml pack holds: a can is a can.
        $this->assertStringNotContainsString('how many can', $card);
        $this->assertStringContainsString('Pack: 1 case = 24 can, so 24 can at MVR 12.50 each', $card);

        $this->press('pba:' . $bill->id);
        $this->assertSame(1, Purchase::count());
        $lemon = InventoryItem::where('name', 'Bitter Lemon 330 ml')->firstOrFail();
        $this->assertSame('can', $lemon->unit);
        $this->assertEquals(24, $lemon->current_stock);
        $this->assertEquals(24, $lemon->purchaseUnits()->where('name', 'Case')->value('base_units'));
        // No made-up "330 ml pack" beside the case.
        $this->assertSame(1, $lemon->purchaseUnits()->count());
        $this->assertEquals(28, InventoryItem::where('name', 'Fanta Orange 185 ml')->firstOrFail()->current_stock);
    }

    public function test_the_units_can_still_be_picked_by_hand_and_a_piece_is_offered_as_one(): void
    {
        $this->reader($this->answer([
            ['name' => 'Juice 200ml x 24', 'item_id' => 0, 'new_name' => 'Juice 200 ml', 'new_unit' => 'can', 'quantity' => 1, 'unit' => 'case', 'pack_size' => 0,
                'inner_per_unit' => 24, 'each_size' => 200, 'each_unit' => 'ml', 'unit_price' => 240, 'amount' => 240, 'gst' => true, 'unsure' => false],
        ], ['total' => 240]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();
        $this->assertStringContainsString('1 item is new', $this->lastText('5550001'));

        // Not a can for us: pick the unit, as before.
        $this->press('pbw:' . $bill->id);
        $this->assertStringContainsString('The buttons below are for item 1', $this->lastEdit()['text']);
        $this->press('pbu:' . $bill->id . '.0.piece');
        // A piece is not surely the pack itself, so it is asked, with one tap for "it is one".
        $this->assertStringContainsString('how many piece are in one <b>200 ml pack</b>', $this->lastEdit()['text']);
        $this->assertStringContainsString('One 200 ml pack is 1 piece', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbo:' . $bill->id . '.0');
        $this->assertStringContainsString('Pack: 1 case = 24 piece', $this->lastEdit()['text']);
        $this->press('pba:' . $bill->id);
        $this->assertEquals(24, InventoryItem::where('name', 'Juice 200 ml')->firstOrFail()->current_stock);
    }

    /** Owner, 2026-12-05: a shop's bag charge was read as a new item to keep. */
    public function test_a_bag_charge_stays_in_the_total_and_out_of_the_inventory(): void
    {
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => false],
            ['name' => 'Woven Fabric Bags - LARGE', 'item_id' => 0, 'new_name' => 'Woven fabric bag', 'new_unit' => 'piece', 'quantity' => 1, 'unit' => 'bag', 'pack_size' => 0, 'unit_price' => 2, 'amount' => 2, 'gst' => true, 'unsure' => false, 'charge' => true],
        ], ['total' => 112]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('2. Woven fabric bag</b> · extra charge, not stock', $card);
        $this->assertStringContainsString('Nothing goes into your inventory', $card);
        // Nothing asked about it: no new item, no unit, no pack.
        $this->assertStringNotContainsString('is new', $card);
        $this->assertStringNotContainsString('not in inventory', $card);

        $items = InventoryItem::count();
        $this->press('pba:' . $bill->id);
        $purchase = Purchase::with('items')->firstOrFail();
        $this->assertEquals(112, (float) $purchase->total);
        $this->assertEquals(112, (float) $purchase->paid_amount);
        $this->assertSame($items, InventoryItem::count());
        $charge = $purchase->items->firstWhere('inventory_item_id', null);
        $this->assertSame('Woven fabric bag', $charge->description);
        $this->assertEquals(2, (float) $charge->total_cost);
        $this->assertGreaterThan(0, $charge->gst_laar);
        $this->assertEquals(5, $this->flour->fresh()->current_stock);
    }

    public function test_a_charge_can_be_said_to_be_stock_and_a_line_to_be_a_charge(): void
    {
        $this->reader($this->answer([
            ['name' => 'Delivery', 'item_id' => 0, 'new_name' => 'Delivery', 'new_unit' => '', 'quantity' => 1, 'unit' => '', 'pack_size' => 0, 'unit_price' => 30, 'amount' => 30, 'gst' => false, 'unsure' => false, 'charge' => false],
            ['name' => 'Paper bags x100', 'item_id' => 0, 'new_name' => 'Paper bags', 'new_unit' => 'piece', 'quantity' => 100, 'unit' => '', 'pack_size' => 0, 'unit_price' => 1, 'amount' => 100, 'gst' => false, 'unsure' => false, 'charge' => true],
        ], ['total' => 130]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        // The first was read as goods: its Fix menu offers the charge.
        $this->press('pbi:' . $bill->id . '.0');
        $this->assertStringContainsString('It is a charge, not stock', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbm:' . $bill->id . '.0.charge');
        // The second was read as a charge, and is bags we keep.
        $this->press('pbi:' . $bill->id . '.1');
        $this->assertStringContainsString('It is stock: I keep it', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbm:' . $bill->id . '.1.stock');

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('1. Delivery</b> · extra charge, not stock', $card);
        $this->assertStringContainsString('2. Paper bags: <b>piece</b>', $card);
        $this->press('pby:' . $bill->id);
        $this->press('pba:' . $bill->id);

        $purchase = Purchase::with('items')->firstOrFail();
        $this->assertEquals(130, (float) $purchase->total);
        $this->assertEquals(100, InventoryItem::where('name', 'Paper bags')->firstOrFail()->current_stock);
        $this->assertNull(InventoryItem::where('name', 'Delivery')->first());
    }

    public function test_a_line_named_a_bag_fee_is_a_charge_even_when_the_reader_did_not_say_so(): void
    {
        // Owner, 2026-12-05: "Plastic Bag Fee 2/- 1 pcs 2.00" on a bakery's receipt.
        $kundi = InventoryItem::create(['name' => 'Kundi Big', 'unit' => 'piece', 'is_active' => true]);
        $this->reader($this->answer([
            ['name' => 'Plastic Bag Fee 2/-', 'item_id' => 0, 'new_name' => 'Plastic bag fee', 'new_unit' => 'piece', 'quantity' => 1, 'unit' => 'pcs', 'pack_size' => 0, 'unit_price' => 2, 'amount' => 2, 'gst' => false, 'unsure' => false],
            ['name' => 'Kundi Big', 'item_id' => $kundi->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => 'pcs', 'pack_size' => 0, 'unit_price' => 45, 'amount' => 225, 'gst' => false, 'unsure' => false],
        ], ['shop' => 'Alcyon Bakery', 'total' => 227]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->assertStringContainsString('1. Plastic bag fee</b> · extra charge, not stock', $this->lastText('5550001'));
        $this->press('pba:' . $bill->id);
        $this->assertEquals(227, (float) Purchase::firstOrFail()->total);
        $this->assertNull(InventoryItem::where('name', 'like', '%bag%')->first());
        $this->assertEquals(5, $kundi->fresh()->current_stock);

        $this->assertTrue(\App\Domains\Inventory\Bills\BillReader::saysCharge('Delivery charge'));
        $this->assertTrue(\App\Domains\Inventory\Bills\BillReader::saysCharge('Service Charge 10%'));
        $this->assertFalse(\App\Domains\Inventory\Bills\BillReader::saysCharge('Woven Fabric Bags - LARGE'));
        $this->assertFalse(\App\Domains\Inventory\Bills\BillReader::saysCharge('Garbage bags 50pcs'));
    }

    /** Owner, 2026-12-05: a bakery's receipt says "Kundi Big" for bread crumbs. */
    public function test_an_item_is_found_by_its_other_name_and_the_card_says_so(): void
    {
        $crumbs = InventoryItem::create(['name' => 'Bread crumbs', 'unit' => 'piece', 'is_active' => true]);
        app(\App\Domains\Inventory\Bills\BillNames::class)->add($crumbs, 'Kundi Big');
        $this->reader($this->answer([
            ['name' => 'Kundi Big', 'item_id' => 0, 'new_name' => 'Kundi Big', 'new_unit' => 'piece', 'quantity' => 5, 'unit' => 'pcs', 'pack_size' => 0, 'unit_price' => 45, 'amount' => 225, 'gst' => false, 'unsure' => false],
        ], ['shop' => 'Alcyon Bakery', 'total' => 225]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('<b>1. Bread crumbs</b>', $card);
        $this->assertStringContainsString('On the bill: Kundi Big</i>, another name of Bread crumbs', $card);
        $this->assertStringNotContainsString('not in inventory', $card);
        $this->press('pba:' . $bill->id);
        $this->assertEquals(5, $crumbs->fresh()->current_stock);

        // In Fix, the item is found by typing its other name.
        $flour = ['name' => 'ATTA', 'item_id' => 0, 'new_name' => 'Atta', 'new_unit' => 'kg', 'quantity' => 1, 'unit' => '', 'pack_size' => 0, 'unit_price' => 20, 'amount' => 20, 'gst' => false, 'unsure' => false];
        $this->reader($this->answer([$flour], ['total' => 20, 'bill_no' => 'INV-91']));
        $this->photo();
        $second = PurchaseBill::orderByDesc('id')->firstOrFail();
        $this->press('pbm:' . $second->id . '.0.item');
        $this->telegramText($this->theBot, '5550001', 'kundi')->assertOk();
        $this->assertStringContainsString('<b>1. Bread crumbs</b>', $this->lastText('5550001'));
    }

    /** Owner, 2026-12-06: "1 line was hard to read" with no line marked: it was the bag charge, which had no way to be said right. */
    public function test_a_charge_that_was_hard_to_read_is_marked_and_can_be_said_right(): void
    {
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 5, 'unit' => '', 'pack_size' => 0, 'unit_price' => 22, 'amount' => 110, 'gst' => false, 'unsure' => false],
            ['name' => 'Woven Fabric Bag - SMALL', 'item_id' => 0, 'new_name' => 'Woven fabric bag', 'new_unit' => '', 'quantity' => 2, 'unit' => 'bag', 'pack_size' => 0, 'unit_price' => 2, 'amount' => 4, 'gst' => true, 'unsure' => true, 'charge' => true],
        ], ['total' => 114]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringContainsString('extra charge, not stock · ⚠ check this line', $card);
        $this->assertStringContainsString('Item 2 was hard to read (marked ⚠)', $card);

        $this->press('pbi:' . $bill->id . '.1');
        $this->assertStringContainsString('It is right as read', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbm:' . $bill->id . '.1.ok');
        $this->assertStringNotContainsString('hard to read', $this->lastText('5550001'));
        $this->press('pba:' . $bill->id);
        $this->assertEquals(114, (float) Purchase::firstOrFail()->total);
    }

    public function test_a_bill_that_prints_amounts_before_gst_still_adds_up(): void
    {
        // The fish shop's receipt: Amount is before GST, the bag's 0.30 GST stands in its own column, and the
        // receipt's own rounding leaves two laari over.
        $this->reader($this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 6.33, 'unit' => '', 'pack_size' => 0, 'unit_price' => 101.9494, 'amount' => 645.34, 'gst' => false, 'unsure' => false],
            ['name' => 'Woven Fabric Bags - LARGE', 'item_id' => 0, 'new_name' => 'Woven fabric bag', 'new_unit' => 'piece', 'quantity' => 2, 'unit' => 'bag', 'pack_size' => 0, 'unit_price' => 1.85, 'amount' => 3.70, 'gst' => true, 'unsure' => false, 'charge' => true],
        ], ['total' => 649.36, 'gst_total' => 0.30]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->lastText('5550001');
        $this->assertStringNotContainsString('Tap which one is right', $card);
        $this->assertStringContainsString('2 × MVR 2.00 = <b>MVR 4.00</b>', $card);
        $this->assertEquals(4.0, $bill->data['lines'][1]['amount']);
        // The line with no GST on it is as the bill printed it.
        $this->assertEquals(645.34, $bill->data['lines'][0]['amount']);

        $this->press('pba:' . $bill->id);
        $this->assertEquals(649.34, (float) Purchase::firstOrFail()->total);
    }

    public function test_gst_already_inside_the_lines_is_not_added_twice(): void
    {
        $lines = [['amount' => 108.0, 'quantity' => 1, 'unit_price' => 108.0, 'gst' => true]];
        $this->assertSame($lines, \App\Domains\Inventory\Bills\BillReader::gstIntoLines($lines, 108.0, 8.0));
        // Off by something that is not the GST: left for a person, never forced to fit.
        $this->assertSame($lines, \App\Domains\Inventory\Bills\BillReader::gstIntoLines($lines, 120.0, 8.0));
    }

    public function test_lines_that_miss_the_total_are_settled_in_one_tap(): void
    {
        // A cafe's receipt: the row is before GST and service charge, 105.00 against 115.00 paid.
        $answer = $this->answer([
            ['name' => 'WHEAT FLOUR 1KG', 'item_id' => $this->flour->id, 'new_name' => '', 'new_unit' => '', 'quantity' => 3, 'unit' => '', 'pack_size' => 0, 'unit_price' => 35, 'amount' => 105, 'gst' => true, 'unsure' => false],
        ], ['total' => 115, 'gst_total' => 8.52]);
        $this->reader($answer);
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('The items come to MVR 105.00 but the bill says MVR 115.00', $card['text']);
        $keys = json_encode($card['reply_markup']);
        $this->assertStringContainsString('pbt:' . $bill->id . '.0.total', $keys);
        $this->assertStringContainsString('pbt:' . $bill->id . '.0.lines', $keys);

        $this->press('pbt:' . $bill->id . '.0.total');
        $bill->refresh();
        $this->assertEquals(115.0, $bill->data['lines'][0]['amount']);
        $this->assertEqualsWithDelta(38.3333, $bill->data['lines'][0]['unit_price'], 0.0001);
        $this->assertStringNotContainsString('Tap which one is right', $this->lastEdit()['text']);

        $this->press('pba:' . $bill->id);
        $this->assertEquals(115, (float) Purchase::firstOrFail()->total);
    }

    public function test_the_items_can_be_said_right_and_the_total_follows(): void
    {
        $this->reader($this->answer([], ['total' => 300]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pbt:' . $bill->id . '.0.lines');
        $this->assertEquals(110.0, $bill->refresh()->data['total']);
        $this->press('pba:' . $bill->id);
        $this->assertEquals(110, (float) Purchase::firstOrFail()->total);
    }

    public function test_the_bills_total_is_fixed_from_the_fix_menu(): void
    {
        $this->reader($this->answer([], ['total' => 300]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pbf:' . $bill->id);
        $this->assertStringContainsString('pbm:' . $bill->id . '.0.total', json_encode($this->sent('5550001')));
        $this->press('pbm:' . $bill->id . '.0.total');
        $this->assertStringContainsString('right total', $this->lastEdit()['text']);
        $this->telegramText($this->theBot, '5550001', '110')->assertOk();
        $this->assertEquals(110.0, $bill->fresh()->data['total']);
        $this->assertStringNotContainsString('Tap which one is right', $this->lastText('5550001'));
    }

    public function test_the_date_is_picked_with_taps_never_typed(): void
    {
        $this->reader($this->answer());
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pbf:' . $bill->id);
        $this->press('pbm:' . $bill->id . '.0.date');
        $menu = $this->lastEdit();
        $this->assertStringContainsString('Tap the day', $menu['text']);
        $keys = json_encode($menu['reply_markup']);
        $this->assertStringContainsString('Yesterday', $keys);
        $this->assertStringContainsString('pbc:' . $bill->id . '.0.d' . now()->subDays(3)->toDateString(), $keys);

        // Another year: year, month, day, each a tap.
        $last = now()->year - 1;
        $this->press('pbc:' . $bill->id . '.0.y');
        $this->assertStringContainsString('y' . $last, json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbc:' . $bill->id . '.0.y' . $last);
        $this->assertStringContainsString('m' . $last . '-03', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbc:' . $bill->id . '.0.m' . $last . '-03');
        $this->assertStringContainsString('d' . $last . '-03-31', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbc:' . $bill->id . '.0.d' . $last . '-03-14');
        $this->assertSame($last . '-03-14', $bill->fresh()->data['date']);

        // This month never offers a day that has not come, and a forged one is refused.
        $this->press('pbc:' . $bill->id . '.0.m' . now()->format('Y-m'));
        $this->assertStringNotContainsString('d' . now()->addDay()->toDateString(), json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbc:' . $bill->id . '.0.d' . now()->addDays(2)->toDateString());
        $this->assertSame($last . '-03-14', $bill->fresh()->data['date']);
    }

    private function line(string $name, int $itemId, float $qty, string $unit, float $price, array $more = []): array
    {
        return array_merge(['name' => $name, 'item_id' => $itemId, 'new_name' => '', 'new_unit' => '', 'quantity' => $qty, 'unit' => $unit, 'pack_size' => 0,
            'unit_price' => $price, 'amount' => round($qty * $price, 2), 'gst' => false, 'unsure' => false], $more);
    }

    public function test_a_tin_of_oil_with_no_unit_goes_in_by_the_size_the_bill_states(): void
    {
        // Fahimaa Traders: "COOKING OIL 18 LTR", Qty 1, 650.00, for an item counted in ml. It went in as 1 ml.
        $oil = InventoryItem::create(['name' => 'Cooking Oil', 'unit' => 'ml', 'unit_cost' => 0.03, 'last_purchase_price' => 0.03, 'is_active' => true]);
        $this->reader($this->answer([
            $this->line('COOKING OIL 18 LTR', $oil->id, 1, '', 650, ['inner_per_unit' => 1, 'each_size' => 18, 'each_unit' => 'l']),
        ], ['total' => 650]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('18 l × MVR 36.11 = <b>MVR 650.00</b>', $card['text']);
        $this->assertStringContainsString('On the bill: 1 × 18 l each', $card['text']);
        $this->assertStringContainsString('Goes in as <b>18000 ml</b>', $card['text']);
        $this->assertStringNotContainsString('times more', $card['text']);
        // Nothing to ask: Approve is there at once.
        $this->assertStringContainsString('pba:', json_encode($card['reply_markup']));

        $this->press('pba:' . $bill->id);
        $this->assertEquals(650, (float) Purchase::firstOrFail()->total);
        $this->assertEquals(18000, (float) $oil->fresh()->current_stock);

        // The tin is remembered: a pack of that size, and the item's usual one.
        $pack = $oil->purchaseUnits()->firstOrFail();
        $this->assertSame('18 l', $pack->name);
        $this->assertEquals(18000, (float) $pack->base_units);
        $this->assertSame($pack->id, (int) $oil->fresh()->usual_purchase_unit_id);

        // The next bill prints only "COOKING OIL, 1": it stands for the usual tin, and the card says so.
        $this->reader($this->answer([$this->line('COOKING OIL', $oil->id, 1, '', 660)], ['total' => 660, 'bill_no' => 'INV-78']));
        $this->photo();
        $next = PurchaseBill::query()->latest('id')->firstOrFail();
        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('On the bill: 1, taken as your usual pack', $card['text']);
        $this->assertStringContainsString('1 18 l = 18000 ml', $card['text']);
        $this->press('pba:' . $next->id);
        $this->assertEquals(36000, (float) $oil->fresh()->current_stock);
    }

    public function test_a_quantity_already_in_the_items_unit_is_left_alone(): void
    {
        // 500 ml of oil poured out at the last price: the size in the name is not put over a line that is right.
        $oil = InventoryItem::create(['name' => 'Cooking Oil', 'unit' => 'ml', 'unit_cost' => 0.03, 'last_purchase_price' => 0.03, 'is_active' => true]);
        $this->reader($this->answer([$this->line('COOKING OIL 18 LTR', $oil->id, 500, '', 0.036)], ['total' => 18]));
        $this->photo();
        $line = PurchaseBill::firstOrFail()->fresh()->data['lines'][0];
        $this->assertEquals(500, $line['quantity']);
        $this->assertSame('', $line['unit']);
    }

    public function test_the_bills_size_is_used_over_a_pack_that_says_otherwise(): void
    {
        // MU Store: one 10 kg bag of garlic, an item counted in g whose pack of that name said 9000 g.
        $garlic = InventoryItem::create(['name' => 'Garlic (Fresh)', 'unit' => 'g', 'unit_cost' => 0.05, 'is_active' => true]);
        $garlic->purchaseUnits()->create(['name' => 'gab of 10kg', 'base_units' => 9000]);
        $this->reader($this->answer([
            $this->line('Garlic Fresh White 10kg Bag UOM: Case / Bag 10Kg', $garlic->id, 1, 'gab of 10kg', 490),
        ], ['total' => 490]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $card = $this->sent('5550001');
        $card = end($card);
        $this->assertStringContainsString('Goes in as <b>10000 g</b>', $card['text']);
        $this->assertStringContainsString('Your pack "gab of 10kg" is set to 9000 g', $card['text']);
        $this->assertStringContainsString('pba:', json_encode($card['reply_markup']));

        // The pack can still be chosen, from Fix something.
        $this->press('pbf:' . $bill->id);
        $this->press('pbi:' . $bill->id . '.0');
        $this->assertStringContainsString('pbz:' . $bill->id . '.0.keep', json_encode($this->lastEdit()['reply_markup']));
        $this->press('pbz:' . $bill->id . '.0.keep');
        $line = $bill->fresh()->data['lines'][0];
        $this->assertSame('gab of 10kg', $line['unit']);
        $this->assertEquals(1, $line['quantity']);

        $this->press('pba:' . $bill->id);
        $this->assertEquals(9000, (float) $garlic->fresh()->current_stock);
    }

    public function test_the_unit_is_picked_with_a_tap(): void
    {
        $garlic = InventoryItem::create(['name' => 'Garlic (Fresh)', 'unit' => 'g', 'unit_cost' => 0.05, 'is_active' => true]);
        $garlic->purchaseUnits()->create(['name' => 'bag', 'base_units' => 10000]);
        $this->reader($this->answer([$this->line('Garlic Fresh White', $garlic->id, 1, 'bag', 490)], ['total' => 490]));
        $this->photo();
        $bill = PurchaseBill::firstOrFail();

        $this->press('pbf:' . $bill->id);
        $this->press('pbi:' . $bill->id . '.0');
        $this->press('pbm:' . $bill->id . '.0.unit');
        $keys = json_encode($this->lastEdit()['reply_markup']);
        $this->assertStringContainsString('"kg"', $keys);
        $this->assertStringContainsString('bag (10000 g)', $keys);
        $this->press('pbq:' . $bill->id . '.0.1');
        $this->assertSame('kg', $bill->fresh()->data['lines'][0]['unit']);
    }
}
