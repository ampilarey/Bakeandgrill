import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { usePageTitle } from '../hooks/usePageTitle';
import { ShopNowCard } from '../components/wholesale/ShopNowCard';
import {
  PageHeader, PageShell, TableCard, Badge, Btn, Modal, ModalActions,
  EmptyState, Spinner, ErrorMsg, Input,
} from '../components/SharedUI';
import {
  createTradePrice,
  deactivateTradeAccount,
  deleteTradePrice,
  fetchAdminItems,
  fetchResolvedTradePrices,
  fetchTradeAccount,
  fetchTradePrices,
  updateCustomerCredit,
  updateTradeAccount,
  type MenuItem,
  type ResolvedTradePriceRow,
  type TradeAccount,
  type TradeBillingCycle,
  type TradeMissingPolicy,
  type TradePriceSource,
  type TradeSettlementMode,
} from '../api';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { inputFont } from '../utils/cssVars';

const SETTLEMENT_OPTIONS: { value: TradeSettlementMode; label: string; help: string }[] = [
  {
    value: 'sale_or_return',
    label: 'Sells for you (pays only for what sells)',
    help: 'The goods stay yours until sold. You count at each visit and bill what sold; unsold goods can stay or come back.',
  },
  {
    value: 'firm_sale',
    label: 'Buys from you (pays for everything delivered)',
    help: 'A reseller. The goods are theirs once sent and the whole delivery is billed at once: no count, no returns.',
  },
];

const BILLING_OPTIONS: { value: TradeBillingCycle; label: string }[] = [
  { value: 'weekly', label: 'Every week' },
  { value: 'fortnightly', label: 'Every two weeks' },
  { value: 'monthly', label: 'Every month' },
  { value: 'per_delivery', label: 'Each delivery' },
];

const MISSING_OPTIONS: { value: TradeMissingPolicy; label: string }[] = [
  { value: 'charge', label: 'Charge them' },
  { value: 'write_off', label: 'Our loss' },
  { value: 'dispute', label: 'Ask me each time' },
];

const WEEKDAYS = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
] as const;

const WEEKDAY_LABEL: Record<string, string> = {
  monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu',
  friday: 'Fri', saturday: 'Sat', sunday: 'Sun',
};

const SOURCE_LABEL: Record<TradePriceSource, string> = {
  account_list: 'set for this item',
  item_wholesale: 'standard wholesale',
  retail_discount: 'shop\'s usual rate',
  none: 'no price',
};

function formatMvrFromLaar(laar: number | null | undefined): string {
  if (laar == null) return '—';
  return `MVR ${(laar / 100).toFixed(2)}`;
}

export default function WholesaleAccountPage() {
  const { id } = useParams<{ id: string }>();
  const accountId = Number(id);
  const navigate = useNavigate();
  const { can } = useCurrentUserPermissions();
  const canManageAccounts = can('trade.manage_accounts');
  const canManagePrices = can('trade.manage_prices');

  const [account, setAccount] = useState<TradeAccount | null>(null);
  const [resolved, setResolved] = useState<ResolvedTradePriceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  const [priceOpen, setPriceOpen] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [itemResults, setItemResults] = useState<MenuItem[]>([]);
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const [priceMvr, setPriceMvr] = useState('');
  const [limitMvr, setLimitMvr] = useState('');
  // An item's own rate for this shop (owner, 2026-11-30: "Shops takes different rates for different items").
  const [rateKind, setRateKind] = useState<'rate' | 'amount' | 'price'>('rate');
  const [keepMvr, setKeepMvr] = useState('');
  const [ratePct, setRatePct] = useState('');
  const [priceError, setPriceError] = useState('');
  const [priceSaving, setPriceSaving] = useState(false);

  usePageTitle(account?.shop_name ?? 'Trade account');

  const load = async () => {
    if (!accountId) return;
    setLoading(true);
    setError('');
    try {
      const [acct, prices] = await Promise.all([
        fetchTradeAccount(accountId),
        fetchResolvedTradePrices(accountId),
      ]);
      setAccount(acct.trade_account);
      setResolved(prices.data ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [accountId]);

  useEffect(() => {
    if (!itemSearch.trim()) {
      setItemResults([]);
      return;
    }
    const t = setTimeout(() => {
      void fetchAdminItems({ search: itemSearch.trim(), per_page: 8 }).then((res) => {
        setItemResults(res.data ?? []);
      }).catch(() => setItemResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [itemSearch]);

  const patch = async (partial: Parameters<typeof updateTradeAccount>[1]) => {
    if (!account) return;
    setSaving(true);
    setSaveMsg('');
    try {
      const res = await updateTradeAccount(account.id, partial);
      setAccount(res.trade_account);
      setSaveMsg('Saved');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /** Stop or allow new sends: the shop's credit goes on hold or back to active, here and not on a customer page. */
  const setSending = async (status: 'active' | 'on_hold') => {
    if (!account?.customer) return;
    setSaving(true);
    setError('');
    try {
      await updateCustomerCredit(account.customer.id, { action: 'set_status', credit_status: status });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivate = async () => {
    if (!account) return;
    if (!window.confirm(`Deactivate ${account.shop_name}? You can still see the history later.`)) return;
    setSaving(true);
    setError('');
    try {
      const res = await deactivateTradeAccount(account.id);
      setAccount(res.trade_account);
    } catch (e) {
      // Wholesale audit, 2026-09-26: a shop that still owes, or still
      // holds our stock, is not closed by accident. Say so, then let the
      // owner insist.
      const payload = (e as { body?: { needs_force?: boolean; message?: string } }).body;
      if (payload?.needs_force) {
        if (window.confirm(`${payload.message ?? 'This shop still owes money.'}\n\nDeactivate anyway?`)) {
          try {
            const res = await deactivateTradeAccount(account.id, true);
            setAccount(res.trade_account);
          } catch (e2) {
            setError((e2 as Error).message);
          }
        }
      } else {
        setError((e as Error).message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAddPrice = async () => {
    if (!account || !selectedItem) {
      setPriceError('Pick a menu item.');
      return;
    }
    const pct = Number(ratePct);
    const mvr = Number(priceMvr);
    if (rateKind === 'rate' && (ratePct.trim() === '' || Number.isNaN(pct) || pct < 0 || pct > 100)) {
      setPriceError('Type the commission as a percentage, 0 to 100.');
      return;
    }
    const keep = Number(keepMvr);
    if (rateKind === 'amount' && (keepMvr.trim() === '' || Number.isNaN(keep) || keep < 0)) {
      setPriceError('Type the amount the shop keeps on each one, in MVR.');
      return;
    }
    if (rateKind === 'price' && (priceMvr.trim() === '' || Number.isNaN(mvr) || mvr < 0)) {
      setPriceError('Enter a price in MVR (0 is allowed).');
      return;
    }
    setPriceSaving(true);
    setPriceError('');
    try {
      await createTradePrice(account.id, rateKind === 'rate'
        ? { item_id: selectedItem.id, commission_bp: Math.round(pct * 100) }
        : rateKind === 'amount'
          ? { item_id: selectedItem.id, commission_laar: Math.round(keep * 100) }
          : { item_id: selectedItem.id, price_laar: Math.round(mvr * 100) });
      setKeepMvr('');
      setPriceOpen(false);
      setSelectedItem(null);
      setPriceMvr('');
      setRatePct('');
      setItemSearch('');
      await load();
    } catch (e) {
      setPriceError((e as Error).message);
    } finally {
      setPriceSaving(false);
    }
  };

  const handleRemoveAccountPrice = async (itemId: number) => {
    if (!account || !canManagePrices) return;
    try {
      const list = await fetchTradePrices(account.id);
      const entry = list.data.find((e) => e.item_id === itemId && e.variant_id == null);
      if (!entry) return;
      if (!window.confirm('Remove what is set for this item? The shop’s usual commission, or the standard wholesale price, will apply instead.')) return;
      await deleteTradePrice(account.id, entry.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const toggleDay = (day: string) => {
    if (!account || !canManageAccounts) return;
    const current = account.delivery_days ?? [];
    const next = current.includes(day)
      ? current.filter((d) => d !== day)
      : [...current, day];
    void patch({ delivery_days: next });
  };

  if (loading) {
    return (
      <PageShell>
        <Spinner />
      </PageShell>
    );
  }

  if (!account) {
    return (
      <PageShell>
        <ErrorMsg message={error || 'Account not found'} />
        <Btn variant="secondary" onClick={() => navigate('/wholesale')}>Back</Btn>
      </PageShell>
    );
  }

  const discountPct = account.default_discount_bp != null
    ? (account.default_discount_bp / 100).toFixed(account.default_discount_bp % 100 === 0 ? 0 : 1)
    : '';

  return (
    <PageShell>
      <div style={{ marginBottom: 8 }}>
        <Link to="/wholesale" style={{ fontSize: 13, color: 'var(--color-primary)', textDecoration: 'none' }}>
          ← All shops
        </Link>
      </div>
      <PageHeader
        section="Manage"
        title={account.shop_name}
        subtitle={account.is_active ? 'Active trade account' : 'Inactive — not used for new deliveries'}
        action={(
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Link to={`/wholesale/${account.id}/invoicing`} style={{ textDecoration: 'none' }}>
              <Btn variant="secondary">Raise invoice</Btn>
            </Link>
            <Link to={`/wholesale/${account.id}/statement`} style={{ textDecoration: 'none' }}>
              <Btn variant="secondary">Statement</Btn>
            </Link>
            {canManageAccounts && account.is_active && (
              <Btn variant="secondary" onClick={() => void handleDeactivate()} disabled={saving}>
                Deactivate
              </Btn>
            )}
          </div>
        )}
      />

      {error && <ErrorMsg message={error} />}
      <ShopNowCard accountId={account.id} />
      {saveMsg && (
        <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--color-success)' }}>{saveMsg}</div>
      )}

      {account.credit_warning && (
        <div
          style={{
            marginBottom: 16,
            padding: '12px 14px',
            background: 'var(--color-warning-bg, var(--color-bg))',
            border: '1px solid var(--color-warning)',
            borderRadius: 8,
            fontSize: 13,
            color: 'var(--color-text)',
            lineHeight: 1.5,
          }}
        >
          This shop has no credit limit yet, so nothing can be sent to it. Set one under Credit limit below.
          {account.customer && (
            <>
              {' '}
              <span />
            </>
          )}
        </div>
      )}

      <div
        data-responsive-grid
        style={{ display: 'grid', '--cols': 'minmax(0, 1fr) minmax(0, 1fr)', gap: 20, marginBottom: 28 }}
      >
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 style={sectionTitle}>Shop details</h2>
          <p style={{ ...helpStyle, margin: 0 }}>Change any box here; it saves when you leave the box.</p>

          <Field label="Shop name">
            <Input
              value={account.shop_name}
              disabled={!canManageAccounts}
              onChange={(v) => setAccount({ ...account, shop_name: v })}
              onBlur={() => canManageAccounts && void patch({ shop_name: account.shop_name })}
            />
          </Field>

          <div className="form-grid-2" style={{ display: 'grid', '--cols': '1fr 1fr', gap: 12 }}>
            <Field label="Contact name">
              <Input
                value={account.contact_name ?? ''}
                disabled={!canManageAccounts}
                onChange={(v) => setAccount({ ...account, contact_name: v })}
                onBlur={() => canManageAccounts && void patch({ contact_name: account.contact_name || null })}
              />
            </Field>
            <Field label="Contact phone">
              <Input
                value={account.contact_phone ?? ''}
                disabled={!canManageAccounts}
                onChange={(v) => setAccount({ ...account, contact_phone: v })}
                onBlur={() => canManageAccounts && void patch({ contact_phone: account.contact_phone || null })}
              />
            </Field>
          </div>

          <Field label="How they settle">
            <select
              value={account.settlement_mode}
              disabled={!canManageAccounts}
              onChange={(e) => void patch({ settlement_mode: e.target.value as TradeSettlementMode })}
              style={inputFont(selectStyle)}
            >
              {SETTLEMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <p style={helpStyle}>
              {SETTLEMENT_OPTIONS.find((o) => o.value === account.settlement_mode)?.help}
            </p>
          </Field>

          <Field label="When we bill them">
            <select
              value={account.billing_cycle}
              disabled={!canManageAccounts}
              onChange={(e) => void patch({ billing_cycle: e.target.value as TradeBillingCycle })}
              style={inputFont(selectStyle)}
            >
              {BILLING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            <p style={helpStyle}>
              When this comes round and there are reconciled deliveries not yet invoiced, the owners get a text.
            </p>
          </Field>

          <Field label="Payment due (days)">
            <Input
              type="number"
              min={7}
              max={90}
              placeholder={`Same as customer (${account.customer?.credit_payment_terms_days ?? 30})`}
              value={account.payment_terms_days ?? ''}
              disabled={!canManageAccounts}
              onChange={(v) => {
                setAccount({
                  ...account,
                  payment_terms_days: v === '' ? null : Number(v),
                });
              }}
              onBlur={() => canManageAccounts && void patch({ payment_terms_days: account.payment_terms_days })}
            />
            <p style={helpStyle}>
              Currently using {account.resolved_payment_terms_days} days
              {account.payment_terms_days == null ? ' (from the customer record)' : ''}. Between 7 and 90 days, the same range as customer credit.
            </p>
          </Field>

          <Field label="If they lose it or don’t return it">
            <select
              value={account.missing_policy}
              disabled={!canManageAccounts}
              onChange={(e) => void patch({ missing_policy: e.target.value as TradeMissingPolicy })}
              style={inputFont(selectStyle)}
            >
              {MISSING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </Field>

          <Field label="Shop's commission (% of the selling price)">
            <Input
              type="number"
              min={0}
              max={100}
              step={0.1}
              placeholder="Leave blank if every item has its own price"
              value={discountPct}
              disabled={!canManageAccounts}
              onChange={(v) => {
                if (v === '') {
                  setAccount({ ...account, default_discount_bp: null });
                  return;
                }
                const pct = Number(v);
                if (Number.isNaN(pct)) return;
                setAccount({ ...account, default_discount_bp: Math.round(pct * 100) });
              }}
              onBlur={() => canManageAccounts && void patch({ default_discount_bp: account.default_discount_bp })}
            />
            <p style={helpStyle}>
              What the shop keeps from each one it sells. At 15%, a dish you sell for MVR 100 earns the
              shop MVR 15 and it pays you MVR 85. An item with its own price in the price list below, or
              a standard wholesale price, uses that price instead. Never follows weekend offers or daily specials.
            </p>
          </Field>

          <Field label="Usual delivery days">
            <p style={{ ...helpStyle, margin: '0 0 8px' }}>Shops due today are flagged in the Shops list.</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {WEEKDAYS.map((day) => {
                const on = (account.delivery_days ?? []).includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    disabled={!canManageAccounts}
                    onClick={() => toggleDay(day)}
                    style={{
                      minHeight: 32,
                      padding: '4px 12px',
                      borderRadius: 8,
                      border: `1px solid ${on ? 'var(--color-primary)' : 'var(--color-border)'}`,
                      background: on ? 'var(--color-tone-rust-bg)' : 'transparent',
                      color: on ? 'var(--color-primary)' : 'var(--color-text-secondary)',
                      fontWeight: 600,
                      fontSize: 12,
                      cursor: canManageAccounts ? 'pointer' : 'default',
                    }}
                  >
                    {WEEKDAY_LABEL[day]}
                  </button>
                );
              })}
            </div>
          </Field>

          <Field label="Notes">
            <textarea
              value={account.notes ?? ''}
              disabled={!canManageAccounts}
              rows={3}
              onChange={(e) => setAccount({ ...account, notes: e.target.value })}
              onBlur={() => canManageAccounts && void patch({ notes: account.notes || null })}
              style={inputFont({
                width: '100%',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid var(--color-border)',
                background: 'var(--color-bg)',
                color: 'var(--color-text)',
                fontSize: 13,
                fontFamily: 'inherit',
                resize: 'vertical',
              })}
            />
          </Field>
        </section>

        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 style={sectionTitle}>Credit limit</h2>
          <div
            style={{
              padding: 16,
              border: '1px solid var(--color-border)',
              borderRadius: 10,
              background: 'var(--color-bg)',
            }}
          >
            {account.customer ? (
              <>
                <div style={{ fontWeight: 600, marginBottom: 8, display: account.customer.is_shop ? 'none' : undefined }}>
                  <Link
                    to={`/customers?customer=${account.customer.id}`}
                    style={{ color: 'var(--color-primary)', textDecoration: 'none' }}
                  >
                    {account.customer.name ?? account.customer.phone}
                  </Link>
                </div>
                <dl style={{ margin: 0, display: 'grid', gap: 8, fontSize: 13 }}>
                  <Row
                    label="Sending"
                    value={!account.customer.credit_enabled ? 'No limit yet' : account.customer.credit_status === 'active' ? 'Allowed' : 'Stopped'}
                  />
                  <Row label="Limit" value={formatMvrFromLaar(account.customer.credit_limit_laar)} />
                  <Row label="Balance owed" value={formatMvrFromLaar(account.customer.credit_balance_laar)} />
                  {(account.customer.credit_in_hand_laar ?? 0) > 0 && (
                    <Row label="In credit (comes off the next invoice)" value={formatMvrFromLaar(account.customer.credit_in_hand_laar)} />
                  )}
                </dl>
                {can('customers.credit.manage') && (
                  <div style={{ marginTop: 12 }}>
                    <label style={labelStyle}>{account.customer.credit_enabled ? 'Change the credit limit (MVR)' : 'Set a credit limit (MVR) to start sending'}</label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <Input type="number" min={1} value={limitMvr} onChange={setLimitMvr} placeholder="e.g. 5000" style={{ flex: '1 1 140px' }} />
                      <Btn disabled={saving || !(Number(limitMvr) > 0)} onClick={() => { void patch({ credit_limit_mvr: Number(limitMvr) }).then(() => setLimitMvr('')); }}>
                        Save limit
                      </Btn>
                    </div>
                  </div>
                )}
                {can('customers.credit.manage') && account.customer.credit_enabled && (
                  <div style={{ marginTop: 12 }}>
                    {account.customer.credit_status === 'active' ? (
                      <Btn variant="danger-outline" disabled={saving} onClick={() => void setSending('on_hold')}>Stop sending to this shop</Btn>
                    ) : (
                      <Btn disabled={saving} onClick={() => void setSending('active')}>Allow sending again</Btn>
                    )}
                  </div>
                )}
                <p style={{ ...helpStyle, marginTop: 12 }}>
                  The limit is the most this shop may owe and hold of yours together. Stopping keeps what it owes and
                  holds as it is; only new sends are refused.
                  {account.customer.is_shop ? '' : ' This shop is also one of your customers, so it stays in the customer list too.'}
                </p>
              </>
            ) : (
              <EmptyState>No customer linked</EmptyState>
            )}
          </div>
        </section>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <div>
          <h2 style={{ ...sectionTitle, margin: 0 }}>Rates by item</h2>
          <p style={{ ...helpStyle, margin: '4px 0 0' }}>
            What this shop pays you for each item. An item with no rate of its own uses the shop&apos;s usual commission above.
          </p>
        </div>
        {canManagePrices && (
          <Btn onClick={() => setPriceOpen(true)}>Set an item&apos;s rate</Btn>
        )}
      </div>

      <TableCard>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {['Item', 'Shop pays you', 'Shop keeps', 'From', ''].map((h) => (
                <th
                  key={h || 'actions'}
                  style={{
                    padding: '10px 16px',
                    textAlign: 'left',
                    fontSize: 11,
                    fontWeight: 700,
                    color: 'var(--color-text-muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    borderBottom: '1px solid var(--color-border)',
                  }}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {resolved.length === 0 ? (
              <tr>
                <td colSpan={5}>
                  <EmptyState>No active menu items to price.</EmptyState>
                </td>
              </tr>
            ) : resolved.map((row) => (
              <tr key={`${row.item_id}-${row.variant_id ?? 'base'}`} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                <td style={{ padding: '12px 16px', fontSize: 13, fontWeight: 600 }}>
                  {row.item_name}
                  {row.sku && (
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)', fontWeight: 400 }}>{row.sku}</div>
                  )}
                </td>
                <td style={{ padding: '12px 16px', fontSize: 13 }}>
                  {row.found ? formatMvrFromLaar(row.price_laar) : (
                    <span style={{ color: 'var(--color-danger)' }}>No price</span>
                  )}
                </td>
                <td style={{ padding: '12px 16px', fontSize: 13, whiteSpace: 'nowrap' }}>
                  {keeps(row)}
                </td>
                <td style={{ padding: '12px 16px' }}>
                  <SourceBadge source={row.source} />
                </td>
                <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                  {canManagePrices && row.has_account_entry && (
                    <Btn small variant="danger-outline" onClick={() => void handleRemoveAccountPrice(row.item_id)}>
                      Clear
                    </Btn>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableCard>

      {priceOpen && (
        <Modal title="Set an item’s rate for this shop" onClose={() => setPriceOpen(false)}>
          <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
            For this shop and this item only. It replaces the shop&apos;s usual commission and the standard wholesale price.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Field label="Menu item">
              {selectedItem ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong style={{ flex: 1 }}>{selectedItem.name}</strong>
                  <Btn variant="secondary" onClick={() => setSelectedItem(null)}>Change</Btn>
                </div>
              ) : (
                <>
                  <Input
                    value={itemSearch}
                    onChange={setItemSearch}
                    placeholder="Search menu…"
                  />
                  {itemResults.length > 0 && (
                    <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, border: '1px solid var(--color-border)', borderRadius: 8 }}>
                      {itemResults.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => { setSelectedItem(item); setItemSearch(''); setItemResults([]); }}
                            style={{
                              width: '100%',
                              textAlign: 'left',
                              padding: '10px 12px',
                              border: 'none',
                              background: 'transparent',
                              cursor: 'pointer',
                              fontSize: 13,
                              color: 'var(--color-text)',
                            }}
                          >
                            {item.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </Field>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn small variant={rateKind === 'rate' ? 'primary' : 'secondary'} aria-pressed={rateKind === 'rate'} onClick={() => setRateKind('rate')}>A commission (%)</Btn>
              <Btn small variant={rateKind === 'amount' ? 'primary' : 'secondary'} aria-pressed={rateKind === 'amount'} onClick={() => setRateKind('amount')}>An amount each (MVR)</Btn>
              <Btn small variant={rateKind === 'price' ? 'primary' : 'secondary'} aria-pressed={rateKind === 'price'} onClick={() => setRateKind('price')}>A fixed price</Btn>
            </div>
            {rateKind === 'rate' ? (
              <Field label="Commission the shop keeps on this item (%)">
                <Input type="number" min={0} max={100} step="0.5" value={ratePct} onChange={setRatePct} placeholder="e.g. 20" />
                <p style={helpStyle}>
                  {selectedItem && ratePct.trim() !== '' && !Number.isNaN(Number(ratePct))
                    ? `Sells for MVR ${Number(selectedItem.base_price).toFixed(2)}: the shop keeps MVR ${(Number(selectedItem.base_price) * Number(ratePct) / 100).toFixed(2)} and pays you MVR ${(Number(selectedItem.base_price) * (1 - Number(ratePct) / 100)).toFixed(2)}.`
                    : 'Worked out from the item’s selling price, so it follows a price change. Each size uses its own price.'}
                </p>
              </Field>
            ) : rateKind === 'amount' ? (
              <Field label="What the shop keeps on each one sold (MVR)">
                <Input type="number" min={0} step="0.01" value={keepMvr} onChange={setKeepMvr} placeholder="e.g. 5" />
                <p style={helpStyle}>
                  {selectedItem && keepMvr.trim() !== '' && !Number.isNaN(Number(keepMvr))
                    ? `Sells for MVR ${Number(selectedItem.base_price).toFixed(2)}: the shop keeps MVR ${Number(keepMvr).toFixed(2)} and pays you MVR ${Math.max(0, Number(selectedItem.base_price) - Number(keepMvr)).toFixed(2)}.`
                    : 'A pack that sells for 65 with 5 here: the shop pays you 60. It follows the selling price.'}
                </p>
              </Field>
            ) : (
              <Field label="What the shop pays you for one (MVR)">
                <Input type="number" min={0} step="0.01" value={priceMvr} onChange={setPriceMvr} placeholder="0.00" />
                <p style={helpStyle}>Stays the same when the selling price changes.</p>
              </Field>
            )}
            {priceError && <ErrorMsg message={priceError} />}
          </div>
          <ModalActions>
            <Btn variant="secondary" onClick={() => setPriceOpen(false)}>Cancel</Btn>
            <Btn onClick={() => void handleAddPrice()} disabled={priceSaving}>
              {priceSaving ? 'Saving…' : 'Save'}
            </Btn>
          </ModalActions>
        </Modal>
      )}
    </PageShell>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label style={labelStyle}>{label}</label>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <dt style={{ color: 'var(--color-text-muted)' }}>{label}</dt>
      <dd style={{ margin: 0, fontWeight: 600 }}>{value}</dd>
    </div>
  );
}

/** What the shop keeps on a row: its rate, or the gap between the selling price and a fixed price. */
function keeps(row: ResolvedTradePriceRow): string {
  if (!row.found) return '—';
  if (row.commission_laar != null) return `MVR ${(row.commission_laar / 100).toFixed(2)} each`;
  if (row.commission_percent != null) return `${row.commission_percent}%`;
  if (row.retail_laar && row.price_laar != null && row.retail_laar > 0) {
    const gap = row.retail_laar - row.price_laar;
    return `MVR ${(gap / 100).toFixed(2)} (${Math.round((gap / row.retail_laar) * 100)}%)`;
  }
  return '—';
}

function SourceBadge({ source }: { source: TradePriceSource }) {
  const color =
    source === 'account_list' ? 'green'
      : source === 'item_wholesale' ? 'orange'
        : source === 'retail_discount' ? 'gray'
          : 'red';
  return <Badge color={color}>{SOURCE_LABEL[source]}</Badge>;
}

const sectionTitle: React.CSSProperties = {
  fontSize: 16,
  fontWeight: 700,
  color: 'var(--color-text)',
  margin: '0 0 4px',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--color-text-secondary)',
  marginBottom: 6,
};

const helpStyle: React.CSSProperties = {
  margin: '6px 0 0',
  fontSize: 12,
  color: 'var(--color-text-muted)',
  lineHeight: 1.45,
};

const selectStyle: React.CSSProperties = {
  width: '100%',
  minHeight: 44,
  padding: '0 12px',
  borderRadius: 8,
  border: '1px solid var(--color-border)',
  background: 'var(--color-surface, var(--color-bg))',
  color: 'var(--color-text)',
  fontSize: 13,
  fontFamily: 'inherit',
};
