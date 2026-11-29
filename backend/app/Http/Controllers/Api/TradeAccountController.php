<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Credit\Services\CreditLedgerService;
use App\Domains\Permissions\Services\PermissionService;
use App\Domains\Trade\Services\TradeCreditExposureService;
use App\Domains\Trade\Services\TradePriceResolver;
use App\Models\Customer;
use App\Models\Item;
use App\Models\TradeAccount;
use App\Models\TradePriceListEntry;
use App\Models\User;
use App\Models\Variant;
use App\Rules\MaldivesPhone;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Validation\Rule;

/**
 * Stage A wholesale admin API — trade accounts + price lists.
 * See docs/WHOLESALE_CONSIGNMENT_PLAN.md §3.1–3.2.
 */
class TradeAccountController extends Controller
{
    public function __construct(
        private readonly TradePriceResolver $priceResolver,
        private readonly TradeCreditExposureService $exposure,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $query = TradeAccount::query()
            ->with(['customer:id,name,phone,is_shop,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar'])
            ->orderBy('shop_name');

        if ($request->filled('search')) {
            $search = (string) $request->query('search');
            $query->where(function ($q) use ($search) {
                $q->where('shop_name', 'like', "%{$search}%")
                    ->orWhere('contact_name', 'like', "%{$search}%")
                    ->orWhere('contact_phone', 'like', "%{$search}%")
                    ->orWhereHas('customer', function ($cq) use ($search) {
                        $cq->where('name', 'like', "%{$search}%")
                            ->orWhere('phone', 'like', "%{$search}%");
                    });
            });
        }

        if ($request->has('active')) {
            $active = filter_var($request->query('active'), FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
            if ($active !== null) {
                $query->where('is_active', $active);
            }
        }

        $paginator = $query->paginate((int) $request->query('per_page', 50));

        return response()->json([
            'data' => collect($paginator->items())->map(fn (TradeAccount $a) => $this->formatAccount($a)),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'total' => $paginator->total(),
            ],
        ]);
    }

    public function show(int $id): JsonResponse
    {
        $account = TradeAccount::with([
            'customer:id,name,phone,is_shop,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar,credit_payment_terms_days',
        ])->findOrFail($id);

        return response()->json([
            'trade_account' => $this->formatAccount($account, detailed: true),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        // One step (wholesale audit, 2026-11-30): a shop with no customer record yet is given one
        // here from its name and phone, and its credit limit is approved in the same save.
        $extra = $request->validate([
            'new_customer_phone' => ['nullable', 'string', 'max:30', new MaldivesPhone],
            'credit_limit_mvr' => ['nullable', 'numeric', 'min:1', 'max:10000000'],
        ]);
        $actor = $request->user();
        $limitLaar = isset($extra['credit_limit_mvr']) ? (int) round(((float) $extra['credit_limit_mvr']) * 100) : null;
        if ($limitLaar !== null && !($actor instanceof User && app(PermissionService::class)->hasPermission($actor, 'customers.credit.manage'))) {
            abort(403, 'Setting a credit limit needs the permission to manage customer credit.');
        }
        if (!$request->filled('customer_id') && !empty($extra['new_customer_phone'])) {
            $customer = Customer::firstOrCreate(
                ['phone' => MaldivesPhone::normalize($extra['new_customer_phone'])],
                ['name' => (string) $request->input('shop_name'), 'loyalty_points' => 0, 'tier' => 'bronze', 'is_active' => true],
            );
            // A record made here is the shop and nothing else: it stays out of the customer screens.
            if ($customer->wasRecentlyCreated) {
                $customer->forceFill(['is_shop' => true])->save();
            }
            $request->merge(['customer_id' => $customer->id]);
        }

        $validated = $this->validateAccount($request);

        if (TradeAccount::where('customer_id', $validated['customer_id'])->exists()) {
            return response()->json([
                'message' => 'This customer already has a trade account.',
                'errors' => ['customer_id' => ['A trade account already exists for this customer.']],
            ], 422);
        }

        $account = TradeAccount::create($validated);
        if ($limitLaar !== null && $actor instanceof User) {
            app(CreditLedgerService::class)->approveCredit(
                Customer::findOrFail($validated['customer_id']),
                $limitLaar,
                $actor,
                'Wholesale shop: ' . $account->shop_name,
                $request,
                $account->payment_terms_days,
            );
        }
        $account->load('customer:id,name,phone,is_shop,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar,credit_payment_terms_days');

        return response()->json([
            'trade_account' => $this->formatAccount($account, detailed: true),
        ], 201);
    }

    public function update(Request $request, int $id): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);
        $validated = $this->validateAccount($request, updating: true);

        // The shop's credit limit is set on the shop's own page (owner, 2026-11-30: "I didn't
        // enter credit amount when I created the shop… it opened customer credit page").
        $limit = $request->validate(['credit_limit_mvr' => ['nullable', 'numeric', 'min:1', 'max:10000000']])['credit_limit_mvr'] ?? null;
        if ($limit !== null) {
            $actor = $request->user();
            if (!($actor instanceof User && app(PermissionService::class)->hasPermission($actor, 'customers.credit.manage'))) {
                abort(403, 'Setting a credit limit needs the permission to manage customer credit.');
            }
            app(CreditLedgerService::class)->approveCredit(
                Customer::findOrFail($account->customer_id),
                (int) round(((float) $limit) * 100),
                $actor,
                'Wholesale shop: ' . $account->shop_name,
                $request,
                $account->payment_terms_days,
            );
        }

        // customer_id is immutable after create — one account per customer forever.
        unset($validated['customer_id']);

        $account->update($validated);
        // A shop-only record carries the shop's name, so a rename reaches its bills and texts.
        if (isset($validated['shop_name'])) {
            Customer::query()->whereKey($account->customer_id)->where('is_shop', true)->update(['name' => $validated['shop_name']]);
        }
        $account->load('customer:id,name,phone,is_shop,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar,credit_payment_terms_days');

        return response()->json([
            'trade_account' => $this->formatAccount($account, detailed: true),
        ]);
    }

    public function deactivate(Request $request, int $id): JsonResponse
    {
        $account = TradeAccount::with([
            'customer:id,name,phone,is_shop,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar,credit_payment_terms_days',
        ])->findOrFail($id);

        // Wholesale audit, 2026-09-26: a shop that still owes money, or
        // still holds our stock, is not closed by accident. The owner can
        // insist; the shop keeps read-only access to its statement and can
        // still pay online.
        if ($account->customer && !$request->boolean('force')) {
            $exposure = $this->exposure->forCustomer($account->customer);
            if ($exposure->balanceOwedLaar > 0 || $exposure->holdingUnbilledLaar > 0) {
                return response()->json([
                    'message' => sprintf(
                        '%s still owes MVR %s and holds MVR %s of our stock. Collect it first, or deactivate anyway — they keep read-only access to the statement and can still pay.',
                        $account->shop_name,
                        number_format($exposure->balanceOwedLaar / 100, 2, '.', ','),
                        number_format($exposure->holdingUnbilledLaar / 100, 2, '.', ','),
                    ),
                    'needs_force' => true,
                    'balance_owed_laar' => $exposure->balanceOwedLaar,
                    'holding_unbilled_laar' => $exposure->holdingUnbilledLaar,
                ], 422);
            }
        }

        $account->update(['is_active' => false]);

        return response()->json([
            'trade_account' => $this->formatAccount($account->fresh()->load('customer'), detailed: true),
        ]);
    }

    public function priceIndex(int $id): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);

        $entries = TradePriceListEntry::query()
            ->where('trade_account_id', $account->id)
            ->with(['item:id,name,sku,base_price,wholesale_price_laar', 'variant:id,name,price'])
            ->orderBy('item_id')
            ->get()
            ->map(fn (TradePriceListEntry $e) => $this->formatPriceEntry($e));

        return response()->json(['data' => $entries]);
    }

    public function priceStore(Request $request, int $id): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);
        $validated = $this->validatePriceEntry($request);

        $rate = $validated['commission_bp'] ?? null;
        $item = Item::findOrFail($validated['item_id']);
        $variant = isset($validated['variant_id']) ? Variant::where('item_id', $item->id)->findOrFail($validated['variant_id']) : null;
        // A rate keeps today's price beside it as a record; the price charged is worked out live.
        $keeps = $validated['commission_laar'] ?? null;
        if ($keeps !== null) {
            $rate = null;
            $retail = $this->priceResolver->baseRetailLaar($item, $variant);
            if ($retail !== null && (int) $keeps > $retail) {
                abort(422, 'The shop cannot keep more than the item sells for.');
            }
            $priceLaar = max(0, (int) $retail - (int) $keeps);
        } else {
            $priceLaar = $rate !== null
                ? (int) ($this->priceResolver->afterCommission($item, $variant, (int) $rate) ?? 0)
                : (int) $validated['price_laar'];
        }

        $existing = TradePriceListEntry::query()
            ->where('trade_account_id', $account->id)
            ->where('item_id', $validated['item_id'])
            ->when(
                isset($validated['variant_id']) && $validated['variant_id'] !== null,
                fn ($q) => $q->where('variant_id', $validated['variant_id']),
                fn ($q) => $q->whereNull('variant_id'),
            )
            ->first();

        // Setting an item's rate or price again replaces what the shop had for it.
        if ($existing) {
            $existing->update(['price_laar' => $priceLaar, 'commission_bp' => $rate, 'commission_laar' => $keeps, 'is_active' => $validated['is_active'] ?? true]);
            $existing->load(['item:id,name,sku,base_price,wholesale_price_laar', 'variant:id,name,price']);

            return response()->json(['price_entry' => $this->formatPriceEntry($existing)]);
        }

        $entry = TradePriceListEntry::create([
            'trade_account_id' => $account->id,
            'item_id' => $validated['item_id'],
            'variant_id' => $validated['variant_id'] ?? null,
            'price_laar' => $priceLaar,
            'commission_bp' => $rate,
            'commission_laar' => $keeps,
            'is_active' => $validated['is_active'] ?? true,
        ]);

        $entry->load(['item:id,name,sku,base_price,wholesale_price_laar', 'variant:id,name,price']);

        return response()->json(['price_entry' => $this->formatPriceEntry($entry)], 201);
    }

    public function priceUpdate(Request $request, int $id, int $entryId): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);
        $entry = TradePriceListEntry::where('trade_account_id', $account->id)->findOrFail($entryId);

        $validated = $request->validate([
            'price_laar' => ['sometimes', 'integer', 'min:0'],
            'is_active' => ['sometimes', 'boolean'],
            'variant_id' => ['sometimes', 'nullable', 'integer', 'exists:variants,id'],
        ]);

        $entry->update($validated);
        $entry->load(['item:id,name,sku,base_price,wholesale_price_laar', 'variant:id,name,price']);

        return response()->json(['price_entry' => $this->formatPriceEntry($entry)]);
    }

    public function priceDestroy(int $id, int $entryId): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);
        $entry = TradePriceListEntry::where('trade_account_id', $account->id)->findOrFail($entryId);
        $entry->delete();

        return response()->json(['ok' => true]);
    }

    public function pricePreview(Request $request, int $id): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);

        $validated = $request->validate([
            'item_id' => ['required', 'integer', 'exists:items,id'],
            'variant_id' => ['nullable', 'integer', 'exists:variants,id'],
        ]);

        $item = Item::findOrFail($validated['item_id']);
        $variant = isset($validated['variant_id'])
            ? Variant::where('item_id', $item->id)->findOrFail($validated['variant_id'])
            : null;

        return response()->json($this->priceResolver->resolve($account, $item, $variant)->toArray());
    }

    /**
     * Resolved wholesale prices for active menu items (base variant null).
     * Used by the admin price list so the owner can see agreed vs guessed prices.
     */
    public function resolvedPrices(int $id): JsonResponse
    {
        $account = TradeAccount::findOrFail($id);

        // One row per thing that can be sent: a dish, or each size of a dish with sizes (owner,
        // 2026-11-30: "Search option. Category ect"), with its section so the list can be filtered.
        $items = Item::query()
            ->where('is_active', true)
            ->with([
                'category:id,name,parent_id',
                'category.parent:id,name',
                'variants' => fn ($q) => $q->where('is_active', true)->orderBy('sort_order'),
            ])
            ->orderBy('name')
            ->limit(1000)
            ->get(['id', 'name', 'sku', 'base_price', 'wholesale_price_laar', 'category_id', 'has_variants']);

        // The shop's own rows, keyed "item:size" (0 for the dish), so a row says which one applied.
        $entries = TradePriceListEntry::query()
            ->where('trade_account_id', $account->id)
            ->where('is_active', true)
            ->get()
            ->keyBy(fn (TradePriceListEntry $e) => $e->item_id . ':' . ($e->variant_id ?? 0));

        $rows = [];
        foreach ($items as $item) {
            $cat = $item->category;
            $section = $cat ? ($cat->parent ? $cat->parent->name . ' › ' . $cat->name : $cat->name) : null;
            $sizes = $item->has_variants ? $item->variants : collect();
            $targets = $sizes->isEmpty() ? [null] : $sizes->all();
            foreach ($targets as $variant) {
                $resolved = $this->priceResolver->resolve($account, $item, $variant);
                $own = $entries->get($item->id . ':' . ($variant?->id ?? 0));
                $dish = $variant !== null ? $entries->get($item->id . ':0') : null;
                $retail = $variant !== null ? (float) $variant->price : ($item->base_price !== null ? (float) $item->base_price : null);

                $rows[] = [
                    'item_id' => $item->id,
                    'item_name' => $item->name,
                    'sku' => $item->sku,
                    'variant_id' => $variant?->id,
                    'variant_name' => $variant?->name,
                    'category_id' => $item->category_id,
                    'category_name' => $section,
                    ...$resolved->toArray(),
                    'has_account_entry' => $resolved->source === 'account_list',
                    // The shop's own row for exactly this dish or size (Change / Clear act on it).
                    'entry_id' => $own?->id,
                    'entry' => $own ? [
                        'commission_bp' => $own->commission_bp,
                        'commission_laar' => $own->commission_laar,
                        'price_laar' => (int) $own->price_laar,
                    ] : null,
                    // A size priced by the dish's own row for this shop.
                    'from_dish_entry' => $own === null && $dish !== null,
                    'retail_laar' => $retail !== null ? (int) round($retail * 100) : null,
                    'item_wholesale_price_laar' => $variant?->wholesale_price_laar ?? $item->wholesale_price_laar,
                ];
            }
        }

        return response()->json(['data' => $rows]);
    }

    /** @return array<string, mixed> */
    private function validateAccount(Request $request, bool $updating = false): array
    {
        return $request->validate([
            'customer_id' => [$updating ? 'sometimes' : 'required', 'integer', 'exists:customers,id'],
            'shop_name' => [$updating ? 'sometimes' : 'required', 'string', 'max:255'],
            'contact_name' => ['nullable', 'string', 'max:255'],
            'contact_phone' => ['nullable', 'string', 'max:40'],
            'settlement_mode' => ['sometimes', Rule::in(['sale_or_return', 'firm_sale'])],
            'billing_cycle' => ['sometimes', Rule::in(['weekly', 'fortnightly', 'monthly', 'per_delivery'])],
            // Same 7–90 day range as the customer's credit terms (audit, 2026-09-26).
            'payment_terms_days' => ['nullable', 'integer', 'min:7', 'max:90'],
            'missing_policy' => ['sometimes', Rule::in(['charge', 'write_off', 'dispute'])],
            'default_discount_bp' => ['nullable', 'integer', 'min:0', 'max:10000'],
            'delivery_days' => ['nullable', 'array'],
            'delivery_days.*' => [Rule::in(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'])],
            'is_active' => ['sometimes', 'boolean'],
            'notes' => ['nullable', 'string', 'max:5000'],
        ]);
    }

    /** @return array<string, mixed> */
    private function validatePriceEntry(Request $request): array
    {
        return $request->validate([
            'item_id' => ['required', 'integer', 'exists:items,id'],
            'variant_id' => ['nullable', 'integer', 'exists:variants,id'],
            // Either a fixed price or this shop's commission on the item.
            'price_laar' => ['required_without_all:commission_bp,commission_laar', 'nullable', 'integer', 'min:0'],
            'commission_laar' => ['nullable', 'integer', 'min:0'],
            'commission_bp' => ['nullable', 'integer', 'min:0', 'max:10000'],
            'is_active' => ['sometimes', 'boolean'],
        ]);
    }

    /** @return array<string, mixed> */
    private function formatAccount(TradeAccount $account, bool $detailed = false): array
    {
        /** @var Customer|null $customer */
        $customer = $account->customer;

        $payload = [
            'id' => $account->id,
            'customer_id' => $account->customer_id,
            'shop_name' => $account->shop_name,
            'contact_name' => $account->contact_name,
            'contact_phone' => $account->contact_phone,
            'settlement_mode' => $account->settlement_mode,
            'billing_cycle' => $account->billing_cycle,
            'payment_terms_days' => $account->payment_terms_days,
            'resolved_payment_terms_days' => $account->resolvedPaymentTermsDays(),
            'missing_policy' => $account->missing_policy,
            'default_discount_bp' => $account->default_discount_bp,
            'delivery_days' => $account->delivery_days,
            'delivers_today' => in_array(strtolower(now()->format('l')), $account->delivery_days ?? [], true),
            'is_active' => (bool) $account->is_active,
            'notes' => $account->notes,
            'created_at' => $account->created_at?->toIso8601String(),
            'updated_at' => $account->updated_at?->toIso8601String(),
            'customer' => $customer ? [
                'id' => $customer->id,
                'name' => $customer->name,
                'phone' => $customer->phone,
                'is_shop' => (bool) $customer->is_shop,
                'credit_enabled' => (bool) $customer->credit_enabled,
                'credit_status' => $customer->credit_status,
                'credit_limit_laar' => $customer->credit_limit_laar,
                'credit_balance_laar' => max(0, (int) $customer->credit_balance_laar),
                'credit_in_hand_laar' => max(0, -(int) $customer->credit_balance_laar),
                'credit_payment_terms_days' => $customer->credit_payment_terms_days,
            ] : null,
        ];

        if ($detailed) {
            $payload['credit_warning'] = $customer && !$customer->credit_enabled
                ? 'Credit is not enabled for this customer. Dispatching to this shop on account will not be possible until credit is approved.'
                : null;
        }

        return $payload;
    }

    /** @return array<string, mixed> */
    private function formatPriceEntry(TradePriceListEntry $entry): array
    {
        return [
            'id' => $entry->id,
            'trade_account_id' => $entry->trade_account_id,
            'item_id' => $entry->item_id,
            'variant_id' => $entry->variant_id,
            'price_laar' => (int) $entry->price_laar,
            'commission_bp' => $entry->commission_bp,
            'commission_laar' => $entry->commission_laar,
            'price_mvr' => number_format(((int) $entry->price_laar) / 100, 2, '.', ''),
            'is_active' => (bool) $entry->is_active,
            'item' => $entry->item ? [
                'id' => $entry->item->id,
                'name' => $entry->item->name,
                'sku' => $entry->item->sku,
                'wholesale_price_laar' => $entry->item->wholesale_price_laar,
            ] : null,
            'variant' => $entry->variant ? [
                'id' => $entry->variant->id,
                'name' => $entry->variant->name,
            ] : null,
            'source' => 'account_list',
            'created_at' => $entry->created_at?->toIso8601String(),
            'updated_at' => $entry->updated_at?->toIso8601String(),
        ];
    }
}
