<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Orders;

use App\Domains\Orders\Services\OrderVisibilityService;
use App\Domains\Orders\Support\ActiveOrders;
use App\Domains\Orders\Support\OrderTimeline;
use App\Domains\System\Services\ServiceAvailabilityService;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreCustomerOrderRequest;
use App\Http\Requests\StoreOrderBatchRequest;
use App\Http\Requests\StoreOrderRequest;
use App\Models\Customer;
use App\Models\Order;
use App\Models\RestaurantTable;
use App\Services\AuditLogService;
use App\Services\OnlineOrderingGateService;
use App\Services\OrderCreationService;
use App\Services\OrderFulfilDateService;
use App\Services\PermissionService;
use App\Services\ShiftAccessService;
use App\Support\BusinessDay;
use App\Support\OrderSettlement;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class OrderCreationController extends Controller
{
    /** How a customer pays online (a pay link or an invoice through the gateway), as the payments table records it. */
    private const ONLINE_PAYMENT_METHODS = ActiveOrders::ONLINE_PAYMENT_METHODS;

    /**
     * GET /api/orders — staff order list with filters.
     */
    public function index(Request $request): JsonResponse
    {
        if (!$request->user()?->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden - staff access only'], 403);
        }

        $user = $request->user();
        $permissions = app(PermissionService::class);
        $canViewAllStations = $permissions->hasPermission($user, 'pos.view_all_station_orders');
        $cashierId = (int) $user->id;

        // Cashiers may only query their own sales — not another staff member's.
        if (!$canViewAllStations
            && $request->filled('user_id')
            && (int) $request->input('user_id') !== $cashierId) {
            return response()->json(['message' => 'Forbidden.'], 403);
        }

        $query = Order::with([
            'customer:id,name,phone,no_show_count',
            'user:id,name',
            'device:id,name,identifier',
            'shift:id,opened_at',
            // Size and note travel with each line so the Receipts pane can
            // show "Water · Small" and "no ice" the way the printed receipt
            // does. Owner, 2026-09-02.
            'items:id,order_id,item_name,variant_name,notes,quantity,unit_price,total_price,packaging_fee,packaging_fee_mode,packaging_option_name',
            // Eager-load the table so the POS Active orders search
            // can match on table name (e.g. cashier types "T4"
            // and lands on Table T4's open ticket without
            // scrolling). Relation on Order is `table()`, schema
            // columns are id/name/location.
            'table:id,name,location',
            'payments:id,order_id,shift_id,method,original_method,tender_corrected_at,amount,amount_laar,tendered_amount,change_given,status,created_at',
            'refunds:id,order_id,amount,status,reason_category,created_at',
        ])
            ->orderBy('created_at', 'desc');

        if ($request->filled('status')) {
            $statuses = explode(',', $request->input('status'));
            $validStatuses = ['pending', 'paid', 'payment_pending', 'confirmed', 'preparing', 'in_progress', 'ready', 'out_for_delivery', 'picked_up', 'on_the_way', 'delivered', 'completed', 'cancelled', 'partial', 'refunded', 'held'];
            $filtered = array_intersect($statuses, $validStatuses);
            if (!empty($filtered)) {
                count($filtered) === 1
                    ? $query->where('status', reset($filtered))
                    : $query->whereIn('status', $filtered);
            }
        }

        if ($request->filled('type')) {
            $query->where('type', $request->input('type'));
        }

        if ($request->filled('user_id')) {
            $query->where('user_id', (int) $request->input('user_id'));
        }

        // POS Active Orders — narrow to tickets this cashier created.
        if ($request->filled('created_by_me') && $request->boolean('created_by_me')) {
            $query->where('user_id', $cashierId);
        }

        // POS Active Orders — the "Online" scope.
        //
        // Was `whereIn('type', ['online_pickup', 'delivery'])`, which is not
        // the same question. A cashier picking "Pickup" on the till creates
        // type `online_pickup`, so every staff pickup and phoned-in delivery
        // appeared under a tab labelled "Online orders — pickup and delivery
        // from the ordering app". It also excluded dine-in orders placed in
        // the app, which the prepaid-dine-in clause further down already
        // treats as customer orders.
        //
        // user_id is the actual signal; see Order::scopeCustomerPlaced().
        if ($request->filled('online_only') && $request->boolean('online_only')) {
            $query->customerPlaced();
        }

        // The counterpart, for a staff-only view.
        if ($request->filled('staff_only') && $request->boolean('staff_only')) {
            $query->staffPlaced();
        }

        if ($canViewAllStations && $request->filled('device_id')) {
            $query->where('device_id', (int) $request->input('device_id'));
        }

        // Maldives business-day window (not UTC midnight, not a shifted UTC
        // window that pulls in the previous local evening).
        if ($request->filled('date')) {
            [$from, $to] = BusinessDay::bounds((string) $request->input('date'));
            $query->whereBetween('created_at', [$from, $to]);
        }

        if ($request->filled('date_from')) {
            [$from] = BusinessDay::bounds((string) $request->input('date_from'));
            $query->where('created_at', '>=', $from);
        }
        if ($request->filled('date_to')) {
            [, $to] = BusinessDay::bounds((string) $request->input('date_to'));
            $query->where('created_at', '<=', $to);
        }

        // Device filter — managers/owners only. Cashiers see their own
        // orders across every device they've logged into (iPad + phone).
        if ($canViewAllStations && $request->filled('device_identifier')) {
            $identifier = (string) $request->input('device_identifier');
            if ($request->filled('active_only') && $request->boolean('active_only')) {
                $query->where(function ($w) use ($identifier) {
                    $w->whereHas('device', fn ($q) => $q->where('identifier', $identifier))
                        ->orWhereIn('type', ['online_pickup', 'delivery']);
                });
            } else {
                $query->whereHas('device', fn ($q) => $q->where('identifier', $identifier));
            }
        }
        if ($request->filled('shift_id')) {
            $query->where('shift_id', (int) $request->input('shift_id'));
        }
        if ($request->filled('current_shift') && $request->boolean('current_shift')) {
            $openShiftId = \App\Models\Shift::where('user_id', $request->user()->id)
                ->whereNull('closed_at')
                ->value('id');

            // If the cashier has no open shift, return an empty result set
            // rather than collapsing on `shift_id = 0` (which would silently
            // match a legitimate Shift row with id 0 or — more commonly —
            // match orders that have shift_id NULL from the early-pos era).
            if ($openShiftId === null) {
                $query->whereRaw('1 = 0');
            } else {
                $query->where('shift_id', $openShiftId);
            }
        }

        // Open-tickets feed for the POS — only orders the cashier has parked.
        if ($request->filled('held_only') && $request->boolean('held_only')) {
            $query->where('status', 'held');
        }

        // Phone-call pickup workflow: surface orders that are cooking
        // but haven't been paid yet, so a manager can chase them. Returns
        // any non-terminal order with payment_status != paid.
        if ($request->filled('unpaid_only') && $request->boolean('unpaid_only')) {
            $query->whereIn('payment_status', ['unpaid', 'partial'])
                ->whereNotIn('status', ['cancelled', 'refunded', 'completed']);
        }

        // The other half of the till's "All tills" view (owner, 2026-10-03:
        // "view all receipts, live and paid ones, with filtering"): settled
        // sales only, so a refunded or cancelled order is not counted as paid.
        if ($request->filled('paid_only') && $request->boolean('paid_only')) {
            $query->where('payment_status', 'paid')
                ->whereNotIn('status', ['cancelled', 'refunded']);
        }

        // Unified Open Tickets feed for the POS — anything the cashier
        // still has work to do on. Two buckets:
        //   1. Classic held tickets (parked, kitchen never saw them).
        //   2. Any non-terminal unpaid ticket (fired or not). Covers
        //      fired-but-unpaid (phone-call pickup waiting on pay) AND
        //      the edge case where the cashier hit Save & Fire but the
        //      backend /fire-to-kitchen call failed half-way, leaving
        //      a pending+unpaid orphan we'd otherwise hide.
        // Excludes terminal states so refunded/cancelled tickets don't
        // reappear forever, and excludes paid orders (those belong in
        // Receipts, not Open Tickets).
        if ($request->filled('open_only') && $request->boolean('open_only')) {
            $query->where(function ($w) {
                $w->where('status', 'held')
                    ->orWhere(function ($w2) {
                        $w2->whereIn('payment_status', ['unpaid', 'partial'])
                            ->whereNotIn('status', ['cancelled', 'refunded', 'completed', 'paid', 'payment_pending']);
                    });
            });
        }

        // Active orders feed — tickets the cashier still has operational
        // work on. Excludes terminal states (cancelled / refunded /
        // completed / payment_pending).
        //
        // Payment + type rules:
        //   - dine_in / takeaway: only while UNPAID (or partial). Once
        //     paid the sale is done — it belongs in Receipts, not here;
        //     except a takeaway paid online, which waits for Collected.
        //   - online_pickup / delivery: stay until physically fulfilled,
        //     even when paid, so staff can Start cooking → Ready →
        //     Picked up / Delivered.
        if ($request->filled('active_only') && $request->boolean('active_only')) {
            ActiveOrders::apply($query);
        }

        // Cashier scope for receipts/history only — active orders are venue-wide.
        if (!$canViewAllStations && !($request->filled('active_only') && $request->boolean('active_only'))) {
            $query->where('user_id', $cashierId);

            // Owner, 2026-10-03: "if the shift is closed he should not see the
            // receipts, and when a new shift is opened he should see new shift
            // receipts only." So a cashier's receipts are their open shift's,
            // full stop; with no shift open there are none. Their parked and
            // open tickets are not receipts and still carry over a shift.
            $ticketFeed = ($request->filled('held_only') && $request->boolean('held_only'))
                || ($request->filled('open_only') && $request->boolean('open_only'));
            if (!$ticketFeed) {
                $openShiftId = \App\Models\Shift::where('user_id', $cashierId)->whereNull('closed_at')->value('id');
                $openShiftId === null ? $query->whereRaw('1 = 0') : $query->where('shift_id', $openShiftId);
            }
        }

        // Receipt search: order number, ticket name, customer phone, customer name.
        // The amount on the bill, for finding an order with no name or number on it (owner, 2026-11-28):
        // "419" is every order from 419.00 to 419.99, "419.50" that amount exactly.
        $amount = str_replace([',', ' '], '', trim((string) $request->input('amount', '')));
        if ($amount !== '' && preg_match('/^\d{1,7}(\.\d{1,2})?$/', $amount) === 1) {
            $value = (float) $amount;
            str_contains($amount, '.')
                ? $query->whereBetween('total', [$value - 0.005, $value + 0.005])
                : $query->where('total', '>=', $value)->where('total', '<', $value + 1);
        }

        // Admin sent `search` for years while this read `q` alone, so its search box found nothing.
        $needle = $request->filled('q') ? $request->input('q') : $request->input('search');
        if (is_string($needle) && trim($needle) !== '') {
            $q = trim($needle);
            $query->where(function ($w) use ($q) {
                $w->where('order_number', 'like', "%{$q}%")
                    ->orWhere('ticket_name', 'like', "%{$q}%")
                    ->orWhereHas('customer', function ($c) use ($q) {
                        $c->where('name', 'like', "%{$q}%")->orWhere('phone', 'like', "%{$q}%");
                    });
            });
        }

        // Whether the customer paid online (a pay link or an invoice through the gateway), for the till's "Paid online" badge.
        $query->withExists(['payments as paid_online' => fn ($p) => $p->whereIn('method', self::ONLINE_PAYMENT_METHODS)->whereIn('status', ['paid', 'completed', 'confirmed'])]);

        $perPage = min(100, max(10, (int) $request->input('per_page', 30)));
        $orders = $query->paginate($perPage);

        // POS active-order feeds only need ticket metadata — skip the
        // per-row payment_settlement recompute on every poll cycle.
        $slim = in_array($request->query('slim'), ['1', 'true', 'yes'], true)
            || ($request->boolean('active_only') && !$request->filled('q'));

        // A customer's unread "Message us" lines, for the till's badge (feature 9).
        $unread = \App\Http\Controllers\Api\OrderMessageController::unreadFor(collect($orders->items())->pluck('id')->map(fn ($id) => (int) $id)->all());

        // Read once for the page, not once a ticket (the till asks for this list every few seconds).
        $payFirstOn = \App\Domains\Orders\Support\PayFirst::enabled();

        $orders->through(function (Order $order) use ($slim, $unread, $payFirstOn) {
            $data = $order->toArray();
            $data['customer_message'] = $unread[$order->id] ?? null;
            // Decided here rather than re-derived per screen. The POS used to
            // work it out from `type` plus a nullable relation, which is how
            // the list filter and the row label ended up disagreeing.
            $data['is_customer_placed'] = $order->isCustomerPlaced();
            $data['paid_online'] = (bool) ($order->paid_online ?? false);
            // Pay first (owner, 2026-11-29): a till pickup or delivery not paid for stays out of the
            // kitchen, and the till says so before the cashier taps Fire.
            $data['pay_first'] = \App\Domains\Orders\Support\PayFirst::waiting($order, $payFirstOn);
            if (isset($data['customer']) && is_array($data['customer'])) {
                $data['customer']['no_show_count'] = (int) ($order->customer?->no_show_count ?? 0);
            }
            if (!$slim) {
                $data['payment_settlement'] = OrderSettlement::forOrder($order);
                // The till's Receipts pane prints the fees and each item's
                // packaging as the receipt page does (\App\Support\OrderFeeLines).
                $data['fee_lines'] = \App\Support\OrderFeeLines::for($order);
                if ($order->relationLoaded('items') && isset($data['items']) && is_array($data['items'])) {
                    foreach ($order->items as $i => $item) {
                        if (isset($data['items'][$i])) {
                            $data['items'][$i]['packaging_note'] = \App\Support\OrderFeeLines::itemPackagingNote($item, $order);
                        }
                    }
                }
            }

            return $data;
        });

        return response()->json($orders);
    }

    /**
     * GET /api/orders/receipt-filters — who and where to narrow the "All
     * tills" receipts view by. Every active staff member and every POS
     * device, so a cashier who has not sold yet today is still in the list.
     * Route-gated on pos.view_all_station_orders.
     */
    public function receiptFilters(Request $request): JsonResponse
    {
        if (!$request->user()?->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden - staff access only'], 403);
        }

        // Owner, 2026-10-03: "in POS Smith shows as a cashier" — Smith is
        // kitchen staff. The picker is headed "Cashier", so it lists who can
        // ring a sale, plus anyone who already has (a cashier since moved to
        // another role still has receipts to find). Not every active login.
        $permissions = app(PermissionService::class);
        $cashiers = \App\Models\User::query()
            ->with('role')
            ->where('is_active', true)
            ->orderBy('name')
            ->get(['id', 'name', 'role_id'])
            ->filter(fn (\App\Models\User $u) => $permissions->hasPermission($u, 'pos.ring_sales')
                || Order::where('user_id', $u->id)->exists())
            ->map(fn (\App\Models\User $u) => ['id' => $u->id, 'name' => $u->name])
            ->values();

        return response()->json([
            'cashiers' => $cashiers,
            'tills' => \App\Models\Device::query()
                ->where('type', 'pos')
                ->orderBy('name')
                ->get(['id', 'name', 'identifier', 'is_active']),
        ]);
    }

    public function store(StoreOrderRequest $request): JsonResponse
    {
        if (!$request->user()->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden - staff access only'], 403);
        }

        app(ShiftAccessService::class)->requireOpenShift(
            $request->user(),
            'Open a shift before ringing sales.',
        );

        $payload = $request->validated();

        // Order type switches per role and person (2026-10-07).
        \App\Domains\Orders\Support\PosOrderTypeGate::assert($request->user(), (string) $payload['type']);

        // Same shape as offline_id dedup: a retried charge Confirm after a
        // dropped create response must return the first order, not mint #2.
        $idempotencyKey = $payload['idempotency_key'] ?? null;
        if (is_string($idempotencyKey) && $idempotencyKey !== '') {
            $existing = Order::where('idempotency_key', $idempotencyKey)->first();
            if ($existing) {
                $existing->load(['items.modifiers']);

                return response()->json(['order' => $existing], 200);
            }
        }

        $order = app(OrderCreationService::class)->createFromPayload(
            $payload,
            $request->user(),
        );

        app(AuditLogService::class)->log('order.created', 'Order', $order->id, [], $order->toArray(), [], $request);

        return response()->json(['order' => $order], 201);
    }

    public function storeCustomer(StoreCustomerOrderRequest $request): JsonResponse
    {
        if (!$request->user()->tokenCan('customer')) {
            return response()->json(['message' => 'Forbidden - customer access only'], 403);
        }

        $customer = $request->user();
        if (!$customer instanceof Customer) {
            return response()->json(['message' => 'Unauthorized.'], 403);
        }

        // Guards run in order: overlay checkout key first (503 shape), then
        // legacy gate (422 shape) — keeps existing order-app tests green while
        // exposing the new maintenance switch.
        app(ServiceAvailabilityService::class)->assertAvailable('online_checkout');

        $payload = $request->validated();
        $payload['customer_id'] = $customer->id;
        $payload['type'] = $payload['type'] ?? 'online_pickup';

        /*
         * Checkout audit, 2026-09-26: a lost response followed by a second tap
         * used to make a second order, which held a pickup slot and reserved
         * stock for half an hour. The app sends one key per checkout attempt;
         * namespaced by customer so it can never match anybody else's order.
         */
        unset($payload['idempotency_key']);
        $clientKey = $request->validated()['idempotency_key'] ?? null;
        if (is_string($clientKey) && $clientKey !== '') {
            $payload['idempotency_key'] = 'web:' . $customer->id . ':' . $clientKey;
            $existing = Order::where('idempotency_key', $payload['idempotency_key'])->first();
            if ($existing !== null) {
                return response()->json(['order' => $existing->load(['items.modifiers'])], 200);
            }
        }

        /*
         * Scanned the QR on the table.
         *
         * The token decides the table — never a client-supplied id — so a
         * customer cannot send their order, or the kitchen chit, to somebody
         * else's table. An unknown or rotated token is refused rather than
         * quietly falling back to a table-less order, because a chit that
         * silently loses its table is worse than one that is not accepted.
         */
        $seatedTable = null;
        if (!empty($payload['table_token'])) {
            $seatedTable = RestaurantTable::query()
                ->where('qr_token', $payload['table_token'])
                ->where('is_active', true)
                ->first();
            if ($seatedTable === null) {
                return response()->json([
                    'message' => 'That table code is not in use. Ask a member of staff.',
                ], 422);
            }
            /*
             * One open check per table is an existing invariant — the creation
             * service refuses a second, which is what stops a walk-in being
             * seated on top of somebody else's bill. It holds here too, so the
             * message has to make sense to a guest rather than to a cashier:
             * the previous round is still unpaid, and paying it frees the
             * table for the next one.
             */
            if (RestaurantTable::findActiveOrder($seatedTable->id) !== null) {
                return response()->json([
                    'message' => 'There is already an order running on this table. '
                        . 'Finish paying for it, then order the next round.',
                ], 422);
            }

            $payload['type'] = 'dine_in';
            $payload['restaurant_table_id'] = $seatedTable->id;
            // Already seated: there is no arrival time to keep, and a stale one
            // would show the kitchen a future slot for a table that is waiting.
            unset($payload['pickup_slot_at']);
        }
        unset($payload['table_token']);

        if ($payload['type'] === 'dine_in') {
            // Kill switch + optional per-day schedule + force-open override.
            // A seated (QR) order is not a pre-order and has its own switch, so
            // closing pre-orders for the evening does not also stop the people
            // already sitting in the room from ordering.
            app(\App\Services\FeatureGateService::class)->assertOpen(
                $seatedTable !== null ? 'table_qr_ordering' : 'dine_in_preorder',
                $seatedTable !== null
                    ? 'Ordering from the table is not available right now.'
                    : 'Dine-in ordering is not available right now.',
            );
            // Tomorrow eat-here requires its own gate (default off).
            if (($payload['collect_on'] ?? null) === 'tomorrow' || !empty($payload['fulfil_date'])) {
                app(\App\Services\FeatureGateService::class)->assertOpen(
                    'tomorrow_dine_in',
                    'Dine-in orders are for today only.',
                );
            }
        }

        // Never trust a browser-supplied collection date — recompute tomorrow
        // from the owner cutoff, or leave null for same-day.
        $fulfil = app(OrderFulfilDateService::class);
        $resolvedFulfil = $fulfil->resolveForCustomerOrder(
            isset($payload['fulfil_date']) ? (string) $payload['fulfil_date'] : null,
            isset($payload['collect_on']) ? (string) $payload['collect_on'] : null,
        );
        if ($resolvedFulfil !== null) {
            $itemIds = app(\App\Domains\Menu\Services\PlatterOrderService::class)
                ->collectItemIdsFromPayload($payload['items'] ?? []);
            $fulfil->assertAllItemsAllowTomorrow($itemIds);
            $payload['fulfil_date'] = $resolvedFulfil;
        } else {
            unset($payload['fulfil_date']);
        }
        unset($payload['collect_on']);

        // Same-day still blocked while closed; tomorrow + allow_pre_order may proceed.
        app(OnlineOrderingGateService::class)->assertOpenOrTomorrowCollect(
            $payload['fulfil_date'] ?? null,
        );

        // Per-mode pickup gate (today vs tomorrow).
        if ($payload['type'] === 'online_pickup') {
            $isTomorrow = ($payload['fulfil_date'] ?? null) !== null;
            app(\App\Services\FeatureGateService::class)->assertOpen(
                $isTomorrow ? 'tomorrow_pickup' : 'pickup_ordering',
                $isTomorrow
                    ? 'Pickup for tomorrow is not available right now.'
                    : 'Pickup ordering is not available right now.',
            );
        }

        // Checkout audit, 2026-09-26: two customers taking the last place in
        // a slot at the same moment both got it. The check and the insert
        // now happen under one lock per slot.
        $slotLock = null;
        if (!empty($payload['pickup_slot_at'])) {
            $slotLock = \Illuminate\Support\Facades\Cache::lock(
                'pickup-slot:' . \Carbon\Carbon::parse((string) $payload['pickup_slot_at'])->format('YmdHi'),
                15,
            );
            try {
                $slotLock->block(5);
            } catch (\Illuminate\Contracts\Cache\LockTimeoutException) {
                abort(429, 'That pickup time is busy right now. Please try again in a moment.');
            }
            try {
                app(\App\Domains\Ordering\Services\PickupSlotService::class)
                    ->assertSlotAvailable($payload['pickup_slot_at']);
            } catch (\Throwable $e) {
                $slotLock->release();
                throw $e;
            }
        }

        try {
            $order = $this->createCustomerOrder($payload, $seatedTable, $customer);
        } catch (\Illuminate\Database\UniqueConstraintViolationException $e) {
            // The same checkout attempt raced itself: return the order it made.
            $key = $payload['idempotency_key'] ?? null;
            $existing = $key !== null ? Order::where('idempotency_key', $key)->first() : null;
            if ($existing === null) {
                throw $e;
            }

            return response()->json(['order' => $existing->load(['items.modifiers'])], 200);
        } finally {
            $slotLock?->release();
        }

        // A gift for someone else (feature 10); never at a table.
        if ($seatedTable === null) {
            \App\Domains\Orders\Support\GiftOrder::apply($order, $request->validated());
        }

        $customer->update(['last_order_at' => now()]);

        app(AuditLogService::class)->log('order.created', 'Order', $order->id, [], $order->toArray(), ['source' => 'customer'], $request);

        return response()->json(['order' => $order], 201);
    }

    /**
     * @param array<string, mixed> $payload
     */
    private function createCustomerOrder(array $payload, ?RestaurantTable $seatedTable, Customer $customer): Order
    {
        if ($seatedTable !== null) {
            /*
             * Already sitting down, so there is nothing to reserve.
             *
             * The prepaid path below books a table for a future arrival. This
             * guest is at the table now: the order is attached to it and the
             * seat is marked occupied, and that is all.
             *
             * Deliberately not `claimForOrder()`, which refuses a table that
             * already has an open check. A second and third round from the same
             * table is the normal case here — each is paid in the app as it is
             * ordered — and refusing them would make the QR work once per
             * sitting.
             */
            $order = \Illuminate\Support\Facades\DB::transaction(function () use ($payload, $seatedTable) {
                $created = app(OrderCreationService::class)->createFromPayload($payload, null);
                RestaurantTable::markOccupied($seatedTable->id);

                return $created;
            });
            $order->load('table');
        } elseif ($payload['type'] === 'dine_in') {
            // Order + table hold succeed or fail together: a paid dine-in
            // order without a guaranteed table must never exist.
            $order = \Illuminate\Support\Facades\DB::transaction(function () use ($payload, $customer) {
                $order = app(OrderCreationService::class)->createFromPayload($payload, null);
                app(\App\Domains\Reservations\Services\ReservationService::class)
                    ->createForPrepaidDineIn(
                        $order,
                        (int) $payload['party_size'],
                        \Carbon\Carbon::parse((string) $payload['pickup_slot_at']),
                        $customer,
                    );

                return $order;
            });
            $order->load('reservation.table');
        } else {
            $order = app(OrderCreationService::class)->createFromPayload($payload, null);
        }

        return $order;
    }

    public function sync(StoreOrderBatchRequest $request): JsonResponse
    {
        $payloads = $request->validated()['orders'];
        $user = $request->user();

        app(ShiftAccessService::class)->requireOpenShift(
            $user,
            'Open a shift before ringing sales.',
        );

        $processed = 0;
        $deduped = 0;
        $failed = [];

        // Intentional partial-success: each order is processed individually so
        // a single failure (e.g. duplicate idempotency key) does not block all
        // other orders in the batch. The caller inspects `failed` to retry.
        foreach ($payloads as $index => $payload) {
            try {
                // Idempotency on offline_id — if the queue retried (network
                // blip, exponential backoff, cashier hit Sync twice) we'd
                // otherwise duplicate the order AND double-deduct POS stock,
                // which is the worst kind of silent inventory bug.
                //
                // OfflineSyncController already does this for its own endpoint;
                // /orders/sync used to skip the check and was the last way
                // duplicate orders could sneak into the database after a
                // dropped connection.
                $offlineId = $payload['offline_id'] ?? null;
                if ($offlineId !== null && $offlineId !== '') {
                    $existing = Order::where('offline_id', $offlineId)->first();
                    if ($existing) {
                        $deduped++;
                        continue;
                    }
                }

                if (!\App\Domains\Orders\Support\PosOrderTypeGate::allows($user, (string) ($payload['type'] ?? ''))) {
                    $failed[] = ['index' => $index, 'error' => \App\Domains\Orders\Support\PosOrderTypeGate::message((string) $payload['type'])];

                    continue;
                }
                $order = app(OrderCreationService::class)->createFromPayload($payload, $user);
                app(AuditLogService::class)->log('order.created', 'Order', $order->id, [], $order->toArray(), ['source' => 'sync', 'index' => $index], $request);
                $processed++;
            } catch (\Throwable $error) {
                logger()->error('Order sync failed', [
                    'index' => $index,
                    'error' => $error->getMessage(),
                    'trace' => $error->getTraceAsString(),
                ]);
                $failed[] = ['index' => $index, 'error' => 'Order could not be processed.'];
            }
        }

        return response()->json([
            'processed' => $processed,
            'deduped' => $deduped,
            'failed' => $failed,
        ]);
    }

    public function show(Request $request, int $id): JsonResponse
    {
        // Only staff (User model) may use this endpoint.
        // Customers must use the customer-scoped endpoint which enforces ownership.
        if (!$request->user() instanceof \App\Models\User) {
            return response()->json(['message' => 'Unauthorized.'], 403);
        }

        $visibility = app(OrderVisibilityService::class);
        $user = $request->user();
        $order = Order::findOrFail($id);

        if ($visibility->staffCanViewFullOrder($user, $order)) {
            // Settle stuck BML charges when staff opens the ticket (TEST often
            // misses webhooks; return URL may have failed closed).
            $looksPaid = $order->paid_at !== null
                || $order->payment_status === 'paid'
                || in_array($order->status, ['paid', 'completed'], true);
            if (!$looksPaid) {
                try {
                    app(\App\Domains\Payments\Services\PaymentService::class)
                        ->reconcilePendingBmlPayment($order);
                } catch (\Throwable) {
                    // Non-blocking — drawer still loads.
                }
                $order->refresh();
            }

            $order->load(['items.modifiers', 'payments', 'customer', 'table', 'user:id,name', 'device:id,name,identifier', 'shift:id,opened_at']);
            // A guest number nobody checked (GuestNumbers): staff calling it should know.
            if ($order->customer !== null) {
                $order->setAttribute('customer_phone_unverified', (bool) ($order->customer->phone_unverified || $order->customer->set_aside_at !== null));
                if ($order->customer->unverified_phone !== null) {
                    $order->setAttribute('customer_unverified_phone', $order->customer->unverified_phone);
                }
            }
            // Staff see why it went to the kitchen unpaid, and a no-show (owner, 2026-11-29).
            $order->makeVisible(['unpaid_fire_reason', 'no_show']);
            $order->customer?->makeVisible('no_show_count');
            // Every recorded step with the minutes between (owner, 2026-11-07).
            $order->setAttribute('timeline', OrderTimeline::for($order));

            return response()->json(['order' => $order]);
        }

        if ($visibility->staffCanViewKitchenSummary($user, $order)) {
            $order->load(['items.modifiers', 'table:id,name', 'user:id,name']);

            return response()->json([
                'order' => $visibility->kitchenSummary($order),
                'view' => 'kitchen_summary',
            ]);
        }

        return response()->json(['message' => 'Forbidden.'], 403);
    }
}
