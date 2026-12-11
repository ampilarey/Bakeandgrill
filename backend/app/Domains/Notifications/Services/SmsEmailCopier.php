<?php

declare(strict_types=1);

namespace App\Domains\Notifications\Services;

use App\Domains\Customers\Support\MessageChoices;
use App\Domains\Customers\Support\NoPhone;
use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Support\AlertOnce;
use App\Domains\Notifications\Support\NotificationChannels;
use App\Domains\Notifications\Support\SmsDeliveryRules;
use App\Domains\Notifications\Support\SmsTypeRegistry;
use App\Mail\SmsCopyMail;
use App\Models\Customer;
use App\Models\SmsLog;
use App\Models\User;
use App\Support\DeferAfterResponse;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Throwable;

/**
 * An email copy of every text (owner, 2026-10-06: "not customers only.
 * Admin and all staffs too receive email in all the scenarios").
 *
 * Called by SmsService once a text has passed every rule (type switched on,
 * opt-outs, marketing cap, quiet hours), so the email follows the same
 * rules as the SMS. The copy goes to the address saved for that person:
 * the staff account for a staff or owner alert, the customer account
 * otherwise. One copy per log row however often the SMS is retried.
 *
 * Whether a message goes by email is its row's Email switch in Admin →
 * Notifications and nothing else (re-audit, 2026-10-10: the three "email
 * copies" switches for customers, staff and promotions are gone). The
 * hourly cap stays, to protect the mail server.
 */
class SmsEmailCopier
{
    /**
     * Types that already send their own, fuller email to the same person;
     * a copy of the text would be a second email about the same thing. Their
     * row's Email switch is the switch for that email instead.
     */
    public const HAS_OWN_EMAIL = [
        'auth_customer_otp',            // CustomerOtpService emails the same code
        'customer_order_confirmed',     // OrderConfirmationMail
        'customer_payment_confirmed_online', // OrderConfirmationMail on payment
        'giftcard_delivery',            // GiftCardMail to the recipient
        'catering_request_received',    // EventRequestReceivedMail
        'catering_quote_customer',      // EventQuoteSentMail
        'catering_confirmed_customer',  // EventConfirmedMail
        'customer_payment_confirmed_pos', // OrderConfirmationMail from PaymentConfirmationNotifier
        'customer_credit_charged',      // the same OrderConfirmationMail, with the account lines, on a credit sale
        'catering_lifecycle_customer',  // CateringLifecycleNotifier mails the event contact
        'catering_reminder_customer',   // CateringLifecycleNotifier mails the event contact
    ];

    private const RATE_KEY = 'sms-email-copy:hour';

    /**
     * Whether this type sends an email copy at all: not one with its own
     * email, and its row's Email switch on. Callers whose own SMS switch is
     * off use it to decide whether to send the message "email only" or not
     * at all.
     */
    public static function wanted(string $type): bool
    {
        return !in_array($type, self::HAS_OWN_EMAIL, true) && SmsTypeRegistry::isEmailEnabled($type);
    }

    /** Whether a copy of this type to this person could go: wanted, and an address is known. */
    public function canEmail(string $type, ?int $customerId, string $phone): bool
    {
        if (!self::wanted($type)) {
            return false;
        }
        $entry = SmsTypeRegistry::resolve($type);

        return $this->recipient(new SmsMessage(to: $phone, message: '', type: $type, customerId: $customerId), $phone, ($entry['category'] ?? '') === 'staff') !== null;
    }

    /**
     * @param array<string, mixed>|null $registryEntry
     * @param bool $smsSent false when the SMS itself was switched off and this email goes alone
     * @param User|null $staff the staff member a staff alert is for (SmsService
     *                         resolves it); their channels decide whether email is one
     * @return bool whether an email was sent on its way
     */
    public function copy(SmsMessage $sms, string $normalizedPhone, SmsLog $log, ?array $registryEntry, bool $smsSent = true, ?User $staff = null): bool
    {
        try {
            if (!self::wanted($sms->type)) {
                return false;
            }

            $category = (string) ($registryEntry['category'] ?? $sms->type);
            $marketing = $category === 'marketing';
            $staffAlert = $category === 'staff';

            // A staff alert for a known person: Admin's channels for them
            // decide (2026-10-07), and it goes to their own address.
            if ($staff !== null) {
                $email = $this->clean($staff->email);
                if ($email === null || !NotificationChannels::allows($staff, NotificationChannels::EMAIL)) {
                    return false;
                }
                $person = [$email, 'staff', null];
            } else {
                $person = $this->recipient($sms, $normalizedPhone, $staffAlert);
            }
            if ($person === null) {
                return false;
            }
            [$email, $audience, $customerId] = $person;

            // The customer's own choice for this kind of message by email
            // (Account → Messages; iruali import plan, feature 5).
            if ($audience === 'customer') {
                $kind = MessageChoices::kindOf($sms->type);
                if ($kind !== null && !MessageChoices::allows($customerId !== null ? Customer::find($customerId) : null, $kind, MessageChoices::EMAIL)) {
                    return false;
                }
            }

            // A staff member is never sent "promotions": a scheduled message
            // to a staff contact (shift reminder) counts as a staff alert.
            $marketing = $marketing && $audience === 'customer';

            return $this->dispatch($email, $marketing ? 'marketing' : $audience, $customerId, $sms, $normalizedPhone, $log, $registryEntry, $smsSent, $marketing);
        } catch (Throwable $e) {
            // Never let the email copy affect the SMS.
            Log::warning('sms email copy: skipped after an error', ['type' => $sms->type, 'error' => $e->getMessage()]);

            return false;
        }
    }

    /**
     * An address typed on an alert's row (AlertAudience "emails"): not a
     * person with an account, so no channels to check. The message goes by
     * email when the row's Email switch is on.
     *
     * @param array<string, mixed>|null $registryEntry
     */
    public function sendTo(SmsMessage $sms, string $email, SmsLog $log, ?array $registryEntry): bool
    {
        try {
            $email = $this->clean($email);
            if ($email === null || !SmsTypeRegistry::isEmailEnabled($sms->type)) {
                return false;
            }

            return $this->dispatch($email, 'staff', null, $sms, $email, $log, $registryEntry, smsSent: false, marketing: false);
        } catch (Throwable $e) {
            Log::warning('sms email: typed address skipped after an error', ['type' => $sms->type, 'error' => $e->getMessage()]);

            return false;
        }
    }

    /**
     * Once per log row, within the hourly cap, after the response.
     *
     * @param array<string, mixed>|null $registryEntry
     */
    private function dispatch(string $email, string $audience, ?int $customerId, SmsMessage $sms, string $shownAs, SmsLog $log, ?array $registryEntry, bool $smsSent, bool $marketing): bool
    {
        // One copy per log row: a retried or released SMS reuses its row.
        if (!Cache::add('sms-email-copy:log:' . $log->id, 1, now()->addDays(2))) {
            return true;
        }

        // One email per address for one alert, however many of its addresses
        // lead to the same person (owner, 2026-10-10). Already on its way.
        if (!app(AlertOnce::class)->claim(AlertOnce::EMAIL, $sms, strtolower($email))) {
            return true;
        }

        if (!$this->withinHourlyCap((int) SmsDeliveryRules::all()['email_copy_hourly_cap'], $marketing)) {
            Log::info('sms email copy: hourly cap reached, skipped', ['type' => $sms->type, 'log_id' => $log->id]);
            app(AlertOnce::class)->settle(AlertOnce::EMAIL, $sms, strtolower($email), AlertOnce::FAILED);

            return false;
        }

        $mail = new SmsCopyMail(
            message: $sms->message,
            type: $sms->type,
            label: (string) ($registryEntry['label'] ?? ''),
            audience: $audience,
            phone: $shownAs,
            customerId: $customerId,
            smsSent: $smsSent,
        );

        // After the response (or the job), so a slow mail server never
        // holds up a checkout, a till or a campaign batch.
        DeferAfterResponse::run(function () use ($email, $mail, $log): void {
            try {
                Mail::to($email)->send($mail);
            } catch (Throwable $e) {
                Log::warning('sms email copy: send failed', ['log_id' => $log->id, 'error' => $e->getMessage()]);
            }
        }, 'sms-email-copy', always: true);

        return true;
    }

    /**
     * [email, 'staff'|'customer', customerId] for the person behind this
     * text, or null when nobody with an email is known.
     *
     * @return array{0: string, 1: string, 2: int|null}|null
     */
    private function recipient(SmsMessage $sms, string $normalizedPhone, bool $staffAlert): ?array
    {
        if ($sms->customerId !== null) {
            $email = $this->clean(Customer::whereKey($sms->customerId)->value('email'));
            if ($email !== null) {
                return [$email, 'customer', $sms->customerId];
            }
        }

        // A customer with no phone is addressed by their stand-in: their email is all there is.
        if (NoPhone::is($normalizedPhone)) {
            $c = Customer::query()->where('phone', $normalizedPhone)->first();
            $email = $c !== null ? $this->clean($c->email) : null;

            return $email !== null ? [$email, 'customer', (int) $c->id] : null;
        }

        $local = substr(preg_replace('/\D/', '', $normalizedPhone) ?? '', -7);
        if (strlen($local) !== 7) {
            return null;
        }
        $forms = ['+960' . $local, '960' . $local, $local, '+960 ' . $local];

        $staff = fn (): ?array => ($u = User::query()->whereIn('phone', $forms)->where('is_active', true)->whereNotNull('email')->first())
            && ($e = $this->clean($u->email)) !== null ? [$e, 'staff', null] : null;
        $customer = fn (): ?array => ($c = Customer::query()->whereIn('phone', $forms)->whereNotNull('email')->first())
            && ($e = $this->clean($c->email)) !== null ? [$e, 'customer', $c->id] : null;

        // A staff alert goes to the staff account first; anything else to
        // the customer first (a cashier can also be a customer).
        return $staffAlert ? ($staff() ?? $customer()) : ($customer() ?? $staff());
    }

    private function withinHourlyCap(int $cap, bool $marketing): bool
    {
        if ($cap <= 0) {
            return true;
        }
        // Marketing may use half the hour's budget, so a campaign can never
        // crowd out order, payment and staff emails.
        $limit = $marketing ? max(1, intdiv($cap, 2)) : $cap;
        if (RateLimiter::attempts(self::RATE_KEY) >= $limit) {
            return false;
        }
        RateLimiter::hit(self::RATE_KEY, 3600);

        return true;
    }

    private function clean(mixed $email): ?string
    {
        $email = is_string($email) ? trim($email) : '';

        return $email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL) ? $email : null;
    }
}
