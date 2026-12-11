import { useState } from 'react';
import { CREDIT_PAYMENT_TERMS_OPTIONS, quickCreateCustomer, updateCustomerCredit } from '../api';
import { Btn, ErrorMsg, Input, Modal, ModalActions, Select, Switch } from './SharedUI';

/**
 * Admin → Customers → Add customer (owner, 2026-12-11: "I need it from admin
 * also"). The till's own quick-create makes the customer; a credit limit typed
 * here is approved through the customer's Credit section's own call, so there
 * is one way to make a customer and one way to approve credit.
 */
export function AddCustomerModal({
  canCredit, onClose, onDone,
}: {
  /** Whether this person may approve credit (customers.credit.manage). */
  canCredit: boolean;
  onClose: () => void;
  /** The customer is on file. `note` says what still needs a look. */
  onDone: (customerId: number, note: string) => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  // An office or a person with no mobile: known by name alone, never texted.
  const [noPhone, setNoPhone] = useState(false);
  const [limit, setLimit] = useState('');
  const [terms, setTerms] = useState('30');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    const amount = limit.trim() === '' ? null : parseFloat(limit);
    if (noPhone && name.trim().length < 2) { setError('Type the name: with no phone it is how they are found.'); return; }
    if (!noPhone && phone.trim() === '') { setError('Type the phone number, or switch on No phone number.'); return; }
    if (email.trim() !== '' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setError('That email does not look right.'); return; }
    if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
      setError('The credit limit must be more than 0, or leave it empty.');
      return;
    }
    setSaving(true);
    setError('');
    let id: number;
    let created: boolean;
    try {
      const res = await quickCreateCustomer(noPhone
        ? { no_phone: true, name: name.trim(), email: email.trim() || undefined }
        : { phone: phone.trim(), name: name.trim() || undefined, email: email.trim() || undefined });
      id = res.customer.id;
      created = res.created;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add the customer.');
      setSaving(false);
      return;
    }
    if (!created) {
      onDone(id, 'This number is already a customer. Nothing was changed: check the credit limit here.');
      return;
    }
    if (amount === null) { onDone(id, ''); return; }
    try {
      await updateCustomerCredit(id, {
        action: 'approve',
        credit_limit_mvr: amount,
        credit_payment_terms_days: Number(terms),
      });
      onDone(id, '');
    } catch (e) {
      const why = e instanceof Error ? e.message : '';
      onDone(id, `The customer was added, but the credit limit was not set${why ? `: ${why}` : '.'} Set it in the Credit section here.`);
    }
  };

  return (
    <Modal title="Add customer" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {!noPhone && (
          <Input label="Phone" data-testid="add-customer-phone" inputMode="tel" autoFocus
            value={phone} onChange={setPhone} placeholder="7xxxxxx" />
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: 'var(--color-text)' }}>
          <Switch data-testid="add-customer-no-phone" aria-label="No phone number" checked={noPhone} onChange={setNoPhone} />
          No phone number
        </label>
        {noPhone && (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--color-text-secondary)' }}>
            They are found by name. Nothing can be texted to them, and they cannot sign in to the order app,
            until a number is added on their card. With an email below, their receipts, bills and reminders
            go there.
          </p>
        )}
        <Input label={noPhone ? 'Name' : 'Name (optional)'} data-testid="add-customer-name"
          value={name} onChange={setName} />
        <Input label="Email (optional)" data-testid="add-customer-email" type="email" inputMode="email"
          autoCapitalize="none" value={email} onChange={setEmail} placeholder="name@example.com" />
        {canCredit && (
          <>
            <Input label="Credit limit (MVR, optional)" data-testid="add-customer-limit"
              type="number" min="0" step="0.01" inputMode="decimal"
              value={limit} onChange={setLimit} placeholder="Empty: no credit" />
            {limit.trim() !== '' && (
              <Select label="Payment terms" data-testid="add-customer-terms" value={terms} onChange={setTerms}
                options={CREDIT_PAYMENT_TERMS_OPTIONS.map((d) => ({ value: String(d), label: `Net ${d} days` }))} />
            )}
          </>
        )}
        {error && <ErrorMsg message={error} />}
      </div>
      <ModalActions>
        <Btn variant="secondary" onClick={onClose} disabled={saving}>Cancel</Btn>
        <Btn data-testid="add-customer-save" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Add customer'}
        </Btn>
      </ModalActions>
    </Modal>
  );
}
