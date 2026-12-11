<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Complaints\Services\ComplaintService;
use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Services\CustomerSmsMessageBuilder;
use App\Domains\Notifications\Services\SmsService;
use App\Domains\Notifications\Support\SmsNotificationSettings;
use App\Http\Controllers\Controller;
use App\Http\Requests\ReceiptFeedbackRequest;
use App\Http\Requests\StoreReceiptRequest;
use App\Mail\ReceiptMail;
use App\Models\Order;
use App\Models\Receipt;
use App\Models\ReceiptFeedback;
use App\Services\AuditLogService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class ReceiptController extends Controller
{
    private const MAX_RESENDS = 3;

    private const RESEND_COOLDOWN_SECONDS = 120;

    /**
     * Ensure a receipt token exists for the order and return the public URL (for staff "Copy link").
     */
    public function linkForOrder(int $orderId): JsonResponse
    {
        $order = Order::findOrFail($orderId);

        $receipt = Receipt::firstOrNew(['order_id' => $order->id]);
        if (!$receipt->exists) {
            $receipt->token = Str::random(48);
        }
        $receipt->customer_id = $order->customer_id;
        if ($phone = $order->customer?->reachablePhone()) {
            $receipt->channel = $receipt->channel ?? 'sms';
            $receipt->recipient = $receipt->recipient ?? $phone;
        } elseif ($email = $order->customer?->email) {
            $receipt->channel = $receipt->channel ?? 'email';
            $receipt->recipient = $receipt->recipient ?? $email;
        }
        $receipt->save();

        return response()->json([
            'link' => $this->receiptLink($receipt),
        ]);
    }

    public function send(StoreReceiptRequest $request, $orderId)
    {
        $order = Order::with(['items.modifiers', 'payments', 'customer'])
            ->findOrFail($orderId);
        $validated = $request->validated();
        $channel = $validated['channel'] ?? 'email';
        $recipient = $validated['recipient'] ?? null;

        if (!$recipient) {
            $recipient = $channel === 'sms'
                ? $order->customer?->reachablePhone()
                : $order->customer?->email;
        }

        if (!$recipient) {
            return response()->json(['message' => 'Recipient not available.'], 422);
        }

        // SMS off to save cost: send the receipt by email instead, when the
        // customer has one (owner, 2026-10-06).
        if ($channel === 'sms' && !SmsNotificationSettings::isEnabled(SmsNotificationSettings::POS_RECEIPT_RESEND)) {
            $email = trim((string) ($order->customer?->email ?? ''));
            if ($email === '' || !\App\Domains\Notifications\Support\SmsTypeRegistry::isEmailEnabled('pos_receipt_resend')) {
                return response()->json(['message' => SmsNotificationSettings::OFF_NO_EMAIL_MESSAGE], 422);
            }
            $channel = 'email';
            $recipient = $email;
        }

        $receipt = Receipt::firstOrNew(['order_id' => $order->id]);
        if (!$receipt->exists) {
            $receipt->token = Str::random(48);
        }

        $receipt->fill([
            'customer_id' => $order->customer_id,
            'channel' => $channel,
            'recipient' => $recipient,
        ]);

        $sent = $this->deliverReceipt($receipt);
        if (!$sent) {
            return response()->json(['message' => 'Failed to send receipt.'], 500);
        }

        app(AuditLogService::class)->log(
            'receipt.sent',
            'Receipt',
            $receipt->id,
            [],
            $receipt->toArray(),
            ['order_id' => $order->id],
            $request,
        );

        return response()->json([
            'receipt' => $receipt->fresh(),
            'link' => $this->receiptLink($receipt),
        ], 201);
    }

    public function show($token)
    {
        $receipt = Receipt::with(['order.items.modifiers', 'order.payments', 'feedback'])
            ->where('token', $token)
            ->firstOrFail();

        // Whitelisted, like OrderTrackingController. This used to return
        // `$receipt->order` whole — and Order sets `protected $hidden = []`,
        // so the customer's receipt page was also handed internal staff
        // `notes`, the `user_id`/`shift_id`/`device_id` of whoever rang it up,
        // and the order's `tracking_token`.
        return response()->json([
            'receipt' => $receipt->toPublicArray(),
            'order' => $this->publicOrderPayload($receipt->order),
            'feedback_count' => $receipt->feedback->count(),
        ]);
    }

    /**
     * The order as the person holding the receipt token may see it: what they
     * bought, what they paid, and how it was settled. Nothing operational.
     *
     * @return array<string, mixed>|null
     */
    private function publicOrderPayload(?Order $order): ?array
    {
        if ($order === null) {
            return null;
        }

        return [
            'id' => $order->id,
            'order_number' => $order->order_number,
            'status' => $order->status,
            'payment_status' => $order->payment_status,
            'type' => $order->type,
            'subtotal' => $order->subtotal,
            'tax_amount' => $order->tax_amount,
            'service_charge_amount' => $order->service_charge_amount,
            'service_charge_label' => $order->service_charge_label,
            'packaging_fee_laar' => $order->packaging_fee_laar,
            'small_order_fee_laar' => $order->small_order_fee_laar,
            'delivery_fee' => $order->delivery_fee,
            'tip_amount' => $order->tip_amount,
            'discount_amount' => $order->discount_amount,
            'total' => $order->total,
            'paid_at' => $order->paid_at,
            'created_at' => $order->created_at,
            'customer_notes' => $order->customer_notes,
            'items' => $order->items->map(fn ($item) => [
                'id' => $item->id,
                'item_name' => $item->item_name,
                'variant_name' => $item->variant_name,
                'packaging_option_name' => $item->packaging_option_name,
                'quantity' => $item->quantity,
                'unit_price' => (float) $item->unit_price,
                'total_price' => (float) $item->total_price,
                'notes' => $item->notes,
                'modifiers' => $item->modifiers->map(fn ($m) => [
                    'name' => $m->modifier_name,
                    'modifier_name' => $m->modifier_name,
                    'modifier_price' => (float) $m->modifier_price,
                ])->values(),
            ])->values(),
            'payments' => $order->payments->map(fn ($p) => [
                'method' => $p->method,
                'amount' => (float) $p->amount,
                'status' => $p->status,
                'processed_at' => $p->processed_at,
            ])->values(),
        ];
    }

    public function feedback(ReceiptFeedbackRequest $request, $token)
    {
        $receipt = Receipt::with('order')->where('token', $token)->firstOrFail();

        if (!$this->orderIsPaidForReceipt($receipt->order)) {
            return response()->json(['message' => 'Feedback is available after payment.'], 403);
        }

        $validated = $request->validated();

        $feedback = ReceiptFeedback::upsertForReceipt(
            $receipt,
            (int) $validated['rating'],
            $validated['comments'] ?? null,
        );

        app(ComplaintService::class)->fromReceiptFeedback($receipt, $feedback);

        app(AuditLogService::class)->log(
            'receipt.feedback',
            'Receipt',
            $receipt->id,
            [],
            ['rating' => $feedback->rating],
            [],
            $request,
        );

        return response()->json(['feedback' => $feedback], 201);
    }

    /**
     * @param bool $isResend Set true only when the caller is acting on
     *                       behalf of an explicit resend request (staff "Resend SMS" button
     *                       or customer "Resend to phone" on the public receipt page).
     *                       The very first delivery (post-payment auto-send) should pass
     *                       false so resend_count starts at 0 — otherwise the cashier's
     *                       initial send burns one of the customer's 3 allowed resends.
     */
    private function deliverReceipt(Receipt $receipt, bool $isResend = false): bool
    {
        $receipt->loadMissing('order.items.modifiers', 'order.payments', 'order.customer', 'customer');

        $recipient = $receipt->resolveRecipient();
        if (!$recipient) {
            return false;
        }

        $channel = $receipt->resolveChannel($recipient);

        if ($channel === 'sms') {
            $body = $this->smsBodyForReceipt($receipt);
            $log = app(SmsService::class)->send(new SmsMessage(
                to: $recipient,
                message: $body,
                type: 'pos_receipt_resend',
                customerId: $receipt->customer_id ?? $receipt->order?->customer_id,
                referenceType: 'receipt',
                referenceId: (string) $receipt->id,
                actingUserId: auth()->id(),
            ));
            $sent = in_array($log->status, ['sent', 'demo'], true);
        } else {
            Mail::to($recipient)->locale(\App\Domains\Notifications\Support\CustomerSmsText::languageFor($receipt->order?->customer?->phone, $recipient))->send(new ReceiptMail($receipt));
            $sent = true;
        }

        if ($sent) {
            $receipt->recipient = $recipient;
            $receipt->channel = $channel;
            $receipt->sent_at = $receipt->sent_at ?? now();
            $receipt->last_sent_at = now();
            // Only count true RESENDS toward the MAX_RESENDS cap. The
            // initial delivery (auto-send after payment) sets sent_at
            // but leaves resend_count at 0, so the customer still gets
            // 3 self-service resends from the public receipt page.
            if ($isResend) {
                $receipt->resend_count = ($receipt->resend_count ?? 0) + 1;
            }
            $receipt->save();
        }

        return $sent;
    }

    private function receiptLink(Receipt $receipt): string
    {
        return rtrim(config('app.url'), '/') . '/receipts/' . $receipt->token;
    }

    private function orderIsPaidForReceipt(?Order $order): bool
    {
        if ($order === null) {
            return false;
        }

        return $order->paid_at !== null
            || in_array($order->status ?? '', ['paid', 'completed', 'delivered', 'refunded'], true);
    }

    private function smsBodyForReceipt(Receipt $receipt): string
    {
        $receipt->loadMissing('order');
        $order = $receipt->order;
        $link = $this->receiptLink($receipt);

        if ($this->orderIsPaidForReceipt($order)) {
            $fallback = 'Thanks for visiting Bake & Grill! View your receipt: ' . $link;

            return app(CustomerSmsMessageBuilder::class)->build(
                CustomerSmsMessageBuilder::SLUG_RECEIPT_RESEND,
                ['receipt_url' => $link],
                $fallback,
                $order?->customer?->phone,
            );
        }

        return 'Invoice for order #' . ($order->order_number ?? $order->id) . ': ' . $link;
    }
}
