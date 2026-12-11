<?php

declare(strict_types=1);

namespace App\Console\Commands;

use App\Domains\Newsletter\Newsletter;
use Illuminate\Console\Command;

/**
 * Forgets newsletter sign-ups nobody confirmed within a week: a mistyped address
 * or a bot's. An address that stopped or bounced is kept, so it stays blocked.
 */
class NewsletterPruneUnconfirmed extends Command
{
    protected $signature = 'newsletter:prune-unconfirmed {--days=7 : Remove sign-ups not confirmed after this many days}';

    protected $description = 'Remove newsletter sign-ups that were never confirmed';

    public function handle(Newsletter $newsletter): int
    {
        $n = $newsletter->removeUnconfirmed(max(1, (int) $this->option('days')));
        $this->info("Removed {$n} sign-up" . ($n === 1 ? '' : 's') . ' never confirmed.');

        return self::SUCCESS;
    }
}
