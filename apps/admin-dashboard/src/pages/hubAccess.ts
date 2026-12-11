/*
 * What App.tsx needs to know about a hub before the hub itself is downloaded: who may open it and
 * which addresses it answers on. Admin audit, 2026-12-11: App.tsx read these from the hub's own file,
 * which pulled the whole Labels section (about 350 KB) and Purchasing's settings into the first script
 * of every visit. Plain data only: never import a page or a component here.
 */

const LP = ['labels.print', 'labels.manage'] as const;

/** Every Labels tab and screen, in the hub's order. `LabelsHub.routes.test.ts` holds LABELS_TABS to it. */
export const LABELS_TAB_IDS = ['mine', 'make', 'batches', 'box', 'setup', 'stickers', 'custom', 'saved', 'types', 'settings'] as const;

// The print log's old address opens Batches, which is the same list.
export const LABELS_ALIASES: Record<string, string> = { history: 'batches' };

export const LABELS_HUB_PERMISSIONS: string[] = [...LP];

/** Every address the hub answers on, one per tab: a tab left out here would open the dashboard instead. */
export const LABELS_HUB_PATHS = ['labels', ...[...LABELS_TAB_IDS, ...Object.keys(LABELS_ALIASES)].map((id) => `labels/${id}`)];

export const PURCHASING_TABS = [
  { id: 'requests', label: 'Requests', permissions: ['purchase_requests.view_all'], desc: 'What staff have asked for, and where each request is' },
  { id: 'orders', label: 'Purchase orders', permissions: ['suppliers.purchases'], desc: 'Orders placed with suppliers and shops, and what has arrived' },
  { id: 'lines', label: 'Purchase lines', permissions: ['suppliers.purchases'], desc: 'Every line bought — narrow it by shop, brand or item' },
  { id: 'lists', label: 'Shopping lists', permissions: ['purchase_requests.create'], desc: 'Staples that get requested on a schedule' },
  { id: 'suppliers', label: 'Suppliers', permissions: ['suppliers.view'], desc: 'Who you buy from, how they perform, and what they charge' },
  { id: 'price-changes', label: 'Price changes', permissions: ['suppliers.purchases', 'reports.financial'], desc: 'What each item costs now against before' },
  { id: 'reports', label: 'Reports', permissions: ['reports.financial'], desc: 'Spend, price trends and what the quotes saved' },
  { id: 'settings', label: 'Settings', permissions: ['settings.update', 'purchase_requests.view_all'], desc: 'Every switch that governs buying, in the order the work happens' },
] as const;

/** All the permissions that open the page at all — any one of them shows at least one tab. */
export const PURCHASING_PAGE_PERMISSIONS: string[] = Array.from(new Set(PURCHASING_TABS.flatMap((t) => t.permissions)));
