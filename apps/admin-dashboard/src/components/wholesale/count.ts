/**
 * A count at a visit (wholesale audit, 2026-11-30). Each item is split four ways: sold, still on
 * the shop's shelf, back good, back spoiled. What is left over is not accounted for. The till's
 * WholesaleReconcilePanel has the same sums.
 */
export type CountLine = {
  line_id: number;
  item_name: string;
  qty_sent: number;
  sold: string;
  still: string;
  good: string;
  spoiled: string;
};

const n = (v: string) => Math.max(0, Math.floor(Number(v) || 0));

export function countOf(line: CountLine) {
  const sold = n(line.sold);
  const still = n(line.still);
  const good = n(line.good);
  const spoiled = n(line.spoiled);
  const left = line.qty_sent - sold - still - good - spoiled;
  const touched = [line.sold, line.still, line.good, line.spoiled].some((v) => v.trim() !== '');
  return { sold, still, good, spoiled, left, touched, over: left < 0 };
}

export function countPayload(deliveryId: number, lines: CountLine[]) {
  return lines.map((l) => {
    const c = countOf(l);
    return {
      line_id: l.line_id,
      reported_sold_qty: c.sold,
      counted_return_qty: c.good + c.spoiled,
      qty_missing: Math.max(0, c.left),
      still_there_qty: c.still,
      returned_good_qty: c.good,
      returned_waste_qty: c.spoiled,
      return_condition: c.spoiled > 0 ? 'damaged' : c.good > 0 ? 'good' : null,
      return_idempotency_key: `admin-rec-${deliveryId}-${l.line_id}-${Date.now()}`,
    };
  });
}

export function mvr(laar: number | null | undefined): string {
  if (laar == null) return '—';
  return `MVR ${(laar / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * The delivery note as a PDF in a new window. The window is opened inside the tap (an iPhone
 * blocks one opened after a wait) and pointed at the file once it has come.
 */
export async function openDeliveryNote(id: number, load: (id: number) => Promise<Blob>): Promise<void> {
  const win = window.open('', '_blank');
  try {
    const url = URL.createObjectURL(await load(id));
    if (win) win.location.href = url;
    else window.location.href = url;
  } catch (e) {
    win?.close();
    throw e;
  }
}
