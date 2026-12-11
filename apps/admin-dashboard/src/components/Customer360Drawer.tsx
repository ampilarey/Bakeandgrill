import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  fetchCustomerGrowthSummary, fetchCustomerActivity,
  attachCustomerTag, detachCustomerTag, addCustomerFollowUpNote, sendCustomerSms,
  updateAdminCustomer,
  type CustomerGrowthSummary, type CustomerActivityEvent,
} from '../api';
import { Badge, Btn, ErrorMsg, Input, Spinner, useDialogChrome } from './SharedUI';
import { CustomerCreditSection } from './CustomerCreditSection';
import { DATE_BOX } from './labels/ExpiryChips';
import { CustomerDepositSection } from './CustomerDepositSection';
import { useCurrentUserPermissions } from '../hooks/usePermissions';
import { smsCharCount } from '../utils/smsCharCount';
import { inputFont } from '../utils/cssVars';

function timelineEventPath(ev: CustomerActivityEvent): string | null {
  if (!ev.source_id) return null;
  if (ev.type.startsWith('order_')) return `/orders?order=${ev.source_id}`;
  if (ev.type.startsWith('invoice_') || ev.type === 'invoice') return `/finance/invoices?invoice=${ev.source_id}`;
  if (ev.type === 'review' || ev.type.startsWith('review_')) return `/customers/reviews`;
  return null;
}

const BADGE_MAP: Record<string, { label: string; color: string }> = {
  vip: { label: 'VIP', color: 'yellow' },
  new: { label: 'New', color: 'green' },
  returning: { label: 'Returning', color: 'brown' },
  dormant: { label: 'Dormant', color: 'gray' },
  credit: { label: 'Credit', color: 'orange' },
  sms_off: { label: 'SMS off', color: 'red' },
  incomplete: { label: 'Incomplete', color: 'gray' },
};

type Props = {
  customerId: number;
  onClose: () => void;
};

/** Account → Messages, as the customer named them (iruali import plan, feature 5). */
const MESSAGE_KIND_NAMES: Record<string, string> = { orders: 'Order updates', delivery: 'Delivery updates', offers: 'Offers and news' };

export function Customer360Drawer({ customerId, onClose }: Props) {
  const { can } = useCurrentUserPermissions();
  const [summary, setSummary] = useState<CustomerGrowthSummary | null>(null);
  const [timeline, setTimeline] = useState<CustomerActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tagName, setTagName] = useState('');
  const [followNote, setFollowNote] = useState('');
  const [smsMessage, setSmsMessage] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);

  const reload = async () => {
    setLoading(true);
    setError('');
    try {
      const [s, a] = await Promise.all([
        fetchCustomerGrowthSummary(customerId),
        fetchCustomerActivity(customerId),
      ]);
      setSummary(s.summary);
      setTimeline(a.timeline ?? []);
      const dob = (s.summary.profile as { date_of_birth?: string | null }).date_of_birth;
      setDateOfBirth(dob ?? '');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void reload(); }, [customerId]);

  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialogChrome(onClose, panelRef, closeRef);

  const profile = summary?.profile as {
    name?: string;
    phone?: string;
    email?: string;
    internal_notes?: string;
    date_of_birth?: string | null;
    email_verified?: boolean;
    message_choices?: Record<string, { sms: boolean; email: boolean; locked: boolean }>;
  } | undefined;

  const handleSaveDob = async () => {
    setSaving(true);
    setActionError('');
    try {
      await updateAdminCustomer(customerId, { date_of_birth: dateOfBirth || null });
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleAddTag = async () => {
    if (!tagName.trim()) return;
    setSaving(true);
    setActionError('');
    try {
      await attachCustomerTag(customerId, { name: tagName.trim() });
      setTagName('');
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleFollowUp = async () => {
    if (!followNote.trim()) return;
    setSaving(true);
    setActionError('');
    try {
      await addCustomerFollowUpNote(customerId, { note: followNote.trim() });
      setFollowNote('');
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const smsInfo = useMemo(() => smsCharCount(smsMessage), [smsMessage]);

  const handleSendSms = async () => {
    if (!smsMessage.trim()) return;
    setSaving(true);
    setActionError('');
    try {
      await sendCustomerSms(customerId, smsMessage.trim());
      setSmsMessage('');
      await reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  /*
   * This is the full customer record, opened mid-conversation at the counter,
   * and the layout audit (A3, 2026-09-03) found it had none of the five things
   * a dialog owes: Escape did nothing, the page scrolled behind it on a phone,
   * Tab walked out into the page underneath, focus never came back, and screen
   * readers were not told it was a dialog. `useDialogChrome` is the same one
   * Modal and ConfirmDialog use.
   */
  return createPortal(
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(28,20,8,0.35)', zIndex: 'var(--z-drawer)' as unknown as number }} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Customer 360"
        style={{
          position: 'fixed', top: 0, right: 0, bottom: 0, zIndex: 'var(--z-drawer)' as unknown as number,
          width: 'min(520px, 100vw)', background: 'var(--color-surface)', boxShadow: '-8px 0 32px rgba(0,0,0,0.12)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}
      >
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--color-border-light)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <p style={{ margin: 0, fontWeight: 800, fontSize: 17, color: 'var(--color-text)' }}>Customer 360</p>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-muted)' }}>{profile?.name ?? profile?.phone ?? `#${customerId}`}</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close customer 360" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18, color: 'var(--color-text-muted)', display: 'inline-flex', alignItems: 'center' }}><X size={20} aria-hidden /></button>
        </div>

        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Spinner /></div>
        ) : error ? (
          <div style={{ padding: 20 }}><ErrorMsg message={error} /></div>
        ) : summary ? (
          <div style={{ flex: 1, overflowY: 'auto', padding: 20, display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(summary.badges ?? []).map((b) => (
                <Badge key={b} color={BADGE_MAP[b]?.color ?? 'gray'}>{BADGE_MAP[b]?.label ?? b}</Badge>
              ))}
            </div>

            {/* Three across at every width (owner, 2026-12-11: on a phone the third tile sat alone on a second row). */}
            <div data-testid="c360-tiles" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 84px), 1fr))', gap: 8 }}>
              {[
                { label: 'Paid orders', value: String(summary.lifetime.paid_orders_count) },
                { label: 'Lifetime spend', value: `MVR ${summary.lifetime.total_paid_spend.toFixed(2)}` },
                { label: 'Avg order', value: `MVR ${summary.lifetime.average_order_value.toFixed(2)}` },
              ].map(({ label, value }) => (
                <div key={label} style={{ background: 'var(--color-bg)', borderRadius: 10, padding: 10, textAlign: 'center' }}>
                  <p style={{ margin: 0, fontWeight: 800, color: 'var(--color-primary)', fontSize: 14 }}>{value}</p>
                  <p style={{ margin: '2px 0 0', fontSize: 10, color: 'var(--color-text-muted)' }}>{label}</p>
                </div>
              ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, fontSize: 13 }}>
              <div><strong>Loyalty:</strong> {(summary.loyalty as { points_balance?: number }).points_balance ?? 0} pts</div>
              <div><strong>Reviews:</strong> {summary.reviews.count} ({summary.reviews.average_rating}★)</div>
              <div><strong>Referrals:</strong> {summary.referral.redemptions_as_referee} used</div>
              <div><strong>SMS sent:</strong> {summary.sms.messages_sent}</div>
              {summary.most_used_order_type && <div><strong>Pref. type:</strong> {summary.most_used_order_type}</div>}
              {summary.lifetime.days_since_last_order != null && (
                <div><strong>Last order:</strong> {summary.lifetime.days_since_last_order}d ago</div>
              )}
            </div>

            {profile?.message_choices && (
              <div data-testid="c360-messages" style={{ fontSize: 13 }}>
                <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>
                  Messages they want{profile.email ? (profile.email_verified ? ' · email checked' : ' · email not checked') : ''}
                </p>
                {(['orders', 'delivery', 'offers'] as const).map((kind) => {
                  const row = profile.message_choices?.[kind];
                  if (!row) return null;
                  const ways = [row.sms ? 'SMS' : null, row.email ? 'Email' : null].filter(Boolean).join(' and ') || 'None';
                  return <div key={kind}>{MESSAGE_KIND_NAMES[kind]}: {ways}</div>;
                })}
              </div>
            )}

            <div>
              <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Date of birth</p>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {/* An iPhone's date box keeps its own width and ran under Save: hold it to its column. */}
                <div style={{ flex: '1 1 0', minWidth: 0 }}>
                  <Input
                    type="date"
                    aria-label="Date of birth"
                    className={DATE_BOX}
                    value={dateOfBirth}
                    onChange={setDateOfBirth}
                    style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                  />
                </div>
                <Btn small onClick={() => void handleSaveDob()} disabled={saving}>Save</Btn>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
                Used for birthday loyalty SMS when enabled in Customer Growth → Marketing.
              </p>
            </div>

            {summary.favourite_items.length > 0 && (
              <div>
                <p style={{ margin: '0 0 6px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Favourite items</p>
                {summary.favourite_items.map((i) => (
                  <p key={`${i.item_id}-${i.variant_id ?? 0}-${i.name}`} style={{ margin: '2px 0', fontSize: 13 }}>{i.name} × {i.quantity}</p>
                ))}
              </div>
            )}

            {(can('customers.credit.manage') || can('customers.credit.repay')) && (
              <CustomerCreditSection customerId={customerId} />
            )}

            {(can('customers.deposit.view') || can('customers.deposit.manage') || can('customers.deposit.receive')
              || can('customers.deposit.adjust') || can('customers.deposit.refund') || can('customers.deposit.freeze')
              || can('customers.deposit.transfer_credit')) && (
              <CustomerDepositSection customerId={customerId} />
            )}

            <div>
              <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Tags</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {summary.tags.map((t) => (
                  <span key={t.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: 'var(--color-bg)', borderRadius: 999, padding: '4px 10px', fontSize: 12 }}>
                    {t.name}
                    <button type="button" onClick={() => void detachCustomerTag(customerId, t.id).then(reload)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: 'var(--color-text-muted)' }}>×</button>
                  </span>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Input value={tagName} onChange={setTagName} placeholder="New tag name" />
                <Btn small onClick={handleAddTag} disabled={saving}>Add</Btn>
              </div>
            </div>

            <div>
              <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Follow-up note</p>
              <textarea
                value={followNote}
                onChange={(e) => setFollowNote(e.target.value)}
                rows={2}
                style={inputFont({ width: '100%', padding: 8, borderRadius: 8, border: '1px solid var(--color-border)', fontFamily: 'inherit', fontSize: 13 })}
                placeholder="Call back about…"
              />
              <Btn small onClick={handleFollowUp} disabled={saving} style={{ marginTop: 8 }}>Save note</Btn>
            </div>

            {can('integrations.sms') && (
              <div>
                <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Send SMS</p>
                {summary.sms.opt_out && (
                  <p style={{ color: 'var(--color-danger-strong)', fontSize: 13, margin: '0 0 8px' }}>
                    Customer has opted out of SMS — sending is blocked.
                  </p>
                )}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>
                  <span style={{ fontSize: 11, color: smsInfo.segments > 1 || smsInfo.isUnicode ? 'var(--color-danger)' : 'var(--color-text-muted)' }}>
                    {smsInfo.chars} chars · {smsInfo.segments} segment{smsInfo.segments !== 1 ? 's' : ''} · {smsInfo.encoding}
                  </span>
                </div>
                <textarea
                  value={smsMessage}
                  onChange={(e) => setSmsMessage(e.target.value)}
                  rows={3}
                  disabled={summary.sms.opt_out}
                  style={inputFont({ width: '100%', padding: 8, borderRadius: 8, border: '1px solid var(--color-border)', fontFamily: 'inherit', fontSize: 13 })}
                  placeholder="Message to customer…"
                />
                <Btn small onClick={handleSendSms} disabled={saving || summary.sms.opt_out} style={{ marginTop: 8 }}>Send SMS</Btn>
              </div>
            )}

            <div>
              <p style={{ margin: '0 0 8px', fontSize: 12, fontWeight: 700, color: 'var(--color-text-secondary)' }}>Activity timeline</p>
              <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                {timeline.length === 0 ? (
                  <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>No activity yet.</p>
                ) : timeline.map((ev, idx) => {
                  const path = timelineEventPath(ev);
                  return (
                  <div key={`${ev.type}-${ev.source_id ?? idx}`} style={{ padding: '8px 0', borderBottom: '1px solid var(--color-border-light)' }}>
                    <p style={{ margin: 0, fontWeight: 600, fontSize: 13 }}>
                      {path ? (
                        <Link to={path} style={{ color: 'var(--color-primary)', textDecoration: 'none' }}>{ev.title}</Link>
                      ) : ev.title}
                    </p>
                    <p style={{ margin: '2px 0', fontSize: 12, color: 'var(--color-text-secondary)' }}>{ev.description}</p>
                    <p style={{ margin: 0, fontSize: 11, color: 'var(--color-text-muted)' }}>{new Date(ev.created_at).toLocaleString()}</p>
                  </div>
                  );
                })}
              </div>
            </div>

            {actionError && <ErrorMsg message={actionError} />}
          </div>
        ) : null}
      </div>
    </>,
    document.body,
  );
}

export { BADGE_MAP };
