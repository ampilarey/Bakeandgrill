<?php

declare(strict_types=1);

namespace App\Support;

/**
 * More time for a request that waits on an outside service (reading a bill, the assistant).
 *
 * Not while tests run (audit, 2026-12-03): the limit is for the whole PHP process, so a test
 * that reached one of these calls set a clock that stopped the rest of the suite part way.
 */
final class TimeLimit
{
    public static function allow(int $seconds): void
    {
        if (app()->runningUnitTests()) {
            return;
        }
        @set_time_limit($seconds);
    }
}
