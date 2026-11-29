import { useEffect, useMemo, useState } from "react";
import { Card, Field, Overlay } from "./OpenShiftModal";
import type { PosCustomer } from "../api";
import type { RestaurantTable } from "../types";
import { freeStands, isStand, realTables, tableIsInUse } from "../utils/tableLabels";

import type { PosOrderType } from "../orderTypes";

type OrderType = PosOrderType;

function composeTicketName(
  customer: PosCustomer | null,
  table: RestaurantTable | null,
  defaultName?: string,
): string {
  const parts: string[] = [];
  if (customer?.name) parts.push(customer.name);
  // A number stand is "No. 12" on its own; a table reads "Table T4".
  if (table) parts.push(isStand(table) ? table.name : `Table ${table.name}`);
  if (parts.length === 0 && customer?.phone) parts.push(customer.phone);
  if (parts.length === 0 && defaultName) parts.push(defaultName);
  if (parts.length === 0) {
    parts.push(`Ticket ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  }
  return parts.join(" · ");
}

type Props = {
  /** Customer currently attached to the cart (via CustomerPicker). Used
   *  to pre-fill the ticket name and show the cashier exactly who this
   *  parked ticket is for. */
  attachedCustomer: PosCustomer | null;
  /** All restaurant tables, for the in-modal table picker. */
  tables: RestaurantTable[];
  /** Currently selected table from the cart. */
  selectedTableId: number | null;
  /** Setter so the cashier can pick a table without leaving the modal. */
  setSelectedTableId: (id: number | null) => void;
  /** Current order type — needed so we can flip to Dine-in when the
   *  cashier picks a table here (the backend only persists table_id on
   *  dine-in orders). */
  orderType: OrderType | null;
  setOrderType: (t: OrderType) => void;
  /** Saved-name override — preserved from the existing single-arg
   *  callsite so we don't break the timestamp-fallback path. */
  defaultName?: string;
  /** The till picked the ticket's number itself (number stands): said under the table box. */
  tableAuto?: boolean;
  /**
   * Phone-call pickup workflow: when the cashier rings up a Pickup
   * ticket and saves, ask whether to fire it to the kitchen NOW
   * (most common — customer expects food cooking) or LATER (park,
   * cashier will fire it manually from Open Tickets when ready).
   *
   * Defaults to "fire now" for Pickup tickets, "later" for Dine-in
   * (cashier usually saves a Dine-in to come back to it with more
   * items — firing immediately would print a half-complete chit).
   *
   * The cashier can override either default with the toggle.
   */
  /** Pay first: a pickup or delivery ticket is saved, and the kitchen gets it once paid. */
  payFirst?: boolean;
  onConfirm: (name: string, note: string | undefined, fireToKitchen: boolean) => Promise<void>;
  onCancel: () => void;
};

/**
 * Loyverse-style "Save ticket" sheet with cart-aware pre-fill.
 *
 * If the cashier already attached a customer (phone/name via the
 * CustomerPicker) and/or picked a table, those facts are shown
 * prominently and the ticket name is auto-suggested — typically
 * "Aisha · Table 4" so the cashier can find it again at a glance in
 * Open Tickets.
 *
 * Nobody types a name for a dine-in ticket (owner, 2026-10-22): its name is
 * made from the customer and the table or number, and the box is not shown.
 * A takeaway, pickup or delivery keeps the box, optional, for the call-out.
 *
 * Cashiers can also pick a table from inside this modal without
 * having to flip the cart back to the segmented control above. If
 * they pick a table while the order is set to Takeaway/Pickup we
 * silently flip the order type to Dine-in because table_id is only
 * persisted on dine-in orders backend-side.
 */
export function SaveTicketModal({
  attachedCustomer,
  tables,
  selectedTableId,
  setSelectedTableId,
  orderType,
  setOrderType,
  defaultName,
  tableAuto = false,
  payFirst = false,
  onConfirm,
  onCancel,
}: Props) {
  const currentTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) ?? null,
    [tables, selectedTableId],
  );

  /**
   * Compose a smart default ticket name from the cart context. Order
   * of preference, since cashiers usually find tickets by the most
   * memorable identifier:
   *   customer name → table → customer phone → defaultName → time
   *
   * "Aisha · Table 4" beats "Ticket 14:32" every time.
   */
  const suggestedName = useMemo(
    () => composeTicketName(attachedCustomer, currentTable, defaultName),
    [attachedCustomer, currentTable, defaultName],
  );

  const [name, setName] = useState(suggestedName);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  // Pickup / Delivery tickets default to "Fire now" — the customer called
  // and expects food cooking. Dine-in / Takeaway tickets default to
  // "Later" — those are usually parked because the cashier is
  // adding more items or waiting on something.
  // Pay first (owner, 2026-11-29): this person's pickup and delivery tickets wait for
  // payment, so they are saved and the kitchen gets them once paid.
  const waitsForPayment = payFirst === true && (orderType === "Pickup" || orderType === "Delivery");
  const [fireToKitchenPick, setFireToKitchen] = useState(
    orderType === "Pickup" || orderType === "Delivery",
  );
  const fireToKitchen = fireToKitchenPick && !waitsForPayment;

  // Sticky seat from a previous ticket must not pre-fill another park
  // as "Table 1" when that seat is already owned by an open check.
  useEffect(() => {
    if (selectedTableId == null) return;
    const sticky = tables.find((t) => t.id === selectedTableId);
    if (!sticky || !tableIsInUse(sticky)) return;
    setSelectedTableId(null);
    setName((prev) => {
      const next = composeTicketName(attachedCustomer, null, defaultName);
      const stale = composeTicketName(attachedCustomer, sticky, defaultName);
      return prev === stale || prev.trim() === "" ? next : prev;
    });
  }, [attachedCustomer, defaultName, selectedTableId, setSelectedTableId, tables]);

  const dineIn = orderType === "Dine-in";
  const floor = realTables(tables);
  const stands = freeStands(tables);
  const selectedStand = currentTable && isStand(currentTable) ? currentTable : null;
  const numbers = selectedStand && !stands.some((t) => t.id === selectedStand.id) ? [selectedStand, ...stands] : stands;

  const submit = async () => {
    // A dine-in ticket is named for the cashier; any other type may go unnamed.
    const n = (dineIn ? suggestedName : name).trim() || suggestedName;
    setBusy(true);
    try { await onConfirm(n, note.trim() || undefined, fireToKitchen); }
    catch (e) { setErr((e as Error).message || "Could not save ticket."); }
    finally { setBusy(false); }
  };

  const handlePickTable = (id: number | null) => {
    setSelectedTableId(id);
    // Picking a table only makes sense on a Dine-in ticket — the
    // backend drops restaurant_table_id for other types. Silently
    // promote to Dine-in so the cashier's choice actually sticks.
    if (id != null && orderType !== "Dine-in") setOrderType("Dine-in");
    // Re-derive the suggested name so the new "· Table X" shows up
    // immediately — but only if the cashier hasn't already typed
    // a custom name we'd be overwriting.
    if (name === suggestedName || name.trim() === "") {
      const newTable = tables.find((t) => t.id === id) ?? null;
      setName(composeTicketName(attachedCustomer, newTable, defaultName));
    }
  };

  return (
    <Overlay>
      <Card title="Save ticket" subtitle="Park this order so you can ring up the next customer and come back to it later.">
        {/* Cashier-attached customer summary — read-only confirmation
            that this parked ticket belongs to a specific person.
            Hidden when no customer is attached so the modal stays
            compact for quick walk-in saves. */}
        {attachedCustomer && (
          <div style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "10px 12px", borderRadius: 10,
            background: "#FFFBEB", border: "1px solid #FDE68A",
            marginBottom: 12,
          }}>
            <span aria-hidden style={{ fontSize: 18 }}>👤</span>
            <div style={{ flex: 1, minWidth: 0, fontSize: 13, color: "#92400E", lineHeight: 1.35 }}>
              <div style={{ fontWeight: 700 }}>
                {attachedCustomer.name || "Customer"}
              </div>
              {attachedCustomer.phone && (
                <div style={{ fontSize: 12, opacity: 0.85 }}>
                  📱 {attachedCustomer.phone}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Table picker — always visible in the modal so the cashier
            can assign or change a table without flipping back to the
            cart's order-type segmented control. Empty option lets a
            Dine-in ticket be parked without a table (rare, but the
            backend allows it; useful for "still seating"). */}
        {tables.length > 0 && (
          <Field label="Table">
            <select
              value={selectedTableId ?? ""}
              onChange={(e) => handlePickTable(e.target.value ? Number(e.target.value) : null)}
              style={{
                width: "100%", boxSizing: "border-box",
                padding: "12px 14px", borderRadius: 10,
                border: "1px solid #CBD5E1", fontSize: 14, background: "#fff",
              }}
            >
              <option value="">{numbers.length > 0 ? "No table or number" : "No table"}</option>
              {floor.length > 0 && (
                <optgroup label="Tables">
                  {floor.map((t) => (
                    <option key={t.id} value={t.id} disabled={tableIsInUse(t)}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {numbers.length > 0 && (
                <optgroup label="Numbers">
                  {numbers.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
            {selectedTableId != null && orderType !== "Dine-in" && (
              <div style={{
                marginTop: 6, fontSize: 11, color: "#92400E",
              }}>
                ⓘ Picking a table switches this ticket to Dine-in.
              </div>
            )}
            {selectedTableId == null && orderType === "Dine-in" && (
              <div data-testid="save-no-table" style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: "#92400E" }}>
                {numbers.length > 0
                  ? "Dine-in with no number yet. One is given when it is saved or paid."
                  : "Dine-in with no table yet. Pick one, or save without."}
              </div>
            )}
            {tableAuto && selectedStand && orderType === "Dine-in" && (
              <div data-testid="save-auto-table" style={{ marginTop: 6, fontSize: 12, fontWeight: 600, color: "#92400E" }}>
                {selectedStand.name} was picked by the till. Tell the customer, or change it above.
              </div>
            )}
          </Field>
        )}

        {dineIn ? (
          <div data-testid="save-ticket-name" style={{ fontSize: 13, color: "#475569", margin: "0 0 12px" }}>
            Saved as <strong style={{ color: "#0F172A" }}>{suggestedName}</strong>
          </div>
        ) : (
          <Field label="Name (optional)">
            <input
              autoFocus
              value={name}
              onChange={(e) => { setName(e.target.value); setErr(""); }}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="For the call-out, e.g. Aisha"
              style={{
                width: "100%", boxSizing: "border-box",
                padding: "12px 14px", borderRadius: 10,
                border: "1px solid #CBD5E1", fontSize: 16, background: "#fff",
              }}
            />
          </Field>
        )}
        <Field label="Note (optional)">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. No ice"
            style={{
              width: "100%", boxSizing: "border-box",
              padding: "12px 14px", borderRadius: 10,
              border: "1px solid #CBD5E1", fontSize: 14, background: "#fff",
            }}
          />
        </Field>
        {/* Fire-to-kitchen toggle — chip-style so the cashier can
            see and tap the choice in one motion. Pickup tickets
            default to "Fire now" (phone call → cooking ASAP); other
            types default to "Later" (cashier is parking the cart
            for editing). Cashier can override either way. */}
        {waitsForPayment && (
          <div data-testid="save-pay-first" style={{
            padding: "10px 12px", borderRadius: 10, background: "#FFF7ED", border: "1px solid #FDBA74",
            color: "#7C2D12", fontSize: 13, lineHeight: 1.4, marginBottom: 12,
          }}>
            <strong>Not paid yet.</strong> The ticket is saved and goes to the kitchen once it is paid.
            Send the pay link from Active orders, or take the payment with Charge.
          </div>
        )}
        {!waitsForPayment && <Field label="Send to kitchen?">
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => setFireToKitchen(true)}
              aria-pressed={fireToKitchen}
              style={{
                flex: 1,
                padding: "10px 12px",
                borderRadius: 10,
                border: fireToKitchen ? "2px solid #047857" : "1px solid #CBD5E1",
                background: fireToKitchen ? "#ECFDF5" : "#fff",
                color: fireToKitchen ? "#047857" : "#475569",
                fontWeight: fireToKitchen ? 700 : 600,
                fontSize: 13,
                cursor: "pointer",
                lineHeight: 1.25,
              }}
            >
              <div>🍳 Fire now</div>
              <div style={{ fontSize: 11, fontWeight: 500, opacity: 0.85, marginTop: 2 }}>
                Kitchen starts cooking
              </div>
            </button>
            <button
              type="button"
              onClick={() => setFireToKitchen(false)}
              aria-pressed={!fireToKitchen}
              style={{
                flex: 1,
                padding: "10px 12px",
                borderRadius: 10,
                border: !fireToKitchen ? "2px solid #475569" : "1px solid #CBD5E1",
                background: !fireToKitchen ? "#F1F5F9" : "#fff",
                color: !fireToKitchen ? "#1E293B" : "#475569",
                fontWeight: !fireToKitchen ? 700 : 600,
                fontSize: 13,
                cursor: "pointer",
                lineHeight: 1.25,
              }}
            >
              <div>📋 Save for later</div>
              <div style={{ fontSize: 11, fontWeight: 500, opacity: 0.85, marginTop: 2 }}>
                Park in Open Tickets
              </div>
            </button>
          </div>
        </Field>}

        {err && <div style={{ marginTop: 10, padding: "10px 12px", borderRadius: 8, background: "#FEE2E2", color: "#B91C1C", fontSize: 13 }}>{err}</div>}
        <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
          <button onClick={onCancel} disabled={busy} style={{
            flex: 1, padding: "12px 18px", borderRadius: 10,
            border: "1px solid #CBD5E1", background: "#fff", color: "#475569",
            fontWeight: 600, fontSize: 14, cursor: "pointer",
          }}>Cancel</button>
          <button onClick={submit} disabled={busy} style={{
            flex: 1, padding: "12px 18px", borderRadius: 10,
            border: "none", background: fireToKitchen ? "#047857" : "#B74B0C", color: "#fff",
            fontWeight: 700, fontSize: 14, cursor: "pointer",
          }}>{busy ? "Saving…" : fireToKitchen ? "Save & Fire" : "Save ticket"}</button>
        </div>
      </Card>
    </Overlay>
  );
}
