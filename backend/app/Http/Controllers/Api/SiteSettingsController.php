<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api;

use App\Domains\Content\ContentResolver;
use App\Domains\Ordering\Services\PickupSlotService;
use App\Domains\Permissions\Services\PermissionService;
use App\Http\Controllers\Controller;
use App\Models\SiteSetting;
use App\Models\User;
use App\Support\PublicOperationalSettings;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

class SiteSettingsController extends Controller
{
    /**
     * GET /api/site-settings/public — alias of GET /api/content?app=order_app,
     * plus the operational keys the till and the order app price with
     * (PublicOperationalSettings; the registry's own keys win).
     */
    public function public(): JsonResponse
    {
        $settings = ContentResolver::for('order_app')->allPublic() + PublicOperationalSettings::values();

        return response()->json(['settings' => $settings]);
    }

    /**
     * The settings keys the generic write may touch.
     *
     * The write route was retired on 2026-08-14 when website copy moved to the
     * Content Resolver, and CmsContentTest pinned the retirement. Five admin
     * screens kept saving through it — Stock Corrections, Credit Accounts,
     * Online Ordering, SMS notifications and SMS automations — and have been
     * failing with 405 ever since. Found during the purchasing settings audit,
     * 2026-09-05.
     *
     * The route comes back narrow. This is every key those screens send, and
     * nothing else: website copy stays behind the resolver, and a key nobody
     * has deliberately listed is refused by name rather than silently written.
     * SiteSettingsWriteTest reads the admin source and fails if a screen ever
     * sends a key that is not here, so the 405 cannot come back as a 422.
     */
    public const WRITABLE_KEYS = [
        // Settings → Stock Corrections
        'stock_variance_reason_mvr',
        // Settings → Refunds & payouts (refund audit, 2026-09-25)
        'pos_card_reference_required',
        'deposit_payout_owner_threshold_mvr',
        // Gift card audit, 2026-10-01: complimentary cards above this need an owner.
        'gift_card_comp_owner_threshold_mvr',
        // Settings → Credit Accounts
        'credit_accounts_mode',
        'credit_limit_max_mvr',
        'credit_payment_terms_default_days',
        // Settings → Credit & wallet: money into the wallet by card (owner,
        // 2026-10-21; WalletTopUpRules). The owner-alert amount is also the
        // "When it sends" of the large top-up row in Admin → Notifications.
        'wallet_topup_enabled',
        'wallet_topup_presets',
        'wallet_topup_min_mvr',
        'wallet_topup_max_mvr',
        'wallet_topup_daily_cap_mvr',
        'wallet_balance_max_mvr',
        'wallet_topup_owner_alert_mvr',
        // Phase 4: a bonus on top-ups, and online orders on the credit account.
        'wallet_topup_bonus_percent',
        'wallet_topup_bonus_min_mvr',
        'credit_online_orders_enabled',
        // "When it sends" numbers on three rows of Admin → Notifications
        // (credit reminder repeats, the wholesale nudge and alert; they were
        // on Settings → Credit Accounts until the re-audit of 2026-10-10)
        'credit_overdue_reminder_every_days',
        'trade_unreconciled_nudge_days',
        'trade_unreconciled_alert_days',
        // Ordering Control: pickup slots, business hours, catering. The
        // catering notify phone and email moved onto the catering staff rows
        // in Admin → Notifications (their audience) on 2026-10-10.
        // The till's suggestions row, Popular now and Goes with (owner, 2026-10-11).
        'pos_suggestion_strip_enabled',
        // Pay first for a till pickup or delivery (owner, 2026-11-29).
        'pos_pay_first_enabled',
        // The order app's "~N min wait" pill (owner, 2026-10-12: off until wanted).
        'order_app_wait_time_enabled',
        // Guest checkout without a code (owner, 2026-10-18; GuestNumbers).
        'guest_checkout_enabled',
        'pickup_slots_enabled',
        'pickup_slot_minutes',
        'pickup_slot_capacity',
        'business_hours',
        'catering_min_lead_hours',
        'catering_ordering_closed_message',
        'catering_quote_min_hours_before_event',
        'catering_quote_valid_days',
        // The catering reminder rows' SMS switches (2026-10-10: they replaced
        // catering_reminder_enabled, which this list carried).
        'sms_catering_reminder_customer_enabled',
        'sms_catering_reminder_staff_enabled',
        // Customer + POS SMS switches. They live on Admin → Notifications now;
        // still writable here, so the permission that could change them can.
        'sms_customer_payment_confirmed_pos_enabled',
        'sms_customer_payment_confirmed_online_enabled',
        'sms_customer_completion_receipt_enabled',
        'sms_customer_preparing_enabled',
        'sms_customer_ready_enabled',
        'sms_customer_on_the_way_enabled',
        'sms_customer_delivered_enabled',
        'sms_pos_send_bill_enabled',
        'sms_pos_send_pay_link_enabled',
        'sms_pos_fire_to_kitchen_enabled',
        'sms_pos_receipt_resend_enabled',
        // Staff alerts (were SMS → Automations; now Admin → Notifications)
        'staff_sms_new_order_enabled',
        'staff_sms_order_confirmed_enabled',
        'staff_sms_order_ready_enabled',
        'staff_sms_order_out_for_delivery_enabled',
        'staff_sms_no_staff_found_enabled',
        'staff_sms_schedule_assigned_enabled',
        'staff_sms_shift_reminder_enabled',
        'staff_sms_new_customer_enabled',
    ];

    /**
     * Keys the same screens show beside the ones they save: the ordering and
     * catering schedules and the holiday hour presets (Online Ordering), and
     * the logo the TV banner preview draws.
     */
    private const OPERATIONS_DISPLAY_KEYS = [
        'online_ordering_schedule',
        'catering_ordering_schedule',
        'ramadan_hours_preset',
        'eid_hours_preset',
        'logo',
        'logo_dark',
    ];

    /**
     * What the read returns to a settings.update holder without website.manage
     * (a manager): the keys they may save and the few shown beside them.
     *
     * @return list<string>
     */
    public static function operationsReadableKeys(): array
    {
        return array_values(array_unique([...self::WRITABLE_KEYS, ...self::OPERATIONS_DISPLAY_KEYS]));
    }

    /**
     * PUT /api/site-settings — write allowlisted settings keys.
     *
     * Body: `{ settings: { key: value|null } }`. Every key is checked before
     * anything is written, so a request with one bad key changes nothing.
     */
    public function update(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'settings' => ['required', 'array', 'min:1', 'max:50'],
        ]);

        $settings = $validated['settings'];
        $refused = [];
        foreach ($settings as $key => $value) {
            if (!is_string($key) || !in_array($key, self::WRITABLE_KEYS, true)) {
                $refused[] = (string) $key;
                continue;
            }
            if ($value !== null && !is_scalar($value)) {
                throw ValidationException::withMessages([
                    "settings.{$key}" => ["'{$key}' must be a plain value, not an object or list."],
                ]);
            }
            if (is_string($value) && strlen($value) > 20000) {
                throw ValidationException::withMessages([
                    "settings.{$key}" => ["'{$key}' is too long."],
                ]);
            }
        }

        if ($refused !== []) {
            throw ValidationException::withMessages([
                'settings' => [
                    'Not a settings key this route may write: ' . implode(', ', $refused)
                    . '. Website copy is edited through the Content Hub.',
                ],
            ]);
        }

        // Pickup slots: refuse what the checkout would quietly clamp, so a saved
        // 200 orders per slot cannot sit there meaning 50 (audit, 2026-10-16).
        $ranges = [
            'pickup_slot_minutes' => [PickupSlotService::MINUTES_MIN, PickupSlotService::MINUTES_MAX, 'Slot length must be %d to %d minutes.'],
            'pickup_slot_capacity' => [PickupSlotService::CAPACITY_MIN, PickupSlotService::CAPACITY_MAX, 'Orders per slot must be %d to %d.'],
        ];
        foreach ($ranges as $key => [$min, $max, $message]) {
            if (!array_key_exists($key, $settings)) {
                continue;
            }
            $value = $settings[$key];
            if (filter_var($value, FILTER_VALIDATE_INT) === false || (int) $value < $min || (int) $value > $max) {
                throw ValidationException::withMessages(["settings.{$key}" => [sprintf($message, $min, $max)]]);
            }
        }

        foreach ($settings as $key => $value) {
            SiteSetting::set($key, $value === null ? null : (string) $value);
        }
        SiteSetting::bust();

        $saved = [];
        foreach (array_keys($settings) as $key) {
            $saved[$key] = SiteSetting::get($key);
        }

        return response()->json(['message' => 'Settings saved.', 'settings' => $saved]);
    }

    /**
     * GET /api/site-settings — shared-scope settings grouped for the admin forms.
     *
     * Everything for website.manage. A manager holding settings.update alone
     * gets the keys their screens save and show, so a Save there writes back
     * what was loaded rather than the screen's defaults.
     */
    public function index(Request $request, PermissionService $permissions): JsonResponse
    {
        $query = SiteSetting::query()->orderBy('id');
        if (SiteSetting::hasScopeColumn()) {
            $query->where('scope', 'shared');
        }
        $user = $request->user();
        if (!$user instanceof User || !$permissions->hasPermission($user, 'website.manage')) {
            $query->whereIn('key', self::operationsReadableKeys());
        }
        $grouped = $query->get()
            ->groupBy('group')
            ->map(fn ($items) => $items->values());

        return response()->json(['settings' => $grouped]);
    }
}
