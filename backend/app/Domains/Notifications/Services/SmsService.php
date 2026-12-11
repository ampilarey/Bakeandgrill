<?php

declare(strict_types=1);

namespace App\Domains\Notifications\Services;

use App\Domains\Customers\Support\MessageChoices;
use App\Domains\Customers\Support\NoPhone;
use App\Domains\Notifications\Contracts\SmsProviderInterface;
use App\Domains\Notifications\DTOs\SmsMessage;
use App\Domains\Notifications\Support\AlertAudience;
use App\Domains\Notifications\Support\NotificationChannels;
use App\Domains\Notifications\Support\SmsBudgetGate;
use App\Domains\Notifications\Support\SmsDeliveryRules;
use App\Domains\Notifications\Support\SmsTypeRegistry;
use App\Domains\Permissions\Services\PermissionService;
use App\Domains\Telegram\Services\TelegramAlertCopier;
use App\Models\Customer;
use App\Models\SiteSetting;
use App\Models\SmsLog;
use App\Models\User;
use App\Rules\MaldivesPhone;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Log;

/**
 * Core SMS sending service.
 *
 * - Delegates transport to SmsProviderInterface (default: DhiraaguSmsProvider).
 * - Logs EVERY send attempt to sms_logs (OTP, promo, campaign, transactional).
 * - Phone normalisation: accepts 7654321, 9607654321, +9607654321.
 * - Central gate (authoritative): global kill switch → per-type enabled → opt-out.
 */
class SmsService
{
    public function __construct(
        private readonly SmsProviderInterface $provider,
        private readonly PermissionService $permissions,
    ) {}

    public function send(SmsMessage $sms): SmsLog
    {
        $registryEntry = SmsTypeRegistry::resolve($sms->type);
        // Every marketing text ends with the unsubscribe link (SMS audit, 2026-09-24).
        if ($registryEntry !== null) {
            $withLine = SmsDeliveryRules::withOptOutLine($sms->message, $registryEntry);
            if ($withLine !== $sms->message) {
                $sms = new SmsMessage($sms->to, $withLine, $sms->type, $sms->customerId, $sms->campaignId, $sms->referenceType, $sms->referenceId, $sms->idempotencyKey, $sms->actingUserId, $sms->emailOnly);
            }
        }
        $estimate = $this->estimate($sms->message);

        // Staff and owner alerts go to people, by the channels Admin chose
        // for them (owner, 2026-10-07: "admin decides in which channel
        // notifications goes to a specific role or person"). "user:{id}" is
        // a staff member with no phone: email and Telegram only.
        $staff = $this->staffFor($sms, $registryEntry);
        $phoneless = NotificationChannels::isToken($sms->to);
        if ($phoneless && $staff === null) {
            return $this->rowWithStatus($sms, substr($sms->to, 0, 20), $estimate, 'failed', 'Staff member not found or switched off.');
        }
        // "email:{address}": an address typed on the alert's row (AlertAudience).
        // Nobody to text, so it goes by email alone, when the row's Email is on.
        $typedEmail = AlertAudience::isEmailAddress($sms->to);

        try {
            // A customer with no phone (NoPhone): nobody to text; the email still goes.
            $noPhone = NoPhone::is($sms->to);
            $normalized = $phoneless || $typedEmail || $noPhone ? substr($sms->to, 0, 64) : $this->normalizePhone($sms->to);
        } catch (\InvalidArgumentException $e) {
            return SmsLog::create([
                'message' => $this->messageForLog($sms),
                'to' => substr((string) $sms->to, 0, 32),
                'type' => $sms->type,
                'status' => 'failed',
                'encoding' => $estimate['encoding'],
                'segments' => $estimate['segments'],
                'cost_estimate_mvr' => 0,
                'provider' => 'dhiraagu',
                'customer_id' => $sms->customerId,
                'campaign_id' => $sms->campaignId,
                'reference_type' => $sms->referenceType,
                'reference_id' => $sms->referenceId,
                'idempotency_key' => $sms->idempotencyKey,
                'error_message' => 'Invalid Maldivian phone number.',
            ]);
        }

        // Early exits that write a log row must still honour idempotency so
        // re-dispatches with the same key do not violate the unique index.
        $existing = $sms->idempotencyKey
            ? SmsLog::where('idempotency_key', $sms->idempotencyKey)
                ->where('created_at', '>=', now()->subDay())
                ->orderByDesc('id')
                ->first()
            : null;

        if ($existing !== null && in_array($existing->status, ['sent', 'disabled', 'suppressed'], true)) {
            return $existing;
        }

        // 3 (checked first). User-initiated send_permission — a refusal here
        //    stops the email as well: it is about who may send, not cost.
        $permissionReason = $this->permissionRefusal($sms, $registryEntry);
        if ($permissionReason !== null) {
            if ($existing !== null) {
                $existing->update(['status' => 'disabled', 'error_message' => $permissionReason, 'message' => $this->messageForLog($sms), 'to' => $normalized]);

                return $existing->fresh();
            }

            return $this->disabledLog($sms, $normalized, $estimate, $permissionReason);
        }

        if ($typedEmail) {
            return $this->emailAddressOnly($sms, $normalized, $estimate, $existing, $registryEntry);
        }

        if ($noPhone) {
            return $this->smsOffEmailOn($sms, $normalized, $estimate, $existing, $registryEntry, self::NO_PHONE_NOTE);
        }

        // The SMS switches below exist to save SMS money, so each stops only
        // the text: the email still goes (owner, 2026-10-06).
        // 0. The caller's own switch has this SMS off.
        if ($sms->emailOnly) {
            return $this->smsOffEmailOn($sms, $normalized, $estimate, $existing, $registryEntry, 'SMS switched off for this message; sent by email only.', $staff);
        }

        // 1. Global kill switch — blocks ALL texts including OTP.
        if (SmsTypeRegistry::isGlobalKillSwitchOn()) {
            return $this->smsOffEmailOn($sms, $normalized, $estimate, $existing, $registryEntry, 'All SMS halted by admin master switch.', $staff);
        }

        // 2. Per-type enabled (always_on types ignore their toggle).
        if ($registryEntry !== null && !SmsTypeRegistry::isTypeEnabled($registryEntry)) {
            return $this->smsOffEmailOn($sms, $normalized, $estimate, $existing, $registryEntry, 'SMS switched off for this message in Admin → Notifications.', $staff);
        }

        // 4. Spend ceilings — never block always_on auth types.
        $alwaysOn = (bool) ($registryEntry['always_on'] ?? false);
        $budgetReason = SmsBudgetGate::blockReason($estimate, $sms->campaignId, $alwaysOn);
        if ($budgetReason !== null) {
            return $this->smsOffEmailOn($sms, $normalized, $estimate, $existing, $registryEntry, $budgetReason, $staff);
        }

        // 5. Marketing-class messages: honour customer opt-out via registry suppressible flag.
        $suppressible = $registryEntry === null
            ? true
            : SmsTypeRegistry::isSuppressible($registryEntry);

        if ($suppressible) {
            $optedOut = $this->isOptedOut($normalized, $sms->customerId);
            if ($optedOut) {
                if ($existing !== null) {
                    $existing->update([
                        'status' => 'suppressed',
                        'error_message' => 'Recipient opted out of marketing SMS.',
                        'message' => $this->messageForLog($sms),
                        'to' => $normalized,
                    ]);

                    return $existing->fresh();
                }

                return SmsLog::create([
                    'message' => $this->messageForLog($sms),
                    'to' => $normalized,
                    'type' => $sms->type,
                    'status' => 'suppressed',
                    'encoding' => $estimate['encoding'],
                    'segments' => $estimate['segments'],
                    'cost_estimate_mvr' => 0,
                    'provider' => 'dhiraagu',
                    'customer_id' => $sms->customerId,
                    'campaign_id' => $sms->campaignId,
                    'reference_type' => $sms->referenceType,
                    'reference_id' => $sms->referenceId,
                    'idempotency_key' => $sms->idempotencyKey,
                    'error_message' => 'Recipient opted out of marketing SMS.',
                ]);
            }
        }

        // 5b. The customer's own choice for order and delivery updates
        //     (Account → Messages; iruali import plan, feature 5). Offers are
        //     the opt-out above; sign-in codes are never stopped.
        $kind = MessageChoices::kindOf($sms->type);
        if (in_array($kind, [MessageChoices::ORDERS, MessageChoices::DELIVERY], true)) {
            $choosing = $sms->customerId !== null ? Customer::find($sms->customerId) : Customer::where('phone', $normalized)->first();
            if (!MessageChoices::allows($choosing, $kind, MessageChoices::SMS)) {
                $reason = 'The customer chose no SMS for ' . ($kind === MessageChoices::ORDERS ? 'order' : 'delivery') . ' updates.';
                if ($existing !== null) {
                    $existing->update(['status' => 'suppressed', 'error_message' => $reason, 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => 0]);
                    $log = $existing->fresh();
                } else {
                    $log = $this->rowWithStatus($sms, $normalized, $estimate, 'suppressed', $reason);
                }
                // Their email may still be wanted for this kind.
                app(SmsEmailCopier::class)->copy($sms, $normalized, $log, $registryEntry, smsSent: false);

                return $log;
            }
        }

        // 6. Marketing cap: one number, N marketing texts a day, whatever sends them.
        if ($registryEntry !== null) {
            $capReason = SmsDeliveryRules::marketingCapReason($normalized, $registryEntry);
            if ($capReason !== null && !($existing !== null && $existing->status === 'deferred')) {
                if ($existing !== null) {
                    $existing->update(['status' => 'suppressed', 'error_message' => $capReason, 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => 0]);

                    return $existing->fresh();
                }

                return $this->rowWithStatus($sms, $normalized, $estimate, 'suppressed', $capReason);
            }
        }

        // 7. Quiet hours: hold marketing (and, if chosen, owner alerts) until
        //    the window ends; sms:release-deferred sends them then.
        if ($registryEntry !== null && SmsDeliveryRules::heldInQuietHours($registryEntry) && SmsDeliveryRules::inQuietHours()) {
            $reason = 'Quiet hours: will send at ' . SmsDeliveryRules::quietHoursEndAt()->format('H:i') . '.';
            if ($existing !== null) {
                $existing->update(['status' => 'deferred', 'error_message' => $reason, 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => $estimate['cost_mvr']]);

                return $existing->fresh();
            }

            return $this->rowWithStatus($sms, $normalized, $estimate, 'deferred', $reason, $estimate['cost_mvr']);
        }

        // Only treat a carrier-confirmed send as final — allow retries after failed/demo/queued.
        if ($existing !== null && $existing->status === 'sent') {
            Log::info('SMS: Duplicate send prevented (already sent)', ['key' => $sms->idempotencyKey]);

            return $existing;
        }

        // A person whose channels leave SMS out (or who has no phone): email
        // and Telegram now, and the SMS only when neither reached them.
        $smsFallback = false;
        if ($staff !== null && ($phoneless || !NotificationChannels::allows($staff, NotificationChannels::SMS))) {
            [$otherLog, $done] = $this->sendByOtherChannels($sms, $normalized, $estimate, $existing, $registryEntry, $staff, $phoneless);
            if ($done) {
                return $otherLog;
            }
            $existing = $otherLog;
            $smsFallback = true;
        }

        if ($existing !== null) {
            $log = $this->refreshSmsLogForRetry($existing, $sms, $normalized, $estimate);
        } else {
            try {
                $log = SmsLog::create([
                    'message' => $this->messageForLog($sms),
                    'to' => $normalized,
                    'type' => $sms->type,
                    'status' => 'queued',
                    'encoding' => $estimate['encoding'],
                    'segments' => $estimate['segments'],
                    'cost_estimate_mvr' => $estimate['cost_mvr'],
                    'provider' => 'dhiraagu',
                    'customer_id' => $sms->customerId,
                    'campaign_id' => $sms->campaignId,
                    'reference_type' => $sms->referenceType,
                    'reference_id' => $sms->referenceId,
                    'idempotency_key' => $sms->idempotencyKey,
                ]);
            } catch (QueryException $e) {
                // Unique idempotency_key is global, but the lookup above only
                // scans 24h. After orders:purge reuses numeric IDs, a stale row
                // from months ago can block inserts — recover by updating it.
                if (!$this->isDuplicateIdempotencyKey($e) || !$sms->idempotencyKey) {
                    throw $e;
                }

                $stale = SmsLog::where('idempotency_key', $sms->idempotencyKey)->first();
                if ($stale === null) {
                    throw $e;
                }

                if ($stale->status === 'sent'
                    && $stale->reference_type === $sms->referenceType
                    && $stale->reference_id === $sms->referenceId
                ) {
                    Log::info('SMS: Duplicate send prevented (legacy row already sent)', [
                        'key' => $sms->idempotencyKey,
                    ]);

                    return $stale;
                }

                $log = $this->refreshSmsLogForRetry($stale, $sms, $normalized, $estimate);
            }
        }

        // Same text by email to the person's saved address (owner, 2026-10-06),
        // and to their Telegram: here, after every rule above, so both obey
        // them too; sent after the response, they never affect the SMS. For
        // a staff member their channels decide (2026-10-07).
        app(SmsEmailCopier::class)->copy($sms, $normalized, $log, $registryEntry, staff: $staff);
        app(TelegramAlertCopier::class)->copy($sms, $normalized, $log, $registryEntry, $staff);

        [$success, $response, $error] = $this->provider->send($normalized, $sms->message);

        $status = $success ? 'sent' : ($response === 'demo' ? 'demo' : 'failed');

        $log->update([
            'status' => $status,
            'gateway_response' => is_array($response) ? $response : ['raw' => $response],
            'error_message' => $error ?? ($smsFallback ? self::SMS_FALLBACK_NOTE : null),
            'sent_at' => $success ? now() : null,
        ]);

        return $log->fresh();
    }

    /** Why the acting staff member may not send this type, or null. System sends (no actor) always may. */
    private function permissionRefusal(SmsMessage $sms, ?array $registryEntry): ?string
    {
        if ($sms->actingUserId === null || $registryEntry === null) {
            return null;
        }
        $perm = SmsTypeRegistry::effectiveSendPermission($registryEntry);
        if ($perm === null || $perm === '') {
            return null;
        }
        $actor = User::query()->find($sms->actingUserId);

        return ($actor === null || !$this->permissions->hasPermission($actor, $perm))
            ? 'Acting user lacks send permission: ' . $perm
            : null;
    }

    /**
     * The SMS is off (kill switch, type switch, spend ceiling, or the
     * caller's own switch): log it as disabled, and send the email copy
     * if that type's email is on. A promotion still respects the
     * customer's opt-out and the daily marketing cap.
     *
     * @param array{encoding: string, segments: int, cost_mvr: float} $estimate
     * @param array<string, mixed>|null $registryEntry
     */
    private function smsOffEmailOn(SmsMessage $sms, string $normalized, array $estimate, ?SmsLog $existing, ?array $registryEntry, string $reason, ?User $staff = null): SmsLog
    {
        if ($existing !== null) {
            $existing->update(['status' => 'disabled', 'error_message' => $reason, 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => 0]);
            $log = $existing->fresh();
        } else {
            $log = $this->disabledLog($sms, $normalized, $estimate, $reason);
        }

        $suppressible = $registryEntry === null ? true : SmsTypeRegistry::isSuppressible($registryEntry);
        if ($suppressible && $this->isOptedOut($normalized, $sms->customerId)) {
            return $log;
        }
        if ($registryEntry !== null && SmsDeliveryRules::marketingCapReason($normalized, $registryEntry) !== null) {
            return $log;
        }
        app(SmsEmailCopier::class)->copy($sms, $normalized, $log, $registryEntry, smsSent: false, staff: $staff);
        app(TelegramAlertCopier::class)->copy($sms, $normalized, $log, $registryEntry, $staff);

        return $log;
    }

    public const NO_PHONE_NOTE = 'No phone on file for this customer, so no text was sent.';

    public const SMS_FALLBACK_NOTE = 'Email and Telegram did not reach them, so the SMS was sent.';

    /**
     * A typed email address on an alert's row: one log row, status
     * "suppressed" and "Sent by email instead of SMS." when it went, failed
     * when the row's Email switch is off or the address is not valid.
     *
     * @param array{encoding: string, segments: int, cost_mvr: float} $estimate
     * @param array<string, mixed>|null $registryEntry
     */
    private function emailAddressOnly(SmsMessage $sms, string $normalized, array $estimate, ?SmsLog $existing, ?array $registryEntry): SmsLog
    {
        if ($existing !== null) {
            $existing->update(['status' => 'suppressed', 'error_message' => 'Typed email address: no SMS.', 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => 0]);
            $log = $existing->fresh();
        } else {
            $log = $this->rowWithStatus($sms, $normalized, $estimate, 'suppressed', 'Typed email address: no SMS.');
        }
        $sent = app(SmsEmailCopier::class)->sendTo($sms, AlertAudience::emailFrom($sms->to), $log, $registryEntry);
        $log->update($sent
            ? ['error_message' => SmsLog::SENT_BY_EMAIL]
            : ['status' => 'failed', 'error_message' => 'Not sent: the Email switch for this message is off, or the address is not valid.']);

        return $log->fresh();
    }

    /**
     * The staff member a staff alert is addressed to, or null (customers,
     * typed numbers, the shop's business phone: that number is the shop,
     * not a person, and its alerts reach owners on Telegram by their own
     * channels).
     *
     * @param array<string, mixed>|null $registryEntry
     */
    private function staffFor(SmsMessage $sms, ?array $registryEntry): ?User
    {
        if (!TelegramAlertCopier::isStaffAlert($registryEntry, $sms->type)) {
            return null;
        }
        if (!NotificationChannels::isToken($sms->to)) {
            $business = substr(preg_replace('/\D/', '', (string) SiteSetting::get('business_phone', '')) ?? '', -7);
            if (strlen($business) === 7 && $business === substr(preg_replace('/\D/', '', $sms->to) ?? '', -7)) {
                return null;
            }
        }

        return NotificationChannels::personFor($sms->to);
    }

    /**
     * Email and Telegram for a person whose channels leave SMS out. Returns
     * the log row and whether it is finished: false means nothing reached
     * them and they have a phone, so the caller sends the SMS on this row.
     *
     * @param array{encoding: string, segments: int, cost_mvr: float} $estimate
     * @param array<string, mixed>|null $registryEntry
     * @return array{0: SmsLog, 1: bool}
     */
    private function sendByOtherChannels(SmsMessage $sms, string $normalized, array $estimate, ?SmsLog $existing, ?array $registryEntry, User $staff, bool $phoneless): array
    {
        $why = $phoneless ? 'No phone on file.' : 'Admin\'s channels for this person leave SMS out.';
        if ($existing !== null) {
            $existing->update(['status' => 'suppressed', 'error_message' => $why, 'message' => $this->messageForLog($sms), 'to' => $normalized, 'cost_estimate_mvr' => 0]);
            $log = $existing->fresh();
        } else {
            $log = $this->rowWithStatus($sms, $normalized, $estimate, 'suppressed', $why);
        }

        $onTelegram = app(TelegramAlertCopier::class)->sendNow($sms, $normalized, $log, $registryEntry, $staff);
        $byEmail = app(SmsEmailCopier::class)->copy($sms, $normalized, $log, $registryEntry, smsSent: false, staff: $staff);
        if ($onTelegram || $byEmail) {
            $log->update(['error_message' => $onTelegram ? SmsLog::SENT_ON_TELEGRAM : SmsLog::SENT_BY_EMAIL]);

            return [$log->fresh(), true];
        }
        if ($phoneless) {
            $log->update(['status' => 'failed', 'error_message' => 'Could not reach ' . $staff->name . ': no phone, no email saved, and Telegram not linked (or switched off for them).']);

            return [$log->fresh(), true];
        }

        return [$log, false];
    }

    /** @param array{encoding: string, segments: int, cost_mvr: float} $estimate */
    private function refreshSmsLogForRetry(
        SmsLog $log,
        SmsMessage $sms,
        string $normalized,
        array $estimate,
    ): SmsLog {
        $log->update([
            'message' => $this->messageForLog($sms),
            'to' => $normalized,
            'type' => $sms->type,
            'status' => 'queued',
            'encoding' => $estimate['encoding'],
            'segments' => $estimate['segments'],
            'cost_estimate_mvr' => $estimate['cost_mvr'],
            'customer_id' => $sms->customerId,
            'campaign_id' => $sms->campaignId,
            'reference_type' => $sms->referenceType,
            'reference_id' => $sms->referenceId,
            'gateway_response' => null,
            'error_message' => null,
            'sent_at' => null,
        ]);

        return $log->fresh();
    }

    /** OTP / auth bodies must not be stored verbatim in sms_logs. */
    private function messageForLog(SmsMessage $sms): string
    {
        if (SmsTypeRegistry::shouldRedactBody($sms->type)) {
            return '[otp redacted]';
        }

        return self::maskSecretsForLog($sms->message);
    }

    /**
     * A gift card text carries the full code and a link that shows it, and
     * either one is money (security audit, 2026-10-01). The log and its CSV
     * export are open to anyone with SMS rights, so the log keeps the last
     * four characters and drops the link token. The customer's copy is
     * untouched.
     */
    public static function maskSecretsForLog(string $message): string
    {
        $message = preg_replace_callback(
            '/\b([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})\b/',
            static fn (array $m): string => '****-****-****-' . $m[4],
            $message,
        ) ?? $message;

        return preg_replace('#(/gift-cards/v/)[A-Za-z0-9]{16,}#', '$1[hidden]', $message) ?? $message;
    }

    /** @param array{encoding: string, segments: int, cost_mvr: float} $estimate */
    private function disabledLog(SmsMessage $sms, string $normalized, array $estimate, string $reason): SmsLog
    {
        return $this->rowWithStatus($sms, $normalized, $estimate, 'disabled', $reason);
    }

    /** @param array{encoding: string, segments: int, cost_mvr: float} $estimate */
    private function rowWithStatus(SmsMessage $sms, string $normalized, array $estimate, string $status, string $reason, float $cost = 0.0): SmsLog
    {
        return SmsLog::create([
            'message' => $this->messageForLog($sms),
            'to' => $normalized,
            'type' => $sms->type,
            'status' => $status,
            'encoding' => $estimate['encoding'],
            'segments' => $estimate['segments'],
            'cost_estimate_mvr' => $cost,
            'provider' => 'dhiraagu',
            'customer_id' => $sms->customerId,
            'campaign_id' => $sms->campaignId,
            'reference_type' => $sms->referenceType,
            'reference_id' => $sms->referenceId,
            'idempotency_key' => $sms->idempotencyKey,
            'error_message' => $reason,
        ]);
    }

    private function isDuplicateIdempotencyKey(QueryException $e): bool
    {
        $message = $e->getMessage();

        return str_contains($message, 'sms_logs_idempotency_key_unique')
            || (str_contains($message, 'Duplicate entry') && str_contains($message, 'idempotency_key'));
    }

    /**
     * Estimate encoding, segments, and cost for a message.
     */
    public function estimate(string $message): array
    {
        $encoding = $this->detectEncoding($message);
        $segments = $this->calculateSegments($message, $encoding);

        return [
            'encoding' => $encoding,
            'length' => mb_strlen($message),
            'segments' => $segments,
            'cost_mvr' => round($segments * 0.25, 2),
        ];
    }

    /**
     * Estimate cost and recipient count for a set of phone numbers.
     * Used for campaign preview before sending.
     */
    public function estimateBulk(string $message, int $recipientCount): array
    {
        $perMessage = $this->estimate($message);

        return [
            'per_message' => $perMessage,
            'recipient_count' => $recipientCount,
            'total_segments' => $perMessage['segments'] * $recipientCount,
            'total_cost_mvr' => round($perMessage['cost_mvr'] * $recipientCount, 2),
        ];
    }

    // ── Public helpers (used by callers for estimation/display) ──────────────

    public function normalizePhone(string $phone): string
    {
        return MaldivesPhone::normalize($phone);
    }

    public function isValidMaldivianNumber(string $normalized): bool
    {
        return (bool) preg_match('/^\+960[3679][0-9]{6}$/', $normalized);
    }

    /**
     * True when the recipient has opted out of marketing SMS. Prefers a
     * direct customer_id lookup (cheap, unambiguous); falls back to a
     * phone-number lookup so opt-out also works for guest-flow numbers
     * that haven't been linked to a Customer row yet.
     */
    private function isOptedOut(string $normalizedPhone, ?int $customerId): bool
    {
        if ($customerId !== null) {
            $customer = Customer::find($customerId);
            if ($customer && $customer->sms_opt_out) {
                return true;
            }
        }

        return Customer::where('phone', $normalizedPhone)
            ->where('sms_opt_out', true)
            ->exists();
    }

    // ── Private Helpers ───────────────────────────────────────────────────────

    /**
     * Returns 'gsm7' iff every character is representable in the GSM 03.38
     * 7-bit default alphabet (including its 14-char extension table).
     * Anything else — emoji, Thaana, CJK, accented Latin like ñ, ã — forces
     * UCS-2.
     *
     * Pre-fix this was `mb_strlen === strlen` which is wrong in both
     * directions: it flagged "Ñ" as Unicode (Ñ is gsm7) and accepted some
     * single-byte chars that aren't gsm7 at all.
     */
    private function detectEncoding(string $text): string
    {
        return $this->isAllGsm7($text) ? 'gsm7' : 'ucs2';
    }

    /**
     * Base GSM 03.38 alphabet (no extension). Loaded once per request
     * via a static method rather than a class constant — PHP 8 chokes
     * on `\x1B` escape sequences inside `const` ("Constant expression
     * contains invalid operations").
     */
    private static function gsm7Base(): string
    {
        static $s = null;
        if ($s === null) {
            $s = "@£\$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ" . chr(0x1B) . "ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
        }

        return $s;
    }

    /** GSM 03.38 extension table — each char costs 2 septets, not 1. */
    private static function gsm7Ext(): string
    {
        return '^{}\\[~]|€';
    }

    private function isAllGsm7(string $text): bool
    {
        $base = self::gsm7Base();
        $ext = self::gsm7Ext();
        $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        foreach ($chars as $c) {
            if (mb_strpos($base, $c) === false
                && mb_strpos($ext, $c) === false) {
                return false;
            }
        }

        return true;
    }

    /**
     * Septet length for a GSM-7 message — each extension-table char counts
     * as 2 septets per the 3GPP TS 23.038 spec.
     */
    private function gsm7Septets(string $text): int
    {
        $ext = self::gsm7Ext();
        $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $count = 0;
        foreach ($chars as $c) {
            $count += mb_strpos($ext, $c) !== false ? 2 : 1;
        }

        return $count;
    }

    private function calculateSegments(string $text, string $encoding): int
    {
        if ($encoding === 'gsm7') {
            $septets = $this->gsm7Septets($text);

            return $septets <= 160 ? 1 : (int) ceil($septets / 153);
        }

        $length = mb_strlen($text);

        return $length <= 70 ? 1 : (int) ceil($length / 67);
    }
}
