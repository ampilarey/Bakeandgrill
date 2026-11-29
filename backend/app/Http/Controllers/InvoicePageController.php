<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Controllers\Api\InvoiceController;
use App\Models\Invoice;
use App\Support\InvoicePagePresenter;
use Barryvdh\DomPDF\Facade\Pdf;

class InvoicePageController extends Controller
{
    public function show(string $token)
    {
        $invoice = $this->loadAndHeal($token);
        $page = InvoicePagePresenter::present($invoice);

        return response()
            ->view('invoice', [
                'invoice' => $invoice,
                'page' => $page,
                // Pay first (owner, 2026-11-29): the page says the order starts once it is paid,
                // and offers the customer a way out while the kitchen has not started.
                'awaitingPayment' => $invoice->order !== null && \App\Domains\Orders\Support\PayFirst::waiting($invoice->order),
                'canCancel' => $invoice->order !== null
                    && !in_array($invoice->status, ['paid', 'void', 'cancelled'], true)
                    && app(\App\Domains\Orders\Services\CustomerOrderCancellationService::class)->cancellableFromInvoice($invoice->order),
                'orderCancelled' => $invoice->order !== null && $invoice->order->status === 'cancelled',
            ])
            ->header('Cache-Control', 'private, max-age=15, must-revalidate');
    }

    /**
     * POST /invoices/{token}/pay — start a card payment for a customer's
     * credit invoice and send them to the gateway. The page's Pay button
     * (InvoicePagePresenter::payCta, kind "credit"). Token-gated like the
     * page itself; the gateway brings them back here.
     */
    public function pay(string $token, \App\Domains\Payments\Services\PaymentService $payments)
    {
        $invoice = $this->loadAndHeal($token);
        if (!\App\Domains\Credit\Services\CreditOnlinePaymentService::isCreditInvoice($invoice) || $invoice->balanceDueLaar() <= 0) {
            return redirect()->route('invoices.show', $token)->with('error', 'This invoice cannot be paid online.');
        }

        try {
            app(\App\Domains\System\Services\ServiceAvailabilityService::class)->assertAvailable('online_payment');
            $result = $payments->initiateBmlInvoicePayment(
                $invoice,
                null,
                null,
                route('bml.return', ['invoiceId' => $invoice->id, 'invoiceToken' => $invoice->token]),
            );
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Credit invoice pay link: gateway unavailable', ['invoice_id' => $invoice->id, 'error' => $e->getMessage()]);

            return redirect()->route('invoices.show', $token)->with('error', 'Online payment is not available right now. Please try again shortly.');
        }

        $url = (string) ($result['payment_url'] ?? '');
        if ($url === '') {
            // Already settled (the gateway reused a confirmed payment), or the
            // gateway answered without a link: never redirect to nothing.
            return redirect()->route('invoices.show', $token)->with(
                ($result['reused'] ?? false) ? 'success' : 'error',
                ($result['reused'] ?? false) ? 'This invoice is already paid.' : 'Online payment is not available right now. Please try again shortly.',
            );
        }

        return redirect()->away($url);
    }

    /**
     * POST /invoices/{token}/cancel — the customer cancels their own order from the bill they were
     * sent, with a reason, while it is unpaid and has not gone to the kitchen (owner, 2026-11-29).
     */
    public function cancel(string $token, \Illuminate\Http\Request $request, \App\Domains\Orders\Services\CustomerOrderCancellationService $cancellations)
    {
        $invoice = $this->loadAndHeal($token);
        $order = $invoice->order;
        $reason = trim((string) $request->input('reason', ''));
        if ($order === null || !$cancellations->cancellableFromInvoice($order)) {
            return redirect()->route('invoices.show', $token)->with('error', 'This order can no longer be cancelled online. Please call us.');
        }
        if (mb_strlen($reason) < 3) {
            return redirect()->route('invoices.show', $token)->with('error', 'Please say why you are cancelling.');
        }
        try {
            $cancellations->cancelFromInvoice($order, $reason, $request);
        } catch (\Symfony\Component\HttpKernel\Exception\HttpException $e) {
            return redirect()->route('invoices.show', $token)->with('error', $e->getMessage());
        }

        return redirect()->route('invoices.show', $token)->with('success', 'Your order is cancelled. Nothing was charged.');
    }

    public function pdf(string $token)
    {
        $invoice = $this->loadAndHeal($token);

        $pdf = Pdf::loadView('invoice-pdf', ['invoice' => $invoice]);

        return $pdf->stream('invoice-' . $invoice->invoice_number . '.pdf');
    }

    /**
     * Heal sale invoices that were paid on the order but never marked paid
     * on the invoice row (pre-sync bug). Credit invoices are left alone.
     */
    private function loadAndHeal(string $token): Invoice
    {
        $with = [
            'items',
            'order.items',
            'order.payments',
            'customer',
            'payments',
            'creditNotes',
            'tradeAllocations.deliveryLine.delivery',
            'tradeAllocations.deliveryLine.item',
        ];

        $invoice = Invoice::with($with)
            ->where('token', $token)
            ->firstOrFail();

        if (
            $invoice->order
            && $invoice->type === 'sale'
            && !in_array($invoice->status, ['paid', 'void', 'cancelled'], true)
            && !$invoice->isOnCreditAccount()
        ) {
            // A card payment the bank took but we never heard about (owner,
            // 2026-10-05): settle it first, then the stale-invoice heal below
            // sees a paid order.
            if (app(\App\Domains\Payments\Services\PendingBmlPaymentHealer::class)->heal($invoice->order)) {
                $invoice->load(['order.items', 'order.payments']);
            }
            $order = $invoice->order;
            $orderLooksPaid = $order->payment_status === 'paid'
                || $order->paid_at !== null
                || in_array($order->status, ['paid', 'completed'], true);
            $hasCollectedPayments = $order->payments->contains(
                fn ($p) => in_array((string) ($p->status ?? ''), ['paid', 'completed', 'confirmed'], true),
            );

            if ($orderLooksPaid || $hasCollectedPayments) {
                app(InvoiceController::class)->syncPaymentStateFromOrder($order);
                $invoice = Invoice::with($with)
                    ->where('token', $token)
                    ->firstOrFail();
            }
        }

        return $invoice;
    }
}
