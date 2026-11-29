import { palette, radius, space, btnPrimary, btnSecondary, inputField, type } from "../../theme";
import { ticketDisplayTotal, type OpenTicket } from "../../utils/openTicketUtils";
import { ConfirmDialogShell } from "./ConfirmDialogShell";

/** The reason a no-show is filed under; the server counts it on the customer. */
export const NO_SHOW_REASON = "Customer did not come";

export function VoidConfirmModal({
  ticket,
  reason,
  busy,
  noShow = false,
  onNoShowChange,
  onReasonChange,
  onCancel,
  onConfirm,
}: {
  ticket: OpenTicket;
  reason: string;
  busy: boolean;
  /** The customer did not come (owner, 2026-11-29): kept on the customer, and food already made is written down as waste. */
  noShow?: boolean;
  onNoShowChange?: (v: boolean) => void;
  onReasonChange: (v: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const total = ticketDisplayTotal(ticket);
  const label = ticket.ticket_name || `Order ${ticket.order_number}`;
  const itemCount = ticket.items?.length ?? 0;
  return (
    <ConfirmDialogShell
      ariaLabel="Void ticket — reason required"
      busy={busy}
      onCancel={onCancel}
    >
      <div>
        <div style={{ ...type.subtitle, color: palette.dangerDark }}>🗑️ Void this ticket?</div>
        <div style={{ ...type.bodySm, color: palette.panelMuted, marginTop: 4 }}>
          <strong style={{ color: palette.panelInk }}>{label}</strong>
          {" · "}{itemCount} item{itemCount === 1 ? "" : "s"}
          {" · MVR "}{total.toFixed(2)}
        </div>
      </div>

      <div style={{
        background: "#FEF2F2",
        border: "1px solid #FCA5A5",
        borderRadius: radius.m,
        padding: space.m,
        fontSize: type.bodySm.fontSize,
        color: "#7F1D1D",
        lineHeight: 1.5,
      }}>
        Voiding will:
        <ul style={{ margin: `${space.xxs}px 0 0 ${space.l}px`, padding: 0 }}>
          <li>Return deducted stock to inventory</li>
          <li>Release any loyalty / promo / gift-card holds</li>
          <li>Free the dine-in table (if no other open ticket on it)</li>
          <li>Stay on record with your name + reason in the audit log</li>
        </ul>
      </div>

      {onNoShowChange && (
        <button
          type="button"
          aria-pressed={noShow}
          data-testid="void-no-show"
          onClick={() => onNoShowChange(!noShow)}
          disabled={busy}
          style={{
            textAlign: "left", padding: "10px 12px", borderRadius: radius.m, cursor: "pointer",
            border: noShow ? `2px solid ${palette.dangerDark}` : "1px solid #CBD5E1",
            background: noShow ? "#FEF2F2" : "#fff", color: palette.panelInk,
            fontSize: type.bodySm.fontSize, lineHeight: 1.35, fontFamily: "inherit",
          }}
        >
          <strong>{noShow ? "✓ " : ""}Customer did not come</strong>
          <span style={{ display: "block", color: palette.panelMuted, marginTop: 2 }}>
            Kept on the customer. Food already made is written down as waste.
          </span>
        </button>
      )}

      <div>
        <label
          htmlFor="void-reason"
          style={{ ...type.label, color: palette.panelMuted, display: "block", marginBottom: space.xxs }}
        >
          Reason (required)
        </label>
        <textarea
          id="void-reason"
          autoFocus
          value={reason}
          onChange={(e) => onReasonChange(e.target.value.slice(0, 255))}
          placeholder="e.g. Customer changed mind, wrong order, walked out…"
          disabled={busy}
          rows={3}
          style={{
            ...inputField,
            width: "100%",
            fontSize: type.body.fontSize,
            resize: "vertical",
            minHeight: 72,
            fontFamily: "inherit",
          }}
        />
        <div style={{ ...type.caption, color: palette.panelMuted, marginTop: 4, textAlign: "right" }}>
          {reason.length}/255
        </div>
      </div>

      <div style={{ display: "flex", gap: space.s, justifyContent: "flex-end", marginTop: space.xs }}>
        <button type="button" onClick={onCancel} disabled={busy} style={btnSecondary(busy)}>
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || reason.trim().length === 0}
          style={{
            ...btnPrimary(busy || reason.trim().length === 0),
            background: busy || reason.trim().length === 0 ? "#FCA5A5" : palette.dangerDark,
          }}
        >
          {busy ? "Voiding…" : "🗑️ Confirm void"}
        </button>
      </div>
    </ConfirmDialogShell>
  );
}
