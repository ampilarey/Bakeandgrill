<?php

declare(strict_types=1);

namespace App\Domains\Inventory\Bills;

use App\Models\InventoryItem;
use App\Models\Supplier;
use Illuminate\Support\Facades\DB;

/**
 * What bills call things, remembered (owner, 2026-11-15: "one shop may have 2-3
 * branches so invoice will be in different shops name. But actually it's one shop.
 * Some items also like that").
 *
 * Nobody fills this in. When a bill becomes a purchase, the name the bill gave the
 * shop and the wording of each line are kept beside the supplier and the inventory
 * item the person settled on (`learn()`). The next bill with that wording is matched
 * to the same supplier and item before anyone looks (`BillReader::tidy()`), and the
 * reader is shown the list so near-identical wordings follow (`hints()`). A wording
 * settled differently later simply replaces the old answer.
 */
class BillNames
{
    private const TABLE = 'bill_names';

    /** "C/COLA 500ML  PET." and "c cola 500ml pet" are one wording. */
    public static function key(string $text): string
    {
        return mb_substr(trim((string) preg_replace('/[^\p{L}\p{N}]+/u', ' ', mb_strtolower($text))), 0, 191);
    }

    public function remember(string $kind, string $text, int $targetId, ?string $unit = null): void
    {
        $key = self::key($text);
        if ($key === '' || $targetId <= 0) {
            return;
        }
        $column = $kind === 'shop' ? 'supplier_id' : 'inventory_item_id';
        $row = DB::table(self::TABLE)->where('kind', $kind)->where('key', $key)->first();
        if ($row === null) {
            DB::table(self::TABLE)->insert([
                'kind' => $kind, 'key' => $key, 'text' => mb_substr(trim($text), 0, 255), $column => $targetId,
                'unit' => $unit, 'uses' => 1, 'created_at' => now(), 'updated_at' => now(),
            ]);

            return;
        }
        DB::table(self::TABLE)->where('id', $row->id)->update([
            $column => $targetId,
            // A name a person typed stays theirs while bills agree with it.
            'source' => (int) $row->{$column} === $targetId ? ($row->source ?? 'learned') : 'learned',
            // The unit the person left on the line this time: a later answer replaces an earlier one.
            'unit' => $unit,
            // The same answer again is one more use; a new answer starts over.
            'uses' => (int) $row->{$column} === $targetId ? $row->uses + 1 : 1,
            'updated_at' => now(),
        ]);
    }

    /**
     * A bill was saved as a purchase: keep what it called the shop and each line,
     * where that differs from the name on file.
     *
     * A line's `unit` (the unit it was bought in, when not the item's own) is kept with its wording, so a bill
     * that never prints "kg" is read as kilos the next time.
     *
     * @param array<int, array{bill_name: string, inventory_item_id: int, unit?: string}> $lines
     */
    public function learn(string $billShop, ?Supplier $supplier, array $lines): void
    {
        if ($supplier !== null && self::key($billShop) !== self::key((string) $supplier->name)) {
            $this->remember('shop', $billShop, (int) $supplier->id);
        }
        $names = InventoryItem::query()->whereIn('id', array_column($lines, 'inventory_item_id'))->pluck('name', 'id');
        foreach ($lines as $line) {
            $name = (string) ($names[$line['inventory_item_id']] ?? '');
            $unit = mb_strtolower(trim((string) ($line['unit'] ?? '')));
            if ($name !== '' && ($unit !== '' || self::key($line['bill_name']) !== self::key($name))) {
                $this->remember('item', $line['bill_name'], $line['inventory_item_id'], $unit !== '' ? mb_substr($unit, 0, 40) : null);
            }
        }
    }

    /**
     * The other names of an inventory item (owner, 2026-12-05: "some shops use local name or their own
     * name… is it possible to add other names to each inventory item?"): what bills have called it and
     * what a person typed, in one list, since they are one memory.
     *
     * @return list<array{id: int, text: string, unit: ?string, uses: int, source: string}>
     */
    public function namesOf(int $itemId): array
    {
        return DB::table(self::TABLE)->where('kind', 'item')->where('inventory_item_id', $itemId)->orderBy('text')
            ->get(['id', 'text', 'unit', 'uses', 'source'])
            ->map(fn ($r) => ['id' => (int) $r->id, 'text' => (string) $r->text, 'unit' => $r->unit, 'uses' => (int) $r->uses, 'source' => (string) $r->source])->all();
    }

    /**
     * A person gives an item another name. One name means one item: a name another item has is
     * refused with that item's name, unless the person says to move it.
     *
     * @return array{ok: bool, message?: string, held_by?: array{id: int, name: string}}
     */
    public function add(InventoryItem $item, string $text, bool $move = false): array
    {
        $text = mb_substr(trim($text), 0, 255);
        $key = self::key($text);
        if ($key === '') {
            return ['ok' => false, 'message' => 'Type the other name.'];
        }
        if ($key === self::key((string) $item->name)) {
            return ['ok' => false, 'message' => 'That is this item\'s own name.'];
        }
        // Another item's own name is never an alias: the reader would not know which is meant.
        $own = InventoryItem::query()->where('is_active', true)->whereKeyNot($item->id)->get(['id', 'name'])
            ->first(fn (InventoryItem $other) => self::key((string) $other->name) === $key);
        if ($own !== null) {
            return ['ok' => false, 'message' => '"' . $text . '" is the name of another item, ' . $own->name . '.'];
        }
        $row = DB::table(self::TABLE)->where('kind', 'item')->where('key', $key)->first();
        if ($row !== null && (int) $row->inventory_item_id !== (int) $item->id && $row->inventory_item_id !== null && !$move) {
            $holder = InventoryItem::query()->find($row->inventory_item_id, ['id', 'name']);
            if ($holder !== null) {
                return ['ok' => false, 'message' => '"' . $text . '" is already another name of ' . $holder->name . '.', 'held_by' => ['id' => (int) $holder->id, 'name' => (string) $holder->name]];
            }
        }
        if ($row === null) {
            DB::table(self::TABLE)->insert([
                'kind' => 'item', 'key' => $key, 'text' => $text, 'inventory_item_id' => $item->id,
                'unit' => null, 'uses' => 0, 'source' => 'typed', 'created_at' => now(), 'updated_at' => now(),
            ]);
        } else {
            $moved = (int) $row->inventory_item_id !== (int) $item->id;
            DB::table(self::TABLE)->where('id', $row->id)->update([
                'inventory_item_id' => $item->id, 'text' => $text, 'source' => 'typed',
                // The unit and the count belonged to the item it used to mean.
                'unit' => $moved ? null : $row->unit, 'uses' => $moved ? 0 : $row->uses, 'updated_at' => now(),
            ]);
        }

        return ['ok' => true];
    }

    /** A name is taken off an item: the next bill with that wording is matched afresh. */
    public function forget(int $itemId, int $nameId): bool
    {
        return DB::table(self::TABLE)->where('kind', 'item')->where('inventory_item_id', $itemId)->where('id', $nameId)->delete() > 0;
    }

    /**
     * The items whose other names hold these words, for a search box: typing "kundi" finds Bread crumbs.
     *
     * @return list<int>
     */
    public function itemIdsLike(string $search): array
    {
        $key = self::key($search);
        if ($key === '') {
            return [];
        }

        return DB::table(self::TABLE)->where('kind', 'item')->whereNotNull('inventory_item_id')
            ->where('key', 'like', '%' . str_replace(['%', '_'], ['\\%', '\\_'], $key) . '%')
            ->limit(50)->pluck('inventory_item_id')->map(fn ($id) => (int) $id)->unique()->values()->all();
    }

    /** The supplier's name on file for what a bill calls the shop, if it has been seen. */
    public function shopFor(string $text): ?string
    {
        $id = DB::table(self::TABLE)->where('kind', 'shop')->where('key', self::key($text))->value('supplier_id');

        return $id === null ? null : Supplier::query()->whereKey($id)->value('name');
    }

    /** The active inventory item a wording was settled on, if it has been seen. */
    public function itemFor(string $text): ?int
    {
        $id = DB::table(self::TABLE)->where('kind', 'item')->where('key', self::key($text))->value('inventory_item_id');

        return $id !== null && InventoryItem::query()->whereKey($id)->where('is_active', true)->exists() ? (int) $id : null;
    }

    /** The unit a wording was bought in the last time a person settled it, if it was not the item's own. */
    public function unitFor(string $text, int $itemId): ?string
    {
        $unit = DB::table(self::TABLE)->where('kind', 'item')->where('key', self::key($text))->where('inventory_item_id', $itemId)->value('unit');

        return is_string($unit) && trim($unit) !== '' ? $unit : null;
    }

    /** For the reader: the wordings people have settled, most used first. */
    public function hints(int $limit = 300): string
    {
        $shops = DB::table(self::TABLE)->where(self::TABLE . '.kind', 'shop')->join('suppliers', 'suppliers.id', '=', self::TABLE . '.supplier_id')
            ->orderByDesc(self::TABLE . '.uses')->limit(100)->get([self::TABLE . '.text', 'suppliers.name'])
            ->map(fn ($r) => $r->text . ' → ' . $r->name)->all();
        $items = DB::table(self::TABLE)->where('kind', 'item')->whereNotNull('inventory_item_id')
            ->orderByDesc('uses')->orderByDesc('updated_at')->limit($limit)->get(['text', 'inventory_item_id'])
            ->map(fn ($r) => $r->text . ' → ' . $r->inventory_item_id)->all();

        return "Names earlier bills gave a shop, and the supplier it is (name on the bill → supplier):\n" . ($shops === [] ? '(none yet)' : implode("\n", $shops))
            . "\n\nWordings on earlier bills, and the inventory item a person chose (wording → item id):\n" . ($items === [] ? '(none yet)' : implode("\n", $items));
    }
}
