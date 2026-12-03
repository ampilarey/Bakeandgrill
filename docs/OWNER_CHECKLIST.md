# What the owner has to do

Things only you can do, in the order to do them. Everything else is built and on `main`.
Last updated 2026-10-18. Tick each one off as you go.

## 1. Deploy the latest code to the live site

TEST updates itself. The live site only changes when you run this on the server:

```bash
cd /home/bakeandgrill/public_html && ./scripts/full-deploy.sh production
```

This deploy adds three columns to `newsletter_subscribers` (for bounces). The script backs up
the database and runs the change itself; there is nothing else to do. Run it outside busy
hours.

Afterwards run `php artisan app:ready` in `/home/bakeandgrill/public_html/backend`. Every line
should say OK; anything that says Fix comes with a one-line fix.

## 2. Start the queue worker on TEST

TEST's health check says its queue is not running, so the newsletter and other background
jobs never send there. In cPanel → **Cron Jobs**, check that this line is there (the full
list of cron lines is in `docs/DEPLOY_COMMAND.md` § Scheduled tasks and the queue worker):

```
* * * * * /bin/flock -n /home/bakeandgrill/test.bakeandgrill.mv/backend/storage/queue-worker.lock -c 'cd /home/bakeandgrill/test.bakeandgrill.mv/backend && exec /opt/alt/php84/usr/bin/php artisan queue:work redis --sleep=3 --tries=3 --max-time=3600' >> /home/bakeandgrill/test.bakeandgrill.mv/backend/storage/logs/queue-worker.log 2>&1
```

Within two minutes, https://test.bakeandgrill.mv/api/health should say `"status":"ok"`.
If it still says `queue`, look at `storage/logs/queue-worker.log` on TEST.

## 3. Have a Dhivehi speaker read the Dhivehi, then turn it on

All the Dhivehi on the website, in the order app, in customer texts and in customer emails is
a draft written by me. Nobody sees it until the switch is on, and it should not go on until
someone who writes Dhivehi well has read it.

1. **Turn it on for TEST first.** On TEST's admin: Website → Everywhere → **Dhivehi on the
   website and in the order app** → on. (It is one switch for both the website and the order
   app.)
2. **Read it on TEST**, on a phone:
   - the website in Dhivehi: https://test.bakeandgrill.mv/dv (menu, hours, contact, a dish
     page, prayer times);
   - the order app in Dhivehi: open https://test.bakeandgrill.mv/order, tap ދވ, and go
     through the menu, cart, checkout, account, gift cards and order tracking;
   - customer texts: Admin → System → Notifications → Messages. Every customer message has a
     **Dhivehi wording** box under its English; the grey text is my draft;
   - customer emails: set a test customer's language to Dhivehi (order app → Account →
     Settings) and place an order, ask for a sign-in code by email, and so on.
3. **Fix what is wrong.**
   - A text message: type the right wording into its Dhivehi box and press Save Dhivehi.
   - Website, order app or email wording: send me the wrong line and the right one (a
     screenshot is fine) and I will change it.
4. **Turn it on for the live site** the same way, on the live admin.

Customers only get Dhivehi texts and emails if their account is set to Dhivehi, and only while
the switch is on.

## 4. Approve the Dhivehi legal pages (privacy, terms, refund)

These three pages have Dhivehi drafts too, but legal text should not go live without being
read properly. Until you approve them, the Dhivehi versions of those pages show the English
text with a note at the top saying the page is in English.

1. Ask a Dhivehi speaker (ideally someone who knows legal wording) to read the drafts. They
   are in `backend/resources/views/legal/dv/` (privacy, terms, refund); I can send them as a
   document if that is easier.
2. Send me any corrections.
3. When they are right: Admin → Website → Legal → **Dhivehi legal pages approved** → on.

If you would rather write your own Dhivehi text, the Legal section's body boxes take a
Dhivehi version, and that wins over both.

## 5. Pipe newsletter bounces into the site (cPanel, 5 minutes)

So that dead email addresses stop getting the newsletter. Full steps:
`docs/MAIL_SETUP.md` § Newsletter bounces. In short, cPanel → **Email → Forwarders → Add
Forwarder**: address `no-reply@bakeandgrill.mv`, destination **Pipe to a Program**:

```
/opt/alt/php84/usr/bin/php -q /home/bakeandgrill/public_html/backend/artisan newsletter:bounce
```

The mailbox keeps its own copy.

## 6. Set up the monthly restore drill (cPanel, 5 minutes)

This checks every month that the backups can actually be restored. Until it is set up, it
reports "skipped".

1. cPanel → **MySQL Databases**: create an empty database `bakeandgrill_drill` and give the
   site's own database user **All privileges** on it.
2. Add `BACKUP_DRILL_DATABASE=bakeandgrill_drill` to the live `backend/.env`, then run
   `php artisan config:cache`.
3. Run `php artisan backup:restore-drill` once to see it work.

Details: `docs/DEPLOY_COMMAND.md`. Never point it at the live database; it refuses to.

## 7. Sign in with Google, Facebook and Apple (when you want them)

Each button only shows once its keys are in `.env`. Google and Facebook are free; Apple needs
a paid Apple Developer account (99 USD a year). Steps for each, and the callback address to
register, are in `docs/SOCIAL_SIGN_IN.md`. The keys are `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET`, `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET`, and `APPLE_CLIENT_ID`,
`APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` (or `APPLE_PRIVATE_KEY_PATH`). After adding
them run `php artisan config:cache`.

## 7b. BML webhook secret on TEST and live (5 minutes)

Payment notices from BML that are not signed are now refused. Without the secret, a payment
is still confirmed when the customer returns from the bank page, but not if they close it
first. In the BML merchant portal, copy the webhook secret, add
`BML_WEBHOOK_SECRET=...` to `backend/.env` on TEST and on the live site, then run
`php artisan config:cache`. `php artisan app:ready` says whether it is set.

## 7c. Link the fingerprint clock (ZKTeco P160/ID, 15 minutes)

The clock can only send plain HTTP. The HTTPS redirect was cPanel's **Force HTTPS
Redirect**, which cannot leave one path out, so the site's own `.htaccess` now does it,
with `/iclock/` let through (2026-10-19):

1. Deploy (the command at the top), so the new `.htaccess` is on the server.
2. cPanel → **Domains** → bakeandgrill.mv → **Force HTTPS Redirect: Off**. The site stays
   on HTTPS through `.htaccess`; check `http://bakeandgrill.mv/menu` still jumps to https.
   Leave Cloudflare's **Always Use HTTPS** off (it is off today), or it does the same thing.
3. Check: open `http://bakeandgrill.mv/iclock/ping` in a browser. It should show `OK`,
   not jump to https.
4. On the clock: Menu → Comm. → Cloud Server Setting: Server Mode ADMS, Enable Domain
   Name ON, Server Address `bakeandgrill.mv`, Server Port `80`, Proxy OFF. Save and
   restart it.
5. Admin → Team → Time Clock → **Clock machine**: the clock shows as Waiting within a
   minute. Switch it to Allowed, then type each person's number on the clock beside their
   name (or use "Give to…" under Numbers nobody has).

Punches stored on the clock before the day it was allowed stay history and do not go on
the time clock.

## 7d. Number stands for customers who sit anywhere (2 minutes)

Admin → Monitor → Tables → **Number stands**: type how many stands you have (say 20) and Save.
From then on a dine-in ticket rung at the till with no table gets the lowest free number by
itself; the cashier confirms it at Charge and hands over that stand. The number is held until
the kitchen screen marks the order served, or for 90 minutes. Zero turns it off again. Tables
you already have keep working as before.

## 7e. A key so bills are read for you (10 minutes)

Purchasing → Orders → **Read bills** reads a photo or PDF of a supplier's bill into a purchase
order for you to check. It needs a key from Claude or from Google, typed into the admin:

1. Get a key. Claude: console.anthropic.com → API keys (add a little credit first).
   Google: aistudio.google.com → Get API key.
2. In the admin open System → Integrations → **API keys**, paste the key into that
   service's box and tap Save key. (Until 2026-11-24 this was under Purchasing → Settings.)
3. Tap Test, then Use this one.

You can keep a key for both and switch at any time. A bill costs a few cents to read.
Without a key everything else works; the Read bills button says it is not set up.
Bill pictures are sent to the service you picked, and nowhere else. Nothing to do on the server.

## 7f. Use your Claude Max credit for the assistant (10 minutes)

Claude Max includes a monthly API credit. It is not automatic: you claim it.

1. Sign in to the Claude Console and link a Console organization to your Max plan, as the
   Claude page "API credits for Max, Ultra, and Team plans" describes.
2. In the Console, make an API key.
3. In Admin: System → Integrations → API keys. Pick Claude, paste the key, press
   Save key, then Test. Never send the key to anyone in a chat.
4. In Admin: System → Integrations → Assistant. Switch off any feature you do not want.

The credit does not roll over, and when it runs out the assistant and bill reading stop
until the next month unless you buy credit or turn on auto-reload in the Console.

## 7g. A Google key if you want made photos (10 minutes)

Claude cannot make pictures, so "Make photos for dishes with none" uses Google.

1. Get a key at aistudio.google.com → Get API key. Making pictures is charged by Google,
   separately from your Claude credit; check its price there before switching it on.
2. In Admin: System → Integrations → API keys → Google Gemini → paste the key →
   Save key. You do not have to press Use this one: Claude can keep reading the bills.
3. In Admin: System → Integrations → Assistant → switch on Make photos for dishes with none.
4. System → Integrations → Suggestions → Made photos for dishes with none → Look now.

If it says the model is not known, type the current model name under Assistant → Making
pictures (Google renames these). Approve a made photo only if it looks like what you serve.

## 7h. When the host upgrades or moves the server

Ask the host before he starts, and check after (audit, 2026-12-03):

1. **PHP 8.4 or newer** for the website and for the command line. The site does not start on anything lower.
2. **The cron jobs name one PHP file**, `/opt/alt/php84/usr/bin/php`. If that file is gone after the upgrade the
   website still opens but nothing scheduled runs: no bill reading, reminders, backups or videos, and the queue
   workers do not come back. Ask "will this path still exist?"; if not, the three cron lines in
   `docs/DEPLOY_COMMAND.md` need the new path.
3. **PHP extensions**: GD, intl, mbstring, zip, curl, Redis, pcntl, posix, bcmath.
4. **Redis** at `/home/bakeandgrill/.redis/redis.sock`.
5. **Python with fontTools and brotli**, and **ffmpeg**, if they are there now.
6. **Force HTTPS Redirect stays off** in cPanel (the fingerprint clock, § 7c).
7. **Does the IP address change?** Then DNS or Cloudflare must follow, and the clock if it was set by IP.
8. **Download the newest backup to your own computer first.**

When he says it is done, run the deploy (it restarts the workers and tests an order), then the check:

```bash
cd /home/bakeandgrill/public_html && ./scripts/full-deploy.sh production
cd backend && php artisan app:ready
```

## 8. Optional

- **Printed cards on the Matica 210** (or any card printer): Promotions → Printed cards. Install the
  printer's driver on the computer you print from, set its card size to CR80 (and edge to edge),
  and print the PDF at Actual size / 100%. Try one card first. Steps: `docs/PRINTED_CARDS.md`.

- **Google and Facebook shopping catalogue**: System → Integrations → Catalogue feeds shows two
  private links. Paste them into Google Merchant Center and Facebook Commerce Manager if you
  want your dishes listed there.
- **Check CI is green after each change**: https://github.com/ampilarey/Bakeandgrill/actions.
  If a run fails on something that passes when run again, choose "Re-run failed jobs".
