<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\Orders;

use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Services\CustomerSmsMessageBuilder;
use App\Domains\Notifications\Services\SmsEmailCopier;
use App\Domains\Notifications\Services\SmsService;
use App\Domains\Notifications\Support\SmsNotificationSettings;
use App\Domains\Payments\Actions\SettleOrderPaymentAction;
use App\Domains\Payments\Services\PaymentAllocationService;
use App\Http\Controllers\Api\InvoiceController;
use App\Http\Controllers\Controller;
use App\Http\Requests\StoreOrderPaymentsRequest;
use App\Models\Customer;
use App\Models\Invoice;
use App\Models\Order;
use App\Models\Receipt;
use App\Rules\MaldivesPhone;
use App\Services\AuditLogService;
use App\Services\ShiftAccessService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class OrderPaymentController extends Controller
{
    /**
     * POST /api/orders/{id}/send-pay-link
     *
     * Mints a receipt pay-page URL and SMSes it to the customer. Powers the
     * "Send pay link" button on the POS Open Tickets row.
     *
     * The SMS link opens GET /pay/{token} where the customer reviews the
     * order, agrees to terms, and only then is redirected to BML Connect.
     * (Online orders use the React checkout app instead.)
     *
     * Always uses the live remaining balance so a partial cash payment
     * at the counter shortens the link total — customer pays only the
     * outstanding amount online.
     *
     * No-ops cleanly if:
     *   - order is already paid (returns 422 — cashier sees "already paid")
     *   - customer has no phone
     *
     * BML is only called when the customer taps Pay on the pay page. If BML
     * credentials are missing at that point, they see an error on /pay/{token}.
     */
    public function sendPayLink(Request $request, int $id): JsonResponse
    {
        if (!$request->user()?->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden - staff access only'], 403);
        }

        $request->validate([
            'phone' => ['nullable', 'string', 'max:30', new MaldivesPhone],
        ]);

        $order = Order::with(['customer', 'payments'])->findOrFail($id);

        if ($order->payment_status === 'paid' || $order->status === 'paid') {
            return response()->json(['message' => 'Order is already fully paid.'], 422);
        }

        $rawPhone = $request->input('phone');
        if ($rawPhone !== null && trim((string) $rawPhone) !== '') {
            $phone = MaldivesPhone::normalize((string) $rawPhone);
            $customer = Customer::firstOrCreate(
                ['phone' => $phone],
                ['loyalty_points' => 0, 'tier' => 'bronze'],
            );
            if (!$order->customer_id) {
                $order->update(['customer_id' => $customer->id]);
                $order->setRelation('customer', $customer);
            }
        } else {
            $phone = $order->customer?->reachablePhone();
        }

        if (!$phone) {
            return response()->json(['message' => 'Attach a customer phone before sending a pay link.'], 422);
        }

        // SMS off to save cost: send the link by email instead, when the
        // customer has one (owner, 2026-10-06).
        $smsOn = SmsNotificationSettings::isEnabled(SmsNotificationSettings::POS_SEND_PAY_LINK);
        if (!$smsOn && !app(SmsEmailCopier::class)->canEmail('pos_send_pay_link', $order->customer_id, $phone)) {
            return response()->json(['message' => SmsNotificationSettings::OFF_NO_EMAIL_MESSAGE], 422);
        }

        // Compute remaining balance via the same helper the rest of the
        // payment stack uses (COALESCE-safe for legacy POS payments).
        $paymentService = app(\App\Domains\Payments\Services\PaymentService::class);
        $remainingLaar = $paymentService->getRemainingBalanceLaar($order);

        if ($remainingLaar === 0) {
            return response()->json(['message' => 'Nothing left to charge.'], 422);
        }

        // Mint a receipt token and send the customer to our pay page first —
        // they review the order, agree to terms, then we redirect to BML.
        // (Online ordering uses the React checkout app; POS uses this Blade flow.)
        $receipt = Receipt::ensureForOrder($order);
        $payPageUrl = $receipt->posPayPageUrl();

        $idempotencyKey = 'paylink:' . $order->id . ':' . now()->format('YmdHis');

        try {
            $orderNum = $order->order_number ?? "#{$order->id}";
            $amount = number_format($remainingLaar / 100, 2);
            $rawName = trim((string) ($order->customer?->name ?? ''));
            $firstName = $rawName !== '' ? trim(strtok($rawName, ' ')) : '';
            $greeting = $firstName !== '' ? "Hi {$firstName}!" : 'Hi!';
            $fallback = implode("\n", [
                "{$greeting} Your Bake & Grill bill is ready to pay.",
                "Amount: MVR {$amount}",
                "Order: {$orderNum}",
                "View your order & pay: {$payPageUrl}",
                'Thanks - see you soon!',
            ]);
            $message = app(CustomerSmsMessageBuilder::class)->build(
                CustomerSmsMessageBuilder::SLUG_SEND_PAY_LINK,
                [
                    'greeting' => $greeting,
                    'amount' => $amount,
                    'order_number' => (string) $orderNum,
                    'pay_url' => $payPageUrl,
                ],
                $fallback,
                $phone,
            );
            // Pay first (owner, 2026-11-29): the customer is told the order starts once it is paid.
            $message .= \App\Domains\Orders\Support\PayFirst::smsNote($order, $phone);
            app(SmsService::class)->send(new SmsMessage(
                to: $phone,
                message: $message,
                type: 'pos_send_pay_link',
                customerId: $order->customer_id,
                referenceType: 'order',
                referenceId: (string) $order->id,
                idempotencyKey: 'order:' . $idempotencyKey,
                actingUserId: $request->user()?->id,
                emailOnly: !$smsOn,
            ));
        } catch (\Throwable $e) {
            Log::error('sendPayLink: SMS failed', [
                'order_id' => $order->id,
                'error' => $e->getMessage(),
            ]);

            return response()->json([
                'message' => 'Pay link created but SMS failed. Read it to the customer manually.',
                'pay_page_url' => $payPageUrl,
            ], 502);
        }

        app(AuditLogService::class)->log(
            'order.paylink_sent',
            'Order',
            $order->id,
            [],
            [
                'pay_page_url' => $payPageUrl,
                'amount_laar' => $remainingLaar,
                'sms_to' => $phone,
            ],
            [],
            $request,
        );

        return response()->json([
            'message' => $smsOn ? 'Pay link sent.' : 'Pay link sent by email (SMS is switched off).',
            'sent_by' => $smsOn ? 'sms' : 'email',
            'amount' => $remainingLaar / 100,
            'sent_to' => $phone,
            'pay_page_url' => $payPageUrl,
        ]);
    }

    public function addPayments(StoreOrderPaymentsRequest $request, int $id): JsonResponse
    {
        if (!$request->user()?->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden - staff access only'], 403);
        }

        $validated = $request->validated();
        $printReceipt = !array_key_exists('print_receipt', $validated) || $validated['print_receipt'] === true;
        $allocation = app(PaymentAllocationService::class);
        $collector = $request->user();
        $collectorShift = null;

        if ($allocation->needsCollectorShift($validated['payments'])) {
            $collectorShift = app(ShiftAccessService::class)->requireOpenShift(
                $collector,
                'Open a shift before taking payment.',
            );
        }

        if ($allocation->needsCreditShift($validated['payments'])) {
            $isOwner = $collector->role?->slug === 'owner';
            if ($isOwner) {
                $collectorShift ??= app(ShiftAccessService::class)->findOpenShift($collector);
            } else {
                $creditShift = app(ShiftAccessService::class)->requireOpenShift(
                    $collector,
                    'Open a shift before charging customer credit.',
                );
                $collectorShift = $collectorShift ?? $creditShift;
            }
        }

        if ($allocation->needsDepositShift($validated['payments'])) {
            $isOwner = $collector->role?->slug === 'owner';
            if ($isOwner) {
                $collectorShift ??= app(ShiftAccessService::class)->findOpenShift($collector);
            } else {
                $depositShift = app(ShiftAccessService::class)->requireOpenShift(
                    $collector,
                    'Open a shift before using customer deposit payment.',
                );
                $collectorShift = $collectorShift ?? $depositShift;
            }
        }

        [$order, $paidTotal] = app(SettleOrderPaymentAction::class)->execute(
            $id,
            $validated,
            $collector,
            $collectorShift,
            $request,
            $printReceipt,
        );

        return response()->json([
            'order' => $order->fresh('payments'),
            'paid_total' => $paidTotal,
        ]);
    }

    /**
     * POST /api/orders/{id}/send-bill
     *
     * Cashier wants to surface the bill to the customer before payment.
     *
     * Two modes (single endpoint so we don't fan out to ensure-invoice +
     * send-invoice):
     *   - phone provided  → link the customer (firstOrCreate by phone),
     *                       create the invoice, SMS the public view link.
     *   - phone omitted   → ensure an invoice exists, return the link
     *                       only. Used by the POS "Print bill" button so
     *                       the cashier can pop /invoices/{token} in a
     *                       new tab and print without spamming an SMS.
     *
     * Invoice creation is idempotent (createFromOrderInternal returns the
     * existing row if one was already minted), so calling this multiple
     * times is safe.
     */
    public function sendBill(Request $request, int $id): JsonResponse
    {
        if (!$request->user()?->tokenCan('staff')) {
            return response()->json(['message' => 'Forbidden'], 403);
        }

        $request->validate([
            'phone' => ['nullable', 'string', 'max:30', new MaldivesPhone],
        ]);

        $order = Order::with(['items.item', 'customer'])->findOrFail($id);
        $rawPhone = $request->input('phone');
        $phone = null;
        if ($rawPhone !== null && trim((string) $rawPhone) !== '') {
            $phone = MaldivesPhone::normalize((string) $rawPhone);

            // Phone provided → link the customer if the order isn't already
            // attached to one. We never overwrite an existing customer link
            // (cashier already chose who the order belongs to).
            $customer = Customer::firstOrCreate(
                ['phone' => $phone],
                ['loyalty_points' => 0, 'tier' => 'bronze'],
            );
            if (!$order->customer_id) {
                $order->update(['customer_id' => $customer->id]);
                $order->setRelation('customer', $customer);
            }
        } else {
            // No phone — fall back to the order's existing customer phone
            // if any, so loyalty/SMS log relations stay consistent.
            $phone = $order->customer?->reachablePhone();
        }

        // Repair zeroed order headers from line items, then mint/sync invoice.
        $order = app(\App\Domains\Orders\Services\OrderTotalsCalculator::class)
            ->repairZeroTotalFromItems($order);

        $invoice = app(InvoiceController::class)->createFromOrderInternal($order, $request->user());
        $invoice->loadMissing('items');
        $order->refresh()->loadMissing('items');

        $billTotal = $this->resolveBillTotalMvr($invoice, $order);
        if ($billTotal <= 0) {
            return response()->json([
                'message' => 'Cannot send bill — this order has no chargeable amount. Add items and save the ticket first.',
            ], 422);
        }

        // Persist a non-zero header on the invoice if it was still corrupted.
        if ((float) $invoice->total <= 0) {
            $invoice->update([
                'subtotal' => $billTotal,
                'subtotal_laar' => (int) round($billTotal * 100),
                'total' => $billTotal,
                'total_laar' => (int) round($billTotal * 100),
            ]);
            $invoice->refresh();
        }

        $link = rtrim(config('app.url'), '/') . '/invoices/' . $invoice->token;

        // SMS only fires when the caller explicitly passed a phone — keeps
        // the "Print bill" silent and prevents accidental double-SMS when
        // the cashier prints first and sends later.
        if (!empty($request->input('phone'))) {
            // SMS off to save cost: email the bill instead, when the customer
            // has one (owner, 2026-10-06).
            $smsOn = SmsNotificationSettings::isEnabled(SmsNotificationSettings::POS_SEND_BILL);
            if (!$smsOn && !app(SmsEmailCopier::class)->canEmail('pos_send_bill', $order->customer_id, $phone)) {
                return response()->json(['message' => SmsNotificationSettings::OFF_NO_EMAIL_MESSAGE], 422);
            }

            $fallback = 'Bill #' . $invoice->invoice_number . ' - MVR ' . number_format($billTotal, 2) . '. View: ' . $link;
            $message = app(CustomerSmsMessageBuilder::class)->build(
                CustomerSmsMessageBuilder::SLUG_SEND_BILL,
                [
                    'invoice_number' => (string) $invoice->invoice_number,
                    'total' => number_format($billTotal, 2),
                    'invoice_url' => $link,
                ],
                $fallback,
                $phone,
            );
            $message .= \App\Domains\Orders\Support\PayFirst::smsNote($order, $phone);

            // Debounce only (~45s): cashiers need to resend after edits or
            // a failed delivery. A 24h same-total lock looked like "SMS
            // not received" when they tapped Send Bill again.
            $idempotencyKey = 'invoice:bill:' . $invoice->id
                . ':' . (int) round($billTotal * 100)
                . ':' . intdiv(now()->timestamp, 45);

            $smsLog = app(SmsService::class)->send(new SmsMessage(
                to: $phone,
                message: $message,
                type: 'pos_send_bill',
                referenceType: 'invoice',
                referenceId: (string) $invoice->id,
                idempotencyKey: $idempotencyKey,
                actingUserId: $request->user()?->id,
                emailOnly: !$smsOn,
            ));

            $invoice->update([
                'recipient_phone' => $phone,
                'status' => 'sent',
            ]);

            app(AuditLogService::class)->log('order.bill_sent', 'Order', $order->id, [], [
                'phone' => $phone,
                'invoice_id' => $invoice->id,
                'sms_status' => $smsLog->status,
                'bill_total' => $billTotal,
            ], [], $request);
        }

        return response()->json([
            'order' => $order->fresh('customer'),
            'invoice' => $invoice->fresh('items'),
            'link' => $link,
            'sms_status' => isset($smsLog) ? $smsLog->status : null,
            'sent_by' => isset($smsLog) ? ($smsOn ? 'sms' : 'email') : null,
            'bill_total' => round($billTotal, 2),
        ]);
    }

    /**
     * Resolve the amount that must appear on the bill SMS / public page.
     * Prefer authoritative order/invoice grand totals (post-discount + tax).
     * Line sums are a last-resort floor only — never a higher override.
     */
    private function resolveBillTotalMvr(Invoice $invoice, Order $order): float
    {
        $orderTotal = (float) $order->total;
        if ($orderTotal <= 0) {
            $orderTotal = round(((int) ($order->total_laar ?? 0)) / 100, 2);
        }
        if ($orderTotal > 0) {
            return round($orderTotal, 2);
        }

        $invoiceTotal = (float) $invoice->total;
        if ($invoiceTotal <= 0) {
            $invoiceTotal = round(((int) ($invoice->total_laar ?? 0)) / 100, 2);
        }
        if ($invoiceTotal > 0) {
            return round($invoiceTotal, 2);
        }

        // Last resort: line floor (pre-tax / may omit discounts) so SMS is never 0.
        $lineFloor = max(
            (float) $invoice->items->sum(fn ($i) => (float) $i->total),
            (float) $order->items->sum(function ($i) {
                $line = (float) ($i->total_price ?? 0);
                if ($line <= 0) {
                    $line = (float) ($i->unit_price ?? 0) * (float) ($i->quantity ?? 0);
                }

                return $line;
            }),
        );

        return round(max(0, $lineFloor), 2);
    }

    /** Tenders a correction may move between: the ones with no ledger of their own. */
    public const CORRECTABLE_TENDERS = ['cash', 'card', 'qr', 'digital_wallet', 'bank_transfer'];

    /**
     * POST /orders/{id}/payments/{paymentId}/correct-tender
     *
     * Owner, 2026-10-03: "for a QR payment he selected card, can the admin
     * correct it?" The amount stays; only the method changes, with a reason.
     * Only someone holding payments.correct_tender may do it (the owner
     * first asked for a cashier own-shift path, then: "add this to admin
     * only"). Cash in or out of the picture moves the open shift's expected
     * drawer with it (expected cash is summed from payments by method); a
     * closed shift keeps its counted figures and gets a note instead.
     */
    public function correctTender(Request $request, int $id, int $paymentId): JsonResponse
    {
        $validated = $request->validate([
            'method' => ['required', 'string', 'in:' . implode(',', self::CORRECTABLE_TENDERS)],
            'reason' => ['required', 'string', 'min:3', 'max:200'],
            'reference' => ['nullable', 'string', 'max:100'],
        ]);
        $user = $request->user();

        $order = Order::findOrFail($id);
        $payment = $order->payments()->whereKey($paymentId)->firstOrFail();

        if (!in_array($payment->status, ['paid', 'completed', 'confirmed'], true)) {
            return response()->json(['message' => 'Only a settled payment can be corrected.'], 422);
        }
        if (!in_array($payment->method, self::CORRECTABLE_TENDERS, true)) {
            return response()->json(['message' => 'This payment was taken from a credit account, a deposit or a gift card and has its own ledger; it cannot be re-tendered.'], 422);
        }
        if ($payment->method === $validated['method']) {
            return response()->json(['message' => 'The payment is already recorded as that tender.'], 422);
        }

        $from = $payment->method;
        $payment->forceFill([
            'method' => $validated['method'],
            'original_method' => $payment->original_method ?? $from,
            'tender_corrected_at' => now(),
            'tender_corrected_by' => $user->id,
            'tender_correction_reason' => $validated['reason'],
            'reference_number' => ($validated['reference'] ?? null) !== null && $validated['reference'] !== ''
                ? $validated['reference']
                : $payment->reference_number,
        ])->save();

        // A closed shift was counted against the old tender; say so on it.
        $shift = $payment->shift_id ? \App\Models\Shift::find($payment->shift_id) : null;
        if ($shift !== null && $shift->closed_at !== null && ($from === 'cash' || $validated['method'] === 'cash')) {
            $shift->update(['notes' => trim((string) $shift->notes . sprintf(
                ' [Tender corrected after close: order #%s MVR %s %s → %s by %s]',
                $order->order_number,
                number_format((float) $payment->amount, 2),
                $from,
                $validated['method'],
                $user->name ?? 'staff',
            ))]);
        }

        app(AuditLogService::class)->log(
            'payment.tender_corrected',
            'Payment',
            $payment->id,
            ['method' => $from],
            ['method' => $validated['method'], 'reason' => $validated['reason']],
            ['order_id' => $order->id, 'order_number' => $order->order_number, 'amount' => (float) $payment->amount, 'shift_id' => $payment->shift_id],
            $request,
        );

        return response()->json([
            'message' => sprintf('Tender corrected: %s → %s.', $from, $validated['method']),
            'payment' => $payment->fresh(),
            'order' => $order->fresh('payments'),
        ]);
    }
}
