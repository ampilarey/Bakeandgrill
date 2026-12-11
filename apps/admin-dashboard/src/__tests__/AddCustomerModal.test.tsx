import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AddCustomerModal } from '../components/AddCustomerModal';
import * as api from '../api';

function type(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe('AddCustomerModal', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('adds the customer and approves the typed credit limit', async () => {
    const make = vi.spyOn(api, 'quickCreateCustomer').mockResolvedValue({ customer: { id: 7 }, created: true });
    const credit = vi.spyOn(api, 'updateCustomerCredit').mockResolvedValue({ customer: {} as never });
    const onDone = vi.fn();
    render(<AddCustomerModal canCredit onClose={() => {}} onDone={onDone} />);
    type('add-customer-phone', '7771234');
    type('add-customer-name', 'Ali');
    type('add-customer-limit', '5000');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(7, ''));
    expect(make).toHaveBeenCalledWith({ phone: '7771234', name: 'Ali' });
    expect(credit).toHaveBeenCalledWith(7, { action: 'approve', credit_limit_mvr: 5000, credit_payment_terms_days: 30 });
  });

  it('with no limit typed it asks for no credit', async () => {
    vi.spyOn(api, 'quickCreateCustomer').mockResolvedValue({ customer: { id: 8 }, created: true });
    const credit = vi.spyOn(api, 'updateCustomerCredit');
    const onDone = vi.fn();
    render(<AddCustomerModal canCredit onClose={() => {}} onDone={onDone} />);
    type('add-customer-phone', '7771234');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(8, ''));
    expect(credit).not.toHaveBeenCalled();
  });

  it('never changes the credit of a number already on file', async () => {
    vi.spyOn(api, 'quickCreateCustomer').mockResolvedValue({ customer: { id: 9 }, created: false });
    const credit = vi.spyOn(api, 'updateCustomerCredit');
    const onDone = vi.fn();
    render(<AddCustomerModal canCredit onClose={() => {}} onDone={onDone} />);
    type('add-customer-phone', '7771234');
    type('add-customer-limit', '5000');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0][0]).toBe(9);
    expect(onDone.mock.calls[0][1]).toMatch(/already a customer/);
    expect(credit).not.toHaveBeenCalled();
  });

  it('says so when the customer was added but the limit was refused', async () => {
    vi.spyOn(api, 'quickCreateCustomer').mockResolvedValue({ customer: { id: 10 }, created: true });
    vi.spyOn(api, 'updateCustomerCredit').mockRejectedValue(new Error('Above the maximum'));
    const onDone = vi.fn();
    render(<AddCustomerModal canCredit onClose={() => {}} onDone={onDone} />);
    type('add-customer-phone', '7771234');
    type('add-customer-limit', '99999');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0][1]).toMatch(/credit limit was not set: Above the maximum/);
  });

  it('adds a customer with no phone by name alone', async () => {
    const make = vi.spyOn(api, 'quickCreateCustomer').mockResolvedValue({ customer: { id: 11 }, created: true });
    const onDone = vi.fn();
    render(<AddCustomerModal canCredit onClose={() => {}} onDone={onDone} />);
    fireEvent.click(screen.getByTestId('add-customer-no-phone'));
    expect(screen.queryByTestId('add-customer-phone')).toBeNull();
    fireEvent.click(screen.getByTestId('add-customer-save'));
    expect(make).not.toHaveBeenCalled();
    type('add-customer-name', 'Akuru Office');
    type('add-customer-email', 'not an email');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    expect(make).not.toHaveBeenCalled();
    type('add-customer-email', 'office@akuru.test');
    fireEvent.click(screen.getByTestId('add-customer-save'));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(11, ''));
    expect(make).toHaveBeenCalledWith({ no_phone: true, name: 'Akuru Office', email: 'office@akuru.test' });
  });

  it('offers no credit box to someone who may not approve credit', () => {
    render(<AddCustomerModal canCredit={false} onClose={() => {}} onDone={() => {}} />);
    expect(screen.queryByTestId('add-customer-limit')).toBeNull();
  });
});
