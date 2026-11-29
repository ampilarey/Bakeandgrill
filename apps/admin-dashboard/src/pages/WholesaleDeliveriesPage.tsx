import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';
import {
  PageHeader, PageShell, TableCard, Badge, Btn, EmptyState, Spinner, ErrorMsg, Input,
} from '../components/SharedUI';
import { SortFilterHead, useSortFilter } from '../components/TableControls';
import { DeliveryBoxLabelModal } from '../components/labels/LabelModals';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import {
  cancelTradeDelivery,
  fetchDeliveryNote,
  fetchTradeDeliveries,
  fetchTradeDelivery,
  type TradeDelivery,
} from '../api';
import { ConfirmDialog, useConfirmDialog } from '../components/SharedUI';
import { CountDeliveryModal } from '../components/wholesale/CountDeliveryModal';
import { SendToShopModal } from '../components/wholesale/SendToShopModal';
import { openDeliveryNote } from '../components/wholesale/count';
import { inputFont } from '../utils/cssVars';

function mvr(laar: number | null | undefined): string {
  if (laar == null) return '—';
  return `MVR ${(laar / 100).toFixed(2)}`;
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'Draft',
  dispatched: 'At the shop',
  reconciled: 'Counted',
  cancelled: 'Cancelled',
};

export default function WholesaleDeliveriesPage() {
  const { id } = useParams<{ id?: string }>();
  if (id) return <DeliveryDetail id={Number(id)} />;
  return <DeliveryList />;
}

function DeliveryList() {
  usePageTitle('Wholesale deliveries');
  const [rows, setRows] = useState<TradeDelivery[]>([]);
  // Label Hub: the box label for a delivery (owner, 2026-10-04).
  const { can, user } = useCurrentUserPermissions();
  const canLabel = can('labels.print') || can('labels.manage');
  const [boxFor, setBoxFor] = useState<number | null>(null);
  // Send and count from Admin, on a phone too (wholesale audit, 2026-11-30).
  const isOwner = (user as { role?: string } | null)?.role === 'owner';
  const [sendOpen, setSendOpen] = useState(false);
  const [countId, setCountId] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const deliveryCtl = useSortFilter(rows, [
    { key: 'delivery', label: 'Delivery', get: (d) => d.delivery_number },
    { key: 'shop', label: 'Shop', get: (d) => d.shop_name },
    { key: 'status', label: 'Status', kind: 'select', get: (d) => STATUS_LABEL[d.status] ?? d.status },
    { key: 'sent', label: 'Sent', kind: 'number', get: (d) => d.lines_count },
    { key: 'value', label: 'Value', kind: 'number', get: (d) => Number(d.stamped_value_laar) / 100 },
    { key: 'flags', label: 'Flags', kind: 'select', get: (d) => [d.has_mismatch ? 'Mismatch' : '', d.self_reconciled ? 'Counted by sender' : ''].filter(Boolean).join(' ') },
  ], 'wholesale-deliveries');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [unreconciledDays, setUnreconciledDays] = useState('');
  const [search, setSearch] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchTradeDeliveries({
        status: status || undefined,
        search: search || undefined,
        unreconciled_days: unreconciledDays ? Number(unreconciledDays) : undefined,
      });
      setRows(res.data ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [status, unreconciledDays]);

  return (
    <PageShell>
      <PageHeader
        section="Manage"
        title="Deliveries"
        subtitle="What we sent to shops. A shop is billed only for what a count says it sold"
        action={can('trade.dispatch') ? <Btn onClick={() => setSendOpen(true)}>Send to a shop</Btn> : undefined}
      />
      {error && <ErrorMsg message={error} />}
      {notice && <div role="status" style={{ marginBottom: 12, padding: 10, borderRadius: 10, fontSize: 13, background: 'color-mix(in srgb, var(--color-success) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--color-success) 35%, transparent)' }}>{notice}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 16, alignItems: 'center' }}>
        <Input
          value={search}
          onChange={setSearch}
          placeholder="Search delivery or shop…"
          style={{ minWidth: 200 }}
        />
        <Btn variant="secondary" onClick={() => void load()}>Search</Btn>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          style={inputFont(selectStyle)}
        >
          <option value="">All statuses</option>
          <option value="dispatched">At the shop</option>
          <option value="reconciled">Counted</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <label style={{ fontSize: 13, color: 'var(--color-text-secondary)', display: 'flex', gap: 8, alignItems: 'center' }}>
          Not counted for &gt;
          <Input
            type="number"
            min={1}
            value={unreconciledDays}
            onChange={setUnreconciledDays}
            placeholder="days"
            style={{ width: 80 }}
          />
          days
        </label>
      </div>
      {loading ? <Spinner /> : (
        <TableCard>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <SortFilterHead controls={deliveryCtl} allRows={rows} thStyle={thStyle} />
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={6}><EmptyState>No deliveries yet</EmptyState></td></tr>
              ) : deliveryCtl.rows.map((d) => (
                <tr key={d.id} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                  <td style={tdStyle}>
                    <Link to={`/wholesale/deliveries/${d.id}`} style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>
                      {d.delivery_number}
                    </Link>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                      {d.dispatched_at ? new Date(d.dispatched_at).toLocaleString() : '—'}
                    </div>
                    {canLabel && (
                      <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
                        <button type="button" onClick={() => setBoxFor(d.id)} style={{ border: 0, background: 'transparent', color: 'var(--color-primary)', fontSize: 12, fontWeight: 600, padding: 0, cursor: 'pointer', minHeight: 24 }}>
                          Box label
                        </button>
                        {/* Packed-for stickers (2026-10-12): the Labels form filled with this delivery's shop and packs. */}
                        <Link to={`/labels/stickers?delivery=${d.id}`} style={{ color: 'var(--color-primary)', fontSize: 12, fontWeight: 600, textDecoration: 'none', minHeight: 24, display: 'inline-flex', alignItems: 'center' }}>
                          Print labels
                        </Link>
                      </div>
                    )}
                  </td>
                  <td style={tdStyle}>{d.shop_name ?? '—'}</td>
                  <td style={tdStyle}>
                    <Badge color={statusColor(d.status)}>{STATUS_LABEL[d.status] ?? d.status}</Badge>
                    {d.status === 'dispatched' && can('trade.reconcile') && (
                      <div style={{ marginTop: 6 }}><Btn small onClick={() => setCountId(d.id)}>Count</Btn></div>
                    )}
                  </td>
                  <td style={tdStyle}>{d.lines_count ?? '—'} lines</td>
                  <td style={tdStyle}>{mvr(d.stamped_value_laar)}</td>
                  <td style={tdStyle}>
                    {d.has_mismatch && <Badge color="orange">Mismatch</Badge>}
                    {d.self_reconciled && <Badge color="gray">Counted by sender</Badge>}
                    {d.carried_from_id != null && <Badge color="brown">Left after a count</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableCard>
      )}
      {boxFor != null && <DeliveryBoxLabelModal deliveryId={boxFor} onClose={() => setBoxFor(null)} />}
      {sendOpen && <SendToShopModal canOverride={isOwner} onClose={() => setSendOpen(false)} onSent={() => { void load(); }} />}
      {countId != null && (
        <CountDeliveryModal
          deliveryId={countId}
          onClose={() => setCountId(null)}
          onDone={(d, still) => {
            setCountId(null);
            setNotice(`${d.delivery_number} counted.${still > 0 ? ` ${still} still at the shop, to count next visit.` : ''}${d.has_mismatch ? ' Some pieces were not accounted for.' : ''}`);
            void load();
          }}
        />
      )}
    </PageShell>
  );
}

function DeliveryDetail({ id }: { id: number }) {
  usePageTitle('Delivery');
  const [delivery, setDelivery] = useState<TradeDelivery | null>(null);
  const { can } = useCurrentUserPermissions();
  const canLabel = can('labels.print') || can('labels.manage');
  const [boxOpen, setBoxOpen] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [counting, setCounting] = useState(false);
  const { state: dlg, ask, close: closeDlg } = useConfirmDialog();

  const load = () => fetchTradeDelivery(id)
    .then((res) => setDelivery(res.delivery))
    .catch((e) => setError((e as Error).message))
    .finally(() => setLoading(false));

  useEffect(() => { void load(); }, [id]);

  const cancel = async () => {
    setError('');
    try {
      const res = await cancelTradeDelivery(id);
      setDelivery(res.delivery);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (loading) return <PageShell><Spinner /></PageShell>;
  if (!delivery) {
    return (
      <PageShell>
        <ErrorMsg message={error || 'Not found'} />
        <Link to="/wholesale/deliveries">← Back</Link>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <div style={{ marginBottom: 8 }}>
        <Link to="/wholesale/deliveries" style={{ color: 'var(--color-primary)', textDecoration: 'none', fontSize: 13 }}>← Deliveries</Link>
      </div>
      <PageHeader
        section="Manage"
        title={delivery.delivery_number}
        subtitle={`${delivery.shop_name ?? 'Shop'} · ${STATUS_LABEL[delivery.status] ?? delivery.status}`}
      />
      {delivery.carried_from_id != null && (
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
          These were left at the shop after{' '}
          <Link to={`/wholesale/deliveries/${delivery.carried_from_id}`} style={{ color: 'var(--color-primary)' }}>an earlier count</Link>
          {delivery.first_sent_at ? `. First sent ${new Date(delivery.first_sent_at).toLocaleDateString()}.` : '.'}
        </p>
      )}
      <div style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {delivery.status === 'dispatched' && can('trade.reconcile') && <Btn onClick={() => setCounting(true)}>Count</Btn>}
        <Btn variant="secondary" onClick={() => void openDeliveryNote(delivery.id, fetchDeliveryNote).catch((e) => setError((e as Error).message))}>Delivery note (PDF)</Btn>
        {delivery.status === 'dispatched' && delivery.carried_from_id == null && can('trade.dispatch') && (
          <Btn variant="danger-outline" onClick={() => ask({ message: `Cancel ${delivery.delivery_number}? Everything on it goes back into your stock. Only do this when the goods never reached the shop.`, confirmLabel: 'Cancel the delivery', danger: true, onConfirm: () => void cancel() })}>Cancel this delivery</Btn>
        )}
      </div>
      {counting && (
        <CountDeliveryModal deliveryId={delivery.id} onClose={() => setCounting(false)} onDone={(d) => { setCounting(false); setDelivery(d); }} />
      )}
      <ConfirmDialog state={dlg} close={closeDlg} />
      {canLabel && (
        <div style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Btn variant="secondary" onClick={() => setBoxOpen(true)}>Print box label</Btn>
          {/* Packed-for stickers (2026-10-12): a sticker per pack sent, "PACKED FOR" the shop. */}
          <Link to={`/labels/stickers?delivery=${delivery.id}`} className="btn btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 38, padding: '0 14px', borderRadius: 10, border: '1px solid var(--color-border)', color: 'var(--color-text)', fontWeight: 600, fontSize: 13, textDecoration: 'none' }}>
            Print labels
          </Link>
        </div>
      )}
      {boxOpen && <DeliveryBoxLabelModal deliveryId={delivery.id} onClose={() => setBoxOpen(false)} />}
      {error && <ErrorMsg message={error} />}
      {(delivery.has_mismatch || delivery.self_reconciled) && (
        <div style={{ marginBottom: 16, padding: 12, border: '1px solid var(--color-warning)', borderRadius: 8, fontSize: 13 }}>
          {delivery.has_mismatch && <div>Some pieces were not accounted for at the count. Sort it out under Invoicing before billing.</div>}
          {delivery.self_reconciled && <div>Counted by the same person who sent it. Check it carefully.</div>}
        </div>
      )}
      <TableCard>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {['Item', 'Counted', 'Shop price', 'Sold', 'Back (good)', 'Spoiled', 'Not returned', 'Left there'].map((h) => (
                <th key={h} style={thStyle}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(delivery.lines ?? []).map((line) => (
              <tr key={line.id} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                <td style={tdStyle}>{line.item_name}{line.variant_name ? ` · ${line.variant_name}` : ''}</td>
                <td style={tdStyle}>{line.qty_sent}</td>
                <td style={tdStyle}>{mvr(line.unit_price_laar)}</td>
                <td style={tdStyle}>{line.qty_sold}</td>
                <td style={tdStyle}>{line.qty_returned_good}</td>
                <td style={tdStyle}>{line.qty_returned_waste}</td>
                <td style={tdStyle}>{line.qty_missing}</td>
                <td style={tdStyle}>{line.qty_carried ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>
    </PageShell>
  );
}

function statusColor(status: string): string {
  if (status === 'dispatched') return 'orange';
  if (status === 'reconciled') return 'green';
  if (status === 'cancelled') return 'red';
  return 'gray';
}

const thStyle: React.CSSProperties = {
  padding: '10px 16px', textAlign: 'left', fontSize: 11, fontWeight: 700,
  color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em',
  borderBottom: '1px solid var(--color-border)',
};
const tdStyle: React.CSSProperties = { padding: '12px 16px', fontSize: 13 };
const selectStyle: React.CSSProperties = {
  minHeight: 44, padding: '0 12px', borderRadius: 8,
  border: '1px solid var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)',
};
