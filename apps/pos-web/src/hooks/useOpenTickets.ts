import { useCallback, useEffect, useMemo, useState } from "react";
import {
  cancelOrder,
  fetchActiveOrdersMine,
  fetchActiveOrdersOnline,
  fetchActiveOrdersVenueWide,
  fireOrderToKitchen,
  payFirstRefusal,
  markOrderPickedUp,
  markOrderReady,
  startOrderCooking,
  mergeOpenTickets,
  sendBill,
  sendPayLink,
  splitOpenTicket,
} from "../api";
import {
  type OpenTicket,
  ticketStage,
  type TicketStage,
} from "../utils/openTicketUtils";
import { compareTicketsByAge } from "../utils/ticketAging";
import { textablePhone } from "../utils/textablePhone";

export type { OpenTicket, TicketStage };

export type OpenTicketsFilterKey =
  | "all"
  | "stage:queued" | "stage:cooking" | "stage:ready" | "stage:parked" | "stage:tomorrow"
  | "type:dine_in" | "type:takeaway" | "type:online_pickup" | "type:delivery"
  | "payment:paid" | "payment:unpaid";

const POLL_MS = 30_000;

export type UseOpenTicketsOptions = {
  /** Prefill for Send Bill when the ticket has no linked customer. */
  cartCustomerPhone?: string | null;
  /** Called after a successful void so pending-payment state can clear. */
  onOrderCancelled?: (orderId: number) => void;
};

export function useOpenTickets({ cartCustomerPhone, onOrderCancelled }: UseOpenTicketsOptions = {}) {
  const [tickets, setTickets] = useState<OpenTicket[]>([]);
  /** Server total for the current list scope (may exceed loaded rows). */
  const [activeTotal, setActiveTotal] = useState(0);
  // Default all-staff so the list matches the sales-page badge. Cashiers
  // can narrow to tickets they created via the scope chips.
  const [listScope, setListScope] = useState<"all" | "mine" | "online">("all");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rowMsg, setRowMsg] = useState<{ id: number; text: string; kind: "ok" | "err" } | null>(null);

  useEffect(() => {
    if (!rowMsg) return;
    const ms = rowMsg.kind === "err" ? 10000 : 6000;
    const handle = window.setTimeout(() => setRowMsg(null), ms);
    return () => window.clearTimeout(handle);
  }, [rowMsg]);

  const [phonePrompt, setPhonePrompt] = useState<{
    ticket: OpenTicket;
    phone: string;
    purpose: "bill" | "pay_link";
  } | null>(null);

  const [activeFilter, setActiveFilter] = useState<OpenTicketsFilterKey>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [, setAgeTick] = useState(0);

  useEffect(() => {
    const timerId = window.setInterval(() => setAgeTick((t) => t + 1), 30_000);
    return () => window.clearInterval(timerId);
  }, []);

  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null);
  const [mergeConfirm, setMergeConfirm] = useState<{ target: OpenTicket; source: OpenTicket } | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  /** Collect-tomorrow ticket awaiting confirm before early fire. */
  const [fireEarlyConfirm, setFireEarlyConfirm] = useState<OpenTicket | null>(null);
  const [splitFor, setSplitFor] = useState<OpenTicket | null>(null);
  /**
   * Mark ready and Collected / Picked up / Delivered ask once more in a
   * pop-up (owner, 2026-10-15): one notifies the customer, the other
   * takes the order off Active orders with no undo.
   */
  const [statusConfirm, setStatusConfirm] = useState<
    { ticket: OpenTicket; kind: "ready" | "done" } | null
  >(null);
  /** Copy / Share bill link: the sheet with the invoice link, QR and share buttons. */
  const [billLink, setBillLink] = useState<
    { ticket: OpenTicket; url: string | null; error: string | null; copyOnOpen: boolean } | null
  >(null);
  /**
   * FIX 19 — when window.open is blocked (mobile Safari, popup-blocker,
   * kiosk), we fall back to an in-app modal so the cashier can still get
   * the invoice URL onto the customer's phone via QR / clipboard.
   */
  const [printBillFallback, setPrintBillFallback] = useState<
    { ticket: OpenTicket; url: string } | null
  >(null);

  const loadActiveOrders = useCallback(async () => {
    if (listScope === "mine") {
      return fetchActiveOrdersMine();
    }
    if (listScope === "online") {
      return fetchActiveOrdersOnline();
    }
    return fetchActiveOrdersVenueWide();
  }, [listScope]);

  useEffect(() => {
    let cancelled = false;

    const reload = async (showSpinner: boolean) => {
      if (cancelled) return;
      try {
        if (showSpinner) setLoading(true);
        const { data, total } = await loadActiveOrders();
        if (!cancelled) {
          setTickets(data);
          setActiveTotal(total);
          setErr("");
        }
      } catch (e) {
        if (!cancelled && showSpinner) setErr((e as Error).message);
      } finally {
        if (!cancelled && showSpinner) setLoading(false);
      }
    };

    void reload(true);

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload(false);
    }, POLL_MS);

    const onVisible = () => {
      if (document.visibilityState === "visible") void reload(false);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadActiveOrders]);

  const patchTicket = useCallback((id: number, patch: Partial<OpenTicket>) => {
    setTickets((curr) =>
      curr.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }, []);

  // Pay first (owner, 2026-11-29): the server refused to send an unpaid pickup or delivery to
  // the kitchen. The pop-up offers the pay link and, for someone allowed, a reason to send it.
  const [payFirst, setPayFirst] = useState<{ ticket: OpenTicket; action: "fire" | "start"; canOverride: boolean } | null>(null);

  const executeFireToKitchen = useCallback(async (t: OpenTicket, unpaidReason?: string) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      if (unpaidReason) await fireOrderToKitchen(t.id, unpaidReason);
      else await fireOrderToKitchen(t.id);
      patchTicket(t.id, { status: "pending", fired_at: new Date().toISOString(), pay_first: false });
      setRowMsg({ id: t.id, kind: "ok", text: unpaidReason ? "Sent to kitchen unpaid. The owner is told." : "Sent to kitchen." });
      setPayFirst(null);
    } catch (e) {
      const refused = payFirstRefusal(e);
      if (refused) {
        setPayFirst({ ticket: t, action: "fire", canOverride: refused.canOverride });
      } else {
        setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't fire to kitchen" });
      }
    } finally {
      setBusyId(null);
    }
  }, [patchTicket]);

  /**
   * Fire to kitchen. Collect-tomorrow tickets still waiting on a future day
   * need an explicit confirm — firing early sends tomorrow's food today.
   * On collection day (stage "parked") and for ordinary tickets: one tap.
   */
  const handleFireToKitchen = useCallback((t: OpenTicket) => {
    if (ticketStage(t) === "tomorrow") {
      setFireEarlyConfirm(t);
      return;
    }
    void executeFireToKitchen(t);
  }, [executeFireToKitchen]);

  const cancelFireEarly = useCallback(() => {
    setFireEarlyConfirm(null);
  }, []);

  const confirmFireEarly = useCallback(async () => {
    const t = fireEarlyConfirm;
    if (!t) return;
    await executeFireToKitchen(t);
    setFireEarlyConfirm(null);
  }, [fireEarlyConfirm, executeFireToKitchen]);

  const doSendPayLink = async (t: OpenTicket, phone?: string) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = await sendPayLink(t.id, phone);
      setRowMsg({ id: t.id, kind: "ok", text: `Pay link sent (MVR ${Number(res.amount).toFixed(2)}) to ${res.sent_to}` });
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't send pay link" });
    } finally {
      setBusyId(null);
    }
  };

  /** Always asks first, with the number filled in to check (owner, 2026-10-15). */
  const handleSendPayLink = (t: OpenTicket) => {
    setPhonePrompt({ ticket: t, phone: textablePhone(t.customer?.phone) || textablePhone(cartCustomerPhone), purpose: "pay_link" });
  };

  const handleStartCooking = async (t: OpenTicket, unpaidReason?: string) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = unpaidReason ? await startOrderCooking(t.id, unpaidReason) : await startOrderCooking(t.id);
      patchTicket(t.id, { status: res.order.status, pay_first: false });
      if (!res.unchanged) {
        setRowMsg({ id: t.id, kind: "ok", text: unpaidReason ? "Cooking, unpaid. The owner is told." : "Cooking — sent to kitchen." });
      }
      setPayFirst(null);
    } catch (e) {
      const refused = payFirstRefusal(e);
      if (refused) {
        setPayFirst({ ticket: t, action: "start", canOverride: refused.canOverride });
      } else {
        setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't start cooking" });
      }
    } finally {
      setBusyId(null);
    }
  };

  const cancelPayFirst = () => setPayFirst(null);

  const confirmPayFirstUnpaid = (reason: string) => {
    if (!payFirst || reason.trim().length < 3) return;
    if (payFirst.action === "fire") void executeFireToKitchen(payFirst.ticket, reason.trim());
    else void handleStartCooking(payFirst.ticket, reason.trim());
  };

  const payLinkFromPayFirst = () => {
    if (!payFirst) return;
    const t = payFirst.ticket;
    setPayFirst(null);
    handleSendPayLink(t);
  };

  const handleMarkReady = (t: OpenTicket) => {
    setStatusConfirm({ ticket: t, kind: "ready" });
  };

  const handleMarkPickedUp = (t: OpenTicket) => {
    setStatusConfirm({ ticket: t, kind: "done" });
  };

  const cancelStatusConfirm = useCallback(() => setStatusConfirm(null), []);

  const executeMarkReady = async (t: OpenTicket) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = await markOrderReady(t.id);
      patchTicket(t.id, { status: res.order.status });
      if (!res.unchanged) {
        setRowMsg({ id: t.id, kind: "ok", text: "Marked ready — customer notified." });
      }
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't mark ready" });
    } finally {
      setBusyId(null);
    }
  };

  const confirmVoidTicket = async (t: OpenTicket, reason: string, noShow = false) => {
    const trimmed = reason.trim();
    if (trimmed.length === 0) return false;

    try {
      await cancelOrder(t.id, trimmed, noShow);
      setTickets((curr) => curr.filter((row) => row.id !== t.id));
      setRowMsg({ id: t.id, kind: "ok", text: `Ticket voided — ${trimmed}` });
      onOrderCancelled?.(t.id);
      return true;
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't void ticket" });
      return false;
    }
  };

  const executeMarkPickedUp = async (t: OpenTicket) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = await markOrderPickedUp(t.id);
      setTickets((curr) => curr.filter((row) => row.id !== t.id));
      if (res.unchanged) {
        // Already completed — no need to toast, just disappeared.
      }
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Couldn't mark picked up" });
    } finally {
      setBusyId(null);
    }
  };

  const doSendBill = async (t: OpenTicket, phone: string) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = await sendBill(t.id, phone);
      setRowMsg({ id: t.id, kind: "ok", text: `Bill sent to ${phone}` });
      setTickets((curr) =>
        curr.map((row) =>
          row.id === t.id
            ? { ...row, customer: (res.order as { customer?: OpenTicket["customer"] })?.customer ?? row.customer }
            : row,
        ),
      );
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Failed to send" });
    } finally {
      setBusyId(null);
    }
  };

  const confirmStatus = async () => {
    const pending = statusConfirm;
    if (!pending) return;
    setStatusConfirm(null);
    if (pending.kind === "ready") {
      await executeMarkReady(pending.ticket);
      return;
    }
    await executeMarkPickedUp(pending.ticket);
  };

  /** Always asks first, with the number filled in to check (owner, 2026-10-15). */
  const handleSendBill = (t: OpenTicket) => {
    setPhonePrompt({ ticket: t, phone: textablePhone(t.customer?.phone) || textablePhone(cartCustomerPhone), purpose: "bill" });
  };

  /**
   * Copy bill link / Share bill link: fetch the invoice link without sending
   * anything (send-bill with no phone is silent), then show it in a sheet whose
   * buttons copy it or hand it to the iPad's share sheet, WhatsApp or Viber.
   * The share itself is a tap inside the sheet, so Safari allows it.
   */
  const handleBillLink = async (t: OpenTicket, copyOnOpen: boolean) => {
    setBillLink({ ticket: t, url: null, error: null, copyOnOpen });
    try {
      const res = await sendBill(t.id);
      setBillLink((cur) => (cur && cur.ticket.id === t.id ? { ...cur, url: res.link } : cur));
    } catch (e) {
      setBillLink((cur) => (cur && cur.ticket.id === t.id
        ? { ...cur, error: (e as Error).message || "Couldn't get the bill link" }
        : cur));
    }
  };

  const closeBillLink = useCallback(() => setBillLink(null), []);

  const submitPhonePrompt = async () => {
    if (!phonePrompt) return;
    const phone = phonePrompt.phone.trim();
    if (!phone) return;
    const ticket = phonePrompt.ticket;
    const purpose = phonePrompt.purpose;
    setPhonePrompt(null);
    if (purpose === "pay_link") {
      await doSendPayLink(ticket, phone);
      return;
    }
    await doSendBill(ticket, phone);
  };

  const handlePrintBill = async (t: OpenTicket) => {
    setBusyId(t.id);
    setRowMsg(null);
    try {
      const res = await sendBill(t.id);
      const link = res.link;
      const url = link.includes("?") ? `${link}&print=1` : `${link}?print=1`;
      const win = window.open(url, "_blank", "noopener,noreferrer");
      if (!win) {
        // FIX 19 — instead of only toasting, surface an in-app fallback
        // modal with the invoice URL + a scannable QR (customer's phone
        // can grab it directly). Clipboard copy is still attempted as a
        // best-effort convenience for desktop cashiers.
        try { await navigator.clipboard.writeText(url); } catch { /* permissions */ }
        setPrintBillFallback({ ticket: t, url });
      }
    } catch (e) {
      setRowMsg({ id: t.id, kind: "err", text: (e as Error).message || "Failed to open invoice" });
    } finally {
      setBusyId(null);
    }
  };

  const closePrintBillFallback = useCallback(() => setPrintBillFallback(null), []);

  const handleStartMerge = (target: OpenTicket) => {
    setMergeTargetId(target.id);
    setRowMsg(null);
  };

  const handleCancelMerge = () => {
    setMergeTargetId(null);
    setMergeConfirm(null);
  };

  const handlePickMergeSource = (source: OpenTicket) => {
    if (mergeTargetId === null || source.id === mergeTargetId) {
      setMergeTargetId(null);
      return;
    }
    const target = tickets.find((t) => t.id === mergeTargetId);
    if (!target) {
      setMergeTargetId(null);
      return;
    }
    setMergeConfirm({ target, source });
  };

  const handleConfirmMerge = async () => {
    if (!mergeConfirm) return;
    const { target, source } = mergeConfirm;
    setMergeBusy(true);
    setRowMsg(null);
    try {
      await mergeOpenTickets(target.id, { source_id: source.id });
      const fresh = await loadActiveOrders();
      setTickets(fresh.data);
      setActiveTotal(fresh.total);
      setMergeTargetId(null);
      setMergeConfirm(null);
      setRowMsg({
        id: target.id,
        kind: "ok",
        text: `Merged ${source.order_number} into ${target.order_number}.`,
      });
    } catch (e) {
      setRowMsg({ id: source.id, kind: "err", text: (e as Error).message || "Couldn't merge" });
    } finally {
      setMergeBusy(false);
    }
  };

  const handleSplitConfirm = async (sourceId: number, itemIds: number[]) => {
    setBusyId(sourceId);
    setRowMsg(null);
    try {
      const res = await splitOpenTicket(sourceId, { item_ids: itemIds });
      setSplitFor(null);
      setRowMsg({
        id: sourceId,
        kind: "ok",
        text: `Split into order #${res.split.id} (MVR ${Number(res.split.total).toFixed(2)})`,
      });
      const fresh = await loadActiveOrders();
      setTickets(fresh.data);
      setActiveTotal(fresh.total);
    } catch (e) {
      setRowMsg({ id: sourceId, kind: "err", text: (e as Error).message || "Couldn't split" });
    } finally {
      setBusyId(null);
    }
  };

  const filteredTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets
      .filter((t) => {
        if (activeFilter === "all") {
          // no chip-level filter
        } else if (activeFilter.startsWith("stage:")) {
          const want = activeFilter.slice(6) as TicketStage;
          if (ticketStage(t) !== want) return false;
        } else if (activeFilter.startsWith("type:")) {
          const want = activeFilter.slice(5);
          if (t.type !== want) return false;
        } else if (activeFilter === "payment:paid") {
          if (t.payment_status !== "paid") return false;
        } else if (activeFilter === "payment:unpaid") {
          if (t.payment_status === "paid") return false;
        }
        if (q.length > 0) {
          const tableHay = t.table
            ? `${t.table.name ?? ""} ${t.table.location ?? ""}`
            : "";
          const haystack = [
            t.order_number,
            t.ticket_name ?? "",
            t.ticket_note ?? "",
            t.customer?.name ?? "",
            t.customer?.phone ?? "",
            tableHay,
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => compareTicketsByAge(a, b, ticketStage));
  }, [tickets, activeFilter, search]);

  const searchScopedTickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tickets;
    return tickets.filter((t) => {
      const tableHay = t.table
        ? `${t.table.name ?? ""} ${t.table.location ?? ""}`
        : "";
      const haystack = [
        t.order_number,
        t.ticket_name ?? "",
        t.ticket_note ?? "",
        t.customer?.name ?? "",
        t.customer?.phone ?? "",
        tableHay,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [tickets, search]);

  const allCount = search.trim() ? searchScopedTickets.length : activeTotal;

  const paymentCounts = useMemo(() => {
    let paid = 0;
    let unpaid = 0;
    searchScopedTickets.forEach((t) => {
      if (t.payment_status === "paid") paid++;
      else unpaid++;
    });
    return { paid, unpaid };
  }, [searchScopedTickets]);

  const typeCounts = useMemo(() => {
    const counts = { dine_in: 0, takeaway: 0, online_pickup: 0, delivery: 0 };
    searchScopedTickets.forEach((t) => {
      if (t.type === "dine_in") counts.dine_in++;
      else if (t.type === "takeaway") counts.takeaway++;
      else if (t.type === "online_pickup") counts.online_pickup++;
      else if (t.type === "delivery") counts.delivery++;
    });
    return counts;
  }, [searchScopedTickets]);

  const stageCounts = useMemo(() => {
    const counts = { parked: 0, queued: 0, cooking: 0, ready: 0, tomorrow: 0 };
    searchScopedTickets.forEach((t) => {
      counts[ticketStage(t)]++;
    });
    return counts;
  }, [searchScopedTickets]);

  const selectListScope = useCallback((scope: "all" | "mine" | "online") => {
    setListScope(scope);
    setActiveFilter("all");
  }, []);

  const toggleSearchOpen = useCallback(() => {
    setSearchOpen((v) => {
      const next = !v;
      if (!next) setSearch("");
      return next;
    });
  }, []);

  return {
    tickets,
    loading,
    err,
    listScope,
    selectListScope,
    busyId,
    rowMsg,
    phonePrompt,
    setPhonePrompt,
    activeFilter,
    setActiveFilter,
    searchOpen,
    search,
    setSearch,
    toggleSearchOpen,
    mergeTargetId,
    mergeConfirm,
    setMergeConfirm,
    mergeBusy,
    splitFor,
    setSplitFor,
    filteredTickets,
    allCount,
    paymentCounts,
    typeCounts,
    stageCounts,
    handleFireToKitchen,
    fireEarlyConfirm,
    payFirst,
    cancelPayFirst,
    confirmPayFirstUnpaid,
    payLinkFromPayFirst,
    cancelFireEarly,
    confirmFireEarly,
    handleSendPayLink,
    handleStartCooking,
    handleMarkReady,
    confirmVoidTicket,
    handleMarkPickedUp,
    statusConfirm,
    confirmStatus,
    cancelStatusConfirm,
    handleSendBill,
    billLink,
    handleBillLink,
    closeBillLink,
    submitPhonePrompt,
    handlePrintBill,
    handleStartMerge,
    handleCancelMerge,
    handlePickMergeSource,
    handleConfirmMerge,
    handleSplitConfirm,
    /** FIX 19 — popup-blocked print bill fallback (URL + QR modal). */
    printBillFallback,
    closePrintBillFallback,
  };
}
