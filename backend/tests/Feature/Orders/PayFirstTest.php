<?php

declare(strict_types=1);

namespace Tests\Feature\Orders;

use App\Domains\Orders\Support\PayFirst;
use App\Domains\Permissions\PermissionCatalogSync;
use App\Models\Customer;
use App\Models\Invoice;
use App\Models\Item;
use App\Models\Order;
use App\Models\OrderItem;
use App\Models\SiteSetting;
use App\Models\User;
use App\Models\WasteLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Owner, 2026-11-29: a MVR 700 pickup rung up at the till was cooked before it was paid for, and
 * the customer never came. A till pickup or delivery now goes to the kitchen once it is paid;
 * someone allowed may send it unpaid with a reason; a customer may cancel from the bill while the
 * kitchen has not started; and a no-show is written down.
 */
class PayFirstTest extends TestCase
{
    use RefreshDatabase;

    private User $cashier;

    private User $owner;

    protected function setUp(): void
    {
        parent::setUp();
        PermissionCatalogSync::sync();
        $this->owner = $this->makeOwner(['name' => 'Owner']);
        $this->cashier = $this->makeStaff('staff', ['name' => 'Dikshya', 'phone' => '+9607770031']);
    }

    private function pickup(array $with = []): Order
    {
        $order = Order::factory()->create($with + [
            'type' => 'online_pickup', 'status' => 'held', 'held_at' => now(), 'payment_status' => 'unpaid',
            'user_id' => $this->cashier->id, 'subtotal' => 700, 'tax_amount' => 0, 'total' => 700, 'total_laar' => 70000,
        ]);
        $dish = Item::factory()->create(['name' => 'Fried Rice', 'cost' => 20]);
        OrderItem::create(['order_id' => $order->id, 'item_id' => $dish->id, 'item_name' => 'Fried Rice', 'quantity' => 10, 'unit_price' => 70, 'total_price' => 700]);

        return $order;
    }

    public function test_an_unpaid_till_pickup_is_not_sent_to_the_kitchen(): void
    {
        $order = $this->pickup();
        Sanctum::actingAs($this->cashier, ['staff']);

        $this->postJson("/api/orders/{$order->id}/fire-to-kitchen")
            ->assertStatus(422)
            ->assertJsonPath('code', 'pay_first')
            ->assertJsonPath('can_override', false);
        $this->assertNull($order->fresh()->fired_at);
        $this->assertSame('held', $order->fresh()->status);

        // Start cooking is the other way into the kitchen.
        $order->update(['status' => 'pending', 'held_at' => null]);
        $this->postJson("/api/orders/{$order->id}/start-cooking")->assertStatus(422)->assertJsonPath('code', 'pay_first');
        $this->assertSame('pending', $order->fresh()->status);

        // The list tells the till before anyone taps, and the kitchen screen does not show it.
        $row = collect($this->getJson('/api/orders?active_only=1')->assertOk()->json('data'))->firstWhere('id', $order->id);
        $this->assertTrue($row['pay_first']);
        $this->assertNotContains($order->id, collect($this->getJson('/api/kds/orders')->assertOk()->json('orders'))->pluck('id')->all());
    }

    public function test_once_paid_it_goes_to_the_kitchen_like_any_order(): void
    {
        $order = $this->pickup(['status' => 'pending', 'held_at' => null, 'payment_status' => 'paid', 'paid_at' => now()]);
        Sanctum::actingAs($this->cashier, ['staff']);

        $this->assertFalse(PayFirst::waiting($order));
        $this->assertContains($order->id, collect($this->getJson('/api/kds/orders')->assertOk()->json('orders'))->pluck('id')->all());
        $this->postJson("/api/orders/{$order->id}/fire-to-kitchen")->assertOk();
        $this->assertNull($order->fresh()->unpaid_fire_reason);
    }

    public function test_someone_allowed_sends_it_unpaid_with_a_reason_and_it_is_kept(): void
    {
        $order = $this->pickup();
        Sanctum::actingAs($this->owner, ['staff']);

        $this->postJson("/api/orders/{$order->id}/fire-to-kitchen")
            ->assertStatus(422)->assertJsonPath('can_override', true);
        $this->postJson("/api/orders/{$order->id}/fire-to-kitchen", ['unpaid_reason' => 'Regular customer, pays on pickup'])->assertOk();

        $order->refresh();
        $this->assertNotNull($order->fired_at);
        $this->assertSame('Regular customer, pays on pickup', $order->unpaid_fire_reason);
        $this->assertSame($this->owner->id, (int) $order->unpaid_fired_by);
        $this->assertDatabaseHas('audit_logs', ['action' => 'order.fired_unpaid', 'model_id' => $order->id]);

        // Cooked for a regular: the till may mark it ready though it is unpaid (it is not an online order).
        $this->postJson("/api/orders/{$order->id}/start-cooking")->assertOk();
        $this->postJson("/api/orders/{$order->id}/mark-ready")->assertOk();
    }

    public function test_dine_in_takeaway_and_the_switch_off_are_left_alone(): void
    {
        Sanctum::actingAs($this->cashier, ['staff']);
        $dineIn = $this->pickup(['type' => 'dine_in']);
        $this->postJson("/api/orders/{$dineIn->id}/fire-to-kitchen")->assertOk();
        $takeaway = $this->pickup(['type' => 'takeaway']);
        $this->postJson("/api/orders/{$takeaway->id}/fire-to-kitchen")->assertOk();

        SiteSetting::set(PayFirst::SETTING, '0');
        $pickup = $this->pickup();
        $this->postJson("/api/orders/{$pickup->id}/fire-to-kitchen")->assertOk();
    }

    public function test_a_no_show_is_kept_on_the_order_the_customer_and_the_waste_report(): void
    {
        $customer = Customer::factory()->create(['name' => 'Naleez']);
        $order = $this->pickup(['customer_id' => $customer->id, 'status' => 'in_progress', 'held_at' => null, 'fired_at' => now()]);
        Sanctum::actingAs($this->owner, ['staff']);

        $this->postJson("/api/orders/{$order->id}/cancel", ['reason' => 'Customer did not come', 'no_show' => true])->assertOk();

        $this->assertTrue((bool) $order->fresh()->no_show);
        $this->assertSame(1, (int) $customer->fresh()->no_show_count);
        $waste = WasteLog::query()->first();
        $this->assertNotNull($waste);
        $this->assertEqualsWithDelta(10.0, (float) $waste->quantity, 0.001);
        $this->assertEqualsWithDelta(200.0, (float) $waste->cost_estimate, 0.001);

        // A ticket that never reached the kitchen wastes nothing.
        $parked = $this->pickup(['customer_id' => $customer->id]);
        $this->postJson("/api/orders/{$parked->id}/cancel", ['reason' => 'Customer did not come', 'no_show' => true])->assertOk();
        $this->assertSame(2, (int) $customer->fresh()->no_show_count);
        $this->assertSame(1, WasteLog::query()->count());
    }

    private function invoiceFor(Order $order): Invoice
    {
        return Invoice::create([
            'invoice_number' => 'INV-' . Str::upper(Str::random(6)), 'token' => Str::random(40), 'type' => 'sale', 'status' => 'sent',
            'order_id' => $order->id, 'customer_id' => $order->customer_id, 'issue_date' => now()->toDateString(),
            'subtotal' => 700, 'subtotal_laar' => 70000, 'total' => 700, 'total_laar' => 70000,
        ]);
    }

    public function test_the_bill_says_the_order_waits_for_payment_and_the_customer_may_cancel_with_a_reason(): void
    {
        $order = $this->pickup();
        $invoice = $this->invoiceFor($order);

        $this->get("/invoices/{$invoice->token}")->assertOk()
            ->assertSee('Your order is confirmed once payment is done.')
            ->assertSee('Cancel this order');

        // No reason, no cancel.
        $this->post("/invoices/{$invoice->token}/cancel", ['reason' => ''])->assertRedirect();
        $this->assertSame('held', $order->fresh()->status);

        $this->post("/invoices/{$invoice->token}/cancel", ['reason' => 'Ordered by mistake'])->assertRedirect();
        $order->refresh();
        $this->assertSame('cancelled', $order->status);
        $this->assertSame('Customer cancelled: Ordered by mistake', $order->cancellation_reason);
        $this->assertSame('cancelled', $invoice->fresh()->status);
        $this->get("/invoices/{$invoice->token}")->assertOk()->assertSee('This order was cancelled.')->assertDontSee('Cancel this order');
    }

    public function test_an_order_already_in_the_kitchen_cannot_be_cancelled_from_the_bill(): void
    {
        $order = $this->pickup(['status' => 'pending', 'held_at' => null, 'fired_at' => now(), 'unpaid_fire_reason' => 'Regular']);
        $invoice = $this->invoiceFor($order);

        $this->get("/invoices/{$invoice->token}")->assertOk()
            ->assertDontSee('Cancel this order')
            ->assertDontSee('Your order is confirmed once payment is done.');
        $this->post("/invoices/{$invoice->token}/cancel", ['reason' => 'Changed my mind'])->assertRedirect();
        $this->assertSame('pending', $order->fresh()->status);
    }

    public function test_the_text_tells_the_customer_only_while_the_order_waits(): void
    {
        $waiting = $this->pickup();
        $this->assertSame(' Your order is confirmed once payment is done.', PayFirst::smsNote($waiting, '7770099'));
        $fired = $this->pickup(['status' => 'pending', 'fired_at' => now()]);
        $this->assertSame('', PayFirst::smsNote($fired, '7770099'));
    }

    public function test_managers_and_owners_hold_the_permission_and_cashiers_do_not(): void
    {
        $this->assertTrue(PayFirst::mayOverride($this->owner));
        $this->assertTrue(PayFirst::mayOverride($this->makeManager(['phone' => '+9607770032'])));
        $this->assertFalse(PayFirst::mayOverride($this->cashier));
    }
}
