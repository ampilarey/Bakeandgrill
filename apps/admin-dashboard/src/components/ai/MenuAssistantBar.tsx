import { Sparkles } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Btn } from '../SharedUI';
import { useInbox } from '../../hooks/useInbox';
import { useAiStatus } from './useAi';

/**
 * The assistant on the Menu page (owner, 2026-12-12: "why its not there in menu item page").
 * Its suggestions live under System → Integrations, and with no key or a switch off every
 * assistant button is simply not drawn, so from Menu it looked as if nothing was built. The
 * button opens Suggestions with how many wait; the note says why the assistant is off and
 * where to turn it on. Nothing shows until the status has answered.
 */
export function MenuSuggestionsButton() {
  const status = useAiStatus();
  const { rows } = useInbox();
  const navigate = useNavigate();
  if (!status?.ready || !status.enabled) return null;
  const waiting = rows.find((r) => r.key === 'ai_menu')?.count ?? 0;
  return (
    <Btn
      variant="secondary"
      onClick={() => navigate('/integrations/suggestions?only=menu')}
      title="New sections, Dhivehi names, a better order and photos the assistant proposes, for you to approve"
      data-testid="menu-suggestions"
    >
      <Sparkles size={16} aria-hidden />
      {waiting > 0 ? `Suggestions · ${waiting}` : 'Suggestions'}
    </Btn>
  );
}

export function MenuAssistantNote({ canSetUp }: { canSetUp: boolean }) {
  const status = useAiStatus();
  if (!status) return null;
  let words = '';
  let to = '';
  let link = '';
  if (!status.ready) {
    words = 'The assistant is off: no API key yet. With one it drafts Dhivehi names and suggests sections, order and photos.';
    to = '/integrations/keys';
    link = 'Add a key';
  } else if (!status.enabled) {
    words = 'The assistant is switched off, so Draft Dhivehi and menu suggestions are hidden.';
    to = '/integrations/assistant';
    link = 'Switch it on';
  } else if (!status.features.dhivehi || !status.features.auto_menu) {
    words = !status.features.dhivehi && !status.features.auto_menu
      ? 'Draft Dhivehi and menu suggestions are switched off.'
      : !status.features.dhivehi ? 'Draft Dhivehi is switched off.' : 'Menu suggestions are switched off.';
    to = '/integrations/assistant';
    link = 'Switch on';
  } else {
    return null;
  }
  return (
    <p
      data-testid="menu-assistant-note"
      style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-secondary)', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}
    >
      <Sparkles size={14} aria-hidden />
      <span>{words}</span>
      {canSetUp
        ? <Link to={to} style={{ color: 'var(--color-primary)', fontWeight: 600 }}>{link}</Link>
        : <span>Ask the owner to turn it on.</span>}
    </p>
  );
}
