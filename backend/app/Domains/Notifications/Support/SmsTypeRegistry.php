<?php

declare(strict_types=1);

namespace App\Domains\Notifications\Support;

use App\Models\SiteSetting;
use Illuminate\Support\Facades\Log;

/**
 * Single catalog of every SMS type in the system.
 *
 * UI, seeding, and SmsService::send() all read from here.
 *
 * @phpstan-type SmsTypeDef array{
 *   key: string,
 *   label: string,
 *   category: 'auth'|'transactional'|'marketing'|'staff'|'system',
 *   default_enabled: bool,
 *   suppressible: bool,
 *   template_slug: string|null,
 *   enabled_setting: string|null,
 *   send_permission: string|null,
 *   always_on: bool,
 *   recipients: string,
 *   user_initiated: bool,
 *   channels: list<string>|null
 * }
 */
final class SmsTypeRegistry
{
    public const GLOBAL_KILL_SWITCH = 'sms_global_kill_switch';

    /** The type a Control Center "Send me a test" goes out as (hidden from the list). */
    public const SETTINGS_TEST_TYPE = 'staff_settings_test';

    /**
     * Types that carry a test send, not a message of their own: no row in
     * Admin → Notifications. The campaign test follows the campaign switch.
     *
     * @var list<string>
     */
    public const HIDDEN_FROM_LIST = [self::SETTINGS_TEST_TYPE, 'staff_campaign_test'];

    /**
     * A message with more than one wording (notifications audit, 2026-10-10):
     * its row in Admin → Notifications edits these beside its main template,
     * so none of them is left only on SMS campaigns → Templates. Slug =>
     * when that wording is the one sent.
     *
     * @var array<string, array<string, string>>
     */
    public const EXTRA_TEMPLATES = [
        'customer_order_ready' => [
            'customer_order_ready_delivery' => 'Delivery orders (packed for the rider)',
        ],
        'owner_complaint_received' => [
            'owner_complaint_received_urgent' => 'Food safety or allergy complaints',
        ],
        'credit_payment_reminder' => [
            'credit_reminder_upcoming' => 'Three days before an invoice is due, and Send reminder on an invoice not yet due',
            'credit_reminder_due_today' => 'On the due date',
            'credit_reminder_overdue' => 'Overdue, and Send reminder on an overdue invoice',
            'credit_balance_reminder' => 'Send reminder on an account with a balance but no open invoice',
            'credit_pay_link' => 'Send pay link',
        ],
        // Credit and wallet money texts (owner, 2026-10-21).
        'customer_credit_repayment' => [
            'customer_credit_repayment_settled' => 'When the payment clears the whole balance',
        ],
        'customer_deposit_on_hold' => [
            'customer_deposit_active' => 'When the wallet is active again',
        ],
    ];

    public const SEND_PERMISSION_SETTING_PREFIX = 'sms_type_send_permission.';

    /**
     * Permissions that actually govern sending an SMS type.
     * Used for Control Center "who can send" options and PATCH validation.
     * Do not include management-only perms (templates.edit, settings.manage).
     *
     * @var list<string>
     */
    public const ASSIGNABLE_SEND_PERMISSIONS = [
        'sms.campaigns.send',
        'sms.transactional.manage',
        'orders.send_sms_bill',
        'orders.send_payment_link',
        'promotions.discounts',
        'promotions.discount_override',
        'service_availability.notify',
    ];

    /** Sentinel for system-initiated types (no manual staff send). */
    public const SYSTEM_SEND_PERMISSION = '__system__';

    public const RECIPIENTS_SETTING_PREFIX = 'sms_type_recipients.';

    /** Per-type email switch, independent of the SMS switch (owner, 2026-10-06). */
    public const EMAIL_SETTING_PREFIX = 'sms_type_email.';

    /** Per-type Telegram switch for staff and owner alerts (2026-10-07). */
    public const TELEGRAM_SETTING_PREFIX = 'sms_type_telegram.';

    /**
     * Who a staff or owner alert goes to is its audience (AlertAudience,
     * 2026-10-10: groups, named people, exceptions, typed numbers and
     * emails), stored under RECIPIENTS_SETTING_PREFIX . {type}. A type with
     * no default there decides its recipient in code (the ordering customer,
     * the rostered staff member) and cannot be redirected.
     */
    public const CHANNELS = ['sms', 'email', 'telegram'];

    /**
     * Alerts that exist only on Telegram (2026-10-07): the day report, an
     * order cancelled at the till, cash taken out of a drawer. Rows in Admin →
     * Notifications like any other, with one switch (Telegram) and an
     * audience; no SMS or email version exists.
     *
     * @var list<string>
     */
    public const TELEGRAM_ONLY = ['owner_day_report', 'owner_till_void', 'owner_cash_out', 'owner_sent_unpaid'];

    /**
     * Their Telegram switches keep the setting keys the Telegram page wrote
     * before they became rows, so nothing already switched off comes back on.
     *
     * @var array<string, string>
     */
    public const TELEGRAM_SETTING_ALIASES = [
        'owner_day_report' => 'telegram_day_report_enabled',
        'owner_till_void' => 'telegram_alert_voids',
        'owner_cash_out' => 'telegram_alert_cash',
    ];

    /** @var array<string, string> Legacy SmsMessage.type → registry key */
    private const TYPE_ALIASES = [
        'otp' => 'auth_customer_otp',
        'staff_password_reset' => 'auth_staff_password_reset',
        'campaign' => 'marketing_campaign',
        'promotion' => 'marketing_promotion',
        'scheduled' => 'sms_scheduled',
    ];

    /**
     * Categories that never honour marketing opt-out when used as a legacy type.
     *
     * @var list<string>
     */
    private const NON_SUPPRESSIBLE_CATEGORIES = ['auth', 'transactional', 'staff', 'system'];

    /** @return list<SmsTypeDef> */
    public static function all(): array
    {
        return array_values(self::definitions());
    }

    /** @return array<string, SmsTypeDef> */
    public static function definitions(): array
    {
        static $defs = null;
        if ($defs !== null) {
            return $defs;
        }

        $rows = [
            // Auth (always on — only global kill switch can block)
            self::def('auth_customer_otp', 'Customer login OTP', 'auth', true, false, 'auth_customer_otp', null, null, true, 'The customer requesting login / verification', false),
            self::def('auth_staff_password_reset', 'Staff password reset OTP', 'auth', true, false, 'auth_staff_password_reset', null, null, true, 'The staff member resetting their password', false),
            self::def('discount_approval_otp', 'Discount approval OTP', 'system', true, false, 'discount_approval_otp', null, 'promotions.discounts', true, 'Approver staff with discount-override permission', true),

            // Customer / POS transactional
            self::def('customer_payment_confirmed_pos', 'Payment confirmed (POS)', 'transactional', true, false, 'customer_payment_confirmed_pos', 'sms_customer_payment_confirmed_pos_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_payment_confirmed_online', 'Payment confirmed (online)', 'transactional', true, false, 'customer_payment_confirmed_online', 'sms_customer_payment_confirmed_online_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_completion_receipt', 'Completion receipt', 'transactional', true, false, 'customer_completion_receipt', 'sms_customer_completion_receipt_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_order_preparing', 'Order preparing', 'transactional', true, false, 'customer_order_preparing', 'sms_customer_preparing_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_order_ready', 'Order ready', 'transactional', true, false, 'customer_order_ready_pickup', 'sms_customer_ready_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_order_on_the_way', 'Order on the way', 'transactional', true, false, 'customer_order_on_the_way', 'sms_customer_on_the_way_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('customer_order_delivered', 'Order delivered', 'transactional', true, false, 'customer_order_delivered', 'sms_customer_delivered_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            // iruali import plan, feature 12: a refund paid out as store credit.
            self::def('customer_refund_to_wallet', 'Refund added to wallet', 'transactional', true, false, null, 'sms_customer_refund_to_wallet_enabled', 'sms.transactional.manage', false, 'Refund phone (order phone or walk-in add)', false),
            self::def('customer_refund_completed', 'Refund completed', 'transactional', true, false, 'customer_refund_completed', 'sms_customer_refund_completed_enabled', 'sms.transactional.manage', false, 'Refund phone (order phone or walk-in add)', false),
            // Refund audit, 2026-09-25: when part of the refund is owed by card / bank, the customer hears "approved, on its way" first and "completed" once it is marked paid out.
            self::def('customer_refund_on_its_way', 'Refund approved, on its way', 'transactional', true, false, 'customer_refund_on_its_way', 'sms_customer_refund_on_its_way_enabled', 'sms.transactional.manage', false, 'Refund phone (order phone or walk-in add)', false),
            self::def('customer_refund_rejected', 'Refund not approved', 'transactional', true, false, 'customer_refund_rejected', 'sms_customer_refund_rejected_enabled', 'sms.transactional.manage', false, 'Refund phone (order phone or walk-in add)', false),
            self::def('customer_refund_otp', 'Refund verification OTP', 'system', true, false, 'customer_refund_otp', null, 'sms.transactional.manage', true, 'Refund phone — customer reads code to cashier', true),
            self::def('pos_send_bill', 'POS send bill', 'transactional', true, false, 'customer_send_bill', 'sms_pos_send_bill_enabled', 'orders.send_sms_bill', false, 'The ordering customer', true),
            self::def('pos_send_pay_link', 'POS payment link', 'transactional', true, false, 'customer_send_pay_link', 'sms_pos_send_pay_link_enabled', 'orders.send_payment_link', false, 'The ordering customer', true),
            self::def('pos_fire_to_kitchen', 'Fire to kitchen', 'transactional', true, false, 'customer_fire_to_kitchen', 'sms_pos_fire_to_kitchen_enabled', 'sms.transactional.manage', false, 'The ordering customer', true),
            self::def('pos_receipt_resend', 'Receipt resend', 'transactional', true, false, 'customer_receipt_resend', 'sms_pos_receipt_resend_enabled', 'sms.transactional.manage', false, 'The ordering customer', true),

            // Staff
            self::def('staff_new_order', 'Staff: new order', 'staff', true, false, 'order_new', 'staff_sms_new_order_enabled', 'sms.transactional.manage', false, 'Assigned / on-shift staff (or fallback)', false),
            self::def('staff_order_ready', 'Staff: order ready', 'staff', true, false, 'order_ready', 'staff_sms_order_ready_enabled', 'sms.transactional.manage', false, 'Assigned / on-shift staff (or fallback)', false),
            self::def('staff_order_out_for_delivery', 'Staff: out for delivery', 'staff', true, false, 'order_out_for_delivery', 'staff_sms_order_out_for_delivery_enabled', 'sms.transactional.manage', false, 'Assigned / on-shift staff (or fallback)', false),
            self::def('staff_no_staff_found', 'Staff: no staff found', 'staff', true, false, 'no_staff_found', 'staff_sms_no_staff_found_enabled', 'sms.transactional.manage', false, 'Fallback staff / managers', false),
            self::def('staff_new_customer', 'Staff: new customer', 'staff', true, false, 'customer_new', 'staff_sms_new_customer_enabled', 'sms.transactional.manage', false, 'Configured staff recipients', false),
            // Notifications audit, 2026-10-10: these two hid elsewhere. "Order
            // confirmed" went out under "Staff: other order alerts" with the
            // new-order wording; the shift reminder was a scheduled marketing
            // message, unsubscribe line and daily marketing limit included.
            self::def('staff_order_confirmed', 'Staff: order confirmed (paid or started)', 'staff', true, false, 'order_confirmed', 'staff_sms_order_confirmed_enabled', 'sms.transactional.manage', false, 'Assigned / on-shift staff (or fallback)', false),
            self::def('staff_shift_reminder', 'Staff: shift reminder (an hour before)', 'staff', true, false, 'shift_reminder', 'staff_sms_shift_reminder_enabled', 'sms.transactional.manage', false, 'The rostered staff member', false),
            // iruali import plan, feature 9: a customer's message about their order.
            self::def('staff_order_message', 'Staff: customer message about an order', 'staff', true, false, null, 'sms_staff_order_message_enabled', 'sms.transactional.manage', false, 'Staff on shift', false),
            self::def('staff_new_question', 'Staff: new dish question', 'staff', true, false, null, 'sms_staff_new_question_enabled', 'sms.transactional.manage', false, 'Staff with customers.manage', false),
            self::def('staff_refund_requested', 'Staff: refund awaiting approval', 'staff', true, false, 'staff_refund_requested', 'sms_staff_refund_requested_enabled', 'sms.transactional.manage', false, 'Staff with orders.refund', false),
            self::def('owner_daily_refund_summary', 'Owner: daily refund summary', 'staff', true, false, 'owner_daily_refund_summary', 'sms_owner_daily_refund_summary_enabled', 'sms.transactional.manage', false, 'Owner phone(s)', false),
            self::def('owner_deposit_payout', 'Owner: customer deposit paid out', 'staff', true, false, null, 'sms_owner_deposit_payout_enabled', null, false, 'Owners & managers', false),
            // Owner, 2026-10-21: money into a wallet by card at or above the amount under Edit → When it sends.
            self::def('owner_deposit_large_topup', 'Owner: large wallet top-up by card', 'staff', true, false, null, 'sms_owner_deposit_large_topup_enabled', null, false, 'Owners & managers', false),
            // Ops audit, 2026-09-25: nothing watched a till left open overnight or a close that landed short.
            self::def('owner_shift_left_open', 'Owner: shift left open', 'staff', true, false, null, 'sms_owner_shift_left_open_enabled', null, false, 'Owners & managers', false),
            // Owner, 2026-11-16: "I need an notification so that i know when the shift is opened and closed".
            self::def('owner_shift_opened', 'Owner: a shift is opened', 'staff', true, false, null, 'sms_owner_shift_opened_enabled', null, false, 'Owners & managers', false),
            self::def('owner_shift_closed', 'Owner: a shift is closed', 'staff', true, false, null, 'sms_owner_shift_closed_enabled', null, false, 'Owners & managers', false),
            // Complaints — owner alert never suppressed by customer opt-out; customer ack/resolved honour opt-out.
            self::def('owner_complaint_received', 'Owner: complaint received', 'staff', true, false, 'owner_complaint_received', 'sms_owner_complaint_received_enabled', 'sms.transactional.manage', false, 'Owner phone(s)', false),
            self::def('customer_complaint_acknowledged', 'Complaint acknowledged', 'transactional', true, true, 'customer_complaint_acknowledged', 'sms_customer_complaint_acknowledged_enabled', 'sms.transactional.manage', false, 'Order / receipt customer phone', false),
            self::def('customer_complaint_resolved', 'Complaint resolved', 'transactional', true, true, 'customer_complaint_resolved', 'sms_customer_complaint_resolved_enabled', 'sms.transactional.manage', false, 'Order / receipt customer phone', false),
            // Complaint box (owner, 2026-09-19): the public form, separate from receipt complaints.
            self::def('owner_complaint_box_received', 'Owner: complaint box — new complaint', 'staff', true, false, 'owner_complaint_box_received', 'sms_owner_complaint_box_received_enabled', 'sms.transactional.manage', false, 'Owner phone(s)', false),
            self::def('customer_complaint_box_acknowledged', 'Complaint box: received', 'transactional', true, true, 'customer_complaint_box_acknowledged', 'sms_customer_complaint_box_acknowledged_enabled', 'sms.transactional.manage', false, 'The number the customer typed on the form', false),
            self::def('customer_complaint_box_update', 'Complaint box: update from owner', 'transactional', true, true, 'customer_complaint_box_update', 'sms_customer_complaint_box_update_enabled', 'sms.transactional.manage', false, 'The number the customer typed on the form', true),

            // Marketing
            self::def('marketing_campaign', 'Bulk campaign', 'marketing', true, true, null, 'sms_marketing_campaigns_enabled', 'sms.campaigns.send', false, 'Campaign audience', true),
            self::def('marketing_promotion', 'SMS blast (old system)', 'marketing', true, true, null, 'sms_marketing_promotions_enabled', 'sms.campaigns.send', false, 'Promotion audience', true),
            self::def('admin_direct', 'Admin direct SMS', 'marketing', true, true, null, 'sms_admin_direct_enabled', 'sms.campaigns.send', false, 'Selected customer', true),
            self::def('marketing_abandoned_cart', 'Abandoned cart', 'marketing', true, true, null, 'marketing_abandoned_cart_enabled', 'sms.campaigns.send', false, 'Customers with abandoned carts', false),
            self::def('marketing_birthday', 'Birthday offer', 'marketing', true, true, null, 'marketing_birthday_enabled', 'sms.campaigns.send', false, 'Customers with birthday today', false),
            // iruali import plan, feature 8: a customer asked to be told (items:alerts). Asked for, so no offer opt-out applies.
            self::def('customer_back_in_stock', 'Dish back on the menu (asked for)', 'transactional', true, false, null, 'customer_back_in_stock_enabled', null, false, 'Customers who asked to be told', false),
            // iruali import plan, feature 10: the receiver of a gift, once, when it is on the way. Off until the owner turns it on.
            self::def('customer_gift_on_the_way', 'Gift on the way (to the receiver)', 'transactional', false, false, null, 'customer_gift_on_the_way_enabled', null, false, 'The person a gift is for', false, ['sms']),
            self::def('customer_order_message_reply', 'Reply to an order message', 'transactional', true, false, null, 'customer_order_message_reply_enabled', null, false, 'The customer who wrote', false),
            // iruali import plan, feature 7: a dish question answered in Admin → Customers → Dish questions.
            self::def('customer_question_answered', 'Dish question answered', 'transactional', true, false, null, 'customer_question_answered_enabled', null, false, 'The customer who asked', false),
            // iruali import plan, feature 6: Admin → Reviews → Reply, once per review.
            self::def('customer_review_reply', 'Reply to a review', 'transactional', true, false, null, 'customer_review_reply_enabled', null, false, 'The customer who wrote the review', false),
            self::def('customer_item_launched', 'Coming-soon dish on sale (asked for)', 'transactional', true, false, null, 'customer_item_launched_enabled', null, false, 'Customers who asked to be told', false),
            // iruali import plan, feature 13: a month before earned points expire (loyalty:warn-expiring).
            self::def('customer_points_expiring', 'Points about to expire', 'marketing', true, true, null, 'customer_points_expiring_enabled', 'sms.campaigns.send', false, 'Customers with points expiring within 30 days', false),
            self::def('marketing_tier_milestone', 'Tier milestone', 'marketing', true, true, null, 'marketing_tier_milestone_enabled', 'sms.campaigns.send', false, 'Loyalty members hitting a tier', false),
            self::def('sms_scheduled', 'Scheduled / recurring message', 'marketing', true, true, null, 'sms_scheduled_enabled', null, false, 'The contact or group chosen on the message', false),

            // Catering: each text its own switch (shared one until 2026-10-10)
            self::def('catering_request_received', 'Catering request received', 'transactional', true, false, 'catering_request_received', 'sms_catering_request_received_enabled', 'sms.transactional.manage', false, 'The event contact', false),
            self::def('catering_request_staff', 'Catering request (staff)', 'staff', true, false, 'catering_request_staff', 'sms_catering_request_staff_enabled', 'sms.transactional.manage', false, 'Catering / ops staff', false),
            self::def('catering_confirmed_customer', 'Catering confirmed (customer)', 'transactional', true, false, 'catering_confirmed_customer', 'sms_catering_confirmed_customer_enabled', 'sms.transactional.manage', false, 'The event contact', false),
            self::def('catering_confirmed_staff', 'Catering confirmed (staff)', 'staff', true, false, 'catering_confirmed_staff', 'sms_catering_confirmed_staff_enabled', 'sms.transactional.manage', false, 'Catering / ops staff', false),

            // Gift card + restoration
            self::def('giftcard_delivery', 'Gift card delivery', 'transactional', true, false, 'giftcard_delivery', 'sms_giftcard_enabled', 'sms.transactional.manage', false, 'Gift card recipient phone', false),
            // suppressible=false: legacy callers used type transactional (non-suppressible)
            self::def('service_restoration', 'Service restoration', 'marketing', true, false, 'service_restoration', 'sms_restoration_enabled', 'service_availability.notify', false, 'Customers who signed up for notify-me', true),

            // Wholesale consignment (Stage B+C) — shop dispatch respects sms_opt_out in TradeSmsNotifier;
            // registry marks suppressible so SmsService also honours opt-out.
            // SMS audit, 2026-10-03: these two had no switch, so the owner could not turn them off without the kill switch.
            self::def('trade_dispatch_shop', 'Wholesale dispatch (shop)', 'transactional', true, true, 'trade_dispatch_shop', 'sms_trade_dispatch_enabled', 'trade.dispatch', false, 'Shop contact / customer phone', true),
            self::def('trade_reconcile_mismatch_owner', 'Wholesale reconcile mismatch (owner)', 'staff', true, false, 'trade_reconcile_mismatch_owner', 'sms_owner_trade_reconcile_mismatch_enabled', 'trade.reconcile', false, 'Owner phone(s)', false),
            // Wholesale audit, 2026-09-26: the shop hears about each invoice
            // and gets a monthly statement; a shop that has not reported
            // sales is nudged once; the owners hear about overdue money,
            // stale stock, a shop's sales report and billing that is due.
            self::def('trade_invoice_raised_shop', 'Wholesale invoice raised (shop)', 'transactional', true, false, 'trade_invoice_raised_shop', 'sms_trade_invoice_raised_enabled', null, false, 'Shop contact / customer phone', false),
            self::def('trade_statement_shop', 'Wholesale monthly statement (shop)', 'transactional', true, false, 'trade_statement_shop', 'sms_trade_statement_enabled', null, false, 'Every shop with a balance, on the 1st', false),
            self::def('trade_report_reminder_shop', 'Wholesale sales report reminder (shop)', 'transactional', true, true, 'trade_report_reminder_shop', 'sms_trade_report_reminder_enabled', null, false, 'Shops with a delivery past its expected return', false),
            self::def('owner_trade_overdue', 'Owner: wholesale invoice 30 / 60 days overdue', 'staff', true, false, null, 'sms_owner_trade_overdue_enabled', null, false, 'Owners & managers', false),
            // Owner, 2026-10-21 (credit audit): the owner never heard about a customer's credit going overdue.
            self::def('owner_credit_overdue', 'Owner: customer credit 30 / 60 days overdue', 'staff', true, false, null, 'sms_owner_credit_overdue_enabled', null, false, 'Owners & managers', false),
            self::def('owner_trade_unreconciled', 'Owner: wholesale stock not reconciled', 'staff', true, false, null, 'sms_owner_trade_unreconciled_enabled', null, false, 'Owners & managers', false),
            self::def('owner_trade_sales_reported', 'Owner: a shop reported its sales', 'staff', true, false, null, 'sms_owner_trade_sales_reported_enabled', null, false, 'Owners & managers', false),
            self::def('owner_trade_billing_due', 'Owner: shops due an invoice', 'staff', true, false, null, 'sms_owner_trade_billing_enabled', null, false, 'Owners & managers', false),
            // Checkout audit, 2026-09-26: money that arrived for a cancelled
            // order, and a paid order the kitchen has not started.
            self::def('owner_late_payment', 'Owner: payment arrived after the order was cancelled', 'staff', true, false, null, 'sms_owner_late_payment_enabled', null, false, 'Owners & managers', false),
            self::def('owner_order_unstarted', 'Owner: paid online order not started', 'staff', true, false, null, 'sms_owner_order_unstarted_enabled', null, false, 'Business phone', false),
            // GST audit, 2026-09-26: a return due with the period still open.
            self::def('owner_gst_filing_due', 'Owner: GST return due', 'staff', true, false, null, 'sms_owner_gst_filing_due_enabled', null, false, 'Owners & managers', false),
            // Staff audit, 2026-10-01: an account locked by repeated wrong sign-ins.
            self::def('owner_staff_login_locked', 'Owner: staff sign-in locked after repeated wrong attempts', 'staff', true, false, null, 'sms_owner_staff_login_locked_enabled', null, false, 'Owner phone(s)', false),
            // Operations audit, 2026-10-01: a scheduled task (backups included) failed, or the queue worker stopped.
            self::def('owner_ops_alert', 'Owner: backup or background task failed', 'staff', true, false, null, 'sms_owner_ops_alert_enabled', null, false, 'Owner phone(s)', false),

            // Telegram only (2026-10-07; rows since 2026-10-10): no SMS or email
            // version exists, so each has one switch. Owners, and whoever can
            // see reports, when they have linked Telegram.
            self::def('owner_day_report', 'Owner: day report when the last shift closes', 'staff', true, false, null, null, null, false, 'Owners, and whoever can see reports', false, ['telegram']),
            self::def('owner_till_void', 'Owner: order cancelled at the till', 'staff', true, false, null, null, null, false, 'Owners, and whoever can see reports', false, ['telegram']),
            // Pay first (owner, 2026-11-29): someone allowed sent a till pickup or delivery to the kitchen before it was paid for.
            self::def('owner_sent_unpaid', 'Owner: order sent to the kitchen unpaid', 'staff', true, false, null, null, null, false, 'Owners, and whoever can see reports', false, ['telegram']),
            self::def('owner_cash_out', 'Owner: cash taken out of a drawer', 'staff', true, false, null, null, null, false, 'Owners, and whoever can see reports', false, ['telegram']),

            // SMS audit, 2026-09-24: the twenty-six paths that still sent under
            // the old category labels ("system", "transactional",
            // "staff_notification") and so had no switch, no cost line and no
            // recipient choice in the Control Center. Each is its own type now.

            // Customer transactional (message set in code; no template)
            self::def('customer_order_confirmed', 'Order confirmed (at creation)', 'transactional', true, false, null, 'sms_customer_order_confirmed_enabled', 'sms.transactional.manage', false, 'The ordering customer', false),
            self::def('reservation_received', 'Reservation request received', 'transactional', true, false, null, 'sms_reservation_received_enabled', 'sms.transactional.manage', false, 'The reservation phone', false),
            self::def('reservation_confirmed', 'Reservation confirmed', 'transactional', true, false, null, 'sms_reservation_confirmed_enabled', 'sms.transactional.manage', false, 'The reservation phone', false),
            // Ops audit, 2026-09-25: a guest who booked a week ago heard nothing until they arrived.
            self::def('reservation_reminder', 'Reservation reminder (day before)', 'transactional', true, false, null, 'sms_reservation_reminder_enabled', 'sms.transactional.manage', false, 'The reservation phone', false),
            self::def('reservation_cancelled', 'Reservation cancelled', 'transactional', true, false, null, 'sms_reservation_cancelled_enabled', 'sms.transactional.manage', false, 'The reservation phone', false),
            self::def('catering_quote_customer', 'Catering quote sent (customer)', 'transactional', true, false, null, 'sms_catering_quote_customer_enabled', 'sms.transactional.manage', false, 'The event contact', false),
            self::def('catering_quote_staff', 'Catering quote sent (staff)', 'staff', true, false, null, 'sms_catering_quote_staff_enabled', 'sms.transactional.manage', false, 'Catering / ops staff', false),
            self::def('catering_reminder_customer', 'Catering reminder before the event (customer)', 'transactional', true, false, null, 'sms_catering_reminder_customer_enabled', 'sms.transactional.manage', false, 'The event contact', false),
            self::def('catering_reminder_staff', 'Catering reminder before the event (staff)', 'staff', true, false, null, 'sms_catering_reminder_staff_enabled', 'sms.transactional.manage', false, 'Catering / ops staff', false),
            self::def('catering_lifecycle_customer', 'Catering change (customer)', 'transactional', true, false, null, 'sms_catering_lifecycle_customer_enabled', 'sms.transactional.manage', false, 'The event contact', false),
            self::def('catering_lifecycle_staff', 'Catering change (staff)', 'staff', true, false, null, 'sms_catering_lifecycle_staff_enabled', 'sms.transactional.manage', false, 'Catering / ops staff', false),
            self::def('invoice_send', 'Invoice link', 'transactional', true, false, null, 'sms_invoice_send_enabled', 'sms.transactional.manage', false, 'The number staff typed', true),
            // Owner, 2026-10-03: "add account approved, and any changes to the credit amount notified".
            self::def('customer_credit_approved', 'Credit account approved', 'transactional', true, false, 'customer_credit_approved', 'sms_customer_credit_approved_enabled', 'sms.transactional.manage', false, 'The customer whose credit account was opened or reopened', false),
            self::def('customer_credit_limit_changed', 'Credit limit changed', 'transactional', true, false, 'customer_credit_limit_changed', 'sms_customer_credit_limit_changed_enabled', 'sms.transactional.manage', false, 'The customer whose credit limit went up or down', false),
            self::def('credit_payment_reminder', 'Credit payment reminder', 'transactional', true, false, null, 'sms_credit_reminder_enabled', 'sms.transactional.manage', false, 'Credit customers with invoices due, unless their account has reminders off', false),
            // Owner, 2026-10-21: a sale on credit said only "Receipt for #…", a
            // repayment said nothing, and the wallet never spoke. This text
            // takes the place of the till receipt text on a credit sale.
            self::def('customer_credit_charged', 'Charged to credit account', 'transactional', true, false, 'customer_credit_charged', 'sms_customer_credit_charged_enabled', 'sms.transactional.manage', false, 'The customer whose credit account a sale was charged to (in place of the receipt text)', false),
            self::def('customer_credit_repayment', 'Credit payment received', 'transactional', true, false, 'customer_credit_repayment', 'sms_customer_credit_repayment_enabled', 'sms.transactional.manage', false, 'The customer whose credit account was paid, at the till, in Admin, online or from their wallet', false),
            // Owner, 2026-10-21: on the 1st, what is owed, what is overdue and the statement page with Pay online.
            self::def('customer_credit_statement', 'Credit account monthly statement', 'transactional', true, false, 'customer_credit_statement', 'sms_customer_credit_statement_enabled', 'sms.transactional.manage', false, 'Every customer who owes money on their credit account, unless their account has reminders off', false),
            self::def('customer_deposit_received', 'Wallet: money added', 'transactional', true, false, 'customer_deposit_received', 'sms_customer_deposit_received_enabled', 'sms.transactional.manage', false, 'The customer whose wallet was topped up', false),
            self::def('customer_deposit_paid_out', 'Wallet: money paid out', 'transactional', true, false, 'customer_deposit_paid_out', 'sms_customer_deposit_paid_out_enabled', 'sms.transactional.manage', false, 'The customer whose wallet money was paid back to them', false),
            self::def('customer_deposit_on_hold', 'Wallet on hold, or active again', 'transactional', true, false, 'customer_deposit_on_hold', 'sms_customer_deposit_on_hold_enabled', 'sms.transactional.manage', false, 'The customer whose wallet was frozen or reactivated', false),
            // Owner, 2026-10-21: staff send a link the customer pays by card to put money in their wallet.
            self::def('customer_wallet_topup_link', 'Wallet: top-up link', 'transactional', true, false, 'customer_wallet_topup_link', 'sms_customer_wallet_topup_link_enabled', 'sms.transactional.manage', false, 'The customer the link is sent to', true),
            // Phase 4 (owner, 2026-10-21): the family wallet.
            self::def('customer_wallet_shared', 'Wallet: shared with you', 'transactional', true, false, 'customer_wallet_shared', 'sms_customer_wallet_shared_enabled', 'sms.transactional.manage', false, 'The customer another customer shared their wallet with', false),
            self::def('customer_wallet_member_spend', 'Wallet: a family member paid from it', 'transactional', true, false, 'customer_wallet_member_spend', 'sms_customer_wallet_member_spend_enabled', 'sms.transactional.manage', false, 'The wallet\'s owner, when someone they share it with pays from it', false),

            // Staff
            self::def('staff_low_stock_menu', 'Staff: menu item low stock', 'staff', true, false, null, 'staff_sms_low_stock_enabled', 'sms.transactional.manage', false, 'Owners & managers', false),
            self::def('staff_schedule_assigned', 'Staff: shift assigned', 'staff', true, false, 'schedule_assigned', 'staff_sms_schedule_assigned_enabled', 'sms.transactional.manage', false, 'The rostered staff member', false),
            self::def('staff_notification', 'Staff: other order alerts', 'staff', true, false, null, 'staff_sms_other_enabled', 'sms.transactional.manage', false, 'Assigned / on-shift staff (or fallback)', false),
            // "Send a test to me" on a campaign: the exact text, opt-out line
            // included, to the signed-in staff member. Staff category, so it
            // never counts against a customer's marketing cap.
            self::def('staff_campaign_test', 'Campaign test to staff', 'staff', true, false, null, 'sms_marketing_campaigns_enabled', 'sms.campaigns.send', false, 'The signed-in staff member', true),
            // SMS audit, 2026-10-03: "Send me a test" on any Control Center row. Always on so the
            // owner can prove a phone receives texts at all; only the kill switch stops it.
            self::def(self::SETTINGS_TEST_TYPE, 'Test message from Admin → Notifications', 'staff', true, false, null, null, 'sms.settings.manage', true, 'The signed-in staff member', true),

            // Owner alerts — recipients are chosen on their row in Admin →
            // Notifications (owners & managers, owner only, business phone,
            // named staff, or typed numbers). The older second switches on
            // Settings, Purchasing, Signage, the Social Hub and the Complaint
            // box were folded into the row on 2026-10-10: one switch per channel.
            self::def('owner_stock_reorder', 'Owner: stock at reorder point', 'staff', true, false, null, 'sms_owner_stock_reorder_enabled', null, false, 'Owners & managers', false),
            self::def('owner_stock_expiry', 'Owner: stock expiring', 'staff', true, false, null, 'sms_owner_stock_expiry_enabled', null, false, 'Owners & managers', false),
            // Labels, 2026-10-12: packs stickered with an expiry that is near (labels:check-expiring).
            self::def('owner_labels_expiry', 'Owner: printed stock expiring', 'staff', true, false, null, 'sms_owner_labels_expiry_enabled', null, false, 'Owners & managers', false),
            self::def('owner_poster_stale', 'Owner: poster out of date', 'staff', true, false, null, 'sms_owner_poster_stale_enabled', null, false, 'Owners & managers', false),
            self::def('owner_poster_ending', 'Owner: poster should come down', 'staff', true, false, null, 'sms_owner_poster_ending_enabled', null, false, 'Owners & managers', false),
            self::def('owner_poster_proof', 'Owner: poster waiting for approval', 'staff', true, false, null, 'sms_owner_poster_proof_enabled', null, false, 'Owners & managers', false),
            // Labels, 2026-10-13 (round 13): a label roll counted down to its warning level (LabelRolls::consume, RollStockAlert).
            self::def('owner_labels_roll_low', 'Owner: label roll running low', 'staff', true, false, null, 'sms_owner_labels_roll_low_enabled', null, false, 'Owners & managers', false),
            // iruali import plan, feature 17 (2026-10-17): errors counted in error_events (ErrorTracker, errors:digest).
            self::def('owner_error_digest', 'Owner: daily error report', 'staff', true, false, null, 'sms_owner_error_digest_enabled', null, false, 'Owner phone(s)', false),
            self::def('owner_payment_error', 'Owner: payment error', 'staff', true, false, null, 'sms_owner_payment_error_enabled', null, false, 'Owner phone(s)', false),
            self::def('owner_restore_drill', 'Owner: backup restore drill', 'staff', true, false, null, 'sms_owner_restore_drill_enabled', null, false, 'Owner phone(s)', false),
            // Review of the code audit, 2026-10-19: a customer asked for their data to be erased (CustomerErasureRequestController).
            self::def('owner_erasure_request', 'Owner: customer asked to be erased', 'staff', true, false, null, 'sms_owner_erasure_request_enabled', null, false, 'Owner phone(s)', false),
            self::def('owner_deploy_rollback', 'Owner: deploy failed its smoke test', 'staff', true, false, null, 'sms_owner_deploy_rollback_enabled', null, false, 'Owner phone(s)', false),
            self::def('owner_price_rise', 'Owner: supplier price rises', 'staff', true, false, null, 'sms_owner_price_rise_enabled', null, false, 'Owners & managers', false),
            self::def('owner_delivery_delays', 'Owner: deliveries past ETA', 'staff', true, false, null, 'sms_owner_delivery_delays_enabled', null, false, 'Business phone', false),
            self::def('owner_device_approval', 'Owner: POS device waiting for approval', 'staff', true, false, null, 'sms_owner_device_approval_enabled', null, false, 'Business phone', false),
            self::def('owner_signage_devices', 'Owner: TV screen offline or stuck', 'staff', true, false, null, 'sms_owner_signage_devices_enabled', null, false, 'Business phone', false),
            self::def('owner_complaint_stale', 'Owner: complaints unread for days', 'staff', true, false, null, 'sms_owner_complaint_stale_enabled', null, false, 'Owners & managers', false),
            self::def('owner_complaint_digest', 'Owner: weekly complaint summary', 'staff', true, false, null, 'sms_owner_complaint_digest_enabled', null, false, 'Owners & managers', false),
            self::def('owner_social_channel', 'Owner: social channel failing or token expiring', 'staff', true, false, null, 'sms_owner_social_channel_enabled', null, false, 'Business phone', false),
            self::def('owner_social_approval', 'Owner: social post waiting for approval', 'staff', true, false, null, 'sms_owner_social_approval_enabled', null, false, 'Business phone', false),
            self::def('owner_social_comments', 'Owner: social comments that look like orders', 'staff', true, false, null, 'sms_owner_social_comments_enabled', null, false, 'Business phone', false),
            self::def('owner_social_digest', 'Owner: weekly social digest', 'staff', true, false, null, 'sms_owner_social_digest_enabled', null, false, 'Owners & managers', false),
        ];

        $defs = [];
        foreach ($rows as $row) {
            $defs[$row['key']] = $row;
        }

        return $defs;
    }

    /** @return SmsTypeDef|null */
    public static function get(string $key): ?array
    {
        return self::definitions()[$key] ?? null;
    }

    /**
     * Resolve a free-form SmsMessage.type to a registry entry.
     * Falls back to category-level rules for legacy callers (type: 'transactional').
     *
     * @return SmsTypeDef|null Null only when type is empty.
     */
    public static function resolve(string $type): ?array
    {
        $type = trim($type);
        if ($type === '') {
            return null;
        }

        $key = self::TYPE_ALIASES[$type] ?? $type;
        $exact = self::get($key);
        if ($exact !== null) {
            return $exact;
        }

        // Legacy category-level fallback (e.g. type: 'transactional')
        if (in_array($type, ['auth', 'transactional', 'marketing', 'staff', 'system'], true)) {
            Log::warning('SMS: legacy category type used — migrate caller to a registry key', ['type' => $type]);

            return self::categoryFallback($type);
        }

        Log::warning('SMS: unknown type — applying suppressible category fallback', ['type' => $type]);

        return self::categoryFallback('marketing', $type);
    }

    public static function isGlobalKillSwitchOn(): bool
    {
        return self::settingIsTruthy(SiteSetting::get(self::GLOBAL_KILL_SWITCH, 'false'), false);
    }

    /**
     * The channels a message can go by: SMS and email for everyone, Telegram
     * as well for staff and owner alerts, Telegram alone for the three
     * Telegram-only alerts. Each is a switch on the row in Admin.
     *
     * @param array<string, mixed> $entry
     * @return list<string>
     */
    public static function channels(array $entry): array
    {
        if (!empty($entry['channels']) && is_array($entry['channels'])) {
            return array_values($entry['channels']);
        }
        $staff = ($entry['category'] ?? '') === 'staff' || ($entry['key'] ?? '') === 'discount_approval_otp';

        return $staff ? self::CHANNELS : ['sms', 'email'];
    }

    /** Whether the SMS exists and is on; false for a Telegram-only alert. */
    public static function isTypeEnabled(array $entry): bool
    {
        if (!in_array('sms', self::channels($entry), true)) {
            return false;
        }
        if (!empty($entry['always_on'])) {
            return true;
        }

        $setting = $entry['enabled_setting'] ?? null;
        if ($setting === null || $setting === '') {
            return (bool) ($entry['default_enabled'] ?? true);
        }

        $defaultTruthy = (bool) ($entry['default_enabled'] ?? true);
        $raw = SiteSetting::get($setting, $defaultTruthy ? 'true' : 'false');

        return self::settingIsTruthy($raw, $defaultTruthy);
    }

    /**
     * Effective send_permission after Control Center overrides.
     * Returns null for system-initiated / no manual sending.
     */
    public static function effectiveSendPermission(array $entry): ?string
    {
        $key = (string) ($entry['key'] ?? '');
        if ($key === '') {
            return $entry['send_permission'] ?? null;
        }

        $override = SiteSetting::get(self::SEND_PERMISSION_SETTING_PREFIX . $key, null);
        if ($override === null || $override === '') {
            $perm = $entry['send_permission'] ?? null;

            return $perm !== null && $perm !== '' ? (string) $perm : null;
        }

        if ($override === self::SYSTEM_SEND_PERMISSION || $override === 'system') {
            return null;
        }

        return (string) $override;
    }

    public static function setSendPermissionOverride(string $typeKey, ?string $permissionSlug): void
    {
        $settingKey = self::SEND_PERMISSION_SETTING_PREFIX . $typeKey;
        if ($permissionSlug === null || $permissionSlug === '') {
            SiteSetting::set($settingKey, self::SYSTEM_SEND_PERMISSION);

            return;
        }

        SiteSetting::set($settingKey, $permissionSlug);
    }

    /**
     * Accepts legacy '1'/'0' (staff/marketing) and 'true'/'false' (customer SMS toggles).
     */
    /** Whether this type's email copy is on; on unless switched off. */
    public static function isEmailEnabled(string $typeKey): bool
    {
        return self::settingIsTruthy(SiteSetting::get(self::EMAIL_SETTING_PREFIX . $typeKey, '1'), true);
    }

    public static function setEmailEnabled(string $typeKey, bool $on): void
    {
        SiteSetting::set(self::EMAIL_SETTING_PREFIX . $typeKey, $on ? '1' : 'off');
        SiteSetting::bust();
    }

    /** Whether this staff alert goes to Telegram; on unless switched off. */
    public static function isTelegramEnabled(string $typeKey): bool
    {
        return self::settingIsTruthy(SiteSetting::get(self::telegramSettingKey($typeKey), '1'), true);
    }

    public static function setTelegramEnabled(string $typeKey, bool $on): void
    {
        SiteSetting::set(self::telegramSettingKey($typeKey), $on ? '1' : 'off');
        SiteSetting::bust();
    }

    /** The setting behind a row's Telegram switch (the Telegram-only alerts keep their old keys). */
    public static function telegramSettingKey(string $typeKey): string
    {
        return self::TELEGRAM_SETTING_ALIASES[$typeKey] ?? self::TELEGRAM_SETTING_PREFIX . $typeKey;
    }

    public static function settingIsTruthy(mixed $value, bool $default = true): bool
    {
        if ($value === null || $value === '') {
            return $default;
        }

        if (is_bool($value)) {
            return $value;
        }

        $normalized = strtolower(trim((string) $value));

        if (in_array($normalized, ['1', 'true', 'on', 'yes'], true)) {
            return true;
        }

        if (in_array($normalized, ['0', 'false', 'off', 'no'], true)) {
            return false;
        }

        return $default;
    }

    public static function isSuppressible(array $entry): bool
    {
        return (bool) ($entry['suppressible'] ?? true);
    }

    public static function shouldRedactBody(string $type): bool
    {
        $entry = self::resolve($type);
        if ($entry === null) {
            return $type === 'otp';
        }

        return ($entry['category'] ?? '') === 'auth'
            || str_starts_with($entry['key'], 'auth_')
            || $entry['key'] === 'discount_approval_otp'
            || $entry['key'] === 'customer_refund_otp';
    }

    /**
     * Sample merge-variable values for Control Center live preview.
     *
     * @return array<string, string>
     */
    public static function sampleVariables(string $typeKey): array
    {
        return match ($typeKey) {
            'auth_customer_otp', 'auth_staff_password_reset', 'discount_approval_otp', 'customer_refund_otp' => [
                'code' => '123456',
                'minutes' => '10',
                'brand' => 'Bake & Grill',
                'amount' => '25.00',
                'order_number' => '1042',
            ],
            'pos_send_bill', 'pos_send_pay_link', 'pos_fire_to_kitchen', 'pos_receipt_resend',
            'customer_payment_confirmed_pos', 'customer_payment_confirmed_online',
            'customer_completion_receipt', 'customer_order_preparing', 'customer_order_ready', 'customer_order_delivered',
            'customer_order_on_the_way' => [
                'greeting' => 'Hi Aisha!',
                'amount' => '128.50',
                'order_number' => '1042',
                'pay_url' => 'https://bakeandgrill.mv/pay/demo',
                'receipt_url' => 'https://bakeandgrill.mv/r/demo',
                'order_type' => 'delivery',
                'item_count' => '3',
                'total' => 'MVR 128.50',
                'customer_phone' => '7771234',
                'eta' => '25 min',
            ],
            'staff_new_order', 'staff_order_ready', 'staff_order_out_for_delivery', 'staff_no_staff_found', 'staff_new_customer' => [
                'order_type' => 'delivery',
                'order_number' => '1042',
                'item_count' => '3',
                'total' => 'MVR 128.50',
                'customer_phone' => '7771234',
                'customer_name' => 'Aisha',
            ],
            'giftcard_delivery' => [
                'sender' => 'From Ali',
                'amount' => 'MVR 100.00',
                'view_url' => 'https://bakeandgrill.mv/g/demo',
                'code' => 'GIFT-DEMO',
                'expires' => '31 Dec 2026',
                'note' => 'Happy birthday!',
            ],
            'owner_complaint_box_received', 'customer_complaint_box_acknowledged', 'customer_complaint_box_update' => [
                'reference' => 'CB-17',
                'category' => 'Staff behaviour',
                'staff' => ' about the cashier',
                'contact' => 'Customer left a number.',
                'message' => 'We have spoken to the staff member and it will not happen again. Thank you for telling us.',
            ],
            'service_restoration' => [
                'label' => 'Online Ordering',
                'url' => 'https://bakeandgrill.mv/order/menu',
                'service_key' => 'online_ordering',
                'incident_id' => '12',
            ],
            default => [
                'order_number' => '1042',
                'date' => 'Mon, 21 Apr',
                'start' => '09:00',
                'end' => '17:00',
                'reference' => 'EVT-DEMO',
                'view_url' => 'https://bakeandgrill.mv/order/events/mine/EVT-DEMO',
                'contact_name' => 'Aisha',
                'paid' => '500.00',
                'balance_bit' => '',
                'when' => 'Sat 2pm',
                'venue' => ' at Male\'',
                'code' => '123456',
                'minutes' => '10',
                'brand' => 'Bake & Grill',
                'receipt_url' => 'https://bakeandgrill.mv/r/demo',
            ],
        };
    }

    /**
     * @return SmsTypeDef
     */
    private static function categoryFallback(string $category, ?string $syntheticKey = null): array
    {
        $suppressible = !in_array($category, self::NON_SUPPRESSIBLE_CATEGORIES, true);

        return [
            'key' => $syntheticKey ?? $category,
            'label' => ucfirst($category) . ' (legacy)',
            'category' => $category,
            'default_enabled' => true,
            'suppressible' => $suppressible,
            'template_slug' => null,
            'enabled_setting' => null,
            'send_permission' => null,
            'always_on' => $category === 'auth',
            'recipients' => 'Legacy caller — recipient decided in code',
            'user_initiated' => false,
            'channels' => null,
        ];
    }

    /**
     * @return SmsTypeDef
     */
    private static function def(
        string $key,
        string $label,
        string $category,
        bool $defaultEnabled,
        bool $suppressible,
        ?string $templateSlug,
        ?string $enabledSetting,
        ?string $sendPermission,
        bool $alwaysOn,
        string $recipients,
        bool $userInitiated,
        ?array $channels = null,
    ): array {
        return [
            'key' => $key,
            'label' => $label,
            'category' => $category,
            'default_enabled' => $defaultEnabled,
            'suppressible' => $suppressible,
            'template_slug' => $templateSlug,
            'enabled_setting' => $enabledSetting,
            'send_permission' => $sendPermission,
            'always_on' => $alwaysOn,
            'recipients' => $recipients,
            'user_initiated' => $userInitiated,
            'channels' => $channels,
        ];
    }
}
