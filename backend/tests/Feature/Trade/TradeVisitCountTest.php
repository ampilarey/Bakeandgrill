<?php

declare(strict_types=1);

namespace Tests\Feature\Trade;

use App\Domains\Permissions\PermissionCatalogSync;
use App\Domains\Trade\Services\TradeCreditExposureService;
use App\Models\Category;
use App\Models\Customer;
use App\Models\Item;
use App\Models\Role;
use App\Models\TradeAccount;
use App\Models\TradeDelivery;
use App\Models\User;
use App\Models\WasteLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Wholesale audit, 2026-11-30: a count at a visit says what sold, what is still on the shelf and
 * what came back good or spoiled; what stays is carried to a new delivery and only what sold is
 * billed.
 */
class TradeVisitCountTest extends TestCase
{
    use RefreshDatabase;

    private User $owner;

    private Customer $customer;

    private TradeAccount $account;

    private Item $item;

    protected function setUp(): void
    {
        parent::setUp();
        PermissionCatalogSync::sync();
        $role = Role::firstOrCreate(['slug' => 'owner'], ['name' => 'Owner', 'is_active' => true]);
        $this->owner = User::create([
            'name' => 'Owner', 'email' => 'vc-owner@test.local', 'phone' => '7722001',
            'password' => Hash::make('password'), 'role_id' => $role->id,
            'pin_hash' => Hash::make('1234'), 'is_active' => true,
        ]);
        $this->customer = Customer::create([
            'name' => 'Corner Shop', 'phone' => '+9607722001', 'is_active' => true,
            'credit_enabled' => true, 'credit_status' => 'active',
            'credit_limit_laar' => 500000, 'credit_balance_laar' => 0, 'sms_opt_out' => false,
        ]);
        $this->account = TradeAccount::create([
            'customer_id' => $this->customer->id, 'shop_name' => 'Corner Shop',
            'contact_phone' => '+9607722001', 'default_discount_bp' => 1000, 'is_active' => true,
        ]);
        $cat = Category::create(['name' => 'Trade', 'slug' => 'trade-vc', 'is_active' => true]);
        $this->item = Item::create([
            'category_id' => $cat->id, 'name' => 'Rihaakuru jar', 'base_price' => 100.00, 'cost' => 40.00,
            'sku' => 'RIHA-VC', 'is_active' => true, 'is_available' => true, 'track_stock' => true,
            'availability_type' => 'stock_based', 'stock_quantity' => 50, 'wholesale_price_laar' => 8000,
        ]);
        Sanctum::actingAs($this->owner, ['staff']);
    }

    /** @return array{0: int, 1: int} */
    private function send(int $qty = 10, string $key = 'vc-1'): array
    {
        $res = $this->postJson('/api/trade/deliveries/dispatch', [
            'trade_account_id' => $this->account->id,
            'idempotency_key' => $key,
            'lines' => [['item_id' => $this->item->id, 'qty' => $qty]],
        ])->assertCreated();

        return [(int) $res->json('delivery.id'), (int) $res->json('delivery.lines.0.id')];
    }

    public function test_what_stays_on_the_shelf_is_carried_to_a_new_delivery(): void
    {
        [$id, $lineId] = $this->send();
        $stock = (int) $this->item->fresh()->stock_quantity;

        $out = $this->postJson("/api/trade/deliveries/{$id}/reconcile", [
            'lines' => [[
                'line_id' => $lineId,
                'reported_sold_qty' => 4,
                'counted_return_qty' => 0,
                'still_there_qty' => 5,
                'returned_good_qty' => 0,
                'returned_waste_qty' => 1,
                'return_idempotency_key' => 'vc-ret-1',
            ]],
        ])->assertOk();

        // The counted delivery is for what was counted: 4 sold, 1 spoiled, 5 carried.
        $this->assertSame('reconciled', $out->json('delivery.status'));
        $this->assertSame(5, $out->json('delivery.lines.0.qty_sent'));
        $this->assertSame(4, $out->json('delivery.lines.0.qty_sold'));
        $this->assertSame(1, $out->json('delivery.lines.0.qty_returned_waste'));
        $this->assertSame(5, $out->json('delivery.lines.0.qty_carried'));
        $this->assertFalse($out->json('delivery.has_mismatch'));
        $this->assertSame(1, WasteLog::count());

        $carry = TradeDelivery::where('carried_from_id', $id)->with('lines')->sole();
        $this->assertSame(TradeDelivery::STATUS_DISPATCHED, $carry->status);
        $this->assertSame(5, $carry->lines->sole()->qty_sent);
        $this->assertSame(8000, $carry->lines->sole()->unit_price_laar);
        $this->assertNotNull($carry->first_sent_at);
        // Nothing moved in stock for what only stayed where it was.
        $this->assertSame($stock, (int) $this->item->fresh()->stock_quantity);

        // Held: 4 sold and not yet billed, 5 still on the shelf.
        $held = app(TradeCreditExposureService::class)->unallocatedHoldingLaar($this->customer->fresh());
        $this->assertSame(9 * 8000, $held);

        // Goods left at a shop are counted, never cancelled.
        $this->postJson("/api/trade/deliveries/{$carry->id}/cancel")->assertStatus(422);
    }

    public function test_good_and_spoiled_returns_are_told_apart_on_one_line(): void
    {
        [$id, $lineId] = $this->send();
        $stock = (int) $this->item->fresh()->stock_quantity;

        $out = $this->postJson("/api/trade/deliveries/{$id}/reconcile", [
            'lines' => [[
                'line_id' => $lineId,
                'reported_sold_qty' => 5,
                'counted_return_qty' => 0,
                'returned_good_qty' => 3,
                'returned_waste_qty' => 2,
                'return_idempotency_key' => 'vc-ret-2',
            ]],
        ])->assertOk();

        $this->assertSame(5, $out->json('delivery.lines.0.qty_sold'));
        $this->assertSame(3, $out->json('delivery.lines.0.qty_returned_good'));
        $this->assertSame(2, $out->json('delivery.lines.0.qty_returned_waste'));
        $this->assertSame($stock + 3, (int) $this->item->fresh()->stock_quantity);
        $this->assertSame(0, TradeDelivery::whereNotNull('carried_from_id')->count());
    }

    public function test_more_than_was_sent_is_refused(): void
    {
        [$id, $lineId] = $this->send();

        $this->postJson("/api/trade/deliveries/{$id}/reconcile", [
            'lines' => [[
                'line_id' => $lineId,
                'reported_sold_qty' => 4,
                'counted_return_qty' => 0,
                'still_there_qty' => 8,
                'returned_good_qty' => 3,
                'return_idempotency_key' => 'vc-ret-3',
            ]],
        ])->assertStatus(422);
        $this->assertSame(0, TradeDelivery::whereNotNull('carried_from_id')->count());
    }

    public function test_with_each_shop_now_lists_what_is_on_the_shelf(): void
    {
        [$id, $lineId] = $this->send();
        $this->postJson("/api/trade/deliveries/{$id}/reconcile", [
            'lines' => [[
                'line_id' => $lineId, 'reported_sold_qty' => 4, 'counted_return_qty' => 0,
                'still_there_qty' => 6, 'return_idempotency_key' => 'vc-ret-h',
            ]],
        ])->assertOk();
        $this->send(3, 'vc-2');

        $shop = collect($this->getJson('/api/trade/deliveries/holdings')->assertOk()->json('shops'))
            ->firstWhere('trade_account_id', $this->account->id);

        $this->assertSame(9, $shop['pieces']);
        $this->assertSame(9 * 8000, $shop['at_shop_laar']);
        $this->assertSame(4 * 8000, $shop['sold_unbilled_laar']);
        $this->assertSame(0, $shop['owed_laar']);
        $this->assertSame(10.0, (float) $shop['commission_percent']);
        $this->assertSame('Rihaakuru jar', $shop['items'][0]['name']);
        $this->assertCount(2, $shop['to_count']);
        $this->assertNotNull($shop['last_counted_at']);
    }

    public function test_a_delivery_note_is_a_pdf(): void
    {
        [$id] = $this->send();
        $res = $this->get("/api/trade/deliveries/{$id}/note")->assertOk();
        $this->assertStringContainsString('pdf', (string) $res->headers->get('content-type'));
    }

    public function test_a_shop_is_set_up_in_one_step(): void
    {
        $res = $this->postJson('/api/admin/trade-accounts', [
            'shop_name' => 'New Mart',
            'new_customer_phone' => '7733001',
            'default_discount_bp' => 1500,
            'credit_limit_mvr' => 5000,
        ])->assertCreated();

        $customer = Customer::findOrFail($res->json('trade_account.customer_id'));
        $this->assertSame('New Mart', $customer->name);
        $this->assertTrue((bool) $customer->credit_enabled);
        $this->assertSame(500000, (int) $customer->credit_limit_laar);
        $this->assertSame(1500, $res->json('trade_account.default_discount_bp'));
    }

    public function test_a_shop_takes_its_own_rate_on_an_item(): void
    {
        // The shop keeps 10% by default, but 25% on this item (and the item's standard wholesale
        // price no longer decides for this shop).
        $this->postJson("/api/admin/trade-accounts/{$this->account->id}/prices", [
            'item_id' => $this->item->id,
            'commission_bp' => 2500,
        ])->assertCreated()->assertJsonPath('price_entry.commission_bp', 2500);

        $this->getJson("/api/admin/trade-accounts/{$this->account->id}/price-preview?item_id={$this->item->id}")
            ->assertOk()
            ->assertJsonPath('price_laar', 7500)
            ->assertJsonPath('commission_percent', 25);

        // It follows the selling price.
        $this->item->update(['base_price' => 200.00]);
        [$id] = $this->send(2, 'vc-rate');
        $this->assertSame(15000, TradeDelivery::with('lines')->find($id)->lines->sole()->unit_price_laar);

        // Setting it again replaces it, here with a fixed price.
        $this->postJson("/api/admin/trade-accounts/{$this->account->id}/prices", [
            'item_id' => $this->item->id,
            'price_laar' => 9000,
        ])->assertOk()->assertJsonPath('price_entry.commission_bp', null);
        $this->getJson("/api/admin/trade-accounts/{$this->account->id}/price-preview?item_id={$this->item->id}")
            ->assertJsonPath('price_laar', 9000)
            ->assertJsonPath('commission_percent', null);
    }

    public function test_a_shop_keeps_a_fixed_amount_on_an_item(): void
    {
        // A pack that sells for 65: the shop takes 5 and pays us 60.
        $this->item->update(['base_price' => 65.00]);
        $this->postJson("/api/admin/trade-accounts/{$this->account->id}/prices", [
            'item_id' => $this->item->id,
            'commission_laar' => 500,
        ])->assertCreated()->assertJsonPath('price_entry.commission_laar', 500);

        $this->getJson("/api/admin/trade-accounts/{$this->account->id}/price-preview?item_id={$this->item->id}")
            ->assertJsonPath('price_laar', 6000)
            ->assertJsonPath('commission_laar', 500)
            ->assertJsonPath('commission_percent', null);

        // It follows the selling price, and cannot be more than it.
        $this->item->update(['base_price' => 70.00]);
        $this->getJson("/api/admin/trade-accounts/{$this->account->id}/price-preview?item_id={$this->item->id}")
            ->assertJsonPath('price_laar', 6500);
        $this->postJson("/api/admin/trade-accounts/{$this->account->id}/prices", [
            'item_id' => $this->item->id,
            'commission_laar' => 9000,
        ])->assertStatus(422);
    }

    public function test_a_shops_credit_limit_is_set_on_its_own_page(): void
    {
        $this->customer->update(['credit_enabled' => false, 'credit_limit_laar' => 0]);

        $this->patchJson("/api/admin/trade-accounts/{$this->account->id}", ['credit_limit_mvr' => 3000])
            ->assertOk()
            ->assertJsonPath('trade_account.customer.credit_enabled', true)
            ->assertJsonPath('trade_account.customer.credit_limit_laar', 300000);
    }

    public function test_a_shop_is_not_in_the_customer_screens(): void
    {
        $res = $this->postJson('/api/admin/trade-accounts', [
            'shop_name' => 'Hidden Mart',
            'new_customer_phone' => '7744001',
            'credit_limit_mvr' => 2000,
        ])->assertCreated();
        $shop = Customer::findOrFail($res->json('trade_account.customer_id'));
        $this->assertTrue((bool) $shop->is_shop);
        $this->assertTrue($res->json('trade_account.customer.is_shop'));

        // Not in the customer list, nor in the till's search, nor counted as a customer.
        $names = collect($this->getJson('/api/admin/customers?search=Hidden')->assertOk()->json('data'))->pluck('name');
        $this->assertNotContains('Hidden Mart', $names);
        $found = collect($this->getJson('/api/customers/search?q=Hidden')->json('data'))->pluck('name');
        $this->assertNotContains('Hidden Mart', $found);
        $this->assertSame(Customer::count() - 1, Customer::people()->count());

        // Its money is still listed with everyone's, marked as a shop.
        $row = collect($this->getJson('/api/admin/customers/credit-accounts?q=Hidden')->json('data'))->firstWhere('id', $shop->id);
        $this->assertNotNull($row);
        $this->assertTrue($row['is_shop']);
        $this->assertSame($res->json('trade_account.id'), $row['trade_account_id']);

        // A rename on the shop's page reaches the record underneath.
        $this->patchJson('/api/admin/trade-accounts/' . $res->json('trade_account.id'), ['shop_name' => 'Renamed Mart'])->assertOk();
        $this->assertSame('Renamed Mart', $shop->fresh()->name);

        // A person who buys from us and also has a shop stays a customer.
        $this->assertFalse((bool) $this->customer->fresh()->is_shop);
    }

    public function test_a_wholesale_price_is_typed_on_a_dish_and_on_each_size(): void
    {
        $this->item->update(['wholesale_price_laar' => null]);
        $this->patchJson("/api/items/{$this->item->id}", [
            'wholesale_price' => 55,
            'has_variants' => true,
            'variants' => [
                ['name' => 'Small', 'price' => 60, 'wholesale_price' => 50],
                ['name' => 'Large', 'price' => 110],
            ],
        ])->assertOk();

        $item = $this->item->fresh('variants');
        $this->assertSame(5500, (int) $item->wholesale_price_laar);
        $small = $item->variants->firstWhere('name', 'Small');
        $large = $item->variants->firstWhere('name', 'Large');
        $this->assertSame(5000, $small->wholesale_price_laar);
        $this->assertNull($large->wholesale_price_laar);

        // A size's own wholesale price first, else the dish's.
        $url = "/api/admin/trade-accounts/{$this->account->id}/price-preview?item_id={$this->item->id}";
        $this->getJson($url . '&variant_id=' . $small->id)->assertJsonPath('price_laar', 5000);
        $this->getJson($url . '&variant_id=' . $large->id)->assertJsonPath('price_laar', 5500);

        // The till's menu carries it for staff; a customer's menu never does.
        $pos = collect($this->getJson('/api/items?view=pos&per_page=100')->assertOk()->json('data'))->firstWhere('id', $this->item->id);
        $this->assertEquals(55, $pos['wholesale_price']);
        $this->assertEquals(50, collect($pos['variants'])->firstWhere('name', 'Small')['wholesale_price']);

        // Saving the dish again without the box leaves the price alone; an empty box clears it.
        $this->patchJson("/api/items/{$this->item->id}", ['name' => 'Rihaakuru jar'])->assertOk();
        $this->assertSame(5500, (int) $this->item->fresh()->wholesale_price_laar);
        $this->patchJson("/api/items/{$this->item->id}", ['wholesale_price' => null])->assertOk();
        $this->assertNull($this->item->fresh()->wholesale_price_laar);
    }

    public function test_the_tills_wholesale_price_is_a_discount_under_its_own_reason(): void
    {
        \App\Models\SiteSetting::set(\App\Domains\Orders\Support\DiscountSettings::REASON_REQUIRED, '1');
        \App\Models\SiteSetting::set(\App\Domains\Orders\Support\DiscountSettings::REASONS, json_encode(['Staff meal']));
        $policy = app(\App\Domains\Orders\Services\ManualDiscountPolicy::class);

        // Always an allowed reason, whatever list the owner keeps; the cap and approval still apply.
        $ok = $policy->validate($this->owner, 65000, 5000, \App\Domains\Orders\Services\ManualDiscountPolicy::WHOLESALE_REASON, null);
        $this->assertSame(5000, $ok->discountLaar);

        $this->expectException(\Symfony\Component\HttpKernel\Exception\HttpException::class);
        $policy->validate($this->owner, 65000, 5000, 'Made up', null);
    }

    public function test_rates_by_item_lists_each_size_with_its_section(): void
    {
        $this->item->update(['has_variants' => true, 'wholesale_price_laar' => null]);
        $small = $this->item->variants()->create(['name' => 'Small', 'price' => 60, 'is_active' => true, 'sort_order' => 0]);
        $this->item->variants()->create(['name' => 'Large', 'price' => 110, 'is_active' => true, 'sort_order' => 1]);
        $this->postJson("/api/admin/trade-accounts/{$this->account->id}/prices", [
            'item_id' => $this->item->id, 'variant_id' => $small->id, 'commission_laar' => 500,
        ])->assertCreated();

        $rows = collect($this->getJson("/api/admin/trade-accounts/{$this->account->id}/resolved-prices")->assertOk()->json('data'))
            ->where('item_id', $this->item->id)->keyBy('variant_name');

        $this->assertCount(2, $rows);
        $this->assertSame('Trade', $rows['Small']['category_name']);
        $this->assertSame(5500, $rows['Small']['price_laar']);
        $this->assertSame(500, $rows['Small']['entry']['commission_laar']);
        $this->assertNotNull($rows['Small']['entry_id']);
        // The other size follows the shop's usual 10%.
        $this->assertNull($rows['Large']['entry_id']);
        $this->assertSame(9900, $rows['Large']['price_laar']);
        $this->assertSame(11000, $rows['Large']['retail_laar']);
    }
}
