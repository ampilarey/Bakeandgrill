<?php

declare(strict_types=1);

namespace Tests\Feature\Procurement;

use App\Domains\Permissions\PermissionCatalogSync;
use App\Models\InventoryItem;
use App\Models\Purchase;
use App\Models\StockMovement;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Owner, 2026-12-05: "in some receipts they charge for bags. So the bot thinks it is a new item
 * bought." A charge is a line of the order with no inventory item: in the total, never on the shelf.
 */
class PurchaseChargeLinesTest extends TestCase
{
    use RefreshDatabase;

    private InventoryItem $fish;

    protected function setUp(): void
    {
        parent::setUp();
        PermissionCatalogSync::sync();
        $this->fish = InventoryItem::create(['name' => 'Valhomas', 'unit' => 'kg', 'unit_cost' => 100, 'is_active' => true]);
        Sanctum::actingAs($this->makeOwner(), ['staff']);
    }

    /** @return array<string, mixed> */
    private function order(array $over = []): array
    {
        return array_merge([
            'supplier_name_text' => 'Mifco',
            'purchase_date' => now()->toDateString(),
            'status' => 'received',
            'paid' => 'full', 'paid_method' => 'cash',
            'items' => [
                ['inventory_item_id' => $this->fish->id, 'name' => 'Valhomas', 'quantity' => 5.34, 'unit_cost' => 105, 'gst_rate_bp' => 0],
                ['name' => 'Woven fabric bag', 'charge' => true, 'quantity' => 1, 'unit_cost' => 2, 'gst_rate_bp' => 800],
            ],
        ], $over);
    }

    public function test_a_charge_is_in_the_total_and_paid_and_moves_no_stock(): void
    {
        $id = $this->postJson('/api/purchases', $this->order())->assertCreated()->json('purchase.id');

        $purchase = Purchase::with('items')->findOrFail($id);
        $this->assertEquals(562.70, (float) $purchase->total);
        $this->assertEquals(562.70, (float) $purchase->paid_amount);
        $charge = $purchase->items->firstWhere('inventory_item_id', null);
        $this->assertSame('Woven fabric bag', $charge->description);
        $this->assertSame('complete', $charge->receive_status);
        $this->assertSame(15, (int) $charge->gst_laar);
        // Only the fish went on the shelf, and nothing new is in the inventory.
        $this->assertSame(1, StockMovement::where('reference_id', $id)->count());
        $this->assertEquals(5.34, (float) $this->fish->fresh()->current_stock);
        $this->assertSame(1, InventoryItem::count());

        // The order reads it back with its own words.
        $this->getJson("/api/purchases/{$id}")->assertOk()->assertJsonFragment(['description' => 'Woven fabric bag']);
    }

    public function test_a_line_with_no_item_that_is_not_a_named_charge_is_refused(): void
    {
        $this->postJson('/api/purchases', $this->order(['items' => [
            ['name' => 'Something', 'quantity' => 1, 'unit_cost' => 2],
        ]]))->assertStatus(422)->assertJsonValidationErrors('items.0.inventory_item_id');
        $this->postJson('/api/purchases', $this->order(['items' => [
            ['name' => '', 'charge' => true, 'quantity' => 1, 'unit_cost' => 2],
        ]]))->assertStatus(422)->assertJsonValidationErrors('items.0.inventory_item_id');
        $this->assertSame(0, Purchase::count());
    }

    public function test_a_draft_keeps_its_charge_when_its_lines_are_saved_again_and_when_it_is_received(): void
    {
        $id = $this->postJson('/api/purchases', $this->order(['status' => 'draft', 'paid' => 'none', 'paid_method' => null]))->assertCreated()->json('purchase.id');

        $this->patchJson("/api/purchases/{$id}", ['items' => [
            ['inventory_item_id' => $this->fish->id, 'quantity' => 6, 'unit_cost' => 105, 'gst_rate_bp' => 0],
            ['name' => 'Woven fabric bag', 'charge' => true, 'quantity' => 1, 'unit_cost' => 3, 'gst_rate_bp' => 0],
        ]])->assertOk();

        $purchase = Purchase::with('items')->findOrFail($id);
        $this->assertSame(2, $purchase->items->count());
        $this->assertSame('Woven fabric bag', $purchase->items->firstWhere('inventory_item_id', null)->description);
        $this->assertEquals(633, (float) $purchase->subtotal);
    }
}
