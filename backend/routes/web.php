<?php

declare(strict_types=1);

use App\Http\Controllers\HomeController;
use App\Http\Controllers\ImageThumbController;
use App\Http\Controllers\InvoicePageController;
use App\Http\Controllers\PosPayPageController;
use App\Http\Controllers\ReceiptPageController;
use App\Http\Controllers\CreditStatementPageController;
use App\Http\Controllers\WalletTopUpPageController;
use Illuminate\Support\Facades\Route;

// Thumbnails for local cafe images (faster load)
Route::get('/thumb/{path}', [ImageThumbController::class, 'show'])
    ->where('path', '.*')
    ->name('thumb');

// Dashboard (redirect to home - no separate dashboard yet)
Route::get('/dashboard', function () {
    return redirect()->route('home');
})->name('dashboard');

// Old Blade admin — redirect to React SPA
Route::get('/admin', function () {
    return redirect('/admin/');
})->name('admin.redirect');

// Update now leaves the admin service worker's scope (/admin/) and comes
// straight back. A worker still controlling the tab cannot intercept this
// address, so the return trip is the server's index.html, not the cached one.
Route::get('/admin-reload', function () {
    $stamp = base_convert((string) (int) round(microtime(true) * 1000), 10, 36);

    // A raw Location keeps the trailing slash. redirect('/admin/?_u=') is
    // rewritten to /admin?_u=, and that second hop drops the cache-buster.
    return response('', 302, [
        'Location' => '/admin/?_u=' . $stamp,
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->name('admin.reload');

// Social Hub: where Facebook sends the browser back after "Connect with
// Facebook". Public by necessity (the admin token is not a cookie); it
// trusts only the unguessable state and redirects into the admin app.
Route::get('/social/meta/callback', [App\Http\Controllers\Api\SocialMetaConnectController::class, 'callback'])
    ->middleware('throttle:30,1')
    ->name('social.meta.callback');

// Social Hub: approve or reject a drafted post from the phone (owner,
// 2026-09-24). The SMS link is signed and good for a day; each button is
// its own signed action. No admin login on the phone.
Route::middleware(['signed', 'throttle:30,1'])->group(function () {
    Route::get('/social/approve/{post}', [App\Http\Controllers\SocialApprovalPageController::class, 'show'])
        ->whereNumber('post')->name('social.approve.show');
    Route::post('/social/approve/{post}/approve', [App\Http\Controllers\SocialApprovalPageController::class, 'approve'])
        ->whereNumber('post')->name('social.approve.approve');
    Route::post('/social/approve/{post}/reject', [App\Http\Controllers\SocialApprovalPageController::class, 'reject'])
        ->whereNumber('post')->name('social.approve.reject');
});

// Prayer Times standalone page
use App\Http\Controllers\PrayerTimesWebController;

Route::get('/prayer-times', [PrayerTimesWebController::class, 'index'])->middleware(['content.locale'])->name('prayer-times.index');

// sitemap.xml — deliberately outside the service.banner group. A crawler
// asking for the sitemap during a maintenance window should get the sitemap,
// not the branded 503 page rendered as XML.
// robots.txt is generated (website audit, 2026-10-01): the TEST site must say
// "index nothing", and the live one keeps crawlers off the token pages. The
// old static public/robots.txt would be served by the web server first, so it
// is gone.
Route::get('/robots.txt', fn (Illuminate\Http\Request $request) => response(
    App\Support\SearchVisibility::robotsTxt($request),
    200,
    ['Content-Type' => 'text/plain; charset=UTF-8', 'Cache-Control' => 'public, max-age=3600'],
))->name('robots');

Route::get('/sitemap.xml', [App\Http\Controllers\SitemapController::class, 'index'])
    ->name('sitemap');

// The email newsletter (iruali import plan, feature 4): double opt-in and a button to stop.
Route::post('/newsletter/subscribe', [App\Http\Controllers\NewsletterController::class, 'subscribe'])->middleware('throttle:5,10')->name('newsletter.subscribe');
Route::get('/newsletter/confirm/{token}', [App\Http\Controllers\NewsletterController::class, 'confirm'])->where('token', '[A-Za-z0-9]{20,64}')->name('newsletter.confirm');
Route::get('/newsletter/unsubscribe/{token}', [App\Http\Controllers\NewsletterController::class, 'unsubscribeForm'])->where('token', '[A-Za-z0-9]{20,64}')->name('newsletter.unsubscribe');
Route::post('/newsletter/unsubscribe/{token}', [App\Http\Controllers\NewsletterController::class, 'unsubscribe'])->where('token', '[A-Za-z0-9]{20,64}')
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\VerifyCsrfToken::class, Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class]);

// Catalogue feeds behind a secret link (iruali import plan, feature 11).
Route::get('/feeds/{token}/google.xml', [App\Http\Controllers\CatalogFeedController::class, 'google'])
    ->where('token', '[A-Za-z0-9]{32,64}')->middleware('throttle:30,1');
Route::get('/feeds/{token}/facebook.csv', [App\Http\Controllers\CatalogFeedController::class, 'facebook'])
    ->where('token', '[A-Za-z0-9]{32,64}')->middleware('throttle:30,1');

// Public Website Pages (Customer-facing only)
// `service.banner` shares $serviceBanner with layout.blade.php and returns the
// branded maintenance view (503) when the `marketing_site` service key is off.
Route::middleware(['content.locale', 'service.banner'])->group(function () {
    Route::get('/', [HomeController::class, 'index'])->name('home');
    // Unsubscribe from promotional SMS (SMS audit, 2026-09-24). `/sms` is the
    // short form printed at the end of every marketing text.
    Route::get('/sms', fn () => redirect()->route('sms.preferences'))->name('sms.short');
    Route::get('/sms/preferences', [App\Http\Controllers\SmsPreferencesPageController::class, 'show'])->name('sms.preferences');
    Route::post('/sms/preferences', [App\Http\Controllers\SmsPreferencesPageController::class, 'optOut'])
        ->middleware('throttle:10,10')->name('sms.preferences.opt-out');
    // Stop promotions from the link in a promotional email (owner, 2026-10-06).
    // Signed: the link is the authority. POST is CSRF-exempt (bootstrap/app.php)
    // for the one-click unsubscribe that mail apps send.
    Route::get('/email/unsubscribe/{customer}', [App\Http\Controllers\EmailUnsubscribeController::class, 'show'])
        ->middleware('signed')->name('email.unsubscribe');
    Route::post('/email/unsubscribe/{customer}', [App\Http\Controllers\EmailUnsubscribeController::class, 'store'])
        ->middleware(['signed', 'throttle:20,1'])->name('email.unsubscribe.store');
    Route::get('/contact', [HomeController::class, 'contact'])->name('contact');
    // The complaint box: staff, food and service complaints from anybody,
    // with or without an order (owner, 2026-09-19). Posts to /api/complaint-box.
    Route::get('/complain', [App\Http\Controllers\ComplaintBoxPageController::class, 'show'])->name('complain');
    Route::get('/complain/poster', [App\Http\Controllers\ComplaintBoxPageController::class, 'poster'])->name('complain.poster');
    // Owner, 2026-10-03: the poster in other sizes, and several to an A4 sheet.
    Route::get('/complain/poster/sheet', [App\Http\Controllers\ComplaintBoxPageController::class, 'sheet'])->name('complain.poster.sheet');
    Route::get('/complain/poster/sheet.pdf', [App\Http\Controllers\ComplaintBoxPageController::class, 'sheetPdf'])->middleware('throttle:20,1')->name('complain.poster.pdf');
    Route::get('/posters/proof/{order}', [App\Http\Controllers\PosterProofPageController::class, 'show'])->name('posters.proof');
    Route::post('/posters/proof/{order}', [App\Http\Controllers\PosterProofPageController::class, 'approve'])->name('posters.proof.approve');
    // The pack's page (2026-10-12): the batch QR on a pack sticker opens it
    // by the print's code. Public, like the complaint box; says nothing
    // about who printed it.
    Route::get('/b/{code}', [App\Http\Controllers\LabelBatchPageController::class, 'show'])
        ->where('code', '[A-Za-z0-9]{1,16}')->middleware('throttle:60,1')->name('labels.batch');
    // The QR on a label carries the address in capitals, which makes a coarser code that scans easier.
    Route::get('/B/{code}', [App\Http\Controllers\LabelBatchPageController::class, 'show'])
        ->where('code', '[A-Za-z0-9]{1,16}')->middleware('throttle:60,1');
    // The small code on a printed poster. Counts the scan, then opens the dish or offer.
    Route::get('/p/{code}', [App\Http\Controllers\PosterScanPageController::class, 'show'])
        ->where('code', '[A-Za-z0-9]{1,16}')->middleware('throttle:60,1')->name('posters.scan');
    Route::get('/hours', [HomeController::class, 'hours'])->name('hours');
    Route::get('/terms', [HomeController::class, 'terms'])->name('terms');
    Route::get('/refund', [HomeController::class, 'refund'])->name('refund');
    // Was a 301 into /order/privacy — the SPA, which serves a crawler an empty
    // div. Same problem /menu had, and the same fix: a real Blade page. The
    // order app keeps its own /order/privacy for in-app links (checkout's
    // consent link opens it in a new tab); both read legal_privacy_body, so
    // the CMS body stays the single source of truth for the text.
    Route::get('/privacy', [HomeController::class, 'privacy'])->name('privacy');
});

// Label Hub sheets (owner, 2026-10-04). Signed links from /api/labels/*/url,
// issued only to staff with labels.print; see LabelSheetController.
Route::middleware(['signed:relative', 'throttle:120,1'])->prefix('labels')->group(function () {
    Route::get('/stickers', [App\Http\Controllers\Labels\LabelSheetController::class, 'stickers'])->name('labels.stickers');
    Route::get('/stickers.pdf', [App\Http\Controllers\Labels\LabelSheetController::class, 'stickersPdf'])->name('labels.stickers.pdf');
    // Straight to a label printer (round C): the printer languages.
    Route::get('/stickers.zpl', [App\Http\Controllers\Labels\LabelSheetController::class, 'stickersZpl'])->name('labels.stickers.zpl');
    Route::get('/stickers.tspl', [App\Http\Controllers\Labels\LabelSheetController::class, 'stickersTspl'])->name('labels.stickers.tspl');
});
// The bitmap a label printer gets, as a PNG to check: `page` picks the sticker and is outside the signature.
Route::middleware(['signed:relative,page', 'throttle:120,1'])->prefix('labels')->group(function () {
    Route::get('/stickers.png', [App\Http\Controllers\Labels\LabelSheetController::class, 'stickersPng'])->name('labels.stickers.png');
    Route::get('/box', [App\Http\Controllers\Labels\LabelSheetController::class, 'box'])->name('labels.box');
    Route::get('/box.pdf', [App\Http\Controllers\Labels\LabelSheetController::class, 'boxPdf'])->name('labels.box.pdf');
});

// Staff-signed Content Studio website preview (draft overlay; never listed publicly).
Route::get('/admin/preview/website/home', [App\Http\Controllers\ContentWebsitePreviewController::class, 'home'])
    ->name('content.preview.website')
    ->middleware('signed');
// The menu, server-rendered. Was a 301 into /order/menu, which told Google the
// menu had permanently moved to a page that renders an empty div.
Route::get('/menu', [App\Http\Controllers\MenuPageController::class, 'index'])
    ->middleware(['content.locale', 'service.banner'])
    ->name('menu');
// The menu on paper (owner, 2026-09-05). Three layouts off one page; the
// toolbar that picks between them is .no-print. Public like /menu itself —
// it shows prices and dishes, nothing a customer could not already read —
// and noindex, because a print sheet is not a page for Google.
Route::get('/menu/print', [App\Http\Controllers\MenuPageController::class, 'print'])
    ->middleware(['content.locale'])
    ->name('menu.print');
// The same sheet as a file to send somebody (owner, 2026-09-05). dompdf
// renders the same view, so the PDF cannot drift from what the page shows.
Route::get('/menu/print.pdf', [App\Http\Controllers\MenuPageController::class, 'printPdf'])
    ->middleware(['content.locale'])
    ->name('menu.print.pdf');
// A5 pages imposed on A4 landscape sheets in folding order, with covers
// (owner, 2026-09-21: "printing menu to make as a book or booklet").
Route::get('/menu/print/booklet.pdf', [App\Http\Controllers\MenuPageController::class, 'printBooklet'])
    ->middleware(['content.locale'])
    ->name('menu.print.booklet');
// One category on its own, for sharing (owner, 2026-09-21: "share a
// category in the menu ... when opened only that category shows but option
// to see full menu"). Slug or id; the same page as /menu with the rest
// left out and a way back to all of it.
Route::get('/menu/c/{category}', [App\Http\Controllers\MenuPageController::class, 'category'])
    ->middleware(['content.locale', 'service.banner'])
    ->name('menu.category');
// Own Blade document — not 58 hidden dialogs, and not in the sitemap
// (per-item URLs are deferred; see docs/IMPROVEMENT_PLAN.md).
Route::get('/menu/{item}', [App\Http\Controllers\MenuPageController::class, 'show'])
    ->whereNumber('item')
    ->middleware(['content.locale', 'service.banner'])
    ->name('menu.item');
Route::get('/offers/special/{special}', [App\Http\Controllers\OfferPageController::class, 'special'])
    ->whereNumber('special')
    ->middleware(['content.locale', 'service.banner'])
    ->name('offers.special');
Route::get('/offers/promo/{promotion}', [App\Http\Controllers\OfferPageController::class, 'promo'])
    ->whereNumber('promotion')
    ->middleware(['content.locale', 'service.banner'])
    ->name('offers.promo');

// Customer Portal (Web Login)
use App\Http\Controllers\CustomerPortalController;

Route::get('/customer/login', [CustomerPortalController::class, 'showLogin'])->name('customer.login');
Route::post('/customer/request-otp', [CustomerPortalController::class, 'requestOtp'])->name('customer.request-otp');
Route::get('/customer/verify-otp', [CustomerPortalController::class, 'showVerifyOtp'])->name('customer.verify-otp.show');
Route::post('/customer/verify-otp', [CustomerPortalController::class, 'verifyOtp'])->name('customer.verify-otp');
Route::post('/customer/login', [CustomerPortalController::class, 'passwordLogin'])->name('customer.password-login');
Route::post('/customer/logout', [CustomerPortalController::class, 'logout'])->name('customer.logout');

// Legacy Bearer → Blade session bridge. The /order SPA shares the session
// cookie via Sanctum statefulApi(); keep this for older token clients.
Route::post('/customer/sync-session', [CustomerPortalController::class, 'syncSession'])
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class])
    ->middleware(['auth:sanctum', 'customer.token'])
    ->name('customer.sync-session');

// Profile setup — redirect to login if not authenticated
Route::get('/customer/complete-profile', [CustomerPortalController::class, 'showCompleteProfile'])->name('customer.complete-profile');
Route::post('/customer/complete-profile', [CustomerPortalController::class, 'completeProfile'])->name('customer.complete-profile.post');

// Forgot / reset password via OTP
Route::get('/customer/forgot-password', [CustomerPortalController::class, 'showForgotPassword'])->name('customer.forgot-password');

// Customer sign-in with Google, Facebook and Apple (iruali import plan, feature 1;
// docs/SOCIAL_SIGN_IN.md). Register {APP_URL}/auth/social/{provider}/callback with each.
Route::middleware('throttle:20,1')->group(function () {
    Route::get('/auth/social/{provider}', [App\Http\Controllers\Auth\CustomerSocialLoginController::class, 'redirect'])
        ->whereIn('provider', ['google', 'facebook', 'apple'])->name('customer.social.redirect');
    Route::get('/auth/social/{provider}/callback', [App\Http\Controllers\Auth\CustomerSocialLoginController::class, 'callback'])
        ->whereIn('provider', ['google', 'facebook', 'apple'])->name('customer.social.callback');
});
// Apple answers with a cross-site form post, which arrives without the session
// cookie: this one route runs without the session and CSRF, keeps what Apple
// sent under a one-time key, and hands over to the callback (its state check
// protects it).
Route::post('/auth/social/apple/callback', [App\Http\Controllers\Auth\CustomerSocialLoginController::class, 'applePost'])
    ->withoutMiddleware([
        Illuminate\Session\Middleware\StartSession::class,
        Illuminate\View\Middleware\ShareErrorsFromSession::class,
        Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class,
    ])
    ->middleware('throttle:20,1')->name('customer.social.apple');
Route::post('/customer/forgot-password', [CustomerPortalController::class, 'forgotPassword'])
    ->middleware('throttle:5,1')
    ->name('customer.forgot-password.post');
Route::post('/customer/verify-reset-otp', [CustomerPortalController::class, 'verifyResetOtp'])
    ->middleware('throttle:10,1')
    ->name('customer.verify-reset-otp');
Route::post('/customer/reset-password', [CustomerPortalController::class, 'resetPassword'])
    ->middleware('throttle:10,1')
    ->name('customer.reset-password');

// Legacy redirects — these pages now live in the React order app
Route::redirect('/order-type', '/order/', 301);
Route::redirect('/checkout', '/order/', 301);

// Catering & events — wizard lives at /order/events (pre-order confirmation IDOR retired)
Route::redirect('/pre-order', '/order/events', 301)->name('pre-order.create');
Route::redirect('/order/pre-order', '/order/events', 301);
Route::post('/pre-order', function () {
    return redirect('/order/events', 301);
})->name('pre-order.store');

// Public token document pages — no session. WhatsApp / in-app browsers often
// hit the URL 2–3 times in parallel; StartSession locking then makes the page
// hang or look like "Too Many Requests" after refresh. Complaints POST to
// CSRF-excepted /api/* routes, so these GETs do not need a CSRF cookie.
$publicDocSkipSession = [
    Illuminate\Session\Middleware\StartSession::class,
    Illuminate\View\Middleware\ShareErrorsFromSession::class,
    Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class,
];

// Receipt pages
Route::get('/receipts/{token}', [ReceiptPageController::class, 'show'])
    ->withoutMiddleware($publicDocSkipSession)
    ->name('receipts.show');
Route::get('/receipts/{token}/pdf', [ReceiptPageController::class, 'pdf'])
    ->withoutMiddleware($publicDocSkipSession)
    ->name('receipts.pdf');
Route::post('/receipts/{token}/feedback', [ReceiptPageController::class, 'feedback'])->name('receipts.feedback');

// POS pay page — order review + terms before BML redirect (token = receipt token).
// Keep session on GET so POST→redirect flash errors still show.
Route::get('/pay/{token}', [PosPayPageController::class, 'show'])->name('pos-pay.show');
Route::post('/pay/{token}', [PosPayPageController::class, 'pay'])
    ->middleware('throttle:10,1')
    ->name('pos-pay.pay');

// Invoice public pages (no auth — token-gated)
Route::get('/invoices/{token}', [InvoicePageController::class, 'show'])
    ->withoutMiddleware($publicDocSkipSession)
    ->name('invoices.show');
Route::get('/invoices/{token}/pdf', [InvoicePageController::class, 'pdf'])
    ->withoutMiddleware($publicDocSkipSession)
    ->name('invoices.pdf');
// Pay a credit invoice online from its page (owner, 2026-10-05). Keeps the
// session so the page can say what happened; no CSRF, like the pay page.
Route::post('/invoices/{token}/pay', [InvoicePageController::class, 'pay'])
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class])
    ->middleware('throttle:10,1')
    ->name('invoices.pay');
// The customer cancels an unpaid order the kitchen has not started, from the bill (owner, 2026-11-29).
Route::post('/invoices/{token}/cancel', [InvoicePageController::class, 'cancel'])
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class])
    ->middleware('throttle:6,1')
    ->name('invoices.cancel');

// Money into the wallet by card from a staff-sent link, and the receipt once
// paid (owner, 2026-10-21). Token-gated like an invoice. The session stays on
// so the Pay button's refusals show; no CSRF, like the pay page.
Route::get('/wallet/top-up/{token}', [WalletTopUpPageController::class, 'show'])
    ->where('token', '[A-Za-z0-9]+')
    ->name('wallet-topup.show');
Route::post('/wallet/top-up/{token}/pay', [WalletTopUpPageController::class, 'pay'])
    ->where('token', '[A-Za-z0-9]+')
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class])
    ->middleware('throttle:10,1')
    ->name('wallet-topup.pay');

// A customer's credit statement with Pay online for the whole balance
// (owner, 2026-10-21). Token-gated like an invoice; the session stays on so
// the Pay button's refusals show; no CSRF, like the pay page.
Route::get('/credit/{token}', [CreditStatementPageController::class, 'show'])
    ->where('token', '[A-Za-z0-9]+')
    ->name('credit-statement.show');
Route::post('/credit/{token}/pay', [CreditStatementPageController::class, 'pay'])
    ->where('token', '[A-Za-z0-9]+')
    ->withoutMiddleware([Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class])
    ->middleware('throttle:10,1')
    ->name('credit-statement.pay');

// BML Return URL (non-authoritative — redirects to frontend)
Route::get('/payments/bml/return', [App\Http\Controllers\Api\PaymentController::class, 'bmlReturn'])->name('bml.return');

// Online Order SPA — redirect bare /order to /order/ then catch-all for React Router
Route::get('/order', function (Illuminate\Http\Request $request) {
    $target = '/order/';
    $qs = $request->getQueryString();
    if ($qs) {
        $target .= '?' . $qs;
    }

    return redirect($target);
})->name('order.redirect');

// Specific paths inside /order/* that should resolve to their canonical Blade/static equivalents
// These must be declared BEFORE the catch-all to take precedence.
Route::redirect('/order/refund-policy', '/refund', 301);
Route::redirect('/order/refund', '/refund', 301);
Route::redirect('/order/terms-and-conditions', '/terms', 301);
Route::redirect('/order/terms', '/terms', 301);
// Printed table QR codes still encode /order/view. Must sit above the SPA catch-all.
Route::redirect('/order/view', '/menu', 301);

// Short SMS links → order SPA track route (path token survives SMS clients).
Route::redirect('/t/{token}', '/order/track/{token}', 301)
    ->where('token', '[A-Za-z0-9]+')
    ->name('order.track.short');

// POS version manifest — must never be cached (iPad PWA update checks).
Route::get('/pos-version.json', function () {
    $path = public_path('pos/pos-version.json');
    abort_unless(is_file($path), 404, 'POS version file not deployed.');

    return response(file_get_contents($path), 200, [
        'Content-Type' => 'application/json; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma' => 'no-cache',
        'Expires' => '0',
    ]);
})->name('pos.version');

// Order SPA — includes /order/track/{token} (SMS) and /order/orders/{id}.
Route::get('/order/{any}', function () {
    $path = public_path('order/index.html');
    abort_if(!file_exists($path), 503, 'Order app not deployed.');

    return response(App\Domains\Content\DhivehiFont::versionLinks((string) file_get_contents($path)), 200, [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->where('any', '.*')->name('order.spa');

// Wall order board — the kitchen and cash-register screens.
//
// A plain Blade page rather than a sixth React app: no build step, so a fix
// reaches the screens through the ordinary deploy. It renders no order data
// server-side; everything comes from /api/board/orders, which needs a board
// token the screen holds in its own localStorage. Serving the shell to
// anyone is therefore safe, and it means a screen that has been unpaired
// can still show its own pairing instructions.
Route::get('/board', function () {
    return response()->view('board', [
        'siteName' => App\Models\SiteSetting::get('site_name', 'Bake & Grill'),
        'favicon' => App\Models\SiteSetting::get('favicon', '') ?: asset('favicon-32.png'),
    ])->header('Cache-Control', 'no-store, no-cache, must-revalidate')
        ->header('X-Robots-Tag', 'noindex, nofollow');
})->name('board');

// Admin Dashboard SPA — catch-all for /admin/* sub-paths
Route::get('/admin/{any}', function () {
    $path = public_path('admin/index.html');
    abort_if(!file_exists($path), 503, 'Admin app not deployed.');

    return response(App\Domains\Content\DhivehiFont::versionLinks((string) file_get_contents($path)), 200, [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->where('any', '.*')->name('admin.spa');

// KDS SPA — catch-all for /kds/* sub-paths
Route::get('/kds', function () {
    return redirect('/kds/');
})->name('kds.redirect');
Route::get('/kds/{any}', function () {
    $path = public_path('kds/index.html');
    abort_if(!file_exists($path), 503, 'KDS app not deployed.');

    return response(App\Domains\Content\DhivehiFont::versionLinks((string) file_get_contents($path)), 200, [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->where('any', '.*')->name('kds.spa');

// POS SPA — catch-all for /pos/* sub-paths
Route::get('/pos', function () {
    return redirect('/pos/');
})->name('pos.redirect');
Route::get('/pos/{any}', function () {
    $path = public_path('pos/index.html');
    abort_if(!file_exists($path), 503, 'POS app not deployed.');

    return response(App\Domains\Content\DhivehiFont::versionLinks((string) file_get_contents($path)), 200, [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->where('any', '.*')->name('pos.spa');

// Driver PWA SPA — catch-all for /driver/* sub-paths
Route::get('/driver', function () {
    return redirect('/driver/');
})->name('driver.redirect');
Route::get('/driver/{any}', function () {
    $path = public_path('driver/index.html');
    abort_if(!file_exists($path), 503, 'Driver app not deployed.');

    return response(App\Domains\Content\DhivehiFont::versionLinks((string) file_get_contents($path)), 200, [
        'Content-Type' => 'text/html; charset=utf-8',
        'Cache-Control' => 'no-store, no-cache, must-revalidate',
    ]);
})->where('any', '.*')->name('driver.spa');
