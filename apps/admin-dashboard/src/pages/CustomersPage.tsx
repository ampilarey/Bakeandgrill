import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  fetchAdminCustomers, getAdminCustomer, updateAdminCustomer, deleteAdminCustomer, eraseAdminCustomer,
  changeAdminCustomerPhone, mergeAdminCustomers,
  fetchCustomerGrowthSummary, fetchCustomerSegments,
  type AdminCustomer, type GuestAccount, type Order, type CustomerSegmentMeta,
} from '../api';
import {
  Badge, Btn, Card, EmptyState, ErrorMsg, TableSkeleton, TableStateBar,
  PageHeader, PageShell, Spinner, TableCard, TD, TD_NOWRAP, Modal, ModalActions, Input,
  ConfirmDialog, useConfirmDialog, InlineIcon,
} from '../components/SharedUI';
import { SortFilterHead, SortFilterPanel, useSortFilter } from '../components/TableControls';
import { AddCustomerModal } from '../components/AddCustomerModal';
import { CustomerCreditSection } from '../components/CustomerCreditSection';
import { Customer360Drawer, BADGE_MAP } from '../components/Customer360Drawer';
import { usePageTitle } from '../hooks/usePageTitle';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { useIsMobile } from '../hooks/useIsMobile';
import { RecordCard, RecordCardList } from '../components/RecordCard';
import { StickyNote } from 'lucide-react';
import { inputFont } from '../utils/cssVars';

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** A guest number nobody has checked, or a guest account set aside (GuestNumbers, 2026-10-18). */
function guestBadge(c: AdminCustomer) {
  if (c.set_aside_at) return <Badge color="yellow">Guest set aside</Badge>;
  if (c.phone_unverified) return <Badge color="yellow">Number not verified</Badge>;
  return null;
}

/**
 * Says what a guest number means on the customer's card: not yet verified, set aside
 * when the number's owner verified it, or (on the owner) the guest accounts typed on
 * their number before.
 */
function GuestNumberNote({ customer, guests, onOpen }: { customer: AdminCustomer; guests: GuestAccount[]; onOpen: (id: number) => void }) {
  const box: React.CSSProperties = { background: 'var(--color-tone-gold-bg)', border: '1px solid var(--color-tone-gold-border)', color: 'var(--color-text)', borderRadius: 10, padding: '10px 12px', fontSize: 13, lineHeight: 1.5 };
  if (customer.set_aside_at) {
    return (
      <div style={box} data-testid="guest-set-aside">
        <strong>Guest account set aside.</strong> A guest typed {customer.unverified_phone ?? 'this number'} at checkout without checking it, and on {fmtDate(customer.set_aside_at)} the number&apos;s owner verified it with a code. The owner has their own account, so they never see this guest&apos;s orders or address.
        {customer.set_aside_for_customer_id && <> <Btn small variant="ghost" onClick={() => onOpen(customer.set_aside_for_customer_id as number)}>Open the owner&apos;s account</Btn></>}
      </div>
    );
  }
  if (customer.phone_unverified) {
    return (
      <div style={box} data-testid="guest-unverified">
        <strong>Number not verified.</strong> Typed at guest checkout and never checked with a code, so it may not be theirs. Their points wait until they verify it in the order app.
      </div>
    );
  }
  if (guests.length > 0) {
    return (
      <div style={box} data-testid="guest-accounts">
        <strong>Guest orders on this number before it was verified:</strong>{' '}
        {guests.map((g) => (
          <Btn key={g.id} small variant="ghost" onClick={() => onOpen(g.id)}>{g.name ?? 'Guest'} · {g.orders_count} orders</Btn>
        ))}
      </div>
    );
  }
  return null;
}

const TIER_COLOR: Record<string, string> = {
  bronze: 'orange', silver: 'gray', gold: 'green', platinum: 'blue',
};

export function CustomersPage() {
  usePageTitle('Customers');
  const isMobile = useIsMobile();
  const [searchParams] = useSearchParams();
  const openedCustomerId = useRef<string | null>(null);

  const [customers, setCustomers]   = useState<AdminCustomer[]>([]);
  const customerCtl = useSortFilter(customers, [
    { key: 'customer', label: 'Customer', get: (c) => [c.name, c.email].filter(Boolean).join(' ') },
    { key: 'phone', label: 'Phone', get: (c) => c.phone },
    { key: 'badges', label: 'Badges', get: (c) => (c.badges ?? []).map((b) => BADGE_MAP[b]?.label ?? b).join(' ') },
    { key: 'tier', label: 'Tier', kind: 'select', get: (c) => c.tier },
    { key: 'orders', label: 'Orders', kind: 'number', get: (c) => c.orders_count },
    { key: 'last', label: 'Last Order', get: (c) => c.last_order_at },
    { key: 'status', label: 'Status', kind: 'select', get: (c) => (c.is_active ? 'Active' : 'Inactive') },
    { key: 'joined', label: 'Joined', get: (c) => c.created_at },
  ], 'customers');
  const [meta, setMeta]             = useState({ current_page: 1, last_page: 1, total: 0 });
  const [loading, setLoading]       = useState(true);
  const [error, setError]           = useState('');
  const [search, setSearch]         = useState('');
  const [page, setPage]             = useState(1);
  const [segmentFilter, setSegmentFilter] = useState('');
  const [activeFilter, setActiveFilter]   = useState<'all' | 'active' | 'inactive' | 'unverified' | 'erasure'>(() => (searchParams.get('erasure') === '1' ? 'erasure' : 'all'));
  const [segments, setSegments]     = useState<CustomerSegmentMeta[]>([]);
  const [paidSpend, setPaidSpend]   = useState<number | null>(null);
  const [view360Id, setView360Id]   = useState<number | null>(null);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const [selected, setSelected]          = useState<AdminCustomer | null>(null);
  const [detail, setDetail]              = useState<{ customer: AdminCustomer; orders: Order[]; guest_accounts?: GuestAccount[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editing, setEditing]            = useState(false);
  const [saving, setSaving]              = useState(false);
  const [saveError, setSaveError]        = useState('');
  const [form, setForm] = useState({
    name: '', email: '', internal_notes: '', is_active: true, sms_opt_out: false,
    tin: '', billing_address: '', is_gst_registered: false,
  });

  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [newPhone, setNewPhone] = useState('');
  const [phoneSaving, setPhoneSaving] = useState(false);
  const [phoneError, setPhoneError] = useState('');

  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergeSearch, setMergeSearch] = useState('');
  const [mergeResults, setMergeResults] = useState<AdminCustomer[]>([]);
  const [mergeSelected, setMergeSelected] = useState<AdminCustomer[]>([]);
  const [mergeSearching, setMergeSearching] = useState(false);
  const [mergeSaving, setMergeSaving] = useState(false);
  const [mergeError, setMergeError] = useState('');

  const { state: dlg, ask, close: closeDlg } = useConfirmDialog();
  const { user: me, can } = useCurrentUserPermissions();
  const [adding, setAdding] = useState(false);
  const [addNote, setAddNote] = useState('');
  const isOwner = me?.role === 'owner';
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async (s: string, p: number, segment: string, active: typeof activeFilter) => {
    setLoading(true); setError('');
    try {
      const res = await fetchAdminCustomers({
        search: s || undefined,
        page: p,
        segment: segment || undefined,
        is_active: active === 'all' || active === 'unverified' || active === 'erasure' ? undefined : active === 'active',
        phone: active === 'unverified' ? 'unverified' : undefined,
        erasure: active === 'erasure' || undefined,
      });
      setCustomers(res.data ?? []);
      setMeta(res.meta ?? { current_page: 1, last_page: 1, total: 0 });
    } catch (e) { setError((e as Error).message); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    fetchCustomerSegments()
      .then((r) => setSegments(r.segments ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => { void load(search, page, segmentFilter, activeFilter); }, [page, segmentFilter, activeFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSearch = (v: string) => {
    setSearch(v);
    setPage(1);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => void load(v, 1, segmentFilter, activeFilter), 400);
  };

  const openDetail = async (c: AdminCustomer) => {
    setSelected(c);
    setEditing(false);
    setSaveError('');
    setPaidSpend(null);
    setDetailLoading(true);
    try {
      const [res, growth] = await Promise.all([
        getAdminCustomer(c.id),
        fetchCustomerGrowthSummary(c.id).catch(() => null),
      ]);
      setDetail(res);
      if (growth?.summary?.lifetime) {
        setPaidSpend(growth.summary.lifetime.total_paid_spend);
      }
      setForm({
        name: res.customer.name ?? '',
        email: res.customer.email ?? '',
        internal_notes: res.customer.internal_notes ?? '',
        is_active: res.customer.is_active,
        sms_opt_out: res.customer.sms_opt_out,
        tin: res.customer.tin ?? '',
        billing_address: res.customer.billing_address ?? '',
        is_gst_registered: res.customer.is_gst_registered ?? false,
      });
    } catch (e) { setError((e as Error).message); }
    finally { setDetailLoading(false); }
  };

  useEffect(() => {
    const customerId = searchParams.get('customer');
    if (!customerId || openedCustomerId.current === customerId) return;
    openedCustomerId.current = customerId;
    const id = Number(customerId);
    if (!Number.isFinite(id)) return;
    void openDetail({ id } as AdminCustomer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const closeDetail = () => {
    setSelected(null);
    setDetail(null);
    setPaidSpend(null);
    setEditing(false);
    setPhoneModalOpen(false);
    setMergeModalOpen(false);
    setMergeSelected([]);
    setMergeSearch('');
    setMergeResults([]);
  };

  const openPhoneModal = () => {
    setNewPhone('');
    setPhoneError('');
    setPhoneModalOpen(true);
  };

  const handleChangePhone = async () => {
    if (!detail || !newPhone.trim()) {
      setPhoneError('Enter the new phone number.');
      return;
    }
    setPhoneSaving(true);
    setPhoneError('');
    try {
      const res = await changeAdminCustomerPhone(detail.customer.id, newPhone.trim());
      setDetail({ ...detail, customer: res.customer });
      setCustomers((prev) => prev.map((c) => c.id === res.customer.id ? res.customer : c));
      if (selected) setSelected(res.customer);
      setPhoneModalOpen(false);
    } catch (e) {
      setPhoneError((e as Error).message);
    } finally {
      setPhoneSaving(false);
    }
  };

  const searchMergeCandidates = async (q: string) => {
    setMergeSearch(q);
    if (q.trim().length < 2) {
      setMergeResults([]);
      return;
    }
    setMergeSearching(true);
    try {
      const res = await fetchAdminCustomers({ search: q.trim(), page: 1 });
      const primaryId = detail?.customer.id;
      setMergeResults((res.data ?? []).filter((c) => c.id !== primaryId));
    } catch (e) {
      setMergeError((e as Error).message);
    } finally {
      setMergeSearching(false);
    }
  };

  const toggleMergeCandidate = (c: AdminCustomer) => {
    setMergeSelected((prev) =>
      prev.some((x) => x.id === c.id) ? prev.filter((x) => x.id !== c.id) : [...prev, c],
    );
  };

  const handleMerge = () => {
    if (!detail || mergeSelected.length === 0) return;
    const names = mergeSelected.map((c) => `#${c.id} ${c.phone}`).join(', ');
    ask({
      title: 'Merge Accounts',
      message: `Merge ${names} into ${detail.customer.name ?? detail.customer.phone}? Orders, loyalty, and history move to this account. Source accounts are deactivated.`,
      confirmLabel: 'Merge Accounts',
      danger: true,
      onConfirm: async () => {
        setMergeSaving(true);
        setMergeError('');
        try {
          const res = await mergeAdminCustomers(
            detail.customer.id,
            mergeSelected.map((c) => c.id),
          );
          const refreshed = await getAdminCustomer(res.customer.id);
          setDetail(refreshed);
          setCustomers((prev) => prev.map((c) => c.id === res.customer.id ? res.customer : c).filter(
            (c) => !mergeSelected.some((m) => m.id === c.id),
          ));
          if (selected) setSelected(res.customer);
          setMergeModalOpen(false);
          setMergeSelected([]);
          setMergeSearch('');
          setMergeResults([]);
          void load(search, page, segmentFilter, activeFilter);
        } catch (e) {
          setMergeError((e as Error).message);
        } finally {
          setMergeSaving(false);
        }
      },
    });
  };

  const handleSave = async () => {
    if (!detail) return;
    setSaving(true); setSaveError('');
    try {
      const res = await updateAdminCustomer(detail.customer.id, {
        name: form.name || undefined,
        email: form.email || undefined,
        internal_notes: form.internal_notes,
        is_active: form.is_active,
        sms_opt_out: form.sms_opt_out,
        tin: form.tin || undefined,
        billing_address: form.billing_address || undefined,
        is_gst_registered: form.is_gst_registered,
      });
      setDetail({ ...detail, customer: res.customer });
      setCustomers((prev) => prev.map((c) => c.id === res.customer.id ? res.customer : c));
      setEditing(false);
    } catch (e) { setSaveError((e as Error).message); }
    finally { setSaving(false); }
  };

  const handleDelete = (c: AdminCustomer) => {
    ask({
      title: 'Deactivate Customer',
      message: `Deactivate ${c.name ?? c.phone}? Their account will be soft-deleted. Past orders stay linked.`,
      confirmLabel: 'Deactivate',
      danger: true,
      onConfirm: async () => {
        try {
          await deleteAdminCustomer(c.id);
          setCustomers((prev) => prev.filter((x) => x.id !== c.id));
          setMeta((m) => ({ ...m, total: m.total - 1 }));
          closeDetail();
        } catch (e) { setError((e as Error).message); }
      },
    });
  };

  // Data protection audit, 2026-10-01: the privacy page promises deletion on request.
  const handleErase = async (c: AdminCustomer) => {
    try {
      const { blockers = [] } = await eraseAdminCustomer(c.id, true);
      if (blockers.length > 0) {
        setError(`Cannot erase ${c.name ?? c.phone} yet: ${blockers.join(' ')}`);
        return;
      }
    } catch (e) { setError((e as Error).message); return; }
    ask({
      title: 'Erase personal data',
      message: `Erase ${c.name ?? c.phone}'s name, phone, email, birthday, saved addresses and the delivery details on their past orders? Orders and payments are kept by number and amount. This cannot be undone.`,
      confirmLabel: 'Erase',
      danger: true,
      onConfirm: async () => {
        try {
          await eraseAdminCustomer(c.id);
          setCustomers((prev) => prev.filter((x) => x.id !== c.id));
          setMeta((m) => ({ ...m, total: m.total - 1 }));
          closeDetail();
        } catch (e) { setError((e as Error).message); }
      },
    });
  };

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '8px 10px', border: '1.5px solid var(--color-border)',
    borderRadius: 8, fontSize: 13, fontFamily: 'inherit', outline: 'none',
    background: 'var(--color-surface)', color: 'var(--color-text)', boxSizing: 'border-box',
  };

  return (
    <PageShell>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <ConfirmDialog state={dlg} close={closeDlg} />

      <PageHeader section="Customers & Marketing"
        title="Customers"
        subtitle={`${meta.total} registered customers`}
        action={
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {can('customers.create') && (
              <Btn data-testid="add-customer" onClick={() => { setAddNote(''); setAdding(true); }}>+ Add customer</Btn>
            )}
            <Link to="/customers/growth" style={{ fontSize: 14, color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'none' }}>
              Growth dashboard →
            </Link>
          </div>
        }
      />

      {addNote && (
        <p data-testid="add-customer-note" role="status" style={{ margin: 0, padding: '10px 14px', borderRadius: 10, fontSize: 13, background: 'var(--color-warning-bg)', color: 'var(--color-text)' }}>
          {addNote}
        </p>
      )}
      {adding && (
        <AddCustomerModal
          canCredit={can('customers.credit.manage')}
          onClose={() => setAdding(false)}
          onDone={(id, note) => {
            setAdding(false);
            setAddNote(note);
            setView360Id(id);
            void load(search, page, segmentFilter, activeFilter);
          }}
        />
      )}

      <TableStateBar error={error} onRetry={() => void load(search, page, segmentFilter, activeFilter)} />

      {/* Search bar */}
      <Card style={{ padding: '12px 16px' }}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            style={inputFont({ ...inputStyle, maxWidth: 320 })}
            placeholder="Search name, phone or email…"
            value={search}
            onChange={(e) => handleSearch(e.target.value)}
          />
          <select
            style={inputFont({ ...inputStyle, maxWidth: 200 })}
            value={segmentFilter}
            onChange={(e) => { setSegmentFilter(e.target.value); setPage(1); }}
          >
            <option value="">All segments</option>
            {segments.map((s) => (
              <option key={s.slug} value={s.slug}>{s.label} ({s.count})</option>
            ))}
          </select>
          <select
            style={inputFont({ ...inputStyle, maxWidth: 140 })}
            value={activeFilter}
            onChange={(e) => { setActiveFilter(e.target.value as typeof activeFilter); setPage(1); }}
          >
            <option value="all">All status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="unverified">Number not verified</option>
            <option value="erasure">Asked to be erased</option>
          </select>
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>{meta.total} total</span>
        </div>
      </Card>

      {/* Table */}
      {/* Layout audit L-01: eight columns, and on a phone the name you are
          looking for was three drags to the right of where you started. */}
      {isMobile ? (
        <>
        {/* The headings' sort and filters, as a panel (owner, 2026-10-12: a
            phone shows what a computer shows). */}
        {customers.length > 0 && (
          <SortFilterPanel controls={customerCtl} allRows={customers} open={mobileFiltersOpen} onToggle={() => setMobileFiltersOpen((o) => !o)} />
        )}
        <RecordCardList testId="customer-cards">
          {customerCtl.rows.map((c) => (
            <RecordCard
              key={c.id}
              testId={`customer-card-${c.id}`}
              onClick={() => void openDetail(c)}
              accent={c.is_active ? 'var(--color-border)' : 'var(--color-danger)'}
              title={c.name ?? '—'}
              badge={guestBadge(c) ?? (c.tier
                ? <Badge color={TIER_COLOR[c.tier] ?? 'gray'}>{c.tier}</Badge>
                : (!c.is_active ? <Badge color="red">Inactive</Badge> : undefined))}
              subtitle={[c.unverified_phone ?? c.phone, c.email].filter(Boolean).join(' · ')}
              fields={[
                { label: 'Orders', value: c.orders_count },
                { label: 'Last order', value: fmtDate(c.last_order_at) },
                { label: 'Joined', value: fmtDate(c.created_at) },
              ]}
              actions={(c.badges ?? []).length > 0 ? <>
                {(c.badges ?? []).map((b) => {
                  const meta = BADGE_MAP[b];
                  return meta
                    ? <Badge key={b} color={meta.color}>{meta.label}</Badge>
                    : <Badge key={b} color="gray">{b}</Badge>;
                })}
              </> : undefined}
            />
          ))}
        </RecordCardList>
        </>
      ) : (
      <TableCard stickyHead>
        {loading ? (
          <TableSkeleton rows={8} cols={8} />
        ) : customers.length === 0 ? (
          <EmptyState message="No customers found" />
        ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <SortFilterHead controls={customerCtl} allRows={customers} />
          <tbody>
            {customerCtl.rows.map((c) => (
              <tr
                key={c.id}
                tabIndex={0}
                role="button"
                onClick={() => void openDetail(c)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openDetail(c); } }}
                style={{ cursor: 'pointer', borderTop: '1px solid var(--color-border-light)' }}
                onMouseEnter={(e) => { (e.currentTarget as HTMLTableRowElement).style.background = 'var(--color-bg)'; }}
                onMouseLeave={(e) => { (e.currentTarget as HTMLTableRowElement).style.background = ''; }}
              >
                <td style={TD}>
                  <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{c.name ?? '—'}</div>
                  {c.email && <div style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>{c.email}</div>}
                </td>
                <td style={TD}>{c.phone}</td>
                <td style={TD}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {(c.badges ?? []).length === 0 ? (
                      <span style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>—</span>
                    ) : (c.badges ?? []).map((b) => {
                      const meta = BADGE_MAP[b];
                      return meta
                        ? <Badge key={b} color={meta.color}>{meta.label}</Badge>
                        : <Badge key={b} color="gray">{b}</Badge>;
                    })}
                  </div>
                </td>
                <td style={TD}>
                  {c.tier
                    ? <Badge color={TIER_COLOR[c.tier] ?? 'gray'}>{c.tier}</Badge>
                    : <span style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>—</span>}
                </td>
                <td style={TD}>{c.orders_count}</td>
                <td style={TD_NOWRAP}>{fmtDate(c.last_order_at)}</td>
                <td style={TD}>
                  <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
                    <Badge color={c.is_active ? 'green' : 'red'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
                    {guestBadge(c)}
                  </span>
                </td>
                <td style={TD_NOWRAP}>{fmtDate(c.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        )}

        {!loading && meta.last_page > 1 && (
          <div style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: '16px 0', borderTop: '1px solid var(--color-border-light)' }}>
            <Btn small variant="secondary" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}>← Prev</Btn>
            <span style={{ fontSize: 13, color: 'var(--color-text-secondary)', alignSelf: 'center' }}>Page {page} of {meta.last_page}</span>
            <Btn small variant="secondary" onClick={() => setPage((p) => Math.min(meta.last_page, p + 1))} disabled={page >= meta.last_page}>Next →</Btn>
          </div>
        )}
      </TableCard>
      )}

      {/* Customer detail — SharedUI Modal (mobile bottom sheet + scroll lock) */}
      {selected && (
        <Modal
          title={detail?.customer.name ?? selected.name ?? selected.phone}
          onClose={closeDetail}
          maxWidth={480}
          footer={(
            <ModalActions>
              {!editing ? (
                <>
                  <Btn variant="secondary" onClick={() => setEditing(true)}>Edit</Btn>
                  <Btn variant="secondary" onClick={() => detail && setView360Id(detail.customer.id)}>View Customer 360</Btn>
                  <Btn variant="danger" onClick={() => detail && handleDelete(detail.customer)}>Deactivate</Btn>
                  {isOwner && (
                    <Btn variant="danger" onClick={() => detail && void handleErase(detail.customer)}>Erase personal data</Btn>
                  )}
                  <Btn onClick={closeDetail}>Close</Btn>
                </>
              ) : (
                <>
                  <Btn variant="secondary" onClick={() => { setEditing(false); setSaveError(''); }}>Cancel</Btn>
                  <Btn onClick={() => void handleSave()} disabled={saving}>{saving ? 'Saving…' : 'Save Changes'}</Btn>
                </>
              )}
            </ModalActions>
          )}
        >
            {detail?.customer.erasure_requested && (
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-danger)', fontWeight: 700 }}>
                This customer asked to be erased. Erase personal data completes that request.
              </p>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'rgba(183,75,12,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 17, color: 'var(--color-primary)', flexShrink: 0 }}>
                {(detail?.customer.name ?? selected.name ?? '?').charAt(0).toUpperCase()}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)' }}>{selected.phone}</p>
              </div>
            </div>

            {detailLoading ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 120 }}><Spinner /></div>
            ) : detail ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

                {/* KPI strip */}
                <div className="stat-grid" style={{ display: 'grid', '--cols': 'repeat(3, 1fr)', gap: 10 }}>
                  {[
                    { label: 'Total Orders', value: String(detail.customer.orders_count) },
                    { label: 'Loyalty Pts', value: String(detail.customer.loyalty_points ?? 0) },
                    { label: 'Total Spend', value: paidSpend != null ? `MVR ${paidSpend.toFixed(2)}` : '…' },
                  ].map(({ label, value }) => (
                    <div key={label} style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border-light)', borderRadius: 12, padding: '12px 10px', textAlign: 'center' }}>
                      <p style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--color-primary)' }}>{value}</p>
                      <p style={{ margin: '2px 0 0', fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 600 }}>{label}</p>
                    </div>
                  ))}
                </div>

                <GuestNumberNote customer={detail.customer} guests={detail.guest_accounts ?? []} onOpen={(id) => void openDetail({ id } as AdminCustomer)} />

                {/* Info grid */}
                {!editing ? (
                  <>
                    <div data-responsive-grid style={{ display: 'grid', '--cols': '1fr 1fr', gap: 10 }}>
                      {([
                        ['Phone', detail.customer.unverified_phone ? `${detail.customer.unverified_phone} (typed, not verified)` : detail.customer.phone + (detail.customer.phone_unverified ? ' (not verified)' : '')],
                        ['Email', detail.customer.email ?? '—'],
                        ['Tier', detail.customer.tier ?? '—'],
                        ['Joined', fmtDate(detail.customer.created_at)],
                        ['Last Order', fmtDate(detail.customer.last_order_at)],
                        ['Status', detail.customer.is_active ? 'Active' : 'Inactive'],
                        ['SMS Opt-out', detail.customer.sms_opt_out ? 'Yes' : 'No'],
                        ['Last Login', fmtDate(detail.customer.last_login_at)],
                        ['TIN', detail.customer.tin ?? '—'],
                        ['GST Registered', detail.customer.is_gst_registered ? 'Yes' : 'No'],
                      ] as [string, string][]).map(([label, value]) => (
                        <div key={label} style={{ background: 'var(--color-bg)', borderRadius: 8, padding: '8px 10px' }}>
                          <p style={{ color: 'var(--color-text-muted)', margin: '0 0 2px', fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</p>
                          <p style={{ color: 'var(--color-text)', margin: 0, fontWeight: 600, fontSize: 13 }}>{value}</p>
                        </div>
                      ))}
                    </div>
                    {detail.customer.internal_notes && (
                      <div style={{ background: 'var(--color-warning-bg)', border: '1px solid color-mix(in srgb, var(--color-warning) 50%, transparent)', borderRadius: 10, padding: '10px 14px' }}>
                        <p style={{ color: 'var(--color-warning-strong)', margin: '0 0 4px', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', alignItems: 'center' }}><InlineIcon icon={StickyNote} size={12} />Internal Notes</p>
                        <p style={{ color: 'var(--color-warning-strong)', margin: 0, fontSize: 13 }}>{detail.customer.internal_notes}</p>
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {saveError && <ErrorMsg message={saveError} />}
                    {(['name', 'email', 'tin', 'billing_address'] as const).map((key) => (
                      <div key={key}>
                        <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4, textTransform: key === 'tin' ? 'uppercase' : 'capitalize' }}>{key === 'billing_address' ? 'Billing address' : key === 'tin' ? 'TIN' : key}</label>
                        {key === 'billing_address' ? (
                          <textarea style={inputFont({ ...inputStyle, height: 60, resize: 'vertical' })} value={form.billing_address} onChange={(e) => setForm((f) => ({ ...f, billing_address: e.target.value }))} />
                        ) : (
                          <input style={inputFont(inputStyle)} value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
                        )}
                      </div>
                    ))}
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <input type="checkbox" checked={form.is_gst_registered} onChange={(e) => setForm((f) => ({ ...f, is_gst_registered: e.target.checked }))} />
                      GST registered (B2B tax invoices)
                    </label>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', display: 'block', marginBottom: 4 }}>Internal Notes</label>
                      <textarea style={inputFont({ ...inputStyle, height: 80, resize: 'vertical' })} value={form.internal_notes} onChange={(e) => setForm((f) => ({ ...f, internal_notes: e.target.value }))} />
                    </div>
                    <div style={{ display: 'flex', gap: 20 }}>
                      {([['Active', 'is_active'], ['SMS opt-out', 'sms_opt_out']] as [string, 'is_active' | 'sms_opt_out'][]).map(([label, key]) => (
                        <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                          <input type="checkbox" checked={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))} />
                          {label}
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {detail && !editing && (
                  <CustomerCreditSection customerId={detail.customer.id} />
                )}

                {!editing && detail && (
                  <div style={{ background: 'var(--color-warning-bg)', border: '1px solid color-mix(in srgb, var(--color-warning) 45%, transparent)', borderRadius: 12, padding: '14px 16px' }}>
                    <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-warning-strong)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      Account Identity
                    </p>
                    <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-warning-strong)', lineHeight: 1.5 }}>
                      Phone is the login identity. Change it here if the customer got a new SIM, or merge duplicate accounts into this one.
                    </p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <Btn small variant="secondary" onClick={openPhoneModal}>Change Phone</Btn>
                      <Btn small variant="secondary" onClick={() => { setMergeError(''); setMergeModalOpen(true); }}>Merge Accounts</Btn>
                    </div>
                  </div>
                )}

                {/* Order history */}
                {(detail.orders ?? []).length > 0 && (
                  <div>
                    <p style={{ fontWeight: 700, fontSize: 11, color: 'var(--color-text-muted)', margin: '0 0 10px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Order History</p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {(detail.orders ?? []).map((o) => (
                        <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, padding: '10px 12px', background: 'var(--color-bg)', borderRadius: 10, border: '1px solid var(--color-border-light)' }}>
                          <Link to={`/orders?order=${o.id}`} style={{ fontWeight: 700, color: 'var(--color-primary)', textDecoration: 'none' }}>#{o.order_number}</Link>
                          <span style={{ color: 'var(--color-text-secondary)', fontSize: 12 }}>{o.type?.replace(/_/g, ' ')}</span>
                          <Badge color={['completed', 'paid'].includes(o.status) ? 'green' : o.status === 'cancelled' ? 'red' : 'gray'}>{o.status}</Badge>
                          <span style={{ fontWeight: 700, color: 'var(--color-primary)' }}>MVR {parseFloat(String(o.total)).toFixed(2)}</span>
                          <span style={{ color: 'var(--color-text-muted)', fontSize: 11 }}>{fmtDate(o.created_at)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
        </Modal>
      )}

      {view360Id != null && (
        <Customer360Drawer customerId={view360Id} onClose={() => setView360Id(null)} />
      )}

      {phoneModalOpen && (
      <Modal onClose={() => setPhoneModalOpen(false)} title="Change Phone Number">
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          Current: <strong>{detail?.customer.phone}</strong>. The customer will need to log in again with the new number.
        </p>
        {phoneError && <ErrorMsg message={phoneError} />}
        <Input label="New phone number" placeholder="e.g. 7972434 or +9607972434" value={newPhone} onChange={setNewPhone} />
        <ModalActions>
          <Btn variant="secondary" onClick={() => setPhoneModalOpen(false)}>Cancel</Btn>
          <Btn onClick={() => void handleChangePhone()} disabled={phoneSaving || !newPhone.trim()}>
            {phoneSaving ? 'Saving…' : 'Update Phone'}
          </Btn>
        </ModalActions>
      </Modal>
      )}

      {mergeModalOpen && (
      <Modal onClose={() => setMergeModalOpen(false)} title="Merge Accounts Into This Customer">
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
          Primary account: <strong>{detail?.customer.name ?? detail?.customer.phone}</strong> (#{detail?.customer.id}).
          Search for duplicate accounts to absorb their orders, loyalty, and history.
        </p>
        {mergeError && <ErrorMsg message={mergeError} />}
        <Input
          label="Search duplicate accounts"
          placeholder="Name, phone, or email…"
          value={mergeSearch}
          onChange={(v) => void searchMergeCandidates(v)}
        />
        {mergeSearching && <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '8px 0' }}>Searching…</p>}
        {mergeResults.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflowY: 'auto', marginTop: 8 }}>
            {mergeResults.map((c) => {
              const picked = mergeSelected.some((x) => x.id === c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => toggleMergeCandidate(c)}
                  style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '10px 12px', borderRadius: 10, cursor: 'pointer', textAlign: 'left',
                    border: picked ? '2px solid var(--color-primary)' : '1px solid var(--color-border-light)',
                    background: picked ? 'var(--color-warning-bg)' : 'var(--color-bg)',
                  }}
                >
                  <span>
                    <strong>{c.name ?? '—'}</strong>
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--color-text-secondary)' }}>{c.phone}</span>
                  </span>
                  <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{c.orders_count} orders</span>
                </button>
              );
            })}
          </div>
        )}
        {mergeSelected.length > 0 && (
          <p style={{ margin: '12px 0 0', fontSize: 12, color: 'var(--color-warning-strong)' }}>
            Selected: {mergeSelected.map((c) => `#${c.id}`).join(', ')}
          </p>
        )}
        <ModalActions>
          <Btn variant="secondary" onClick={() => setMergeModalOpen(false)}>Cancel</Btn>
          <Btn variant="danger" onClick={handleMerge} disabled={mergeSaving || mergeSelected.length === 0}>
            {mergeSaving ? 'Merging…' : `Merge ${mergeSelected.length || ''} Account${mergeSelected.length === 1 ? '' : 's'}`}
          </Btn>
        </ModalActions>
      </Modal>
      )}
    </div>

    </PageShell>
  );
}

export default CustomersPage;
