<?php

declare(strict_types=1);

use App\Domains\System\Services\SchedulerRunTracker;
use App\Models\Item;
use App\Support\ScheduleLock;
use Database\Seeders\ImportMenuSeeder;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Artisan::command('menu:sync-item-images', function () {
    $map = ImportMenuSeeder::getLocalImageMap();
    $updated = 0;
    Item::chunk(100, function ($items) use ($map, &$updated) {
        foreach ($items as $item) {
            $nameKey = strtolower(trim($item->name));
            $handleKey = str_replace(' ', '-', $nameKey);
            $imageUrl = $map[$nameKey] ?? $map[$handleKey] ?? $map[str_replace([' ', '/'], ['-', '-'], $nameKey)] ?? null;
            if ($imageUrl !== null && $item->image_url !== $imageUrl) {
                $item->update(['image_url' => $imageUrl]);
                $updated++;
                $this->line("Updated: {$item->name} -> {$imageUrl}");
            }
        }
    });
    $this->info("Synced {$updated} item image(s) from local cafe photos.");
})->purpose('Set image_url for items that have local cafe photos so uploaded photos appear on the website');

/**
 * Helper: builds a generic onFailure handler that logs critical + notifies Sentry.
 * All critical scheduled tasks call this so failures are never silent.
 */
$alertOnFailure = function (string $command): Closure {
    return function () use ($command): void {
        $msg = "Scheduled task FAILED: {$command}";
        Log::critical($msg);
        if (app()->bound('sentry')) {
            \Sentry\captureMessage($msg, Sentry\Severity::error());
        }
        // Operations audit, 2026-10-01: the owner hears about it too, once a
        // day per task. A failed backup used to reach nobody.
        App\Support\OwnerOpsAlert::send(
            'task-failed:' . $command,
            str_starts_with($command, 'backup:')
                ? "Bake & Grill: the nightly backup task '{$command}' failed. Until it runs, there is no fresh backup. Check storage/logs/laravel.log on the server."
                : "Bake & Grill: the scheduled task '{$command}' failed. Check storage/logs/laravel.log on the server.",
            1440,
        );
    };
};

$trackSuccess = function (string $command): Closure {
    return function () use ($command): void {
        app(SchedulerRunTracker::class)->recordLastRun($command);
    };
};

// Loyalty maintenance schedules
Schedule::command('app:expire-loyalty-holds')
    ->everyFifteenMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('app:expire-loyalty-holds'))
    ->after($trackSuccess('app:expire-loyalty-holds'));

Schedule::command('app:expire-loyalty-points')
    ->dailyAt('02:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('app:expire-loyalty-points'))
    ->after($trackSuccess('app:expire-loyalty-points'));

// Supplier bills sent in and not read by the screen that sent them (Purchase Orders → Read bills)
Schedule::command('purchases:read-bills')
    ->everyMinute()
    ->withoutOverlapping()
    ->runInBackground()
    ->onFailure($alertOnFailure('purchases:read-bills'))
    ->after($trackSuccess('purchases:read-bills'));

// Coming-soon dishes go on sale on their day; customers waiting for a dish hear it is back (iruali import plan, feature 8)
Schedule::command('items:alerts')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('items:alerts'))
    ->after($trackSuccess('items:alerts'));

// The assistant's nightly look: proposals that wait for approval on Integrations → Suggestions (owner, 2026-11-24).
// Several calls to the assistant, a minute or two each at most.
Schedule::command('ai:suggest')
    ->dailyAt('03:35')
    ->withoutOverlapping()
    ->runInBackground()
    ->onFailure($alertOnFailure('ai:suggest'))
    ->after($trackSuccess('ai:suggest'));

// A month before points expire, the customer hears once per batch (iruali import plan, feature 13)
Schedule::command('loyalty:warn-expiring')
    ->dailyAt('09:10')
    ->onFailure($alertOnFailure('loyalty:warn-expiring'))
    ->after($trackSuccess('loyalty:warn-expiring'));

Schedule::command('app:reconcile-loyalty-balances')
    ->dailyAt('03:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('app:reconcile-loyalty-balances'))
    ->after($trackSuccess('app:reconcile-loyalty-balances'));

// Reservations: auto-mark no-shows every 15 minutes
Schedule::job(App\Jobs\AutoCancelNoShowReservations::class)
    ->everyFifteenMinutes()
    ->onFailure($alertOnFailure('AutoCancelNoShowReservations'))
    ->after($trackSuccess('AutoCancelNoShowReservations'));

// Reservations: day-before reminder texts (ops audit, 2026-09-25)
Schedule::command('reservations:send-reminders')
    ->dailyAt('10:00')
    ->onFailure($alertOnFailure('reservations:send-reminders'))
    ->after($trackSuccess('reservations:send-reminders'));

// Shifts: text the owners about a till left open too long (ops audit, 2026-09-25)
Schedule::command('shifts:alert-open')
    ->hourly()
    ->onFailure($alertOnFailure('shifts:alert-open'))
    ->after($trackSuccess('shifts:alert-open'));

// Staff: a reminder an hour before each shift, as a staff alert (notifications audit, 2026-10-10)
Schedule::command('staff:shift-reminders')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('staff:shift-reminders'))
    ->after($trackSuccess('staff:shift-reminders'));

// Catering: expire awaiting_customer quotes past quote_expires_at
Schedule::job(App\Jobs\ExpireCateringQuotes::class)
    ->hourly()
    ->onFailure($alertOnFailure('ExpireCateringQuotes'))
    ->after($trackSuccess('ExpireCateringQuotes'));

// Catering: one nudge the day before a quote expires, and a thank-you the day after an event (ops audit, 2026-09-25)
Schedule::job(App\Jobs\NudgeExpiringCateringQuotes::class)
    ->hourly()
    ->onFailure($alertOnFailure('NudgeExpiringCateringQuotes'))
    ->after($trackSuccess('NudgeExpiringCateringQuotes'));
Schedule::job(App\Jobs\SendCateringThankYous::class)
    ->dailyAt('11:00')
    ->onFailure($alertOnFailure('SendCateringThankYous'))
    ->after($trackSuccess('SendCateringThankYous'));

// Catering: day-before reminder for confirmed events
Schedule::job(App\Jobs\SendCateringEventReminders::class)
    ->dailyAt('09:30')
    ->onFailure($alertOnFailure('SendCateringEventReminders'))
    ->after($trackSuccess('SendCateringEventReminders'));

// Finance: generate recurring expenses daily at 06:00
Schedule::command('expenses:generate-recurring')
    ->dailyAt('06:00')
    ->onFailure($alertOnFailure('expenses:generate-recurring'))
    ->after($trackSuccess('expenses:generate-recurring'));

// Complaints (owner, 2026-09-21): the week in one text on Monday, and a
// nudge for anything left unread.
Schedule::command('complaints:weekly-summary')
    ->weeklyOn(1, '09:05')
    ->onFailure($alertOnFailure('complaints:weekly-summary'))
    ->after($trackSuccess('complaints:weekly-summary'));

Schedule::command('complaints:remind-stale')
    ->dailyAt('09:10')
    ->onFailure($alertOnFailure('complaints:remind-stale'))
    ->after($trackSuccess('complaints:remind-stale'));

// Purchasing: Monday morning SMS of what went up (owner, 2026-09-21). Off
// unless switched on in Purchasing → Settings; silent when nothing rose.
Schedule::command('purchasing:price-rise-alert')
    ->weeklyOn(1, '09:00')
    ->onFailure($alertOnFailure('purchasing:price-rise-alert'))
    ->after($trackSuccess('purchasing:price-rise-alert'));

Schedule::command('purchase-requests:generate-recurring-lists')
    ->dailyAt('06:15')
    ->onFailure($alertOnFailure('purchase-requests:generate-recurring-lists'))
    ->after($trackSuccess('purchase-requests:generate-recurring-lists'));

// Finance: mark overdue invoices daily at 07:00
Schedule::command('invoices:mark-overdue')
    ->dailyAt('07:00')
    ->onFailure($alertOnFailure('invoices:mark-overdue'))
    ->after($trackSuccess('invoices:mark-overdue'));

// Credit: payment reminder SMS daily at 09:00 (after overdue marking)
Schedule::command('credit:send-payment-reminders')
    ->dailyAt('09:00')
    ->onFailure($alertOnFailure('credit:send-payment-reminders'))
    ->after($trackSuccess('credit:send-payment-reminders'));

// Credit audit, 2026-10-21: the owners hear when a customer's credit goes
// 30 and 60 days overdue, and every customer who owes gets a statement on
// the 1st with the page that pays the whole balance online.
Schedule::command('credit:alert-overdue')
    ->dailyAt('09:07')
    ->onFailure($alertOnFailure('credit:alert-overdue'))
    ->after($trackSuccess('credit:alert-overdue'));

Schedule::command('credit:send-statements')
    ->monthlyOn(1, '09:30')
    ->onFailure($alertOnFailure('credit:send-statements'))
    ->after($trackSuccess('credit:send-statements'));

// Phase 4 (owner, 2026-10-21): customers who asked have their credit paid
// from their wallet at the end of the day.
Schedule::command('credit:settle-from-wallet')
    ->dailyAt('23:40')
    ->onFailure($alertOnFailure('credit:settle-from-wallet'))
    ->after($trackSuccess('credit:settle-from-wallet'));

// Wholesale chasing (audit, 2026-09-26): owners hear about money 30/60 days
// late, shops are nudged to report sales, stale deliveries reach the owners,
// billing cycles prompt an invoice, and every shop gets a monthly statement.
Schedule::command('trade:alert-overdue')
    ->dailyAt('09:05')
    ->onFailure($alertOnFailure('trade:alert-overdue'))
    ->after($trackSuccess('trade:alert-overdue'));

Schedule::command('trade:billing-reminder')
    ->dailyAt('09:15')
    ->onFailure($alertOnFailure('trade:billing-reminder'))
    ->after($trackSuccess('trade:billing-reminder'));

Schedule::command('trade:chase-unreconciled')
    ->dailyAt('10:30')
    ->onFailure($alertOnFailure('trade:chase-unreconciled'))
    ->after($trackSuccess('trade:chase-unreconciled'));

Schedule::command('trade:send-statements')
    ->monthlyOn(1, '10:00')
    ->onFailure($alertOnFailure('trade:send-statements'))
    ->after($trackSuccess('trade:send-statements'));

// Refunds: owner daily summary (deterrent — who asked, who approved, no-contact)
Schedule::command('refunds:send-daily-summary')
    ->dailyAt('08:45')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('refunds:send-daily-summary'))
    ->after($trackSuccess('refunds:send-daily-summary'));

// Inventory: check reorder points daily at 08:00
Schedule::command('inventory:check-reorder')
    ->dailyAt('08:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('inventory:check-reorder'))
    ->after($trackSuccess('inventory:check-reorder'));

// Inventory: check expiring items daily at 08:05
Schedule::command('inventory:check-expiry --days=7')
    ->dailyAt('08:05')
    ->onFailure($alertOnFailure('inventory:check-expiry'))
    ->after($trackSuccess('inventory:check-expiry'));

// The newest backup restored into the drill database and checked, monthly (iruali import plan, feature 15).
// A long restore is honest work, so its lock lasts the night rather than the default for a daily task.
Schedule::command('backup:restore-drill')
    ->monthlyOn(1, '04:10')
    ->withoutOverlapping(180)
    ->onFailure($alertOnFailure('backup:restore-drill'))
    ->after($trackSuccess('backup:restore-drill'));

// Yesterday's errors to the owners, and errors older than 30 days forgotten (iruali import plan, feature 17)
Schedule::command('errors:digest')
    ->dailyAt('07:50')
    ->onFailure($alertOnFailure('errors:digest'))
    ->after($trackSuccess('errors:digest'));

// Labels: printed stock whose expiry is within two days, or just passed, once per batch (2026-10-12)
Schedule::command('labels:check-expiring --days=2')
    ->dailyAt('08:10')
    ->onFailure($alertOnFailure('labels:check-expiring'))
    ->after($trackSuccess('labels:check-expiring'));

// Posters: out of date, or due down today or tomorrow (docs/POSTER_PLAN.md § 10).
Schedule::command('posters:alert')
    ->dailyAt('08:12')
    ->onFailure($alertOnFailure('posters:alert'))
    ->after($trackSuccess('posters:alert'));

// Housekeeping: prune expired OTP records daily
Schedule::command('otp:prune')
    ->dailyAt('02:00')
    ->onFailure($alertOnFailure('otp:prune'))
    ->after($trackSuccess('otp:prune'));

// Service Availability: anonymise old restoration subscriptions daily
Schedule::command('service-availability:prune-restoration-subscriptions')
    ->dailyAt('02:15')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('service-availability:prune-restoration-subscriptions'))
    ->after($trackSuccess('service-availability:prune-restoration-subscriptions'));

// Service Availability: flip scheduled maintenance windows every minute
Schedule::command('service-availability:activate-scheduled')
    ->everyMinute()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('service-availability:activate-scheduled'))
    ->after($trackSuccess('service-availability:activate-scheduled'));

// Social Hub: render the item videos that are waiting. The `social` queue's worker leaves
// after an hour and nothing brought it back, so a clip sat at "queued" (owner, 2026-11-15).
// In the background, so a long render never holds up the minute's other tasks. A render can
// outlast the lock; the command itself starts nothing while a clip is rendering.
Schedule::command('social:render-waiting')
    ->everyMinute()
    ->withoutOverlapping()
    ->runInBackground()
    ->onFailure($alertOnFailure('social:render-waiting'));

// Social Hub: queue scheduled social posts whose time has come
Schedule::command('social:publish-due')
    ->everyMinute()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:publish-due'))
    ->after($trackSuccess('social:publish-due'));

// Social Hub: daily-special automation (fires at its configured local time)
Schedule::command('social:run-automations')
    ->everyMinute()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:run-automations'))
    ->after($trackSuccess('social:run-automations'));

// Social Hub: daily channel health — credentials still work, token expiry
Schedule::command('social:check-channels')
    ->dailyAt('09:15')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:check-channels'))
    ->after($trackSuccess('social:check-channels'));

// Social Hub: daily engagement numbers for last month's Facebook/Instagram posts
Schedule::command('social:refresh-insights')
    ->dailyAt('09:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:refresh-insights'))
    ->after($trackSuccess('social:refresh-insights'));

// Social Hub: hourly comment pull for the inbox (flagged ones SMS once an hour at most)
Schedule::command('social:sync-comments')
    ->hourlyAt(20)
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:sync-comments'))
    ->after($trackSuccess('social:sync-comments'));

// Social Hub audit, 2026-10-01: tracked-link visits are kept for 180 days.
Schedule::command('social:prune-visits')
    ->weeklyOn(0, '04:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('social:prune-visits'))
    ->after($trackSuccess('social:prune-visits'));

// The visitor report's detail: kept for ever unless the owner sets a time in Admin → Website visitors (2026-10-24); the daily totals stay.
Schedule::command('visits:prune')
    ->dailyAt('04:40')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('visits:prune'))
    ->after($trackSuccess('visits:prune'));

// Newsletter sign-ups nobody confirmed within a week are forgotten (a bot's or a mistyped address; 2026-12-11).
Schedule::command('newsletter:prune-unconfirmed')
    ->dailyAt('04:45')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('newsletter:prune-unconfirmed'))
    ->after($trackSuccess('newsletter:prune-unconfirmed'));

// Social Hub: the week in one SMS, Monday morning (on by default; silent when empty)
Schedule::command('social:weekly-digest')
    ->weeklyOn(1, '09:20')
    ->onFailure($alertOnFailure('social:weekly-digest'))
    ->after($trackSuccess('social:weekly-digest'));

// Content Studio: apply due scheduled publishes
Schedule::command('content:publish-scheduled')
    ->everyMinute()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('content:publish-scheduled'))
    ->after($trackSuccess('content:publish-scheduled'));

// TV signage: alert once when a paired TV is offline or stuck (see CheckSignageDevices)
Schedule::command('signage:check-devices')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('signage:check-devices'))
    ->after($trackSuccess('signage:check-devices'));

// Orders: cancel stale payment_pending orders every 5 minutes
Schedule::command('orders:cancel-stale')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('orders:cancel-stale'))
    ->after($trackSuccess('orders:cancel-stale'));

// Payments: settle card payments the bank confirmed but no webhook or
// return URL told us about (owner, 2026-10-05: a bill paid online stayed
// unpaid on the POS). See PendingBmlPaymentHealer.
Schedule::command('payments:reconcile-pending-bml')
    ->everyThreeMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('payments:reconcile-pending-bml'))
    ->after($trackSuccess('payments:reconcile-pending-bml'));

// GST: text the owners when a return is due and the period is still not
// locked (GST audit, 2026-09-26)
Schedule::command('gst:filing-reminder')
    ->dailyAt('09:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('gst:filing-reminder'))
    ->after($trackSuccess('gst:filing-reminder'));

// Orders: text the owners about a paid pickup / dine-in order nobody has
// started (checkout audit, 2026-09-26)
Schedule::command('orders:alert-unstarted')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('orders:alert-unstarted'))
    ->after($trackSuccess('orders:alert-unstarted'));

/*
 * Orders: close yesterday's paid tickets nobody bumped (owner, 2026-09-09 —
 * the display was carrying four days of paid dine-in tickets, and until they
 * reach `completed` none of that money shows in sales, GST or the forecast).
 * Runs at 05:00, before the morning slot opens, so a ticket rung up late the
 * night before has passed midnight and is safely yesterday's. Only fully paid
 * tickets are touched; anything unpaid is reported, never closed.
 */
Schedule::command('orders:close-out --days=1')
    ->dailyAt('05:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('orders:close-out'))
    ->after($trackSuccess('orders:close-out'));

// SMS: dispatch scheduled/recurring SMS messages every minute
Schedule::command('sms:dispatch-scheduled')
    ->everyMinute()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('sms:dispatch-scheduled'))
    ->after($trackSuccess('sms:dispatch-scheduled'));

// SMS: send what quiet hours held back, once the window ends
Schedule::command('sms:release-deferred')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('sms:release-deferred'))
    ->after($trackSuccess('sms:release-deferred'));

// Payments: alert if any BML webhooks are stuck in failed status (potential missed payments)
Schedule::command('webhooks:check-failed --hours=1')
    ->everyFifteenMinutes()
    ->onFailure($alertOnFailure('webhooks:check-failed'))
    ->after($trackSuccess('webhooks:check-failed'));

// Queue health: alert on any failed_jobs entries in the last hour
Schedule::command('jobs:alert-failed --hours=1')
    ->everyFifteenMinutes()
    ->onFailure($alertOnFailure('jobs:alert-failed'))
    ->after($trackSuccess('jobs:alert-failed'));

// Marketing automation
Schedule::command('marketing:send-birthday-offers')
    ->dailyAt('08:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('marketing:send-birthday-offers'))
    ->after($trackSuccess('marketing:send-birthday-offers'));

Schedule::command('marketing:send-abandoned-cart-reminders')
    ->everyFifteenMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('marketing:send-abandoned-cart-reminders'))
    ->after($trackSuccess('marketing:send-abandoned-cart-reminders'));

Schedule::command('sms:prune-logs')
    ->dailyAt('03:40')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('sms:prune-logs'))
    ->after($trackSuccess('sms:prune-logs'));

Schedule::command('marketing:prune-abandoned-carts')
    ->dailyAt('03:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('marketing:prune-abandoned-carts'))
    ->after($trackSuccess('marketing:prune-abandoned-carts'));

Schedule::command('media:prune-unreferenced --days=7')
    ->weeklyOn(0, '04:15')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('media:prune-unreferenced'))
    ->after($trackSuccess('media:prune-unreferenced'));

Schedule::command('media:backfill')
    ->dailyAt('04:45')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('media:backfill'))
    ->after($trackSuccess('media:backfill'));

Schedule::command('insights:compute-item-pairs')
    ->dailyAt('04:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('insights:compute-item-pairs'))
    ->after($trackSuccess('insights:compute-item-pairs'));

Schedule::command('ops:alert-delivery-delays')
    ->everyFifteenMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('ops:alert-delivery-delays'))
    ->after($trackSuccess('ops:alert-delivery-delays'));

Schedule::command('marketing:send-tier-milestones')
    ->dailyAt('09:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('marketing:send-tier-milestones'))
    ->after($trackSuccess('marketing:send-tier-milestones'));

// Database + upload backups (spatie/laravel-backup)
Schedule::command('backup:clean')
    ->dailyAt('01:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('backup:clean'))
    ->after($trackSuccess('backup:clean'));

Schedule::command('backup:run')
    ->dailyAt('01:30')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('backup:run'))
    ->after($trackSuccess('backup:run'));

Schedule::command('backup:monitor')
    ->dailyAt('02:00')
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('backup:monitor'))
    ->after($trackSuccess('backup:monitor'));

// Operations audit, 2026-10-01: text the owner when the queue worker goes quiet.
Schedule::command('ops:watch-queue-worker')
    ->everyFiveMinutes()
    ->withoutOverlapping()
    ->onFailure($alertOnFailure('ops:watch-queue-worker'))
    ->after($trackSuccess('ops:watch-queue-worker'));

// External dead-man's switch — pings HEALTHCHECK_URL when configured.
// No overlap lock on either heartbeat (2026-10-12): a `schedule:run` killed
// mid-heartbeat left the lock behind, the task was skipped every minute for
// the day the lock lasts, and the admin said "Scheduler stopped" for a
// scheduler that was running. A heartbeat takes a second or two; two of them
// overlapping is harmless, a lock that outlives a killed run is not.
Schedule::command('scheduler:heartbeat')
    ->everyMinute()
    ->onFailure($alertOnFailure('scheduler:heartbeat'))
    ->after($trackSuccess('scheduler:heartbeat'));

// Queue worker dead-man's switch — must be processed by `queue:work` / Horizon.
Schedule::job(App\Jobs\QueueWorkerHeartbeatJob::class)
    ->everyMinute()
    ->onFailure($alertOnFailure('QueueWorkerHeartbeatJob'));

// Horizon metrics snapshots (requires `php artisan horizon` worker)
Schedule::command('horizon:snapshot')
    ->everyFiveMinutes();

// A task's overlap lock outlives a killed run by minutes, not the framework's
// 24 hours (see ScheduleLock): otherwise a `schedule:run` that dies mid-task
// sidelines that task, silently, for a day. Applied last so every task above,
// and one added later with a bare withoutOverlapping(), is covered.
ScheduleLock::apply(app(Illuminate\Console\Scheduling\Schedule::class));
