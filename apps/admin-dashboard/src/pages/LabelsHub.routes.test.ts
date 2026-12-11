import { describe, expect, it } from 'vitest';
import { LABELS_HUB_PATHS, LABELS_TABS } from './LabelsHub';
import { LABELS_HUB_PERMISSIONS, LABELS_TAB_IDS } from './hubAccess';
import { hubPermissions } from '../components/HubPage';

/** Every Labels tab has an address: one left out opened the dashboard instead (Custom labels, 2026-10-11). */
describe('Labels hub routes', () => {
  it('answers on every tab and the old History address', () => {
    for (const t of LABELS_TABS) expect(LABELS_HUB_PATHS).toContain(`labels/${t.id}`);
    expect(LABELS_HUB_PATHS).toEqual(expect.arrayContaining(['labels', 'labels/custom', 'labels/history']));
  });

  // hubAccess.ts is what App.tsx reads before the hub is downloaded; it must say what the hub says.
  it('keeps the light list in step with the tabs', () => {
    expect([...LABELS_TAB_IDS]).toEqual(LABELS_TABS.map((t) => t.id));
    expect([...LABELS_HUB_PERMISSIONS].sort()).toEqual(hubPermissions(LABELS_TABS).sort());
  });
});
