import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { MessageSquare, Download, Ban, Banknote, Bike, Car, ChefHat, Copy, Link2, Pause, Play, Receipt, RefreshCw, StickyNote, Undo2, X, Check } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useSse } from '../hooks/useSse';
import {
  fetchOrders, fetchOrder, resumeOrder, holdOrder, sendOrderBill, sendPayLink, cancelOrder,
  addOrderPayments, issueRefund, REFUND_REASON_CATEGORIES, type RefundReasonCategory,
  getReceiptLinkForOrder, sendReceiptForOrder,
  createInvoiceFromOrder, sendInvoiceToCustomer,
  fetchDeliveryDrivers, assignDeliveryDriver,
  fetchPosStaffOptions, fetchDevices,
  type Order, type DeliveryDriver,
  correctOrderTender, CORRECTABLE_TENDERS,
} from '../api';
import { ADMIN_ORDER_PAYMENT_METHODS, paymentMethodLabel } from '../lib/paymentMethods';
import { usePageTitle } from '../hooks/usePageTitle';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { OrderMessagesPanel } from '../components/OrderMessagesPanel';
import { TicketTimeline } from '../components/TicketTimeline';
import {
  Badge, Btn, Card, EmptyState, TableStateBar, PageHeader, PageShell, Select, Spinner, statColor, ConfirmDialog, useConfirmDialog, Modal, TableCard, InlineIcon,
} from '../components/SharedUI';
import { RecordCard, RecordCardList } from '../components/RecordCard';
import { useIsMobile } from '../hooks/useIsMobile';
import { downloadCSV } from '../utils/csvExport';
import { inputFont } from '../utils/cssVars';
import { today, daysAgo } from '../utils/dateHelpers';

const REFUNDABLE_STATUSES = new Set([
  // `pending` = paid online / collect-tomorrow waiting for kitchen — still refundable.
  'pending', 'paid', 'completed', 'delivered', 'partially_refunded', 'ready', 'preparing', 'in_progress',
]);

const STATUS_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'payment_pending', label: 'Awaiting Payment' },
  { value: 'pending', label: 'Pending' },
  { value: 'paid', label: 'Paid' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'preparing', label: 'Preparing' },
  { value: 'held', label: 'On Hold' },
  { value: 'ready', label: 'Ready' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

const TYPE_OPTIONS = [
  { value: '', label: 'All Types' },
  { value: 'dine_in', label: 'Dine In' },
  { value: 'takeaway', label: 'Takeaway' },
  { value: 'online_pickup', label: 'Online Pickup' },
  { value: 'delivery', label: 'Delivery' },
  { value: 'catering', label: 'Catering' },
];

function typeLabel(t: string) {
  const m: Record<string, string> = {
    dine_in: 'Dine In', takeaway: 'Takeaway',
    online_pickup: 'Online Pickup', delivery: 'Delivery',
    preorder: 'Pre-order', catering: 'Catering',
  };
  return m[t] ?? t;
}

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function canQuickAdvanceStatus(status: string, can: (slug?: string) => boolean): boolean {
  if (status === 'held') return can('pos.hold_resume') || can('orders.manage');
  return false;
}

const SEND_BILL_TYPES = new Set(['dine_in', 'takeaway', 'online_pickup', 'delivery']);
const SEND_BILL_STATUSES = new Set(['ready', 'preparing', 'in_progress', 'pending', 'payment_pending', 'held']);

/** Void is blocked server-side once money is recorded — hide the button and steer to refund. */
function orderHasRecordedPayment(order: Order): boolean {
  if (order.paid_at || order.payment_status === 'paid' || order.payment_status === 'partial') {
    return true;
  }
  const payments = order.payments ?? [];
  return payments.some((p) => ['paid', 'completed', 'confirmed'].includes(String(p.status ?? '')));
}

function OrderDrawer({ orderId, onClose, onOrderUpdated }: {
  orderId: number;
  onClose: () => void;
  onOrderUpdated: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState('');
  const [actionErr, setActionErr] = useState('');
  const [toast, setToast] = useState('');
  const [showPayment, setShowPayment] = useState(false);
  const [payRows, setPayRows] = useState([{ method: 'cash', amount: '' }]);
  const [paymentSaving, setPaymentSaving] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [copyLinkBusy, setCopyLinkBusy] = useState(false);
  const [drivers, setDrivers] = useState<DeliveryDriver[]>([]);
  const [driverAssigning, setDriverAssigning] = useState(false);
  const [showRefund, setShowRefund] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundCategory, setRefundCategory] = useState<RefundReasonCategory | ''>('');
  const [refundReason, setRefundReason] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState('');
  const [billPhoneOverride, setBillPhoneOverride] = useState('');
  const [showBillPhone, setShowBillPhone] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const { state: refundDlg, ask: askRefundConfirm, close: closeRefundDlg } = useConfirmDialog();
  const { can } = useCurrentUserPermissions();
  const canManage = can('orders.manage');
  const canHoldResume = can('pos.hold_resume');
  const canSendBill = can('orders.send_sms_bill');
  const canSendPayLink = can('orders.send_payment_link');
  // Owner, 2026-10-03: a QR rung as card can be put right from here.
  const canCorrectTender = can('payments.correct_tender');
  const [tenderFix, setTenderFix] = useState<{ paymentId: number; method: string; reason: string; busy: boolean; err: string } | null>(null);
  const canVoid = can('orders.void');
  const canRecordPayment = can('pos.ring_sales');
  const canReceipts = can('orders.receipts');
  const canInvoice = can('finance.invoices');
  const canRequestRefund = can('orders.refund_request') || can('orders.refund');

  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(''), 3000); };

  const openRefundForm = () => {
    if (!order) return;
    setRefundAmount(parseFloat(String(order.total ?? 0)).toFixed(2));
    setRefundCategory('');
    setRefundReason('');
    setRefundError('');
    setShowRefund(true);
    setShowPayment(false);
  };

  const submitRefund = async () => {
    if (!order || !refundCategory) return;
    const amt = parseFloat(refundAmount);
    setRefundBusy(true); setRefundError(''); setActionErr('');
    try {
      const res = await issueRefund(order.id, {
        amount: amt,
        reason_category: refundCategory,
        reason: refundReason.trim(),
      });
      showToast(
        res.auto_approved
          ? `Refund of MVR ${amt.toFixed(2)} approved.`
          : `Refund of MVR ${amt.toFixed(2)} requested — awaiting approval.`,
      );
      setShowRefund(false);
      setRefundCategory('');
      setRefundReason('');
      reload();
      onOrderUpdated();
    } catch (e) {
      const msg = (e as Error).message;
      setRefundError(msg);
      setActionErr(msg);
      showToast(`Refund failed: ${msg}`);
    } finally {
      setRefundBusy(false);
    }
  };

  const handleRefundClick = () => {
    const amt = parseFloat(refundAmount);
    if (!refundAmount || isNaN(amt) || amt <= 0) {
      setRefundError('Enter a valid refund amount.');
      return;
    }
    if (!refundCategory) {
      setRefundError('Pick a reason category.');
      return;
    }
    if (!refundReason.trim()) {
      setRefundError('Describe the reason.');
      return;
    }
    if (refundCategory === 'other' && refundReason.trim().length < 3) {
      setRefundError('Please describe the reason when category is Other.');
      return;
    }
    setRefundError('');
    askRefundConfirm({
      title: 'Confirm refund request',
      message: `Request MVR ${amt.toFixed(2)} refund for order #${order?.order_number}?\n\nReason: ${refundReason.trim()}\n\nMoney does not leave the drawer until approved. Customer is notified by SMS when a phone is on the order.`,
      confirmLabel: 'Request refund',
      danger: true,
      onConfirm: () => void submitRefund(),
    });
  };

  const handleAssignDriver = async (driverId: number) => {
    if (!order) return;
    setDriverAssigning(true);
    try {
      const { order: updated } = await assignDeliveryDriver(order.id, driverId);
      setOrder(updated);
      onOrderUpdated();
      showToast(`Driver assigned.`);
    } catch (e) {
      setActionErr((e as Error).message);
    } finally {
      setDriverAssigning(false);
    }
  };

  // The number a receipt goes to: the customer's, or one typed here for an order rung up with no
  // customer on it (owner, 2026-11-28: "there is no pdf download option or add contact and send bill").
  const [typedPhone, setTypedPhone] = useState('');
  const phone = typedPhone.trim() || (order?.customer?.phone ?? order?.customer_phone ?? '');

  const handleDownloadPdf = () => {
    if (!order) return;
    // Opened inside the tap, then pointed at the file: a phone blocks a window opened after a wait.
    const tab = window.open('', '_blank');
    setCopyLinkBusy(true); setActionErr('');
    getReceiptLinkForOrder(order.id)
      .then(({ link }) => {
        const pdf = `${link.replace(/\/+$/, '')}/pdf`;
        if (tab) tab.location.href = pdf; else window.location.href = pdf;
      })
      .catch((e) => { tab?.close(); setActionErr((e as Error).message); })
      .finally(() => setCopyLinkBusy(false));
  };

  const handleCopyReceiptLink = async () => {
    if (!order) return;
    setCopyLinkBusy(true); setActionErr('');
    try {
      const { link } = await getReceiptLinkForOrder(order.id);
      await navigator.clipboard.writeText(link);
      showToast('Link copied to clipboard.');
    } catch (e) {
      setActionErr((e as Error).message);
    } finally {
      setCopyLinkBusy(false);
    }
  };

  const handleSendInvoiceSms = async () => {
    if (!order || !phone) { setActionErr('Customer phone is required.'); return; }
    setReceiptBusy(true); setActionErr('');
    try {
      // Create (or retrieve) the invoice for this order, then SMS it to the customer.
      const { invoice } = await createInvoiceFromOrder(order.id);
      await sendInvoiceToCustomer(invoice.id, phone);
      showToast(`Invoice sent to ${phone}.`);
      reload();
    } catch (e) {
      setActionErr((e as Error).message);
    } finally {
      setReceiptBusy(false);
    }
  };

  const handleSendReceiptSms = async () => {
    if (!order || !phone) { setActionErr('Customer phone is required.'); return; }
    setReceiptBusy(true); setActionErr('');
    try {
      await sendReceiptForOrder(order.id, { recipient: phone, channel: 'sms' });
      showToast(`Receipt link sent to ${phone}.`);
      reload();
    } catch (e) {
      setActionErr((e as Error).message);
    } finally {
      setReceiptBusy(false);
    }
  };

  const reload = () => {
    const controller = new AbortController();
    fetchOrder(orderId, controller.signal)
      .then((r) => { setOrder(r.order); setLoading(false); setActionErr(''); })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          setLoading(false);
          setActionErr((err as Error).message || 'Failed to load order.');
        }
      });
    return () => controller.abort();
  };

  useEffect(() => {
    fetchDeliveryDrivers().then((r) => setDrivers(r.drivers ?? [])).catch(() => {/* non-critical */});
  }, []);

  useEffect(() => {
    setLoading(true);
    return reload();
  }, [orderId]);

  const doAction = async (key: string, fn: () => Promise<unknown>, label: string): Promise<boolean> => {
    setActing(key); setActionErr('');
    try {
      await fn();
      showToast(`${label} done.`);
      reload();
      onOrderUpdated();
      return true;
    } catch (e) {
      // Surface failures as a toast in addition to the inline error
      // banner — the inline banner sits below the buttons and is easy
      // to miss when the drawer is scrolled, so cashiers were
      // re-clicking actions thinking nothing happened.
      const msg = (e as Error).message;
      setActionErr(msg);
      showToast(`${label} failed: ${msg}`);
      return false;
    }
    finally { setActing(''); }
  };

  const handleAddPayment = async () => {
    if (!order) return;
    const payments = payRows
      .filter((r) => r.amount.trim())
      .map((r) => ({ method: r.method, amount: parseFloat(r.amount) }))
      .filter((r) => !isNaN(r.amount) && r.amount > 0);
    if (payments.length === 0) { setActionErr('Enter at least one payment amount.'); return; }
    setPaymentSaving(true); setActionErr('');
    try {
      await addOrderPayments(order.id, { payments });
      showToast('Payment recorded.');
      setShowPayment(false);
      setPayRows([{ method: 'cash', amount: '' }]);
      reload();
      onOrderUpdated();
    } catch (e) {
      const msg = (e as Error).message;
      setActionErr(msg);
      showToast(`Payment failed: ${msg}`);
    }
    finally { setPaymentSaving(false); }
  };

  return (
    <>
    <Modal
      title={order ? `#${order.order_number}` : 'Order Details'}
      onClose={onClose}
      maxWidth={420}
    >
        {toast && (
          <div style={{ background: 'var(--color-success-bg)', color: 'var(--color-success-strong)', padding: '8px 12px', borderRadius: 8, marginBottom: 12, fontSize: 13 }}>{toast}</div>
        )}
        {actionErr && (
          <div style={{ background: 'var(--color-danger-bg)', color: 'var(--color-danger-strong)', padding: '8px 12px', borderRadius: 8, marginBottom: 12, fontSize: 13 }}>{actionErr}</div>
        )}

        {loading && <Spinner />}
        {!loading && !order && <EmptyState message="Order not found." />}
        {order && (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
              <Badge label={order.status} color={statColor(order.status)} />
              <Badge label={typeLabel(order.type)} color="brown" />
            </div>

            {/* Action buttons */}
            {(canManage || canHoldResume || canSendBill || canSendPayLink || canRecordPayment || canRequestRefund || canVoid) && (
            // An even grid: wrapped buttons of every width made a ragged stack on a phone.
            <div className="order-drawer-actions" style={{ marginBottom: 20 }}>
              {canHoldResume && order.status === 'held' && (
                <Btn small onClick={() => doAction('resume', () => resumeOrder(order.id), 'Order resumed')}>
                  {acting === 'resume' ? '…' : <><InlineIcon icon={Play} />Resume Order</>}
                </Btn>
              )}
              {canHoldResume && ['pending', 'payment_pending', 'in_progress', 'preparing', 'ready'].includes(order.status) && (
                <Btn small variant="secondary" onClick={() => doAction('hold', () => holdOrder(order.id), 'Order held')}>
                  {acting === 'hold' ? '…' : <><InlineIcon icon={Pause} />Hold</>}
                </Btn>
              )}
              {canSendPayLink
                && !['cancelled', 'refunded', 'completed', 'paid'].includes(order.status)
                && (order.payment_status === 'unpaid' || order.payment_status === 'partial' || !order.paid_at)
                && !!(order.customer?.phone ?? order.customer_phone) && (
                <Btn
                  small
                  variant="secondary"
                  onClick={() => doAction('paylink', async () => {
                    const res = await sendPayLink(order.id);
                    showToast(`Pay link sent to ${res.sent_to} for MVR ${Number(res.amount).toFixed(2)}.`);
                  }, 'Pay link')}
                >
                  {acting === 'paylink' ? '…' : <><InlineIcon icon={Link2} />Send Pay Link</>}
                </Btn>
              )}
              {canVoid
                && !['cancelled', 'refunded', 'completed', 'paid', 'partially_refunded'].includes(order.status)
                && !orderHasRecordedPayment(order) && (
                <Btn small variant="danger" onClick={() => { setShowCancel(true); setCancelReason(''); setActionErr(''); }}>
                  <InlineIcon icon={Ban} />Void / Cancel
                </Btn>
              )}
              {canVoid
                && !['cancelled', 'refunded', 'completed'].includes(order.status)
                && orderHasRecordedPayment(order)
                && !(canRequestRefund
                  && (order.paid_at || order.payment_status === 'paid' || order.payment_status === 'partial' || REFUNDABLE_STATUSES.has(order.status))) && (
                <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)', gridColumn: '1 / -1' }}>
                  Payment recorded — use Request Refund instead of void.
                </p>
              )}
              {canSendBill && SEND_BILL_TYPES.has(order.type) && SEND_BILL_STATUSES.has(order.status) && (
                <Btn
                  small
                  variant="secondary"
                  onClick={() => {
                    const attached = (order.customer?.phone ?? order.customer_phone ?? '').trim();
                    const override = billPhoneOverride.trim();
                    const phone = override || attached;
                    if (!phone) {
                      setShowBillPhone(true);
                      setActionErr('Enter a Maldives mobile number to send the bill SMS.');
                      showToast('Send Bill needs a phone number.');
                      return;
                    }
                    void (async () => {
                      setActing('bill');
                      setActionErr('');
                      try {
                        const res = await sendOrderBill(order.id, phone);
                        const sms = res.sms_status;
                        if (sms === 'sent' || sms === 'demo') {
                          showToast(`Bill SMS ${sms === 'demo' ? '(demo) ' : ''}sent to ${phone}.`);
                          setShowBillPhone(false);
                          setBillPhoneOverride('');
                        } else if (sms === 'failed') {
                          throw new Error(`Invoice ready but SMS failed for ${phone}.`);
                        } else if (!sms) {
                          throw new Error('Invoice created but SMS was not sent. Check phone and try again.');
                        } else {
                          showToast(`Bill SMS status: ${sms}.`);
                        }
                        reload();
                        onOrderUpdated();
                      } catch (e) {
                        const msg = (e as Error).message;
                        setActionErr(msg);
                        setShowBillPhone(true);
                        showToast(`Send Bill failed: ${msg}`);
                      } finally {
                        setActing('');
                      }
                    })();
                  }}
                >
                  {acting === 'bill' ? '…' : <><InlineIcon icon={Receipt} />Send Bill</>}
                </Btn>
              )}
              {canSendBill && SEND_BILL_TYPES.has(order.type) && SEND_BILL_STATUSES.has(order.status) && (showBillPhone || !(order.customer?.phone ?? order.customer_phone)) && (
                <input
                  type="tel"
                  value={billPhoneOverride}
                  onChange={(e) => setBillPhoneOverride(e.target.value)}
                  placeholder="7XXXXXX or +9607XXXXXX"
                  aria-label="Bill SMS phone"
                  style={inputFont({
                    gridColumn: '1 / -1', padding: '6px 10px',
                    borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13,
                  })}
                />
              )}
              {canRecordPayment && !['paid', 'completed', 'cancelled'].includes(order.status) && (
                <Btn small variant="secondary" onClick={() => { setShowPayment(true); setShowRefund(false); setPayRows([{ method: 'cash', amount: String(parseFloat(String(order.total ?? 0)).toFixed(2)) }]); }}>
                  <InlineIcon icon={Banknote} />Record Payment
                </Btn>
              )}
              {canRequestRefund
                && !['cancelled', 'refunded'].includes(order.status)
                && (order.paid_at || order.payment_status === 'paid' || order.payment_status === 'partial' || REFUNDABLE_STATUSES.has(order.status)) && (
                <Btn small variant="danger" onClick={openRefundForm}>
                  <InlineIcon icon={Undo2} />Request Refund
                </Btn>
              )}
            </div>
            )}

            {(order.payments ?? []).length > 0 && (
              <div data-testid="order-payments" style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 10, padding: 12, marginBottom: 16 }}>
                <p style={{ margin: '0 0 6px', fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Paid by</p>
                {(order.payments ?? []).map((p, i) => {
                  const settled = ['paid', 'completed', 'confirmed'].includes(String(p.status ?? ''));
                  const fixable = canCorrectTender && settled && p.id != null && CORRECTABLE_TENDERS.some((t) => t.value === p.method);
                  const label = CORRECTABLE_TENDERS.find((t) => t.value === p.method)?.label ?? String(p.method ?? '').replace(/_/g, ' ');
                  // A const so the narrowing survives into the button handlers below.
                  const fix = tenderFix && tenderFix.paymentId === p.id ? tenderFix : null;
                  return (
                    <div key={p.id ?? i} style={{ padding: '4px 0', borderTop: i > 0 ? '1px solid var(--color-border-light)' : 'none' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <span>
                          <strong>{label}</strong>
                          {!settled && <span style={{ color: 'var(--color-text-muted)' }}> · {String(p.status ?? '')}</span>}
                          {p.original_method && p.original_method !== p.method && (
                            <span style={{ display: 'block', fontSize: 11, color: 'var(--color-warning-strong)' }}>
                              Corrected from {p.original_method.replace(/_/g, ' ')}{p.tender_correction_reason ? ` — ${p.tender_correction_reason}` : ''}
                            </span>
                          )}
                        </span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <span>MVR {Number(p.amount ?? 0).toFixed(2)}</span>
                          {fixable && !fix && (
                            <Btn small variant="secondary" onClick={() => setTenderFix({ paymentId: p.id!, method: '', reason: '', busy: false, err: '' })}>
                              Correct tender
                            </Btn>
                          )}
                        </span>
                      </div>
                      {fix && (
                        <div data-testid={`tender-fix-${p.id}`} style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div style={{ fontSize: 12, color: 'var(--color-text-secondary)' }}>
                            Change how MVR {Number(p.amount ?? 0).toFixed(2)} was paid. The amount stays the same; the drawer and the tender report follow.
                          </div>
                          <select
                            value={fix.method}
                            onChange={(e) => setTenderFix((f) => f && { ...f, method: e.target.value })}
                            aria-label="Correct tender to"
                            style={inputFont({ border: '1px solid var(--color-border)', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', minHeight: 40 })}
                          >
                            <option value="">Paid by…</option>
                            {CORRECTABLE_TENDERS.filter((t) => t.value !== p.method).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                          </select>
                          <input
                            value={fix.reason}
                            onChange={(e) => setTenderFix((f) => f && { ...f, reason: e.target.value })}
                            placeholder="Why (e.g. customer paid by QR, cashier tapped card)"
                            aria-label="Reason for the tender correction"
                            maxLength={200}
                            style={inputFont({ border: '1px solid var(--color-border)', borderRadius: 8, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', minHeight: 40 })}
                          />
                          {fix.err && <div style={{ fontSize: 12, color: 'var(--color-danger-strong)' }}>{fix.err}</div>}
                          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                            <Btn small variant="ghost" onClick={() => setTenderFix(null)} disabled={fix.busy}>Cancel</Btn>
                            <Btn
                              small
                              disabled={fix.busy}
                              onClick={async () => {
                                if (!fix.method) { setTenderFix((f) => f && { ...f, err: 'Pick the right tender.' }); return; }
                                if (fix.reason.trim().length < 3) { setTenderFix((f) => f && { ...f, err: 'Say why, in a few words.' }); return; }
                                setTenderFix((f) => f && { ...f, busy: true, err: '' });
                                try {
                                  const res = await correctOrderTender(order.id, fix.paymentId, { method: fix.method, reason: fix.reason.trim() });
                                  showToast(res.message);
                                  setTenderFix(null);
                                  reload();
                                  onOrderUpdated();
                                } catch (e) {
                                  setTenderFix((f) => f && { ...f, busy: false, err: (e as Error).message });
                                }
                              }}
                            >
                              {fix.busy ? 'Saving…' : 'Correct tender'}
                            </Btn>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {showCancel && (
              <div style={{ background: 'var(--color-danger-bg)', border: '1px solid var(--color-danger)', borderRadius: 10, padding: 12, marginBottom: 16 }}>
                <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: 'var(--color-danger-strong)' }}>Void / cancel this order</p>
                <input
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Reason (required)"
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--color-danger)', marginBottom: 8, boxSizing: 'border-box' }}
                />
                <div style={{ display: 'flex', gap: 8 }}>
                  <Btn
                    small
                    variant="danger"
                    disabled={acting === 'cancel'}
                    onClick={() => {
                      const reason = cancelReason.trim();
                      if (!reason) {
                        setActionErr('A cancel reason is required.');
                        return;
                      }
                      void doAction('cancel', () => cancelOrder(order.id, reason), 'Order cancelled').then((ok) => {
                        if (ok) {
                          setShowCancel(false);
                          setCancelReason('');
                        }
                      });
                    }}
                  >
                    {acting === 'cancel' ? '…' : 'Confirm cancel'}
                  </Btn>
                  <Btn small variant="secondary" onClick={() => setShowCancel(false)}>Back</Btn>
                </div>
              </div>
            )}

            {order.status !== 'cancelled' && (canReceipts || canInvoice) && (
              <div className="order-drawer-actions" data-testid="order-receipt-actions" style={{ marginBottom: 16, gridTemplateColumns: '1fr' }}>
                {canReceipts && (
                <Btn small variant="secondary" disabled={copyLinkBusy} onClick={handleDownloadPdf}>
                  <InlineIcon icon={Download} />Download PDF
                </Btn>
                )}
                {canReceipts && (
                <Btn
                  small
                  variant="secondary"
                  disabled={copyLinkBusy}
                  onClick={() => void handleCopyReceiptLink()}
                >
                  {copyLinkBusy ? '…' : <><InlineIcon icon={Copy} />Copy invoice / receipt link</>}
                </Btn>
                )}
                <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                  {order.customer?.phone ?? order.customer_phone ? 'Send to another number (optional)' : 'Send to this number'}
                  <input
                    type="tel"
                    value={typedPhone}
                    onChange={(e) => setTypedPhone(e.target.value)}
                    placeholder={(order.customer?.phone ?? order.customer_phone) || '7XXXXXX'}
                    aria-label="Receipt phone"
                    data-testid="order-receipt-phone"
                    style={inputFont({ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)' })}
                  />
                </label>
                {canReceipts && ['paid', 'completed', 'refunded', 'delivered'].includes(order.status) ? (
                  <Btn small variant="secondary" disabled={receiptBusy || !phone} onClick={() => void handleSendReceiptSms()}>
                    {receiptBusy ? '…' : <><InlineIcon icon={MessageSquare} />Send receipt SMS</>}
                  </Btn>
                ) : canInvoice ? (
                  <Btn small variant="secondary" disabled={receiptBusy || !phone} onClick={() => void handleSendInvoiceSms()}>
                    {receiptBusy ? '…' : <><InlineIcon icon={MessageSquare} />Send invoice SMS</>}
                  </Btn>
                ) : null}
              </div>
            )}

            <div style={{ background: 'var(--color-bg)', borderRadius: 10, padding: '14px 16px', marginBottom: 16 }}>
              <Row label="Order #" value={order.order_number} />
              <Row label="Type" value={typeLabel(order.type)} />
              <Row label="Time" value={new Date(order.created_at).toLocaleString('en-MV', { timeZone: 'Indian/Maldives' })} />
              {order.table_number && <Row label="Table" value={order.table_number} />}
              {(order.customer?.name ?? order.customer_name) && (
                <Row
                  label="Customer"
                  value={order.customer?.id ? (
                    <Link to={`/customers?customer=${order.customer.id}`} style={{ color: 'var(--color-primary)', textDecoration: 'none' }}>
                      {order.customer.name ?? order.customer_name}
                    </Link>
                  ) : (order.customer?.name ?? order.customer_name)!}
                />
              )}
              {(order.customer?.phone ?? order.customer_phone) && (
                <Row
                  label="Phone"
                  value={(order.customer_unverified_phone ?? order.customer?.phone ?? order.customer_phone)! + (order.customer_phone_unverified ? ' · not verified (typed at guest checkout)' : '')}
                />
              )}
              {order.paid_at && <Row label="Paid at" value={new Date(order.paid_at).toLocaleString()} />}
              {order.user?.name && (
                <Row
                  label="Cashier"
                  value={order.user.id ? (
                    <Link to={`/staff?staff=${order.user.id}`} style={{ color: 'var(--color-primary)', textDecoration: 'none' }}>
                      {order.user.name}
                    </Link>
                  ) : order.user.name}
                />
              )}
              {order.device?.name && <Row label="Station" value={order.device.name} />}
              {order.shift?.id && (
                <Row
                  label="Shift"
                  value={
                    <Link to={`/shifts?shift=${order.shift.id}`} style={{ color: 'var(--color-primary)', textDecoration: 'none' }}>
                      #{order.shift.id}
                    </Link>
                  }
                />
              )}
            </div>

            <TicketTimeline timeline={order.timeline} />

            {order.type === 'delivery' && order.delivery_address_line1 && (
              <div style={{ background: 'var(--color-tone-rust-bg)', borderRadius: 10, padding: '14px 16px', marginBottom: 16 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-tone-rust-text)', marginBottom: 8 }}>Delivery Address</p>
                <p style={{ fontSize: 14 }}>{order.delivery_address_line1}</p>
                {order.delivery_island && <p style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{order.delivery_island}</p>}
                {order.delivery_contact_name && (
                  <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginTop: 4 }}>
                    {order.delivery_contact_name} · {order.delivery_contact_phone}
                  </p>
                )}
              </div>
            )}

            {order.type === 'delivery' && canManage && (
              <div style={{ marginBottom: 16 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                  <InlineIcon icon={Car} />Driver
                  {order.driver && <span style={{ marginLeft: 8, fontWeight: 400, fontSize: 12, color: 'var(--color-success-strong)' }}><InlineIcon icon={Check} size={12} />{order.driver.name}</span>}
                </p>
                {drivers.length > 0 ? (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <select
                      defaultValue={order.driver?.id ?? ''}
                      onChange={(e) => { if (e.target.value) void handleAssignDriver(Number(e.target.value)); }}
                      disabled={driverAssigning}
                      style={inputFont({ flex: 1, padding: '7px 10px', borderRadius: 8, border: '1.5px solid var(--color-border)', fontSize: 13, fontFamily: 'inherit', background: 'var(--color-bg)', color: 'var(--color-text)', cursor: 'pointer' })}
                    >
                      <option value="">— select driver —</option>
                      {drivers.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}{d.phone ? ` (${d.phone})` : ''}</option>
                      ))}
                    </select>
                    {driverAssigning && <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Assigning…</span>}
                  </div>
                ) : (
                  <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>No drivers registered.</p>
                )}
              </div>
            )}

            {order.items && order.items.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <p style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8 }}>Items</p>
                {order.items.map((item) => (
                  <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, paddingBottom: 6, marginBottom: 6, borderBottom: '1px solid var(--color-border-light)' }}>
                    <span>{item.quantity}× {item.item_name}{item.variant_name ? ` – ${item.variant_name}` : ''}</span>
                    <span style={{ color: 'var(--color-primary)', fontWeight: 600 }}>MVR {parseFloat(String(item.total_price ?? 0)).toFixed(2)}</span>
                  </div>
                ))}
                {(Number(order.subtotal ?? 0) > 0 || Number(order.service_charge_amount ?? 0) > 0 || Number(order.tax_amount ?? 0) > 0 || Number(order.discount_amount ?? 0) > 0) && (
                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--color-border-light)', fontSize: 13, color: 'var(--color-text-secondary)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {Number(order.subtotal ?? 0) > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Subtotal</span>
                        <span>MVR {parseFloat(String(order.subtotal ?? 0)).toFixed(2)}</span>
                      </div>
                    )}
                    {Number(order.discount_amount ?? 0) > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Discount</span>
                        <span>− MVR {parseFloat(String(order.discount_amount ?? 0)).toFixed(2)}</span>
                      </div>
                    )}
                    {Number(order.service_charge_amount ?? 0) > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>{order.service_charge_label ?? 'Service charge'}</span>
                        <span>MVR {parseFloat(String(order.service_charge_amount ?? 0)).toFixed(2)}</span>
                      </div>
                    )}
                    {Number(order.tax_amount ?? 0) > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>GST</span>
                        <span>MVR {parseFloat(String(order.tax_amount ?? 0)).toFixed(2)}</span>
                      </div>
                    )}
                    {Number(order.delivery_fee ?? 0) > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Delivery</span>
                        <span>MVR {parseFloat(String(order.delivery_fee ?? 0)).toFixed(2)}</span>
                      </div>
                    )}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: 16, paddingTop: 8 }}>
                  <span>Total</span>
                  <span>MVR {parseFloat(String(order.total ?? 0)).toFixed(2)}</span>
                </div>
              </div>
            )}

            {showRefund && (
              <div style={{ background: 'var(--color-danger-bg)', border: '1px solid color-mix(in srgb, var(--color-danger) 35%, transparent)', borderRadius: 12, padding: 16, marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-danger-strong)', marginBottom: 12 }}>Request Refund</div>
                {refundError && (
                  <p style={{ color: 'var(--color-danger-strong)', fontSize: 12, marginBottom: 10 }}>{refundError}</p>
                )}
                <label style={{ display: 'block', marginBottom: 10 }}>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 4 }}>Amount (MVR) *</span>
                  <input
                    type="number" min="0.01" step="0.01"
                    value={refundAmount}
                    onChange={(e) => setRefundAmount(e.target.value)}
                    style={inputFont({ width: '100%', height: 36, padding: '0 10px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box' })}
                  />
                </label>
                <label style={{ display: 'block', marginBottom: 10 }}>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 4 }}>Category *</span>
                  <select
                    value={refundCategory}
                    onChange={(e) => setRefundCategory(e.target.value as RefundReasonCategory | '')}
                    style={inputFont({ width: '100%', height: 36, padding: '0 10px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', boxSizing: 'border-box' })}
                  >
                    <option value="">Select…</option>
                    {REFUND_REASON_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>{c.label}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'block', marginBottom: 12 }}>
                  <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 4 }}>Details *</span>
                  <textarea
                    rows={3}
                    placeholder="Describe what happened…"
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    style={inputFont({ width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box' })}
                  />
                </label>
                <p style={{ fontSize: 11, color: 'var(--color-text-muted)', margin: '0 0 12px' }}>
                  Requires an open shift. Approval needed before money moves. SMS goes to the phone on this order.
                </p>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <Btn small variant="ghost" onClick={() => { setShowRefund(false); setRefundError(''); }}>Cancel</Btn>
                  <Btn small variant="danger" disabled={refundBusy} onClick={handleRefundClick}>
                    {refundBusy ? '…' : 'Request Refund'}
                  </Btn>
                </div>
              </div>
            )}

            {showPayment && (
              <div style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 16, marginBottom: 12 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-text)', marginBottom: 12 }}>Record Payment</div>
                {payRows.map((row, i) => (
                  <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                    <select
                      value={row.method}
                      onChange={(e) => setPayRows((rs) => rs.map((r, j) => j === i ? { ...r, method: e.target.value } : r))}
                      style={inputFont({ height: 34, padding: '0 8px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 12, fontFamily: 'inherit', background: 'var(--color-surface)', flex: '0 0 110px' })}
                    >
                      {ADMIN_ORDER_PAYMENT_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                    <input
                      type="number" min="0" step="0.01"
                      placeholder="0.00"
                      value={row.amount}
                      onChange={(e) => setPayRows((rs) => rs.map((r, j) => j === i ? { ...r, amount: e.target.value } : r))}
                      style={inputFont({ flex: 1, height: 34, padding: '0 8px', border: '1.5px solid var(--color-border)', borderRadius: 8, fontSize: 13, fontFamily: 'inherit' })}
                    />
                    {payRows.length > 1 && (
                      <button onClick={() => setPayRows((rs) => rs.filter((_, j) => j !== i))}
                        aria-label="Remove this payment line" style={{ background: 'none', border: 'none', fontSize: 16, color: 'var(--color-text-muted)', cursor: 'pointer', padding: '0 4px', display: 'inline-flex', alignItems: 'center' }}><X size={16} aria-hidden /></button>
                    )}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <button
                    onClick={() => setPayRows((rs) => [...rs, { method: 'cash', amount: '' }])}
                    style={{ fontSize: 12, color: 'var(--color-primary)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600, padding: 0 }}
                  >
                    + Split payment
                  </button>
                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                    <button onClick={() => { setShowPayment(false); setPayRows([{ method: 'cash', amount: '' }]); }}
                      style={{ fontSize: 12, color: 'var(--color-text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>Cancel</button>
                    <button
                      onClick={() => void handleAddPayment()}
                      disabled={paymentSaving}
                      style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: 'var(--color-primary)', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', opacity: paymentSaving ? 0.6 : 1 }}
                    >
                      {paymentSaving ? '…' : 'Confirm'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {order.notes && (
              <div style={{ background: 'var(--color-warning-bg)', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: 'var(--color-warning-strong)' }}>
                <InlineIcon icon={StickyNote} />{order.notes}
              </div>
            )}
            <OrderMessagesPanel orderId={order.id} />
          </>
        )}
    </Modal>
    <ConfirmDialog state={refundDlg} close={closeRefundDlg} />
    </>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
      <span style={{ color: 'var(--color-text-muted)' }}>{label}</span>
      <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>{value}</span>
    </div>
  );
}

/** Marks a delivery beside its number; was a scooter emoji. */
function DeliveryMark() {
  return (
    <span title="Delivery" aria-label="Delivery" style={{ marginLeft: 6, color: 'var(--color-primary)', display: 'inline-flex', verticalAlign: '-0.1em' }}>
      <Bike size={14} aria-hidden />
    </span>
  );
}

type SortKey = 'order_number' | 'total' | 'created_at';
type SortDir = 'asc' | 'desc';

/*
 * The chips that tell a manager whether an order needs chasing. Shared because
 * the phone card and the desktop row have to agree — layout audit L-01 split
 * this view in two, and a signal that shows on one and not the other is worse
 * than no signal at all.
 */
/** How the order was paid, from its paid tenders: "Cash", "Card + Cash"; '—' while unpaid. */
function paidByLabel(o: Order): string {
  const methods = (o.payments ?? [])
    .filter((p) => ['paid', 'completed', 'confirmed'].includes(String(p.status ?? '')))
    .map((p) => paymentMethodLabel(p.method));
  return methods.length ? [...new Set(methods)].join(' + ') : '—';
}

function OrderFlags({ o }: { o: Order }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
    {/* Pickup phone-call workflow surface:
        COOKING — kitchen has the chit (fired_at set)
                     AND status is still active. Hidden
                     once paid or completed (no chasing
                     needed) and on held tickets (kitchen
                     hasn't seen it).
        UNPAID    — payment_status != paid AND order is
                     still active. The most chase-worthy
                     signal for the manager. */}
    {o.fired_at && ['pending', 'in_progress', 'preparing', 'ready'].includes(o.status) && (
      <span
        title="Kitchen is cooking this"
        style={{
          fontSize: 10, fontWeight: 800, letterSpacing: 0.4,
          color: 'var(--color-tone-rust-text)', background: 'var(--color-tone-rust-bg)',
          padding: '2px 5px', borderRadius: 4,
          border: '1px solid var(--color-tone-rust-border)',
          display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap',
        }}
      >
        <InlineIcon icon={ChefHat} size={11} gap={3} />COOKING
      </span>
    )}
    {(o.payment_status === 'unpaid' || o.payment_status === 'partial') &&
      !['cancelled', 'refunded', 'completed', 'paid'].includes(o.status) && (
      <span
        title={o.payment_status === 'partial' ? 'Partially paid' : 'Not paid yet'}
        style={{
          fontSize: 10, fontWeight: 800, letterSpacing: 0.4,
          color: 'var(--color-danger-strong)', background: 'var(--color-danger-bg)',
          padding: '2px 5px', borderRadius: 4,
          border: '1px solid color-mix(in srgb, var(--color-danger) 35%, transparent)',
        }}
      >
        {o.payment_status === 'partial' ? 'PARTIAL' : 'UNPAID'}
      </span>
    )}
    {(o as { payment_settlement?: { paid_on_credit?: boolean; short_label?: string } }).payment_settlement?.paid_on_credit && (
      <span
        title="Charged to customer credit account"
        style={{
          fontSize: 10, fontWeight: 800, letterSpacing: 0.4,
          color: 'var(--color-tone-brown-text)', background: 'var(--color-tone-brown-bg)',
          padding: '2px 5px', borderRadius: 4,
          border: '1px solid var(--color-tone-brown-border)',
        }}
      >
        {(o as { payment_settlement?: { short_label?: string } }).payment_settlement?.short_label ?? 'CREDIT'}
      </span>
    )}
    </div>
  );
}

export function OrdersPage() {
  usePageTitle('Orders');
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = useCurrentUserPermissions();
  const isMobile = useIsMobile();
  const canSendReceipt = can('orders.send_sms_bill');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  // Manager's "show me cooking-but-unpaid only" view — useful at end
  // of service for chasing phone-call pickup customers who collected
  // their food without paying. Persisted via URL query param? Out of
  // scope for v1 — defaults to off, manager flips it on as needed.
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [cashierFilter, setCashierFilter] = useState('');
  const [deviceFilter, setDeviceFilter] = useState('');
  const [staffOptions, setStaffOptions] = useState<{ id: number; name: string }[]>([]);
  const [deviceOptions, setDeviceOptions] = useState<{ id: number; name: string }[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const raw = searchParams.get('order');
    const id = raw ? parseInt(raw, 10) : NaN;
    return !isNaN(id) && id > 0 ? id : null;
  });

  useEffect(() => {
    const raw = searchParams.get('order');
    const id = raw ? parseInt(raw, 10) : NaN;
    if (!isNaN(id) && id > 0) setSelectedId(id);
  }, [searchParams]);

  const closeDrawer = () => {
    setSelectedId(null);
    if (searchParams.has('order')) {
      const next = new URLSearchParams(searchParams);
      next.delete('order');
      setSearchParams(next, { replace: true });
    }
  };
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalOrders, setTotalOrders] = useState<number | null>(null);
  const [perPage, setPerPage] = useState(25);
  const [sortKey, setSortKey] = useState<SortKey>('created_at');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  // Which days, and the bill's amount (owner, 2026-11-28: a customer asked for a bill from another
  // day, with no name or number on the order). Empty dates are every day.
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [amount, setAmount] = useState('');
  const [debouncedAmount, setDebouncedAmount] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const setDays = (from: string, to: string) => { setDateFrom(from); setDateTo(to); setPage(1); };
  const dayPreset = !dateFrom && !dateTo ? 'all'
    : dateFrom === today() && dateTo === today() ? 'today'
      : dateFrom === daysAgo(1) && dateTo === daysAgo(1) ? 'yesterday'
        : dateFrom === daysAgo(6) && dateTo === today() ? 'week' : '';
  const [quickActing, setQuickActing] = useState<number | null>(null);
  const [smsBusy, setSmsBusy] = useState<number | null>(null);
  const [rowToast, setRowToast] = useState<{ id: number; msg: string } | null>(null);

  const showRowToast = (id: number, msg: string) => {
    setRowToast({ id, msg });
    setTimeout(() => setRowToast(null), 2500);
  };

  const quickAdvance = async (o: Order) => {
    if (o.status !== 'held') return;
    setQuickActing(o.id);
    try {
      await resumeOrder(o.id);
      void load();
    } catch { /* non-blocking */ } finally { setQuickActing(null); }
  };

  const quickLabel = (status: string): string | null => {
    if (status === 'held') return 'Resume';
    return null;
  };

  const sendSmsReceipt = async (o: Order) => {
    const phone = o.customer?.phone ?? o.customer_phone ?? '';
    if (!phone) { showRowToast(o.id, 'No phone number'); return; }
    setSmsBusy(o.id);
    try {
      await sendReceiptForOrder(o.id, { recipient: phone, channel: 'sms' });
      showRowToast(o.id, 'SMS sent');
    } catch { showRowToast(o.id, 'SMS failed'); } finally { setSmsBusy(null); }
  };

  useEffect(() => {
    fetchPosStaffOptions().then((r) => setStaffOptions(r.staff ?? [])).catch(() => undefined);
    fetchDevices().then((r) => setDeviceOptions((r.data ?? []).map((d) => ({ id: d.id, name: d.name })))).catch(() => undefined);
  }, []);

  // Debounce search input 400 ms
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    const t = setTimeout(() => { setDebouncedAmount(amount.trim()); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [amount]);

  const handleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir('desc'); }
  };

  const sortedOrders = [...orders].sort((a, b) => {
    let cmp = 0;
    if (sortKey === 'order_number') cmp = a.order_number.localeCompare(b.order_number);
    else if (sortKey === 'total') cmp = Number(a.total ?? 0) - Number(b.total ?? 0);
    else cmp = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const SortArrow = ({ col }: { col: SortKey }) => (
    <span style={{ marginLeft: 4, opacity: sortKey === col ? 1 : 0.25, fontSize: 10 }}>
      {sortKey === col ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
    </span>
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchOrders({
        status: statusFilter || undefined,
        type: typeFilter || undefined,
        page,
        per_page: perPage,
        search: debouncedSearch || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        amount: debouncedAmount || undefined,
        unpaid_only: unpaidOnly || undefined,
        user_id: cashierFilter ? Number(cashierFilter) : undefined,
        device_id: deviceFilter ? Number(deviceFilter) : undefined,
      });
      setOrders(res.data ?? []);
      setTotalPages(res.meta?.last_page ?? 1);
      setTotalOrders(res.meta?.total ?? null);
    } catch (e) {
      // Don't silently leave an empty list — the inline error banner
      // tells the user what went wrong (network, 401, 500) instead of
      // a deceptive "No orders match your filters." empty state.
      setError(`Failed to load orders: ${(e as Error).message}`);
      // Keep what is on screen: a refresh that fails (busy server, a dropped connection) must not
      // empty the list for a moment (owner, 2026-10-29: "content appears and dissapears quickly").
      setOrders((prev) => prev);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, typeFilter, page, perPage, debouncedSearch, unpaidOnly, cashierFilter, deviceFilter, dateFrom, dateTo, debouncedAmount]);

  useEffect(() => { void load(); }, [load]);

  // SSE: reload the current page when order events arrive, once per burst, not once per event.
  const sseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleSseEvent = useCallback(() => {
    if (sseTimer.current) clearTimeout(sseTimer.current);
    sseTimer.current = setTimeout(() => { sseTimer.current = null; void load(); }, 800);
  }, [load]);
  useEffect(() => () => { if (sseTimer.current) clearTimeout(sseTimer.current); }, []);
  const { connected: sseConnected } = useSse('/stream/orders', { onEvent: handleSseEvent });

  // Fallback polling — activates only when SSE drops (network degraded)
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);
  useEffect(() => {
    if (sseConnected) return;
    const t = setInterval(() => void loadRef.current(), 30_000);
    return () => clearInterval(t);
  }, [sseConnected]);

  return (
    <PageShell>
    <>
      <PageHeader section="Monitor"
        title="Orders"
        subtitle="All customer and POS orders"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn variant="secondary" onClick={() => downloadCSV('orders', orders.map((o) => ({ 'Order #': o.order_number, Type: o.type, Status: o.status, Customer: o.customer?.name ?? '', Payment: paidByLabel(o), Total: `MVR ${Number(o.total ?? 0).toFixed(2)}`, Time: o.created_at })))}>Export CSV</Btn>
            <Btn onClick={load} variant="secondary"><InlineIcon icon={RefreshCw} />Refresh</Btn>
          </div>
        }
      />

      <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
        Kitchen prep and register actions run on the <strong>POS</strong> and <strong>KDS</strong> apps — this page is for monitoring and manager overrides.
      </p>

      <TableStateBar error={error} onRetry={load} />

      {/* Filters — collapsible on mobile */}
      {/* On a computer the summary is hidden, so the fold has to be open or nothing shows
          (owner, 2026-11-28: "there is no search button"). */}
      <details
        className="mobile-filters"
        open={!isMobile || filtersOpen}
        onToggle={(e) => { if (isMobile) setFiltersOpen((e.currentTarget as HTMLDetailsElement).open); }}
      >
        <summary>Search &amp; filters</summary>
        <div className="mobile-filters-body">
        <div className="orders-days" data-testid="orders-days">
          {([
            ['today', 'Today', today(), today()],
            ['yesterday', 'Yesterday', daysAgo(1), daysAgo(1)],
            ['week', 'Last 7 days', daysAgo(6), today()],
            ['all', 'All', '', ''],
          ] as const).map(([key, label, from, to]) => (
            <button
              key={key}
              type="button"
              className="orders-day-chip"
              aria-pressed={dayPreset === key}
              data-testid={`orders-days-${key}`}
              onClick={() => setDays(from, to)}
            >
              {label}
            </button>
          ))}
          <label className="orders-day-box">
            From
            <input type="date" value={dateFrom} max={dateTo || undefined} aria-label="From date" data-testid="orders-date-from"
              onChange={(e) => setDays(e.target.value, dateTo)}
              style={inputFont({ padding: '6px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)' })} />
          </label>
          <label className="orders-day-box">
            To
            <input type="date" value={dateTo} min={dateFrom || undefined} aria-label="To date" data-testid="orders-date-to"
              onChange={(e) => setDays(dateFrom, e.target.value)}
              style={inputFont({ padding: '6px 10px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)' })} />
          </label>
        </div>
        <input
          type="search"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount, e.g. 419"
          aria-label="Bill amount"
          data-testid="orders-amount"
          style={inputFont({ '--flex': '0 1 150px', '--min-w': '130px', '--max-w': '170px', padding: '7px 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)', outline: 'none' })}
        />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Order #, name or phone…"
          style={inputFont({ '--flex': '1 1 200px', '--min-w': '180px', '--max-w': '280px', padding: '7px 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)', outline: 'none' })}
        />
        <Select value={statusFilter} onChange={(v) => { setStatusFilter(v); setPage(1); }} options={STATUS_OPTIONS} style={{ '--w': '160px' }} />
        <Select value={typeFilter} onChange={(v) => { setTypeFilter(v); setPage(1); }} options={TYPE_OPTIONS} style={{ '--w': '160px' }} />
        <select
          value={cashierFilter}
          onChange={(e) => { setCashierFilter(e.target.value); setPage(1); }}
          style={inputFont({ padding: '7px 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', '--min-w': '140px' })}
        >
          <option value="">All cashiers</option>
          {staffOptions.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select
          value={deviceFilter}
          onChange={(e) => { setDeviceFilter(e.target.value); setPage(1); }}
          style={inputFont({ padding: '7px 12px', border: '1.5px solid var(--color-border)', borderRadius: 10, fontSize: 13, fontFamily: 'inherit', background: 'var(--color-surface)', '--min-w': '140px' })}
        >
          <option value="">All stations</option>
          {deviceOptions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <button
          type="button"
          onClick={() => { setUnpaidOnly((v) => !v); setPage(1); }}
          aria-pressed={unpaidOnly}
          title="Show only cooking-but-unpaid orders"
          style={{
            padding: '7px 14px', borderRadius: 10, fontSize: 13, fontWeight: 700,
            border: unpaidOnly ? '1.5px solid var(--color-danger-strong)' : '1.5px solid var(--color-border)',
            background: unpaidOnly ? 'var(--color-danger-bg)' : 'var(--color-surface)',
            color: unpaidOnly ? 'var(--color-danger-strong)' : 'var(--color-text-secondary)',
            cursor: 'pointer', whiteSpace: 'nowrap',
          }}
        >
          {unpaidOnly ? '● ' : '○ '}Unpaid only
        </button>
        <label className="mobile-filters-inline" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--color-text-secondary)' }}>
          Per page:
          <select
            value={perPage}
            onChange={(e) => { setPerPage(Number(e.target.value)); setPage(1); }}
            style={inputFont({ padding: '4px 8px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, fontFamily: 'inherit' })}
          >
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        </div>
      </details>

      {totalOrders !== null && orders.length > 0 && (
        <p data-testid="orders-count" style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
          {totalOrders} {totalOrders === 1 ? 'order' : 'orders'}{totalPages > 1 ? ` · page ${page} of ${totalPages}` : ''}
        </p>
      )}

      {loading && orders.length === 0 ? (
        <Spinner />
      ) : orders.length === 0 ? (
        <Card><EmptyState message="No orders found." /></Card>
      ) : (
        isMobile ? (
        /*
         * Layout audit L-01: nine columns and nothing else. Scrolling sideways
         * through all nine to read one order is not reading a list. The card
         * carries what a manager scans for — which order, what state, whose,
         * how much — and View opens the rest.
         */
        <RecordCardList testId="orders-cards">
          {sortedOrders.map((o) => (
            <RecordCard
              key={o.id}
              testId={`order-card-${o.id}`}
              accent={o.payment_status === 'unpaid' || o.payment_status === 'partial'
                ? 'var(--color-danger)' : 'var(--color-border)'}
              title={<>#{o.order_number}{o.type === 'delivery' && <DeliveryMark />}</>}
              subtitle={`${typeLabel(o.type)} · ${timeAgo(o.created_at)}`}
              badge={<Badge label={o.status} color={statColor(o.status)} />}
              fields={[
                { label: 'Total', value: <strong style={{ color: 'var(--color-primary)' }}>MVR {parseFloat(String(o.total ?? 0)).toFixed(2)}</strong> },
                { label: 'Payment', value: paidByLabel(o) },
                { label: 'Customer', value: o.customer?.name ?? o.customer_name ?? o.table_number ?? '—' },
                { label: 'Cashier', value: o.user?.name ?? '—' },
                o.device?.name ? { label: 'Station', value: o.device.name } : null,
              ]}
              actions={<>
                <OrderFlags o={o} />
                {quickLabel(o.status) && canQuickAdvanceStatus(o.status, can) && (
                  <Btn small disabled={quickActing === o.id} onClick={() => void quickAdvance(o)}>
                    {quickActing === o.id ? '…' : quickLabel(o.status)}
                  </Btn>
                )}
                <Btn small variant="ghost" onClick={() => setSelectedId(o.id)}>View</Btn>
              </>}
            />
          ))}
          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: '8px 0' }}>
              <Btn small variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Prev</Btn>
              <span style={{ lineHeight: '30px', fontSize: 13, color: 'var(--color-text-secondary)' }}>Page {page} of {totalPages}</span>
              <Btn small variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next →</Btn>
            </div>
          )}
        </RecordCardList>
        ) : (
        <Card style={{ padding: 0, overflow: 'hidden' }}>
          {/* Layout audit L-02: was a hand-rolled .table-scroll with nine
              inline sticky headers that never engaged. TableCard's stickyHead
              gives the wrapper a height, which is what makes sticky work. */}
          <TableCard stickyHead>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: 'var(--color-bg)', borderBottom: '1px solid var(--color-border)' }}>
                <th
                  onClick={() => handleSort('order_number')}
                  style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', cursor: 'pointer', userSelect: 'none' }}
                >Order # <SortArrow col="order_number" /></th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Type</th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Status</th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Payment</th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Customer</th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Cashier</th>
                <th style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Station</th>
                <th
                  onClick={() => handleSort('total')}
                  style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', cursor: 'pointer', userSelect: 'none' }}
                >Total <SortArrow col="total" /></th>
                <th
                  onClick={() => handleSort('created_at')}
                  style={{ padding: '12px 16px', textAlign: 'left', fontWeight: 700, color: 'var(--color-text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', cursor: 'pointer', userSelect: 'none' }}
                >Time <SortArrow col="created_at" /></th>
                <th style={{ padding: '12px 16px' }} />
              </tr>
            </thead>
            <tbody>
              {sortedOrders.map((o) => (
                <tr key={o.id} style={{ borderBottom: '1px solid var(--color-border-light)', transition: 'background 0.1s' }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = 'var(--color-surface-hover)'; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = ''; }}>
                  <td style={{ padding: '12px 16px', fontWeight: 700, color: 'var(--color-text)', whiteSpace: 'nowrap' }}>
                    #{o.order_number}
                    {o.type === 'delivery' && <DeliveryMark />}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <Badge label={typeLabel(o.type)} color="brown" />
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                      <Badge label={o.status} color={statColor(o.status)} />
                      <OrderFlags o={o} />
                    </div>
                  </td>
                  <td data-testid={`order-paid-by-${o.id}`} style={{ padding: '12px 16px', color: 'var(--color-text-secondary)', fontSize: 13, whiteSpace: 'nowrap' }}>
                    {paidByLabel(o)}
                  </td>
                  <td style={{ padding: '12px 16px', color: 'var(--color-text-secondary)' }}>
                    {o.customer?.name ?? o.customer_name ?? o.table_number ?? '—'}
                  </td>
                  <td style={{ padding: '12px 16px', color: 'var(--color-text-secondary)', fontSize: 13 }}>
                    {o.user?.name ?? '—'}
                  </td>
                  <td style={{ padding: '12px 16px', color: 'var(--color-text-muted)', fontSize: 12 }}>
                    {o.device?.name ?? '—'}
                  </td>
                  <td style={{ padding: '12px 16px', fontWeight: 600, color: 'var(--color-primary)', whiteSpace: 'nowrap' }}>
                    MVR {parseFloat(String(o.total ?? 0)).toFixed(2)}
                  </td>
                  <td style={{ padding: '12px 16px', color: 'var(--color-text-muted)', fontSize: 12, whiteSpace: 'nowrap' }}>
                    {timeAgo(o.created_at)}
                  </td>
                  <td style={{ padding: '8px 12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
                      {/* Quick status advance */}
                      {quickLabel(o.status) && canQuickAdvanceStatus(o.status, can) && (
                        <button
                          onClick={() => void quickAdvance(o)}
                          disabled={quickActing === o.id}
                          title="Advance order to next status"
                          style={{
                            fontSize: 11, fontWeight: 700, padding: '4px 8px',
                            borderRadius: 7, border: '1px solid var(--color-primary)',
                            background: quickActing === o.id ? 'var(--color-bg)' : 'rgba(183,75,12,0.1)',
                            color: 'var(--color-primary)', cursor: 'pointer', whiteSpace: 'nowrap',
                            opacity: quickActing === o.id ? 0.6 : 1,
                          }}
                        >
                          {quickActing === o.id ? '…' : quickLabel(o.status)}
                        </button>
                      )}
                      {/* Receipt SMS */}
                      {canSendReceipt && (o.customer?.phone ?? o.customer_phone) && (
                        <button
                          onClick={() => void sendSmsReceipt(o)}
                          disabled={smsBusy === o.id}
                          title="Send receipt via SMS"
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            width: 28, height: 28, borderRadius: 7,
                            border: '1px solid var(--color-border)', background: 'var(--color-bg)',
                            cursor: 'pointer', color: rowToast?.id === o.id ? 'var(--color-success)' : 'var(--color-text-muted)',
                            fontSize: 11, fontWeight: 700,
                            opacity: smsBusy === o.id ? 0.5 : 1,
                          }}
                        >
                          {rowToast?.id === o.id ? <Check size={13} aria-hidden /> : <MessageSquare size={13} />}
                        </button>
                      )}
                      <Btn small onClick={() => setSelectedId(o.id)} variant="ghost">View</Btn>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </TableCard>

          {/* Pagination */}
          {totalPages > 1 && (
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: '16px' }}>
              <Btn small variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Prev</Btn>
              <span style={{ lineHeight: '30px', fontSize: 13, color: 'var(--color-text-secondary)' }}>Page {page} of {totalPages}</span>
              <Btn small variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next →</Btn>
            </div>
          )}
        </Card>
        )
      )}

      {selectedId && (
        <OrderDrawer
          orderId={selectedId}
          onClose={closeDrawer}
          onOrderUpdated={() => void load()}
        />
      )}
    </>

    </PageShell>
  );
}
