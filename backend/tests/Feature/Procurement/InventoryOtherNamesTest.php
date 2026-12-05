<?php

declare(strict_types=1);

namespace Tests\Feature\Procurement;

use App\Domains\Inventory\Bills\BillNames;
use App\Domains\Inventory\Bills\BillReader;
use App\Domains\Permissions\PermissionCatalogSync;
use App\Models\InventoryItem;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Owner, 2026-12-05: "it says kundi big, but actually its bread crumbs, some shops use local name
 * or their own name… is it possible to add other names to each inventory item?"
 */
class InventoryOtherNamesTest extends TestCase
{
    use RefreshDatabase;

    private InventoryItem $crumbs;

    private InventoryItem $flour;

    protected function setUp(): void
    {
        parent::setUp();
        PermissionCatalogSync::sync();
        $this->crumbs = InventoryItem::create(['name' => 'Bread crumbs', 'unit' => 'g', 'is_active' => true]);
        $this->flour = InventoryItem::create(['name' => 'Flour', 'unit' => 'kg', 'is_active' => true]);
        Sanctum::actingAs($this->makeOwner(), ['staff']);
    }

    public function test_a_name_typed_ahead_is_what_a_bill_is_matched_by(): void
    {
        $this->postJson("/api/inventory/{$this->crumbs->id}/names", ['text' => 'Kundi Big'])->assertCreated()
            ->assertJsonPath('names.0.text', 'Kundi Big')->assertJsonPath('names.0.source', 'typed');

        // The reader did not know it: the name decides, however the bill spells it.
        $tidy = app(BillReader::class)->tidy(['is_bill' => true, 'shop' => 'Alcyon', 'bill_no' => '', 'date' => now()->toDateString(), 'total' => 225, 'gst_total' => 0, 'note' => '', 'lines' => [
            ['name' => 'KUNDI  BIG.', 'item_id' => 0, 'brand' => '', 'new_name' => 'Kundi Big', 'new_unit' => 'piece', 'quantity' => 5, 'unit' => 'pcs', 'pack_size' => 0, 'unit_price' => 45, 'amount' => 225, 'gst' => false, 'unsure' => false],
        ]]);
        $this->assertSame($this->crumbs->id, $tidy['lines'][0]['item_id']);

        // The reader is shown it too, and the stock search finds the item by it.
        $this->assertStringContainsString('Kundi Big → ' . $this->crumbs->id, app(BillNames::class)->hints());
        $this->getJson('/api/inventory?search=kundi')->assertOk()->assertJsonPath('items.data.0.name', 'Bread crumbs');
    }

    public function test_one_name_means_one_item(): void
    {
        $this->postJson("/api/inventory/{$this->crumbs->id}/names", ['text' => 'Kundi'])->assertCreated();

        // Another item cannot take it without saying so.
        $this->postJson("/api/inventory/{$this->flour->id}/names", ['text' => 'kundi'])->assertStatus(422)
            ->assertJsonPath('held_by.name', 'Bread crumbs');
        $this->postJson("/api/inventory/{$this->flour->id}/names", ['text' => 'kundi', 'move' => true])->assertCreated();
        $this->getJson("/api/inventory/{$this->crumbs->id}/names")->assertJsonCount(0, 'names');
        $this->assertSame($this->flour->id, app(BillNames::class)->itemFor('Kundi'));

        // Its own name, and another item's own name, are not other names.
        $this->postJson("/api/inventory/{$this->flour->id}/names", ['text' => 'FLOUR'])->assertStatus(422);
        $this->postJson("/api/inventory/{$this->flour->id}/names", ['text' => 'Bread Crumbs'])->assertStatus(422);
    }

    public function test_a_name_a_bill_taught_shows_in_the_list_and_can_be_taken_off(): void
    {
        app(BillNames::class)->remember('item', 'B/CRUMB 1KG', $this->crumbs->id, 'kg');

        $names = $this->getJson("/api/inventory/{$this->crumbs->id}/names")->assertOk()->json('names');
        $this->assertSame(['B/CRUMB 1KG', 'kg', 'learned'], [$names[0]['text'], $names[0]['unit'], $names[0]['source']]);

        $this->deleteJson("/api/inventory/{$this->crumbs->id}/names/{$names[0]['id']}")->assertOk()->assertJsonCount(0, 'names');
        $this->assertNull(app(BillNames::class)->itemFor('B/CRUMB 1KG'));
        // Not through another item's address.
        app(BillNames::class)->remember('item', 'Atta', $this->flour->id);
        $id = DB::table('bill_names')->where('text', 'Atta')->value('id');
        $this->deleteJson("/api/inventory/{$this->crumbs->id}/names/{$id}")->assertNotFound();
    }
}
