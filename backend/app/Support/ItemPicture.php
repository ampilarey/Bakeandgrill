<?php

declare(strict_types=1);

namespace App\Support;

use App\Models\Item;
use App\Models\ItemPhoto;

/**
 * The one picture that stands for a dish, everywhere (photo audit, owner 2026-12-11: "Go"). The menu cards
 * showed the starred gallery photo while the till, the TV, offers, specials, the newsletter, the catalogue
 * feeds and posters read the main photo alone, so a dish with gallery photos and no main photo was fine on
 * the menu and blank everywhere else, and two different pictures could stand for one dish.
 *
 * The rule: **the starred gallery photo (else the first), else the main photo.** A video stands by its
 * still. The cut-out is not this: it is drawn over a circle on menu cards and till tiles only.
 *
 * Paths are as stored (`/storage/...`); the caller makes them absolute where it has to.
 *
 * @phpstan-type Picture array{url: ?string, thumb: ?string, webp: ?string, thumb_webp: ?string, original: ?string, from: ?string}
 */
final class ItemPicture
{
    /**
     * @return Picture
     */
    public static function of(?Item $item): array
    {
        $none = ['url' => null, 'thumb' => null, 'webp' => null, 'thumb_webp' => null, 'original' => null, 'from' => null];
        if ($item === null) {
            return $none;
        }
        $clean = fn ($v): ?string => is_string($v) && trim($v) !== '' ? trim($v) : null;

        $photos = $item->relationLoaded('photos') ? $item->photos : $item->photos()->get();
        $photos = $photos->sort(function (ItemPhoto $a, ItemPhoto $b) {
            if ((bool) $a->is_primary !== (bool) $b->is_primary) {
                return $a->is_primary ? -1 : 1;
            }

            return $a->sort_order <=> $b->sort_order;
        });
        foreach ($photos as $photo) {
            if ($photo->isVideo()) {
                $still = $clean($photo->poster_url) ?? $clean($photo->thumb_url);
                if ($still !== null) {
                    return ['url' => $still, 'thumb' => $still, 'webp' => null, 'thumb_webp' => null, 'original' => $still, 'from' => 'gallery'];
                }

                continue;
            }
            $url = $clean($photo->url);
            if ($url === null) {
                continue;
            }

            return [
                'url' => $url,
                'thumb' => $clean($photo->thumb_url) ?? $url,
                'webp' => $clean($photo->image_webp_url),
                'thumb_webp' => $clean($photo->thumb_webp_url),
                'original' => $clean($photo->original_url) ?? $url,
                'from' => 'gallery',
            ];
        }

        $main = $clean($item->display_image_url ?? null) ?? $clean($item->getAttribute('image_url'));
        if ($main === null) {
            return $none;
        }

        return [
            'url' => $main,
            'thumb' => $clean($item->getAttribute('thumb_url')) ?? $main,
            'webp' => $clean($item->getAttribute('image_webp_url')),
            'thumb_webp' => $clean($item->getAttribute('thumb_webp_url')),
            'original' => $clean($item->getAttribute('image_original_url')) ?? $main,
            'from' => 'main',
        ];
    }
}
