<?php

declare(strict_types=1);

namespace App\Domains\Finance\Services;

use App\Domains\Auth\Services\ApprovalOtpCoder;
use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Services\SmsService;
use App\Domains\Notifications\Support\AlertAudience;
use App\Models\Order;
use App\Models\Refund;
use App\Models\SmsTemplate;
use App\Models\User;
use App\Rules\MaldivesPhone;
use Illuminate\Support\Facades\Log;

class RefundNotificationService
{
    public function __construct(
        private readonly SmsService $sms,
        private readonly ApprovalOtpCoder $otp,
    ) {}

    /** Phone already stored on the order / linked customer — never a client override. */
    public function resolveOrderContactPhone(Order $order): ?string
    {
        $order->loadMissing('customer');
        $raw = $order->delivery_contact_phone
            ?: ($order->customer?->reachablePhone() ?? null);
        $raw = is_string($raw) ? trim($raw) : '';
        if ($raw === '') {
            return null;
        }

        return MaldivesPhone::normalize($raw);
    }

    /** Prefer the immutable refund_phone snapshot; fall back to order phone for legacy rows. */
    public function resolveRefundPhone(Refund $refund): ?string
    {
        $stored = is_string($refund->refund_phone) ? trim($refund->refund_phone) : '';
        if ($stored !== '') {
            return MaldivesPhone::normalize($stored);
        }
        $order = $refund->order;
        if (!$order) {
            return null;
        }

        return $this->resolveOrderContactPhone($order);
    }

    public function notifyCustomerCompleted(Refund $refund): void
    {
        $order = $refund->order;
        $phone = $this->resolveRefundPhone($refund);
        if (!$order || $phone === null) {
            return;
        }

        $body = $this->renderTemplate('customer_refund_completed', [
            'order_number' => $order->order_number ?? (string) $order->id,
        ], "Bake & Grill: your refund on order {$order->order_number} has been processed.", $phone);

        $this->sms->send(new SmsMessage(
            to: $phone,
            message: $body,
            type: 'customer_refund_completed',
            customerId: $order->customer_id,
            referenceType: 'refund',
            referenceId: (string) $refund->id,
            idempotencyKey: 'refund-completed:' . $refund->id,
        ));
    }

    /** A refund paid out into the customer's wallet (iruali import plan, feature 12). */
    public function notifyCustomerStoreCredit(Refund $refund): void
    {
        $order = $refund->order;
        $phone = $this->resolveRefundPhone($refund);
        if (!$order || $phone === null || !\App\Domains\Notifications\Support\AlertSwitch::isOn('customer_refund_to_wallet')) {
            return;
        }
        $amount = number_format(((int) $refund->external_tender_laar) / 100, 2);
        $body = $this->renderTemplate('customer_refund_to_wallet', [
            'order_number' => $order->order_number ?? (string) $order->id,
            'amount' => $amount,
        ], "Bake & Grill: MVR {$amount} from your refund on order {$order->order_number} is in your wallet. Use it on your next order.", $phone);

        $this->sms->send(new SmsMessage(
            to: $phone,
            message: $body,
            type: 'customer_refund_to_wallet',
            customerId: $order->customer_id,
            referenceType: 'refund',
            referenceId: (string) $refund->id,
            idempotencyKey: 'refund-to-wallet:' . $refund->id,
        ));
    }

    /**
     * Refund audit, 2026-09-25: approved, but part of it is owed by card /
     * online / bank and has not been sent yet.
     */
    public function notifyCustomerOnItsWay(Refund $refund): void
    {
        $order = $refund->order;
        $phone = $this->resolveRefundPhone($refund);
        if (!$order || $phone === null) {
            return;
        }
        $amount = number_format((float) $refund->amount, 2);
        $body = $this->renderTemplate('customer_refund_on_its_way', [
            'order_number' => $order->order_number ?? (string) $order->id,
            'amount' => $amount,
        ], "Bake & Grill: your refund of MVR {$amount} on order {$order->order_number} is approved. The part paid by card or online is being returned to you and we will message you when it is sent.", $phone);

        $this->sms->send(new SmsMessage(
            to: $phone,
            message: $body,
            type: 'customer_refund_on_its_way',
            customerId: $order->customer_id,
            referenceType: 'refund',
            referenceId: (string) $refund->id,
            idempotencyKey: 'refund-on-its-way:' . $refund->id,
        ));
    }

    public function notifyCustomerRejected(Refund $refund): void
    {
        $order = $refund->order;
        $phone = $this->resolveRefundPhone($refund);
        if (!$order || $phone === null) {
            return;
        }
        $body = $this->renderTemplate('customer_refund_rejected', [
            'order_number' => $order->order_number ?? (string) $order->id,
        ], "Bake & Grill: the refund requested on order {$order->order_number} was not approved. Please contact us if you have questions.", $phone);

        $this->sms->send(new SmsMessage(
            to: $phone,
            message: $body,
            type: 'customer_refund_rejected',
            customerId: $order->customer_id,
            referenceType: 'refund',
            referenceId: (string) $refund->id,
            idempotencyKey: 'refund-rejected:' . $refund->id,
        ));
    }

    /**
     * Send customer OTP using the shared ApprovalOtpCoder (same TTL / length as discount approval).
     *
     * @return array{plain: string, ttl_minutes: int}
     */
    public function issueAndSendOtp(Refund $refund): array
    {
        $phone = $this->resolveRefundPhone($refund);
        if ($phone === null) {
            abort(422, 'A phone number is required before a verification code can be sent.');
        }

        $issued = $this->otp->issue();
        $order = $refund->order;
        $orderLabel = $order?->order_number ?? (string) $refund->order_id;

        $refund->forceFill([
            'otp_code_hash' => $issued['hash'],
            'otp_expires_at' => $issued['expires_at'],
            'otp_attempts' => 0,
            'otp_verified_at' => null,
            'otp_owner_override' => false,
            'otp_sent_at' => now(),
        ])->save();

        $fallback = "Bake & Grill: code {$issued['plain']} confirms a refund on order {$orderLabel}. Tell the cashier this code. Expires in {$issued['ttl_minutes']} min.";
        $body = $this->renderTemplate('customer_refund_otp', [
            'code' => $issued['plain'],
            'order_number' => $orderLabel,
            'minutes' => (string) $issued['ttl_minutes'],
        ], $fallback, $phone);

        $log = $this->sms->send(new SmsMessage(
            to: $phone,
            message: $body,
            type: 'customer_refund_otp',
            customerId: $order?->customer_id,
            referenceType: 'refund',
            referenceId: (string) $refund->id,
            idempotencyKey: 'refund-otp:' . $refund->id . ':' . $issued['expires_at']->timestamp,
        ));

        if (!in_array($log->status, ['sent', 'demo', 'queued'], true)) {
            abort(422, 'Could not send the verification SMS. An owner can override if the customer has no local SIM.');
        }

        // Never return the plaintext code to API clients in production paths —
        // tests may inspect SMS mock captures instead.
        return [
            'plain' => $issued['plain'],
            'ttl_minutes' => $issued['ttl_minutes'],
        ];
    }

    /**
     * Whoever "Staff: refund awaiting approval" goes to in Admin →
     * Notifications (by default everyone who can approve refunds), never the
     * person asking. A person without a phone is reached by email or
     * Telegram (AlertAudience, re-audit 2026-10-10).
     */
    public function notifyApprovers(Refund $refund, User $requester): void
    {
        $order = $refund->order;
        $targets = AlertAudience::addresses('staff_refund_requested', ['except' => [(int) $requester->id]]);

        $amount = number_format((float) $refund->amount, 2);
        $orderNumber = $order?->order_number ?? (string) $refund->order_id;
        $phone = $this->resolveRefundPhone($refund) ?? 'unknown';
        $body = $this->renderTemplate('staff_refund_requested', [
            'order_number' => $orderNumber,
            'amount' => $amount,
            'phone' => $phone,
        ], "Refund request on {$orderNumber} for MVR {$amount} (phone {$phone}) needs approval. Open Refunds in admin.");

        foreach ($targets as $to) {
            try {
                $this->sms->send(new SmsMessage(
                    to: $to,
                    message: $body,
                    type: 'staff_refund_requested',
                    referenceType: 'refund',
                    referenceId: (string) $refund->id,
                    idempotencyKey: 'refund-approver:' . $refund->id . ':' . substr(md5($to), 0, 10),
                ));
            } catch (\Throwable $e) {
                Log::warning('RefundNotificationService: approver alert failed', [
                    'refund_id' => $refund->id,
                    'to' => $to,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    /** @param  array<string, string>  $vars */
    private function renderTemplate(string $slug, array $vars, string $fallback, ?string $to = null): string
    {
        $template = SmsTemplate::query()->where('slug', $slug)->first();
        $body = $template?->body ?: $fallback;
        // A customer who keeps Dhivehi gets the Dhivehi wording (feature 3b).
        $body = \App\Domains\Notifications\Support\CustomerSmsText::body($slug, (string) $body, $to);
        foreach ($vars as $key => $value) {
            $body = str_replace('{{' . $key . '}}', $value, $body);
        }

        return $body;
    }
}
