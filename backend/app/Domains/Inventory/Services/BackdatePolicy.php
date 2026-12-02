<?php

declare(strict_types=1);

namespace App\Domains\Inventory\Services;

use App\Models\SiteSetting;

/**
 * How far back a purchase may be dated, and the fact that it may never be
 * dated forward.
 *
 * Backdating, 2026-09-04. A purchase order took `purchase_date` as
 * `required|date` with no bounds at all, so a typo in the year was accepted
 * silently and filed the delivery in 2027 — where no report would ever look
 * for it. The buying list had the opposite problem: it stamped `now()` and
 * offered no way to say otherwise, so a shop run entered on Monday for
 * Saturday's shopping was simply wrong.
 *
 * One window governs both, so the two doors cannot disagree about what counts
 * as a plausible date.
 *
 * No limit unless the owner sets one (owner, 2026-12-02: "Remove 90 days limit", of a
 * year-old bill the staff bot refused). The 90 days this started with are gone: an old
 * bill is a real thing to enter, and the card and the form show its date to be checked.
 * A purchase is still never dated forward.
 */
final class BackdatePolicy
{
    /** No limit, until Purchasing → Settings sets one. */
    public const DEFAULT_MAX_DAYS = null;

    /** A date this many days back is pointed out to be checked, most often a year read wrong. */
    public const OLD_AFTER_DAYS = 60;

    public const SETTING_KEY = 'purchase_backdate_max_days';

    /** How many days back a purchase may be dated: null is no limit, 0 today only. */
    public static function maxDays(): ?int
    {
        $raw = SiteSetting::get(self::SETTING_KEY, '');
        if ($raw === null || trim((string) $raw) === '' || !is_numeric($raw)) {
            return self::DEFAULT_MAX_DAYS;
        }
        $days = (int) $raw;

        return $days < 0 || $days > 3650 ? self::DEFAULT_MAX_DAYS : $days;
    }

    /** The oldest date that may be entered, as YYYY-MM-DD, or null when there is no limit. */
    public static function earliestDate(): ?string
    {
        $days = self::maxDays();

        return $days === null ? null : now()->subDays($days)->toDateString();
    }

    /**
     * Validation rules for a field holding the day a purchase happened.
     *
     * `before_or_equal:today` is the half that matters most — a future-dated
     * purchase is always a mistake, and it hides the stock from every report
     * until the date arrives.
     *
     * @return array<int, string>
     */
    public static function rules(bool $required = true): array
    {
        $earliest = self::earliestDate();

        return array_values(array_filter([
            $required ? 'required' : 'nullable',
            'date',
            $earliest !== null ? 'after_or_equal:' . $earliest : null,
            'before_or_equal:' . now()->toDateString(),
        ]));
    }

    /** Wording the admin and POS both show when the date is refused. */
    public static function messages(string $field): array
    {
        $days = self::maxDays();

        return [
            "{$field}.before_or_equal" => 'A purchase cannot be dated in the future.',
            "{$field}.after_or_equal" => $days === 0
                ? 'A purchase must be dated today.'
                : "A purchase cannot be dated more than {$days} days back.",
        ];
    }
}
