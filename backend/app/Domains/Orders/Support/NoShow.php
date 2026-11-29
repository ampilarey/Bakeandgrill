<?php

declare(strict_types=1);

namespace App\Domains\Orders\Support;

use App\Models\Customer;
use App\Models\Order;
use App\Models\User;
use App\Models\WasteLog;

/**
 * The customer did not come (owner, 2026-11-29). Marked when a till ticket is cancelled with that
 * reason: the order says so, the customer's count goes up (the till shows it the next time that
 * number orders), and food that had already gone to the kitchen is written down as waste, so the
 * loss shows in the waste report. Stock is not put back for it: it was made.
 */
final class NoShow
{
    public const REASON = 'Customer did not come';

    public static function record(Order $order, ?User $by, bool $wasInKitchen): void
    {
        if ($order->no_show) {
            return;
        }
        $order->forceFill(['no_show' => true])->save();
        if ($order->customer_id) {
            Customer::query()->whereKey($order->customer_id)->increment('no_show_count');
        }
        if (!$wasInKitchen) {
            return;
        }
        $order->loadMissing('items.item');
        foreach ($order->items as $line) {
            $qty = (float) $line->quantity;
            if ($qty <= 0 || $line->item_id === null || $line->parent_order_item_id !== null) {
                continue;
            }
            WasteLog::create([
                'item_id' => $line->item_id,
                'user_id' => $by?->id,
                'quantity' => $qty,
                'unit' => 'pcs',
                'cost_estimate' => round($qty * (float) ($line->item?->cost ?? 0), 2),
                'reason' => 'other',
                'notes' => self::REASON . ': order ' . ($order->order_number ?? '#' . $order->id),
            ]);
        }
    }
}
