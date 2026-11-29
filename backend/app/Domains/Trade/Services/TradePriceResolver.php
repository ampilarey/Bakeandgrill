<?php

declare(strict_types=1);

namespace App\Domains\Trade\Services;

use App\Domains\Shared\ValueObjects\Money;
use App\Domains\Trade\DTOs\ResolvedTradePrice;
use App\Models\Item;
use App\Models\TradeAccount;
use App\Models\TradePriceListEntry;
use App\Models\Variant;

/**
 * Single wholesale price resolver — used by dispatch, invoices, preview
 * and admin screens. Never reads promotions, specials, combos or
 * channel prices. See docs/WHOLESALE_CONSIGNMENT_PLAN.md §3.2.
 */
final class TradePriceResolver
{
    public function resolve(
        TradeAccount $account,
        Item $item,
        ?Variant $variant = null,
    ): ResolvedTradePrice {
        $entry = $this->accountListEntry($account, $item, $variant);
        if ($entry !== null) {
            // This shop's own rate for this item (owner, 2026-11-30: "Shops takes different rates
            // for different items"): worked out from today's selling price, so it follows a
            // price change. A row with no rate is a fixed price.
            // An amount the shop keeps on each one ("momo packs are 65, they take 5").
            if ($entry->commission_laar !== null) {
                $retail = $this->baseRetailLaar($item, $variant);
                if ($retail !== null) {
                    return ResolvedTradePrice::of(max(0, $retail - (int) $entry->commission_laar), ResolvedTradePrice::SOURCE_ACCOUNT_LIST, null, (int) $entry->commission_laar);
                }
            }
            if ($entry->commission_bp !== null) {
                $price = $this->afterCommission($item, $variant, (int) $entry->commission_bp);
                if ($price !== null) {
                    return ResolvedTradePrice::of($price, ResolvedTradePrice::SOURCE_ACCOUNT_LIST, (int) $entry->commission_bp);
                }
            }

            // 0 is a legitimate agreed price — do not treat as unset.
            return ResolvedTradePrice::of((int) $entry->price_laar, ResolvedTradePrice::SOURCE_ACCOUNT_LIST);
        }

        // A size's own wholesale price comes before the dish's (2026-11-30).
        if ($variant !== null && $variant->wholesale_price_laar !== null) {
            return ResolvedTradePrice::of((int) $variant->wholesale_price_laar, ResolvedTradePrice::SOURCE_ITEM_WHOLESALE);
        }

        if ($item->wholesale_price_laar !== null) {
            return ResolvedTradePrice::of(
                (int) $item->wholesale_price_laar,
                ResolvedTradePrice::SOURCE_ITEM_WHOLESALE,
            );
        }

        if ($account->default_discount_bp === null) {
            return ResolvedTradePrice::none();
        }

        $priceLaar = $this->afterCommission($item, $variant, (int) $account->default_discount_bp);
        if ($priceLaar === null) {
            return ResolvedTradePrice::none();
        }

        return ResolvedTradePrice::of($priceLaar, ResolvedTradePrice::SOURCE_RETAIL_DISCOUNT, (int) $account->default_discount_bp);
    }

    /** What the shop pays us for one: the plain selling price less its commission. */
    public function afterCommission(Item $item, ?Variant $variant, int $commissionBp): ?int
    {
        $retailLaar = $this->baseRetailLaar($item, $variant);
        if ($retailLaar === null) {
            return null;
        }

        return $retailLaar - (new Money($retailLaar))->percentageDiscount($commissionBp)->amountLaar;
    }

    private function accountListEntry(
        TradeAccount $account,
        Item $item,
        ?Variant $variant,
    ): ?TradePriceListEntry {
        // 1) Variant-specific row when a variant was requested.
        if ($variant !== null) {
            $variantEntry = TradePriceListEntry::query()
                ->where('trade_account_id', $account->id)
                ->where('item_id', $item->id)
                ->where('variant_id', $variant->id)
                ->where('is_active', true)
                ->first();

            if ($variantEntry !== null) {
                return $variantEntry;
            }
        }

        // 2) Item-level row (variant_id null) — also the fallback when a
        //    variant was requested but has no own row. Skipping this step
        //    previously sent variants through retail_discount and could
        //    more than double the agreed shop price.
        return TradePriceListEntry::query()
            ->where('trade_account_id', $account->id)
            ->where('item_id', $item->id)
            ->whereNull('variant_id')
            ->where('is_active', true)
            ->first();
    }

    /**
     * Plain catalog retail in laari. Item.base_price / Variant.price only —
     * never displayPrice(), never EffectivePriceService.
     */
    public function baseRetailLaar(Item $item, ?Variant $variant): ?int
    {
        if ($variant !== null) {
            return Money::fromMvr($variant->price)->amountLaar;
        }

        if ($item->base_price === null) {
            return null;
        }

        return Money::fromMvr($item->base_price)->amountLaar;
    }
}
