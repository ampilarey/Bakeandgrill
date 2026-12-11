import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const fetchInbox = vi.fn(async () => ({ rows: [], total: 4 }));
vi.mock('../api', () => ({ fetchInbox: () => fetchInbox() }));

import { useInbox } from './useInbox';

function Count({ id }: { id: string }) {
  const { total } = useInbox();
  return <span data-testid={id}>{total}</span>;
}

/** Admin audit, 2026-12-11: the top bar and the dashboard card each asked on their own. */
describe('useInbox', () => {
  it('asks once however many screens show it', async () => {
    render(<><Count id="a" /><Count id="b" /><Count id="c" /></>);
    await waitFor(() => expect(screen.getByTestId('c')).toHaveTextContent('4'));
    expect(screen.getByTestId('a')).toHaveTextContent('4');
    expect(fetchInbox).toHaveBeenCalledTimes(1);
  });
});
