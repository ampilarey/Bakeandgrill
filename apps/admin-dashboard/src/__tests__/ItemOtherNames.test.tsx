import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ItemOtherNames } from '../components/ItemOtherNames';

const { getItemOtherNames, addItemOtherName, removeItemOtherName } = vi.hoisted(() => ({
  getItemOtherNames: vi.fn(), addItemOtherName: vi.fn(), removeItemOtherName: vi.fn(),
}));
vi.mock('../api/operations', () => ({ getItemOtherNames, addItemOtherName, removeItemOtherName }));

const learned = { id: 3, text: 'B/CRUMB 1KG', unit: 'kg', uses: 2, source: 'learned' as const };
const typed = { id: 4, text: 'Kundi Big', unit: null, uses: 0, source: 'typed' as const };

// Owner, 2026-12-05: a bakery's receipt says "Kundi Big" for bread crumbs.
describe('ItemOtherNames', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getItemOtherNames.mockResolvedValue({ names: [learned] });
  });

  it('lists what bills taught, adds a typed name and takes one off', async () => {
    addItemOtherName.mockResolvedValue({ names: [learned, typed] });
    removeItemOtherName.mockResolvedValue({ names: [typed] });
    render(<ItemOtherNames itemId={7} itemName="Bread crumbs" canManage />);

    expect(await screen.findByTestId('other-name-3')).toHaveTextContent('B/CRUMB 1KG · by the kg · from a bill');
    fireEvent.change(screen.getByLabelText('Another name for Bread crumbs'), { target: { value: ' Kundi Big ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add name' }));
    await waitFor(() => expect(addItemOtherName).toHaveBeenCalledWith(7, 'Kundi Big', false));
    expect(await screen.findByTestId('other-name-4')).toHaveTextContent('Kundi Big');

    fireEvent.click(screen.getByRole('button', { name: 'Remove the name B/CRUMB 1KG' }));
    await waitFor(() => expect(removeItemOtherName).toHaveBeenCalledWith(7, 3));
    await waitFor(() => expect(screen.queryByTestId('other-name-3')).not.toBeInTheDocument());
  });

  it('asks before moving a name another item has', async () => {
    addItemOtherName
      .mockRejectedValueOnce(Object.assign(new Error('taken'), { body: { held_by: { id: 2, name: 'Flour' } } }))
      .mockResolvedValueOnce({ names: [typed] });
    render(<ItemOtherNames itemId={7} itemName="Bread crumbs" canManage />);
    await screen.findByTestId('other-name-3');

    fireEvent.change(screen.getByLabelText('Another name for Bread crumbs'), { target: { value: 'Kundi Big' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add name' }));
    expect(await screen.findByTestId('other-name-taken')).toHaveTextContent('already another name of Flour');
    fireEvent.click(screen.getByRole('button', { name: 'Move it to Bread crumbs' }));
    await waitFor(() => expect(addItemOtherName).toHaveBeenLastCalledWith(7, 'Kundi Big', true));
  });

  it('only shows the names to someone who cannot change the item', async () => {
    render(<ItemOtherNames itemId={7} itemName="Bread crumbs" canManage={false} />);
    await screen.findByTestId('other-name-3');
    expect(screen.queryByRole('button', { name: 'Add name' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove the name/ })).not.toBeInTheDocument();
  });
});
