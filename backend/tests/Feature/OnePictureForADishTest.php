<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Domains\Menu\Feeds\CatalogFeed;
use App\Models\Category;
use App\Models\Item;
use App\Models\ItemPhoto;
use App\Support\ItemPicture;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Photo audit (owner, 2026-12-11): the menu showed the starred gallery photo while the till, the TV, offers,
 * the newsletter and the feeds read the main photo alone. One rule now: the starred gallery photo, else the
 * main photo; and the website's opened dish shows the gallery, with its video, at full size.
 */
class OnePictureForADishTest extends TestCase
{
    use RefreshDatabase;

    private function dish(array $more = []): Item
    {
        $cat = Category::create(['name' => 'Cakes', 'slug' => 'cakes', 'sort_order' => 1, 'is_active' => true]);

        return Item::create(array_merge(['category_id' => $cat->id, 'name' => 'Momo', 'base_price' => 30, 'is_active' => true, 'is_available' => true], $more));
    }

    public function test_the_starred_gallery_photo_stands_for_the_dish_else_the_main_photo(): void
    {
        $item = $this->dish(['image_url' => '/storage/menu/main.jpg', 'thumb_url' => '/storage/menu/main-thumb.jpg']);
        $this->assertSame('/storage/menu/main.jpg', ItemPicture::of($item)['url']);
        $this->assertSame('main', ItemPicture::of($item)['from']);

        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/one.jpg', 'thumb_url' => '/storage/g/one-t.jpg', 'sort_order' => 0]);
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/star.jpg', 'original_url' => '/storage/g/star-full.jpg', 'sort_order' => 1, 'is_primary' => true]);
        $picture = ItemPicture::of($item->fresh());
        $this->assertSame('/storage/g/star.jpg', $picture['url']);
        $this->assertSame('/storage/g/star-full.jpg', $picture['original']);
        $this->assertSame('gallery', $picture['from']);
    }

    public function test_a_video_stands_by_its_still_and_one_still_converting_is_not_shown(): void
    {
        $item = $this->dish();
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/wait.mp4', 'media_type' => 'video', 'poster_url' => '/storage/g/wait.jpg', 'sort_order' => 0, 'is_primary' => true, 'processing_status' => 'processing']);
        $this->assertNull(ItemPicture::of($item->fresh())['url']);

        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/clip.mp4', 'media_type' => 'video', 'poster_url' => '/storage/g/clip.jpg', 'sort_order' => 1]);
        $this->assertSame('/storage/g/clip.jpg', ItemPicture::of($item->fresh())['url']);
    }

    public function test_a_dish_with_only_gallery_photos_has_a_picture_in_the_catalogue_feed(): void
    {
        $item = $this->dish();
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/only.jpg', 'sort_order' => 0]);

        $rows = app(CatalogFeed::class)->rows();
        $this->assertStringEndsWith('/storage/g/only.jpg', $rows[0]['image']);
    }

    public function test_the_websites_opened_dish_shows_the_gallery_and_its_video_at_full_size(): void
    {
        $item = $this->dish(['image_url' => '/storage/menu/main.jpg']);
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/two.jpg', 'thumb_url' => '/storage/g/two-t.jpg', 'sort_order' => 1]);
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/star.jpg', 'thumb_url' => '/storage/g/star-t.jpg', 'sort_order' => 2, 'is_primary' => true]);
        ItemPhoto::create(['item_id' => $item->id, 'url' => '/storage/g/clip.mp4', 'media_type' => 'video', 'poster_url' => '/storage/g/clip.jpg', 'sort_order' => 3]);

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();

        // Starred first and full size in the hero, never the small card copy.
        $this->assertSame(3, substr_count($html, 'class="menu-item-slide"'));
        $this->assertLessThan(strpos($html, '/storage/g/two.jpg'), strpos($html, '/storage/g/star.jpg'));
        $this->assertMatchesRegularExpression('#data-slide="0"\s*>\s*<picture>\s*<img src="[^"]*/storage/g/star\.jpg"#', $html);
        $this->assertStringContainsString('<video src="', $html);
        $this->assertStringContainsString('/storage/g/clip.mp4', $html);
        $this->assertStringContainsString('data-testid="item-gallery"', $html);
        // The main photo is not shown beside a gallery.
        $this->assertStringNotContainsString('/storage/menu/main.jpg"', explode('data-testid="item-gallery"', $html)[1] ?? '');
    }

    public function test_with_no_gallery_the_main_photo_is_drawn_full_size(): void
    {
        $item = $this->dish(['image_url' => '/storage/menu/main.jpg', 'thumb_url' => '/storage/menu/main-thumb.jpg']);

        $html = $this->get('/menu/' . $item->id)->assertOk()->getContent();
        $this->assertMatchesRegularExpression('#<img src="[^"]*/storage/menu/main\.jpg" alt="Momo" width="640"#', $html);
        $this->assertStringNotContainsString('data-testid="item-gallery"', $html);
    }
}
