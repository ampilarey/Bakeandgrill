<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Domains\Promotions\Services\OffersService;
use App\Domains\System\Services\ServiceAvailabilityService;
use App\Models\Category;
use App\Models\Customer;
use App\Models\DailySpecial;
use App\Models\Item;
use App\Models\ItemPhoto;
use App\Models\SiteSetting;
use App\Services\SpecialPricingService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * The menu, rendered on the server.
 *
 * Two things were wrong before this page existed, and the tests here are
 * shaped around both:
 *
 *   - `/menu` was a 301 into `/order/menu`, a React route that serves a
 *     crawler `<div id="root"></div>`. The site's own Restaurant schema
 *     pointed there too, so Google was being sent to an empty page.
 *   - The dine-in QR code pointed at `/order/view`, meaning a customer at a
 *     table waited for a large JS bundle before seeing any food.
 *
 * So every assertion here is about what arrives in the HTML, before any
 * JavaScript runs. Anything that only appears after hydration has missed the
 * point of the page.
 */
class MenuPageTest extends TestCase
{
    use RefreshDatabase;

    private function category(string $name, int $sort = 1): Category
    {
        return Category::create([
            'name' => $name,
            'slug' => str()->slug($name),
            'is_active' => true,
            'sort_order' => $sort,
        ]);
    }

    private function item(Category $category, string $name, float $price = 10.0, array $attrs = []): Item
    {
        return Item::create(array_merge([
            'category_id' => $category->id,
            'name' => $name,
            'base_price' => $price,
            'sku' => 'MENU-' . strtoupper(substr(md5($name), 0, 6)),
            'is_active' => true,
            'is_available' => true,
        ], $attrs));
    }

    public function test_the_food_is_in_the_html_without_javascript(): void
    {
        // The whole reason the page exists.
        $shorteats = $this->category('Shorteats');
        $this->item($shorteats, 'Bajiya', 5);
        $this->item($shorteats, 'Cutlet', 6);

        $response = $this->get('/menu')->assertOk();

        $response->assertSee('Bajiya', false);
        $response->assertSee('Cutlet', false);
        $response->assertSee('Shorteats', false);
        $response->assertSee('MVR 5.00', false);
    }

    public function test_menu_is_no_longer_a_redirect(): void
    {
        // It used to 301 into the SPA. A route added below that redirect would
        // have been dead code, so this asserts the redirect is really gone.
        $this->category('Shorteats');

        $this->get('/menu')->assertOk();
    }

    public function test_printed_dine_in_qr_codes_still_reach_the_menu(): void
    {
        // Table QR codes were printed against /order/view. That path must keep
        // working after the dine-in menu moved to Blade — a missing redirect
        // is a dead sticker on every table.
        $this->get('/order/view')
            ->assertStatus(301)
            ->assertRedirect('/menu');
    }

    public function test_an_item_priced_by_size_never_advertises_zero(): void
    {
        // base_price stays 0 on a sized item; printing it read "MVR 0.00" on
        // other surfaces before this was fixed.
        $drinks = $this->category('Drinks');
        $coke = $this->item($drinks, 'Coke', 0, ['has_variants' => true]);
        $coke->variants()->create(['name' => 'Small', 'price' => 15, 'is_active' => true]);
        $coke->variants()->create(['name' => 'Large', 'price' => 25, 'is_active' => true]);

        $response = $this->get('/menu')->assertOk();

        $response->assertSee('MVR 15.00', false);
        $response->assertSee('From', false);
        $response->assertDontSee('MVR 0.00', false);
    }

    public function test_each_item_links_to_its_own_detail_page(): void
    {
        // Cards used to jump straight into the SPA sheet. The details now
        // live in the initial HTML at /menu/{id}; Add to order is the handoff.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);

        $this->get('/menu')
            ->assertOk()
            ->assertSee('/menu/' . $item->id, false)
            ->assertDontSee('/order/menu?item=' . $item->id, false);
    }

    public function test_a_sold_out_dish_stays_on_the_page_dimmed_and_a_retired_one_does_not(): void
    {
        // Owner, 2026-09-21: "if the item is out of stock, I want the
        // customers to see and click even though it's dimmed." A dish that
        // vanishes reads as "they don't make this"; one that is greyed reads
        // as "come back tomorrow". Retired really is gone.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Available Item', 5);
        $soldOut = $this->item($cat, 'Sold Out Item', 5, ['is_available' => false]);
        $this->item($cat, 'Retired Item', 5, ['is_active' => false]);

        $response = $this->get('/menu')->assertOk();

        $response->assertSee('Available Item', false);
        $response->assertSee('Sold Out Item', false);
        $response->assertDontSee('Retired Item', false);

        $html = $response->getContent();
        $this->assertSame(1, substr_count($html, 'data-sold-out="1"'));
        $this->assertStringContainsString('menu-card menu-card--sold-out', $html);
        $this->assertStringContainsString('<span class="menu-badge-soldout">Sold out</span>', $html);
        // Still a link: the details are what the customer taps for.
        $this->assertStringContainsString('href="/menu/' . $soldOut->id . '"', $html);
        // And the structured data says so rather than advertising it.
        $this->assertStringContainsString('https://schema.org/SoldOut', $html);
    }

    public function test_the_website_menu_reads_stock_the_way_the_order_app_does(): void
    {
        // The website used to honour only the manual toggle. A dish counted
        // out by its stock showed at full price with no badge.
        $cat = $this->category('Cakes');
        $gone = $this->item($cat, 'Last Slice', 30, [
            'track_stock' => true, 'availability_type' => 'stock_based', 'stock_quantity' => 0,
        ]);
        $this->item($cat, 'Plenty Cake', 30, [
            'track_stock' => true, 'availability_type' => 'stock_based', 'stock_quantity' => 8,
        ]);
        $snoozed = $this->item($cat, 'Resting Cake', 30, ['snoozed_until' => now()->addHours(3)]);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertSame(2, substr_count($html, 'data-sold-out="1"'));
        $this->assertStringContainsString('<span class="menu-badge-soldout">Sold out</span>', $html);
        $this->assertStringContainsString('<span class="menu-badge-soldout">Unavailable today</span>', $html);

        // The item page agrees, with the reason rather than a generic line.
        $page = $this->get('/menu/' . $gone->id)->assertOk();
        $page->assertSee('data-testid="item-unavailable"', false);
        $page->assertSee('<p>Sold out</p>', false);
        $page->assertSee('We have run out for now', false);
        // No Add to order; the only way to the order app is "Tell me when it's back" (feature 8).
        $page->assertDontSee('data-add-to-order', false);
        $page->assertSee('Tell me when it’s back', false);

        $this->get('/menu/' . $snoozed->id)->assertOk()->assertSee('<p>Unavailable today</p>', false);
    }

    public function test_event_dishes_sit_in_their_own_section_and_the_events_pill_scrolls_to_it(): void
    {
        // Owner, 2026-09-21: "events does not show item in event menu, but
        // redirect to event order page." The rail's Events entry was a bare
        // link to the wizard. Now, as in the order app, dishes filed under an
        // Events/Catering category or switched on for the catering channel
        // form an "Event & catering menu" section the entry jumps to.
        $shorteats = $this->category('Shorteats', 1);
        $events = $this->category('Events', 2);
        $this->item($shorteats, 'Bajiya', 5);
        $buffet = $this->item($events, 'Buffet for 20', 900);
        $platter = $this->item($shorteats, 'Party Platter', 250);
        \App\Models\ItemChannelAvailability::query()->updateOrCreate(
            ['item_id' => $platter->id, 'channel' => 'catering'],
            ['is_enabled' => true],
        );

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('id="cat-events"', $html);
        $this->assertStringContainsString('Event &amp; catering menu', $html);
        $this->assertStringContainsString('href="/order/events" class="btn-outline" data-testid="menu-events-plan"', $html);
        // The Events category is not a second, ordinary section.
        $this->assertStringNotContainsString('id="cat-' . $events->id . '"', $html);

        preg_match('#<section class="menu-sec menu-cat-section menu-cat-section--events".*?</section>#s', $html, $section);
        $this->assertNotEmpty($section, 'the event section must be in the HTML');
        $this->assertStringContainsString('Buffet for 20', $section[0]);
        $this->assertStringContainsString('Party Platter', $section[0]);
        $this->assertStringNotContainsString('Bajiya', $section[0]);
        $this->assertSame(1, substr_count($html, 'href="/menu/' . $buffet->id . '"'));
        $this->assertSame(1, substr_count($html, 'href="/menu/' . $platter->id . '"'));

        preg_match('#<nav class="menu-rail".*?</nav>#s', $html, $rail);
        $this->assertStringContainsString('href="#cat-events"', $rail[0]);
        $this->assertStringContainsString('aria-label="Events, 2 items"', $rail[0]);
        $this->assertStringNotContainsString('href="/order/events"', $rail[0]);

        // Structured data lists the section too (the Menu block, not the
        // layout's Restaurant one).
        preg_match_all('#<script type="application/ld\+json">(.*?)</script>#s', $html, $ld);
        $schema = collect($ld[1])
            ->map(fn ($json) => json_decode(trim($json), true))
            ->first(fn ($decoded) => ($decoded['@type'] ?? null) === 'Menu');
        $this->assertNotNull($schema);
        $names = array_column($schema['hasMenuSection'], 'name');
        $this->assertContains('Event & catering menu', $names);
        $this->assertNotContains('Events', $names);
    }

    public function test_a_shared_category_link_opens_the_full_menu_at_that_category(): void
    {
        // Owner, 2026-10-07: shared links open the full menu, positioned at
        // the category or sub-category, with a preview made from its photo.
        // (They used to open a page with that category alone.)
        $food = $this->category('Shorteats', 1);
        $drinks = $this->category('Drinks', 2);
        $hot = Category::create(['name' => 'Hot Drinks', 'slug' => 'hot-drinks', 'is_active' => true, 'sort_order' => 1, 'parent_id' => $drinks->id]);
        $cold = Category::create(['name' => 'Cold Drinks', 'slug' => 'cold-drinks', 'is_active' => true, 'sort_order' => 2, 'parent_id' => $drinks->id]);
        $this->item($food, 'Bajiya', 5);
        $this->item($hot, 'Black Tea', 10);
        $this->item($cold, 'Lime Juice', 25);

        $html = $this->get('/menu/c/drinks')->assertOk()->getContent();

        $this->assertStringContainsString('<title>Drinks – Menu – Bake &amp; Grill</title>', $html);
        $this->assertStringContainsString('data-menu-start="cat-' . $drinks->id . '"', $html);
        $this->assertStringContainsString('<meta name="description" content="Drinks: 2 dishes from MVR 10.00. Freshly made in Malé at Bake &amp; Grill.">', $html);
        // The whole menu is there, not just the category.
        $this->assertStringContainsString('Bajiya', $html);
        $this->assertStringContainsString('Black Tea', $html);
        $this->assertStringContainsString('Lime Juice', $html);
        $this->assertStringContainsString('id="cat-' . $food->id . '"', $html);
        $this->assertStringNotContainsString('menu-only-category', $html);
        $this->assertStringNotContainsString('category-neighbours', $html);
        // The rail is the menu's own: in-page anchors, main categories only.
        preg_match('#<nav class="menu-rail".*?</nav>#s', $html, $rail);
        $this->assertStringContainsString('href="#cat-' . $drinks->id . '"', $rail[0]);
        $this->assertStringNotContainsString('href="#cat-' . $hot->id . '"', $rail[0]);

        // A sub-category lands on its own label inside its parent.
        $sub = $this->get('/menu/c/cold-drinks')->assertOk()->getContent();
        $this->assertStringContainsString('data-menu-start="cat-' . $cold->id . '"', $sub);
        $this->assertStringContainsString('<meta name="description" content="Cold Drinks: 1 dish from MVR 25.00.', $sub);
        $this->assertStringContainsString('Bajiya', $sub);

        // The plain menu has no starting point.
        $this->assertStringNotContainsString('data-menu-start="', $this->get('/menu')->getContent());

        // The id works too, and an unknown category is a real 404.
        $this->get('/menu/c/' . $drinks->id)->assertOk()->assertSee('data-menu-start="cat-' . $drinks->id . '"', false);
        $this->get('/menu/c/nothing-here')->assertNotFound();
    }

    public function test_a_shared_link_previews_with_the_category_photo_or_a_dish(): void
    {
        $drinks = $this->category('Drinks', 1);
        $drinks->update(['image_url' => 'https://cdn.example.com/drinks.jpg']);
        $this->item($drinks, 'Water', 5);

        $html = $this->get('/menu/c/drinks')->assertOk()->getContent();
        $this->assertStringContainsString('<meta property="og:image" content="https://cdn.example.com/drinks.jpg">', $html);
        // Escaped once, not twice.
        $this->assertStringContainsString('<meta property="og:image:alt" content="Drinks at Bake &amp; Grill">', $html);
        $this->assertStringContainsString('<meta property="og:description" content="Drinks: 1 dish from MVR 5.00.', $html);
    }

    public function test_the_banner_and_every_sub_label_carry_a_share_button_for_their_own_link(): void
    {
        $drinks = $this->category('Drinks', 2);
        $cold = Category::create(['name' => 'Cold Drinks', 'slug' => 'cold-drinks', 'is_active' => true, 'sort_order' => 2, 'parent_id' => $drinks->id]);
        $this->item($drinks, 'Water', 5);
        $this->item($cold, 'Lime Juice', 25);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('data-share-url="http://localhost:8000/menu/c/drinks"', $html);
        $this->assertStringContainsString('aria-label="Share Drinks"', $html);
        $this->assertStringContainsString('data-share-url="http://localhost:8000/menu/c/cold-drinks"', $html);
        $this->assertStringContainsString('aria-label="Share Cold Drinks"', $html);
        // The share styles and script travel once, not once per category.
        $this->assertSame(1, substr_count($html, 'window.__shareInit = function'));
        // The script prints with the first control, so it binds the ones
        // further down the page once it has loaded (owner, 2026-10-07: the
        // sub-category Share "does nothing").
        $this->assertStringContainsString("document.addEventListener('DOMContentLoaded', window.__shareInit);", $html);
        $this->assertLessThan(
            strpos($html, 'aria-label="Share Cold Drinks"'),
            strpos($html, 'window.__shareInit = function'),
            'the sub-category Share comes after the script, which is the case the late bind covers',
        );
        // Icons, not words: the banner's Share and the label's.
        $this->assertStringContainsString('mh-share-btn', $html);
        $this->assertStringContainsString('menu-sub-share', $html);
    }

    public function test_the_other_and_event_sections_get_a_banner_a_share_button_and_a_link_like_a_category(): void
    {
        // Owner, 2026-09-21: "I need same type banner as a category and option
        // to share and open same way and option to add pic in admin to the banner."
        SiteSetting::set('menu_other_banner_image', 'https://cdn.example.com/other.jpg', 'shared');
        SiteSetting::set('menu_events_banner_image', 'https://cdn.example.com/events.jpg', 'shared');
        SiteSetting::bust();
        \App\Domains\Content\ContentResolver::bust();

        $food = $this->category('Shorteats', 1);
        $events = $this->category('Event Platters', 2);
        $this->item($food, 'Bajiya', 5);
        $this->item($events, 'Buffet for 20', 900);
        $retired = $this->category('Retired Category', 3);
        $this->item($retired, 'Orphan Item', 7);
        $retired->update(['is_active' => false]);

        $html = $this->get('/menu')->assertOk()->getContent();

        // Both sections hand the pinned banner the owner's picture and a Share.
        $this->assertStringContainsString('data-mh-img="https://cdn.example.com/other.jpg"', $html);
        $this->assertStringContainsString('data-mh-img="https://cdn.example.com/events.jpg"', $html);
        $this->assertStringContainsString('aria-label="Share Other"', $html);
        $this->assertStringContainsString('data-share-url="http://localhost:8000/menu/c/other"', $html);
        $this->assertStringContainsString('aria-label="Share Event &amp; catering"', $html);
        $this->assertStringContainsString('data-share-url="http://localhost:8000/menu/c/events"', $html);

        // Each link opens the full menu at its section.
        $other = $this->get('/menu/c/other')->assertOk()->getContent();
        $this->assertStringContainsString('<title>Other – Menu – Bake &amp; Grill</title>', $other);
        $this->assertStringContainsString('data-menu-start="cat-other"', $other);
        $this->assertStringContainsString('<meta property="og:image" content="https://cdn.example.com/other.jpg">', $other);
        $this->assertStringContainsString('Bajiya', $other);

        $ev = $this->get('/menu/c/events')->assertOk()->getContent();
        $this->assertStringContainsString('data-menu-start="cat-events"', $ev);
        $this->assertStringContainsString('<meta property="og:image" content="https://cdn.example.com/events.jpg">', $ev);
        $this->assertStringContainsString('Buffet for 20', $ev);

        // A real category with the slug "events" names the link; its dishes
        // live in the Event & catering section, so it still lands there.
        $events->update(['slug' => 'events']);
        $taken = $this->get('/menu/c/events')->assertOk()->getContent();
        $this->assertStringContainsString('<title>Event Platters – Menu – Bake &amp; Grill</title>', $taken);
        $this->assertStringContainsString('data-menu-start="cat-events"', $taken);
    }

    public function test_a_size_that_has_run_out_is_greyed_on_the_item_page(): void
    {
        $cat = $this->category('Drinks');
        $water = $this->item($cat, 'Water', 0, ['has_variants' => true]);
        $small = \App\Models\Variant::create([
            'item_id' => $water->id, 'name' => '500ml', 'price' => 10, 'is_active' => true,
            'sort_order' => 0, 'track_stock' => true, 'stock_qty' => 6,
        ]);
        $large = \App\Models\Variant::create([
            'item_id' => $water->id, 'name' => '1.5L', 'price' => 20, 'is_active' => true,
            'sort_order' => 1, 'track_stock' => true, 'stock_qty' => 0,
        ]);

        $html = $this->get('/menu/' . $water->id)->assertOk()->getContent();

        // The dish itself is on: one size is still there to pick.
        $this->assertStringNotContainsString('data-testid="item-unavailable"', $html);
        $this->assertStringContainsString('/order/menu?item=' . $water->id, $html);

        $this->assertMatchesRegularExpression(
            '/data-variant="' . $large->id . '"[^>]*disabled/s',
            $html,
        );
        $this->assertDoesNotMatchRegularExpression(
            '/data-variant="' . $small->id . '"[^>]*disabled/s',
            $html,
        );
        $this->assertStringContainsString('Sold out', $html);
        $this->assertStringContainsString('MVR 10.00', $html);
        $this->assertStringNotContainsString('MVR 20.00', $html);
    }

    public function test_an_item_whose_category_is_gone_is_still_shown(): void
    {
        // An item nobody can find is indistinguishable from one that does not
        // exist. Silently dropping stock off the menu is the worse failure.
        $live = $this->category('Shorteats');
        $this->item($live, 'Bajiya', 5);

        $hidden = $this->category('Retired Category');
        $orphan = $this->item($hidden, 'Orphan Item', 7);
        $hidden->update(['is_active' => false]);

        $response = $this->get('/menu')->assertOk();

        $response->assertSee('Bajiya', false);
        $response->assertSee('Orphan Item', false);
        // Grouped under a neutral heading rather than the retired category —
        // "Other", the same word the order app uses (owner, 2026-09-21:
        // "others or more?").
        $response->assertDontSee('Retired Category', false);
        $response->assertSee('id="cat-other"', false);
        $response->assertSee('>Other</h2>', false);
        $response->assertDontSee('>More<', false);
    }

    public function test_categories_follow_menu_order(): void
    {
        $drinks = $this->category('Drinks', 2);
        $food = $this->category('Shorteats', 1);
        $this->item($drinks, 'Coke', 15);
        $this->item($food, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertLessThan(
            strpos($html, 'Drinks'),
            strpos($html, 'Shorteats'),
            'sort_order 1 must render before sort_order 2',
        );
    }

    // ── Layout: the rail, the bands, the outline ──────────────────────────

    /** Just the menu, without the shared header/footer chrome around it. */
    private function menuShell(): string
    {
        $html = $this->get('/menu')->assertOk()->getContent();

        $start = strpos($html, '<div class="menu-shell"');
        $end = strpos($html, '<div class="menu-cta">');
        $this->assertNotFalse($start, 'the menu shell must be in the HTML');
        $this->assertNotFalse($end, 'the closing CTA must follow the menu');

        return substr($html, $start, $end - $start);
    }

    private function itemCard(string $html, int $itemId): string
    {
        preg_match(
            // The card carries filter data attributes now, so match the open
            // tag loosely rather than pinning it to `class="menu-card">`.
            '#<article class="menu-card"[^>]*>(?:(?!</article>).)*href="/menu/' . $itemId . '".*?</article>#s',
            $html,
            $card,
        );
        $this->assertNotEmpty($card, 'the item card must be in the HTML');

        return $card[0];
    }

    public function test_the_rail_lists_every_section_with_its_count(): void
    {
        // Mirrors the order app's left category rail. The count is what tells
        // someone whether a section is worth the tap.
        $shorteats = $this->category('Shorteats', 1);
        $this->item($shorteats, 'Bajiya', 5);
        $this->item($shorteats, 'Cutlet', 6);
        $drinks = $this->category('Drinks', 2);
        $this->item($drinks, 'Coke', 15);

        $html = $this->get('/menu')->assertOk()->getContent();

        preg_match('#<nav class="menu-rail".*?</nav>#s', $html, $rail);
        $this->assertNotEmpty($rail, 'the category rail must be in the HTML');

        $this->assertStringContainsString('href="#cat-' . $shorteats->id . '"', $rail[0]);
        $this->assertStringContainsString('href="#cat-' . $drinks->id . '"', $rail[0]);
        // Spoken as "Shorteats 3" without this — the numeral needs a noun.
        $this->assertStringContainsString('aria-label="Shorteats, 2 items"', $rail[0]);
        $this->assertStringContainsString('aria-label="Drinks, 1 item"', $rail[0]);
    }

    public function test_the_rail_ends_with_an_events_pill(): void
    {
        // Same last-on-rail shortcut as the order app. The wizard is an SPA
        // page, so this is a real path, not an in-page hash.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();
        preg_match('#<nav class="menu-rail".*?</nav>#s', $html, $rail);
        $this->assertNotEmpty($rail, 'the category rail must be in the HTML');

        preg_match_all('#<a\s[^>]*href="([^"]+)"#', $rail[0], $hrefs);
        $this->assertNotEmpty($hrefs[1]);
        $this->assertSame('/order/events', end($hrefs[1]));
        $this->assertStringContainsString('data-testid="cat-rail-events"', $rail[0]);
        $this->assertStringContainsString('aria-label="Events"', $rail[0]);
        $this->assertMatchesRegularExpression('#<span class="menu-rail-label">Events</span>#', $rail[0]);
        $this->assertMatchesRegularExpression('#<span class="menu-rail-thumb"#', $rail[0]);
    }

    public function test_the_rail_spy_skips_hrefs_that_are_not_page_anchors(): void
    {
        // Without this, a tap on the Events link looks up id="/order/events".
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();
        $this->assertStringContainsString("if (!href || href.charAt(0) !== '#') return null;", $html);
    }

    public function test_a_category_without_art_never_renders_an_empty_image(): void
    {
        // src="" re-requests the page itself in some browsers, and shows a
        // broken-image glyph in the band either way.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $shell = $this->menuShell();

        // Scoped to the menu itself: the shared layout renders the brand logo
        // with an empty src when no logo setting is stored, which is its own
        // problem and would make this assertion fail for the wrong reason.
        $this->assertStringNotContainsString('src=""', $shell);
        $this->assertStringNotContainsString('srcset=""', $shell);
        // The section still hands the banner a look: its own tint, no photo.
        $this->assertMatchesRegularExpression(
            '#<section class="menu-sec menu-cat-section" id="cat-' . $cat->id . '" data-mh-name="Shorteats" data-mh-count="1" data-mh-tint="linear-gradient[^"]*">#',
            $shell,
        );
    }

    public function test_a_gallery_photo_wins_over_the_stale_main_image(): void
    {
        // The order app reads item.photos. /menu used to read image_url only,
        // so a gallery upload left the old main image (or the placeholder) on
        // the dine-in page.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5, [
            'image_url' => 'https://cdn.example.com/old-main.jpg',
        ]);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/gallery-other.jpg',
            'sort_order' => 1,
            'is_primary' => false,
        ]);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/gallery-primary.jpg',
            'thumb_url' => 'https://cdn.example.com/gallery-primary-thumb.jpg',
            'sort_order' => 2,
            'is_primary' => true,
        ]);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('gallery-primary-thumb.jpg', $card);
        $this->assertStringNotContainsString('old-main.jpg', $card);
        $this->assertStringNotContainsString('gallery-other.jpg', $card);
    }

    public function test_a_video_first_gallery_renders_the_poster_not_the_file(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/clip.mp4',
            'media_type' => 'video',
            'poster_url' => 'https://cdn.example.com/poster.jpg',
            'sort_order' => 1,
            'is_primary' => true,
        ]);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('poster.jpg', $card);
        $this->assertStringNotContainsString('clip.mp4', $card);
    }

    public function test_an_empty_gallery_falls_back_to_the_item_image(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5, [
            'image_url' => 'https://cdn.example.com/main.jpg',
            'thumb_url' => 'https://cdn.example.com/main-thumb.jpg',
        ]);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('main-thumb.jpg', $card);
    }

    public function test_no_item_image_falls_back_to_the_site_default_then_the_flame(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);
        SiteSetting::set('default_item_image', '/storage/site/default_item.jpg', 'shared');

        $withDefault = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);
        $this->assertStringContainsString('storage/site/default_item.jpg', $withDefault);

        SiteSetting::set('default_item_image', '', 'shared');
        $plain = $this->item($cat, 'Cutlet', 6);
        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $plain->id);
        // The quiet brand tile, not the plate emoji (UI audit, 2026-10-10).
        $this->assertStringContainsString('/brand/flame-mark.svg', $card);
        $this->assertStringNotContainsString('🍽', $card);
        $this->assertStringNotContainsString('src=""', $card);
    }

    public function test_the_stand_in_logo_is_shown_whole_on_the_item_page(): void
    {
        // The hero crops to fill, which is right for a plate of food and wrong
        // for the logo: at that aspect it slices the flame off the top and the
        // wordmark off the bottom. An item with no photo showed exactly that.
        $cat = $this->category('Drinks');
        $item = $this->item($cat, 'Coke', 15);
        SiteSetting::set('default_item_image', '/storage/site/default_item.jpg', 'shared');

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        // Matched on the element, not anywhere in the page: the modifier also
        // appears in the stylesheet, so a bare string search passes with or
        // without the fix.
        $this->assertMatchesRegularExpression(
            '#<div class="menu-item-hero [^"]*menu-item-hero--placeholder#',
            $html,
            'the hero element must carry the modifier',
        );
        $this->assertMatchesRegularExpression(
            '#\.menu-item-hero--placeholder img\s*\{[^}]*object-fit:\s*contain#',
            $html,
            'the stand-in must be contained, not cropped',
        );
        // Contained on the default cream hero, the logo's own black square
        // reads as a box floating in the panel. The backdrop matches it.
        $this->assertMatchesRegularExpression(
            '#\.menu-item-hero--placeholder\s*\{[^}]*background:[^}]*#',
            $html,
            'the placeholder hero needs a backdrop matching the stand-in',
        );
    }

    /** Owner, 2026-10-07 ("option 1"): the opened item draws the no-photo tile with the moving logo; the cards stay still. */
    public function test_an_opened_item_with_no_photo_shows_the_moving_logo_tile(): void
    {
        $cat = $this->category('Drinks');
        $item = $this->item($cat, 'Coke', 15);
        SiteSetting::set('default_item_image', '/brand/default-item-image.png', 'shared');
        SiteSetting::bust();

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();
        $this->assertMatchesRegularExpression('#<div class="bgl-tile">\s*(?:<style>.*?</style>\s*)?<svg class="bgl bgl--light"[^>]*aria-label="Coke"#s', $html);
        $this->assertStringContainsString('[data-theme="dark"] .bgl.bgl--light .bgl-t{fill:#1C1408}', $html, 'dark lettering on the cream tile in dark mode');
        $this->assertStringContainsString('id="bgl-fire-tile"', $html);

        // The sheet the menu grid opens is the same page body.
        $sheet = $this->get('/menu/' . $item->id, ['X-Menu-Sheet' => '1'])->assertOk()->getContent();
        $this->assertStringContainsString('<div class="bgl-tile">', $sheet);

        // The cards keep the still picture.
        $this->assertStringNotContainsString('bgl-tile', $this->get('/menu')->assertOk()->getContent());

        // A stand-in uploaded in Admin shows as before.
        SiteSetting::set('default_item_image', '/storage/site/default_item.jpg', 'shared');
        SiteSetting::bust();
        $custom = $this->get('/menu/' . $item->id)->assertOk()->getContent();
        $this->assertStringNotContainsString('<div class="bgl-tile">', $custom);
        $this->assertStringContainsString('/storage/site/default_item.jpg', $custom);
    }

    public function test_a_real_photo_still_fills_the_item_hero(): void
    {
        // The complement, so the fix cannot quietly letterbox every photo.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5, [
            'image_url' => 'https://cdn.example.com/bajiya.jpg',
            'thumb_url' => 'https://cdn.example.com/bajiya-thumb.jpg',
        ]);
        SiteSetting::set('default_item_image', '/storage/site/default_item.jpg', 'shared');

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        // The opened dish draws the full-size photo, never the card's small copy (photo audit, 2026-12-11).
        $this->assertMatchesRegularExpression('#<img src="https://cdn\.example\.com/bajiya\.jpg"#', $html);
        $this->assertDoesNotMatchRegularExpression(
            '#<div class="menu-item-hero [^"]*menu-item-hero--placeholder#',
            $html,
            'a real photo must not be letterboxed',
        );
    }

    public function test_the_primary_action_is_actually_styled_as_a_button(): void
    {
        // .btn-primary was defined only inside home.blade.php's own <style>,
        // so every other page using the class rendered it as plain body text.
        // On the item page that meant "Add to order" looked like a sentence
        // beside a pill-shaped "View cart" — the secondary read as the action.
        // Asserting the class is present is not enough; it always was.
        $cat = $this->category('Drinks');
        $item = $this->item($cat, 'Coke', 15);

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        $this->assertStringContainsString('class="btn-primary"', $html);
        $this->assertMatchesRegularExpression(
            '#\.btn-primary\s*\{[^}]*background:\s*var\(--amber\)#',
            $html,
            'the primary button must carry its own styling on this page',
        );
        $this->assertMatchesRegularExpression(
            '#\.btn-outline\s*\{[^}]*border:#',
            $html,
            'the secondary button must be styled here too',
        );
    }

    public function test_the_menu_page_primary_action_is_styled_too(): void
    {
        // Same root cause, same page family: "Start your order" at the foot of
        // /menu was bare text for exactly the same reason.
        $this->category('Shorteats');

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertMatchesRegularExpression(
            '#\.btn-primary\s*\{[^}]*background:\s*var\(--amber\)#',
            $html,
        );
    }

    public function test_an_auto_promoted_item_shows_its_discount_on_the_web_menu(): void
    {
        // The web menu used to read only the daily-special rows, so an item
        // discounted by an item-level auto-promotion was advertised here at
        // full price while the ordering app and the till both charged less.
        // Two prices for one item is an argument at the counter.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 10);

        $promo = \App\Models\Promotion::create([
            'name' => 'Half price bajiya',
            'type' => 'percentage',
            'discount_value' => 50,
            'is_active' => true,
            'auto_apply' => true,
        ]);
        \App\Models\PromotionTarget::create([
            'promotion_id' => $promo->id,
            'target_type' => 'item',
            'target_id' => $item->id,
        ]);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('MVR 5.00', $card, 'the discounted price must be shown');
        $this->assertStringContainsString('MVR 10.00', $card, 'and the original struck through beside it');
    }

    public function test_the_item_page_agrees_with_the_menu_on_an_auto_promotion(): void
    {
        // Same resolver on both pages, so a customer who taps through from the
        // listing does not watch the price change under them.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 10);

        $promo = \App\Models\Promotion::create([
            'name' => 'Half price bajiya',
            'type' => 'percentage',
            'discount_value' => 50,
            'is_active' => true,
            'auto_apply' => true,
        ]);
        \App\Models\PromotionTarget::create([
            'promotion_id' => $promo->id,
            'target_type' => 'item',
            'target_id' => $item->id,
        ]);

        $this->get('/menu/' . $item->id)->assertOk()->assertSee('MVR 5.00', false);
    }

    public function test_an_undiscounted_item_shows_no_struck_through_price(): void
    {
        // The complement: the map must not invent a "was" where nothing is
        // discounted, or every item would look like it were on offer.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Cutlet', 7);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('MVR 7.00', $card);
        $this->assertStringNotContainsString('menu-card-was', $card);
    }

    public function test_the_page_has_a_heading_outline_a_crawler_can_follow(): void
    {
        // A category with no subcategory must not skip a level: h1 → h2 → h3.
        // h4 is only for items under a subcategory heading (the other test).
        // Most categories here have no subcategory, so a fixed h4 skipped a
        // level on nearly every card.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        preg_match('#<div class="menu-main">.*#s', $html, $main);
        $this->assertNotEmpty($main);

        $this->assertMatchesRegularExpression('#<h2[^>]*>\s*Shorteats\s*</h2>#', $main[0]);
        $this->assertMatchesRegularExpression('#<h3 class="menu-card-name"[^>]*>Bajiya</h3>#', $main[0]);
    }

    public function test_a_subcategory_sits_inside_its_parent_and_is_a_button_under_the_banner(): void
    {
        // Owner, 2026-10-07: "keep the main category in the rail and sub
        // category below the banner ... when scrolled all the items shows".
        $parent = $this->category('Grill', 1);
        $child = Category::create([
            'parent_id' => $parent->id,
            'name' => 'Wraps',
            'slug' => 'wraps',
            'is_active' => true,
            'sort_order' => 1,
        ]);
        $this->item($parent, 'Chicken Plate', 40);
        $this->item($child, 'Chicken Wrap', 25);

        $html = $this->get('/menu')->assertOk()->getContent();

        // The rail: the parent only.
        preg_match('#<nav class="menu-rail".*?</nav>#s', $html, $rail);
        $this->assertStringContainsString('aria-label="Grill, 2 items"', $rail[0]);
        $this->assertStringNotContainsString('#cat-' . $child->id, $rail[0]);
        $this->assertStringNotContainsString('menu-rail-sub', $rail[0]);

        // Under the banner, a button for the parent's own dishes and one for
        // the sub-category.
        preg_match('#<nav class="mh-chips[^"]*" data-sec="cat-' . $parent->id . '".*?</nav>#s', $html, $chips);
        $this->assertNotEmpty($chips, 'the sub-category buttons must be in the HTML');
        $this->assertMatchesRegularExpression('#href="\#cat-' . $parent->id . '-items" data-target="cat-' . $parent->id . '-items"\s*>Grill<em>1</em></a>#', $chips[0]);
        $this->assertMatchesRegularExpression('#href="\#cat-' . $child->id . '" data-target="cat-' . $child->id . '"\s*>Wraps<em>1</em></a>#', $chips[0]);

        // The list: one section, its dishes in labelled blocks.
        preg_match('#<div class="menu-main">.*#s', $html, $main);
        $this->assertMatchesRegularExpression('#<h2[^>]*>\s*Grill\s*</h2>#', $main[0]);
        $this->assertMatchesRegularExpression('#<h3 class="menu-subcat-title"[^>]*>Wraps<span class="menu-subcat-count">1 item</span></h3>#', $main[0]);
        $this->assertMatchesRegularExpression('#<h4 class="menu-card-name"[^>]*>Chicken Wrap</h4>#', $main[0]);
        $this->assertMatchesRegularExpression(
            '#<div class="menu-subcat-block menu-subcat-block--titled" id="cat-' . $child->id . '">\s*(\{\{--.*?--\}\}\s*)?<div class="menu-subcat-head">\s*<h3 class="menu-subcat-title"#s',
            $main[0],
        );
        $this->assertStringContainsString('id="cat-' . $parent->id . '-items"', $main[0]);
        // The row floats under the banner; the page keeps room for it at the
        // top because the first section has one.
        $this->assertStringContainsString('<div class="mh has-row mh--room" data-mh', $html);
        $this->assertStringContainsString('<div class="mh-under">', $html);
    }

    public function test_the_first_section_photo_sits_whole_above_the_strip(): void
    {
        $cat = $this->category('Hedhika', 1);
        $cat->update(['image_url' => 'https://cdn.example.com/hedhika-banner.jpg']);
        $this->item($cat, 'Bajiya', 4);

        $html = $this->get('/menu')->assertOk()->getContent();

        // The first section's 7:3 photo, whole, above the strip: it scrolls
        // away with the page while the strip stays (owner, 2026-10-22: a strip
        // that grew to the photo and folded back was "not smooth"). The
        // sentinel just above the head tells the script when it is pinned.
        $this->assertStringContainsString('<div class="mh-sentinel" data-mh-sentinel aria-hidden="true"></div>', $html);
        $this->assertStringContainsString("<div class=\"mh-hero\" style=\"--mh-hero-img: url('https://cdn.example.com/hedhika-banner.jpg')\" aria-hidden=\"true\"></div>", $html);
        $this->assertMatchesRegularExpression('#<div class="mh-banner" style="--mh-tint: linear-gradient[^"]*">#', $html);
        $this->assertStringNotContainsString('mh-shade', $html);
    }

    public function test_a_category_with_one_block_gets_no_buttons(): void
    {
        $cat = $this->category('Drinks', 1);
        $this->item($cat, 'Water', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringNotContainsString('data-sec="cat-' . $cat->id . '" aria-label="Sections of', $html);
        // No row means no strip under the banner (owner, 2026-10-07).
        $this->assertStringContainsString('<div class="mh" data-mh', $html);
        // The banner is drawn for the first section before any script runs.
        // No photo: the strip wears the section's tint, and there is no cover
        // photo above it (owner, 2026-10-22).
        $this->assertMatchesRegularExpression('#<div class="mh-banner mh-banner--plain" style="--mh-tint: linear-gradient[^"]*">#', $html);
        $this->assertStringNotContainsString('class="mh-hero"', $html);
        $this->assertMatchesRegularExpression('#<div class="mh-title"><span\s*>Drinks</span></div>#', $html);
        $this->assertStringContainsString('<span class="mh-count">1 item</span>', $html);
    }

    public function test_an_active_special_shows_the_discounted_price_and_the_original(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 10);
        DailySpecial::create([
            'item_id' => $item->id,
            'is_active' => true,
            'start_date' => today()->toDateString(),
            'end_date' => today()->toDateString(),
            'special_price' => 7,
            'badge_label' => 'Today',
        ]);
        app(SpecialPricingService::class)->bustCache();
        app(OffersService::class)->bustCache();

        $html = $this->get('/menu')->assertOk()->getContent();

        $card = $this->itemCard($html, $item->id);
        $this->assertStringContainsString('MVR 7.00', $card);
        $this->assertMatchesRegularExpression('#<s class="menu-card-price-was">MVR 10.00</s>#', $card);
    }

    public function test_an_active_offer_renders_with_a_rail_pill(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 10);
        DailySpecial::create([
            'item_id' => $item->id,
            'is_active' => true,
            'start_date' => today()->toDateString(),
            'end_date' => today()->toDateString(),
            'discount_pct' => 20,
            'badge_label' => '20% OFF',
        ]);
        app(SpecialPricingService::class)->bustCache();
        app(OffersService::class)->bustCache();

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('id="menu-view-offers"', $html);
        $this->assertStringContainsString('data-testid="menu-offers-pill"', $html);
        $this->assertStringContainsString('20% OFF', $html);
    }

    /**
     * Owner, 2026-09-21: "Is there any specific category to show at the top
     * of the menu?" A ticked item leads the page under the owner's heading,
     * with a rail entry, and still sits in its own category.
     */
    public function test_featured_items_lead_the_menu_under_the_owners_heading(): void
    {
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 10, ['is_featured' => true]);
        $this->item($cat, 'Cutlet', 8);
        SiteSetting::set('menu_featured_title', 'Favourites', 'shared');

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('id="menu-view-featured"', $html);
        $this->assertStringContainsString('data-testid="menu-featured-pill"', $html);
        $this->assertStringContainsString('aria-label="Favourites, 1 item"', $html);
        $this->assertStringContainsString('<h2 class="visually-hidden">Favourites</h2>', $html);
        $this->assertStringContainsString('data-mh-name="Favourites"', $html);
        // The strip comes before the first category, and the dish is in both.
        $this->assertLessThan(strpos($html, 'id="cat-' . $cat->id . '"'), strpos($html, 'id="menu-view-featured"'));
        $this->assertSame(2, substr_count($html, '>Bajiya<'));
        $this->assertSame(1, substr_count($html, '>Cutlet<'));
    }

    public function test_the_featured_strip_is_absent_with_nothing_ticked(): void
    {
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Cutlet', 8);

        $html = $this->get('/menu')->assertOk()->getContent();
        $this->assertStringNotContainsString('id="menu-view-featured"', $html);
        $this->assertStringNotContainsString('data-testid="menu-featured-pill"', $html);

        // A shared category link opens the full menu, picks and all.
        $this->item($cat, 'Bajiya', 10, ['is_featured' => true]);
        $html = $this->get('/menu/c/shorteats')->assertOk()->getContent();
        $this->assertStringContainsString('id="menu-view-featured"', $html);
        $this->assertStringContainsString('Chef&#039;s picks', $this->get('/menu')->getContent());
    }

    /**
     * Owner, 2026-09-21: complaint details "shortly" in the menu. One quiet
     * line under the food, with the owner's wording and a link tagged as
     * coming from the menu; never on a card or in the rail.
     */
    public function test_the_menu_ends_with_the_complaint_line(): void
    {
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 10);
        SiteSetting::set('complaint_prompt_text', 'Something wrong? Say so.', 'shared');

        $html = $this->get('/menu')->assertOk()->getContent();
        $this->assertStringContainsString('data-testid="menu-complain"', $html);
        $this->assertStringContainsString('Something wrong? Say so.', $html);
        $this->assertStringContainsString('href="/complain?from=menu"', $html);
        $this->assertSame(1, substr_count($html, 'from=menu'));
        $this->assertLessThan(strpos($html, 'data-testid="menu-complain"'), strpos($html, '>Bajiya<'));

        // A category's own page carries it too.
        $this->get('/menu/c/shorteats')->assertOk()->assertSee('data-testid="menu-complain"', false);
    }

    public function test_without_offers_the_section_and_pill_are_absent(): void
    {
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringNotContainsString('id="menu-view-offers"', $html);
        $this->assertStringNotContainsString('data-testid="menu-offers-pill"', $html);
    }

    public function test_an_offer_card_shows_the_same_gallery_photo_as_the_item_card(): void
    {
        // OffersService fills image_url from display_image_url — the main
        // image. Left alone, an offer would show exactly the stale photo the
        // item cards were fixed to stop showing.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 10, [
            'image_url' => 'https://cdn.example.com/old-main.jpg',
        ]);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/gallery-full.jpg',
            'thumb_url' => 'https://cdn.example.com/gallery-thumb.jpg',
            'is_primary' => true,
            'sort_order' => 0,
            'media_type' => 'image',
        ]);
        DailySpecial::create([
            'item_id' => $item->id,
            'is_active' => true,
            'start_date' => today()->toDateString(),
            'end_date' => today()->toDateString(),
            'special_price' => 7,
            'badge_label' => 'Today',
        ]);
        app(SpecialPricingService::class)->bustCache();
        app(OffersService::class)->bustCache();

        $html = $this->get('/menu')->assertOk()->getContent();
        preg_match('#<section class="menu-sec menu-offers" id="menu-view-offers".*?</section>#s', $html, $offers);
        $this->assertNotEmpty($offers, 'the offers section must be in the HTML');

        $this->assertStringContainsString('gallery-thumb.jpg', $offers[0]);
        $this->assertStringNotContainsString('old-main.jpg', $offers[0]);
        $this->assertStringNotContainsString('src=""', $offers[0]);
    }

    public function test_structured_data_carries_the_full_photo_not_the_card_thumbnail(): void
    {
        // The card asks for a 400px thumb because it draws a 132px circle.
        // Google wants a large image for rich results, so reusing the card's
        // choice in the schema was a quiet downgrade on what it used to send.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/gallery-full.jpg',
            'thumb_url' => 'https://cdn.example.com/gallery-thumb.jpg',
            'is_primary' => true,
            'sort_order' => 0,
            'media_type' => 'image',
        ]);

        $html = $this->get('/menu')->assertOk()->getContent();

        $card = $this->itemCard($html, $item->id);
        $this->assertStringContainsString('gallery-thumb.jpg', $card, 'the card wants the thumb');

        preg_match_all('#<script type="application/ld\+json">(.*?)</script>#s', $html, $matches);
        $menu = null;
        foreach ($matches[1] as $json) {
            $decoded = json_decode(trim($json), true);
            if (($decoded['@type'] ?? null) === 'Menu') {
                $menu = $decoded;
            }
        }
        $this->assertNotNull($menu, 'a Menu block must be present');

        $this->assertSame(
            'https://cdn.example.com/gallery-full.jpg',
            $menu['hasMenuSection'][0]['hasMenuItem'][0]['image'],
        );
    }

    public function test_a_new_item_is_badged_an_old_one_is_not_and_the_cap_holds(): void
    {
        $cat = $this->category('Shorteats');
        $fresh = $this->item($cat, 'Fresh Cutlet', 6);
        $fresh->forceFill(['created_at' => now()->subDay()])->save();
        $stale = $this->item($cat, 'Old Cutlet', 6);
        $stale->forceFill(['created_at' => now()->subDays(60)])->save();

        $html = $this->get('/menu')->assertOk()->getContent();
        $this->assertStringContainsString('class="menu-badge-new"', $html);
        $this->assertEquals(1, substr_count($html, 'class="menu-badge-new"'));

        $many = $this->category('Grill', 2);
        for ($i = 1; $i <= 20; $i++) {
            $item = $this->item($many, 'New Plate ' . $i, 12);
            $item->forceFill(['created_at' => now()->subDay()->addSeconds($i)])->save();
        }

        $capped = $this->get('/menu')->assertOk()->getContent();
        $this->assertSame(12, substr_count($capped, 'class="menu-badge-new"'));
    }

    public function test_the_whole_card_is_the_link_not_a_caption_beside_it(): void
    {
        // The photo is the biggest thing on the card; a separate "Order →"
        // caption made the small text the only tap target. The heart is a
        // sibling (a button inside an <a> is invalid), so the card itself
        // is the positioned box and the <a> covers it via ::after.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();
        $card = $this->itemCard($html, $item->id);

        $this->assertMatchesRegularExpression(
            '#<article class="menu-card"[^>]*>\s*<a class="menu-card-link" href="/menu/' . $item->id . '">\s*<div class="menu-card-circle">#',
            $html,
        );
        $this->assertMatchesRegularExpression(
            '#\.menu-card-link::after\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0#s',
            $html,
        );
        $this->assertMatchesRegularExpression(
            '#<a class="menu-card-link" href="/menu/' . $item->id . '">.*?</a>\s*<a class="menu-fav"#s',
            $card,
        );
    }

    // ── What search engines get ───────────────────────────────────────────

    public function test_it_publishes_menu_structured_data(): void
    {
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        preg_match_all('#<script type="application/ld\+json">(.*?)</script>#s', $html, $matches);
        $this->assertNotEmpty($matches[1], 'the page must carry JSON-LD');

        $menu = null;
        foreach ($matches[1] as $json) {
            $decoded = json_decode(trim($json), true);
            // A block that does not parse is worth nothing and nobody reports it.
            $this->assertIsArray($decoded, 'every JSON-LD block must be valid JSON');
            if (($decoded['@type'] ?? null) === 'Menu') {
                $menu = $decoded;
            }
        }

        $this->assertNotNull($menu, 'a Menu block must be present');
        $this->assertSame('Shorteats', $menu['hasMenuSection'][0]['name']);

        $first = $menu['hasMenuSection'][0]['hasMenuItem'][0];
        $this->assertSame('Bajiya', $first['name']);
        $this->assertSame('5.00', $first['offers']['price']);
        $this->assertSame('MVR', $first['offers']['priceCurrency']);
    }

    public function test_the_restaurant_schema_points_at_a_page_a_crawler_can_read(): void
    {
        // It used to say hasMenu: /order — the SPA, which serves an empty div.
        $this->category('Shorteats');

        $html = $this->get('/')->assertOk()->getContent();

        preg_match_all('#<script type="application/ld\+json">(.*?)</script>#s', $html, $matches);
        $restaurant = null;
        foreach ($matches[1] as $json) {
            $decoded = json_decode(trim($json), true);
            if (($decoded['@type'] ?? null) === 'Restaurant') {
                $restaurant = $decoded;
            }
        }

        // Decoded rather than string-matched: @json escapes slashes, so the
        // raw HTML reads "http:\/\/…" and a literal comparison would fail
        // while the schema is perfectly correct.
        $this->assertNotNull($restaurant, 'the Restaurant block must be present');
        $this->assertSame(url('/menu'), $restaurant['hasMenu']);
    }

    public function test_the_sitemap_advertises_it(): void
    {
        $this->get('/sitemap.xml')
            ->assertOk()
            ->assertSee('<loc>' . url('/menu') . '</loc>', false);
    }

    // ── Edge cases ────────────────────────────────────────────────────────

    public function test_an_empty_menu_says_so_rather_than_breaking(): void
    {
        $this->get('/menu')
            ->assertOk()
            ->assertSee('being updated', false);
    }

    public function test_it_carries_no_service_or_opening_hours_notice(): void
    {
        // Owner decision, 2026-08-22. This page briefly rendered the shared
        // service banner: accurate, and removed anyway. The ordering window is
        // narrower than the opening hours, so "Online ordering is currently
        // closed" sat above the menu most of the day. Ordering state belongs
        // where someone tries to order.
        //
        // Asserted with the gate actually shut, because a test that only
        // passes while everything is available proves nothing.
        $this->category('Shorteats');
        app(ServiceAvailabilityService::class)->setState('online_ordering', [
            'status' => 'unavailable',
            'public_message' => 'Online ordering is currently closed.',
            'reason_type' => 'operational_pause',
        ]);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringNotContainsString('site-service-banner', $html);
        $this->assertStringNotContainsString('Online ordering is currently closed.', $html);
    }

    public function test_the_food_starts_at_the_top_but_the_h1_survives(): void
    {
        // The hero band — eyebrow, "Everything we make", tagline — was removed
        // on the owner's call: it pushed the food most of a screen down on a
        // phone, which is what this page exists to avoid.
        //
        // The <h1> stayed, visually hidden. It is the page's only level-one
        // heading, so dropping it would start the outline at h2 and leave a
        // search result with nothing to title the page. That distinction is
        // invisible on screen, which is exactly why it needs a test.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringNotContainsString('menu-hero', $html);
        $this->assertStringNotContainsString('Everything we make', $html);

        $this->assertMatchesRegularExpression(
            '#<h1 class="visually-hidden">.*?</h1>#s',
            $html,
            'the page must keep exactly one h1, even if nothing draws it',
        );
        // Hidden, not removed from the accessibility tree.
        $this->assertMatchesRegularExpression('#\.visually-hidden\s*\{[^}]*clip-path#', $html);
        $this->assertDoesNotMatchRegularExpression('#\.visually-hidden\s*\{[^}]*display:\s*none#', $html);

        $this->assertSame(1, substr_count($html, '<h1'), 'exactly one h1 on the page');
    }

    // ── Filtering ─────────────────────────────────────────────────────────

    public function test_every_card_carries_what_the_search_needs_to_match(): void
    {
        // Filtering happens in the browser over cards that are already in the
        // HTML, so the page has to ship the haystack with them.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5, [
            'name_dv' => 'ބަޖިޔާ',
            'short_description' => 'Crispy tuna pastry',
            'dietary_tags' => ['Gluten Free', 'halal'],
        ]);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('data-search="', $card);
        $this->assertStringContainsString('bajiya', $card);
        $this->assertStringContainsString('crispy tuna pastry', $card);
        // A Dhivehi visitor on a Latin keyboard must still find the item, so
        // the English name is in the haystack whatever the page locale.
        $this->assertStringContainsString('ބަޖިޔާ', $card);
        // "Gluten Free" and "gluten-free" have to be the same thing.
        $this->assertMatchesRegularExpression('#data-diet="[^"]*gluten-free#', $card);
        $this->assertMatchesRegularExpression('#data-diet="[^"]*halal#', $card);
    }

    public function test_it_only_offers_chips_that_can_match_something(): void
    {
        // A chip for a tag nothing carries always returns an empty menu, which
        // is worse than not offering it. Production has five items and no tags
        // at all, so this is the live case, not a hypothetical.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        // Search always earns its place; the chips do not.
        $this->assertStringContainsString('id="menuSearch"', $html);
        $this->assertStringNotContainsString('data-filter="diet:', $html);
        $this->assertStringNotContainsString('data-filter="special"', $html);

        $this->item($cat, 'Veg Cutlet', 6, ['dietary_tags' => ['vegetarian']]);
        $withTag = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('data-filter="diet:vegetarian"', $withTag);
        $this->assertStringContainsString('🥬 Vegetarian', $withTag);
    }

    public function test_a_discounted_item_is_marked_so_the_offers_chip_can_find_it(): void
    {
        $cat = $this->category('Shorteats');
        $plain = $this->item($cat, 'Cutlet', 6);
        $discounted = $this->item($cat, 'Bajiya', 10);
        DailySpecial::create([
            'item_id' => $discounted->id,
            'is_active' => true,
            'start_date' => today()->toDateString(),
            'end_date' => today()->toDateString(),
            'special_price' => 7,
            'badge_label' => 'Today',
        ]);
        app(SpecialPricingService::class)->bustCache();
        app(OffersService::class)->bustCache();

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('data-filter="special"', $html);
        $this->assertStringContainsString('data-special="1"', $this->itemCard($html, $discounted->id));
        $this->assertStringNotContainsString('data-special="1"', $this->itemCard($html, $plain->id));
    }

    public function test_the_toolbar_offers_the_same_controls_as_the_order_app(): void
    {
        // Search button, A–Z / price sorts, Grid / List — the order app's
        // FilterChipsRow and view toggle, ported.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('id="menuSearchToggle"', $html);
        $this->assertStringContainsString('data-sort="name"', $html);
        $this->assertStringContainsString('data-sort="price-low"', $html);
        $this->assertStringContainsString('data-sort="price-high"', $html);
        $this->assertStringContainsString('data-view="grid"', $html);
        $this->assertStringContainsString('data-view="list"', $html);
        // Same key as apps/online-order-web, so a choice made on one surface
        // is honoured on the other instead of each forgetting the other.
        $this->assertStringContainsString("'bg-menu-view'", $html);

        // Rail side button beside Grid/List (owner, 2026-09-03), remembered
        // under the order app's key and applied before the shell paints.
        $this->assertStringContainsString('data-testid="menu-rail-side"', $html);
        $this->assertStringContainsString("'bg-menu-rail-side'", $html);
        $this->assertMatchesRegularExpression('#html\.rail-right \.menu-shell \{ flex-direction: row-reverse; \}#', $html);

        // Search, layout, sort and filters wait behind the search icon on the
        // banner (owner, 2026-10-07): the panel starts closed, the field
        // first, then Grid/List, then the chips.
        $this->assertMatchesRegularExpression('#<div class="mh-actions">\s*<button type="button" class="mh-search" id="menuSearchToggle"#', $html);
        $this->assertStringContainsString('<div class="mh-panel" id="menuSearchPanel" hidden>', $html);
        $this->assertMatchesRegularExpression(
            '#id="menuSearchPanel".*id="menuSearchWrap".*class="menu-view-toggle".*<div class="menu-filter-rows">#s',
            $html,
        );
    }

    public function test_cards_sort_by_the_price_they_actually_advertise(): void
    {
        // Sorting reads data-price, and that has to be the displayed price or
        // "cheapest first" contradicts the card. Two traps: a sized item
        // carries base_price 0, and a discounted item shows its special.
        $cat = $this->category('Shorteats');

        $sized = $this->item($cat, 'Coke', 0, ['has_variants' => true]);
        $sized->variants()->create(['name' => 'Small', 'price' => 15, 'is_active' => true]);

        $discounted = $this->item($cat, 'Bajiya', 10);
        DailySpecial::create([
            'item_id' => $discounted->id,
            'is_active' => true,
            'start_date' => today()->toDateString(),
            'end_date' => today()->toDateString(),
            'special_price' => 7,
            'badge_label' => 'Today',
        ]);
        app(SpecialPricingService::class)->bustCache();
        app(OffersService::class)->bustCache();

        $html = $this->get('/menu')->assertOk()->getContent();

        // Not 0.00, which would sort every sized item to the top of "cheapest".
        $this->assertStringContainsString('data-price="15.00"', $this->itemCard($html, $sized->id));
        // The special, not the 10.00 list price.
        $this->assertStringContainsString('data-price="7.00"', $this->itemCard($html, $discounted->id));
    }

    public function test_the_filter_bar_is_hidden_until_javascript_confirms_itself(): void
    {
        // The bar can only work with JS. Rendering a search box that does
        // nothing is worse than rendering none, so it is display:none until
        // the layout's inline script sets html.js — the same trick the heart
        // uses. The menu underneath stays fully readable either way.
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertMatchesRegularExpression('#\.menu-filters\s*\{\s*display:\s*none#', $html);
        $this->assertMatchesRegularExpression('#html\.js \.menu-filters\s*\{#', $html);
        $this->assertStringContainsString("document.documentElement.classList.add('js')", $html);
    }

    public function test_a_photo_fills_its_circle_rather_than_letterboxing(): void
    {
        // Reported from the live site: Bajiya's photo sat small inside a pale
        // circle instead of covering it.
        //
        // <picture> is an inline wrapper with no size of its own. The CSS
        // styled `.menu-card-circle-photo img` only, so the img's
        // width/height:100% resolved against a shrink-to-fit <picture> and
        // object-fit:cover had no box to cover. Every photo that is not
        // square rendered letterboxed.
        //
        // Asserting on the stylesheet rather than the markup because the
        // markup was already correct — the rule that makes it work is the
        // thing that was missing, and CSS layout is not something a feature
        // test can otherwise observe.
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);
        ItemPhoto::create([
            'item_id' => $item->id,
            'url' => 'https://cdn.example.com/wide.jpg',
            'is_primary' => true,
            'sort_order' => 0,
            'media_type' => 'image',
        ]);

        $html = $this->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString('<picture>', $this->itemCard($html, $item->id));
        $this->assertMatchesRegularExpression(
            '#\.menu-card-circle-photo picture\s*\{[^}]*height:\s*100%#',
            $html,
            'the <picture> wrapper must be sized, or object-fit has no box to cover',
        );

        $detail = $this->get('/menu/' . $item->id)->assertOk()->getContent();
        $this->assertMatchesRegularExpression(
            '#\.menu-item-hero picture\s*\{[^}]*height:\s*100%#',
            $detail,
            'the detail hero has the same wrapper and the same problem',
        );
    }

    /**
     * Owner, 2026-09-30: "when clicked it doesn't shows full pic". Photos are
     * saved 4:3; a 16/10 hero cut the top and bottom off every one of them.
     */
    public function test_the_item_page_hero_is_the_same_shape_as_the_saved_photo(): void
    {
        $item = $this->item($this->category('Hedhika'), 'Boakiba', 10.0, ['image_url' => '/storage/menu/a.jpg']);

        $detail = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        $this->assertMatchesRegularExpression('#\.menu-item-hero\s*\{[^}]*aspect-ratio:\s*4\s*/\s*3#', $detail);
    }

    /** The middleware serves English unless the owner has switched Dhivehi on. */
    private function enableDhivehi(): void
    {
        SiteSetting::set('language_switcher_enabled', 'true', 'website', 'en');
    }

    public function test_a_dhivehi_visitor_gets_dhivehi_names(): void
    {
        $this->enableDhivehi();
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Bajiya', 5, ['name_dv' => 'ބަޖިޔާ']);

        $this->get('/dv/menu')
            ->assertOk()
            ->assertSee('ބަޖިޔާ', false);
    }

    public function test_a_dhivehi_visitor_gets_dhivehi_category_names(): void
    {
        // The rail and the band are the page's navigation. Leaving them English
        // on a Dhivehi page is the half-translation that reads worst.
        $this->enableDhivehi();
        $cat = Category::create([
            'name' => 'Shorteats',
            'name_dv' => 'ހެދިކާ',
            'slug' => 'shorteats',
            'is_active' => true,
            'sort_order' => 1,
        ]);
        $this->item($cat, 'Bajiya', 5);

        $this->get('/dv/menu')
            ->assertOk()
            ->assertSee('ހެދިކާ', false);
    }

    public function test_an_item_with_no_dhivehi_name_still_appears_in_dhivehi(): void
    {
        // Falling back to English is right; showing an empty card is not.
        $this->enableDhivehi();
        $cat = $this->category('Shorteats');
        $this->item($cat, 'Cutlet', 6);

        $this->get('/dv/menu')
            ->assertOk()
            ->assertSee('Cutlet', false);
    }

    // ── Item detail ───────────────────────────────────────────────────────

    public function test_item_details_are_in_the_html_without_javascript(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5, [
            'description' => 'Crispy pastry filled with tuna, onion and chilli — the full text, not a 60-character clamp.',
            'dietary_tags' => ['halal'],
            'allergens' => ['gluten', 'fish'],
            'spice_level' => 'medium',
            'prep_time_minutes' => 12,
            'has_variants' => true,
        ]);
        $item->variants()->create(['name' => 'Single', 'price' => 5, 'is_active' => true, 'sort_order' => 1]);
        $item->variants()->create(['name' => 'Box of 6', 'price' => 28, 'is_active' => true, 'sort_order' => 2]);
        $item->variants()->create(['name' => 'Retired size', 'price' => 99, 'is_active' => false, 'sort_order' => 3]);

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        $this->assertStringContainsString('Crispy pastry filled with tuna, onion and chilli — the full text, not a 60-character clamp.', $html);
        $this->assertStringContainsString('Single', $html);
        $this->assertStringContainsString('MVR 5.00', $html);
        $this->assertStringContainsString('Box of 6', $html);
        $this->assertStringContainsString('MVR 28.00', $html);
        $this->assertStringNotContainsString('Retired size', $html);
        $this->assertStringContainsString('halal', $html);
        $this->assertStringContainsString('gluten', $html);
        $this->assertStringContainsString('fish', $html);
        $this->assertStringContainsString('Medium', $html);
        $this->assertStringContainsString('12 min', $html);
        $this->assertStringContainsString('/order/menu?item=' . $item->id, $html);
        $this->assertStringContainsString('Add to order', $html);
        $this->assertStringContainsString('href="/order/menu"', $html);
        $this->assertStringContainsString('View cart', $html);
    }

    public function test_an_unavailable_item_still_has_a_detail_page(): void
    {
        // Old social posts must not 404 when an item is snoozed. The page
        // stays up with an honest unavailable state; a true 404 is only for
        // an id that never existed.
        $cat = $this->category('Shorteats');
        $alt = $this->item($cat, 'Cutlet', 6);
        $gone = $this->item($cat, 'Sold Out Item', 5, ['is_available' => false]);
        $retired = $this->item($cat, 'Retired Item', 5, ['is_active' => false]);

        $soldOut = $this->get('/menu/' . $gone->id)->assertOk()->getContent();
        $this->assertStringContainsString('Sold Out Item', $soldOut);
        // The Sold out toggle is how the kitchen 86s a dish, so the page says
        // so — the order app's word, not a generic "unavailable".
        $this->assertStringContainsString('<p>Sold out</p>', $soldOut);
        $this->assertStringContainsString('data-testid="item-unavailable"', $soldOut);
        $this->assertStringContainsString('Cutlet', $soldOut);
        $this->assertStringContainsString('/menu/' . $alt->id, $soldOut);
        $this->assertDoesNotMatchRegularExpression('#<a[^>]*>Add to order</a>#', $soldOut);
        $this->assertStringContainsString('Today', $soldOut);

        $this->get('/menu/' . $retired->id)
            ->assertOk()
            ->assertSee('Retired Item', false)
            ->assertSee('Currently unavailable', false);

        $this->get('/menu/999999')->assertNotFound();
    }

    public function test_the_sitemap_does_not_list_per_item_urls(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);

        $this->get('/sitemap.xml')
            ->assertOk()
            ->assertSee('<loc>' . url('/menu') . '</loc>', false)
            ->assertDontSee('/menu/' . $item->id, false);
    }

    public function test_signed_in_favourites_are_filled_on_the_first_paint(): void
    {
        $cat = $this->category('Shorteats');
        $liked = $this->item($cat, 'Bajiya', 5);
        $plain = $this->item($cat, 'Cutlet', 6);
        $customer = Customer::factory()->create();
        DB::table('customer_favorites')->insert([
            'customer_id' => $customer->id,
            'item_id' => $liked->id,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $html = $this->actingAs($customer, 'customer')->get('/menu')->assertOk()->getContent();

        $this->assertStringContainsString("document.documentElement.classList.add('js')", $html);
        $this->assertStringContainsString('name="csrf-token"', $html);
        $this->assertStringContainsString("'X-CSRF-TOKEN'", $html);

        // A drawn heart, filled by the is-on class rather than swapped emoji.
        $likedCard = $this->itemCard($html, $liked->id);
        $this->assertStringContainsString('aria-pressed="true"', $likedCard);
        $this->assertStringContainsString('class="menu-fav is-on"', $likedCard);
        $this->assertStringContainsString('class="menu-fav-icon"', $likedCard);
        $this->assertStringContainsString('Remove from favourites', $likedCard);

        $plainCard = $this->itemCard($html, $plain->id);
        $this->assertStringContainsString('aria-pressed="false"', $plainCard);
        $this->assertStringContainsString('class="menu-fav"', $plainCard);
        $this->assertStringNotContainsString('❤', $plainCard . $likedCard);
        $this->assertStringNotContainsString('🤍', $plainCard . $likedCard);
    }

    public function test_a_toggled_favourite_survives_reload(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);
        $customer = Customer::factory()->create();

        $this->actingAs($customer, 'customer');
        $this->get('/menu')->assertOk();
        $this->postJson('/api/customer/favorites/' . $item->id . '/toggle', [], [
            'X-CSRF-TOKEN' => csrf_token(),
        ])->assertOk()->assertJson(['favorited' => true]);

        $this->assertDatabaseHas('customer_favorites', [
            'customer_id' => $customer->id,
            'item_id' => $item->id,
        ]);

        $html = $this->get('/menu')->assertOk()->getContent();
        $this->assertStringContainsString('aria-pressed="true"', $this->itemCard($html, $item->id));
    }

    public function test_signed_out_heart_sends_you_to_sign_in(): void
    {
        $cat = $this->category('Shorteats');
        $item = $this->item($cat, 'Bajiya', 5);

        $card = $this->itemCard($this->get('/menu')->assertOk()->getContent(), $item->id);

        $this->assertStringContainsString('href="/customer/login"', $card);
        $this->assertStringContainsString('Sign in to save favourites', $card);
        $this->assertStringNotContainsString('aria-pressed="true"', $card);
        $this->assertStringNotContainsString('/api/customer/favorites', $card);
    }
}
