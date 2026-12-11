{{-- The layout is a variable so this one file serves two shapes.

     Normally it extends the site layout and is the document a crawler indexes
     and a shared link opens. The menu grid asks for the same view through
     `layouts.fragment`, which emits the content section alone, and drops that
     into a bottom sheet — so tapping a card costs a fetch instead of a page
     load. One file means the sheet cannot drift from the page it stands in
     for. Owner, 2026-09-01. --}}
@php $menuItemLayout = $menuItemLayout ?? 'layout'; $isFragment = $menuItemLayout !== 'layout'; @endphp
@extends($menuItemLayout)

@php
    $itemName = function ($item) use ($menuLocale) {
        if ($menuLocale === 'dv') {
            $dv = trim((string) ($item->card_name_dv ?: $item->name_dv ?: ''));
            if ($dv !== '') return ['text' => $dv, 'dv' => true];
        }

        return ['text' => (string) ($item->card_name ?: $item->name), 'dv' => false];
    };
    $iname = $itemName($item);
    $englishName = (string) ($item->card_name ?: $item->name);
    $dvName = trim((string) ($item->name_dv ?: ''));

    $desc = trim((string) ($item->description ?: ''));
    if ($menuLocale === 'dv') {
        $dvDesc = trim((string) ($item->short_description_dv ?: ''));
        // There is no full Dhivehi description column; keep the English body
        // when that is what we have, rather than falling back to a clamp.
        if ($dvDesc !== '' && $desc === '') {
            $desc = $dvDesc;
        }
    }

    // See menu.blade.php — the charged price comes from the controller's
    // EffectivePriceService map, not the daily-special rows alone.
    $menuPriceByItemId = $menuPriceByItemId ?? [];
    $priceFor = function ($item) use ($menuPriceByItemId) {
        $row = $menuPriceByItemId[$item->id] ?? null;
        if (is_array($row)) {
            return $row;
        }

        $info = $item->displayPriceInfo();
        $info['was'] = null;

        return $info;
    };
    $price = $priceFor($item);
    $chosen = $menuPhotos[$item->id] ?? ['url' => null, 'webp' => null, 'placeholder' => false];
    $photo = $chosen['url'] ?? null;
    $webp = $chosen['webp'] ?? null;
    // The stand-in logo must not be cropped into the hero — see the CSS below.
    $photoIsPlaceholder = (bool) ($chosen['placeholder'] ?? false);
    // A dish whose only picture is its cut-out shows that, whole, on its backdrop.
    $cutoutOnly = (bool) ($chosen['cutout_only'] ?? false);
    // The gallery, starred photo first, at full size, with its videos (photo audit, 2026-12-11: the website's
    // opened dish showed one small picture while the order app showed the whole gallery and played the video).
    $abs = fn ($u) => \App\Support\PublicMediaUrl::absolute(is_string($u) && $u !== '' ? $u : null);
    $slides = [];
    foreach ($item->photos->sort(fn ($a, $b) => (bool) $a->is_primary !== (bool) $b->is_primary ? ($a->is_primary ? -1 : 1) : $a->sort_order <=> $b->sort_order) as $ph) {
        if ($ph->isVideo()) {
            $poster = $abs($ph->poster_url ?: $ph->thumb_url);
            if ($abs($ph->url)) {
                $slides[] = ['video' => true, 'src' => $abs($ph->url), 'poster' => $poster, 'thumb' => $poster, 'webp' => null, 'alt' => $ph->alt_text];
            }

            continue;
        }
        if ($abs($ph->url)) {
            $slides[] = ['video' => false, 'src' => $abs($ph->url), 'poster' => null, 'thumb' => $abs($ph->thumb_url ?: $ph->url), 'webp' => $abs($ph->image_webp_url), 'alt' => $ph->alt_text];
        }
    }
    // With no gallery the one picture is drawn at its full size, never from the card's small copy.
    if ($slides === [] && $photo && ! $photoIsPlaceholder && ! $cutoutOnly) {
        $photo = $chosen['full'] ?? $photo;
        $webp = null;
    }
    $variants = $item->variants->where('is_active', true)->sortBy('sort_order')->values();
    $dietary = array_values(array_filter((array) ($item->dietary_tags ?? [])));
    $allergens = array_values(array_filter((array) ($item->allergens ?? [])));
    $spice = $item->spice_level && $item->spice_level !== 'none' ? $item->spice_level : null;
    // Heat as drawn flames, one to four, the same as the order app (UI audit,
    // 2026-10-10: the chilli emoji looked different on every phone).
    $spiceFlames = ['mild' => 1, 'medium' => 2, 'hot' => 3, 'extra_hot' => 4][$spice] ?? 0;
    $spiceLabel = $spice ? ucwords(str_replace('_', ' ', $spice)) : null;
    $pageTitle = $iname['text'] . ' – Menu – Bake & Grill';
    $pageDesc = $desc !== '' ? \Illuminate\Support\Str::limit($desc, 160) : $iname['text'] . ' at Bake & Grill. Prices in MVR.';
    $itemAvailable = $itemAvailable ?? true;
    $itemUnavailableLabel = $itemUnavailableLabel ?? __('Currently unavailable');
    $itemUnavailableNote = $itemUnavailableNote ?? 'This item is not on the menu right now. You can still share the page, or browse something else.';
    $menuSizeSoldOut = $menuSizeSoldOut ?? [];
    $alternatives = $alternatives ?? collect();
    $menuVariantPrices = $menuVariantPrices ?? [];
    $socialImage = $socialImage ?? ['url' => '', 'alt' => $iname['text']];
    $shareUrl = url('/menu/' . $item->id);
@endphp

@section('title', $pageTitle)
@section('description', $pageDesc)
@section('og_image', $socialImage['url'])
@section('og_image_alt', $socialImage['alt'])
@if(!empty($socialImage['width']) && !empty($socialImage['height']))
@section('og_image_width', $socialImage['width'])
@section('og_image_height', $socialImage['height'])
@endif
@section('og_url', $shareUrl)
@section('twitter_image', $socialImage['url'])

@section('styles')
@include('partials.menu-item-styles')
@endsection

@section('content')
<article class="menu-item-page">
    <div class="menu-item-topbar">
        <a class="menu-item-back" href="/menu"><span aria-hidden="true">←</span> {{ __('Full menu') }}</a>
        {{-- The sheet's way out, in the same slot the link holds on the page.
             Hidden unless the markup is inside a sheet (see menu.blade.php). --}}
        <button type="button" class="menu-sheet-back" data-sheet-close>
            <span aria-hidden="true">←</span> {{ __('Full menu') }}
        </button>
        @include('partials.share-control', [
            'shareUrl' => $shareUrl,
            'shareTitle' => $iname['text'],
            'shareText' => $iname['text'] . ' at Bake & Grill',
            'shareButtonClass' => 'btn-outline',
            'shareItemId' => $item->id, ])
    </div>

    <div class="menu-item-hero @if($cutoutOnly)menu-item-hero--cutout @elseif($photo && $photoIsPlaceholder)menu-item-hero--placeholder @endif"
         @if($cutoutOnly) style="--cutout-color: {{ $chosen['backdrop']['color'] ?? '#F3EAE1' }}; --cutout-alpha: {{ number_format(($chosen['backdrop']['strength'] ?? 100) / 100, 2, '.', '') }};" @endif>
        @if($slides !== [])
            @foreach($slides as $n => $slide)
                <div class="menu-item-slide" data-slide="{{ $n }}" @if($n > 0) hidden @endif>
                    @if($slide['video'])
                        <video src="{{ $slide['src'] }}" @if($slide['poster']) poster="{{ $slide['poster'] }}" @endif controls muted loop playsinline preload="none"></video>
                    @else
                        <picture>
                            @if($slide['webp'])<source srcset="{{ $slide['webp'] }}" type="image/webp">@endif
                            <img src="{{ $slide['src'] }}" alt="{{ $slide['alt'] ?: $iname['text'] }}" width="1200" height="900" @if($n > 0) loading="lazy" @endif>
                        </picture>
                    @endif
                </div>
            @endforeach
        @elseif($cutoutOnly)
            <picture>
                @if($chosen['cutout_webp'] ?? null)<source srcset="{{ $chosen['cutout_webp'] }}" type="image/webp">@endif
                <img src="{{ $chosen['cutout'] }}" alt="{{ $iname['text'] }}" width="640" height="480" data-cutout="1">
            </picture>
        @elseif($chosen['animated_tile'] ?? false)
            @include('partials.animated-item-tile', ['tileLabel' => $iname['text']])
        @elseif($photo)
            <picture>
                @if($webp)<source srcset="{{ $webp }}" type="image/webp">@endif
                <img src="{{ $photo }}" alt="{{ $iname['text'] }}" width="640" height="400">
            </picture>
        @else
            {{-- The menu's quiet no-photo tile: the flame, faded. --}}
            <span class="menu-item-hero-quiet"><img src="/brand/flame-mark.svg" alt="" width="96" height="90"></span>
        @endif
        @include('partials.menu-favourite', ['item' => $item, 'favouriteIds' => $favouriteIds ?? []])
    </div>
    @if(count($slides) > 1)
        <div class="menu-item-thumbs" data-testid="item-gallery" role="group" aria-label="{{ __('More photos') }}">
            @foreach($slides as $n => $slide)
                <button type="button" class="menu-item-thumb @if($n === 0) is-on @endif" data-show="{{ $n }}" aria-label="{{ __('Photo') }} {{ $n + 1 }}" @if($n === 0) aria-current="true" @endif>
                    @if($slide['thumb'])<img src="{{ $slide['thumb'] }}" alt="" width="80" height="60" loading="lazy">@endif
                    @if($slide['video'])<span class="menu-item-thumb-play" aria-hidden="true">{!! \App\Support\UiIcon::svg('play', 14) !!}</span>@endif
                </button>
            @endforeach
        </div>
        <script>
        (function () {
            var hero = document.querySelector('.menu-item-hero');
            var thumbs = document.querySelectorAll('.menu-item-thumb');
            if (!hero || !thumbs.length) return;
            thumbs.forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var n = btn.getAttribute('data-show');
                    hero.querySelectorAll('.menu-item-slide').forEach(function (slide) {
                        var on = slide.getAttribute('data-slide') === n;
                        slide.hidden = !on;
                        var video = slide.querySelector('video');
                        if (video && !on) video.pause();
                    });
                    thumbs.forEach(function (other) {
                        other.classList.toggle('is-on', other === btn);
                        if (other === btn) other.setAttribute('aria-current', 'true'); else other.removeAttribute('aria-current');
                    });
                });
            });
        })();
        </script>
    @endif

    @if(! $itemAvailable)
        <div class="menu-item-unavailable" data-testid="item-unavailable">
            <p>{{ $itemUnavailableLabel }}</p>
            <p class="menu-item-unavailable-note">{{ $itemUnavailableNote }}</p>
        </div>
    @endif

    <h1 class="menu-item-name" @if($iname['dv']) lang="dv" @endif>{{ $iname['text'] }}</h1>
    @if($dvName !== '' && $menuLocale !== 'dv')
        <p class="menu-item-name-alt" lang="dv">{{ $dvName }}</p>
    @elseif($menuLocale === 'dv' && $iname['dv'] && $englishName !== $iname['text'])
        <p class="menu-item-name-alt">{{ $englishName }}</p>
    @endif

    <div class="menu-item-price">
        @if($price['from'])<span class="menu-item-from">{{ __('From') }}</span> @endif
        MVR {{ number_format($price['price'], 2) }}
        @if($price['was'] !== null)
            <s class="menu-item-was">MVR {{ number_format($price['was'], 2) }}</s>
        @endif
    </div>

    @if($spiceLabel || ($item->prep_time_minutes && $item->prep_time_minutes > 0) || ($item->calories && $item->calories > 0))
        <div class="menu-item-meta">
            @if($spiceLabel)
                <span class="menu-item-chip menu-item-chip--spice">
                    @if($spiceFlames > 0)<span class="menu-item-flames">@for($f = 0; $f < $spiceFlames; $f++){{ \App\Support\UiIcon::svg('flame', 13) }}@endfor</span>@endif
                    {{ $spiceLabel }}
                </span>
            @endif
            @if($item->prep_time_minutes && $item->prep_time_minutes > 0)
                <span class="menu-item-chip">{{ \App\Support\UiIcon::svg('clock', 13) }} {{ $item->prep_time_minutes }} min</span>
            @endif
            @if($item->calories && $item->calories > 0)
                <span class="menu-item-chip">~{{ $item->calories }} kcal</span>
            @endif
        </div>
    @endif

    @if($dietary !== [])
        <div class="menu-item-diet">
            @foreach($dietary as $tag)
                <span>{{ str_replace('-', ' ', $tag) }}</span>
            @endforeach
        </div>
    @endif

    @if($desc !== '')
        <p class="menu-item-desc">{{ $desc }}</p>
    @endif

    @if($allergens !== [])
        <div class="menu-item-allergens">
            <p class="menu-item-allergens-label">{{ __('CONTAINS') }}</p>
            <p class="menu-item-allergens-list">{{ collect($allergens)->map(fn ($a) => str_replace('-', ' ', $a))->implode(' · ') }}</p>
        </div>
    @endif

    @php $bundle = $menuBundle ?? null; @endphp
    @if($bundle && $bundle['kind'] === 'fixed')
        <div class="menu-item-bundle">
            <p class="menu-item-bundle-label">{{ __('What’s inside') }}</p>
            <ul class="menu-item-bundle-list">
                @foreach($bundle['contents'] as $row)
                    <li>
                        <span class="menu-item-bundle-qty">{{ $row['quantity'] }}×</span>
                        <span @if($menuLocale === 'dv' && $row['name_dv']) lang="dv" @endif>
                            {{ $menuLocale === 'dv' && $row['name_dv'] ? $row['name_dv'] : $row['name'] }}
                            @if($row['optional'])
                                <span class="menu-item-bundle-optional">{{ __('optional') }}</span>
                            @endif
                        </span>
                    </li>
                @endforeach
            </ul>
            {{-- Only when a bundle discount is set, and only against the price
                 actually on the page — a special running on top of the bundle
                 makes the saving larger, not smaller, so quoting the contents
                 price against anything else would understate it. --}}
            @if($bundle['contents_price'] !== null && $bundle['contents_price'] > $price['price'])
                <p class="menu-item-bundle-save">
                    Save MVR {{ number_format($bundle['contents_price'] - $price['price'], 2) }} —
                    MVR {{ number_format($bundle['contents_price'], 2) }} bought separately
                </p>
            @endif
        </div>
    @elseif($bundle && $bundle['kind'] === 'choice')
        <div class="menu-item-bundle">
            <p class="menu-item-bundle-label">{{ __('Choose your own') }}</p>
            @foreach($bundle['groups'] as $group)
                <div class="menu-item-bundle-group">
                    <p class="menu-item-bundle-group-head">
                        {{ $group['name'] }}<span class="menu-item-bundle-pick">{{ $group['pick'] }}</span>
                    </p>
                    <p class="menu-item-bundle-choices">{{ implode(' · ', $group['choices']) }}</p>
                </div>
            @endforeach
        </div>
    @endif

    @if($variants->isNotEmpty())
        {{-- Chips, matching the order app's item sheet, rather than the price
             list this used to be. Two reasons beyond looking the same: a size
             is a choice, and a row of text does not read as one; and picking
             here carries the choice into the order app, so a customer who has
             already decided on Large does not decide again on the next screen.
             Owner, 2026-09-01. --}}
        <div class="menu-item-sizes" data-sizes>
            <p class="menu-item-sizes-label">{{ __('Choose size') }}</p>
            <div class="menu-item-size-chips">
                @foreach($variants as $variant)
                    @php
                        $vPrice = $menuVariantPrices[$variant->id] ?? ['price' => (float) $variant->price, 'was' => null];
                        // A size the kitchen has run out of is greyed and cannot
                        // be picked, as in the order app's sheet.
                        $sizeOff = isset($menuSizeSoldOut[$variant->id]);
                    @endphp
                    <button type="button"
                            class="{{ $sizeOff ? 'menu-item-size menu-item-size--sold-out' : 'menu-item-size' }}"
                            data-size
                            data-variant="{{ $variant->id }}"
                            aria-pressed="false"
                            @if($sizeOff) disabled aria-disabled="true" @endif>
                        <span class="menu-item-size-name">{{ $variant->name }}</span>
                        <span class="menu-item-size-price">
                            @if($sizeOff)
                                Sold out
                            @else
                                MVR {{ number_format((float) $vPrice['price'], 2) }}
                                @if(!empty($vPrice['was']))
                                    <s class="menu-item-was">MVR {{ number_format((float) $vPrice['was'], 2) }}</s>
                                @endif
                            @endif
                        </span>
                    </button>
                @endforeach
            </div>
        </div>
    @endif

    <div class="menu-item-actions">
        @if($itemAvailable)
            <a href="/order/menu?item={{ $item->id }}" class="btn-primary" data-add-to-order data-item="{{ $item->id }}">{{ __('Add to order') }}</a>
            <a href="/order/menu" class="btn-outline">{{ __('View cart') }}</a>
        @else
            @if(! empty($itemAlertLabel))
                <a href="/order/menu?item={{ $item->id }}" class="btn-primary" data-testid="item-alert-link">{{ $itemAlertLabel }}</a>
            @endif
            <a href="/menu" class="{{ empty($itemAlertLabel) ? 'btn-primary' : 'btn-outline' }}">{{ __('Today’s menu') }}</a>
            @if($item->category_id)
                <a href="/menu#cat-{{ $item->category_id }}" class="btn-outline">{{ __('More in this category') }}</a>
            @endif
        @endif
    </div>

    @if(! $itemAvailable && $alternatives->isNotEmpty())
        <div class="menu-item-alts">
            <h2>{{ __('You might like') }}</h2>
            <ul>
                @foreach($alternatives as $alt)
                    <li><a href="/menu/{{ $alt->id }}">{{ $alt->card_name ?: $alt->name }}</a></li>
                @endforeach
            </ul>
        </div>
    @endif

    @php
        $itemReviews = $itemReviews ?? collect();
        $reviewCount = (int) ($reviewStats->review_count ?? 0);
        $reviewAvg = $reviewCount > 0 ? round((float) $reviewStats->average_rating, 1) : null;
    @endphp
    @if($itemReviews->isNotEmpty())
        <section class="menu-item-reviews" data-testid="item-reviews" aria-labelledby="item-reviews-h">
            <h2 id="item-reviews-h">{{ __('Reviews') }} <span class="menu-item-reviews-avg">{{ number_format($reviewAvg, 1) }} ★ · {{ $reviewCount }}</span></h2>
            @foreach($itemReviews as $rv)
                <div class="menu-item-review">
                    <p class="menu-item-review-head">
                        <span class="menu-item-review-stars" aria-label="{{ $rv->rating }} out of 5">{{ str_repeat('★', $rv->rating) }}<span class="menu-item-review-off">{{ str_repeat('★', 5 - $rv->rating) }}</span></span>
                        <span>{{ $rv->is_anonymous ? __('Anonymous') : ($rv->customer?->name ?? __('Guest')) }}</span>
                        @if($rv->isVerified())<span class="menu-item-review-verified">{!! \App\Support\UiIcon::svg('badge-check', 13) !!} Verified order</span>@endif
                    </p>
                    @if(filled($rv->comment))<p class="menu-item-review-text">{{ $rv->comment }}</p>@endif
                    @if(! empty($rv->photos))
                        <div class="menu-item-review-photos">
                            @foreach(array_keys($rv->photos) as $n)
                                <a href="/api/reviews/{{ $rv->id }}/photos/{{ $n }}" target="_blank" rel="noopener"><img src="/api/reviews/{{ $rv->id }}/photos/{{ $n }}?thumb=1" alt="Photo {{ $n + 1 }}" loading="lazy" width="64" height="64"></a>
                            @endforeach
                        </div>
                    @endif
                    @if($rv->helpful_count > 0)<p class="menu-item-review-helpful">{{ $rv->helpful_count }} found this helpful</p>@endif
                    @if(filled($rv->reply))
                        <div class="menu-item-review-reply"><strong>{{ __('Reply from Bake & Grill') }}</strong><p>{{ $rv->reply }}</p></div>
                    @endif
                </div>
            @endforeach
        </section>
    @endif

    @php
        $itemQuestions = $itemQuestions ?? collect();
    @endphp
    <section class="menu-item-reviews menu-item-questions" data-testid="item-questions" aria-labelledby="item-questions-h">
        <h2 id="item-questions-h">{{ __('Questions') }}</h2>
        @foreach($itemQuestions as $q)
            <div class="menu-item-review">
                <p class="menu-item-review-head">{{ $q->question }}</p>
                <p class="menu-item-review-text">{{ $q->answer }}</p>
                @if($q->mentionsAllergens())<p class="menu-item-review-helpful">{{ \App\Http\Controllers\Api\ItemQuestionController::ALLERGY_LINE }}</p>@endif
            </div>
        @endforeach
        <p class="menu-item-review-helpful"><a href="/order/menu?item={{ $item->id }}" class="menu-item-ask" data-testid="item-ask-link">{{ __('Ask a question') }}</a> {{ __('about this dish. We answer here and text you.') }}</p>
    </section>
</article>

@php
    $itemSchema = array_filter([
        '@context' => 'https://schema.org',
        '@type' => 'MenuItem',
        'name' => $iname['text'],
        'description' => $desc !== '' ? $desc : null,
        'image' => $photo,
        'url' => url('/menu/' . $item->id),
        'offers' => [
            '@type' => 'Offer',
            'price' => number_format($price['price'], 2, '.', ''),
            'priceCurrency' => 'MVR',
        ],
        'aggregateRating' => $reviewCount > 0 ? [
            '@type' => 'AggregateRating',
            'ratingValue' => number_format((float) $reviewAvg, 1, '.', ''),
            'reviewCount' => $reviewCount,
        ] : null,
    ], fn ($v) => $v !== null);
@endphp
@unless($isFragment)
    {{-- A panel is not a page: repeating this inside the sheet would describe
         a document that does not exist, and the script would not run anyway
         (injected inline scripts are blocked by the CSP nonce). The menu page
         already carries the delegated favourites handler. --}}
    <script type="application/ld+json">@json($itemSchema, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)</script>
    @php
        // Breadcrumbs (feature 11): Home › Menu › category › dish.
        $crumbCategory = $item->category_id ? \App\Models\Category::query()->find($item->category_id) : null;
        $breadcrumbSchema = \App\Support\StructuredData::breadcrumbs(array_values(array_filter([
            ['Home', url('/')],
            ['Menu', url('/menu')],
            $crumbCategory ? [(string) $crumbCategory->name, \App\Http\Controllers\MenuPageController::categoryUrl($crumbCategory)] : null,
            [$iname['text'], url('/menu/' . $item->id)],
        ])));
    @endphp
    <script type="application/ld+json">@json($breadcrumbSchema, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)</script>
    @include('partials.menu-favourite-script')
@endunless
@endsection
