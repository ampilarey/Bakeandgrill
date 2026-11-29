import { useState, useEffect } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { RefreshCw, AlertTriangle, CheckCircle2, Save } from 'lucide-react';
import { usePageTitle } from '../hooks/usePageTitle';
import { PageHeader, PageShell } from '../components/SharedUI';
import {
  getOnlineOrderingStatus,
  toggleOnlineOrdering,
  setOnlineOrderingOverride,
  updateOnlineOrderingSchedule,
  updateOrderForTomorrowCutoff,
  getFeatureGates,
  getCateringOrderingStatus,
  toggleCateringOrdering,
  setCateringOrderingOverride,
  updateCateringOrderingSchedule,
  getDeliveryStatus,
  toggleDelivery,
  setDeliveryOverride,
  updateDeliverySchedule,
  getSiteSettings,
  updateSiteSettings,
  getPackagingFeeSettings,
  updatePackagingFeeSettings,
  type OnlineOrderingGateStatus,
  type CateringOrderingGateStatus,
  type DeliveryGateStatus,
  type PackagingFeeSettings,
  type FeatureGateStatus,
} from '../api';
import { OrderingControlTabs } from '../components/OrderingControlTabs';
import { FeatureGateCard } from './OnlineOrderingPage/FeatureGateCard';
import { ModeGateCard } from './OnlineOrderingPage/ModeGateCard';
import {
  DAYS,
  DEFAULT_SCHEDULE,
  GateStatusCard,
  MasterSwitchRow,
  S,
  ScheduleEditor,
  StatusChipStrip,
  parseSchedule,
  safeIsoFromLocal,
  toDatetimeLocal,
  withAllDays,
  type Schedule,
} from './OnlineOrderingPage/orderingControlUi';
import { inputFont } from '../utils/cssVars';

const SETTINGS_NOT_LOADED = 'The current settings did not load, so Save is off: saving now would replace them with what is shown.';

type PageSection = 'channels' | 'features' | 'slots-fees' | 'events';

/** The checkout's pickup slot limits (backend PickupSlotService::MINUTES_* / CAPACITY_*). */
export const PICKUP_MINUTES = { min: 15, max: 120 } as const;
export const PICKUP_CAPACITY = { min: 1, max: 50 } as const;

/**
 * The checkout's own limits: outside them a saved number would be quietly
 * clamped, so the form refuses it (audit, 2026-10-16). Null when both fit.
 */
/**
 * The message after a Ramadan or Eid preset, which saves business hours and
 * the online ordering schedule together. When one half fails it says which,
 * because the other may already have saved (audit, 2026-10-16).
 */
export function presetOutcome(
  name: string,
  hours: PromiseSettledResult<unknown>,
  schedule: PromiseSettledResult<unknown>,
): { ok: boolean; message: string } {
  const why = (r: PromiseSettledResult<unknown>) =>
    r.status === 'rejected' ? ((r.reason as Error)?.message || 'the server did not answer') : '';
  if (hours.status === 'fulfilled' && schedule.status === 'fulfilled') {
    return { ok: true, message: `${name} hours saved to business hours and online ordering schedule.` };
  }
  if (hours.status === 'rejected' && schedule.status === 'rejected') {
    return { ok: false, message: `${name} hours did not save: ${why(hours)}. Nothing changed. Tap again to retry.` };
  }
  if (hours.status === 'rejected') {
    return {
      ok: false,
      message: `${name} hours saved to the online ordering schedule, but business hours did not save: ${why(hours)}. Tap again to retry.`,
    };
  }
  return {
    ok: false,
    message: `${name} hours saved to business hours, but the online ordering schedule did not save: ${why(schedule)}. Tap again to retry.`,
  };
}

export function pickupSlotError(minutes: number, capacity: number): string | null {
  if (!Number.isInteger(minutes) || minutes < PICKUP_MINUTES.min || minutes > PICKUP_MINUTES.max) {
    return `Slot length must be ${PICKUP_MINUTES.min} to ${PICKUP_MINUTES.max} minutes.`;
  }
  if (!Number.isInteger(capacity) || capacity < PICKUP_CAPACITY.min || capacity > PICKUP_CAPACITY.max) {
    return `Orders per slot must be ${PICKUP_CAPACITY.min} to ${PICKUP_CAPACITY.max}.`;
  }
  return null;
}

const DEFAULT_RAMADAN_BUSINESS_HOURS: Record<string, string> = {
  mon: '4:00 PM – 11:00 PM',
  tue: '4:00 PM – 11:00 PM',
  wed: '4:00 PM – 11:00 PM',
  thu: '4:00 PM – 11:00 PM',
  fri: '4:00 PM – 11:00 PM',
  sat: '4:00 PM – 11:00 PM',
  sun: '4:00 PM – 11:00 PM',
};

const DEFAULT_EID_BUSINESS_HOURS: Record<string, string> = {
  mon: '10:00 AM – 11:00 PM',
  tue: '10:00 AM – 11:00 PM',
  wed: '10:00 AM – 11:00 PM',
  thu: '10:00 AM – 11:00 PM',
  fri: '10:00 AM – 11:00 PM',
  sat: '10:00 AM – 11:00 PM',
  sun: '10:00 AM – 11:00 PM',
};

const REASON_LABELS: Record<string, string> = {
  master_switch_off: 'Master switch is off',
  schedule: 'Outside scheduled hours',
  override_active: 'Force-open override is active',
};

function resolveSection(sectionParam: string | null): PageSection {
  if (sectionParam === 'events') return 'events';
  if (sectionParam === 'features') return 'features';
  if (sectionParam === 'pickup' || sectionParam === 'fees' || sectionParam === 'slots-fees') {
    return 'slots-fees';
  }
  // Legacy ?section=gates → channels
  return 'channels';
}

export default function OnlineOrderingPage() {
  usePageTitle('Ordering Control');
  const [searchParams, setSearchParams] = useSearchParams();
  const sectionParam = searchParams.get('section');
  const section = resolveSection(sectionParam);

  const setSection = (next: PageSection) => {
    if (next === 'channels') {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ section: next }, { replace: true });
    }
  };

  const [status, setStatus]       = useState<OnlineOrderingGateStatus | null>(null);
  const [loading, setLoading]     = useState(true);
  const [toast, setToast]         = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const [error, setError]         = useState('');

  const [schedule, setSchedule]     = useState<Schedule>(DEFAULT_SCHEDULE);
  const [scheduleLoading, setScheduleLoading] = useState(true);
  const [scheduleSaving, setScheduleSaving] = useState(false);

  const [feeSettings, setFeeSettings] = useState<PackagingFeeSettings | null>(null);
  const [feeSaving, setFeeSaving] = useState(false);
  const [feeError, setFeeError] = useState('');

  const [pickupEnabled, setPickupEnabled] = useState(true);
  const [pickupMinutes, setPickupMinutes] = useState('30');
  const [pickupCapacity, setPickupCapacity] = useState('8');
  const [pickupSaving, setPickupSaving] = useState(false);
  // Pickup slots and catering save what these fields show, and the fields hold
  // defaults until the settings load. If the load fails (a manager could not
  // read them before 2026-10-08), Save stays off rather than writing defaults
  // over the real settings.
  const [siteSettingsLoaded, setSiteSettingsLoaded] = useState(false);
  // The till's Popular now / Goes with row (owner, 2026-10-11). On unless set off.
  const [posSuggestionsOn, setPosSuggestionsOn] = useState(true);
  const [posSuggestionsSaving, setPosSuggestionsSaving] = useState(false);
  // Pay first for a till pickup or delivery (owner, 2026-11-29).
  const [payFirstOn, setPayFirstOn] = useState(true);
  const [payFirstSaving, setPayFirstSaving] = useState(false);
  // The order app's "~N min wait" pill (owner, 2026-10-12). Off unless set on.
  const [waitTimeOn, setWaitTimeOn] = useState(false);
  const [waitTimeSaving, setWaitTimeSaving] = useState(false);
  const [guestOn, setGuestOn] = useState(true);
  const [guestSaving, setGuestSaving] = useState(false);

  const [cateringMinLeadHours, setCateringMinLeadHours] = useState('24');
  const [cateringQuoteValidDays, setCateringQuoteValidDays] = useState('7');
  const [cateringQuoteMinHours, setCateringQuoteMinHours] = useState('24');
  const [cateringSaving, setCateringSaving] = useState(false);
  const [cateringClosedMessage, setCateringClosedMessage] = useState(
    'Pre-order is currently closed. Please check back during accepting hours.',
  );
  const [cateringStatus, setCateringStatus] = useState<CateringOrderingGateStatus | null>(null);
  const [cateringToggling, setCateringToggling] = useState(false);
  const [cateringOverrideUntil, setCateringOverrideUntil] = useState('');
  const [cateringSavingOverride, setCateringSavingOverride] = useState(false);
  const [cateringSchedule, setCateringSchedule] = useState<Schedule>(DEFAULT_SCHEDULE);
  const [cateringScheduleSaving, setCateringScheduleSaving] = useState(false);
  const [tomorrowCutoff, setTomorrowCutoff] = useState('20:00');
  const [tomorrowCutoffSaving, setTomorrowCutoffSaving] = useState(false);
  const [featureGates, setFeatureGates] = useState<Record<string, FeatureGateStatus> | null>(null);

  const [deliveryStatus, setDeliveryStatus] = useState<DeliveryGateStatus | null>(null);

  const showToast = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const load = () => {
    setLoading(true);
    setError('');
    getOnlineOrderingStatus()
      .then((s) => {
        setStatus(s);
        if (s.order_for_tomorrow?.cutoff) {
          setTomorrowCutoff(s.order_for_tomorrow.cutoff);
        }
      })
      .catch(() => setError('Failed to load online ordering status.'))
      .finally(() => setLoading(false));
  };

  const loadCateringGate = () => {
    getCateringOrderingStatus()
      .then((s) => {
        setCateringStatus(s);
        setCateringOverrideUntil(toDatetimeLocal(s.override_until));
      })
      .catch(() => { /* optional until migration runs */ });
  };

  const loadDeliveryGate = () => {
    getDeliveryStatus()
      .then((s) => setDeliveryStatus(s))
      .catch(() => { /* optional until migration runs */ });
  };

  useEffect(() => { load(); }, []);
  useEffect(() => { loadCateringGate(); }, []);
  useEffect(() => {
    if (section === 'channels') loadDeliveryGate();
  }, [section]);

  useEffect(() => {
    getSiteSettings().then(({ settings }) => {
      const flat = Object.values(settings).flat() as Array<{ key: string; value: string }>;
      const byKey = (k: string) => flat.find((s) => s.key === k)?.value;
      const raw = byKey('online_ordering_schedule') ?? '';
      if (raw) setSchedule(parseSchedule(raw));
      const cateringRaw = byKey('catering_ordering_schedule') ?? '';
      if (cateringRaw) setCateringSchedule(parseSchedule(cateringRaw));
      // tomorrowCutoff comes only from GET /ordering/status (avoids dual-source race).
      const closedMsg = byKey('catering_ordering_closed_message');
      if (closedMsg) setCateringClosedMessage(closedMsg);
      const enabled = byKey('pickup_slots_enabled');
      if (enabled !== undefined) setPickupEnabled(enabled === '1' || enabled === 'true');
      const minutes = byKey('pickup_slot_minutes');
      if (minutes) setPickupMinutes(minutes);
      const capacity = byKey('pickup_slot_capacity');
      if (capacity) setPickupCapacity(capacity);
      setCateringMinLeadHours(byKey('catering_min_lead_hours') ?? '24');
      setCateringQuoteValidDays(byKey('catering_quote_valid_days') ?? '7');
      setCateringQuoteMinHours(byKey('catering_quote_min_hours_before_event') ?? '24');
      const suggestions = byKey('pos_suggestion_strip_enabled');
      setPosSuggestionsOn(suggestions === undefined || suggestions === '1' || suggestions === 'true');
      const payFirst = byKey('pos_pay_first_enabled');
      setPayFirstOn(payFirst === undefined || payFirst === '1' || payFirst === 'true');
      const waitTime = byKey('order_app_wait_time_enabled');
      setWaitTimeOn(waitTime === '1' || waitTime === 'true');
      const guest = byKey('guest_checkout_enabled');
      setGuestOn(guest === undefined || guest === '1' || guest === 'true');
      setSiteSettingsLoaded(true);
    }).catch(() => { /* Save stays off; see siteSettingsLoaded */ })
      .finally(() => setScheduleLoading(false));
    getPackagingFeeSettings()
      .then(({ settings }) => { setFeeSettings(settings); setFeeError(''); })
      .catch(() => setFeeError('Could not load packaging fee settings.'));
  }, []);

  const togglePosSuggestions = async () => {
    const next = !posSuggestionsOn;
    setPosSuggestionsSaving(true);
    try {
      await updateSiteSettings({ pos_suggestion_strip_enabled: next ? '1' : '0' });
      setPosSuggestionsOn(next);
      showToast(next ? 'Till suggestions are on.' : 'Till suggestions are off.');
    } catch {
      showToast('Failed to save till suggestions.', 'err');
    } finally {
      setPosSuggestionsSaving(false);
    }
  };

  const togglePayFirst = async () => {
    const next = !payFirstOn;
    setPayFirstSaving(true);
    try {
      await updateSiteSettings({ pos_pay_first_enabled: next ? '1' : '0' });
      setPayFirstOn(next);
      showToast(next ? 'Pay first is on.' : 'Pay first is off.');
    } catch {
      showToast('Failed to save pay first.', 'err');
    } finally {
      setPayFirstSaving(false);
    }
  };

  const toggleGuest = async () => {
    const next = !guestOn;
    setGuestSaving(true);
    try {
      await updateSiteSettings({ guest_checkout_enabled: next ? '1' : '0' });
      setGuestOn(next);
      showToast(next ? 'Guest checkout is on.' : 'Guest checkout is off: every customer signs in with a code.');
    } catch {
      showToast('Failed to save guest checkout.', 'err');
    } finally {
      setGuestSaving(false);
    }
  };

  const toggleWaitTime = async () => {
    const next = !waitTimeOn;
    setWaitTimeSaving(true);
    try {
      await updateSiteSettings({ order_app_wait_time_enabled: next ? '1' : '0' });
      setWaitTimeOn(next);
      showToast(next ? 'The wait time shows in the order app.' : 'The wait time is hidden in the order app.');
    } catch {
      showToast('Failed to save the wait time switch.', 'err');
    } finally {
      setWaitTimeSaving(false);
    }
  };

  const savePickupSlots = async () => {
    const minutes = parseInt(pickupMinutes, 10);
    const capacity = parseInt(pickupCapacity, 10);
    const slotError = pickupSlotError(minutes, capacity);
    if (slotError) {
      showToast(slotError, 'err');
      return;
    }
    setPickupSaving(true);
    try {
      await updateSiteSettings({
        pickup_slots_enabled: pickupEnabled ? '1' : '0',
        pickup_slot_minutes: String(minutes),
        pickup_slot_capacity: String(capacity),
      });
      showToast('Pickup slots saved.');
    } catch {
      showToast('Failed to save pickup slots.', 'err');
    } finally {
      setPickupSaving(false);
    }
  };

  const saveFeeSettings = async () => {
    if (!feeSettings) return;
    setFeeSaving(true);
    try {
      const { settings } = await updatePackagingFeeSettings(feeSettings);
      setFeeSettings(settings);
      showToast('Fees & order cap saved.');
    } catch {
      showToast('Failed to save fee settings.', 'err');
    } finally {
      setFeeSaving(false);
    }
  };

  const handleCateringToggle = async () => {
    if (!cateringStatus) return;
    setCateringToggling(true);
    try {
      const { status: next } = await toggleCateringOrdering(!cateringStatus.master_switch);
      setCateringStatus(next);
      showToast(next.master_switch ? 'Pre-order is ON.' : 'Pre-order is OFF.');
    } catch {
      showToast('Failed to toggle pre-order.', 'err');
    } finally {
      setCateringToggling(false);
    }
  };

  const handleCateringSetOverride = async () => {
    const iso = safeIsoFromLocal(cateringOverrideUntil);
    if (!iso) {
      showToast('Pick a valid override end time.', 'err');
      return;
    }
    setCateringSavingOverride(true);
    try {
      const { status: next } = await setCateringOrderingOverride(iso);
      setCateringStatus(next);
      showToast('Pre-order force-open override set.');
    } catch {
      showToast('Failed to set override.', 'err');
    } finally {
      setCateringSavingOverride(false);
    }
  };

  const handleCateringClearOverride = async () => {
    setCateringSavingOverride(true);
    try {
      const { status: next } = await setCateringOrderingOverride(null);
      setCateringStatus(next);
      setCateringOverrideUntil('');
      showToast('Pre-order override cleared.');
    } catch {
      showToast('Failed to clear override.', 'err');
    } finally {
      setCateringSavingOverride(false);
    }
  };

  const saveCateringSchedule = async () => {
    setCateringScheduleSaving(true);
    try {
      const { status: next } = await updateCateringOrderingSchedule(cateringSchedule);
      setCateringStatus(next);
      showToast('Pre-order schedule saved.');
    } catch {
      showToast('Failed to save pre-order schedule.', 'err');
    } finally {
      setCateringScheduleSaving(false);
    }
  };

  const clearCateringSchedule = async () => {
    setCateringScheduleSaving(true);
    try {
      const { status: next } = await updateCateringOrderingSchedule(null);
      setCateringStatus(next);
      setCateringSchedule(DEFAULT_SCHEDULE);
      showToast('Pre-order schedule cleared (always open when ON).');
    } catch {
      showToast('Failed to clear schedule.', 'err');
    } finally {
      setCateringScheduleSaving(false);
    }
  };

  const saveCateringSettings = async () => {
    const lead = parseInt(cateringMinLeadHours, 10);
    const validDays = parseInt(cateringQuoteValidDays, 10);
    const minHours = parseInt(cateringQuoteMinHours, 10);
    if (!Number.isFinite(lead) || lead < 0 || lead > 720) {
      showToast('Min lead hours must be 0–720.', 'err');
      return;
    }
    if (!Number.isFinite(validDays) || validDays < 1 || validDays > 60) {
      showToast('Quote valid days must be 1–60.', 'err');
      return;
    }
    if (!Number.isFinite(minHours) || minHours < 0 || minHours > 168) {
      showToast('Quote cutoff hours must be 0–168.', 'err');
      return;
    }
    setCateringSaving(true);
    try {
      await updateSiteSettings({
        catering_min_lead_hours: String(lead),
        catering_quote_valid_days: String(validDays),
        catering_quote_min_hours_before_event: String(minHours),
        catering_ordering_closed_message: cateringClosedMessage.trim()
          || 'Pre-order is currently closed. Please check back during accepting hours.',
      });
      showToast('Catering & events settings saved.');
      loadCateringGate();
    } catch {
      showToast('Failed to save catering settings.', 'err');
    } finally {
      setCateringSaving(false);
    }
  };

  const applyRamadanPreset = async () => {
    const preset: Schedule = Object.fromEntries(
      DAYS.map(({ key }) => [key, {
        enabled: true,
        windows: [{ open: '17:00', close: '01:00' }],
      }]),
    ) as Schedule;
    setSchedule(preset);
    setScheduleSaving(true);

    let businessHours = DEFAULT_RAMADAN_BUSINESS_HOURS;
    try {
      const { settings } = await getSiteSettings();
      const rawPreset = Object.values(settings).flat().find((s: { key: string }) => s.key === 'ramadan_hours_preset')?.value;
      if (rawPreset) {
        const parsed = JSON.parse(rawPreset) as Record<string, string>;
        if (parsed && typeof parsed === 'object') businessHours = { ...DEFAULT_RAMADAN_BUSINESS_HOURS, ...parsed };
      }
    } catch { /* use default */ }

    try {
      // Both halves run; a failure names the half that did not save, since
      // the other may have (audit, 2026-10-16).
      const [hoursResult, scheduleResult] = await Promise.allSettled([
        updateSiteSettings({ business_hours: JSON.stringify(businessHours) }),
        updateOnlineOrderingSchedule(preset),
      ]);
      if (scheduleResult.status === 'fulfilled') {
        setStatus(await getOnlineOrderingStatus());
      }
      const outcome = presetOutcome('Ramadan', hoursResult, scheduleResult);
      showToast(outcome.message, outcome.ok ? 'ok' : 'err');
    } catch {
      showToast('Saved the Ramadan hours, but could not refresh the page. Reload to check.', 'err');
    } finally {
      setScheduleSaving(false);
    }
  };

  const applyEidPreset = async () => {
    const preset: Schedule = Object.fromEntries(
      DAYS.map(({ key }) => [key, {
        enabled: true,
        windows: [{ open: '10:00', close: '23:00' }],
      }]),
    ) as Schedule;
    setSchedule(preset);
    setScheduleSaving(true);

    let businessHours = DEFAULT_EID_BUSINESS_HOURS;
    try {
      const { settings } = await getSiteSettings();
      const rawPreset = Object.values(settings).flat().find((s: { key: string }) => s.key === 'eid_hours_preset')?.value;
      if (rawPreset) {
        const parsed = JSON.parse(rawPreset) as Record<string, string>;
        if (parsed && typeof parsed === 'object') businessHours = { ...DEFAULT_EID_BUSINESS_HOURS, ...parsed };
      }
    } catch { /* use default */ }

    try {
      // Both halves run; a failure names the half that did not save, since
      // the other may have (audit, 2026-10-16).
      const [hoursResult, scheduleResult] = await Promise.allSettled([
        updateSiteSettings({ business_hours: JSON.stringify(businessHours) }),
        updateOnlineOrderingSchedule(preset),
      ]);
      if (scheduleResult.status === 'fulfilled') {
        setStatus(await getOnlineOrderingStatus());
      }
      const outcome = presetOutcome('Eid', hoursResult, scheduleResult);
      showToast(outcome.message, outcome.ok ? 'ok' : 'err');
    } catch {
      showToast('Saved the Eid hours, but could not refresh the page. Reload to check.', 'err');
    } finally {
      setScheduleSaving(false);
    }
  };

  useEffect(() => {
    if (section !== 'features' && section !== 'channels') return;
    if (featureGates) return;
    getFeatureGates()
      .then(({ gates }) => setFeatureGates(gates))
      .catch(() => { /* section hidden until loaded */ });
  }, [section, featureGates]);

  const saveTomorrowCutoff = async () => {
    if (!/^\d{1,2}:\d{2}$/.test(tomorrowCutoff.trim())) {
      showToast('Use HH:mm (24-hour), e.g. 20:00.', 'err');
      return;
    }
    setTomorrowCutoffSaving(true);
    try {
      const res = await updateOrderForTomorrowCutoff(tomorrowCutoff.trim());
      setTomorrowCutoff(res.order_for_tomorrow_cutoff);
      if (res.status) setStatus(res.status);
      showToast('Tomorrow cutoff saved.');
    } catch {
      showToast('Failed to save tomorrow cutoff.', 'err');
    } finally {
      setTomorrowCutoffSaving(false);
    }
  };

  const toastBanner = toast ? (
    <div style={{
      marginBottom: '1rem', padding: '10px 16px', borderRadius: 10,
      background: toast.type === 'ok' ? 'var(--color-success-bg)' : 'var(--color-danger-bg)',
      color: toast.type === 'ok' ? 'var(--color-success-strong)' : 'var(--color-danger-strong)',
      fontSize: 13, fontWeight: 600,
      display: 'flex', alignItems: 'center', gap: 8,
    }}>
      {toast.type === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
      {toast.msg}
    </div>
  ) : null;

  const goOnline = () => setSection('channels');
  const goFeatures = () => setSection('features');
  const tomorrowModes = status?.order_for_tomorrow?.modes;

  const statusGroups = [
    {
      id: 'today',
      label: 'Today',
      chips: [
        {
          id: 'online',
          label: 'Online',
          open: status ? status.open : null,
          onClick: goOnline,
        },
        {
          id: 'pickup',
          label: 'Pickup',
          open: status?.modes?.pickup
            ? status.modes.pickup.open
            : (featureGates?.pickup_ordering?.open ?? (status ? status.open : null)),
          onClick: goOnline,
        },
        {
          id: 'delivery',
          label: 'Delivery',
          open: status?.modes?.delivery
            ? status.modes.delivery.open
            : (status ? Boolean(status.delivery_available) : null),
          onClick: goOnline,
        },
        {
          id: 'dine_in',
          label: 'Eat here',
          open: status?.modes?.dine_in
            ? status.modes.dine_in.open
            : (status?.dine_in_preorder
              ? status.dine_in_preorder.open !== false
              : (featureGates?.dine_in_preorder?.open ?? null)),
          onClick: goOnline,
        },
      ],
    },
    {
      id: 'tomorrow',
      label: 'Tomorrow',
      chips: [
        {
          id: 'tomorrow_master',
          label: 'Master',
          open: status?.order_for_tomorrow ? status.order_for_tomorrow.open !== false : null,
          onClick: goFeatures,
        },
        {
          id: 'tomorrow_pickup',
          label: 'Pickup',
          open: tomorrowModes?.pickup
            ? tomorrowModes.pickup.open
            : (featureGates?.tomorrow_pickup
              ? Boolean(status?.order_for_tomorrow?.open !== false && featureGates.tomorrow_pickup.open)
              : (status?.order_for_tomorrow ? status.order_for_tomorrow.open !== false : null)),
          onClick: goFeatures,
        },
        {
          id: 'tomorrow_delivery',
          label: 'Delivery',
          open: tomorrowModes?.delivery
            ? tomorrowModes.delivery.open
            : (featureGates?.tomorrow_delivery
              ? Boolean(status?.order_for_tomorrow?.open !== false && featureGates.tomorrow_delivery.open)
              : null),
          onClick: goFeatures,
        },
        {
          id: 'tomorrow_dine_in',
          label: 'Eat here',
          open: tomorrowModes?.dine_in
            ? tomorrowModes.dine_in.open
            : (featureGates?.tomorrow_dine_in
              ? Boolean(status?.order_for_tomorrow?.open !== false && featureGates.tomorrow_dine_in.open)
              : false),
          onClick: goFeatures,
        },
      ],
    },
    {
      id: 'other',
      label: 'Other',
      chips: [
        {
          id: 'reservations',
          label: 'Reservations',
          open: status?.reservations
            ? status.reservations.open !== false
            : (featureGates?.reservations?.open ?? null),
          onClick: goFeatures,
        },
        {
          id: 'gift_cards',
          label: 'Gift cards',
          open: status?.gift_cards
            ? status.gift_cards.open !== false
            : (featureGates?.gift_card_purchase?.open ?? null),
          onClick: goFeatures,
        },
        {
          id: 'preorder',
          label: 'Pre-order',
          open: cateringStatus ? cateringStatus.open : null,
          onClick: () => setSection('events'),
        },
      ],
    },
  ];

  return (
    <PageShell>
    <div className="ordering-page">
      <PageHeader section="System"
        title="Ordering Control Center"
        subtitle="One place for online, delivery, pre-order, and feature gates"
      />
      <OrderingControlTabs />

      <StatusChipStrip groups={statusGroups} />

      {toastBanner}

      {section === 'channels' && (<>
      {loading && !status && (
        <p style={{ color: 'var(--color-text-muted)', fontSize: 14, marginBottom: 16 }}>Loading online channel…</p>
      )}
      {error && (
        <div className="oc-card" style={S.card}>
          <p style={{ color: 'var(--color-danger-strong)', fontSize: 14, margin: 0 }}>{error}</p>
          <button type="button" style={{ ...S.btnSecondary, marginTop: 12 }} onClick={load}>
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}
      {status && (<>
      <p style={{ ...S.sectionTitle, marginTop: 0 }}>Today — master</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '-6px 0 12px' }}>
        Kill switch for all same-day online orders. Each order type below also needs this on.
      </p>
      <ModeGateCard
        testId="online-channel-gate"
        label="Online ordering"
        description="Master switch for same-day online ordering. Pickup, delivery, and eat here each need this on, plus their own switch below. POS is unaffected."
        enabled={status.master_switch}
        open={status.open}
        schedule={
          status.schedule_active && !scheduleLoading
            ? Object.fromEntries(
                DAYS.filter(({ key }) => schedule[key].enabled).map(({ key }) => [
                  key,
                  { enabled: true, windows: schedule[key].windows },
                ]),
              )
            : null
        }
        overrideUntil={status.override_until}
        onToast={showToast}
        onToggle={async (next) => {
          await toggleOnlineOrdering(next);
          load();
          loadDeliveryGate();
        }}
        onSaveSchedule={async (nextSchedule) => {
          const res = await updateOnlineOrderingSchedule(nextSchedule);
          if (res.status) setStatus(res.status);
          if (nextSchedule) {
            setSchedule(parseSchedule(JSON.stringify(nextSchedule)));
          } else {
            setSchedule(withAllDays(DEFAULT_SCHEDULE, false));
          }
          load();
        }}
        onSetOverride={async (iso) => {
          await setOnlineOrderingOverride(iso);
          load();
        }}
        footer={(
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="oc-btn-block" style={S.btnSecondary} disabled={scheduleSaving} onClick={() => void applyRamadanPreset()}>
              Apply Ramadan preset
            </button>
            <button type="button" className="oc-btn-block" style={S.btnSecondary} disabled={scheduleSaving} onClick={() => void applyEidPreset()}>
              Apply Eid preset
            </button>
          </div>
        )}
      />

      <p style={{ ...S.sectionTitle, marginTop: '1rem' }}>Today — by order type</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '-6px 0 12px' }}>
        Independent on/off and schedule for pickup, delivery, and eat here today.
      </p>
      {(!featureGates || !deliveryStatus) && (
        <p style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>Loading order types…</p>
      )}
      {featureGates?.pickup_ordering && (
        <FeatureGateCard
          gate={featureGates.pickup_ordering}
          onChanged={(fresh) => {
            setFeatureGates((prev) => ({ ...(prev ?? {}), [fresh.key]: fresh }));
            load();
          }}
          onToast={showToast}
        />
      )}
      {deliveryStatus && (
        <ModeGateCard
          testId="today-delivery-gate"
          label="Today — delivery"
          description="Customers can select delivery at checkout when this is on (and the master above is on). Zones, fees, and capacity stay on the Delivery tab."
          enabled={deliveryStatus.accepting_flag}
          open={deliveryStatus.delivery_open}
          schedule={
            deliveryStatus.schedule_active
              ? ((deliveryStatus.delivery_schedule as Record<
                  string,
                  { enabled?: boolean; windows?: { open: string; close: string }[] }
                >) ?? null)
              : null
          }
          overrideUntil={deliveryStatus.override_active ? deliveryStatus.override_until : null}
          onToast={showToast}
          onToggle={async (next) => {
            const res = await toggleDelivery(next);
            setDeliveryStatus(res.delivery_status);
            load();
          }}
          onSaveSchedule={async (nextSchedule) => {
            const res = await updateDeliverySchedule(nextSchedule);
            setDeliveryStatus(res.delivery_status);
            load();
          }}
          onSetOverride={async (iso) => {
            const res = await setDeliveryOverride(iso);
            setDeliveryStatus(res.delivery_status);
            load();
          }}
          footer={(
            <Link to="/settings/delivery" className="oc-btn-block" style={{ ...S.btnSecondary, textDecoration: 'none' }}>
              Zones, fees, capacity →
            </Link>
          )}
        />
      )}
      {featureGates?.dine_in_preorder && (
        <FeatureGateCard
          gate={featureGates.dine_in_preorder}
          onChanged={(fresh) => {
            setFeatureGates((prev) => ({ ...(prev ?? {}), [fresh.key]: fresh }));
            load();
          }}
          onToast={showToast}
        />
      )}

      </>)}
      </>)}

      {section === 'features' && (<>
      <p style={{ ...S.sectionTitle, marginTop: 0 }}>Tomorrow — master</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '-6px 0 12px' }}>
        Kill switch for all tomorrow orders. Each order type below also needs this on.
      </p>
      <div className="oc-card" style={S.card} data-testid="order-for-tomorrow-cutoff">
        <p style={S.sectionTitle}>Collect tomorrow — cutoff time</p>
        <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 12, lineHeight: 1.5 }}>
          After this time, “tomorrow” at checkout means the day after. Before it, tomorrow means the next calendar day.
          Default is 20:00. Raise to 23:59 to keep calendar tomorrow until nearly midnight.
        </p>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 140 }}>
            <label style={S.label}>Cutoff (HH:mm)</label>
            <input
              type="time"
              style={inputFont(S.input)}
              value={tomorrowCutoff}
              onChange={(e) => setTomorrowCutoff(e.target.value)}
              data-testid="tomorrow-cutoff-input"
            />
          </div>
          <button
            type="button"
            style={S.btnPrimary}
            onClick={() => void saveTomorrowCutoff()}
            disabled={tomorrowCutoffSaving}
          >
            <Save size={14} />
            {tomorrowCutoffSaving ? 'Saving…' : 'Save cutoff'}
          </button>
          {status?.order_for_tomorrow?.collect_tomorrow_date && (
            <p style={{ ...S.reasonNote, margin: 0 }}>
              Customers can currently choose collect on {status.order_for_tomorrow.collect_tomorrow_date}.
            </p>
          )}
        </div>
      </div>

      {!featureGates && (
        <p style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>Loading features…</p>
      )}
      {featureGates?.order_for_tomorrow && (
        <FeatureGateCard
          gate={featureGates.order_for_tomorrow}
          onChanged={(fresh) => {
            setFeatureGates((prev) => ({ ...(prev ?? {}), [fresh.key]: fresh }));
            load();
          }}
          onToast={showToast}
        />
      )}

      <p style={{ ...S.sectionTitle, marginTop: '1rem' }}>Tomorrow — by order type</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '-6px 0 12px' }}>
        Independent on/off and schedule for pickup, delivery, and eat here tomorrow.
      </p>
      {featureGates &&
        ['tomorrow_pickup', 'tomorrow_delivery', 'tomorrow_dine_in']
          .map((key) => featureGates[key])
          .filter((g): g is FeatureGateStatus => Boolean(g))
          .map((gate) => (
            <FeatureGateCard
              key={gate.key}
              gate={gate}
              onChanged={(fresh) => {
                setFeatureGates((prev) => ({ ...(prev ?? {}), [fresh.key]: fresh }));
                load();
              }}
              onToast={showToast}
            />
          ))}

      <p style={{ ...S.sectionTitle, marginTop: '1rem' }}>Other features</p>
      <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '-6px 0 12px' }}>
        Tap a feature to edit its weekly schedule or force it open.
      </p>
      {featureGates &&
        ['reservations', 'gift_card_purchase']
          .map((key) => featureGates[key])
          .filter((g): g is FeatureGateStatus => Boolean(g))
          .map((gate) => (
            <FeatureGateCard
              key={gate.key}
              gate={gate}
              onChanged={(fresh) => setFeatureGates((prev) => ({ ...(prev ?? {}), [fresh.key]: fresh }))}
              onToast={showToast}
            />
          ))}

      <p style={{ ...S.sectionTitle, marginTop: '1rem' }}>Order app</p>
      <div className="oc-card" style={S.card} data-testid="wait-time-card">
        <MasterSwitchRow
          on={waitTimeOn}
          toggling={waitTimeSaving || !siteSettingsLoaded}
          titleOn="Kitchen wait time is SHOWN"
          titleOff="Kitchen wait time is HIDDEN"
          helpOn="The menu, cart and checkout show “~N min wait”, worked out from the open kitchen tickets and each dish's prep time (5 to 60 minutes)."
          helpOff="Customers see no wait estimate. Turn on when the kitchen screen is kept up to date, or the estimate sits at 60."
          onToggle={() => void toggleWaitTime()}
        />
      </div>
      <div className="oc-card" style={S.card} data-testid="guest-checkout-card">
        <MasterSwitchRow
          on={guestOn}
          toggling={guestSaving || !siteSettingsLoaded}
          titleOn="Guest checkout is ON"
          titleOff="Guest checkout is OFF"
          helpOn="New customers can check out with a name and phone number and no code. Their number is marked not verified until they check it, and their points wait until then (Customers → Number not verified)."
          helpOff="Every customer signs in with a code texted to their phone before checking out."
          onToggle={() => void toggleGuest()}
        />
      </div>

      <p style={{ ...S.sectionTitle, marginTop: '1rem' }}>Till</p>
      <div className="oc-card" style={S.card} data-testid="pos-suggestions-card">
        <MasterSwitchRow
          on={posSuggestionsOn}
          toggling={posSuggestionsSaving || !siteSettingsLoaded}
          titleOn="Till suggestions are ON"
          titleOff="Till suggestions are OFF"
          helpOn="A row above the menu shows what sells most at this hour, then what usually goes with the item just added."
          helpOff="No suggestions row on the till."
          onToggle={() => void togglePosSuggestions()}
        />
      </div>
      <div className="oc-card" style={S.card} data-testid="pos-pay-first-card">
        <MasterSwitchRow
          on={payFirstOn}
          toggling={payFirstSaving || !siteSettingsLoaded}
          titleOn="Pay first for pickup and delivery is ON"
          titleOff="Pay first for pickup and delivery is OFF"
          helpOn="A pickup or delivery rung up at the till goes to the kitchen once it is paid. Someone allowed (Roles and permissions: Send an unpaid pickup or delivery to the kitchen) may send it unpaid with a reason, and the owner is told."
          helpOff="Anyone may send an unpaid pickup or delivery to the kitchen."
          onToggle={() => void togglePayFirst()}
        />
      </div>
      </>)}

      {section === 'slots-fees' && (<>
      {feeError && (
        <div className="oc-card" style={S.card}>
          <p style={{ color: 'var(--color-danger-strong)', fontSize: 13, margin: 0 }}>{feeError}</p>
        </div>
      )}

      {feeSettings && (
        <div className="oc-card" style={S.card}>
          <p style={S.sectionTitle}>Order fees & limits</p>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-muted)' }}>
            Packaging is set per menu item. This page controls the receipt label, the small-order fee, whether GST applies to each fee, and order caps.
          </p>
          <MasterSwitchRow
            on={feeSettings.small_order_enabled}
            toggling={false}
            titleOn="Small-order fee is ON"
            titleOff="Small-order fee is OFF"
            helpOn="Fee applies below the threshold."
            helpOff="No small-order fee at checkout."
            onToggle={() => setFeeSettings({ ...feeSettings, small_order_enabled: !feeSettings.small_order_enabled })}
          />
          <MasterSwitchRow
            on={feeSettings.packaging_fee_taxable}
            toggling={false}
            titleOn="Packaging fee is taxable"
            titleOff="Packaging fee is not taxable"
            helpOn="GST is charged on the packaging fee."
            helpOff="No GST on the packaging fee."
            onToggle={() => setFeeSettings({ ...feeSettings, packaging_fee_taxable: !feeSettings.packaging_fee_taxable })}
          />
          <MasterSwitchRow
            on={feeSettings.small_order_fee_taxable}
            toggling={false}
            titleOn="Small-order fee is taxable"
            titleOff="Small-order fee is not taxable"
            helpOn="GST is charged on the small-order fee."
            helpOff="No GST on the small-order fee."
            onToggle={() => setFeeSettings({ ...feeSettings, small_order_fee_taxable: !feeSettings.small_order_fee_taxable })}
          />
          <div className="oc-form-grid" style={{ marginTop: 16 }}>
            <div>
              <label style={S.label}>Packaging label</label>
              <input style={inputFont(S.input)} value={feeSettings.packaging_label} onChange={(e) => setFeeSettings({ ...feeSettings, packaging_label: e.target.value })} />
            </div>
            <div>
              <label style={S.label}>Max orders / 15 min</label>
              <input style={inputFont(S.input)} type="number" min={0} max={500} value={feeSettings.ordering_max_per_15min} onChange={(e) => setFeeSettings({ ...feeSettings, ordering_max_per_15min: parseInt(e.target.value, 10) || 0 })} />
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>0 = unlimited</p>
            </div>
            <div>
              <label style={S.label}>Small-order threshold (MVR)</label>
              <input style={inputFont(S.input)} type="number" min={0} value={feeSettings.small_order_threshold_mvr} onChange={(e) => setFeeSettings({ ...feeSettings, small_order_threshold_mvr: parseFloat(e.target.value) || 0 })} disabled={!feeSettings.small_order_enabled} />
            </div>
            <div>
              <label style={S.label}>Small-order fee (MVR)</label>
              <input style={inputFont(S.input)} type="number" min={0} value={feeSettings.small_order_amount_mvr} onChange={(e) => setFeeSettings({ ...feeSettings, small_order_amount_mvr: parseFloat(e.target.value) || 0 })} disabled={!feeSettings.small_order_enabled} />
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            <button type="button" className="oc-btn-block" style={S.btnPrimary} onClick={() => void saveFeeSettings()} disabled={feeSaving}>
              <Save size={14} />
              {feeSaving ? 'Saving…' : 'Save fees & limits'}
            </button>
          </div>
        </div>
      )}
      <div className="oc-card" style={S.card}>
          <p style={S.sectionTitle}>Pickup time slots</p>
          <p style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 14, lineHeight: 1.5 }}>
            When enabled, online pickup checkout offers timed windows. Capacity limits how many
            orders can book each slot. POS dine-in is unaffected.
          </p>
          <MasterSwitchRow
            on={pickupEnabled}
            toggling={false}
            titleOn="Pickup slots are ON"
            titleOff="Pickup slots are OFF"
            helpOn="Checkout offers timed pickup windows."
            helpOff="No timed pickup windows at checkout."
            onToggle={() => setPickupEnabled((v) => !v)}
          />
          <div className="oc-form-grid" style={{ marginTop: 16 }}>
            <div>
              <label style={S.label}>Slot length (minutes)</label>
              <input
                style={inputFont(S.input)}
                type="number"
                min={PICKUP_MINUTES.min}
                max={PICKUP_MINUTES.max}
                value={pickupMinutes}
                onChange={(e) => setPickupMinutes(e.target.value)}
                disabled={!pickupEnabled}
                aria-label="Slot length (minutes)"
              />
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>{PICKUP_MINUTES.min} to {PICKUP_MINUTES.max} minutes</p>
            </div>
            <div>
              <label style={S.label}>Orders per slot</label>
              <input
                style={inputFont(S.input)}
                type="number"
                min={PICKUP_CAPACITY.min}
                max={PICKUP_CAPACITY.max}
                value={pickupCapacity}
                onChange={(e) => setPickupCapacity(e.target.value)}
                disabled={!pickupEnabled}
                aria-label="Orders per slot"
              />
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>{PICKUP_CAPACITY.min} to {PICKUP_CAPACITY.max} orders</p>
            </div>
          </div>
          <div style={{ marginTop: 16 }}>
            {!siteSettingsLoaded && !scheduleLoading && (
              <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--color-text-secondary)' }}>{SETTINGS_NOT_LOADED}</p>
            )}
            <button type="button" className="oc-btn-block" style={S.btnPrimary} onClick={() => void savePickupSlots()} disabled={pickupSaving || !siteSettingsLoaded}>
              <Save size={14} />
              {pickupSaving ? 'Saving…' : 'Save pickup slots'}
            </button>
          </div>
        </div>

      </>)}

      {section === 'events' && (<>
      <GateStatusCard
        open={Boolean(cateringStatus?.open)}
        openText="Accepting pre-orders"
        closedText="Not accepting pre-orders"
        reason={cateringStatus?.reason}
        reasonLabels={REASON_LABELS}
        onRefresh={loadCateringGate}
        switchRow={{
          on: Boolean(cateringStatus?.master_switch),
          toggling: cateringToggling,
          titleOn: 'Pre-order is ON',
          titleOff: 'Pre-order is OFF',
          helpOn: 'Customers can submit new event / pre-order requests.',
          helpOff: 'New customer requests are blocked. Existing quotes and admin tools stay available.',
          onToggle: () => void handleCateringToggle(),
        }}
        override={{
          value: cateringOverrideUntil,
          onChange: setCateringOverrideUntil,
          activeUntil: cateringStatus?.override_until,
          saving: cateringSavingOverride,
          onSet: () => void handleCateringSetOverride(),
          onClear: () => void handleCateringClearOverride(),
          help: 'Force pre-order open until a specific time, ignoring the switch and schedule.',
        }}
        testId="catering-preorder-gate"
      />

      <div className="oc-card" style={S.card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: '0.5rem' }}>
          <p style={{ ...S.sectionTitle, marginBottom: 0 }}>Pre-order schedule</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={{ ...S.btnSecondary, fontSize: 12, padding: '5px 10px', minHeight: 36 }} onClick={() => setCateringSchedule((prev) => withAllDays(prev, true))}>All open</button>
            <button type="button" style={{ ...S.btnSecondary, fontSize: 12, padding: '5px 10px', minHeight: 36 }} onClick={() => setCateringSchedule((prev) => withAllDays(prev, false))}>All closed</button>
          </div>
        </div>
        <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 14 }}>
          Optional. Leave cleared for always-open when the master switch is ON. Independent from online ordering hours.
        </p>
        <ScheduleEditor
          schedule={cateringSchedule}
          onChange={setCateringSchedule}
          newWindow={{ open: '10:00', close: '18:00' }}
        />
        <div style={{ marginTop: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="oc-btn-block" style={S.btnPrimary} onClick={() => void saveCateringSchedule()} disabled={cateringScheduleSaving}>
            <Save size={14} />
            {cateringScheduleSaving ? 'Saving…' : 'Save pre-order schedule'}
          </button>
          <button type="button" className="oc-btn-block" style={S.btnSecondary} onClick={() => void clearCateringSchedule()} disabled={cateringScheduleSaving}>
            Clear schedule
          </button>
        </div>
      </div>

      <div className="oc-card" style={S.card} data-testid="catering-events-settings">
        <p style={S.sectionTitle}>Notifications & lead time</p>
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
          Lead time for new requests and how long a quote link stays valid.
          Appoint handlers via Roles & Permissions → <code>events.manage</code>.
        </p>
        <div className="oc-form-grid">
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={S.label}>Closed message</label>
            <input
              style={inputFont(S.input)}
              value={cateringClosedMessage}
              onChange={(e) => setCateringClosedMessage(e.target.value)}
              placeholder="Shown when pre-order is closed"
            />
          </div>
          {/* Re-audit, 2026-10-10: the fallback phone and email that sat here
              are on the catering staff rows in Notifications now, with the
              rest of who gets each alert. */}
          <p data-testid="catering-staff-alerts-link" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            Who gets the staff alerts about events (and any extra number or email) is set on each alert in Notifications:{' '}
            <Link to="/notifications/messages?open=catering_request_staff" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>new request</Link>
            {' · '}
            <Link to="/notifications/messages?q=catering&group=staff" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>all catering alerts</Link>.
          </p>
          <div>
            <label style={S.label}>Min lead hours</label>
            <input
              style={inputFont(S.input)}
              type="number"
              min={0}
              max={720}
              value={cateringMinLeadHours}
              onChange={(e) => setCateringMinLeadHours(e.target.value)}
            />
          </div>
          <div>
            <label style={S.label}>Quote valid (days)</label>
            <input
              style={inputFont(S.input)}
              type="number"
              min={1}
              max={60}
              value={cateringQuoteValidDays}
              onChange={(e) => setCateringQuoteValidDays(e.target.value)}
            />
          </div>
          <div>
            <label style={S.label}>Quote cutoff before event (hours)</label>
            <input
              style={inputFont(S.input)}
              type="number"
              min={0}
              max={168}
              value={cateringQuoteMinHours}
              onChange={(e) => setCateringQuoteMinHours(e.target.value)}
            />
          </div>
          {/* Notifications audit, 2026-10-10: the day-before reminders had this
              second switch; they are two rows in Notifications now (customer
              and staff), each with its own channels. */}
          <p data-testid="catering-reminder-link" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            Day-before event reminders are switched on and off in Notifications:{' '}
            <Link to="/notifications/messages?open=catering_reminder_customer" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>to the customer</Link>
            {' · '}
            <Link to="/notifications/messages?open=catering_reminder_staff" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>to staff</Link>.
          </p>
        </div>
        <div style={{ marginTop: 16 }}>
          {!siteSettingsLoaded && !scheduleLoading && (
            <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--color-text-secondary)' }}>{SETTINGS_NOT_LOADED}</p>
          )}
          <button type="button" className="oc-btn-block" style={S.btnPrimary} onClick={() => void saveCateringSettings()} disabled={cateringSaving || !siteSettingsLoaded}>
            <Save size={14} />
            {cateringSaving ? 'Saving…' : 'Save catering settings'}
          </button>
        </div>
      </div>
      </>)}

    </div>

    </PageShell>
  );
}
