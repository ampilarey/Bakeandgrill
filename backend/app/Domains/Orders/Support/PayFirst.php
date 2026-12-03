<?php

declare(strict_types=1);

namespace App\Domains\Orders\Support;

use App\Domains\Notifications\Support\CustomerSmsText;
use App\Models\Order;
use App\Models\SiteSetting;
use App\Models\User;
use App\Services\PermissionService;

/**
 * Pay first for a pickup or delivery rung up at the till (owner, 2026-11-29: a MVR 700 pickup was
 * cooked unpaid and the customer never came, "it was a waste").
 *
 * Such an order goes to the kitchen once it is paid. Before that, firing it or starting to cook it
 * is refused, unless the person holds "Send an unpaid pickup or delivery to the kitchen" and says
 * why (the owner may know a regular). Dine-in and takeaway are untouched: the customer is at the
 * counter. An order placed in the order app is paid before the kitchen sees it anyway.
 *
 * One switch, Admin → Settings → Ordering → Features → Till (`pos_pay_first_enabled`).
 */
final class PayFirst
{
    public const SETTING = 'pos_pay_first_enabled';

    public const PERMISSION = 'pos.fire_unpaid';

    public const CODE = 'pay_first';

    private const TYPES = ['online_pickup', 'delivery'];

    public static function enabled(): bool
    {
        return filter_var(SiteSetting::get(self::SETTING, '1'), FILTER_VALIDATE_BOOLEAN);
    }

    public static function paid(Order $order): bool
    {
        return $order->payment_status === 'paid' || in_array((string) $order->status, ['paid', 'completed'], true);
    }

    /** A till pickup or delivery that nobody has paid for yet. */
    public static function covers(Order $order): bool
    {
        return in_array((string) $order->type, self::TYPES, true)
            && $order->user_id !== null
            && !self::paid($order);
    }

    /**
     * Covered, and not yet in the kitchen: this is the order the rule holds back.
     *
     * A list hands over `$on` (the switch, read once): the till asks for its open tickets every
     * few seconds, and the switch was read from the database again for every ticket on the page.
     */
    public static function waiting(Order $order, ?bool $on = null): bool
    {
        return self::covers($order)
            && $order->fired_at === null
            && $order->kitchen_started_at === null
            && !in_array((string) $order->status, ['in_progress', 'ready', 'cancelled'], true)
            && ($on ?? self::enabled());
    }

    public static function mayOverride(?User $user): bool
    {
        return $user !== null && app(PermissionService::class)->hasPermission($user, self::PERMISSION);
    }

    /**
     * What stops this order going to the kitchen, or null when nothing does.
     *
     * @return array{message: string, code: string, can_override: bool}|null
     */
    public static function refusal(Order $order, ?User $user, ?string $reason): ?array
    {
        if (!self::waiting($order)) {
            return null;
        }
        $may = self::mayOverride($user);
        if ($may && trim((string) $reason) !== '') {
            return null;
        }

        return [
            'message' => $may
                ? 'This order is not paid yet. Send the pay link first, or say why it goes to the kitchen unpaid.'
                : 'This order is not paid yet. Send the pay link first: it goes to the kitchen once it is paid.',
            'code' => self::CODE,
            'can_override' => $may,
        ];
    }

    /** Someone allowed sent it to the kitchen unpaid: kept on the order, in the audit log and told to the owners. */
    public static function overridden(Order $order, ?User $user, string $reason, ?\Illuminate\Http\Request $request = null): void
    {
        $order->forceFill(['unpaid_fire_reason' => mb_substr($reason, 0, 255), 'unpaid_fired_by' => $user?->id])->save();
        app(\App\Services\AuditLogService::class)->log(
            'order.fired_unpaid',
            'Order',
            $order->id,
            [],
            ['reason' => $reason, 'total' => (float) $order->total],
            ['by_user_id' => $user?->id],
            $request,
        );
        $orderId = (int) $order->id;
        \Illuminate\Support\Facades\DB::afterCommit(function () use ($orderId): void {
            try {
                app(\App\Domains\Telegram\Services\TelegramOwnerTools::class)->sentUnpaid($orderId);
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('pay first: alert skipped', ['order_id' => $orderId, 'error' => $e->getMessage()]);
            }
        });
    }

    /** The line a customer reads on the text and the page while their order waits for payment. */
    public static function note(?string $phone = null): string
    {
        return $phone !== null && CustomerSmsText::language($phone) === 'dv'
            ? 'ފައިސާ ދެއްކުމުން އޯޑަރު ކަށަވަރުވާނެ.'
            : 'Your order is confirmed once payment is done.';
    }

    /** The note to add to a text about this order, or '' when it is not waiting for payment. */
    public static function smsNote(Order $order, ?string $phone): string
    {
        return self::waiting($order) ? ' ' . self::note($phone) : '';
    }
}
