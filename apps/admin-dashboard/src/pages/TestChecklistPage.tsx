/**
 * Live Testing Checklist
 * Comprehensive step-by-step verification for every Bake & Grill feature.
 * State is persisted in localStorage so progress survives page reloads.
 */
import { useIsMobile } from '../hooks/useIsMobile';
import { useState, useEffect } from 'react';
import {
  Armchair, BarChart3, Bell, Bike, Building2, CalendarDays, ChefHat, Clock, CreditCard, Factory, FolderOpen, Gift,
  Globe, Heart, Link2, Lock, Mail, Monitor, Package, PartyPopper, Printer, Receipt, Shield, Smartphone, Star, Tag,
  TrafficCone, TrendingUp, Tv, User, UtensilsCrossed, Wallet,
} from 'lucide-react';
import { InlineIcon, PageHeader, PageShell } from '../components/SharedUI';

const DONE_BORDER = 'color-mix(in srgb, var(--color-success) 45%, transparent)';

const SECTIONS = [
  // ── 1. Infrastructure ──────────────────────────────────────────────────────
  {
    title: 'Infrastructure',
    icon: Building2,
    items: [
      'GET /api/health returns {"status":"ok"}',
      'Main website (/) loads with no console errors',
      '/admin/ loads the admin dashboard login page',
      '/kds/ loads the KDS login page',
      '/pos/ loads the POS login page',
      '/order/ loads the React ordering app',
      'SSL certificate is valid (green padlock in browser)',
      'All static assets (CSS, JS, images) load — no 404s in console',
    ],
  },

  // ── 2. Staff Auth ──────────────────────────────────────────────────────────
  {
    title: 'Staff Auth (PIN Login)',
    icon: Lock,
    items: [
      'Staff can log in to Admin dashboard with correct PIN',
      'Wrong PIN is rejected with error message',
      'Admin token is stored in localStorage after login',
      'Refreshing admin dashboard keeps you logged in',
      'Logout clears token and redirects to login page',
      'Staff can log in to KDS with PIN + device identifier',
      'KDS token persists after browser refresh (no re-login)',
      'KDS logout button clears token and returns to login',
      'Staff can log in to POS with PIN',
      'POS session persists after page refresh',
    ],
  },

  // ── 3. POS — Order Creation ────────────────────────────────────────────────
  {
    title: 'POS — Order Creation',
    icon: Monitor,
    items: [
      'Menu categories load in POS',
      'Items appear under their correct category',
      'Item can be added to the cart',
      'Item quantity can be increased and decreased in cart',
      'Item can be removed from cart',
      'Order type can be selected (takeaway / dine-in)',
      'Notes can be added to an order',
      'Order is created and gets an order number (BG-YYYYMMDD-XXXX)',
      'Cash payment completes the order (status → paid)',
      'Card payment completes the order',
      'BML online payment can be initiated from POS',
      'Split payment (e.g. partial cash + partial card) works',
      'Discount amount can be applied before payment',
      'Promo code can be applied and discount is reflected in total',
      'Promo code can be removed from an order',
      'Order appears immediately in Admin → Orders list',
    ],
  },

  // ── 4. POS — Hold, Tables & Sync ──────────────────────────────────────────
  {
    title: 'POS — Hold, Tables & Offline',
    icon: FolderOpen,
    items: [
      'Dine-in order can be put on hold',
      'Held order appears in the held orders list',
      'Held order can be resumed and paid',
      'Table can be opened and an order assigned to it',
      'Items can be added to an open table',
      'Table can be closed after payment',
      'Two tables can be merged into one',
      'Table order can be split',
      'Offline order sync endpoint accepts orders (/api/offline/sync)',
      'Barcode scanner lookup works (/api/items/barcode/:barcode)',
    ],
  },

  // ── 5. KDS ────────────────────────────────────────────────────────────────
  {
    title: 'KDS — Kitchen Display',
    icon: ChefHat,
    items: [
      'New order appears on KDS within seconds of being placed in POS',
      'Order shows correct type (dine-in / takeaway / delivery)',
      'Order shows notes if any were added',
      'Order shows all items and quantities',
      '"Start" button moves order to in_progress',
      '"Bump" button marks order as complete and removes it from view',
      'Recalled orders reappear on KDS',
      'KDS auto-refreshes without manual reload',
    ],
  },

  // ── 6. Customer Online Ordering ───────────────────────────────────────────
  {
    title: 'Customer — Online Ordering',
    icon: Smartphone,
    items: [
      'Customer can request OTP via phone number at /order/checkout',
      'OTP SMS is received on the phone',
      'Correct OTP verifies and logs the customer in',
      'Wrong OTP is rejected with error message',
      'Customer can browse the menu at /order/menu',
      'Items can be filtered by category',
      'Item modal opens with description and options',
      'Items can be added to cart',
      'Cart total updates correctly',
      'Customer can place a takeaway order',
      'Customer can place a dine-in order',
      'Order confirmation screen shows order number and estimated wait',
      'Order status page (/order/orders/:id) shows live status via SSE',
      'Customer can view their past orders after login',
      'Customer can update their profile name',
    ],
  },

  // ── 7. BML Payment ────────────────────────────────────────────────────────
  {
    title: 'BML Online Payment',
    icon: CreditCard,
    items: [
      'BML "Pay Online" button appears at checkout',
      'Clicking it redirects to the BML payment page',
      'Successful test payment marks the order as paid',
      'Failed / cancelled payment returns to order page without marking paid',
      'BML webhook is received and processed (verify in Admin → Orders)',
      'Partial BML payment can be initiated (/api/payments/online/initiate-partial)',
      'Order becomes paid when all partial payments cover the total',
    ],
  },

  // ── 8. Delivery ────────────────────────────────────────────────────────────
  {
    title: 'Delivery Orders',
    icon: Bike,
    items: [
      'Customer can select Delivery as order type',
      'Delivery address fields appear (island, street, contact name, phone)',
      'Missing island/address is rejected with 422',
      'Delivery fee is added to order total',
      'Delivery order appears in Admin → Delivery tab',
      'Delivery status can be updated by staff (e.g. out for delivery → delivered)',
      'Delivery order appears on KDS with delivery type label',
    ],
  },

  // ── 9. Pre-Orders ─────────────────────────────────────────────────────────
  {
    title: 'Pre-Orders (Event Orders)',
    icon: CalendarDays,
    items: [
      '/pre-order 301-redirects to /order/pre-order',
      '/order/pre-order page loads correctly',
      'Customer can browse and add items with quantities',
      'Running total updates as items are added',
      'Fulfillment date picker enforces minimum 24-hour window',
      'Customer notes field accepts text',
      'OTP login is required before submitting',
      'Pre-order submits and shows confirmation with order number',
      'Pre-order appears in Admin panel (check Orders or Pre-Orders section)',
    ],
  },

  // ── 10. Loyalty ───────────────────────────────────────────────────────────
  {
    title: 'Loyalty Programme',
    icon: Star,
    items: [
      'Loyalty account is created automatically on first customer login',
      'Points are awarded after a completed paid order',
      'Customer can view their loyalty balance at checkout',
      'Loyalty hold preview shows points to be redeemed',
      'Loyalty points can be held (reserved) during checkout',
      'Held points are consumed when order is paid',
      'Held points are released if order is cancelled',
      'Admin can view all loyalty accounts in Admin → Loyalty',
      'Admin can manually adjust a customer\'s points balance',
      'Loyalty report loads in Admin → Loyalty',
    ],
  },

  // ── 11. Referrals & Gift Cards ────────────────────────────────────────────
  {
    title: 'Referrals & Gift Cards',
    icon: Gift,
    items: [
      'Logged-in customer can generate their referral code',
      'Referral code can be validated (/api/referrals/validate)',
      'Referrer reward and referee discount values come from config (not hardcoded)',
      'Admin can view all referrals in Admin → Loyalty → Referrals',
      'Gift card balance can be checked by code (POST /api/gift-cards/balance)',
      'Admin can issue a new gift card',
      'Admin can list all gift cards',
    ],
  },

  // ── 12. Promotions ────────────────────────────────────────────────────────
  {
    title: 'Promotions',
    icon: Tag,
    items: [
      'Admin can create a new promo code in Admin → Promotions',
      'Admin can set promo type: percentage or fixed amount',
      'Admin can set max uses and expiry date',
      'Admin can disable/enable a promo',
      'Admin can delete a promo',
      'Valid promo code is accepted at checkout',
      'Invalid promo code is rejected with clear message',
      'Expired promo is rejected',
      'Max-uses promo is rejected after limit reached',
      'Promo discount is applied correctly to order total',
      'Promo redemption count increments after payment',
      'Promo report loads in Admin → Promotions',
    ],
  },

  // ── 13. Favorites & Reorder ───────────────────────────────────────────────
  {
    title: 'Favorites & Quick Reorder',
    icon: Heart,
    items: [
      'Logged-in customer can toggle favorites on menu items',
      'Favorites list is visible to the customer',
      'Customer can quick-reorder from a previous order',
      'Reorder adds previous items to cart correctly',
    ],
  },

  // ── 14. Reviews ───────────────────────────────────────────────────────────
  {
    title: 'Reviews',
    icon: Star,
    items: [
      'Logged-in customer can submit a review with a rating (1-5)',
      'Review is created in pending/unapproved state',
      'Review appears in Admin → Reviews for moderation',
      'Admin can approve a review',
      'Admin can reject a review',
      'Approved review appears on the item (visible via /api/items/:id/reviews)',
      'Average rating and count are computed at DB level (not from limited list)',
      'Customer can view their own submitted reviews',
    ],
  },

  // ── 15. Reservations ─────────────────────────────────────────────────────
  {
    title: 'Reservations',
    icon: Armchair,
    items: [
      '/order/reservations page loads',
      'Availability check returns open slots',
      'Customer can submit a reservation request',
      'Reservation appears in Admin → Reservations',
      'Admin can approve or decline a reservation',
      'Admin can delete a reservation',
      'Admin can update reservation settings (party size, advance notice, etc.)',
    ],
  },

  // ── 16. Receipts ─────────────────────────────────────────────────────────
  {
    title: 'Receipts',
    icon: Receipt,
    items: [
      'Staff can send an SMS receipt after payment',
      'SMS receipt is received on the customer\'s phone',
      'Staff can send an email receipt (if configured)',
      'Receipt page is accessible via /receipts/:token',
      'Receipt PDF can be generated at /receipts/:token/pdf',
      'Customer can submit feedback on a receipt',
      'Receipt can be resent',
      'Receipt sending is logged in SMS logs',
    ],
  },

  // ── 17. SMS & Campaigns ───────────────────────────────────────────────────
  {
    title: 'SMS & Campaigns',
    icon: Mail,
    items: [
      'Admin → SMS page loads',
      'SMS logs show sent messages with status',
      'SMS log stats (total, cost, by type) load',
      'Admin can preview a bulk SMS campaign (audience + cost estimate)',
      'Admin can create and send a campaign',
      'Admin can cancel a sent campaign',
      'Customer can opt out of promotional SMS (/api/customer/sms/opt-out)',
      'OTP SMS is logged as type "otp" in SMS logs',
    ],
  },

  // ── 18. Inventory ─────────────────────────────────────────────────────────
  {
    title: 'Inventory',
    icon: Package,
    items: [
      'Inventory list loads in Admin',
      'New inventory item can be created',
      'Inventory item can be updated',
      'Stock adjustment (add/remove) works',
      'Stock count can be submitted',
      'Low-stock items appear in low-stock alert list',
      'Price history for an item loads (eager-loaded, no N+1)',
      'Cheapest supplier for an item is calculated correctly',
      'Waste log entry can be created',
      'Waste log list loads',
    ],
  },

  // ── 19. Suppliers & Purchases ─────────────────────────────────────────────
  {
    title: 'Suppliers & Purchases',
    icon: Factory,
    items: [
      'Customer OTP token cannot access /api/suppliers (403 expected)',
      'Staff can create a new supplier',
      'Staff can update a supplier',
      'Staff can delete a supplier',
      'Staff can create a purchase order',
      'Staff can receive a purchase (mark as received)',
      'Purchase receipt/document can be uploaded',
      'Purchase orders page loads in Admin',
      'Supplier Intelligence page loads with cheapest supplier data',
    ],
  },

  // ── 20. Shifts & Cash Drawer ─────────────────────────────────────────────
  {
    title: 'Shifts & Cash Drawer',
    icon: Wallet,
    items: [
      'Staff can open a shift',
      'Current shift status is returned from /api/shifts/current',
      'Cash-in movement can be recorded with type, amount, reason',
      'Cash-out movement can be recorded',
      'Invalid cash movement (missing amount, bad type) is rejected with 422',
      'X-Report (end of shift summary) loads',
      'Z-Report (daily close report) loads',
      'Shift can be closed',
      'CSV export works for X and Z reports',
    ],
  },

  // ── 21. Reports ───────────────────────────────────────────────────────────
  {
    title: 'Reports',
    icon: BarChart3,
    items: [
      'Sales summary loads for today\'s date range',
      'Sales breakdown shows items sorted by revenue (with limit)',
      'Sales breakdown shows categories',
      'Inventory valuation report loads',
      'Promotion usage report loads',
      'Loyalty report loads',
      'CSV export works for sales summary',
      'CSV export works for sales breakdown',
      'Date range filter updates all report data',
    ],
  },

  // ── 22. Analytics ─────────────────────────────────────────────────────────
  {
    title: 'Analytics',
    icon: TrendingUp,
    items: [
      'Admin → Analytics page loads without errors',
      'Peak hours bar chart renders',
      'Customer retention table renders',
      'Item profitability table renders with margin %',
      '7-day demand forecast renders',
      'Top customers by revenue (LTV) table renders',
      'Analytics data is fetched via shared api.ts (not raw fetch)',
    ],
  },

  // ── 23. Menu Management ───────────────────────────────────────────────────
  {
    title: 'Menu Management',
    icon: UtensilsCrossed,
    items: [
      'Admin can create a new category',
      'Admin can update a category name/slug',
      'Admin can delete a category',
      'Admin can create a new menu item with price, SKU, image',
      'Admin can update an item',
      'Admin can delete an item',
      'Item availability can be toggled on/off',
      'Toggle is reflected immediately in the customer-facing menu',
      'Item photos can be uploaded',
      'Item photo order can be updated',
      'Item photo can be deleted',
      'Barcode label can be generated for an item',
      'Daily special can be created and published',
      'Daily special appears at /api/specials',
      'Daily special can be updated and deleted',
    ],
  },

  // ── 24. Staff Management & Time Clock ─────────────────────────────────────
  {
    title: 'Staff Management & Time Clock',
    icon: User,
    items: [
      'Admin can create a new staff member',
      'Admin can update staff details',
      'Admin can reset a staff PIN',
      'Admin can delete a staff member',
      'Staff list loads in Admin → Staff',
      'Staff member can clock in (/api/time-clock/in)',
      'Staff member can clock out (/api/time-clock/out)',
      'Time clock history loads',
      'Time clock summary (hours worked) loads',
      'Staff can check current clock status',
    ],
  },

  // ── 25. Invoices & Expenses ───────────────────────────────────────────────
  {
    title: 'Invoices & Expenses',
    icon: Receipt,
    items: [
      'Admin → Invoices page loads',
      'Invoice PDF can be generated (check template uses config(\'business.*\'))',
      'Admin → Expenses page loads',
      'Admin → Profit & Loss page loads',
      'Xero integration status can be checked (/api/xero/status)',
    ],
  },

  // ── 26. Webhooks ─────────────────────────────────────────────────────────
  {
    title: 'Webhooks',
    icon: Bell,
    items: [
      'Admin → Webhooks page loads',
      'Supported event types list loads',
      'New webhook subscription can be created',
      'Webhook can be updated',
      'Webhook can be deleted',
      'Webhook secret can be rotated',
      'Webhook logs load for a subscription',
    ],
  },

  // ── 27. Opening Hours ─────────────────────────────────────────────────────
  {
    title: 'Opening Hours',
    icon: Clock,
    items: [
      '/hours Blade page shows correct schedule',
      '/order/hours React page shows same schedule (fetched from API)',
      'API /api/opening-hours returns full week schedule',
      'API /api/opening-hours/status returns open/closed + reason',
      'Closed status shows correctly if outside opening hours',
      'Wait time estimate loads (/api/wait-time)',
    ],
  },

  // ── 28. Notifications & Push ─────────────────────────────────────────────
  {
    title: 'Push Notifications',
    icon: Bell,
    items: [
      'Browser push notification permission prompt appears at /order/',
      'Customer can subscribe to push notifications',
      'Customer can unsubscribe from push notifications',
    ],
  },

  // ── 29. Customer Display ─────────────────────────────────────────────────
  {
    title: 'Customer Display',
    icon: Tv,
    items: [
      'Customer-facing display endpoint loads (/api/display/:trackingToken)',
      'Display shows correct order number and status',
    ],
  },

  // ── 30. Blade Website ────────────────────────────────────────────────────
  {
    title: 'Main Blade Website',
    icon: Globe,
    items: [
      'Home page (/) loads with no cart buttons (marketing only)',
      '"Order Now" buttons on home page link to /order/menu',
      '"Browse Full Menu" links to /order/menu',
      '/contact page loads with correct contact form',
      '/hours page loads with correct opening times',
      '/terms page loads',
      '/refund page loads',
      '/contact page loads',
      'Footer phone, address, email come from config (not hardcoded)',
      'Footer WhatsApp and Viber buttons work',
      'Footer "Privacy Policy" link goes to /order/privacy',
      'Business name, phone, address in config/business.php match actual details',
    ],
  },

  // ── 31. Redirects ─────────────────────────────────────────────────────────
  {
    title: 'Redirects (301)',
    icon: Link2,
    items: [
      '/menu → /order/menu (301 redirect)',
      '/privacy → /order/privacy (301 redirect)',
      '/pre-order → /order/pre-order (301 redirect)',
      '/checkout → /order/ (301 redirect)',
      '/order-type → /order/ (301 redirect)',
      '/order (no slash) → /order/ (redirect)',
      '/admin (no slash) → /admin/ (redirect)',
      '/kds (no slash) → /kds/ (redirect)',
      '/pos (no slash) → /pos/ (redirect)',
      '/order/privacy shows the React privacy page',
      '/order/pre-order shows the React pre-order page',
    ],
  },

  // ── 32. Print Proxy & Thermal Printing ───────────────────────────────────
  {
    title: 'Print Proxy & Thermal Printing',
    icon: Printer,
    items: [
      'Print proxy container is running (docker ps shows print-proxy)',
      'GET /health on print proxy returns {"status":"ok"}',
      'Print proxy rejects requests without correct PRINT_PROXY_KEY (401)',
      'Order placed on POS triggers a print job',
      'Thermal printer receives and prints the ticket',
      'Printed ticket shows correct order number, items, quantities, prices',
      'Printed ticket shows correct time in Maldives timezone (MVT UTC+5)',
      'Printed ticket shows order type (Dine-in / Takeaway / Delivery)',
      'Order notes appear on the printed ticket',
      'Staff can manually retry a failed print job (Admin → Print Jobs)',
      'Print proxy reconnects after temporary network drop',
    ],
  },

  // ── 33. Staff Scheduling ──────────────────────────────────────────────────
  {
    title: 'Staff Scheduling',
    icon: CalendarDays,
    items: [
      'Admin → Schedules page loads',
      'Admin can create a new shift schedule for a staff member',
      'Admin can update an existing schedule entry',
      'Admin can delete a schedule entry',
      'Schedule list shows all entries correctly',
      'Staff time-clock in/out is visible in schedule context',
    ],
  },

  // ── 34. Rate Limiting ────────────────────────────────────────────────────
  {
    title: 'Rate Limiting',
    icon: TrafficCone,
    items: [
      'OTP request: 4th request within 5 min returns 429 Too Many Requests',
      'OTP verify: 6th attempt within 10 min returns 429',
      'PIN login: 11th attempt within 1 min returns 429',
      'Promo code validate: 6th attempt within 1 min returns 429',
      'Refund endpoint: 11th attempt within 1 min returns 429',
      'Shift open/close: 6th attempt within 1 min returns 429',
      '429 response includes Retry-After header',
    ],
  },

  // ── 35. Mobile Responsiveness ────────────────────────────────────────────
  {
    title: 'Mobile Responsiveness',
    icon: Smartphone,
    items: [
      '/order/ loads and is usable on a 375px wide screen (iPhone SE)',
      'Menu categories scroll horizontally on mobile',
      'Item cards stack vertically on mobile',
      'Cart is accessible on mobile (no overflow hidden)',
      'Checkout form fields are large enough to tap on mobile',
      'OTP input is easy to use on mobile keyboard',
      '/order/reservations is usable on mobile',
      '/order/pre-order is usable on mobile',
      'Main Blade website (/) is responsive on mobile',
      '/contact form is usable on mobile',
      'No horizontal scroll on any page at 375px width',
    ],
  },

  // ── 36. Security ─────────────────────────────────────────────────────────
  {
    title: 'Security',
    icon: Shield,
    items: [
      'Customer OTP token cannot access GET /api/orders (403)',
      'Customer OTP token cannot access /api/suppliers (403)',
      'Customer OTP token cannot access /api/purchases (403)',
      'Customer OTP token cannot access /api/inventory (403)',
      'Staff token cannot access /api/customer/me (403)',
      'Unauthenticated request to protected route returns 401',
      '401 response fires auth_expired event in browser (user redirected to login)',
      'X-Device-Identifier header is required for POS order creation (422 without it)',
      'Body-only device_identifier is rejected (header required)',
      'Demo PINs are NOT visible on KDS login page in production',
      'Demo PINs are NOT visible on POS login page in production',
      'Print proxy only accepts requests with correct PRINT_PROXY_KEY',
      'No .env file is committed to git (check git log)',
    ],
  },
];

const STORAGE_KEY = 'bg_test_checklist_v2';

function loadState(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch { return {}; }
}

export default function TestChecklistPage() {
  const [checked, setChecked] = useState<Record<string, boolean>>(loadState);
  const [filter, setFilter]   = useState<'all' | 'pending' | 'done'>('all');

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(checked));
  }, [checked]);

  function toggle(key: string) {
    setChecked(prev => ({ ...prev, [key]: !prev[key] }));
  }

  // On a phone one section is open at a time (admin audit, 2026-12-11: all of them open was a page
  // 20,000 px tall); on a computer they are all open, and a tap on a heading folds it there too.
  const isMobile = useIsMobile();
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const sectionOpen = (title: string) => openSections[title] ?? !isMobile;
  const toggleSection = (title: string) => setOpenSections((cur) => (
    isMobile ? { [title]: !(cur[title] ?? false) } : { ...cur, [title]: !(cur[title] ?? true) }
  ));

  function resetAll() {
    if (window.confirm('Reset all checkboxes? This cannot be undone.')) setChecked({});
  }

  const total = SECTIONS.reduce((s, sec) => s + sec.items.length, 0);
  const done  = Object.values(checked).filter(Boolean).length;
  const pct   = total === 0 ? 0 : Math.round((done / total) * 100);

  const pctColor =
    pct === 100 ? 'var(--color-success)' : pct >= 70 ? 'var(--color-warning)' : pct >= 40 ? 'var(--color-primary)' : 'var(--color-danger)';

  return (
    <PageShell style={{ maxWidth: 900, margin: '0 auto', padding: '24px 16px 80px' }}>
      <PageHeader
        section="System"
        title="Live Testing Checklist"
        subtitle={`${SECTIONS.length} sections · ${total} checks · Verify everything before going live. Progress saves automatically.`}
      />

      {/* Progress bar */}
      <div style={{ background: 'var(--color-surface)', borderRadius: 14, padding: '16px 20px', border: '1px solid var(--color-border)', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 20 }}>
        <div style={{ flex: 1 }}>
          <div style={{ height: 10, background: 'var(--color-bg)', borderRadius: 999, overflow: 'hidden' }}>
            <div style={{
              height: '100%', width: `${pct}%`, background: pctColor,
              borderRadius: 999, transition: 'width 0.4s ease',
            }} />
          </div>
          <p style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginTop: 6 }}>{done} of {total} checks passed</p>
        </div>
        <div style={{ textAlign: 'right', minWidth: 60 }}>
          <div style={{ fontSize: 28, fontWeight: 800, color: pctColor, lineHeight: 1 }}>{pct}%</div>
        </div>
        <button
          onClick={resetAll}
          style={{ background: 'var(--color-danger-bg)', border: 'none', borderRadius: 8, padding: '6px 14px', fontSize: 12, fontWeight: 600, color: 'var(--color-danger-strong)', cursor: 'pointer' }}
        >
          Reset all
        </button>
      </div>

      {/* Section summary */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
        {SECTIONS.map(section => {
          const secDone = section.items.filter(item => checked[`${section.title}::${item}`]).length;
          const all     = secDone === section.items.length;
          return (
            <span
              key={section.title}
              title={`${section.title}: ${secDone}/${section.items.length}`}
              style={{
                fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 999,
                background: all ? 'var(--color-success-bg)' : 'var(--color-bg)',
                color:      all ? 'var(--color-success-strong)' : 'var(--color-text-secondary)',
                border: `1px solid ${all ? DONE_BORDER : 'var(--color-border)'}`,
                display: 'inline-flex', alignItems: 'center',
              }}
            >
              <InlineIcon icon={section.icon} size={12} />{section.title} {secDone}/{section.items.length}
            </span>
          );
        })}
      </div>

      {/* Filter */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 20 }}>
        {(['all', 'pending', 'done'] as const).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            style={{
              padding: '5px 16px', borderRadius: 999, fontSize: 12, fontWeight: 600,
              border: 'none', cursor: 'pointer',
              background: filter === f ? 'var(--color-primary)' : 'var(--color-bg)',
              color:      filter === f ? '#fff'    : 'var(--color-text-secondary)',
            }}
          >
            {f === 'all' ? `All (${total})` : f === 'pending' ? `Pending (${total - done})` : `Passed (${done})`}
          </button>
        ))}
      </div>

      {/* Sections */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {SECTIONS.map(section => {
          const visibleItems = section.items.filter(item => {
            const key = `${section.title}::${item}`;
            if (filter === 'done')    return !!checked[key];
            if (filter === 'pending') return !checked[key];
            return true;
          });
          if (!visibleItems.length) return null;

          const secDone  = section.items.filter(item => checked[`${section.title}::${item}`]).length;
          const secTotal = section.items.length;
          const allDone  = secDone === secTotal;

          return (
            <div key={section.title} style={{
              background: 'var(--color-surface)',
              border: `1px solid ${allDone ? DONE_BORDER : 'var(--color-border)'}`,
              borderRadius: 14, overflow: 'hidden',
            }}>
              {/* Section header */}
              <button type="button" aria-expanded={sectionOpen(section.title)} onClick={() => toggleSection(section.title)} style={{
                padding: '12px 16px', width: '100%', border: 'none', font: 'inherit', textAlign: 'start', cursor: 'pointer',
                background: allDone ? 'var(--color-success-bg)' : 'var(--color-bg)',
                borderBottom: sectionOpen(section.title) ? '1px solid var(--color-border)' : 'none',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <section.icon size={18} aria-hidden style={{ color: allDone ? 'var(--color-success-strong)' : 'var(--color-primary)', flexShrink: 0 }} />
                  <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--color-text)' }}>{section.title}</span>
                </span>
                <span style={{
                  fontSize: 11, fontWeight: 700, padding: '2px 10px', borderRadius: 999,
                  background: allDone ? 'var(--color-success-bg)' : 'var(--color-border-light)',
                  color:      allDone ? 'var(--color-success-strong)' : 'var(--color-text-secondary)',
                }}>
                  {secDone}/{secTotal}
                </span>
              </button>

              {/* Items */}
              {sectionOpen(section.title) && visibleItems.map((item, i) => {
                const key    = `${section.title}::${item}`;
                const isDone = !!checked[key];
                return (
                  <label
                    key={item}
                    style={{
                      display: 'flex', alignItems: 'flex-start', gap: 12,
                      padding: '11px 16px', cursor: 'pointer',
                      borderTop: i === 0 ? 'none' : '1px solid var(--color-border-light)',
                      background: isDone ? 'var(--color-success-bg)' : 'var(--color-surface)',
                      transition: 'background 0.15s',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isDone}
                      onChange={() => toggle(key)}
                      style={{ marginTop: 2, width: 16, height: 16, accentColor: 'var(--color-primary)', flexShrink: 0, cursor: 'pointer' }}
                    />
                    <span style={{
                      fontSize: 13, lineHeight: 1.5,
                      color: isDone ? 'var(--color-text-muted)' : 'var(--color-text)',
                      textDecoration: isDone ? 'line-through' : 'none',
                    }}>
                      {item}
                    </span>
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* All done banner */}
      {pct === 100 && (
        <div style={{ marginTop: 24, background: 'var(--color-success-bg)', border: `1px solid ${DONE_BORDER}`, borderRadius: 14, padding: '32px 24px', textAlign: 'center' }}>
          <PartyPopper size={44} aria-hidden style={{ color: 'var(--color-success-strong)', marginBottom: 12 }} />
          <h3 style={{ fontSize: 18, fontWeight: 800, color: 'var(--color-success-strong)', margin: 0 }}>All {total} checks passed!</h3>
          <p style={{ fontSize: 13, color: 'var(--color-success-strong)', marginTop: 8 }}>Bake &amp; Grill is fully verified and ready to go live.</p>
        </div>
      )}
    </PageShell>
  );
}
