import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MenuAssistantNote, MenuSuggestionsButton } from './MenuAssistantBar';
import { resetAi } from './useAi';
import type { AiStatus } from '../../api/ai';

vi.mock('../../api', () => ({
  fetchInbox: vi.fn().mockResolvedValue({ rows: [{ key: 'ai_menu', label: 'Menu suggestions to approve', count: 4, link: '/integrations/suggestions', level: 'info' }], total: 4 }),
}));

const status = (over: Partial<AiStatus> = {}, off: string[] = []): AiStatus => ({
  ready: true,
  enabled: true,
  features: Object.fromEntries(['dhivehi', 'auto_menu'].map((k) => [k, !off.includes(k)])) as AiStatus['features'],
  ...over,
});

const draw = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('the assistant on the Menu page', () => {
  beforeEach(() => resetAi());

  it('offers Suggestions with how many wait', async () => {
    resetAi(status());
    draw(<><MenuSuggestionsButton /><MenuAssistantNote canSetUp /></>);
    await waitFor(() => expect(screen.getByTestId('menu-suggestions')).toHaveTextContent('Suggestions · 4'));
    expect(screen.queryByTestId('menu-assistant-note')).toBeNull();
  });

  it('says there is no key and where to add one', async () => {
    resetAi(status({ ready: false }));
    draw(<><MenuSuggestionsButton /><MenuAssistantNote canSetUp /></>);
    await waitFor(() => expect(screen.getByTestId('menu-assistant-note')).toHaveTextContent('no API key yet'));
    expect(screen.getByRole('link', { name: 'Add a key' })).toHaveAttribute('href', '/integrations/keys');
    expect(screen.queryByTestId('menu-suggestions')).toBeNull();
  });

  it('says a switch is off, and sends someone who cannot change it to the owner', async () => {
    resetAi(status({}, ['dhivehi']));
    draw(<><MenuSuggestionsButton /><MenuAssistantNote canSetUp={false} /></>);
    await waitFor(() => expect(screen.getByTestId('menu-assistant-note')).toHaveTextContent('Draft Dhivehi is switched off.'));
    expect(screen.getByTestId('menu-assistant-note')).toHaveTextContent('Ask the owner');
    expect(screen.getByTestId('menu-suggestions')).toBeInTheDocument();
  });
});
