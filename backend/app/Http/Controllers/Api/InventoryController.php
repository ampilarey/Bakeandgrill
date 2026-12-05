<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Inventory\DTOs\StockLevelChangedData;
use App\Domains\Inventory\Events\StockLevelChanged;
use App\Domains\Inventory\Services\RestockIntelligenceService;
use App\Domains\Inventory\Services\StockVariancePolicy;
use App\Http\Controllers\Controller;
use App\Http\Requests\AdjustInventoryRequest;
use App\Http\Requests\StockCountRequest;
use App\Http\Requests\StoreInventoryItemRequest;
use App\Http\Requests\UpdateInventoryItemRequest;
use App\Models\InventoryBrandPhoto;
use App\Models\InventoryItem;
use App\Models\InventoryReorderAlert;
use App\Models\PurchaseItem;
use App\Models\StockMovement;
use App\Models\Supplier;
use App\Models\SupplierPriceHistory;
use App\Services\AuditLogService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\ValidationException;

class InventoryController extends Controller
{
    public function __construct(
        private readonly RestockIntelligenceService $restock,
    ) {}

    public function index(Request $request)
    {
        /*
         * Packs come with the list so the row can say "5 × 500 ml tin" beside
         * the stock figure. Owner, 2026-09-06: "i dont see pack size" — the
         * only way to know an item had any was to open a modal behind an
         * unlabelled 📦 button, so in practice nobody knew.
         *
         * One extra query for the page, not one per row.
         */
        $query = InventoryItem::query()->with([
            'category:id,name',
            'purchaseUnits:id,inventory_item_id,name,base_units,barcode',
        ]);

        if ($request->boolean('active_only')) {
            $query->where('is_active', true);
        }

        if ($request->filled('category_id')) {
            $query->where('inventory_category_id', (int) $request->query('category_id'));
        }

        if ($request->boolean('low_stock') || $request->query('low_stock') === '1') {
            $query->whereNotNull('reorder_point')
                ->whereColumn('current_stock', '<=', 'reorder_point');
        }

        if ($request->filled('search')) {
            $request->validate(['search' => 'sometimes|string|max:100']);
            $search = substr((string) $request->query('search', ''), 0, 100);
            // Its other names too: typing "kundi" finds Bread crumbs (owner, 2026-12-05).
            $byOtherName = app(\App\Domains\Inventory\Bills\BillNames::class)->itemIdsLike($search);
            $query->where(function ($q) use ($search, $byOtherName) {
                $q->where('name', 'like', "%{$search}%")
                    ->orWhere('sku', 'like', "%{$search}%");
                if ($byOtherName !== []) {
                    $q->orWhereIn('id', $byOtherName);
                }
            });
        }

        /*
         * The admin stock list wants the whole store on one screen — its
         * sort ("runs out soonest") is meaningless over a 50-row slice — so
         * it may ask for bigger pages and walks them all. Capped so nobody
         * pulls ten thousand rows in one request.
         */
        $perPage = min(max((int) $request->query('per_page', 50), 10), 500);
        $page = $query->orderBy('name')->paginate($perPage);

        /*
         * How fast each item goes, so the list can say "water: ~5 bottles a
         * day" (owner, 2026-09-06). Two rates, over the last 30 days:
         *
         *   - `usage_per_day`: real consumption — sale (recipe deductions)
         *     and waste movements. The truer number, when recipes track it.
         *   - `bought_per_day`: how fast it is bought in. The fallback for
         *     items nothing deducts automatically — bottled water bought
         *     five a day IS used five a day, give or take the shelf.
         *
         * Two grouped queries for the whole page, not one per row.
         */
        $ids = collect($page->items())->pluck('id')->all();
        $since = now()->subDays(30);

        $usedByItem = DB::table('stock_movements')
            ->whereIn('inventory_item_id', $ids)
            // 'production': ingredients the kitchen used making prepared
            // stock — going through it as surely as a sale (2026-09-07 audit).
            ->whereIn('type', ['sale', 'waste', 'deduction', 'production'])
            ->where('quantity', '<', 0)
            ->whereRaw(StockMovement::OCCURRED_AT_SQL . ' >= ?', [$since])
            ->selectRaw('inventory_item_id, SUM(ABS(quantity)) as used')
            ->groupBy('inventory_item_id')
            ->pluck('used', 'inventory_item_id');

        $boughtByItem = DB::table('stock_movements')
            ->whereIn('inventory_item_id', $ids)
            ->where('type', 'purchase')
            ->where('quantity', '>', 0)
            ->whereRaw(StockMovement::OCCURRED_AT_SQL . ' >= ?', [$since])
            ->selectRaw('inventory_item_id, SUM(quantity) as bought')
            ->groupBy('inventory_item_id')
            ->pluck('bought', 'inventory_item_id');

        $page->through(function (InventoryItem $item) use ($usedByItem, $boughtByItem) {
            $used = round(((float) ($usedByItem[$item->id] ?? 0)) / 30, 3);
            $bought = round(((float) ($boughtByItem[$item->id] ?? 0)) / 30, 3);
            $rate = $used > 0 ? $used : $bought;

            $item->setAttribute('usage_per_day', $used);
            $item->setAttribute('bought_per_day', $bought);
            // Which rate the days-left figure stands on, so the screen can say.
            $item->setAttribute('usage_source', $used > 0 ? 'used' : ($bought > 0 ? 'bought' : null));
            $item->setAttribute(
                'days_left',
                $rate > 0 && (float) $item->current_stock > 0
                    ? (int) floor(((float) $item->current_stock) / $rate)
                    : null,
            );

            return $item;
        });

        return response()->json([
            'items' => $page,
            /*
             * Every unit already in use, so the item form can offer a list
             * instead of an empty box. Owner, 2026-09-06: "cannot see unit
             * list". Whatever this kitchen actually measures in beats any
             * list I could guess, and the field still takes a typed one.
             *
             * Sent whole rather than per page: it is the vocabulary of the
             * whole store, not of the fifty rows on screen.
             */
            'units' => InventoryItem::query()
                ->whereNotNull('unit')
                ->where('unit', '!=', '')
                ->distinct()
                ->orderBy('unit')
                ->pluck('unit')
                ->values(),
        ]);
    }

    public function store(StoreInventoryItemRequest $request)
    {
        /*
         * Owner, 2026-09-09: "why 2 items in same name" — two Ghee rows, one
         * with pack sizes and one without, because the pack editor could not
         * be found from the create form and a second item looked like the way
         * to get one. Nothing stopped it: SKU and barcode are unique, the name
         * never was.
         *
         * Not blocked outright — only the person typing knows whether this is
         * a second thing that happens to share a name — but not silent either,
         * because a duplicate splits the stock count, splits the recipe link,
         * and leaves the price comparison with nothing to compare.
         */
        $name = trim((string) $request->input('name'));
        if (!$request->boolean('allow_duplicate_name')) {
            $existing = InventoryItem::query()
                ->whereRaw('LOWER(TRIM(name)) = ?', [mb_strtolower($name)])
                ->first();

            if ($existing !== null) {
                return response()->json([
                    'message' => sprintf(
                        'There is already an item called "%s" (%s %s on hand%s). Adding a second one splits the stock count and the recipe link between them.',
                        $existing->name,
                        rtrim(rtrim(number_format((float) $existing->current_stock, 3, '.', ''), '0'), '.'),
                        $existing->unit,
                        $existing->is_active ? '' : ', archived',
                    ),
                    'conflict' => 'inventory_item_name_in_use',
                    'existing' => [
                        'id' => $existing->id,
                        'name' => $existing->name,
                        'unit' => $existing->unit,
                        'current_stock' => (float) $existing->current_stock,
                        'is_active' => (bool) $existing->is_active,
                    ],
                ], 409);
            }
        }

        $item = InventoryItem::create($request->safe()->except('allow_duplicate_name'));

        return response()->json(['item' => $item], 201);
    }

    /**
     * Tables that belong to an item rather than record something that happened
     * to it. They go when it goes, and none of them is a reason to keep it.
     */
    private const OWNED_TABLES = [
        'inventory_purchase_units',
        'inventory_brand_photos',
        'inventory_reorder_alerts',
    ];

    /** Table name → what it is, for somebody who has never seen the schema. */
    private const USE_LABELS = [
        'stock_movements' => 'stock movements',
        'purchase_items' => 'purchase order lines',
        'recipe_items' => 'recipes',
        'purchase_request_items' => 'staff requests',
        'supplier_price_history' => 'supplier prices',
        'stock_count_items' => 'stock counts',
        'kitchen_production_items' => 'kitchen production',
        'invoice_items' => 'invoice lines',
        'waste_logs' => 'waste records',
    ];

    /**
     * What an item is caught up in, as table → how many rows.
     *
     * Read off the schema rather than a hand-written list: a table added later
     * that points at inventory items is covered the day it exists, which a
     * list of names in this file would not be. The cost is a column check per
     * table, and this runs once, on a delete somebody asked for.
     *
     * @return array<string, int>
     */
    private function whatUsesItem(int $itemId): array
    {
        $used = [];

        foreach (Schema::getTableListing() as $table) {
            $table = str_contains($table, '.') ? substr((string) strrchr($table, '.'), 1) : $table;
            if ($table === 'inventory_items' || in_array($table, self::OWNED_TABLES, true)) {
                continue;
            }
            if (!Schema::hasColumn($table, 'inventory_item_id')) {
                continue;
            }
            $count = DB::table($table)->where('inventory_item_id', $itemId)->count();
            if ($count > 0) {
                $used[$table] = $count;
            }
        }

        return $used;
    }

    /**
     * Delete an item, but only one that never happened.
     *
     * Owner, 2026-09-09: "how to del an item in inventory." There was no way
     * at all, which is wrong for the case this exists to serve — a name typed
     * badly five minutes ago, with nothing behind it.
     *
     * It stays wrong to offer it for an item that has been bought, counted or
     * cooked with: those rows are the purchase history and the cost of goods,
     * and deleting the item either destroys them or orphans them. That item
     * gets archived instead, which is the honest version of "stop showing me
     * this" — it keeps every figure that has already been reported.
     */
    public function destroy(Request $request, $id): JsonResponse
    {
        $item = InventoryItem::query()->findOrFail($id);

        $used = $this->whatUsesItem((int) $item->id);
        $onHand = (float) $item->current_stock;

        if ($used !== [] || abs($onHand) > 0.000001) {
            $reasons = [];
            if (abs($onHand) > 0.000001) {
                $reasons[] = sprintf('%s %s still on the shelf', rtrim(rtrim(number_format($onHand, 3, '.', ''), '0'), '.'), $item->unit);
            }
            foreach ($used as $table => $count) {
                $reasons[] = sprintf('%d %s', $count, self::USE_LABELS[$table] ?? str_replace('_', ' ', $table));
            }

            return response()->json([
                'message' => sprintf(
                    '%s has %s, so deleting it would take that history with it. Archive it instead — it stops appearing on the buying and stock screens, and every figure already reported stays put.',
                    $item->name,
                    implode(', ', $reasons),
                ),
                'conflict' => 'inventory_item_in_use',
                'used_by' => $used,
                'stock_on_hand' => $onHand,
            ], 409);
        }

        $name = $item->name;
        // Packs and brand pictures are the item's own, and cascade with it.
        // The rows cascade; the files do not (audit, 2026-09-18), so the
        // item's picture and every packet picture go from the disk here.
        $files = InventoryBrandPhoto::query()
            ->where('inventory_item_id', $item->id)
            ->whereNotNull('file_path')
            ->pluck('file_path')
            ->all();
        if ($item->photo_path !== null) {
            $files[] = $item->photo_path;
        }
        $item->delete();
        if ($files !== []) {
            Storage::disk('public')->delete($files);
        }

        app(AuditLogService::class)->log(
            'inventory.item_deleted',
            'InventoryItem',
            (int) $id,
            ['name' => $name],
            [],
            [],
            $request,
        );

        return response()->json(['deleted' => true]);
    }

    public function show(Request $request, $id)
    {
        $item = InventoryItem::with('category:id,name')->findOrFail($id);

        $movements = $item->stockMovements()
            ->with('user:id,name')
            ->orderByDesc('id')
            ->paginate(min(max((int) $request->query('per_page', 50), 10), 100));

        return response()->json([
            'item' => $item,
            'movements' => [
                'data' => $movements->items(),
                'current_page' => $movements->currentPage(),
                'last_page' => $movements->lastPage(),
                'total' => $movements->total(),
            ],
        ]);
    }

    public function update(UpdateInventoryItemRequest $request, $id)
    {
        $item = InventoryItem::findOrFail($id);
        $wasExcluded = (bool) $item->restock_excluded;
        $item->update($request->validated());

        $resolvedAlerts = 0;
        if (!$wasExcluded && (bool) $item->restock_excluded) {
            $resolvedAlerts = $this->restock->resolveOpenAlertsForItems([(int) $item->id]);
        }

        return response()->json([
            'item' => $item,
            'resolved_alerts' => $resolvedAlerts,
        ]);
    }

    public function adjust(AdjustInventoryRequest $request, $id)
    {
        $validated = $request->validated();

        // S5: a write-down worth real money says why, the same rule as a count.
        $subject = InventoryItem::findOrFail($id);
        $adjustCost = isset($validated['unit_cost'])
            ? (float) $validated['unit_cost']
            : (float) ($subject->unit_cost ?? 0);
        if (trim((string) ($validated['notes'] ?? '')) === ''
            && StockVariancePolicy::needsReason((float) $validated['quantity'], $adjustCost)) {
            throw ValidationException::withMessages(['notes' => [sprintf(
                'This adjustment is worth MVR %s. A reason is needed at MVR %s or more.',
                number_format(StockVariancePolicy::varianceValueMvr((float) $validated['quantity'], $adjustCost), 2),
                number_format(StockVariancePolicy::thresholdMvr(), 2),
            )]]);
        }

        [$item, $movement] = DB::transaction(function () use ($validated, $id, $request) {
            $item = InventoryItem::lockForUpdate()->findOrFail($id);
            $oldStock = (float) ($item->current_stock ?? 0);
            $quantity = (float) $validated['quantity'];

            $item->current_stock = $oldStock + $quantity;
            $item->save();

            event(new StockLevelChanged(new StockLevelChangedData(
                itemId: $item->id,
                itemName: $item->name,
                oldQuantity: $oldStock,
                newQuantity: (float) $item->current_stock,
                reason: 'adjustment',
            )));

            $movementPayload = [
                'inventory_item_id' => $item->id,
                'user_id' => $request->user()?->id,
                'type' => $validated['type'],
                'quantity' => $quantity,
                'balance_after' => $item->current_stock,
                'unit_cost' => $validated['unit_cost'] ?? null,
                'reference_type' => 'manual',
                'reference_id' => null,
                'notes' => $validated['notes'] ?? null,
            ];
            if (!empty($validated['idempotency_key'])) {
                if (StockMovement::where('idempotency_key', $validated['idempotency_key'])->exists()) {
                    return [$item->fresh(), StockMovement::where('idempotency_key', $validated['idempotency_key'])->first()];
                }
                $movementPayload['idempotency_key'] = $validated['idempotency_key'];
            }

            $movement = StockMovement::create($movementPayload);

            app(AuditLogService::class)->log(
                'inventory.adjusted',
                'InventoryItem',
                $item->id,
                ['current_stock' => $oldStock],
                ['current_stock' => $item->current_stock],
                ['movement_id' => $movement->id, 'type' => $validated['type']],
                $request,
            );

            return [$item, $movement];
        });

        return response()->json([
            'item' => $item,
            'movement' => $movement,
        ]);
    }

    public function stockCount(StockCountRequest $request)
    {
        $validated = $request->validated();
        $adjustments = [];

        // Stock audit, 2026-09-03 (S2): a count is a money event, not a typing
        // exercise. Every line is valued at what the item costs, and one worth
        // more than the house threshold has to say why before it is written.
        $threshold = StockVariancePolicy::thresholdMvr();
        $missingReasons = [];
        foreach ($validated['counts'] as $index => $count) {
            $item = InventoryItem::find($count['inventory_item_id']);
            if ($item === null) {
                continue;
            }
            $difference = (float) $count['quantity'] - (float) ($item->current_stock ?? 0);
            $note = trim((string) ($count['notes'] ?? ''));
            if ($note === '' && StockVariancePolicy::needsReason($difference, (float) ($item->unit_cost ?? 0))) {
                $missingReasons["counts.$index.notes"] = [sprintf(
                    '%s is out by %s %s — MVR %s. A reason is needed for a difference worth MVR %s or more.',
                    $item->name,
                    rtrim(rtrim(number_format(abs($difference), 3, '.', ''), '0'), '.'),
                    $item->unit ?? 'units',
                    number_format(StockVariancePolicy::varianceValueMvr($difference, (float) ($item->unit_cost ?? 0)), 2),
                    number_format($threshold, 2),
                )];
            }
        }
        if ($missingReasons !== []) {
            throw ValidationException::withMessages($missingReasons);
        }

        DB::transaction(function () use ($validated, $request, &$adjustments) {
            foreach ($validated['counts'] as $count) {
                $item = InventoryItem::lockForUpdate()->findOrFail($count['inventory_item_id']);
                $newQuantity = (float) $count['quantity'];
                $oldQuantity = (float) ($item->current_stock ?? 0);
                $difference = $newQuantity - $oldQuantity;
                $unitCost = (float) ($item->unit_cost ?? 0);
                $varianceValue = StockVariancePolicy::varianceValueMvr($difference, $unitCost);

                $item->current_stock = $newQuantity;
                $item->save();

                $movement = StockMovement::create([
                    'inventory_item_id' => $item->id,
                    'user_id' => $request->user()?->id,
                    'type' => 'adjustment',
                    'quantity' => $difference,
                    'balance_after' => $item->current_stock,
                    'unit_cost' => $unitCost,
                    'reference_type' => 'stock_count',
                    'reference_id' => null,
                    'notes' => $count['notes'] ?? 'Stock count',
                ]);

                app(AuditLogService::class)->log(
                    'inventory.stock_counted',
                    'InventoryItem',
                    $item->id,
                    ['current_stock' => $oldQuantity],
                    ['current_stock' => $item->current_stock],
                    [
                        'movement_id' => $movement->id,
                        'difference' => $difference,
                        'variance_value_mvr' => $varianceValue,
                        'reason' => $count['notes'] ?? null,
                    ],
                    $request,
                );

                $adjustments[] = [
                    'item_id' => $item->id,
                    'name' => $item->name,
                    'difference' => $difference,
                    'balance_after' => $item->current_stock,
                    'unit_cost' => $unitCost,
                    'variance_value_mvr' => $varianceValue,
                ];
            }
        });

        return response()->json([
            'adjustments' => $adjustments,
            'variance_value_mvr' => round(array_sum(array_column($adjustments, 'variance_value_mvr')), 2),
            'reason_threshold_mvr' => $threshold,
        ]);
    }

    public function lowStock()
    {
        $items = InventoryItem::whereNotNull('reorder_point')
            ->whereRaw('COALESCE(current_stock, 0) <= reorder_point')
            ->orderBy('name')
            ->get();

        return response()->json(['items' => $items]);
    }

    public function priceHistory($id)
    {
        $items = PurchaseItem::with('purchase.supplier')
            ->where('inventory_item_id', $id)
            ->orderByDesc('created_at')
            ->limit(50)
            ->get()
            ->map(function ($item) {
                return [
                    'purchase_id' => $item->purchase_id,
                    'purchase_number' => $item->purchase?->purchase_number,
                    'supplier' => $item->purchase?->supplier?->name,
                    // Floats, not the decimal cast's strings: the admin
                    // declares these as numbers and calls toFixed on them,
                    // which is a white screen the moment an item has any
                    // history at all (owner, 2026-09-07).
                    'unit_cost' => (float) $item->unit_cost,
                    'quantity' => (float) $item->quantity,
                    'purchase_date' => $item->purchase?->purchase_date?->toDateString(),
                ];
            });

        return response()->json(['history' => $items]);
    }

    /**
     * What this costs and how much of it you got through.
     *
     * Owner, 2026-09-06: "I need to know the best price and total quantity of
     * the product utilized even though different brands and sizes."
     *
     * The comparison is per base unit throughout, which is the only way a
     * 100 ml tin of one brand and a 500 ml tin of another are the same kind of
     * number. `?days=` windows it (default 90, 0 for all time).
     */
    public function costUsage(Request $request, $id)
    {
        $item = InventoryItem::with('purchaseUnits:id,inventory_item_id,name,base_units')->findOrFail($id);

        $days = (int) $request->query('days', '90');
        $days = $days > 0 ? min($days, 3650) : 0;

        $service = app(\App\Domains\Inventory\Services\InventoryCostUsageService::class);

        return response()->json([
            'item' => [
                'id' => $item->id,
                'name' => $item->name,
                'unit' => $item->unit,
                'on_hand' => (float) ($item->current_stock ?? 0),
                'packs' => $item->purchaseUnits->map(fn ($p) => [
                    'id' => $p->id,
                    'name' => $p->name,
                    'base_units' => (float) $p->base_units,
                ])->values(),
            ],
            'prices' => $service->priceComparison($item, $days),
            'usage' => $service->usage($item, $days),
            // A picture of each brand on the shelf, keyed by the brand folded
            // to lower case, so the price table can show which tin a row is
            // talking about (owner, 2026-09-09).
            'brand_photos' => InventoryBrandPhoto::forItems([$item->id])[$item->id] ?? [],
        ]);
    }

    /**
     * Who sold this cheapest, lately.
     *
     * Stock audit, 2026-09-03 (S3): this read `purchase_items` alone, so every
     * price paid through the buying list — most of the day-to-day buying, which
     * records into `supplier_price_history` — was invisible to it. It also took
     * an all-time minimum, so a price from a year ago beat a real quote from
     * this week. Both paths write price history, so that is the source now, and
     * it is windowed: `?days=` (default 90, 0 for all time).
     */
    public function cheapestSupplier(Request $request, $id)
    {
        $days = (int) $request->query('days', '90');
        $days = $days > 0 ? min($days, 3650) : 0;

        $query = SupplierPriceHistory::query()
            ->select('supplier_id', DB::raw('MIN(unit_price) as min_cost'), DB::raw('MAX(recorded_at) as last_seen'))
            ->where('inventory_item_id', $id)
            ->whereNotNull('supplier_id')
            ->where('unit_price', '>', 0)
            ->groupBy('supplier_id')
            ->orderBy('min_cost');

        $windowed = (clone $query)
            ->where('recorded_at', '>=', now()->subDays($days)->toDateString());

        $record = $days > 0 ? $windowed->first() : null;
        $fromWindow = $record !== null;
        if ($record === null) {
            // Nothing bought lately — fall back to the whole history rather
            // than pretending nobody has ever sold it.
            $record = $query->first();
        }

        if (!$record || !$record->supplier_id) {
            return response()->json(['supplier' => null]);
        }

        $supplier = Supplier::find($record->supplier_id);

        return response()->json([
            'supplier' => $supplier ? [
                'id' => $supplier->id,
                'name' => $supplier->name,
                'min_cost' => (float) $record->min_cost,
                'last_seen' => $record->last_seen,
                'within_window' => $fromWindow,
                'window_days' => $days,
            ] : null,
        ]);
    }

    /**
     * Acknowledge / dismiss an open reorder alert (does not change stock).
     */
    public function resolveReorderAlert(int $id): JsonResponse
    {
        $alert = InventoryReorderAlert::query()->findOrFail($id);

        if ($alert->resolved_at !== null) {
            return response()->json([
                'alert' => $alert,
                'message' => 'Alert was already resolved.',
            ]);
        }

        $alert->update(['resolved_at' => now()]);

        return response()->json([
            'alert' => $alert->fresh(),
            'message' => 'Reorder alert resolved.',
        ]);
    }
}
