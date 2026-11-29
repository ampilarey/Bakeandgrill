/**
 * Pay first (owner, 2026-11-29): the till says an unpaid pickup or delivery waits for payment,
 * offers the pay link, and lets someone allowed send it to the kitchen with a reason.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PayFirstModal } from "./PayFirstModal";
import { VoidConfirmModal } from "./VoidConfirmModal";
import { payFirstRefusal } from "../../api/orders";
import { ApiRequestError } from "../../api/client";
import type { OpenTicket } from "../../utils/openTicketUtils";

const ticket = {
  id: 7, order_number: "BG-1", ticket_name: "Naleez", total: 700, items: [],
  customer: { id: 3, name: "Naleez", phone: "7757387", no_show_count: 2 },
} as unknown as OpenTicket;

describe("PayFirstModal", () => {
  it("offers the pay link and nothing else to a cashier", () => {
    const onSendPayLink = vi.fn();
    render(<PayFirstModal ticket={ticket} canOverride={false} canSendPayLink busy={false} onCancel={() => {}} onSendPayLink={onSendPayLink} onSendUnpaid={() => {}} />);
    expect(screen.getByText("Not paid yet")).toBeTruthy();
    expect(screen.getByTestId("pay-first-no-shows").textContent).toContain("did not come 2 times");
    expect(screen.queryByRole("button", { name: "Send to kitchen unpaid" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send pay link" }));
    expect(onSendPayLink).toHaveBeenCalled();
  });

  it("lets someone allowed send it unpaid only with a reason", () => {
    const onSendUnpaid = vi.fn();
    render(<PayFirstModal ticket={ticket} canOverride canSendPayLink busy={false} onCancel={() => {}} onSendPayLink={() => {}} onSendUnpaid={onSendUnpaid} />);
    const send = screen.getByRole("button", { name: "Send to kitchen unpaid" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Send it unpaid/), { target: { value: "Regular, pays on pickup" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onSendUnpaid).toHaveBeenCalledWith("Regular, pays on pickup");
  });

  it("reads the server's refusal and nothing else as pay first", () => {
    const refused = new ApiRequestError("Not paid", 422, { code: "pay_first", message: "Not paid", can_override: true });
    expect(payFirstRefusal(refused)).toEqual({ message: "Not paid", canOverride: true });
    expect(payFirstRefusal(new ApiRequestError("Other", 422, { message: "Other" }))).toBeNull();
    expect(payFirstRefusal(new Error("offline"))).toBeNull();
  });
});

describe("VoidConfirmModal", () => {
  it("has a tick for a customer who did not come", () => {
    const onNoShowChange = vi.fn();
    render(<VoidConfirmModal ticket={ticket} reason="" busy={false} noShow={false} onNoShowChange={onNoShowChange} onReasonChange={() => {}} onCancel={() => {}} onConfirm={() => {}} />);
    fireEvent.click(screen.getByTestId("void-no-show"));
    expect(onNoShowChange).toHaveBeenCalledWith(true);
  });
});
