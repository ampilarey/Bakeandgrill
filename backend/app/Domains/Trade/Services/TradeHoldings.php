<?php

declare(strict_types=1);

namespace App\Domains\Trade\Services;

use App\Models\TradeAccount;
use App\Models\TradeDelivery;
use App\Models\TradeDeliveryLine;
use Illuminate\Support\Carbon;

/**
 * "With each shop now" (wholesale audit, 2026-11-30): for every shop, what is on its shelf at this
 * moment (goods sent and not yet counted), what it has sold and not been billed for, and what it
 * owes. One read for the Shops list and the With shops tab; the money figures come from
 * {@see TradeCreditExposureService}, the same sums the dispatch gate uses.
 */
final class TradeHoldings
{
    public function __construct(private readonly TradeCreditExposureService $exposure) {}

    /** @return list<array<string, mixed>> */
    public function all(?int $accountId = null, ?Carbon $asOf = null): array
    {
        $asOf ??= now();

        $accounts = TradeAccount::query()
            ->with('customer:id,name,phone,credit_enabled,credit_status,credit_limit_laar,credit_balance_laar')
            ->when($accountId !== null, fn ($q) => $q->whereKey($accountId))
            ->orderBy('shop_name')
            ->get();

        $lines = TradeDeliveryLine::query()
            ->with(['item:id,name', 'variant:id,name', 'delivery:id,trade_account_id,delivery_number,dispatched_at,first_sent_at,status'])
            ->whereHas('delivery', fn ($q) => $q
                ->where('status', TradeDelivery::STATUS_DISPATCHED)
                ->whereIn('trade_account_id', $accounts->pluck('id')))
            ->get()
            ->groupBy(fn (TradeDeliveryLine $l) => (int) $l->delivery->trade_account_id);

        $lastCount = TradeDelivery::query()
            ->whereIn('trade_account_id', $accounts->pluck('id'))
            ->whereNotNull('reconciled_at')
            ->selectRaw('trade_account_id, MAX(reconciled_at) as at')
            ->groupBy('trade_account_id')
            ->pluck('at', 'trade_account_id');

        $out = [];
        foreach ($accounts as $account) {
            $mine = $lines->get($account->id, collect());

            $items = $mine
                ->groupBy(fn (TradeDeliveryLine $l) => $l->item_id . ':' . ($l->variant_id ?? 0))
                ->map(function ($group) use ($asOf) {
                    /** @var TradeDeliveryLine $first */
                    $first = $group->first();
                    $since = $group->map(fn (TradeDeliveryLine $l) => $l->delivery->first_sent_at ?? $l->delivery->dispatched_at)->filter()->min();

                    return [
                        'key' => $first->item_id . ':' . ($first->variant_id ?? 0),
                        'item_id' => $first->item_id,
                        'variant_id' => $first->variant_id,
                        'name' => ($first->item?->name ?? 'Item') . ($first->variant ? ' (' . $first->variant->name . ')' : ''),
                        'qty' => (int) $group->sum('qty_sent'),
                        'value_laar' => (int) $group->sum(fn (TradeDeliveryLine $l) => $l->qty_sent * $l->unit_price_laar),
                        'since' => $since?->toIso8601String(),
                        'days' => $since ? (int) $since->diffInDays($asOf) : null,
                    ];
                })
                ->sortBy('name')
                ->values()
                ->all();

            $atShopLaar = (int) array_sum(array_column($items, 'value_laar'));
            $customer = $account->customer;
            $ex = $customer ? $this->exposure->forCustomer($customer) : null;
            $deliveries = $mine->map(fn (TradeDeliveryLine $l) => $l->delivery)->unique('id')->sortBy('dispatched_at')->values();

            $out[] = [
                'trade_account_id' => $account->id,
                'shop_name' => $account->shop_name,
                'is_active' => (bool) $account->is_active,
                'settlement_mode' => $account->settlement_mode,
                'commission_percent' => round(((int) $account->default_discount_bp) / 100, 2),
                'items' => $items,
                'pieces' => (int) array_sum(array_column($items, 'qty')),
                'at_shop_laar' => $atShopLaar,
                // Sold (or lost and charged) at a count, not yet on an invoice.
                'sold_unbilled_laar' => $ex ? max(0, $ex->holdingUnbilledLaar - $atShopLaar) : 0,
                'owed_laar' => $ex?->balanceOwedLaar ?? 0,
                'credit_limit_laar' => $ex?->creditLimitLaar ?? 0,
                'credit_enabled' => (bool) ($customer?->credit_enabled),
                'last_counted_at' => isset($lastCount[$account->id]) ? Carbon::parse($lastCount[$account->id])->toIso8601String() : null,
                'to_count' => $deliveries->map(fn (TradeDelivery $d) => [
                    'id' => $d->id,
                    'delivery_number' => $d->delivery_number,
                    'dispatched_at' => $d->dispatched_at?->toIso8601String(),
                ])->all(),
            ];
        }

        return $out;
    }
}
