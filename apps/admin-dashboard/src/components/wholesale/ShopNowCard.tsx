import { useEffect, useState } from 'react';
import { Btn } from '../SharedUI';
import { useCurrentUserPermissions } from '../../hooks/usePermissions';
import { fetchShopHoldings, type ShopHolding } from '../../api';
import { CountDeliveryModal } from './CountDeliveryModal';
import { SendToShopModal } from './SendToShopModal';
import { mvr } from './count';

/** One shop's "now": what is on its shelf, what sold and is not billed, what it owes; Send and Count. */
export function ShopNowCard({ accountId }: { accountId: number }) {
  const { can, user } = useCurrentUserPermissions();
  const isOwner = (user as { role?: string } | null)?.role === 'owner';
  const [shop, setShop] = useState<ShopHolding | null>(null);
  const [send, setSend] = useState(false);
  const [countId, setCountId] = useState<number | null>(null);

  const load = () => fetchShopHoldings(accountId).then((r) => setShop(r.shops?.[0] ?? null)).catch(() => undefined);
  useEffect(() => { void load(); }, [accountId]);

  if (!shop) return null;

  return (
    <section data-testid="shop-now" style={card}>
      <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 8 }}>With this shop now</div>
      <div style={figures}>
        <Figure label="On their shelf" value={`${shop.pieces} pcs · ${mvr(shop.at_shop_laar)}`} />
        <Figure label="Sold, not billed" value={mvr(shop.sold_unbilled_laar)} />
        <Figure label="Owes" value={mvr(shop.owed_laar)} />
      </div>
      {shop.items.length > 0 && (
        <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0 }}>
          {shop.items.map((it) => (
            <li key={it.key} style={row}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{it.name}</span>
              <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{it.qty}{it.days != null ? ` · ${it.days} d` : ''}</span>
            </li>
          ))}
        </ul>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
        {can('trade.reconcile') && shop.to_count.map((d) => (
          <Btn key={d.id} small onClick={() => setCountId(d.id)}>{shop.to_count.length > 1 ? `Count ${d.delivery_number}` : 'Count'}</Btn>
        ))}
        {can('trade.dispatch') && shop.is_active && <Btn small variant="secondary" onClick={() => setSend(true)}>Send to this shop</Btn>}
      </div>
      {send && <SendToShopModal accountId={accountId} canOverride={isOwner} onClose={() => setSend(false)} onSent={() => { void load(); }} />}
      {countId != null && (
        <CountDeliveryModal deliveryId={countId} onClose={() => setCountId(null)} onDone={() => { setCountId(null); void load(); }} />
      )}
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{value}</div>
    </div>
  );
}

const card: React.CSSProperties = { marginBottom: 16, padding: 14, borderRadius: 12, border: '1px solid var(--color-border)', background: 'var(--color-surface)' };
const figures: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))', gap: 10 };
const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13, padding: '6px 0', borderBottom: '1px solid var(--color-border-light)' };
