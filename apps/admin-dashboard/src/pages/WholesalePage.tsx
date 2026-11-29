import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Store } from 'lucide-react';
import { usePageTitle } from '../hooks/usePageTitle';
import {
  PageHeader, PageShell, TableCard, Badge, Btn, Modal, ModalActions,
  Pagination, EmptyState, Spinner, ErrorMsg, Input,
} from '../components/SharedUI';
import { SortFilterHead, useSortFilter } from '../components/TableControls';
import { CustomerSearch } from '../components/CustomerSearch';
import {
  createTradeAccount,
  fetchShopHoldings,
  fetchTradeAccounts,
  type ShopHolding,
  type TradeAccount,
} from '../api';
import { mvr } from '../components/wholesale/count';
import { useCurrentUserPermissions } from '../hooks/usePermissions';

const SETTLEMENT_LABEL: Record<string, string> = {
  sale_or_return: 'Sells for you',
  firm_sale: 'Buys outright',
};

const BILLING_LABEL: Record<string, string> = {
  weekly: 'Every week',
  fortnightly: 'Every two weeks',
  monthly: 'Every month',
  per_delivery: 'Each delivery',
};

export default function WholesalePage() {
  usePageTitle('Wholesale');
  const navigate = useNavigate();
  const { can } = useCurrentUserPermissions();
  const canManage = can('trade.manage_accounts');

  const [accounts, setAccounts] = useState<TradeAccount[]>([]);
  // What each shop holds and owes, beside its name (wholesale audit, 2026-11-30).
  const [now, setNow] = useState<Record<number, ShopHolding>>({});
  const accountCtl = useSortFilter(accounts, [
    { key: 'shop', label: 'Shop', get: (a) => [a.shop_name, a.contact_name, a.contact_phone].filter(Boolean).join(' ') },
    { key: 'customer', label: 'Phone', get: (a) => a.contact_phone ?? a.customer?.phone },
    { key: 'has', label: 'Has of ours', kind: 'number', get: (a) => (now[a.id]?.at_shop_laar ?? 0) / 100 },
    { key: 'owes', label: 'Owes', kind: 'number', get: (a) => ((now[a.id]?.owed_laar ?? 0) + (now[a.id]?.sold_unbilled_laar ?? 0)) / 100 },
    { key: 'commission', label: 'Commission', kind: 'number', get: (a) => (a.default_discount_bp ?? 0) / 100 },
    { key: 'pay', label: 'Kind', kind: 'select', get: (a) => SETTLEMENT_LABEL[a.settlement_mode] ?? a.settlement_mode },
    { key: 'billing', label: 'Billing', kind: 'select', get: (a) => BILLING_LABEL[a.billing_cycle] ?? a.billing_cycle },
    { key: 'credit', label: 'Credit', kind: 'select', get: (a) => (a.customer?.credit_enabled ? (a.customer.credit_status ?? 'active') : 'Credit off') },
    { key: 'status', label: 'Status', kind: 'select', get: (a) => (a.is_active ? 'Active' : 'Inactive') },
  ], 'wholesale-accounts');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [activeOnly, setActiveOnly] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [shopName, setShopName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  // One step: a shop with no customer record yet, its commission and its credit limit.
  const [isNew, setIsNew] = useState(true);
  const [newPhone, setNewPhone] = useState('');
  const [commission, setCommission] = useState('');
  const [limit, setLimit] = useState('');
  const [buys, setBuys] = useState(false);
  const canCredit = can('customers.credit.manage');
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchTradeAccounts({
        page,
        search: search || undefined,
        active: activeOnly ? true : undefined,
      });
      setAccounts(res.data ?? []);
      setLastPage(res.meta?.last_page ?? 1);
      setTotal(res.meta?.total ?? 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [page, search, activeOnly]);

  useEffect(() => {
    void fetchShopHoldings()
      .then((res) => setNow(Object.fromEntries((res.shops ?? []).map((s) => [s.trade_account_id, s]))))
      .catch(() => undefined);
  }, []);

  const handleCreate = async () => {
    if (!shopName.trim()) {
      setCreateError('Type the shop name.');
      return;
    }
    if (isNew ? !newPhone.trim() : !customerId) {
      setCreateError(isNew ? 'Type the shop\'s phone number.' : 'Pick the customer record for this shop.');
      return;
    }
    setSaving(true);
    setCreateError('');
    try {
      const res = await createTradeAccount({
        ...(isNew ? { new_customer_phone: newPhone.trim() } : { customer_id: customerId ?? undefined }),
        shop_name: shopName.trim(),
        contact_name: contactName.trim() || null,
        contact_phone: contactPhone.trim() || (isNew ? newPhone.trim() : '') || null,
        settlement_mode: buys ? 'firm_sale' : 'sale_or_return',
        ...(commission.trim() !== '' ? { default_discount_bp: Math.round(Number(commission) * 100) } : {}),
        ...(canCredit && Number(limit) > 0 ? { credit_limit_mvr: Number(limit) } : {}),
      });
      setCreateOpen(false);
      setCustomerId(null);
      setShopName('');
      setContactName('');
      setContactPhone('');
      setNewPhone('');
      setCommission('');
      setLimit('');
      navigate(`/wholesale/${res.trade_account.id}`);
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        section="Manage"
        title="Shops we supply"
        subtitle={`${total} trade account${total !== 1 ? 's' : ''}`}
        action={canManage ? (
          <Btn onClick={() => setCreateOpen(true)}>
            <Store size={16} style={{ marginRight: 6 }} />
            Add shop
          </Btn>
        ) : undefined}
      />

      {error && <ErrorMsg message={error} />}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16, alignItems: 'center' }}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(searchInput.trim());
          }}
          style={{ display: 'flex', gap: 8, flex: 1, minWidth: 220 }}
        >
          <Input
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search shop or contact…"
            style={{ flex: 1 }}
          />
          <Btn type="submit" variant="secondary">Search</Btn>
        </form>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => { setActiveOnly(e.target.checked); setPage(1); }}
          />
          Active only
        </label>
      </div>

      {loading ? <Spinner /> : (
        <TableCard>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <SortFilterHead controls={accountCtl} allRows={accounts} thStyle={{ padding: '10px 16px', letterSpacing: '0.06em', background: 'transparent' }} />
            <tbody>
              {accounts.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <EmptyState>No trade accounts yet. Add a shop we supply on sale-or-return or firm sale.</EmptyState>
                  </td>
                </tr>
              ) : accountCtl.rows.map((a) => (
                <tr key={a.id} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                  <td style={{ padding: '12px 16px' }}>
                    <Link
                      to={`/wholesale/${a.id}`}
                      style={{ fontWeight: 600, fontSize: 14, color: 'var(--color-primary)', textDecoration: 'none' }}
                    >
                      {a.shop_name}
                    </Link>
                    {a.delivers_today && (
                      <span style={{ marginLeft: 8, verticalAlign: 'middle' }}><Badge color="rust">Delivers today</Badge></span>
                    )}
                    {a.contact_name && (
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 2 }}>
                        {a.contact_name}
                        {a.contact_phone ? ` · ${a.contact_phone}` : ''}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13 }}>
                    {a.contact_phone ?? a.customer?.phone ?? '—'}
                    {a.customer && !a.customer.is_shop && (
                      <div style={{ fontSize: 12 }}>
                        <Link to={`/customers?customer=${a.customer.id}`} style={{ color: 'var(--color-primary)', textDecoration: 'none' }}>Also a customer</Link>
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13, whiteSpace: 'nowrap' }}>
                    {now[a.id] ? (now[a.id].pieces > 0 ? `${now[a.id].pieces} pcs · ${mvr(now[a.id].at_shop_laar)}` : 'Nothing') : '…'}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13, whiteSpace: 'nowrap' }}>
                    {now[a.id] ? (
                      <>
                        <span style={{ fontWeight: 600, color: now[a.id].owed_laar > 0 ? 'var(--color-danger)' : 'var(--color-text)' }}>{mvr(now[a.id].owed_laar)}</span>
                        {now[a.id].sold_unbilled_laar > 0 && (
                          <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>+ {mvr(now[a.id].sold_unbilled_laar)} to bill</div>
                        )}
                      </>
                    ) : '…'}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13, whiteSpace: 'nowrap' }}>
                    {a.default_discount_bp ? `${a.default_discount_bp / 100}%` : 'Own prices'}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
                    {SETTLEMENT_LABEL[a.settlement_mode] ?? a.settlement_mode}
                  </td>
                  <td style={{ padding: '12px 16px', fontSize: 13, color: 'var(--color-text-secondary)' }}>
                    {BILLING_LABEL[a.billing_cycle] ?? a.billing_cycle}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    {a.customer?.credit_enabled ? (
                      <Badge color="green">{a.customer.credit_status ?? 'active'}</Badge>
                    ) : (
                      <Link to={`/wholesale/${a.id}`} style={{ textDecoration: 'none' }}><Badge color="orange">No limit: set one</Badge></Link>
                    )}
                  </td>
                  <td style={{ padding: '12px 16px' }}>
                    <Badge color={a.is_active ? 'green' : 'gray'}>{a.is_active ? 'Active' : 'Inactive'}</Badge>
                    <div style={{ marginTop: 6 }}>
                      <Btn small variant="secondary" onClick={() => navigate(`/wholesale/${a.id}`)}>Edit</Btn>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {lastPage > 1 && (
            <Pagination page={page} totalPages={lastPage} onChange={setPage} />
          )}
        </TableCard>
      )}

      {createOpen && (
        <Modal title="Add a shop we supply" onClose={() => setCreateOpen(false)}>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            Name, phone, commission and credit limit, and the shop is ready to send to.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <label style={labelStyle}>Shop name</label>
              <Input value={shopName} onChange={setShopName} placeholder="e.g. Island Mart Hulhumalé" />
            </div>
            <div>
              <label style={labelStyle}>How they work with you</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Btn small variant={!buys ? 'primary' : 'secondary'} aria-pressed={!buys} onClick={() => setBuys(false)}>Sells for you</Btn>
                <Btn small variant={buys ? 'primary' : 'secondary'} aria-pressed={buys} onClick={() => setBuys(true)}>Buys from you</Btn>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
                {buys
                  ? 'A reseller: everything you send is theirs and is billed at once. No count, no returns.'
                  : 'The goods stay yours until sold. You count at each visit and bill only what sold.'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn small variant={isNew ? 'primary' : 'secondary'} aria-pressed={isNew} onClick={() => setIsNew(true)}>A new shop</Btn>
              <Btn small variant={!isNew ? 'primary' : 'secondary'} aria-pressed={!isNew} onClick={() => setIsNew(false)}>Already a customer</Btn>
            </div>
            {isNew ? (
              <div>
                <label style={labelStyle}>Shop's phone</label>
                <Input value={newPhone} onChange={setNewPhone} placeholder="7xxxxxx" inputMode="tel" />
              </div>
            ) : (
              <div>
                <label style={labelStyle}>Customer</label>
                <CustomerSearch
                  value={customerId}
                  onChange={(id) => setCustomerId(id)}
                  placeholder="Search by name or phone…"
                />
              </div>
            )}
            <div className="form-grid-2" style={{ display: 'grid', '--cols': '1fr 1fr', gap: 12 }}>
              <div>
                <label style={labelStyle}>{buys ? 'Usual discount off the selling price (%)' : 'Usual commission the shop keeps (%)'}</label>
                <Input type="number" min={0} max={100} step={0.5} value={commission} onChange={setCommission} placeholder="e.g. 15" />
              </div>
              {canCredit && (
                <div>
                  <label style={labelStyle}>Credit limit (MVR)</label>
                  <Input type="number" min={0} value={limit} onChange={setLimit} placeholder="e.g. 5000" />
                </div>
              )}
            </div>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
              The credit limit is the most the shop may owe and hold of ours together. Nothing can be sent to a shop without one.
              A different commission on some items? After creating, set it on the shop&apos;s page under Rates by item.
            </p>
            <div className="form-grid-2" style={{ display: 'grid', '--cols': '1fr 1fr', gap: 12 }}>
              <div>
                <label style={labelStyle}>Contact name (optional)</label>
                <Input value={contactName} onChange={setContactName} />
              </div>
              <div>
                <label style={labelStyle}>Contact phone (optional)</label>
                <Input value={contactPhone} onChange={setContactPhone} />
              </div>
            </div>
            {createError && <ErrorMsg message={createError} />}
          </div>
          <ModalActions>
            <Btn variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Btn>
            <Btn onClick={() => void handleCreate()} disabled={saving}>
              {saving ? 'Saving…' : 'Create account'}
            </Btn>
          </ModalActions>
        </Modal>
      )}
    </PageShell>
  );
}

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--color-text-secondary)',
  marginBottom: 6,
};
