<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Catalog\Services\ItemChannelSeeder;
use App\Domains\Catalog\Services\MenuBulkUpdateService;
use App\Domains\Gst\Services\GstItemTaxNormalizer;
use App\Domains\Inventory\Services\RecipeStockService;
use App\Domains\Kitchen\Services\KitchenMenuResolver;
use App\Domains\Menu\Services\ComboCompositionService;
use App\Domains\Menu\Services\PlatterCompositionService;
use App\Http\Controllers\Controller;
use App\Http\Requests\BulkUpdateItemsRequest;
use App\Http\Requests\StoreItemRequest;
use App\Http\Requests\UpdateItemRequest;
use App\Models\Category;
use App\Models\Item;
use App\Models\ItemChannelAvailability;
use App\Models\Variant;
use App\Services\AvailabilityResult;
use App\Services\EffectivePriceService;
use App\Services\ItemAvailabilityService;
use App\Services\OrderFulfilDateService;
use App\Services\RecipeCostCalculator;
use App\Services\SpecialPricingService;
use App\Services\TomorrowDailyCapacityService;
use App\Services\VariantSyncService;
use App\Support\MediaFileCleaner;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

class ItemController extends Controller
{
    private function resolvePublicChannel(Request $request, KitchenMenuResolver $resolver): string
    {
        $ch = $request->query('channel');
        // `catering` is a display/listing channel for the event wizard — it does
        // NOT make items orderable in immediate flows (ORDERING_CHANNELS).
        if (is_string($ch) && in_array($ch, KitchenMenuResolver::CHANNELS, true)) {
            return $ch;
        }

        $ot = $request->query('for_order_type');
        if (is_string($ot)) {
            return $resolver->channelForOrderType($ot);
        }

        return 'online_pickup';
    }

    /**
     * Display a listing of items
     */
    public function index(Request $request, KitchenMenuResolver $kitchenMenuResolver, ItemAvailabilityService $availability, SpecialPricingService $specialPricing, EffectivePriceService $effectivePricing)
    {
        /*
         * A customer surface asking for the customer menu gets the customer
         * menu, whoever is holding the phone.
         *
         * Owner, 2026-09-05: an item was missing from the order app but present
         * in a private window. The owner was signed in to the order app with
         * their own staff account, so this check turned on admin mode for what
         * is a customer app — and admin mode paginates at 25 instead of 100.
         * The item was 46th in the menu, so it fell off page one, and the app,
         * which reads only `data`, never saw it. Signing in must not change
         * what is on the menu.
         *
         * `view=customer` only ever narrows what comes back, so honouring it
         * from the client grants nothing.
         */
        $isCustomerView = $request->query('view') === 'customer';

        $isAdmin = !$isCustomerView
                   && $request->user('sanctum') instanceof \App\Models\User
                   && $request->user('sanctum')->tokenCan('staff');
        // Cost price, margin and profit are owner-only (recipes.manage). A menu
        // manager sees the item and its selling price but not what it costs to
        // make — that stays with whoever holds the costing permission.
        $canSeeCost = $request->user('sanctum') instanceof \App\Models\User
                   && app(\App\Domains\Permissions\Services\PermissionService::class)
                       ->hasPermission($request->user('sanctum'), 'recipes.manage');
        // How many sold lately is a sales figure: shown to, and sortable by,
        // whoever may open the reports (owner, 2026-11-24).
        $canSeeSales = $isAdmin
                   && app(\App\Domains\Permissions\Services\PermissionService::class)
                       ->hasPermission($request->user('sanctum'), 'reports.view');
        // Public /items route — POS passes view=pos without staff middleware.
        $isPosView = $request->query('view') === 'pos';

        $with = ['category', 'variants', 'modifiers', 'packagingOptions', 'extraCategories'];
        // Sizes cut from one ingredient pool need the recipe to say how many
        // of each are still makeable (see RecipeStockService).
        if (!$isAdmin || $isPosView) {
            $with[] = 'recipe.recipeItems.inventoryItem';
        }
        if ($isAdmin && !$isPosView) {
            $with[] = 'menuGroup';
            $with[] = 'channelAvailabilities';
            $with[] = 'comboItems.item';
            $with[] = 'comboItems.variant';
            $with[] = 'platterGroups.allowedItems.item';
            $with[] = 'platterGroups.allowedItems.variant';
            $with[] = 'recipe.recipeItems.inventoryItem';
        }
        // Public / POS need catering flag for Events & Catering sections.
        if (!$isAdmin || $isPosView) {
            $with[] = 'channelAvailabilities';
        }
        $query = Item::with($with);

        if (!$isAdmin) {
            $query->withCount(['reviews as review_count' => fn ($q) => $q->where('status', 'approved')])
                ->withAvg(['reviews as avg_rating' => fn ($q) => $q->where('status', 'approved')], 'rating')
                // Last-30-day order lines for “most selling” menu filters (non-cancelled).
                ->withCount(['orderItems as sales_30d' => function ($q) {
                    $q->whereHas('order', function ($order) {
                        $order->where('status', '!=', 'cancelled')
                            ->where('created_at', '>=', now()->subDays(30));
                    });
                }]);
        }

        $channel = $this->resolvePublicChannel($request, $kitchenMenuResolver);

        if (!$isAdmin) {
            $query->where('is_active', true);
            $query->with([
                // `is_active` and the child's sizes are what BundlePricingService
                // prices a discounted bundle from; without them every child looks
                // inactive and the bundle falls back to its own price.
                'comboItems.item:id,name,name_dv,base_price,image_url,is_available,is_active,has_variants',
                'comboItems.item.variants',
                'comboItems.variant:id,item_id,name,price',
                'platterGroups.allowedItems.variant:id,item_id,name,price',
                // Full child Item models — public platter picker needs availability + tomorrow_remaining.
                'platterGroups.allowedItems.item.recipe.recipeItems.inventoryItem',
                // The size check in ItemAvailabilityService needs these.
                'platterGroups.allowedItems.item.variants',
                'photos',
            ]);
            /*
             * Owner, 2026-09-05: an item vanished from the order app while
             * still showing on the website menu, and nothing said why. Items
             * this channel has switched off are now listed and marked
             * unavailable instead of disappearing — the customer sees the dish
             * exists, and `available_now: false` stops it reaching a cart.
             *
             * Catering keeps the hard filter: it is a separate wizard, and
             * every non-catering item greyed out inside it would be noise.
             * So does a caller passing `available_only` — asking for what can
             * be ordered and getting back what cannot would be a plain lie.
             */
            $kitchenMenuResolver->scopeItemsForChannel(
                $query,
                $channel,
                keepDisabled: $channel !== 'catering' && !$request->has('available_only'),
            );
        } elseif ($isPosView) {
            // POS register only needs sellable items for the active order
            // type — skip the admin payload (channel grid, cost, stock).
            $query->where('is_active', true);
            $kitchenMenuResolver->scopeItemsForChannel($query, $channel);
        }

        // Filter by category
        if ($request->has('category_id')) {
            if ($request->boolean('with_subcategories')) {
                // A main category holds its dishes in its sub-categories (owner, 2026-11-15:
                // Social Hub → Videos, Hedhika picked, "No items found").
                $ids = Category::query()->where('parent_id', (int) $request->category_id)->pluck('id')
                    ->push((int) $request->category_id)->all();
                $query->whereIn('category_id', $ids);
            } else {
                $query->where('category_id', $request->category_id);
            }
        }

        // Search by name or SKU (capped at 100 characters to prevent LIKE abuse)
        if ($request->has('search')) {
            $search = Str::limit(strip_tags($request->query('search', '')), 100, '');
            $query->where(function ($q) use ($search) {
                $q->where('name', 'like', "%{$search}%")
                    ->orWhere('name_dv', 'like', "%{$search}%")
                    ->orWhere('sku', 'like', "%{$search}%");
            });
        }

        // Filter by availability (public only)
        if (!$isAdmin && $request->has('available_only')) {
            $query->where('is_available', true)
                ->where(function ($q) {
                    $q->whereNull('snoozed_until')->orWhere('snoozed_until', '<=', now());
                });
        }

        $perPage = $isPosView
            ? min(100, max(10, (int) $request->input('per_page', 100)))
            : ($isAdmin
                ? min(100, max(10, (int) $request->input('per_page', 25)))
                // The public menu gets every dish in one reply (menu audit,
                // 2026-11-15: at 133 dishes the order app fetched page 1,
                // waited, then fetched page 2 before it could show anything).
                : 500);
        // Admin list order (owner, 2026-09-03: "there is no sort option in
        // menu items"). The public menu and the POS keep the menu's own
        // sort_order; the admin table can be ordered by what the manager
        // is doing — pricing, tidying a category, finding what was just
        // edited. Anything not on the list falls back to the menu order.
        $sort = ($isAdmin && !$isPosView) ? (string) $request->query('sort', 'menu') : 'menu';
        match ($sort) {
            'name' => $query->orderBy('name'),
            'name_desc' => $query->orderByDesc('name'),
            'price' => $query->orderBy('base_price')->orderBy('name'),
            'price_desc' => $query->orderByDesc('base_price')->orderBy('name'),
            'category' => $query
                ->orderBy(Category::select('sort_order')->whereColumn('categories.id', 'items.category_id'))
                ->orderBy(Category::select('name')->whereColumn('categories.id', 'items.category_id'))
                ->orderBy('sort_order')->orderBy('name'),
            'updated' => $query->orderByDesc('updated_at')->orderBy('name'),
            'unavailable' => $query->orderBy('is_available')->orderBy('is_active')->orderBy('sort_order')->orderBy('name'),
            'sold', 'sold_desc' => $canSeeSales
                ? $query->orderBy(\App\Domains\Reporting\Services\ItemSales::soldSubquery(), $sort === 'sold' ? 'asc' : 'desc')->orderBy('name')
                : $query->orderBy('sort_order')->orderBy('name'),
            default => $query->orderBy('sort_order')->orderBy('name'),
        };
        $items = $query->paginate($perPage);

        // Sold in the last 30 days, one query for the page (null: not shown).
        $soldMap = ($canSeeSales && !$isPosView)
            ? \App\Domains\Reporting\Services\ItemSales::soldByItem($items->getCollection()->pluck('id')->map(fn ($id) => (int) $id)->all())
            : null;

        // Remaining count for collect-tomorrow (never expose the configured capacity).
        $tomorrowRemainingMap = [];
        if (!$isAdmin || $isPosView) {
            $tomorrowDate = app(OrderFulfilDateService::class)->allowedTomorrowDateString();
            $capacity = app(TomorrowDailyCapacityService::class);
            $tomorrowRemainingMap = $capacity->remainingMap($items->getCollection(), $tomorrowDate);

            // Platter allowed-children may not appear as top-level menu rows — still need remaining.
            if (!$isAdmin) {
                $childIds = app(PlatterCompositionService::class)
                    ->collectChildItemIds($items->getCollection());
                if ($childIds !== []) {
                    $childModels = Item::query()->whereIn('id', $childIds)->get();
                    $tomorrowRemainingMap += $capacity->remainingMap($childModels, $tomorrowDate);
                }
            }
        }

        // Admin gets full data; public / POS get stripped response + availability metadata
        /*
         * Which dishes wear the NEW badge. Owner, 2026-09-05: "In blade menu
         * new items are marked. But on order app its not showing." The rule
         * used to live inside MenuPageController, so only the website could
         * apply it. Both surfaces now read the same service, so both mark the
         * same dishes.
         */
        $newItemIds = (!$isAdmin || $isPosView)
            ? app(\App\Domains\Catalog\Services\NewMenuItemService::class)->newItemIds()
            : [];

        $bundlePricing = app(\App\Domains\Menu\Services\BundlePricingService::class);
        $backdrops = app(\App\Domains\Catalog\Support\CutoutBackdrop::class);

        $transformed = $items->through(function ($item) use ($isAdmin, $canSeeCost, $isPosView, $availability, $channel, $specialPricing, $effectivePricing, $tomorrowRemainingMap, $newItemIds, $bundlePricing, $backdrops, $soldMap) {
            $includeAvailability = !$isAdmin || $isPosView;
            $includeAdminExtras = $isAdmin && !$isPosView;
            $includeCost = $canSeeCost && !$isPosView;
            $recipeCosts = $includeCost ? app(RecipeCostCalculator::class) : null;
            $activeSpecial = $includeAvailability
                ? $specialPricing->activeSpecialsByItemId()->get($item->id)
                : null;
            $baseSpecial = $includeAvailability
                ? $effectivePricing->resolveUnitPrice($item->id, (float) $item->base_price, $item)
                : null;
            // Each size draws on the shared ingredient pool at its own rate, so
            // "how many are left" is answered per size — a full and a half of
            // the same dish sell out at different moments.
            $variantPortions = $includeAvailability
                ? app(RecipeStockService::class)->portionsByVariant($item)
                : [];
            $data = [
                'id' => $item->id,
                'name' => $item->name,
                'name_dv' => $item->name_dv,
                'card_name' => $item->card_name,
                'card_name_dv' => $item->card_name_dv,
                'description' => $item->description,
                'short_description' => $item->short_description,
                'short_description_dv' => $item->short_description_dv,
                'sku' => $item->sku,
                'image_url' => $item->display_image_url,
                // The see-through thumbnail for the small cards and the circle
                // behind it, resolved item → category → parent → default.
                // Cards fall back to the photo when there is no cut-out.
                'cutout_url' => $item->cutout_url ?? null,
                'cutout_webp_url' => $item->cutout_webp_url ?? null,
                'cutout_backdrop' => $backdrops->resolve($item),
                /*
                 * A discounted fixed bundle is priced from its contents, so
                 * that is the price every surface must show — otherwise the
                 * menu advertises one number and the order charges another
                 * (owner's audit, 2026-09-06, F1). `bundle_contents_price` is
                 * what the same food costs bought separately, for the saving.
                 */
                'base_price' => $bundlePricing->bundlePrice($item) ?? $item->base_price,
                'bundle_contents_price' => $includeAvailability && $bundlePricing->bundlePrice($item) !== null
                    ? round($bundlePricing->contentsPrice($item), 2)
                    : null,
                'price_note' => $item->price_note,
                'packaging_fee' => (float) ($item->packaging_fee ?? 0),
                'packaging_fee_mode' => (string) ($item->packaging_fee_mode ?? 'per_unit'),
                'packaging_options' => app(\App\Domains\Catalog\Services\PackagingOptionsSyncService::class)->serializeActive($item),
                'tax_rate' => $item->tax_rate,
                'tax_code' => $item->tax_code ?? 'standard_8',
                'is_available' => $item->is_available,
                'snoozed_until' => $item->snoozed_until?->toIso8601String(),
                'unavailable_reason_note' => $item->unavailable_reason_note,
                // Order-for-tomorrow: revive existing column for admin edit + checkout UI.
                'allow_pre_order' => (bool) $item->allow_pre_order,
                // Admin-only kitchen cap. Public list gets tomorrow_remaining instead.
                'tomorrow_daily_capacity' => $includeAdminExtras
                    ? ($item->tomorrow_daily_capacity !== null ? (int) $item->tomorrow_daily_capacity : null)
                    : null,
                // Not secrets: a customer needs to know a platter starts at ten
                // and a dish needs two days' notice before they try to order it.
                'min_order_qty' => $item->min_order_qty !== null ? (int) $item->min_order_qty : null,
                'lead_time_hours' => $item->lead_time_hours !== null ? (int) $item->lead_time_hours : null,
                'is_active' => $item->is_active,
                'sort_order' => $item->sort_order,
                // Signage board flags — default safely when the columns predate the migration.
                'show_on_signage' => (bool) ($item->show_on_signage ?? true),
                'is_signage_promoted' => (bool) ($item->is_signage_promoted ?? false),
                // Hand-picked for the "Chef's picks" strip at the top of both
                // menus (owner, 2026-09-21). The item stays in its category too.
                'is_featured' => (bool) ($item->is_featured ?? false),
                'created_at' => $item->created_at?->toIso8601String(),
                'category_id' => $item->category_id,
                // "Also show in" (owner, 2026-09-03): every surface places the
                // item under these as well as its home category.
                'extra_category_ids' => $item->extraCategoryIds(),
                'menu_group_id' => $item->menu_group_id,
                'category' => $item->category ? [
                    'id' => $item->category->id,
                    'name' => $item->category->name,
                ] : null,
                'menu_group' => $includeAdminExtras && $item->menuGroup ? [
                    'id' => $item->menuGroup->id,
                    'name' => $item->menuGroup->name,
                    'slug' => $item->menuGroup->slug,
                ] : null,
                'channel_availabilities' => $includeAdminExtras
                    ? $item->channelAvailabilities->map(fn ($r) => [
                        'channel' => $r->channel,
                        'is_enabled' => $r->is_enabled,
                        'valid_from' => $r->valid_from?->toIso8601String(),
                        'valid_until' => $r->valid_until?->toIso8601String(),
                    ])->values()->all()
                    : null,
                // Recently added, same rule and same cap as the website menu.
                'is_new' => $includeAvailability ? isset($newItemIds[$item->id]) : null,
                // Display flag only — does NOT make the item orderable by itself
                // (see KitchenMenuResolver::ORDERING_CHANNELS / CATERING-EVENTS-PLAN §2).
                'is_catering' => $item->relationLoaded('channelAvailabilities')
                    && $item->channelAvailabilities->contains(
                        fn ($r) => $r->channel === 'catering' && (bool) $r->is_enabled,
                    ),
                'has_variants' => $item->has_variants,
                'track_stock' => $includeAdminExtras ? (bool) $item->track_stock : null,
                'stock_quantity' => $includeAdminExtras ? (int) $item->stock_quantity : null,
                'low_stock_threshold' => $includeAdminExtras ? (int) $item->low_stock_threshold : null,
                'availability_type' => $includeAdminExtras ? $item->availability_type : null,
                // A sizeless item lists no sizes, even if retired rows linger
                // for old receipts (owner, 2026-09-03).
                'variants' => ($item->has_variants ? $item->variants : $item->variants->take(0))
                    ->sortBy('sort_order')
                    ->map(function ($v) use ($includeAdminExtras, $includeCost, $includeAvailability, $item, $effectivePricing, $variantPortions, $availability, $isAdmin, $isPosView) {
                        $variantRow = $includeAdminExtras ? [
                            'id' => $v->id,
                            'name' => $v->name,
                            'name_dv' => $v->name_dv,
                            'price' => $v->price,
                            'cost' => $includeCost ? $v->cost : null,
                            'sku' => $v->sku,
                            'barcode' => $v->barcode,
                            'track_stock' => $v->track_stock,
                            'stock_qty' => $v->stock_qty,
                            'low_stock_threshold' => $v->low_stock_threshold,
                            'consumption_factor' => $v->consumptionFactor(),
                            'is_active' => $v->is_active,
                            'is_available' => $v->isAvailableNow(),
                            'sort_order' => $v->sort_order,
                            'wholesale_price' => $v->wholesale_price_laar !== null ? round($v->wholesale_price_laar / 100, 2) : null,
                        ] : [
                            'id' => $v->id,
                            'name' => $v->name,
                            'name_dv' => $v->name_dv,
                            'price' => $v->price,
                            'is_active' => $v->is_active,
                            'sort_order' => $v->sort_order,
                        ];

                        // Admin already has the raw flag above; for the public
                        // and POS feeds it is combined with the shared pool and
                        // the size's own stock, so one field answers "can a
                        // customer pick this".
                        if (!$includeAdminExtras) {
                            $variantRow += $availability->sizeFields($v, $variantPortions);
                        }
                        // The till's Wholesale price button: staff only, and only where one is set.
                        if ($isAdmin && $isPosView && $v->wholesale_price_laar !== null) {
                            $variantRow['wholesale_price'] = round($v->wholesale_price_laar / 100, 2);
                        }

                        if ($includeAvailability) {
                            $variantPricing = $effectivePricing->resolveUnitPrice($item->id, (float) $v->price, $item, $v->id);
                            if ($variantPricing->hasDiscount()) {
                                $variantRow['original_price'] = $variantPricing->originalPrice;
                                $variantRow['effective_price'] = $variantPricing->unitPrice;
                            }
                        }

                        return $variantRow;
                    })
                    ->values(),
                'modifiers' => $item->modifiers->map(fn ($m) => [
                    'id' => $m->id,
                    'name' => $m->name,
                    'price' => $m->price,
                ]),
            ];

            if ($isAdmin && $isPosView && $item->wholesale_price_laar !== null) {
                $data['wholesale_price'] = round($item->wholesale_price_laar / 100, 2);
            }

            if ($includeAdminExtras) {
                // Kept out of every best-sellers and popular list (owner,
                // 2026-10-13: water bottles). The Admin's switch; customers
                // only see its effect (sales_30d below, the home page).
                $data['hide_from_bestsellers'] = (bool) ($item->hide_from_bestsellers ?? false);
                $data['wholesale_price'] = $item->wholesale_price_laar !== null ? round($item->wholesale_price_laar / 100, 2) : null;
                $data['launch_at'] = $item->launch_at?->toIso8601String();
                $data['alerts_waiting'] = \App\Domains\Menu\Services\ItemAlerts::waiting((int) $item->id);
                if ($soldMap !== null) {
                    $data['sold_30d'] = (float) ($soldMap[(int) $item->id] ?? 0);
                }
            }

            // Coming soon: the day it goes on sale, only while it is still to come (feature 8).
            if ($includeAvailability && $item->isComingSoon()) {
                $data['coming_soon_until'] = $item->launch_at?->toIso8601String();
            }

            // Public / POS callers receive availability metadata
            if ($includeAvailability) {
                $specialBlock = $baseSpecial?->toApiBlock();
                if (!$specialBlock && $activeSpecial) {
                    $hasVariantDiscount = $item->has_variants
                        && collect($data['variants'])->contains(fn ($v) => isset($v['effective_price']));
                    if ($hasVariantDiscount) {
                        $specialBlock = [
                            'id' => $activeSpecial->id,
                            'badge_label' => match (true) {
                                (bool) $activeSpecial->badge_label => $activeSpecial->badge_label === 'Special'
                                    ? SpecialPricingService::DEFAULT_BADGE_LABEL
                                    : $activeSpecial->badge_label,
                                default => SpecialPricingService::DEFAULT_BADGE_LABEL,
                            },
                            'discount_pct' => $activeSpecial->discount_pct,
                            'original_price' => null,
                            'effective_price' => null,
                        ];
                    }
                }
                if ($specialBlock) {
                    $data['special'] = $specialBlock;
                }

                if (!$isAdmin) {
                    $data['spice_level'] = $item->spice_level ?? null;
                    $data['is_combo'] = (bool) ($item->is_combo ?? false);
                    $data['combo_discount_pct'] = $item->combo_discount_pct;
                    if ($data['is_combo'] && $item->relationLoaded('comboItems')) {
                        $data['combo_items'] = $item->comboItems->map(fn ($row) => [
                            'item_id' => $row->item_id,
                            'item_name' => $row->item?->name,
                            'variant_id' => $row->variant_id,
                            'variant' => \App\Domains\Menu\Services\BundleChildRules::variantForApi($row->variant_id ? $row->variant : null),
                            'quantity' => $row->quantity,
                            'is_optional' => $row->is_optional,
                            'surcharge' => (float) $row->surcharge,
                            'unit_price' => $row->item ? (float) $row->item->base_price : 0,
                            'item' => $row->item ? [
                                'id' => $row->item->id,
                                'name' => $row->item->name,
                                'name_dv' => $row->item->name_dv,
                                'base_price' => $row->item->base_price,
                                'image_url' => $row->item->display_image_url ?? $row->item->image_url,
                                'is_available' => $row->item->is_available,
                                'has_variants' => $row->item->has_variants,
                            ] : null,
                        ])->values();
                    }
                    // Choice platters — groups + allowed items for the online picker.
                    // Fixed combo_items may also exist; platter_groups win for is_platter.
                    if ($item->relationLoaded('platterGroups')) {
                        $data['platter_groups'] = app(PlatterCompositionService::class)
                            ->formatForApi($item, $tomorrowRemainingMap, $channel);
                        $data['is_platter'] = count($data['platter_groups']) > 0;
                    } else {
                        $data['platter_groups'] = [];
                        $data['is_platter'] = false;
                    }
                    $data['dietary_tags'] = $item->dietary_tags ?? [];
                    $data['allergens'] = $item->allergens ?? [];
                    $data['calories'] = $item->calories !== null ? (int) $item->calories : null;
                    $data['prep_time_minutes'] = $item->prep_time_minutes ?? null;
                    $data['avg_rating'] = $item->avg_rating !== null ? round((float) $item->avg_rating, 1) : null;
                    $data['review_count'] = (int) ($item->review_count ?? 0);
                    // The order app's Top sellers filter and the signage board read
                    // this count; an item kept out of the best sellers reports none.
                    $data['sales_30d'] = $item->hide_from_bestsellers ? 0 : (int) ($item->sales_30d ?? 0);
                    $data['photos'] = $item->relationLoaded('photos')
                        ? $item->photos->map(fn ($p) => [
                            'id' => $p->id,
                            'url' => $p->url,
                            'sort_order' => (int) $p->sort_order,
                            'is_primary' => (bool) $p->is_primary,
                        ])->values()->all()
                        : [];
                }

                if ($isPosView) {
                    $posAllowed = $item->is_available && $item->is_active;
                    $posResult = $posAllowed
                        ? AvailabilityResult::available()
                        : AvailabilityResult::unavailable(
                            'item_unavailable',
                            'This item is currently unavailable.',
                        );
                    $data = $availability->withPublicAliases($data, $posResult, $item);
                } else {
                    $data = $availability->withPublicAliases(
                        $data,
                        $availability->check($item, $channel),
                        $item,
                    );
                }
                // Public: remaining only. Never leak tomorrow_daily_capacity.
                unset($data['tomorrow_daily_capacity']);
                $data['tomorrow_remaining'] = array_key_exists($item->id, $tomorrowRemainingMap)
                    ? $tomorrowRemainingMap[$item->id]
                    : null;
            }

            if ($includeAdminExtras) {
                $data['image_original_url'] = $item->image_original_url;
                $data['is_combo'] = (bool) ($item->is_combo ?? false);
                $data['combo_discount_pct'] = $item->combo_discount_pct;
                $data['cost'] = $includeCost && $item->cost !== null ? (float) $item->cost : null;
                $data['recipe_cost'] = $recipeCosts?->forItem($item);
                $data['effective_cost'] = $recipeCosts?->effectiveCost($item);
                /*
                 * How a sale of this moves stock, if at all. Owner, 2026-09-07:
                 * anything sold that draws nothing off a shelf is invisible to
                 * stock, usage and reorder alerts, and the list of those is
                 * where the counting is still guesswork.
                 *   recipe   ingredient rows take stock as it sells
                 *   counted  a prepared count on the item or its sizes
                 *   bundle   its children move stock, not the bundle itself
                 *   none     nothing moves
                 */
                $recipeRows = $item->relationLoaded('recipe') && $item->recipe && $item->recipe->relationLoaded('recipeItems')
                    ? $item->recipe->recipeItems->count()
                    : 0;
                $counted = (bool) $item->track_stock
                    || ($item->relationLoaded('variants') && $item->variants->contains(fn ($v) => (bool) $v->track_stock));
                $data['recipe_rows'] = $recipeRows;
                $data['stock_link'] = $item->is_combo ? 'bundle' : ($recipeRows > 0 ? 'recipe' : ($counted ? 'counted' : 'none'));
                $data['dietary_tags'] = $item->dietary_tags ?? [];
                $data['allergens'] = $item->allergens ?? [];
                $data['calories'] = $item->calories !== null ? (int) $item->calories : null;
                $data['prep_time_minutes'] = $item->prep_time_minutes ?? null;
                $data['spice_level'] = $item->spice_level ?? null;
                $data['combo_items'] = $item->relationLoaded('comboItems')
                    ? $item->comboItems->map(fn ($row) => [
                        'item_id' => $row->item_id,
                        'item_name' => $row->item?->name,
                        'variant_id' => $row->variant_id,
                        'variant' => \App\Domains\Menu\Services\BundleChildRules::variantForApi($row->variant_id ? $row->variant : null),
                        'quantity' => $row->quantity,
                        'is_optional' => $row->is_optional,
                        'surcharge' => (float) $row->surcharge,
                        'item' => $row->item ? [
                            'id' => $row->item->id,
                            'name' => $row->item->name,
                            'base_price' => $row->item->base_price,
                        ] : null,
                    ])->values()
                    : [];
                $data['platter_groups'] = $item->relationLoaded('platterGroups')
                    ? app(PlatterCompositionService::class)->formatForApi($item)
                    : [];
                $data['is_platter'] = is_array($data['platter_groups']) && count($data['platter_groups']) > 0;
            }

            return $data;
        });

        return response()->json($transformed);
    }

    /**
     * Store a newly created item
     */
    public function store(
        StoreItemRequest $request,
        VariantSyncService $variantSync,
        ComboCompositionService $combos,
        PlatterCompositionService $platters,
    ) {
        $data = self::wholesaleInLaar($request->validated());
        $data = app(GstItemTaxNormalizer::class)->normalize($data);
        $variantsData = $data['variants'] ?? null;
        $channelRows = $data['channel_availability'] ?? null;
        $comboRows = $data['combo_items'] ?? null;
        $platterGroups = $data['platter_groups'] ?? null;
        $packagingOptions = $data['packaging_options'] ?? null;
        unset(
            $data['variants'],
            $data['modifier_ids'],
            $data['channel_availability'],
            $data['combo_items'],
            $data['platter_groups'],
            $data['packaging_options'],
        );

        $item = Item::create($data);

        if ((int) $item->stock_quantity !== 0) {
            app(\App\Services\StockManagementService::class)->recordPreparedStockEdit(
                $item,
                0,
                (int) $item->stock_quantity,
                $request->user()?->id,
                'Opening count from item editor',
            );
        }

        if ($request->has('modifier_ids')) {
            $item->modifiers()->sync($request->modifier_ids);
        }

        if ($variantsData !== null) {
            $variantSync->sync($item, $variantsData);
        }

        // "Also show in" (owner, 2026-09-03). The home category is never an
        // extra: listing it twice would put the same card in one section twice.
        if ($request->has('extra_category_ids')) {
            $extra = collect($request->input('extra_category_ids', []))
                ->map(fn ($id) => (int) $id)
                ->reject(fn (int $id) => $id === (int) $item->category_id)
                ->unique()
                ->values()
                ->all();
            $item->extraCategories()->sync($extra);
        }

        if ($packagingOptions !== null) {
            app(\App\Domains\Catalog\Services\PackagingOptionsSyncService::class)->sync($item, $packagingOptions);
        }

        // Honour an explicit `channel_availability` array if the admin form
        // sent one (mirrors `update()`); otherwise the seeder defaults the
        // item on for every ordering channel. Without these rows the item is
        // invisible everywhere — see ItemChannelSeeder.
        app(ItemChannelSeeder::class)->seed($item, is_array($channelRows) ? $channelRows : null);

        $item->refresh();
        $item->load('variants');

        try {
            // Platters (choice groups) take priority over fixed combo_items.
            if ($item->is_combo && is_array($platterGroups) && $platterGroups !== []) {
                $platters->sync($item, $platterGroups);
                $combos->clear($item);
            } elseif ($item->is_combo && is_array($comboRows)) {
                $combos->sync($item, $comboRows);
                $platters->clear($item);
            }
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }

        return response()->json([
            'message' => 'Item created successfully',
            'item' => $item->load([
                'category',
                'variants',
                'modifiers',
                'channelAvailabilities',
                'comboItems.item',
                'platterGroups.allowedItems.item',
            ]),
        ], 201);
    }

    private function bulkMessage(int $updated, int $created): string
    {
        $parts = [];
        if ($created > 0) {
            $parts[] = $created . ' item' . ($created === 1 ? '' : 's') . ' created';
        }
        if ($updated > 0) {
            $parts[] = $updated . ' item' . ($updated === 1 ? '' : 's') . ' updated';
        }

        return $parts === []
            ? 'Nothing to save — those values were already set.'
            : ucfirst(implode(', ', $parts)) . '.';
    }

    /**
     * Display a specific item (PUBLIC - no recipe data)
     * For staff access with recipe/cost data, use RecipeController@show.
     */
    public function show(
        Request $request,
        KitchenMenuResolver $kitchenMenuResolver,
        ItemAvailabilityService $availability,
        $id,
    ) {
        $isAdmin = $request->user('sanctum') instanceof \App\Models\User
                   && $request->user('sanctum')->tokenCan('staff');

        $with = ['category', 'variants', 'modifiers', 'packagingOptions', 'channelAvailabilities', 'extraCategories'];
        if (!$isAdmin) {
            $with[] = 'comboItems.item';
            $with[] = 'comboItems.variant';
            $with[] = 'platterGroups.allowedItems.item.recipe.recipeItems.inventoryItem';
            $with[] = 'platterGroups.allowedItems.item.variants';
            $with[] = 'platterGroups.allowedItems.variant';
            $with[] = 'photos';
            // Sizes cut from one ingredient pool (see RecipeStockService).
            $with[] = 'recipe.recipeItems.inventoryItem';
        }
        $item = Item::with($with)
            ->where('is_active', true)
            ->findOrFail($id);

        $channel = 'online_pickup';
        if (!$isAdmin) {
            $channel = $this->resolvePublicChannel($request, $kitchenMenuResolver);
            if (!$kitchenMenuResolver->isItemVisibleForChannel($item, $channel)) {
                abort(404);
            }
        }

        // PUBLIC RESPONSE: Only customer-facing data, NO recipe/cost internals
        $payload = [
            'id' => $item->id,
            'name' => $item->name,
            'name_dv' => $item->name_dv,
            'card_name' => $item->card_name,
            'card_name_dv' => $item->card_name_dv,
            'description' => $item->description,
            'short_description' => $item->short_description,
            'short_description_dv' => $item->short_description_dv,
            'image_url' => $item->display_image_url,
            'base_price' => $item->base_price,
            'price_note' => $item->price_note,
            'packaging_fee' => (float) ($item->packaging_fee ?? 0),
            'packaging_fee_mode' => (string) ($item->packaging_fee_mode ?? 'per_unit'),
            'packaging_options' => app(\App\Domains\Catalog\Services\PackagingOptionsSyncService::class)->serializeActive($item),
            'tax_rate' => $item->tax_rate,
            'tax_code' => $item->tax_code ?? 'standard_8',
            'is_available' => $item->is_available,
            'allow_pre_order' => (bool) $item->allow_pre_order,
            'created_at' => $item->created_at?->toIso8601String(),
            'category' => $item->category ? [
                'id' => $item->category->id,
                'name' => $item->category->name,
                'name_dv' => $item->category->name_dv,
            ] : null,
            'extra_category_ids' => $item->extraCategoryIds(),
            'has_variants' => $item->has_variants,
            'variants' => ($item->has_variants ? $item->variants : $item->variants->take(0))
                ->where('is_active', true)
                ->sortBy('sort_order')
                ->map(fn ($v) => [
                    'id' => $v->id,
                    'name' => $v->name,
                    'name_dv' => $v->name_dv,
                    'price' => $v->price,
                    'is_active' => $v->is_active,
                    'sort_order' => $v->sort_order,
                ])
                ->values(),
            'modifiers' => $item->modifiers->map(fn ($m) => [
                'id' => $m->id,
                'name' => $m->name,
                'price' => $m->price,
            ]),
            'is_catering' => $item->channelAvailabilities->contains(
                fn ($r) => $r->channel === 'catering' && (bool) $r->is_enabled,
            ),
            'min_order_qty' => $item->min_order_qty !== null ? (int) $item->min_order_qty : null,
            'lead_time_hours' => $item->lead_time_hours !== null ? (int) $item->lead_time_hours : null,
        ];

        if ($isAdmin) {
            $payload['tomorrow_daily_capacity'] = $item->tomorrow_daily_capacity !== null
                ? (int) $item->tomorrow_daily_capacity
                : null;
        } else {
            $payload = $availability->withPublicAliases(
                $payload,
                $availability->check($item, $channel),
                $item,
            );
            unset($payload['tomorrow_daily_capacity']);
            $tomorrowDate = app(OrderFulfilDateService::class)->allowedTomorrowDateString();
            $capacity = app(TomorrowDailyCapacityService::class);
            $remainingMap = $capacity->remainingMap([$item], $tomorrowDate);
            $payload['tomorrow_remaining'] = $remainingMap[$item->id] ?? null;

            $payload['is_combo'] = (bool) ($item->is_combo ?? false);
            $payload['combo_discount_pct'] = $item->combo_discount_pct;
            if ($payload['is_combo'] && $item->relationLoaded('comboItems')) {
                $payload['combo_items'] = $item->comboItems->map(fn ($row) => [
                    'item_id' => $row->item_id,
                    'item_name' => $row->item?->name,
                    'variant_id' => $row->variant_id,
                    'variant' => \App\Domains\Menu\Services\BundleChildRules::variantForApi($row->variant_id ? $row->variant : null),
                    'quantity' => $row->quantity,
                    'is_optional' => $row->is_optional,
                    'surcharge' => (float) $row->surcharge,
                    'unit_price' => $row->item ? (float) $row->item->base_price : 0,
                    'item' => $row->item ? [
                        'id' => $row->item->id,
                        'name' => $row->item->name,
                        'name_dv' => $row->item->name_dv,
                        'base_price' => $row->item->base_price,
                        'image_url' => $row->item->display_image_url ?? $row->item->image_url,
                        'is_available' => $row->item->is_available,
                        'has_variants' => $row->item->has_variants,
                    ] : null,
                ])->values();
            }

            $platters = app(PlatterCompositionService::class);
            $childIds = $platters->collectChildItemIds([$item]);
            if ($childIds !== []) {
                $childModels = Item::query()->whereIn('id', $childIds)->get();
                $remainingMap += $capacity->remainingMap($childModels, $tomorrowDate);
            }
            $payload['platter_groups'] = $item->relationLoaded('platterGroups')
                ? $platters->formatForApi($item, $remainingMap, $channel)
                : [];
            $payload['is_platter'] = is_array($payload['platter_groups']) && count($payload['platter_groups']) > 0;
        }

        return response()->json(['item' => $payload]);
    }

    /**
     * Update an item
     */
    public function update(
        UpdateItemRequest $request,
        $id,
        VariantSyncService $variantSync,
        ComboCompositionService $combos,
        PlatterCompositionService $platters,
    ) {
        $item = Item::findOrFail($id);
        $data = self::wholesaleInLaar($request->validated());
        if (array_key_exists('tax_code', $data) || array_key_exists('tax_rate', $data)) {
            $data = app(GstItemTaxNormalizer::class)->normalize(array_merge([
                'tax_code' => $item->tax_code,
                'tax_rate' => $item->tax_rate,
            ], $data));
        }
        $variantsData = $data['variants'] ?? null;
        // A sizeless item has no sizes. Saying so without listing any used to
        // leave the old sizes live under a false flag (owner, 2026-09-03).
        if ($variantsData === null && array_key_exists('has_variants', $data) && !$data['has_variants']) {
            $variantsData = [];
        }
        $comboRows = $data['combo_items'] ?? null;
        $platterGroups = $data['platter_groups'] ?? null;
        $packagingOptions = $data['packaging_options'] ?? null;
        unset(
            $data['channel_availability'],
            $data['variants'],
            $data['modifier_ids'],
            $data['combo_items'],
            $data['platter_groups'],
            $data['packaging_options'],
            $data['extra_category_ids'],
        );

        $oldImageUrl = $item->image_url;
        $oldOriginalUrl = $item->image_original_url;
        $oldThumbUrl = $item->getAttribute('thumb_url');
        $oldImageWebpUrl = $item->getAttribute('image_webp_url');
        $oldThumbWebpUrl = $item->getAttribute('thumb_webp_url');
        $stockBefore = (int) $item->stock_quantity;
        if (array_key_exists('cutout_backdrop', $data)) {
            $data['cutout_backdrop'] = \App\Domains\Catalog\Support\CutoutBackdrop::normalize($data['cutout_backdrop']);
        }

        $item->update($data);

        // A count typed into the editor is a stock movement like any other
        // (2026-09-07 audit, finding 9).
        app(\App\Services\StockManagementService::class)->recordPreparedStockEdit(
            $item->fresh() ?? $item,
            $stockBefore,
            (int) $item->stock_quantity,
            $request->user()?->id,
            'Edited in item editor',
        );

        $keep = array_values(array_filter([
            $item->image_url,
            $item->image_original_url,
            $item->getAttribute('thumb_url'),
            $item->getAttribute('image_webp_url'),
            $item->getAttribute('thumb_webp_url'),
        ], static fn ($u) => is_string($u) && $u !== ''));

        if ($oldImageUrl && $oldImageUrl !== $item->image_url) {
            MediaFileCleaner::deleteIfOwnedAndUnreferenced($oldImageUrl, $keep, exceptItemId: (int) $item->id);
        }
        if ($oldOriginalUrl && $oldOriginalUrl !== $item->image_original_url) {
            MediaFileCleaner::deleteIfOwnedAndUnreferenced($oldOriginalUrl, $keep, exceptItemId: (int) $item->id);
        }
        if (is_string($oldThumbUrl) && $oldThumbUrl !== '' && $oldThumbUrl !== $item->getAttribute('thumb_url')) {
            MediaFileCleaner::deleteIfOwnedAndUnreferenced($oldThumbUrl, $keep, exceptItemId: (int) $item->id);
        }
        if (is_string($oldImageWebpUrl) && $oldImageWebpUrl !== '' && $oldImageWebpUrl !== $item->getAttribute('image_webp_url')) {
            MediaFileCleaner::deleteIfOwnedAndUnreferenced($oldImageWebpUrl, $keep, exceptItemId: (int) $item->id);
        }
        if (is_string($oldThumbWebpUrl) && $oldThumbWebpUrl !== '' && $oldThumbWebpUrl !== $item->getAttribute('thumb_webp_url')) {
            MediaFileCleaner::deleteIfOwnedAndUnreferenced($oldThumbWebpUrl, $keep, exceptItemId: (int) $item->id);
        }

        if ($request->has('modifier_ids')) {
            $item->modifiers()->sync($request->modifier_ids);
        }

        if ($variantsData !== null) {
            $variantSync->sync($item, $variantsData);
        }

        // "Also show in" (owner, 2026-09-03). The home category is never an
        // extra: listing it twice would put the same card in one section twice.
        if ($request->has('extra_category_ids')) {
            $extra = collect($request->input('extra_category_ids', []))
                ->map(fn ($id) => (int) $id)
                ->reject(fn (int $id) => $id === (int) $item->category_id)
                ->unique()
                ->values()
                ->all();
            $item->extraCategories()->sync($extra);
        }

        if ($packagingOptions !== null) {
            app(\App\Domains\Catalog\Services\PackagingOptionsSyncService::class)->sync($item, $packagingOptions);
        }

        if ($request->has('channel_availability')) {
            foreach ($request->input('channel_availability', []) as $row) {
                if (empty($row['channel'])) {
                    continue;
                }
                ItemChannelAvailability::query()->updateOrCreate(
                    [
                        'item_id' => $item->id,
                        'channel' => $row['channel'],
                    ],
                    [
                        'is_enabled' => (bool) ($row['is_enabled'] ?? true),
                        'valid_from' => $row['valid_from'] ?? null,
                        'valid_until' => $row['valid_until'] ?? null,
                    ],
                );
            }
        }

        $syncCombo = $request->has('combo_items') || array_key_exists('is_combo', $data);
        $syncPlatter = $request->has('platter_groups') || array_key_exists('is_combo', $data);

        if ($syncCombo || $syncPlatter) {
            $item->refresh();
            $item->load('variants');

            try {
                if (!$item->is_combo) {
                    $combos->clear($item);
                    $platters->clear($item);
                } elseif ($request->has('platter_groups') && is_array($platterGroups) && $platterGroups !== []) {
                    $platters->sync($item, $platterGroups);
                    $combos->clear($item);
                } elseif ($request->has('platter_groups') && is_array($platterGroups) && $platterGroups === []) {
                    $platters->clear($item);
                    if ($request->has('combo_items') && is_array($comboRows)) {
                        $combos->sync($item, $comboRows);
                    }
                } elseif ($request->has('combo_items') && is_array($comboRows)) {
                    $combos->sync($item, $comboRows);
                }
            } catch (\InvalidArgumentException $e) {
                return response()->json(['message' => $e->getMessage()], 422);
            }
        }

        return response()->json([
            'message' => 'Item updated successfully',
            'item' => $item->load([
                'category',
                'variants',
                'modifiers',
                'menuGroup',
                'channelAvailabilities',
                'comboItems.item',
                'platterGroups.allowedItems.item',
            ]),
        ]);
    }

    /**
     * Soft delete an item
     */
    public function destroy($id)
    {
        $item = Item::findOrFail($id);

        /*
         * An item inside a bundle or on a platter cannot simply go: the bundle
         * would keep selling and printing without it, and its contents price
         * would quietly fall (menu-item stock audit, 2026-09-07, finding 7).
         * Say which bundles, so the owner can take it out of them first.
         */
        $inBundles = \App\Models\ComboItem::query()
            ->where('item_id', $item->id)
            ->with('combo:id,name')
            ->get()
            ->map(fn ($row) => $row->combo?->name)
            ->filter()
            ->unique()
            ->values();
        $onPlatters = \App\Models\PlatterGroupItem::query()
            ->where('item_id', $item->id)
            ->with('group.item:id,name')
            ->get()
            ->map(fn ($row) => $row->group?->item?->name)
            ->filter()
            ->unique()
            ->values();
        $parents = $inBundles->merge($onPlatters)->unique()->values();
        if ($parents->isNotEmpty()) {
            return response()->json([
                'message' => "\"{$item->name}\" is part of " . $parents->map(fn ($n) => "\"{$n}\"")->join(', ')
                    . ' — remove it from ' . ($parents->count() === 1 ? 'that bundle' : 'those bundles') . ' first.',
                'used_in' => $parents->all(),
            ], 422);
        }

        $item->delete();

        return response()->json([
            'message' => 'Item deleted successfully',
        ]);
    }

    /**
     * POST /api/items/bulk-update — one small change to each of many items.
     *
     * Backs both the quick-edit grid (different columns, many rows) and the
     * bulk-apply toolbar (one column, many rows); to the server they are the
     * same sparse list. See {@see MenuBulkUpdateService} for why this is not
     * ItemController::update() in a loop.
     *
     * Nothing is written unless every row validates, so a failure returns 422
     * with errors addressed by row index and leaves the menu untouched.
     */
    public function bulkUpdate(BulkUpdateItemsRequest $request, MenuBulkUpdateService $bulk): JsonResponse
    {
        $validated = $request->validated();
        /** @var list<array{id: int, fields: array<string, mixed>}> $changes */
        $changes = array_values($validated['changes'] ?? []);
        /** @var list<array{id: int, fields: array<string, mixed>}> $variantChanges */
        $variantChanges = array_values($validated['variant_changes'] ?? []);
        /** @var list<array<string, mixed>> $newRows */
        $newRows = array_values($validated['new_items'] ?? []);

        if ($changes === [] && $variantChanges === [] && $newRows === []) {
            return response()->json(['message' => 'Nothing to save.'], 422);
        }

        $canSeeCost = $request->user('sanctum') instanceof \App\Models\User
            && app(\App\Domains\Permissions\Services\PermissionService::class)
                ->hasPermission($request->user('sanctum'), 'recipes.manage');

        $errors = $bulk->validate($changes, $canSeeCost);
        $variantErrors = $bulk->validateVariants($variantChanges, $canSeeCost);
        $newErrors = $bulk->validateNew($newRows, $canSeeCost);

        // A scan code repeated across two of those three lists passes every
        // check above — each list is validated on its own.
        $crossList = $bulk->crossListScanCodeErrors($changes, $variantChanges, $newRows);
        $errors = $this->mergeRowErrors($errors, $crossList['items']);
        $variantErrors = $this->mergeRowErrors($variantErrors, $crossList['variants']);
        $newErrors = $this->mergeRowErrors($newErrors, $crossList['new']);

        if ($errors !== [] || $variantErrors !== [] || $newErrors !== []) {
            $bad = count($errors) + count($variantErrors) + count($newErrors);
            $total = count($changes) + count($variantChanges) + count($newRows);

            return response()->json([
                'message' => 'No changes were saved — ' . $bad
                    . ' of ' . $total . ' rows need fixing.',
                'row_errors' => $errors,
                'variant_row_errors' => $variantErrors,
                'new_row_errors' => $newErrors,
            ], 422);
        }

        $result = $bulk->apply($changes, $variantChanges, $newRows, $request);

        return response()->json([
            'message' => $this->bulkMessage($result['updated'], $result['created']),
            'updated' => $result['updated'],
            'created' => $result['created'],
            'unchanged' => $result['unchanged'],
            'items' => $result['items'],
        ]);
    }

    /**
     * Fold one row-error map into another, keeping both rows' messages.
     *
     * A plain `+` or array_merge would drop a whole row's existing errors the
     * moment the other map mentioned the same row index.
     *
     * @param array<int, array<string, list<string>>> $base
     * @param array<int, array<string, list<string>>> $extra
     * @return array<int, array<string, list<string>>>
     */
    private function mergeRowErrors(array $base, array $extra): array
    {
        foreach ($extra as $index => $fields) {
            foreach ($fields as $field => $messages) {
                $base[$index][$field] = array_values(array_unique(
                    array_merge($base[$index][$field] ?? [], $messages),
                ));
            }
        }

        return $base;
    }

    /**
     * Lookup item by barcode.
     * Supports GS1 weight-embedded barcodes (prefix 2x, 13 digits):
     *   2[item_code_5_digits][weight_5_digits_grams][check_digit]
     * When detected, the decoded weight (in grams) is returned alongside the item.
     */
    public function lookupByBarcode(Request $request, KitchenMenuResolver $kitchenMenuResolver, $barcode)
    {
        $isStaff = $request->user('sanctum') instanceof \App\Models\User
            && $request->user('sanctum')->tokenCan('staff');

        $weightGrams = null;
        $lookupBarcode = $barcode;

        // Detect GS1-128 weight barcode: starts with 2, 13 digits
        if (preg_match('/^2(\d{5})(\d{5})\d$/', $barcode, $m)) {
            $itemCode = $m[1];           // 5-digit item reference
            $weightGrams = (int) $m[2];   // grams encoded in the barcode
            $lookupBarcode = $itemCode;   // look up item by the short code
        }

        $item = Item::with(['category', 'variants', 'modifiers', 'packagingOptions'])
            ->where(function ($q) use ($lookupBarcode) {
                $q->where('barcode', $lookupBarcode)
                    ->orWhere('sku', $lookupBarcode);
            })
            ->where('is_active', true)
            ->where('is_available', true)
            ->first();

        // A size can carry its own code — a large bottle and a small bottle
        // scan differently — and until 2026-09-01 this only ever searched the
        // dish, so scanning one 404'd at the till. The size is returned
        // alongside its dish so the POS can ring up the size that was scanned
        // rather than falling back to the first one in the list.
        $variant = null;
        if (!$item) {
            $variant = Variant::query()
                ->with(['item.category', 'item.variants', 'item.modifiers', 'item.packagingOptions'])
                ->where(function ($q) use ($lookupBarcode) {
                    $q->where('barcode', $lookupBarcode)
                        ->orWhere('sku', $lookupBarcode);
                })
                ->where('is_active', true)
                ->whereHas('item', fn ($q) => $q->where('is_active', true)->where('is_available', true))
                ->first();

            $item = $variant?->item;
        }

        if (!$item) {
            abort(404);
        }

        // The size exists but is off for the day. Saying so beats a bare 404,
        // which reads as "no such barcode" and sends staff hunting for a
        // mislabelled bottle.
        if ($variant && !$variant->isAvailableNow()) {
            abort(422, "\"{$variant->name}\" for \"{$item->name}\" is sold out.");
        }

        if (!$isStaff) {
            $channel = $this->resolvePublicChannel($request, $kitchenMenuResolver);
            if (!$kitchenMenuResolver->isItemVisibleForChannel($item, $channel)) {
                abort(404);
            }
        }

        $response = ['item' => $item];
        if ($variant) {
            $response['variant'] = [
                'id' => $variant->id,
                'name' => $variant->name,
                'name_dv' => $variant->name_dv,
                'price' => $variant->price,
                'sku' => $variant->sku,
                'barcode' => $variant->barcode,
                'is_active' => (bool) $variant->is_active,
                'is_available' => $variant->isAvailableNow(),
            ];
        }
        if ($weightGrams !== null) {
            $response['weight_grams'] = $weightGrams;
            // Pre-calculate price for weight items using base_price (per 100g → convert from grams)
            if ($item->base_price) {
                $response['weight_price'] = (int) round($item->base_price * $weightGrams / 1000);
            }
        }

        return response()->json($response);
    }

    /**
     * Return barcode label data for printing.
     * The frontend/POS renders the label using this structured data.
     */
    public function barcodeLabel($id)
    {
        $item = Item::findOrFail($id);

        return response()->json([
            'label' => [
                'item_id' => $item->id,
                'name' => $item->name,
                'barcode' => $item->barcode,
                'sku' => $item->sku ?? null,
                'price' => $item->base_price,
                'generated_at' => now()->toIso8601String(),
            ],
        ]);
    }

    /**
     * Toggle item availability
     */
    public function toggleAvailability($id)
    {
        $item = Item::findOrFail($id);
        $item->update(['is_available' => !$item->is_available]);

        return response()->json([
            'message' => 'Item availability updated',
            'item' => $item,
        ]);
    }

    /**
     * PATCH /api/items/{id}/snooze
     * Body: {
     *   until: '2_hours'|'end_of_day'|'tomorrow'|'date'|'indefinite'|null,
     *   until_date?: Y-m-d (required when until=date),
     *   unavailable_reason_note?: string|null (optional, max 80)
     * }
     * null until clears the snooze / restores availability.
     */
    public function snooze(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate([
            'until' => ['present', 'nullable', 'string', 'in:2_hours,end_of_day,tomorrow,date,indefinite'],
            'until_date' => ['nullable', 'required_if:until,date', 'date', 'after_or_equal:today'],
            'unavailable_reason_note' => ['nullable', 'string', 'max:80'],
        ]);

        $item = Item::query()->findOrFail($id);
        $tz = config('app.timezone');
        $before = [
            'is_available' => (bool) $item->is_available,
            'snoozed_until' => $item->snoozed_until?->toIso8601String(),
        ];
        $note = array_key_exists('unavailable_reason_note', $validated)
            ? (is_string($validated['unavailable_reason_note'])
                ? trim($validated['unavailable_reason_note'])
                : null)
            : $item->unavailable_reason_note;
        if ($note === '') {
            $note = null;
        }

        if ($validated['until'] === null) {
            $item->update([
                'is_available' => true,
                'snoozed_until' => null,
                'unavailable_reason_note' => null,
            ]);
            $message = 'Item restored.';
        } elseif ($validated['until'] === 'indefinite') {
            $item->update([
                'is_available' => false,
                'snoozed_until' => null,
                'unavailable_reason_note' => $note,
            ]);
            $message = 'Item marked unavailable.';
        } else {
            $snoozedUntil = match ($validated['until']) {
                '2_hours' => now()->timezone($tz)->addHours(2),
                'end_of_day' => now()->timezone($tz)->endOfDay(),
                'tomorrow' => now()->timezone($tz)->addDay()->endOfDay(),
                'date' => Carbon::parse($validated['until_date'], $tz)->endOfDay(),
                default => now()->timezone($tz)->endOfDay(),
            };
            $item->update([
                'is_available' => true,
                'snoozed_until' => $snoozedUntil,
                'unavailable_reason_note' => $note,
            ]);
            $message = match ($validated['until']) {
                '2_hours' => 'Item marked unavailable for 2 hours.',
                'tomorrow' => 'Item marked unavailable until end of tomorrow.',
                'date' => 'Item marked unavailable until ' . $snoozedUntil->toDateString() . '.',
                default => 'Item marked unavailable today.',
            };
        }

        $item->refresh();

        // On the record like a KDS "86": the production plan reads these
        // to tell a quiet evening from one where the thing had run out.
        app(\App\Services\AuditLogService::class)->log(
            $validated['until'] === null ? 'item.restored' : 'item.snoozed',
            'Item',
            $item->id,
            $before,
            [
                'is_available' => (bool) $item->is_available,
                'snoozed_until' => $item->snoozed_until?->toIso8601String(),
            ],
            ['source' => 'admin', 'item_name' => $item->name, 'until' => $validated['until']],
            $request,
        );

        return response()->json([
            'message' => $message,
            'item' => [
                'id' => $item->id,
                'name' => $item->name,
                'is_available' => (bool) $item->is_available,
                'snoozed_until' => $item->snoozed_until?->toIso8601String(),
                'is_snoozed' => $item->isSnoozed(),
                'unavailable_reason_note' => $item->unavailable_reason_note,
            ],
        ]);
    }

    /**
     * POST /api/items/stock-check
     * Bulk stock availability check for multiple items.
     */
    public function bulkStockCheck(Request $request): JsonResponse
    {
        $request->validate(['item_ids' => 'required|array|max:50', 'item_ids.*' => 'integer']);
        $isStaff = $request->user('sanctum')?->tokenCan('staff');

        $items = Item::whereIn('id', $request->input('item_ids', []))
            ->select(['id', 'name', 'stock_quantity', 'track_stock', 'availability_type', 'low_stock_threshold'])
            ->get();

        if ($isStaff) {
            return response()->json(['items' => $items]);
        }

        // Public/customer callers receive availability booleans only — no raw stock counts
        $public = $items->map(fn ($item) => [
            'id' => $item->id,
            'is_available' => $item->availability_type !== 'unavailable'
                && (!$item->track_stock || $item->stock_quantity > 0),
        ]);

        return response()->json(['items' => $public]);
    }

    /**
     * The editor types a wholesale price in MVR; it is kept in laari. Absent means leave alone,
     * an empty box clears it.
     *
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    private static function wholesaleInLaar(array $data): array
    {
        if (array_key_exists('wholesale_price', $data)) {
            $v = $data['wholesale_price'];
            $data['wholesale_price_laar'] = ($v === null || $v === '') ? null : (int) round(((float) $v) * 100);
            unset($data['wholesale_price']);
        }

        return $data;
    }
}
