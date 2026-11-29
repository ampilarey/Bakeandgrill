import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { palette, radius, space, btnPrimary, btnSecondary, type, z } from "../../theme";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { orderOriginBadge, orderTypeTone } from "../../orderTypeLabels";
import { OrderTypeChip } from "../OrderTypeChip";
import {
  formatTicketAge,
  ticketAgeAnchor,
  ticketAgeLevel,
  ticketAgeTitle,
  TICKET_AGE_COLORS,
} from "../../utils/ticketAging";
import { ticketDisplayTotal, ticketStage, type OpenTicket } from "../../utils/openTicketUtils";
import { doneLabelFor } from "./StatusConfirmModal";
import { ActionButton } from "./ActionButton";

export type TicketRowProps = {
  ticket: OpenTicket;
  busy: boolean;
  msg: { text: string; kind: "ok" | "err" } | null;
  mergeTargetId: number | null;
  canVoidOrders: boolean;
  canHoldResume: boolean;
  canManageOrderStatus: boolean;
  canSendBill: boolean;
  canSendPayLink: boolean;
  requirePosReceivingBeforeReady: boolean;
  smsNotifications: { send_bill: boolean; send_pay_link: boolean };
  onResume: (ticket: OpenTicket) => void;
  onVoid: (ticket: OpenTicket) => void;
  onSplit: (ticket: OpenTicket) => void;
  handleFireToKitchen: (t: OpenTicket) => void;
  handleSendPayLink: (t: OpenTicket) => void;
  handleStartCooking: (t: OpenTicket) => void;
  handleMarkReady: (t: OpenTicket) => void;
  handleMarkPickedUp: (t: OpenTicket) => void;
  handleSendBill: (t: OpenTicket) => void;
  handlePrintBill: (t: OpenTicket) => void;
  /** Copy bill link (copy = true) or Share bill link: opens the bill link sheet. */
  handleBillLink?: (t: OpenTicket, copy: boolean) => void;
  handleStartMerge: (t: OpenTicket) => void;
  handlePickMergeSource: (t: OpenTicket) => void;
};

export function TicketRow({
  ticket: t,
  busy,
  msg,
  mergeTargetId,
  canVoidOrders,
  canHoldResume,
  canManageOrderStatus,
  canSendBill,
  canSendPayLink,
  requirePosReceivingBeforeReady,
  smsNotifications,
  onResume,
  onVoid,
  onSplit,
  handleFireToKitchen,
  handleSendPayLink,
  handleStartCooking,
  handleMarkReady,
  handleMarkPickedUp,
  handleSendBill,
  handlePrintBill,
  handleBillLink,
  handleStartMerge,
  handlePickMergeSource,
}: TicketRowProps) {
  const isNarrow = useMediaQuery("(max-width: 840px)");
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [moreMenuStyle, setMoreMenuStyle] = useState<CSSProperties | null>(null);

  const closeMore = () => {
    setMoreOpen(false);
    setMoreMenuStyle(null);
  };

  const placeMoreMenu = () => {
    const btn = moreBtnRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const menuWidth = 200;
    const pad = 8;
    // The menu's whole height (scrollHeight, not the height its max-height cut it to), so a long
    // menu opens upward when there is more room above (owner, 2026-11-08: it opened down, ran
    // off the screen and could not be scrolled).
    const estimatedHeight = moreMenuRef.current?.scrollHeight
      || (moreMenuRef.current?.childElementCount ?? 4) * 44;
    const spaceBelow = window.innerHeight - r.bottom - pad;
    const spaceAbove = r.top - pad;
    const openUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    let left = r.right - menuWidth;
    left = Math.max(pad, Math.min(left, window.innerWidth - menuWidth - pad));
    setMoreMenuStyle({
      position: "fixed",
      left,
      top: openUp ? undefined : r.bottom + 4,
      bottom: openUp ? window.innerHeight - r.top + 4 : undefined,
      minWidth: menuWidth,
      maxHeight: Math.max(160, openUp ? spaceAbove : spaceBelow),
      overflowY: "auto",
      // A scroll that reaches the menu's end stays in the menu instead of moving the list behind.
      overscrollBehavior: "contain",
      WebkitOverflowScrolling: "touch",
      background: "#fff",
      border: "1px solid #CBD5E1",
      borderRadius: radius.m,
      boxShadow: "0 8px 24px rgba(15,23,42,0.12)",
      zIndex: z.modal,
    });
  };

  useLayoutEffect(() => {
    if (!moreOpen) return;
    placeMoreMenu();
  }, [moreOpen]);

  // Placed once more as soon as the menu is drawn, now that its real height is known.
  const measuredRef = useRef(false);
  useLayoutEffect(() => {
    if (!moreOpen) {
      measuredRef.current = false;
      return;
    }
    if (moreMenuStyle && moreMenuRef.current && !measuredRef.current) {
      measuredRef.current = true;
      placeMoreMenu();
    }
  }, [moreOpen, moreMenuStyle]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDoc = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (moreRef.current?.contains(target) || moreMenuRef.current?.contains(target)) {
        return;
      }
      closeMore();
    };
    const onReposition = () => placeMoreMenu();
    // Scrolling the list moves the button, so the menu closes; scrolling the menu itself does not
    // (owner, 2026-11-08: "When i try to scroll down the popup it doesn't scroll but disappears").
    const onScrollClose = (e: Event) => {
      const target = e.target as Node | null;
      if (target && moreMenuRef.current?.contains(target)) return;
      closeMore();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("touchstart", onDoc, { passive: true });
    window.addEventListener("resize", onReposition);
    // Scroll containers (Active Orders list) move the button — close rather than chase.
    window.addEventListener("scroll", onScrollClose, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("touchstart", onDoc);
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onScrollClose, true);
    };
  }, [moreOpen]);

  const stage = ticketStage(t);
  const isPaid = t.payment_status === "paid";
  // Owner, 2026-10-15: a ticket the customer paid by pay link or invoice says so.
  const paidOnline = Boolean(t.paid_online);
  const isUnpaid = t.payment_status === "unpaid" || t.payment_status === "partial";

  const collectTomorrow = Boolean(t.fulfil_date && !t.fired_at);
  const prepaidDineIn = t.type === "dine_in" && !t.user && !t.fired_at;
  const arrivalTime = t.pickup_slot_at
    ? new Date(t.pickup_slot_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : null;
  const stageBadge = {
    tomorrow: {
      label: "Collect tomorrow",
      color: palette.panelMuted,
      bg: palette.bgAlt,
      border: palette.borderStrong,
      title: `Customer collects on ${t.fulfil_date}. Nothing to fire until then.`,
    },
    parked: {
      label: collectTomorrow
        ? "Collect tomorrow"
        : prepaidDineIn
          ? "Prepaid dine-in"
          : "Parked",
      color: palette.panelMuted,
      bg: palette.bgAlt,
      border: palette.borderStrong,
      title: collectTomorrow
        ? `Customer collects on ${t.fulfil_date}. Fire when ready for the kitchen.`
        : prepaidDineIn
          ? `Paid online, eating in${arrivalTime ? ` — arriving ${arrivalTime}` : ""}. Fire ~15 min before arrival, then Seat from Reservations.`
          : "Kitchen has not seen this yet",
    },
    queued: { label: "New", color: palette.info, bg: palette.infoBg, border: "#BFDBFE", title: "Waiting for kitchen to start (KDS Pending)" },
    cooking: { label: "Cooking", color: palette.warnDark, bg: palette.warnBg, border: palette.warnBorder, title: "Kitchen is preparing this" },
    ready: { label: "Ready", color: palette.successDark, bg: palette.successBg, border: palette.successBorder, title: "Ready for the customer to collect" },
  }[stage];

  const ageIso = ticketAgeAnchor(t, stage);
  const ageLevel = ticketAgeLevel(ageIso, stage);
  const ageStyle = TICKET_AGE_COLORS[ageLevel];
  const isMergeTarget = mergeTargetId === t.id;
  const isMergeCandidate = mergeTargetId !== null && !isMergeTarget;

  const kitchenNote = (() => {
    if (stage !== "cooking") return null;
    if ((t as { kitchen_done_at?: string | null }).kitchen_done_at) return "Kitchen done";
    if (
      (t as { kitchen_handover_status?: string | null }).kitchen_handover_status === "produced"
      && !(t as { pos_received_at?: string | null }).pos_received_at
    ) {
      return "Awaiting receive";
    }
    if (
      (t as { pos_received_at?: string | null }).pos_received_at
      || (t as { kitchen_handover_status?: string | null }).kitchen_handover_status === "received"
    ) {
      return "Received";
    }
    return null;
  })();

  const isCustomerPlaced = (t as { is_customer_placed?: boolean | null }).is_customer_placed;
  // Owner, 2026-10-11: "add more visual colors to differentiate between order
  // type in pos". The type leads the badges as a solid chip and colours the
  // card's left edge, so a delivery reads apart from a table at a glance.
  const typeTone = orderTypeTone(t.type);
  // Origin is its own badge now. Folded into the type label it only ever
  // distinguished online_pickup — a customer delivery and a phoned-in one
  // both read "🛵 Delivery", with nothing to tell them apart at a glance.
  const originBadge = orderOriginBadge(t.user?.id, isCustomerPlaced, t.user?.name);

  /*
   * The words on the buttons are the same on a phone and a tablet. Owner,
   * 2026-10-05, with the two side by side: "For delivery order why ipad and
   * iPhone shows different things?" The phone used to shorten them (Cook,
   * Ready, Collected) and add an Open button the tablet did not have, so the
   * same order looked like two different screens. Now only the layout
   * follows the width; the words follow the order. The finishing button
   * says what actually happens: a delivery is Delivered, a pickup is Picked
   * up, a table or takeaway is Collected.
   */
  // Mark ready and this button ask in a pop-up (StatusConfirmModal), not by a second tap.
  const doneLabel = doneLabelFor(t);

  const cardClickHandler = mergeTargetId === null
    ? () => onResume(t)
    : isMergeCandidate
      ? () => handlePickMergeSource(t)
      : undefined;

  const badgeBase: CSSProperties = {
    fontSize: 11,
    fontWeight: 800,
    letterSpacing: 0.3,
    padding: "2px 7px",
    borderRadius: radius.s,
    border: "1px solid",
    whiteSpace: "nowrap",
  };

  return (
    <div
      // role and tabIndex are set by the same condition, so the card is either
      // a button or inert — never a focus stop with no role. The rule reads
      // the ternary rather than the pairing, hence the suppression.
      role={cardClickHandler ? "button" : undefined}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={cardClickHandler ? 0 : undefined}
      onKeyDown={cardClickHandler ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          cardClickHandler();
        }
      } : undefined}
      title={mergeTargetId === null
        ? "Open ticket in main POS to add/remove items, charge, etc."
        : undefined}
      style={{
        padding: isNarrow ? space.m : space.m,
        borderRadius: radius.l,
        background: isMergeTarget
          ? palette.infoBg
          : ageLevel !== "ok"
            ? ageStyle.bg
            : palette.panel,
        border: `1px solid ${
          isMergeTarget
            ? "#93C5FD"
            : ageLevel !== "ok"
              ? ageStyle.border
              : palette.border
        }`,
        borderLeft: `5px solid ${typeTone.solid}`,
        display: "flex",
        flexDirection: "column",
        gap: isNarrow ? space.m : space.s,
        cursor: cardClickHandler ? "pointer" : "default",
        boxShadow: isNarrow ? "0 1px 3px rgba(15,23,42,0.06)" : undefined,
      }}
      onClick={cardClickHandler}
    >
      {/* Primary scan line: name · stage · pay → total */}
      <div style={{
        display: "flex",
        flexDirection: isNarrow ? "column" : "row",
        justifyContent: "space-between",
        alignItems: isNarrow ? "stretch" : "flex-start",
        gap: isNarrow ? 6 : space.m,
      }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{
            display: "flex",
            alignItems: "center",
            justifyContent: isNarrow ? "space-between" : "flex-start",
            gap: 8,
          }}>
            <div style={{
              fontWeight: 800,
              fontSize: isNarrow ? 16 : type.body.fontSize,
              color: palette.panelInk,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
              flex: 1,
            }}>
              {t.ticket_name || `Order ${t.order_number}`}
            </div>
            {isNarrow && (
              <div style={{
                fontWeight: 800,
                fontSize: 16,
                color: palette.panelInk,
                whiteSpace: "nowrap",
                flexShrink: 0,
                fontVariantNumeric: "tabular-nums",
              }}>
                MVR {ticketDisplayTotal(t).toFixed(2)}
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            <OrderTypeChip type={t.type} staffUserId={t.user?.id} isCustomerPlaced={isCustomerPlaced} />
            <span
              data-testid="ticket-origin-badge"
              data-origin={originBadge.tone}
              title={originBadge.title}
              style={{
                ...badgeBase,
                color: originBadge.tone === "online" ? palette.info : palette.panelInk,
                background: originBadge.tone === "online" ? palette.infoBg : palette.bgAlt,
                borderColor: originBadge.tone === "online" ? palette.info : palette.border,
              }}
            >
              {originBadge.label}
            </span>
            <span
              title={stageBadge.title}
              style={{
                ...badgeBase,
                color: stageBadge.color,
                background: stageBadge.bg,
                borderColor: stageBadge.border,
              }}
            >
              {stageBadge.label}
            </span>
            {t.is_gift && (
              <span
                title={t.gift_to_name ? `A gift for ${t.gift_to_name}. The slip prints GIFT and no prices.` : "A gift. The slip prints GIFT and no prices."}
                data-testid="ticket-gift-badge"
                style={{ ...badgeBase, color: palette.warnDark, background: palette.warnBg, borderColor: palette.warnBorder }}
              >
                Gift{t.gift_to_name ? ` for ${t.gift_to_name}` : ""}
              </span>
            )}
            {t.customer_message && (
              <span
                title={`Customer: ${t.customer_message.latest}. Reply from the order in Admin.`}
                data-testid="ticket-message-badge"
                style={{
                  ...badgeBase,
                  color: palette.warnDark,
                  background: palette.warnBg,
                  borderColor: palette.warnBorder,
                  maxWidth: 220,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                Customer: {t.customer_message.latest}
              </span>
            )}
            {isPaid && (
              <span
                title={paidOnline ? "Customer paid online (pay link or invoice)" : "Customer has paid"}
                data-testid="ticket-paid-badge"
                style={{
                  ...badgeBase,
                  color: palette.info,
                  background: palette.infoBg,
                  borderColor: "#BFDBFE",
                }}
              >
                {paidOnline ? "Paid online" : "Paid"}
              </span>
            )}
            {isUnpaid && (
              <span
                title="Customer has not paid yet"
                style={{
                  ...badgeBase,
                  color: palette.dangerDark,
                  background: palette.dangerBg,
                  borderColor: palette.dangerBorder,
                }}
              >
                {t.payment_status === "partial" ? "Partial" : "Unpaid"}
              </span>
            )}
            {t.pay_first && (
              <span
                data-testid="ticket-pay-first"
                title="A pickup or delivery goes to the kitchen once it is paid"
                style={{ ...badgeBase, color: palette.warnDark, background: "#FFF7ED", borderColor: "#FDBA74" }}
              >
                Kitchen once paid
              </span>
            )}
            {Number(t.customer?.no_show_count ?? 0) > 0 && (
              <span
                data-testid="ticket-no-shows"
                title="Orders this customer did not come for"
                style={{ ...badgeBase, color: palette.dangerDark, background: palette.dangerBg, borderColor: palette.dangerBorder }}
              >
                {Number(t.customer?.no_show_count) === 1 ? "1 no-show" : `${Number(t.customer?.no_show_count)} no-shows`}
              </span>
            )}
            {t.table?.name ? (
              <span
                title={t.table.location ? `Table ${t.table.name} · ${t.table.location}` : `Table ${t.table.name}`}
                style={{
                  ...badgeBase,
                  color: "#9A3412",
                  background: "#FFF7ED",
                  borderColor: "#FDBA74",
                }}
              >
                🍽 {t.table.name}
              </span>
            ) : null}
            {prepaidDineIn && arrivalTime ? (
              <span
                title="Prepaid dine-in — customer arrival time"
                style={{
                  ...badgeBase,
                  color: typeTone.ink,
                  background: typeTone.tint,
                  borderColor: typeTone.border,
                }}
              >
                Arrives {arrivalTime}
              </span>
            ) : null}
          </div>
          <div
            className={isNarrow ? "pos-open-tickets-meta-clamp" : undefined}
            style={{
              fontSize: type.caption.fontSize,
              color: palette.panelMuted,
              marginTop: 6,
              lineHeight: 1.35,
            }}
          >
            {(t.items?.length ?? 0)} {(t.items?.length ?? 0) === 1 ? "item" : "items"}
            {t.type === "delivery" && t.delivery_island ? ` · ${t.delivery_island}` : ""}
            {ageIso ? (
              <span
                title={ticketAgeTitle(ageLevel, stage, { fulfil_date: t.fulfil_date })}
                style={{
                  color: ageLevel !== "ok" ? ageStyle.color : palette.panelMuted,
                  fontWeight: ageLevel !== "ok" ? 700 : 500,
                }}
              >
                {` · ${formatTicketAge(ageIso)}`}
              </span>
            ) : null}
            {kitchenNote ? ` · ${kitchenNote}` : ""}
            {!isNarrow && t.user?.name ? ` · ${t.user.name}` : ""}
            {t.customer?.name ? ` · ${t.customer.name}` : ""}
            {t.customer?.phone ? ` · ${t.customer.phone}` : ""}
            {t.ticket_note ? ` · ${t.ticket_note}` : ""}
          </div>
        </div>
        {!isNarrow && (
          <div style={{
            fontWeight: 800,
            fontSize: type.subtitle.fontSize,
            color: palette.panelInk,
            whiteSpace: "nowrap",
            flexShrink: 0,
            paddingTop: 1,
          }}>
            MVR {ticketDisplayTotal(t).toFixed(2)}
          </div>
        )}
      </div>

      <div style={{
        display: "flex",
        gap: space.s,
        flexWrap: "wrap",
      }}>
        {mergeTargetId === null && (
          <>
            {(stage === "parked" || stage === "tomorrow") && canHoldResume && (
              <ActionButton
                onClick={() => handleFireToKitchen(t)}
                busy={busy}
                bg="#A16207"
                confirm
                confirmLabel="Fire now? Tap to confirm"
                grow={isNarrow}
              >
                Fire to kitchen
              </ActionButton>
            )}
            {stage === "queued" && canManageOrderStatus && (
              <>
                <ActionButton
                  onClick={() => handleStartCooking(t)}
                  busy={busy}
                  bg="#A16207"
                  confirm
                  confirmLabel="Start cooking on kitchen display?"
                  grow={isNarrow}
                >
                  Start cooking
                </ActionButton>
                <ActionButton
                  onClick={() => handleMarkReady(t)}
                  busy={busy}
                  bg={palette.successDark}
                  grow={isNarrow}
                >
                  Mark ready
                </ActionButton>
              </>
            )}
            {stage === "cooking" && canManageOrderStatus && (() => {
              const needsReceive = requirePosReceivingBeforeReady
                && !(t as { pos_received_at?: string | null }).pos_received_at
                && (t as { kitchen_handover_status?: string | null }).kitchen_handover_status !== "received";
              return (
                <>
                  {needsReceive && (
                    <span
                      title="Optional when kitchen handover is enabled — Mark ready still works for small cafés"
                      style={{
                        flex: "1 1 100%",
                        padding: "6px 10px",
                        borderRadius: radius.m,
                        fontSize: type.caption.fontSize,
                        fontWeight: 600,
                        color: palette.warnDark,
                        background: palette.warnBg,
                        border: `1px dashed ${palette.warnBorder}`,
                      }}
                    >
                      Receive from kitchen when food arrives
                    </span>
                  )}
                  <ActionButton
                    onClick={() => handleMarkReady(t)}
                    busy={busy}
                    bg={palette.successDark}
                    grow={isNarrow}
                  >
                    Mark ready
                  </ActionButton>
                </>
              );
            })()}
            {stage === "ready" && isPaid && canManageOrderStatus && (
              <ActionButton
                onClick={() => handleMarkPickedUp(t)}
                busy={busy}
                bg="#0F766E"
                grow={isNarrow}
              >
                {doneLabel}
              </ActionButton>
            )}
            {isUnpaid && (
              <button
                className="pos-ticket-action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onResume(t);
                }}
                disabled={busy}
                style={{
                  ...btnPrimary(busy),
                  padding: `${space.s}px ${space.m}px`,
                  minHeight: 44,
                  fontSize: type.bodySm.fontSize,
                  flex: isNarrow ? "1 1 auto" : undefined,
                }}
              >
                Charge
              </button>
            )}
            {/* A paid ticket opens on a tap of the card too; the button says
                so on every size, so the phone and the tablet offer the same
                things. */}
            {mergeTargetId === null && !isUnpaid && (
              <button
                className="pos-ticket-action-btn"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onResume(t);
                }}
                disabled={busy}
                style={{
                  ...btnSecondary(busy),
                  padding: `${space.s}px ${space.m}px`,
                  minHeight: 44,
                  fontSize: type.bodySm.fontSize,
                  flex: isNarrow ? "1 1 auto" : undefined,
                }}
              >
                Open
              </button>
            )}
            {(() => {
              const showPayLink = isUnpaid && canSendPayLink && smsNotifications.send_pay_link;
              const showBillSms = canSendBill && smsNotifications.send_bill;
              const showMerge = t.payment_status === "unpaid";
              const showSplit = t.payment_status === "unpaid" && (t.items?.length ?? 0) > 1;
              const showVoid = !isPaid && canVoidOrders;
              // Print Bill is always available — More menu is never empty.
              const moreBtnStyle: CSSProperties = {
                width: "100%",
                textAlign: "left",
                padding: "10px 12px",
                minHeight: 44,
                fontSize: type.bodySm.fontSize,
                fontWeight: 700,
                border: "none",
                borderBottom: "1px solid #E2E8F0",
                background: "#fff",
                color: "#0F172A",
                cursor: busy ? "not-allowed" : "pointer",
              };
              return (
                <div ref={moreRef} style={{ position: "relative", flexShrink: 0 }}>
                  <button
                    ref={moreBtnRef}
                    type="button"
                    className="pos-ticket-action-btn"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (moreOpen) {
                        closeMore();
                      } else {
                        setMoreOpen(true);
                      }
                    }}
                    style={{
                      ...btnSecondary(busy),
                      padding: `${space.s}px ${space.m}px`,
                      minHeight: 44,
                      fontSize: type.bodySm.fontSize,
                    }}
                    aria-expanded={moreOpen}
                    aria-haspopup="menu"
                  >
                    More
                  </button>
                  {moreOpen && moreMenuStyle && (
                    <div
                      ref={moreMenuRef}
                      role="menu"
                      tabIndex={-1}
                      onClick={(e) => e.stopPropagation()}
                      style={moreMenuStyle}
                    >
                      {showPayLink && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy}
                          style={moreBtnStyle}
                          onClick={() => {
                            closeMore();
                            handleSendPayLink(t);
                          }}
                        >
                          💳 Send pay link
                        </button>
                      )}
                      {showBillSms && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy}
                          style={moreBtnStyle}
                          onClick={() => {
                            closeMore();
                            handleSendBill(t);
                          }}
                        >
                          📱 Send Bill SMS
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        disabled={busy}
                        style={moreBtnStyle}
                        onClick={() => {
                          closeMore();
                          handlePrintBill(t);
                        }}
                      >
                        🖨 Print Bill
                      </button>
                      {handleBillLink && (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            style={moreBtnStyle}
                            title="Copy the bill link to paste in WhatsApp, Viber or any chat"
                            onClick={() => {
                              closeMore();
                              handleBillLink(t, true);
                            }}
                          >
                            🔗 Copy bill link
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            style={moreBtnStyle}
                            title="Share the bill link to WhatsApp, Viber or another app"
                            onClick={() => {
                              closeMore();
                              handleBillLink(t, false);
                            }}
                          >
                            📤 Share bill link
                          </button>
                        </>
                      )}
                      {showMerge && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy}
                          style={moreBtnStyle}
                          title="Merge another open ticket into this one"
                          onClick={() => {
                            closeMore();
                            handleStartMerge(t);
                          }}
                        >
                          🔀 Merge
                        </button>
                      )}
                      {showSplit && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy}
                          style={moreBtnStyle}
                          title="Split items off into a new ticket"
                          onClick={() => {
                            closeMore();
                            onSplit(t);
                          }}
                        >
                          ✂️ Split
                        </button>
                      )}
                      {showVoid && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={busy}
                          style={{
                            ...moreBtnStyle,
                            color: palette.dangerDark,
                            borderBottom: "none",
                          }}
                          title="Void this ticket (returns stock, releases holds)"
                          onClick={() => {
                            closeMore();
                            onVoid(t);
                          }}
                        >
                          🗑️ Void
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}
        {isMergeTarget && (
          <span style={{ fontSize: type.bodySm.fontSize, color: "#1E40AF", fontWeight: 700 }}>
            Target — pick a source ticket to merge in.
          </span>
        )}
      </div>

      {msg && (
        <div style={{
          fontSize: type.caption.fontSize,
          color: msg.kind === "ok" ? palette.successDark : palette.dangerDark,
          fontWeight: 600,
        }}>
          {msg.text}
        </div>
      )}
    </div>
  );
}
