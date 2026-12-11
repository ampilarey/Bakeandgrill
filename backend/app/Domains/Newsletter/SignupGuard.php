<?php

declare(strict_types=1);

namespace App\Domains\Newsletter;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Crypt;
use Throwable;

/**
 * Keeps bots out of the website's newsletter box (owner, 2026-12-11: 44 strangers'
 * addresses typed in one day, each sent a confirm email, one refused by Gmail).
 *
 * The page carries a stamp (the time it was drawn, encrypted). The page's own script
 * copies it, turned round, into a second box once a person touches the email box.
 * A sign-up passes only when both came back, the stamp is at least a few seconds
 * and at most a day old, and it has not been used before. A sign-up that fails is
 * dropped without a word: the sender sees the usual answer and no email goes.
 */
final class SignupGuard
{
    public const MIN_SECONDS = 3;

    public const MAX_SECONDS = 86400;

    public static function stamp(): string
    {
        return Crypt::encryptString((string) now()->timestamp);
    }

    public static function proofFor(string $stamp): string
    {
        return strrev($stamp);
    }

    public static function passes(Request $request): bool
    {
        $stamp = (string) $request->input('nl_k', '');
        $proof = (string) $request->input('nl_p', '');
        if ($stamp === '' || strlen($stamp) > 600 || !hash_equals(self::proofFor($stamp), $proof)) {
            return false;
        }
        try {
            $drawn = (int) Crypt::decryptString($stamp);
        } catch (Throwable) {
            return false;
        }
        $age = now()->timestamp - $drawn;
        if ($age < self::MIN_SECONDS || $age > self::MAX_SECONDS) {
            return false;
        }

        return Cache::add('newsletter-stamp:' . sha1($stamp), 1, self::MAX_SECONDS);
    }
}
