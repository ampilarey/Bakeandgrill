import { useState } from "react";
import { palette, radius, space, btnPrimary, btnSecondary, inputField, type } from "../../theme";
import { ticketDisplayTotal, type OpenTicket } from "../../utils/openTicketUtils";
import { ConfirmDialogShell } from "./ConfirmDialogShell";

/**
 * Pay first (owner, 2026-11-29: a pickup was cooked unpaid and the customer never came). The
 * server refused to send an unpaid pickup or delivery to the kitchen: say so, offer the pay link,
 * and let someone allowed send it anyway with a reason.
 */
export function PayFirstModal({
  ticket,
  canOverride,
  canSendPayLink,
  busy,
  onCancel,
  onSendPayLink,
  onSendUnpaid,
}: {
  ticket: OpenTicket;
  canOverride: boolean;
  canSendPayLink: boolean;
  busy: boolean;
  onCancel: () => void;
  onSendPayLink: () => void;
  onSendUnpaid: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const label = ticket.ticket_name || `Order ${ticket.order_number}`;
  const noShows = Number(ticket.customer?.no_show_count ?? 0);
  const ok = reason.trim().length >= 3;

  return (
    <ConfirmDialogShell ariaLabel="Not paid yet" busy={busy} onCancel={onCancel}>
      <div>
        <div style={{ ...type.subtitle, color: palette.warnDark }}>Not paid yet</div>
        <div style={{ ...type.bodySm, color: palette.panelMuted, marginTop: 4 }}>
          <strong style={{ color: palette.panelInk }}>{label}</strong>
          {" · MVR "}{ticketDisplayTotal(ticket).toFixed(2)}
        </div>
      </div>

      <div style={{
        background: "#FFF7ED", border: "1px solid #FDBA74", borderRadius: radius.m, padding: space.m,
        fontSize: type.bodySm.fontSize, color: "#7C2D12", lineHeight: 1.5,
      }}>
        A pickup or delivery goes to the kitchen once it is paid. Send the pay link, or take the
        payment with Charge.
        {noShows > 0 && (
          <div data-testid="pay-first-no-shows" style={{ marginTop: 6, fontWeight: 700 }}>
            This customer did not come {noShows === 1 ? "once" : `${noShows} times`} before.
          </div>
        )}
      </div>

      {canOverride && (
        <div>
          <label htmlFor="pay-first-reason" style={{ ...type.label, color: palette.panelMuted, display: "block", marginBottom: space.xxs }}>
            Send it unpaid? Say why (the owner is told)
          </label>
          <textarea
            id="pay-first-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 255))}
            placeholder="e.g. Regular customer, pays when collecting"
            disabled={busy}
            rows={2}
            style={{ ...inputField, width: "100%", fontSize: type.body.fontSize, resize: "vertical", minHeight: 56, fontFamily: "inherit" }}
          />
        </div>
      )}

      <div style={{ display: "flex", gap: space.s, justifyContent: "flex-end", flexWrap: "wrap", marginTop: space.xs }}>
        <button type="button" onClick={onCancel} disabled={busy} style={btnSecondary(busy)}>Close</button>
        {canOverride && (
          <button
            type="button"
            onClick={() => onSendUnpaid(reason.trim())}
            disabled={busy || !ok}
            style={{ ...btnSecondary(busy || !ok), color: palette.warnDark, borderColor: palette.warnDark }}
          >
            {busy ? "Sending…" : "Send to kitchen unpaid"}
          </button>
        )}
        {canSendPayLink && (
          <button type="button" autoFocus onClick={onSendPayLink} disabled={busy} style={btnPrimary(busy)}>
            Send pay link
          </button>
        )}
      </div>
    </ConfirmDialogShell>
  );
}
