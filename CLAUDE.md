# CLAUDE.md

Project notes for agents and developers working in this repo.

Cursor Cloud VM setup, ports, and local service commands live in `AGENTS.md` (environment
only). Project rules and conventions live here and under `.cursor/rules/`.

## After every merge to `main`: give the owner the live deploy command

TEST deploys itself — GitHub Actions calls `POST /api/deploy/test-pull` once CI is
green, with a cron fallback. **Production never does.** `TestDeployWebhookController`
refuses any host that is not TEST, so nothing reaches the live site until somebody
runs the deploy by hand on the server.

So a merge is not a release. Whenever you fast-forward `main`, end the reply with the
command to run on the production box:

```bash
cd /home/bakeandgrill/public_html && ./scripts/full-deploy.sh production
```

That one script is the whole deploy: `git pull`, `composer install --no-dev`,
`app:verify-production-config`, a database-only `backup:run` when migrations are
pending (production; the deploy stops if it fails, `SKIP_PREDEPLOY_BACKUP=1` to
override), `migrate --force`, `storage:link`, `config:cache`,
`route:cache`, `view:clear`, `queue:restart`, queue-worker keepalive, deploy stamp,
`post-deploy-smoke.sh production` and `app:smoke` (places and cancels one order inside
a rolled-back transaction, nothing sent or printed). If the smoke test fails the script
alerts the owner (row `owner_deploy_rollback`) and stops with exit 1; TEST, or production
with `SMOKE_ROLLBACK=1`, also rolls the code back to the commit it started from when no
migration ran (`SKIP_SMOKE_ORDER=1` skips the order part). There is nothing to run before
or after it.

Call out anything in the merge that changes what the deploy has to do — a migration,
a new `.env` key, a rebuilt SPA bundle, a new system dependency — since those are the
cases where a half-done deploy leaves the site broken rather than merely stale.

## Admin colour tokens

When writing or editing admin dashboard page styles (`apps/admin-dashboard/src/pages/**`),
prefer CSS variables over hardcoded hex in `style={{…}}` objects. ESLint warns on new
hex literals in those objects (existing ones are baselined — see
`apps/admin-dashboard/eslint-baselines/no-hex-in-inline-style.json`).

Canonical mappings from `docs/ADMIN_THEMING_MOBILE_PLAN.md` §1.4 (case-insensitive):

| Hex | CSS variable |
|---|---|
| `#6b5d4f` | `var(--color-text-secondary)` |
| `#9c8e7e` | `var(--color-text-muted)` |
| `#e8e0d8` | `var(--color-border)` |
| `#b74b0c` | `var(--color-primary)` (the logo's rust; was `#d4813a` until 2026-09-30) |
| `#1c1408` | `var(--color-text)` |
| `#ef4444` | `var(--color-danger)` |
| `#f8f6f3` | `var(--color-bg)` |
| `#22c55e` | `var(--color-success)` |
| `#f59e0b` | `var(--color-warning)` |
| `#f0ebe5` | `var(--color-border-light)` |

These variables are defined on `:root` in `apps/admin-dashboard/src/index.css` and
already flip correctly under `[data-theme="dark"]`. Do not invent parallel hex
literals for the same roles.

Chips, pills and tinted boxes use the brand tones (owner, 2026-10-08), never blue,
indigo, violet, teal or cool grey: `--color-tone-rust-{bg,text,border}` for in
progress and info, `--color-tone-brown-*` for roles, types and plain labels,
`--color-tone-gold-*` for ready; green, amber and red stay for success, warning and
danger. Icons are lucide (`InlineIcon` in running text), not emoji; on/off controls
are SharedUI `Switch`. Details: `docs/ADMIN_THEMING_MOBILE_PLAN.md` § Stage 3c.

A row's Delete / Remove / Reject is `Btn variant="danger-outline"`; solid `danger` is
for the final confirm and bulk actions. Buttons are small (owner, 2026-10-10): `Btn` is
38px, `Btn small` 32px, chips and tabs 32px, and `Switch` is 40×22 unless a page asks
for `size="md"`; never draw a switch by hand or give a button its own `minHeight` (the
phone floor for a bare button is 32px). Inputs and selects stay 44px with 16px type on
a phone. Details: § Stage 3i. Pop-ups (`Modal`) render outside the page, so
never scope a pop-up's CSS under a page class (`.x-page .chip` does not reach it).
Native tick boxes, radios and sliders take the rust through `accent-color` in
`index.css`. Every colour must hold in dark mode too: a pale panel is `--color-bg`, a
track or hairline `--color-border-light`, a picked chip `--color-tone-rust-bg`, a red /
amber / green edge `color-mix(in srgb, var(--color-danger) 35%, transparent)` and kin;
behind a photo or video, and on the sign-in page, `--color-backdrop` (near-black in
both themes; `--color-text` turns cream in dark mode). White stays only where paper or
a QR code needs it (print previews, QR cards). Details: § Stage 3e.

The admin has a phone layout (≤767px) and a computer layout, which folds its rail
from 768 to 1023px (`AppShell`'s tablet band) and is short of room up to 1199px
(the CSS's compact band: the top bar shrinks search and the name chip to icons). Check
390, 768, 1024 and 1366px; 768–1199 is where wide tables and long button rows break.
What a computer shows, a phone shows (owner, 2026-10-12: "couldn't find Tables from
mobile view"): a folded rail and the tablet's section tabs keep every page's name
under its icon (a finger gets no tooltip), the phone's section sheet lists every
permitted page, and a page's phone layout keeps the computer's controls: a card list
that replaces a sortable table carries `SortFilterPanel`, a per-row action (rename,
delete) sits beside the picked chip, and a device or layout switch (the content hubs'
Desktop | Mobile) is offered on both. Never gate a control on `isMobile` alone; change
its shape instead.
Two pages that sound alike say which is which (nav audit, 2026-10-16): Customers →
Accounts on credit and Settings → Credit rules, Analytics (recent demand) and Forecasts
(revenue and restock plan, pointing to Purchasing → Reports), Daily Specials and
Promotions → Offers each carry a one-line `SeeAlso` to the other; Signage's TV health
tab is "TV status", never "Devices" (System → Devices is tills and kitchen screens).
Inside Settings, `OrderingControlTabs` drops its own Delivery tab and hides on the
Delivery tab, since the hub already offers it.
Nav check (2026-10-17): Posters (Customers & Marketing, promotion) and Labels (Manage,
packaging) each carry a `SeeAlso` to the other; Labels' permissions sit in the role editor's
"Menu, stock and buying" section, as Labels sits in Manage; Webhooks and Xero are tabs of
System → Integrations (`IntegrationsHub`, old paths forward); Shifts & Cash points to
Settings → Currency photos.
Nothing scrolls sideways (owner, 2026-10-09). A row of tabs or filter chips is
`TabScrollRow`, which wraps. A table goes in `.table-scroll` (or `TableCard` /
`ResponsiveTable`); one that does not fit its box becomes cards, one per row with each
value under its column's name (`utils/tableCards.ts` watches every table, so a new one
needs nothing; `data-table-scroll="keep"` is the way out). A cell holding a date, a
time or an amount is `TD_NOWRAP`; a `display: grid` column that holds a table needs
`minmax(0, 1fr)`. Details: § Stage 3f and § Stage 3h. `e2e/tests/phone-width.spec.ts`
(the e2e job's phone step) loads every website page, every order app route in `main.tsx` and
every admin page in `navConfig.ts` at 390 px and names each one that scrolls sideways.
The menu's edit-in-table grid as cards (owner, 2026-11-24: on a phone Select all lay over NAME, the headings were loose
words and each row's tick box was cut off): `.qe-table[data-cards]` in `index.css` drops the two pinned columns, draws
every heading as a chip, puts two values side by side (more from 700px), keeps a value's tick box (Selling today, On
menu) under its name and drops a column's filter menu under the row of chips. A heading that opens a menu inside itself
names its column with `data-card-label`, which `tableCards.ts` reads before the cell's words.

## Mobile first

Owner, 2026-10-20: "I want change everything mobile 1st rule. Not now. Slowly." Every new
screen, in every app and on the website, is written for the phone first: the plain styles are
the 390 px layout and wider screens add to it with `min-width` (a tablet band with both is
fine), or better, layouts that size themselves (`repeat(auto-fit, minmax(min(100%, N), 1fr))`,
`flex-wrap`, `minmax(0, 1fr)`); never a bare `@media (max-width: …)` that squeezes a computer
layout down. Old screens are converted only when a change touches them anyway, one file at a
time, never as a rewrite. `scripts/check-mobile-first.mjs` (CI) holds each file to its count
in `scripts/mobile-first-baseline.json` (a new file has none); run it with `--update` after
converting a file. Model: `ClockMachinePanel.tsx`. The admin stylesheet is mobile first
throughout (2026-10-20): a page that needs a different computer value hands it over as a
custom property (`'--cols'`, `'--card-pad'`, `px()` for units), never an `!important` phone
override of an inline style, and every input, select and textarea style goes through
`inputFont()` so a phone keeps 16px. The website views are mobile first too (2026-10-20), all
but `emails/layout.blade.php`, which stays desktop first because many mail apps drop `@media`. So are the
order app, the kitchen screen and the till (2026-10-20); the till's phone-landscape band
`(max-width: 900px) and (max-height: 500px)` caps the height, so the guard lets it be.
Details: `docs/MOBILE_FIRST.md`.

## Brand colours

The accent everywhere is the rust from the logo, `#B74B0C`; on a dark surface it is
the lightened `#C56F3D`. The full palette, the derivation rule and where each token
lives are in `docs/brand/PALETTE.md`. The old amber `#D4813A` is not a brand colour
any more; do not reintroduce it. Nor is the black-square logo: app and tab icons,
the dark-surface logo and link previews are generated by `scripts/brand-icons.py`
(table in `docs/brand/PALETTE.md`). The website and order-app headers draw the logo
with burning, glowing flames while the standard logo is set; those shapes are generated
by `scripts/brand-animated-logo.py`, not edited by hand. Video and GIF versions for social
media and both downloadable packs come from `scripts/brand-animated-logo-video.mjs` and
`scripts/brand-packs.py`. The flame alone (`brand/flame-mark.svg`, the menu's quiet no-photo tile)
and the banner pattern (`brand/flame-pattern.svg`) come from `scripts/brand-flame-mark.py`. Menu
colours follow `docs/brand/PALETTE.md` § Menu colours: no hue-from-id tints, prices as
"MVR 12.50".

An uploaded logo, dark logo, browser tab icon or link preview keeps its own shape (owner,
2026-10-10): `App\Domains\Content\BrandImages` saves the logos whole and see-through (PNG,
up to 1200 px), the tab icon on a clear square (512) and the preview at 1200 × 630, never
the 4:3 menu crop on white. Every write of those keys passes through
`ContentValidationService::normalizeForWrite`, which redraws a library picture from its
full-size master; never route them through `MenuImageProcessor` crops. Details:
`docs/brand/PALETTE.md` § An uploaded logo, tab icon or link preview. A dish cut out of a
photo on a plain backdrop, with a version for each upload slot, comes from
`scripts/food-photo-pack.py` into `backend/public/brand/photos/<dish>/` (§ Dish photo packs).

To regenerate the hex-in-style baseline after migrating a page:

```bash
cd apps/admin-dashboard && node scripts/generate-hex-style-baseline.mjs
```

## Local database: MySQL/MariaDB preferred

Although `README.md` / `docker-compose.yml` may mention `pgsql`, local/dev on this
project uses **MySQL/MariaDB** (see `AGENTS.md`). CI also runs a PostgreSQL
compatibility suite; site_settings migrations collapse duplicates with
`havingRaw('COUNT(*) > 1')` so PostgreSQL accepts them (aliases in `HAVING` are
rejected). Automated default tests use SQLite in-memory via `phpunit.xml`.

## Dhivehi webfont inspector

The Dhivehi font is picked in Content Hub → Everywhere → Dhivehi font (2026-10-18:
"faruma font is not showing"): Faruma, Noto Sans Thaana, FreeSerif, the phone's own, or an
upload (`DhivehiFontPicker.tsx`; the value is '', `preset:<key>` or the file's URL; one font
for both apps, `ContentWriter::ONE_SWITCH`, so the order app reads the website's pick;
`App\Domains\Content\DhivehiFont::PRESETS`, which `FONT_CHOICES` mirrors). Every stack in
`fonts.css` (both copies) carries `var(--font-thaana)` behind its Latin face, limited to
Thaana by unicode-range, and `/css/dhivehi-font.css` repoints it with `:root:root` (the order
app's bundle loads after it). Before, only `[lang="dv"]` used the Dhivehi face and the body's
stack won, so Faruma never loaded. Labels on "site" and the menu PDF follow the pick
(`LabelText::DV_FACES['freeserif']`, `DhivehiFont::pdfFile()`). FreeSerif's Thaana is a
pyftsubset of GNU FreeFont (`public/fonts/FREEFONT-LICENSE.txt`). A new face goes into
`PRESETS`, `FONT_CHOICES` and, to print on labels, `DV_FACES`. `DhivehiFontPresetsTest`.
Content Hub `dhivehi_font` accepts TTF/OTF natively. WOFF/WOFF2 inspection and
TTF→WOFF2 conversion need Python `fontTools` + `brotli` (`scripts/install-fonttools.sh`).
That pair is a deploy dependency (CI, TEST, production). Under `[lang="dv"]` / `[dir="rtl"]`
the stacks put the Thaana face first and its range includes the space (U+0020, U+00A0), so
Dhivehi words take the Dhivehi font's wide space, and letter-spacing is reset there
(owner, 2026-10-18: words ran together under Plus Jakarta's narrow space and the headings'
negative tracking). Faruma's lean is its real design; Noto Sans Thaana is the upright choice. A changed font
shows on the next ordinary visit (owner, 2026-10-18: it showed only in a private window): every
link to the sheet carries its version (`DhivehiFont::href()`, `versionLinks()` on the SPA
routes, kept a year; the bare address 60 s), each app's `main.tsx` runs `refreshDhivehiFont()`
(`packages/shared/src/utils/dhivehiFont.ts`) for the app roots Apache serves untouched, and the
order app's service worker asks the network first for it. Link to the sheet through `href()`. The CSS override route
`GET /css/dhivehi-font.css` is registered outside the `web` group so it stays
cookie-less.

## Labels (pack stickers, box labels)

Admin → Labels prints pack stickers (English and Dhivehi; A4 sheets, label-printer
sizes, round stickers) and A4 box labels, server-drawn with dompdf. Label types
(Frozen Hedhika…) carry the wording, brands (Bake & Grill, Amma…) the logo; every
sticker shares one header and footer with the complaints QR; every prepared print is
a saved label that can be reprinted or edited; a live preview (one sticker or the
first page, the box label) redraws beside the form as it changes. Any size prints
(owner, 2026-10-11): one-tap sizes such as 40 × 60 mm and 6 cm round, or one typed in
down to 30 × 20 mm, on a label printer or as many as fit on A4
(`StickerLayouts::PRESETS`, `grid()`; small labels get `SmallStickerDesign`). The admin
size picker mirrors the server's sizing in `labelSize.ts`, and
`fixtures/label_size_parity.json` holds both to the same answers: change them
together. Custom labels (`custom_labels`) are stickers for things not on the menu, with
their own brand, logo and wording, printed beside menu items (`kind: custom` in a
request, `c7` on a sheet link). Owner-only until `labels.print` /
`labels.manage` are granted; either grant carries the admin sign-in (`admin.access` is
satisfied by both in `PermissionCatalog::SATISFIED_BY`, owner 2026-10-11), so a cashier
or cook given Print labels signs in to Admin with phone + PIN and finds Labels in the
menu. Two renderer facts the views depend on: dompdf's baseline
rule differs from browsers (`LabelText::PDF_BASELINE_K`), and dompdf needs Thaana in
visual order (`App\Support\ThaanaVisual`, PDF path only; the menu PDF uses it too).
Below 1024px the live preview
is a bar pinned under the header (`PhonePreviewBar`), never a column under the form
(audit, 2026-10-11); the form folds Use the wording of (one type for the sheet; "Print as"
until round 4), batch and quantity behind More options,
shows each picked product's expiry before Prepare, and offers the last printed sheets as
Print again. A saved label is renamed in place (`InlineRename`), never with a browser
prompt. Built 2026-10-12 (owner: "build all"): a price (the menu's unless typed, on when
`label_show_price`), an EAN-13/EAN-8 barcode (`Barcode`, full-size stickers only), a net
weight, allergens bold in the ingredients (`bold_words` on a text piece; an item's from
Details, a custom label's typed) with a "Contains …" note, `lang: both` (English with the
Dhivehi name, ingredients and storage line beneath, full and compact designs), a draft
custom label previewed before it is saved (`POST /labels/custom/preview`, cache token
`d<token>` in the sheet link, never printed), pinned saved labels (`label_jobs.pinned`,
first in Saved labels and Print again), and Stickers on the kitchen screen for a batch
just sent (needs `labels.print`). Phones print the PDF, not the web sheet (iOS adds margins).
Dhivehi on stickers is Faruma, its headings thickened by hand (owner, 2026-11-25: "Need to
use nice dhivehi font", picked from the three faces side by side; Noto Sans Thaana was the
default from 2026-10-12 until then), or Noto Sans Thaana with a true bold or the website's
uploaded font by Labels → Settings (`label_dhivehi_font`, `LabelText::dvFace()`; never
change the default back without the owner's say); the web sheet and the PDF share the face,
and a second family in a Blade `{{ }}` must not be quoted there (Blade escapes the quotes
and the browser drops the rule). Dhivehi at hand-thickening 0.5 and up sets in the true
bold (`LabelText::DV_BOLD_FROM`). A custom label's row has Save, which prepares a full
sheet straight into Saved labels at the size Print labels last printed
(`rememberedSize()` in `labelSize.ts`), and the editor previews the first sticker of that
same sheet, so preview and print never differ. **The footer is always Bake & Grill's
branding** (owner, 2026-10-12: "Amma is a food brand label but the actual brand is
under Bake and Grill, so its branding should be used in the footer"): a food brand's
logo and name go on the header only; `LabelTypes::footer()` always takes the
business's lines, a footer has no brand and no by-line, and a brand's tagline prints
nowhere (the Brands editor no longer offers one). Footers are named presets (owner,
2026-10-12: "No easy option to select and edit branding footer"): `label_footers`
(`LabelFooter`), every line optional and an empty line printing Business Details' live
value, seeded as Standard (`is_default`, cannot be removed). A custom label
(`custom_labels.footer_id`), a label type (`label_types.footer_id`, the default for
what prints with it) and a whole sheet (`footer` in the sticker request, kept by the
saved label) each pick one, in that order of precedence (`StickerSheet::footerPreset`;
nothing picked prints Standard, `standardFooter()`, with the type's QR choice), and
`LabelTypes::footer()` turns the pick into the `footer` array the designs read
(`$d['footer']`; `ownFooter` prints a typed tagline where the tagline or website would
be, the phone kept). The QR goes `label_show_qr` → the picked footer's `show_qr` → the
type's; the full design draws the branded code `qr_branded`, small ones the bare `qr`.
The admin picks a footer with `FooterPicker` (select, pencil to edit in place the
footer that prints, picked or `fallback`, + for new; `FooterModal` shows each blank's
live value as the placeholder) on the custom label editor, a type's editor and Pack
stickers → More options, and lists them under Wording and logos → Footers;
`GET /labels/footers` needs `labels.print`, the writes `labels.manage`. Never add a
second footer choice (a settings key, a radio) beside the preset, and never give a
footer a brand again. A footer also picks its look (owner, 2026-10-12: "different
styles"): `label_footers.style`, one of `LabelFooter::STYLES` (dark, light, rust,
plain, logo), drawn by every design through `StickerDesign::footerPalette()` (band
fill, rule, inks, QR border, whether the whole logo `wordmark` stands for the name);
a new look goes into those two and `LOOKS` in `FooterPicker.tsx`, nowhere else. A custom label also
keeps the language it prints in (`label_lang`; `langOf()` in `CustomLabels.tsx`).
`lang: both` is bilingual on every part and every design (owner, 2026-10-12: "Not
showing both languages correctly"): heading, name, ingredients, how to use, note, date
labels, use-within and storage line, EN with DV beneath or beside, on full, compact,
small and round (`$d['both']`; `SmallStickerDesign::pairLine`), and the full design's
picture band shrinks to what the text leaves (`$band`, down to none) so the middle never
overlaps. The PDF sets Noto Sans Thaana from the derived composed files
(`fonts/pdf/NotoSansThaana-*-composed.ttf`, each letter+fili pair one glyph from
U+E000, `scripts/thaana-composed-font.py`, `fixtures/thaana_pairs.json`) because
dompdf ignores Noto's mark positioning: `ThaanaVisual::order($text, composed: true)`
and `ThaanaVisual::pair()`, switched by `LabelText::dvFace()['composed']`, PDF path
only; the browser keeps the plain webfont. The
editor uses `LabelSizePicker` and, below 1024px, `PhonePreviewBar` inside the Modal,
with `ModalActions` for Close / Print… / Save and a ConfirmDialog before discarding
changes; the long parts are `<details>` folds (`.cl-section`). Round A of the advanced
features (owner, 2026-10-12: "All"): every sticker print has a code (`label_prints.code`,
`LabelPrint::newCode()`, no 0/O/1/I) that the full header and the 99 mm compact band
carry as a QR (`BatchLink`, `b=i12:CODE` on the sheet link, setting `label_batch_qr`;
a preview carries `PREVIEW`) opening the public pack page `GET /b/{code}`
(`LabelBatchPageController`, `labels/batch.blade.php`, no permission, `noindex`, the
complaint link carries the code); printed stock near its expiry comes from the print log
(`ExpiringPrints`, `GET /api/labels/expiring`, the `ExpiringStock` card over Pack
stickers with Reprint → `?item=` / `?custom=`, and `labels:check-expiring --days=2` at
08:10 under the row `owner_labels_expiry`, marking `expiry_alerted_at` so a batch is told
once); allergen pictograms (`AllergenIcons`, SVG data URIs with the word beneath, the
chilli from `spice_level`) sit above the note on the full sticker only, setting
`label_allergen_icons`. Round B: the ingredient glossary (`label_glossary`,
`LabelGlossaryEntry::lookup()` with plural and prefix variants, `LabelIngredients::translate()`
and `missingWords()`; a Dhivehi line prints only when every word is known, `dv_from`
says where it came from; `IngredientGlossary.tsx` on Labels → Settings); packed-for
stickers (`for` / `for2` in the request, `packed_for` in the sticker data, drawn by
every design but the round ones; `GET /api/labels/deliveries/{id}/stickers` and
`/catering/{id}/stickers` fill the form through `?delivery=` / `?catering=`); and a
promotion flash (`promo` was_now or text, `StickerSheet::promoOf()`,
`StickerDesign::flash()` on the full name row and the compact band, where it replaces
the batch QR; `PROMO_PRESETS`). Round C: a nutrition panel per 100 g from the recipe
(`inventory_items.nutrition`, `App\Domains\Labels\Nutrition`, `items.label_show_nutrition`;
prints only when complete; a custom label types `label_nutrition`; `NutritionCard.tsx`),
pack numbering (`number`, each copy drawn with `pack_no` / `pack_of`), print-ready sheets
(`marks`, `bleed` 0–5 mm on a single label, `StickerSheet::printReady()`, ticks in
`stickers.blade.php`), and straight-to-printer output (`LabelRaster` draws a page with GD
at 203 or 300 dpi from `build()['vectors']` for the QR and barcode; `ZplEncoder`,
`TsplEncoder`; signed `/labels/stickers.zpl`, `.tspl`, `.png`; `scripts/label-print-agent.mjs`
on the staff computer; `LabelPrinterCard.tsx` keeps the printer in the browser).
Wrap-around labels (owner, 2026-10-12: a juice bottle's label "with 2, 3, 4, 5 different
parts"): a label at least 90 × 25 mm and 2.5 × as wide as tall gets `WrapDesign`
(`StickerLayouts::design()` → `wrap`, mirrored in `labelSize.ts` and pinned by the parity
fixture; presets 200 × 50, 180 × 40, 150 × 35, 120 × 40), its parts side by side in the
order the product keeps (`label_wrap` JSON, `WrapConfig`; brand, legal, nutrition, dates,
barcode, QR, marks, free text, packed), a flavour band along the bottom, recycling marks
as glyphs of the symbol font (`LabelMarks`, `LabelText::FONTS['sym']`,
`scripts/label-symbol-font.py`) plus the tidy man and mark pictures, and
`label_nutrition_per` (g or ml); `WrapParts.tsx` edits it on the item's Label tab and the
custom label editor, as strips you can see and touch (round 2, owner 2026-10-13:
`StripEditor.tsx`, a count picker, a board to the label's proportions, a sheet per strip,
drag to reorder; `WrapDesign::strips()` reports each strip's box and the parts left out,
carried as `wrap` in the sticker summary and the draft preview, and `StripOverlay` lays
touch zones over the preview through `SheetPreview`'s `overlay`). Parts share the width
by weight (`WrapDesign::share()`): too narrow,
every part shrinks to its floor before any is dropped (`DROP_ORDER`), so nine parts print
on 180 × 40 mm. The barcode SVG is sized in its own units (`Barcode::svgDataUri`, no mm):
dompdf's SVG library ignores the viewBox, and a size in mm drew the bars twice as tall as
the box on every design. Labels opens on **Make a label** (owner, 2026-10-13: "Still
its v confusing and not user friendly"): `MakeLabelWizard.tsx`, the hub's first tab, four
steps (what it is for, with a menu item switched on for labels as it is picked; which
label, as picture cards with everyday names from `LABEL_CARDS` drawn by `LabelSchematic`;
looks right, one live preview with language, dates and quantity and the full editor behind
All details; how many and print, through the same sticker request as Print labels). The other
tabs stay for those who know them; a new way to print a label goes into the wizard too,
not beside it. **Tap to edit** (round 3, owner 2026-10-13): a tap on a part of the preview
(the wizard's step 3, the custom label editor, the item's Label tab) opens that part's boxes
alone. Every design marks its parts (`LabelSpots::open()` / `close()` / `at()`),
`StickerSheet::pieces()` strips the markers before any renderer sees them (the raster reads
every piece's x and w), `summary()` carries the first product's boxes as `spots` beside
`wrap`, and the Admin lays `SpotOverlay` over the preview and opens `QuickEditSheet` with
what `quickSpec()` (`QuickEdit.tsx`) says the part needs; the three hosts share
`labelDrafts.ts` and save only the sheet's keys (`pickKeys`). A new part on a sticker gets a
marker in every design, a name in `SPOT_NAMES`, a case in `quickSpec()` and a key in
`LabelSpots::KEYS`. **Plain words** (round 4, owner 2026-10-13): on screen the tabs are
Print labels (`/labels/stickers`) and Wording and logos (`/labels/types`), the footer is
the bottom strip, Print as is Use the wording of, the wrap strips' default set is Reset,
and every fold of a label form opens with a one-line `FoldHelp`; routes, code and data
keep their names (`label_footers`, `FooterPicker`, `footer_id`), so a new screen uses the
screen's words and the code the code's. Zero state and tour (round 5): an empty Print
labels list offers Choose which items get labels (`ChooseItemsModal`, ticks saved at once)
and Make a label, and `LabelsTour` (four cards, `localStorage['labels.tour']`, How it works
on the wizard) opens on the hub's first visit; a renamed or new tab goes into its fourth
card. My label rolls (round 6): the rolls and sheets the business owns, the setting
`label_rolls` (`LabelRolls::normalise()`, sent with `GET /labels/layouts` as `rolls`),
edited under Settings (`LabelRollsCard`); every size picker shows them first and folds
the rest under More sizes (`LabelSizePicker` `rolls`, the wizard's roll cards,
`rollMatches()` in `labelSize.ts`), and with none registered nothing changes. Templates
(round 7): a label's settings without the product, never its name, pictures, barcode or
price (`label_templates`, `LabelTemplates::KEYS`, the built-in ones in
`LabelTemplates::BUILTIN`; `GET` / `POST` / `PUT` / `DELETE /labels/templates`); Start
from on a new custom label and on a menu item's Label tab (`StartFromRow`,
`applyToCustom` / `applyToItem` in `labelTemplates.ts`; another label is offered as a
template too, `templateOfCustom` / `templateOfItem`), Save as template on every label
(`SaveAsTemplate`), the list under Wording and logos (`LabelTemplatesCard`). The drag
designer (round 8): a product keeps per design the parts moved or resized by hand
(`items.label_layout` / `custom_labels.label_layout`, `LabelLayout::clean()` /
`apply()` on the marked runs in `StickerSheet::pieces()`, before the markers are
stripped); `SpotOverlay mode="move"` with `ArrangeBar` (Move and resize, Back to
automatic) on the custom label editor, the item's Label tab and the wizard; a part with a
box of its own (`LabelSpots::at`) is `fixed`; a wrap label is arranged by its strips. A
new design that places parts goes into `LabelLayout::DESIGNS` and `MOVABLE_DESIGNS`.
Badges (round 9): up to four keys from `LabelBadges::CATALOGUE` per product
(`label_badges`), drawn by every design as rust pills under the name through
`LabelBadges::pills()` (rectangles and text, so the raster draws them too), picked with
`BadgePicker` or the tap sheet's `chips` input; a new badge goes into the catalogue (and
`BADGE_FALLBACK`), nowhere else. Variable runs (round 10): a row of a sticker request may
carry its own batch, quantity, dates and packed-for (`StickerSheet::RUN_KEYS`,
`cleanRun()`, `rowRequest()` over the sheet's request in `build()` and `summary()`; the
link's `runs`; the print log per product), typed in the Details fold of each picked row
on Print labels; a new per-print value that a row may own goes into `RUN_KEYS`, the
rules, `runPayload()` and the fold together. Scan to reprint (round 11): every sticker
print keeps the request that made it, one product (`label_prints.request`,
`App\Domains\Labels\Reprint::of()`; `rebuilt()` from the columns for older rows), and
`GET /api/labels/prints/{code}` gives it back with the pack's dates; the pack page's
"Staff: print this sticker again", the scan row on Print labels (`ReprintScan`,
`codeFromScan()`) and Print again on the print log all open `?code=`, whose print is
logged with `details.reprint_of` and a code of its own. A new sticker request key that
a print must replay goes into `Reprint::KEYS` (the saved label's keys too). Print when
packing (round 12): a plan task carries the batches made for it (`batches`,
`ProductionTasks::madeFor()`), and the kitchen screen lists each with a count box and
Print stickers, on the roll and in the language from `LabelRolls::kitchen()`
(`label_kitchen_roll`, `label_kitchen_lang`, picked under Labels → Settings → My label
rolls; `kitchen` on `GET /api/labels/layouts`); the PDF's window is opened in the tap
itself so a tablet does not block it. Label stock (round 13): a roll in `label_rolls`
may carry `left` and `low`; every real print is counted off the roll it names (`roll`
in the request, else the roll of that size; `LabelRolls::consume()`, labels on a
printer roll, sheets otherwise), the pickers show what is left, and the owners hear
once at the level through the registry row `owner_labels_roll_low`
(`RollStockAlert`), forgotten when the roll is counted up again. Mock-up preview (round
14): a preview's reply carries `mock_urls`, the first sticker drawn by the server on a
jar, bottle, box or lid (`StickerMockup::scene()`, curved labels as squeezed strips;
`mock` on the signed sheet link, `labels/partials/mockup.blade.php`), shown by the
Mock-up mode on Print labels and Flat / On a … at the wizard's step 3. Round 15: an
item's serving size (`items.label_serving_g`) prints per-serving values beside per 100
on the full and wrap designs (`Nutrition::scaled()`), and every shelf-life box offers
the usual days for its storage (`LabelSettings::SHELF_LIFE_SUGGESTED`, `shelf_life` on
the layouts, `ShelfLifeHint`), filled only on Use. Round 16: a phone or tablet in
Chrome prints to a Bluetooth Low Energy label printer straight from the browser
(`bluetoothPrinter.ts`: pair from a tap, the first writable characteristic of a known
printer service, the same TSPL/ZPL links in 180-byte chunks), chosen as `via:
'bluetooth'` on the printer setup; iPhones cannot, and the card says so. Wording lock
(round 17): a label's legal lines (`LabelSignoffs::LINES`: name, ingredients, allergens,
storage, after opening, net weight, nutrition) are signed off into `label_signoffs`;
with `label_wording_lock` on, `stickerLinks()` refuses a real print whose lines differ
from the last sign-off (previews draw), and every print logs `details.signoff`. A new
line that has legal weight goes into `LabelSignoffs::lines()` and `LINES` (and
`LINE_NAMES` in `WordingSignoff.tsx`). Label audit, Batch A (2026-10-16): a sized item's
sticker is for one size, `size` on its request row (a `RUN_KEYS` key, so Print again and
scan-to-reprint keep it; `StickerSheet::forSize()` hands the designs a copy carrying the
size as the `labelSize` relation): its price (a typed label price still wins; with no
size, the cheapest prints as "From MVR …") and its recipe rows (`LabelIngredients::sizeOf`,
`sizeRecipe()` 'shared' when the size has none and the unsized rows stand in, said in the
summary, never on the sticker); never the Daily Specials price. Print again dates by the
saved label's choice (`LabelJob::dateMode`, `reprint_dates` in its request, set with
`PUT /labels/jobs/{id}` `dates`): "shelf" clears the sheet's and every row's dates so they
are worked out from today, "keep" keeps the typed use-by and refuses one already past; a
label with no typed use-by is "shelf". The Print pop-up types a use-by for one print (the wizard did until 2026-11-26), and the
signed nutrition line carries the serving size and the per-serving values. Batch B: a preview's summary carries `wording` (the products the lock would refuse and
`LabelSignoffs::refusalMessage()`, the refusal's own words) while the refusal itself stays in `stickerLinks()` for real prints, and `dropped` (`StickerSheet::dropped()`: the Dhivehi name, ingredients, photo, QR and badges the size could not draw; a wrap label's parts left out as narrow); `PrintChecks.tsx` shows both on Print labels and the wizard (Prepare / Print off while refused, Sign off in a pop-up), the Print pop-up shows the use-by with the short-life mark, both say the links last 30 minutes, a kitchen task carries `stickers_locked`, and a Bluetooth send that stops part way says how many stickers went (`stickerEnds()`, `PartialSendError`). A new part a design may leave out goes into `dropped()`. Batch C: a print is counted off a roll only by `LabelRolls::pick()`: the roll it names when that roll is this very size, else the one roll of that size; two or more of one size with none named is never guessed (nothing counted, their names in `roll_unsure` on the summary, preview too), and the screens ask (`pickRoll()` in `labelSize.ts`, the Which roll box on Print labels, the tapped roll in `LabelSizePicker` and the wizard). `consume()` reads and writes the count in a transaction under a row lock, from the database, not the cache. Every print path sends its roll: Print labels, the wizard, a custom label's Save (the roll remembered with the size, `rememberedRoll()`) and the kitchen screen (`label_kitchen_roll`). Batch D: the kitchen screen's Print stickers for today's packs (`TodaysPacks.tsx`) lists every batch of today's plan tasks for items that print labels, with what has printed for each (`printed` and `mfg` on a task's batches, from the print log by batch; `label_enabled` on the task), ticks the bare ones, and prints them in one PDF, each row with its own batch, dates, size and `pi` (a row's `pi` is kept on its print, `kitchen_production_item_id`, and replayed by `Reprint`), and a pack the wording lock refuses is never ticked. Follow-ups (owner, 2026-10-16: "All"): a size whose legal lines differ from the item's is signed off apart (`label_signoffs.size_id`, `LabelSignoffs::sizeOf()`, a `size` line, `?size=` / `size` on the sign-off routes, `own_recipe` on a product's sizes; a size printing the item's lines stands under the item's sign-off, and `forPrint()` takes `StickerSheet::printProducts()` keyed `i12|size`); the kitchen sends a sized task's `size`; a custom label's Save sends `save: true` (kept under Saved labels, drawn as a preview: no print log, no roll counted, no print counted on the job); and every request row has its own key (`row`: "i12", then "i12r2"), so two batches or sizes of one product are two rows with codes of their own (`codes` and `Reprint::of()` follow the row; array rows merge only when their details match, a sheet link's rows never). A Label type box carries a + beside it, as Brand does (owner, 2026-10-17: "why no option to add new label type here"): `NewTypeButton` in `TypesAndBrands.tsx` opens the Wording and logos type editor and picks the new type, on the custom label editor and, with `labels.manage`, the item's Label tab. **Pouch labels** (owner, 2026-11-11: the
frozen momo's zip pouch, "different type of background… steam, frying and other types"): a product with
`label_pouch` (`PouchConfig`: a look named after the pouch's colour, `LOOKS`, and a cooking method,
`METHODS`, with the pill's words, icon and fallback how-to-use) prints `PouchDesign` on a landscape label
(`PouchConfig::fits`; `StickerSheet::designOf()` decides per product, so never read `$sheet['design']` for
what a sticker draws), filled boxes only, the photo cut to a circle (`PouchDesign::circle`), the name in
Lobster (`FONTS['lob']`). A new pouch colour or cooking method is a row in `PouchConfig` (and
`POUCH_FALLBACK` in `PouchPicker.tsx`), never a new design; presets r120x53, r140x62, r160x70; templates
`momo-pouch*` and `pouch-any`; the wizard's Pouch or bag front card. The business's logo and name
stand in the strip beside the ingredients; the size word prints as "Small Pack" (`packWords()`), where `pack_place`
says (`PouchConfig::PACK_PLACES`: panel tag, photo badge, line), never a bare "Small" over the count; a cut-out
photo is fitted whole in the circle. Nothing prints twice on it (audit, 2026-11-11: the phone only in the strip, the
business name only under its logo, no line that repeats the name) and the dates, batch and packed-for always print
(a block's sixth entry in `PouchDesign::strip()`); badges, promo flash, barcode, nutrition and packed-for are drawn.
`SheetPreview` keeps the page on screen until the next has loaded, never a blank, with View bigger under it. Every size in one go (owner,
2026-11-11: "an easy option for 3 sizes with photos"): Pouch labels in every size (`PouchSetModal`, the wizard's
Something else and Custom labels; `POST /labels/pouch-set`, `PouchSet`) makes a custom label per size, "Chicken Momo
(Small)" printed without the bracket (`PouchSet::printName`), with the shipped momo photo or a Library one, and a
saved label for each at its own size; nothing prints until Print. `PouchLabelTest`, `PouchSetModal.test.tsx`. A bottle with flat sides (owner, 2026-11-11: Amma's
Theluli Rihaakuru, a four-sided bottle 21.5 cm about): `label_wrap.faces` (`WrapConfig::FACES`, The bottle's shape in
`WrapParts.tsx`) divides a wrap-around label into equal faces, a part to a face (`WrapDesign::faceBoxes()`), so a fold
never crosses a part, with `label_wrap.corner` mm (3 by default, Room at each corner) clear each side of a fold, as a bottle's corners are rounded; preset r215x40; the built-in template `rihaakuru-bottle` brings the product's name, the Amma
brand and its photo (`product`, `brand`, `photo` on a `BUILTIN` row, as the momo ones bring their plate). The wrap part
`maker` is the business's own side (logo, name, phone, website, address, complaints QR); `label_wrap.exp_label` words the
expiry box ("Best before"); Make one beside a barcode box gives an in-house EAN starting with 2 (`inHouseBarcode()`). The
Amma brand's shipped logo is the round "AMMA'S" mark (owner, 2026-11-11). A brand is matched by `LabelBrand::key()` (lower case, no possessive: "Amma’s" is "amma"; owner, 2026-11-12: the brand typed as Amma’s was not picked by the template and printed the business logo), so a built-in template's `brand` goes through `LabelBrand::named()` and a shipped logo is found by that key too; never match a brand by its exact name.
The plain Rihaakuru's square jar has a template of its own (owner, 2026-11-26, from photos of the jar against a ruler, about 6.5 cm a side: "name in English and dhivehi… Instead of mfd. put packing date… for the default photo can u put a tuna fish"): `rihaakuru-jar`, preset r240x60 in four faces of 60 mm, `label_lang` both with `product_dv` (a `BUILTIN` row's Dhivehi name, filled by `applyToCustom` like `product`), `label_wrap.mfg_label` "Packed on" (Words on the made-on date box in `WrapParts.tsx`, as `exp_label` words the expiry's; in Dhivehi a label that says packed says ޕެކްކުރި), and a drawn tuna (`brand/photos/rihaakuru/tuna.png`, an illustration until the owner uploads a photo). On a face about as tall as it is wide (`$nh >= 30` in `WrapDesign::brand()`) the picture stands under the name, which takes the face's width. **The main part is second, never first** (owner, 2026-11-26: "move the main page which is on the left side to 2nd in all the templates and labels so main part will not have joint"; a label's two ends meet at its left edge): `WrapConfig::DEFAULT_PARTS` leads with the marks, the bottle templates with `maker`, `WrapConfig::mainSecond()` brings the last part round when the brand part leads (run once over saved labels, items and saved templates by migration; an order typed afterwards is kept as typed), and `partsForCount()` in `StripEditor.tsx` drops the least important strip, not the last. On a bottle's front face the brand's name is the large line with the heading small under it, and the product's name sets up to 40 pt (same day: "make the brand name bigger and clear and rihaakuru also bigger"). A barcode typed on the label prints on the dates side; a template never carries one. **No QR code beside the barcode** (owner, 2026-11-26: "Dont keep barcode and any qr code nearby"; a till's scanner must find the bars alone): on a label with a `maker` part the pack's code leaves the dates side when a barcode is there and stands under the complaints code on the business's side (`WrapDesign::packCodeOnMaker()`, one-line captions FEEDBACK and PACK INFO); the default order is `qr, brand, legal, nutrition, dates, barcode, marks`, and `WrapConfig::codesApart()` moves a QR strip that neighbours the barcode strip, the label's two ends counted as neighbours (run once over saved labels, items and templates by migration). A wrap label with no `maker` part and no strips of their own for the two still draws them both on the dates side: give such a label a QR strip.
`BottleFacesLabelTest`. The wizard comes to a label at the size it is made for (owner, 2026-11-11: a momo label
made from its template still asked "which label" with the big sticker picked): a new custom label's `onSaved` hands
over the size its editor showed and the wizard goes straight to Looks right; a pouch label or a bottle with flat sides
picked from the list has its size picked at step 2 (`sizeMadeFor()` in `MakeLabelWizard.tsx`). Label audit
(owner, 2026-11-11: "Audit the whole label generator and fix all issues"; every size in English, Dhivehi and both, with
a 39-letter name and a full list): **the ingredients print whole before anything optional does** (on the full sticker
the type goes to 5.6 pt, then the barcode's band, the pictograms and HOW TO USE give way in turn, `$steps` in
`StickerDesign::full()`); **one line of text never leaves its box**: `LabelText::fitted()` (the size that fits, else
cut with "…" by `clip()`) for a name, a footer line or a storage line, and `LabelText::cut()` for a list kept to the
lines it has room for, so a new line of text on any design is set through them, never a bare `fitPt()` with a floor;
a narrow compact sticker (50 to 66 mm) breaks its storage line at the bullet and shares each footer line by what it
holds; `dropped()` reports "Part of the ingredients" when the list was cut. On screen: Print labels says when a picked
pouch or flat-sided bottle label is at a size that cannot draw it, with one tap to its size (`size-made-for`); Saved
labels and Custom labels rows carry words on their buttons (PDF, Change, Copy, Pin, Remove); the made-on date is the
shop's day (`utils/dateHelpers.today()`), never `toISOString()`. `LabelAuditFitTest`. Every expiry box that takes a
date carries `ExpiryChips` (owner, 2026-11-12: "easy expire date selection. 1 month, 2, 3"): Shelf life (empty, the
label's own), 1, 2, 3 and 6 calendar months from Made on (`monthsAfter()`), a months pick moving with Made on
(`expiryForNewMfg()`); a date input on these forms takes `DATE_BOX` so an iPhone keeps it in its column. Dates by hand (owner, 2026-11-23: "keep the date part blank so it can be hand written sometimes"; "expiry option 3 months or x month from the manufacturing date"): `PrintLabelModal` keeps Print the dates in plain view above Made on (a `Switch`, `fill`); off, Mfg date prints blank and Use by on the label offers Blank, 1, 2, 3, 6 months or the shelf life, sent as `exp_rule` (`StickerSheet::expRuleOf()`, kept by the sheet link and `Reprint::KEYS`) and printed in the expiry's place as "Mfg + 3 months" (`expRuleText()`, as long as a date so it holds the date's line on every design); printed dates always win over a rule. The pack page of a hand-dated print says Written on the pack, with the rule as "3 months after the date made" (`by_hand`, `LabelBatchPageController::ruleWords()`), never a dash or a state. A sheet is saved under a name of its own when one is typed (owner, 2026-11-12: `save_as` on the sticker request, Name for this sheet (optional) under More in the Print pop-up and on Print labels; never part of the request's hash, so the same sheet again is the same saved label, renamed). **Four tabs and one Print** (owner, 2026-11-14: "Still i feel saving, printing ect of labels are
confusing"; "It should be dated before printing"; "dont delete any features"): the hub is My labels (`/labels/mine`, `MyLabelsTab`: every
custom label and every menu item on labels, one row each with Print and Edit; Scan to reprint and Sheets printed before, the old Saved
labels with the print log, fold beneath), New label (the wizard), Box labels and Setup (Wording and logos and Settings as two parts,
`SetupTab`). Print on a row, and Print… in the custom label editor, open `PrintLabelModal`: how many, Made on, Use by with the months
chips, the paper, the language and the label drawn with those dates; nothing prints until Print, and there is no Prepare. It opens at
the size that label printed at last (`rememberedSizeFor()`), else the size made for it. **Save is only ever "keep this label's
changes"**: never add a button that saves a sheet by hand, and a new way to print one label goes through `PrintLabelModal`. A screen
that lost its tab keeps its address through `under` on its `HubTab` (`/labels/stickers`, the full Print labels form for several
products on one sheet; `/labels/custom`, `/labels/saved`, `/labels/types`, `/labels/settings`): never drop one, links from deliveries,
catering, the pack page and the print log land there. Where this section says Make a label, Custom labels, Saved labels, Wording and
logos or Settings, it names those screens, now inside the four tabs. `PrintLabelModal.test.tsx`, `MyLabels.test.tsx`,
`LabelsHub.tabs.test.ts`. A custom label's row says what tells it from the next (owner, 2026-11-14: "How do i knoe the size from the label? Do i need to open every time. Is there any view option"): `packLine()` (the pouch's pack word, the count, the net weight, the price, the barcode), and View (`ViewLabelModal`, the thumbnail too) draws the label at its own size without printing; Batch number sits in plain view in the Print pop-up, not under More. **The pack's code on every label, and Batches** (owner, 2026-11-14: the momo pouch had its PACK INFO code, the Theluli
Rihaakuru bottle had none; "Can make that for all, including box labels. And add a page to view all"): a wrap-around label draws the
pack's QR in its dates part, beside the barcode, when no `qr` part prints it (`WrapDesign::dates()`); a design with one QR place (the
compact sticker with no room in its band, the small upright ones, the round ones from 70 mm) prints the pack's code there in place of
the complaints code, whose job the pack page does too (`StickerDesign::packQr()`); a label too small for a QR that scans leaves it out
and `dropped()` says "Pack QR code" once (the summary is measured with `BatchLink::PREVIEW` on it). A box label has a code of its own
(`label_prints.code`, `b` on the box link, `BoxLabel::pieces()` draws it top right of Deliver to as SCAN FOR BOX INFO) and `/b/{code}`
answers with `labels/box-page.blade.php`: the shop, the boat, the delivery, the PO, the box number and the contents, never the
contact's name or number, since anyone who scans the box opens it. The fifth tab, **Batches** (`/labels/batches`, `BatchesTab`), lists
every print with its code, batch number, dates and state, found by code, batch number, product or shop (`q` and `group` on
`GET /labels/prints`). A new design draws the pack's code or leaves it to `dropped()`; never a second code per print.
`LabelBatchTest`, `BoxLabelTest`, `BatchesTab.test.tsx`. The pack code is a coarse QR (owner, 2026-11-14: "too small and denser difficult to scan though phone"): `BatchLink::qr()` encodes the address in capitals (`HTTPS://…/B/CODE`), which a QR packs as 25 squares a side instead of 29, the site answers on `/B/{code}` as on `/b/{code}`, and the pouch draws it up to 15 mm (the wrap label up to 17); never put lower case or a longer path into that address, and never shrink the code below 8 mm. The pages those codes open wear the brand (owner, 2026-11-14: "enhance the qr info page with bake and grill branding"): `labels/partials/page-brand.blade.php` (the dark hero with the flame pattern, the dark-surface logo, name and tagline, the pack's photo in a ring, its state, price and count as chips) and `page-maker.blade.php` (Made by, the phone as a tel: link, the address, Order online and See the menu), shared by `labels/batch.blade.php` and `labels/box-page.blade.php`; `LabelBatchPageController::maker()` is always the business, whatever food brand is on the pack. **A custom label keeps its size** (owner, 2026-11-14: "When in my label edit is clicked, its not opening the saved label exactly like size and everything"): `custom_labels.label_size` (`StickerLayouts::cleanSize()`: shape, preset or typed millimetres, what it prints on, rounded corners), saved with every Save in the editor, set by Pouch labels in every size, and by a label's first print when it had none; the editor, View and the Print pop-up open on it (`PrintTarget.size`, `startingSize()`), then on the size this device printed it at, then on the size made for it. A size change in the editor is an unsaved change. A menu item's label still remembers its size per device. A wrap-around label has a border (owner, 2026-11-14: "There is no boarder in teluli Rihaakuru"): `label_wrap.border`, on unless switched off (Border around the label in `WrapParts.tsx`), a thin rust line just inside the cut drawn by `WrapDesign::draw()` as two filled boxes, never an outline. Words print in pure black (owner, 2026-11-14: a colour laser's print was "little low" in quality): `StickerSheet::crispInk()`, run on every sticker's pieces and on the box label's, turns the dark text inks (`TEXT`, `DARK`, and `MUTED` under 6 pt) to `#000000`, since a colour printer builds a dark brown from four toners and small type goes soft; fills, rules and the rust keep their colour, and a new design's text goes through it by going through `pieces()`. **The round sticker has a cap and a foot** (owner, 2026-11-16: "enhance the circular label"; it was words on white): the
brand in cream on a rust segment at the top and the storage line with the business's line on a segment in the footer's
colours at the bottom (`StickerDesign::cap()`: thin filled strips that follow the circle's edge, since neither the PDF
nor the printer's bitmap clips a box; a plain footer keeps the rust strip and a dark line), the dates as two tabbed
boxes side by side from 45 mm, the product's photo in a rust ring beside the ingredients from 56 mm (`PouchDesign::circle`;
with no list it has the middle to itself), and the list given the batch line's room on a circle too small for one, its
type stepping down a little before a line is cut and the word INGREDIENTS giving way when the middle is squeezed. Under
45 mm (`SmallStickerDesign::circle`) the same cap and foot with the dates on two lines. A new part on a round sticker
sits between the cap and the foot, never on them. The built-in template `jhol-momo-round` (Frozen Jhol Momo, a round
80 mm label for the tub's lid: the momo plate, the one list for momo and jhol, wheat and sesame, 30 days, the price)
came with it; since 2026-11-16 it carries the owner's own picture (`brand/photos/jhol-momo/jhol-momo-bowl.png`, a cut-out) and
the list from the owner's two recipes (`LabelTemplates::JHOL_MOMO_INGREDIENTS`: "Momo: …. Jhol: ….", each by weight,
Ajinomoto as monosodium glutamate, peanuts a third allergen). The whole list fits the side labels; a single round label
cuts it and says so. **Lid and side labels** (owner,
2026-11-16: "on the top of the container circular label with name and photo. At the side rectangular label with other
details"): `custom_labels.label_part` (`lid` | `side`, `App\Domains\Labels\TubSet`; custom labels only). A lid on a round
size draws `StickerDesign::lid()` (the cap, the photo large in a rust ring, else the mark or the logo, the name, the
heading and what the pack holds, and `roundFoot()`, the foot the full round design shares): no ingredients, no dates, no
QR, and `dropped()` reports none of them, nor the photo a side label leaves out, since the other label carries each. A
side label is an ordinary rectangular label. The lid's picture is as big as the circle allows (owner, 2026-11-16: "Make the
picture big as much as possible"): a slim cap, tight rows, and a cut-out (`PouchDesign::isCutout()`) drawn whole with no
ring, across the circle's width. Both print the name without "(Lid)" / "(Side)" (`TubSet::printName`). Lid
and side labels (`TubSetModal`, beside Pouch labels in every size on the wizard's Something else and Custom labels;
`POST /labels/tub-set`, `labels.manage`) makes the two with a saved label each, from the form's words over a built-in
template's (`TubSet::templates()`: a `BUILTIN` row with a `product` that is not a pouch or a wrap); the editor's Lid or
side of a tub fold sets the part on any custom label. A new part of a tub is a row in `TubSet::PARTS`. The
lid is what a shop scans (owner, 2026-11-16: "on the lid, price and item barcode for shops to use, and in the side label
other qr codes, ingredients"): `lid()` draws the label's barcode with its digits over the foot, in the heading's place,
on a lid of 70 mm or more (smaller, `dropped()` says Barcode), and the set keeps `label_barcode` on the lid label only.
The form takes the barcode (Make one) and, under More details, the Dhivehi name, heading, storage, language, brand, how
to use, note and Dhivehi ingredients; Edit on a made label opens the full `CustomLabelModal` for everything else. Both
set forms take a photo dropped on the box or picked with Upload a photo (owner, 2026-11-16: "no photo add and drop
option"; `PhotoDrop.tsx`, `POST /labels/pictures`): the server keeps a label picture as a PNG or WebP of at most 4 MB,
so a phone's JPEG or a bigger file is redrawn in the browser first (`labelPictureFile()`, 1600 px, WebP else PNG). A menu
item has no part of its own (owner, 2026-11-16: "Need it in menu items also"): the print says which, `part` on the
sticker request (kept by the saved label, the sheet link and `Reprint::KEYS`; it wins over a custom label's own), picked
under Which label in `PrintLabelModal` (items only: The usual label, Lid, Side), which moves the size to a round one for
the lid and a rectangle for the side. **The pair sheet** (owner, 2026-11-16: "Circular one and
rectangular one come side by side?" → "Build"): a round layout's request with `pair_w` / `pair_h` (the side label's
size; `pair` after `normalise()`, kept by the sheet link and `Reprint::KEYS`) prints on `StickerLayouts::paired()`, A4
whichever way holds more, slots alternating lid and side, each slot with its own `shape`, `dx`, `dy` and `s`, which
`stickers.blade.php` reads before the sheet's; `StickerSheet::sheetOf()` is the one place a request becomes a sheet.
`build()` draws each copy as the lid (`part` lid) then the side (`part` side, on `pair.side`); a copy is a pair, the
summary carries `pair` (size, pairs a page), counts pages in pairs and merges what either label left out; the live
preview is the first pair; never counted off a roll. Easy to cut (owner, 2026-11-16: "Did u add proper layout so it can be
easier to cut?"): 6 mm between a lid and its side and between pairs (`PAIR_GAP`), and `paired()` returns `guides`, straight
lines down the middle of each gap, edge to edge across the page and between each lid and its side, drawn by
`stickers.blade.php` as filled grey dashes (dompdf leaves out a dashed border on a box with no width), never on the
one-pair preview. Each half prints from its own label when the tub has both (owner: "Do it"): `TubSet::partnerOf()` finds
"Name (Side)" for "Name (Lid)" and back, and `StickerSheet::pairHalves()` draws the lid from the lid label (barcode, price)
and the side from the side label (badges), with the printed label's dates, batch and pack code; a label renamed without
its bracket has no partner and draws both. The outline to cut along is a solid grey line (owner, 2026-11-16: "There is no proper
outline"; it was a pale dashed one), `.cut` drawn over each label so it shows on the coloured bands too, on every sheet
that has cut lines. A lid's foot keeps the storage line's first clause and the phone and website (`roundFoot(lid: true)`),
since the cap names the business and the side label carries the whole line, so the words stay large enough to read.
Words on a coloured band print in pure white (owner: "white fonts are not easily readable"): `crispInk()` turns the
light inks (`CREAM`, `ON_RUST`, `ON_RUST_SOFT`) to `#FFFFFF`, and `ON_DARK` and `SOFT` under 7 pt too. Lid and side together under Which label in `PrintLabelModal`
(a menu item, and a custom label with a part) with Side label size and How many pairs. dompdf broke an ingredients
line after a bold allergen that made it a hair wider than its box; the PDF's box for a line with `bold_words` has
12 mm to spare (`pieces.blade.php`). **The complaints code stands beside the pack's on a wide small label** (owner, 2026-11-16: "still there is no complain qr"
on the 100 × 50 mm side label, whose one QR place went to the pack's code): `SmallStickerDesign::rect()` keeps the
complaints code as `qr_complaints` before `packQr()` takes the place, and `wide()` draws both at the header's end from
86 mm wide (`$pair`), FEEDBACK and PACK INFO under them when the band has the room; narrower, the pack's alone as before,
and `label_show_qr` off leaves the complaints one out. The set form has the custom label editor's boxes (owner: "compare
the features… add missing components"): Label type, Unit after the pieces, Nutrition, Badges (kept on the side label
only), the Dhivehi heading, note and how to use, the Storage line, the Bottom strip (`FooterPicker`) and Complaints QR;
a new box on the custom label editor that suits a tub goes into `TubSet::FIELDS`, `storeTubSet()`'s rules and the form.
`TubSetTest`, `TubSetModal.test.tsx`, `PrintLabelModal.test.tsx`. **A big sheet stays light** (owner, 2026-11-24: 60 lid labels answered a 500 and the preview showed lines across the cap and foot): the page carried its photo 60 times and 27,000 strip boxes, 69 MB and over 500 MB to make the PDF. `pieces.blade.php` now draws a band's strips as one SVG outline (`StickerDesign::bandsAsPictures()`, from the `band` and `span` that `cap()` puts on each strip; the label printer's bitmap still reads the strips) and a bitmap of 8 KB or more once: the PDF from a file under `storage/app/label-pictures` (`LabelImage::fileFor()`), the web sheet from one CSS rule (`$imgSeen`). A new repeated picture or many-box shape on a label goes the same way, never once per copy. **The kind of label is picked in one place** (owner, 2026-11-25: "When i select wrap around but preview doesn't show it… at the top i see circle and rectangle. But bottom i see other sections"; the Wrap-around fold changed its strips but never the size, so the preview kept the ordinary sticker). `labelKind.ts`: `kindOf()` reads the kind from what a custom label already keeps (`label_part` lid or side, `label_pouch`, else a wide size is wrap, else a sticker) and `sizeForKind()` gives the size a kind needs (180 × 40, 140 × 62, round 80, 100 × 50; the size picked stays when it already draws that kind). `CustomLabelModal` opens with What kind of label (`custom-label-kind`, five chips) above Shape and size; a tap sets the part, the pouch and the size together, and only that kind's own fold shows, open, right under it (the strips, the pouch picks, Lid or side). A pouch's picks are kept while another kind is tried. The pictures follow the names, before Ingredients. A new kind of label is a row in `LABEL_KINDS` with its size in `sizeForKind()`; never a fold at the bottom of the form that the size does not follow. The Product name boxes are the form's first boxes, above the kind (owner, 2026-11-26: "Product name is not coming"; the wrap's Band words box stood above the name's and was taken for it, so the preview kept its "Product name" stand-in); the band's box is Words on the band (optional) and says the name is the box at the top. Never put a kind's own boxes above the name. `PhonePreviewBar`'s thumbnail draws no View bigger (`SheetPreview bigger={false}`): it is a button itself, and a button inside it could not be tapped. **The wizard ends on the Print pop-up** (owner, 2026-11-26: "4", simplify the New label wizard). `MakeLabelWizard` is three steps: what it is for, which label, looks right. Its fourth step (how many, print on, the sheet's name, Print / PDF) and step 3's date, size and quantity boxes did what `PrintLabelModal` does, so they are gone: Print… on step 3 opens the pop-up at the size and roll picked (`at`, `atRoll`), with the language picked, and Name for this sheet (`save_as`) sits under its More. The preview at step 3 is dated today; a tap on the dates, batch or packed-for part edits the label's own boxes and says the print's values are picked at Print. Never give the wizard print boxes of its own again. On a bottle's face in both languages the Dhivehi name is set as large as the English (same day, "5"): the two share the name's room about evenly and the Dhivehi line is fitted to its ink (`WrapDesign::name()`), not to Faruma's half-empty line height. **The editor's picture is the print** (owner, 2026-11-27, a screenshot of the jar label in the editor: "Do u find any mistakes?"). A draft is drawn with the preview's pack code (`b` on the draft's link; `StickerSheet` gives a draft `BatchLink::PREVIEW` when the request carries it), so the editor shows the PACK INFO code where a print has it, not one QR where the print has two. On a wrap label in both languages the note, storage line, how to use and use-within each have their Dhivehi under them when one exists (`$under` in `WrapDesign::legal()`), as the ingredients did. A strip's name on the board wraps to two lines, never "Bake & …", and the caption under the editor's picture is short enough for its two lines. **A label's colours are a theme** (owner, 2026-11-27: "add more nice themes to each template and custom labels also"). `items.label_theme` / `custom_labels.label_theme`, a key of `App\Domains\Labels\LabelTheme::THEMES` (rust, forest, ocean, teal, gold, chilli, berry, plum, cocoa, charcoal, mono; null is rust), a `LabelTemplates::KEYS` key so a template carries it. No design knows about themes: every design draws in the `StickerDesign` constants and `LabelTheme::apply()` exchanges them once, at the end of `StickerSheet::pieces()` after `crispInk()` (accent, tint, dark, border, muted and the inks on a band), so every design, size and template takes every theme, on the web sheet, the PDF and the label printer's bitmap. The paper stays white, words black, and the barcode and QR codes are pictures it never touches. A pouch label keeps its pouch look. Picked with `ThemePicker` (Colours, chips with a swatch; the list from `themes` on `GET /labels/layouts`, `THEME_FALLBACK` until it loads) on the custom label editor and the item's Label tab. A new theme is a row in `THEMES` and `THEME_FALLBACK`; a new colour in a design is a `StickerDesign` constant with an entry in `apply()`'s map, never a hex typed into a design, or the themes miss it. `LabelThemeTest`, `ThemePicker.test.tsx`. **A custom label with no type prints no stock heading** (owner, 2026-11-25: a Rihaakuru bottle said FRESH HEDHIKA, "I didn't type fresh hedika in any place"; it was the storage's stock heading from Labels → Settings, `LabelSettings::headingLine()`). `LabelTypes::forItem()` gives that stock heading to a menu item and to a label with a type; a `CustomLabel` with no type and no heading typed gets an empty one, on every design and in both languages, and the editor's Heading box says so in grey. The full sticker keeps its short rule there, which is what a tap lands on to add a heading. Never put wording on a custom label that its owner neither typed nor picked. **Nothing twice, nothing unpicked on a new label** (owner, 2026-11-26, of a new wrap-around label's preview: "Why product name 2 times? And date keep blank under selected. Why keep frozen by default?"). The wrap label's band says its own words, and the product's name only when no `brand` part prints it; the net content stands on the band when one is drawn and beside the quantity otherwise; a band with nothing to say is not drawn (`WrapDesign::bandSays()`, `bandDrawn()`). The editor's draft preview (`POST /labels/custom/preview`) leaves both dates blank: dates are picked in the Print pop-up. A custom label with no type and no storage picked prints no storage line (`$keeping` in `LabelTypes::forItem()`; the Storage box's empty choice reads "None: no storage line"); labels saved before that had their storage written down as frozen by migration, so none lost its line. **One place for each thing** (label audit, owner 2026-11-25: "Remove any duplicate things that do the same thing"). Removed, each because another screen did the same job: the print log under Sheets printed before (the Batches tab is that list, with search and state; `/labels/history` opens Batches), Settings → Products on labels (My labels → Menu items has Choose which items get labels and Edit for the shelf life, storage and ingredients), the three new-label buttons on the Custom labels card (New label → Something else offers New custom label, Pouch labels in every size and Lid and side labels), and, on the Print labels form, its own Print again list, its scan box and its use-by card (Sheets printed before, the scan fold and the use-by card are on My labels). A new label is started on the New label tab; a print is looked up on Batches; a menu item's label settings are changed from My labels or its Label tab. Never add a second list, button or box for something another label screen already does: link to it. How to
use it and where everything lives: `docs/LABELS.md`; design and decisions:
`docs/LABEL_HUB_PLAN.md` and `docs/LABEL_HUB_V2_PLAN.md`.

## Printed cards (CR80 and A4)

Promotions → Printed cards (owner, 2026-10-18: a Matica 210 card printer, "should not limit to a
specific card brand"): saved designs (`card_designs`, `App\Domains\Cards\CardSpec`), a live
preview and a PDF that is one card face per page at the card's exact size, which every card
printer's driver takes, or an A4 sheet with cut marks (`CardSheet`, `cards/sheet.blade.php`, the
same boxes for preview and PDF). Codes come from `CardSource`: a discount batch (a code per card,
numbered, a range to reprint), a promo, a gift card just issued (checked by hash) or none; the QR
opens the order app with the code filled in (`?promo=` / `?gift=`, `lib/cardCode.ts`). The PDF
comes back in the reply, never by link (a gift code spends money); each print is logged in
`card_prints`. Every Print button on gift cards, promotions and discount cards opens
`PrintCardModal`, which uses the same designs; never draw a card a second way. A new design goes
into `CardSpec::TEMPLATES`, `CardSheet::front()` / `back()` and `CARD_TEMPLATES` in `cardSpec.ts`.
`docs/PRINTED_CARDS.md`, `PrintedCardsTest`.

## Telegram staff bots

Admin → Telegram (owner-only, `telegram.manage`): bots, links and groups; which
alerts go to Telegram, Telegram on or off and the Telegram-only alerts are in
System → Notifications. One bot can serve every role
(owner, manager, staff, kitchen staff, driver) or each role its own. Staff link
their own Telegram with a one-time link; staff and owner alerts that go through
`SmsService` are copied to their chat (`TelegramAlertCopier`), and the bot's
buttons re-check permissions on every press. **TEST
and production need separate bots**: Telegram sends a bot's updates to one
webhook only, and adding a bot that points at another site stops with a warning.
Built: owner, manager, cashier and kitchen (menus follow permissions; the kitchen
gets the prep list with Made, the board read only and check-in), drivers (a message
per delivery, Picked up / On the way / Delivered), the buying list (add by
typing, Approve / Reject, the buyer ticks items off with the price paid) and
shop-group feeds (`/feed@<bot>` online orders, `/feed@<bot> buying` the buying
list; buttons checked against whoever presses; cards follow the order or
request). No shift figures for cashiers: the close count is blind. Owner extras
behind 🧰 More (who's working, low stock, find an order, message staff) and two
Telegram-only alerts (order cancelled at the till, cash out). 📊 Today ends, while it is today,
with the open tickets (owner, 2026-11-07: "How about adding the open/saved orders in this"):
the till's own Active orders through `App\Domains\Orders\Support\ActiveOrders::apply()`, the one
rule `GET /api/orders?active_only=1` uses too, each saved ticket with its seat or name, what is
left to pay and how long it has been open, then Being made or on the way: every delivery and pickup not yet done,
each with its number, type, till or online (staff on the order is the till; owner, 2026-11-16: "It says online but
actually its pos delivery order") and its stage (`TelegramCommands::openOrderLines()`, `stageWord()`). See `docs/TELEGRAM_BOTS.md`.

## Shift opened and closed alerts

Owner, 2026-11-16 ("I need an notification so that i know when the shift is opened and closed"). Rows
`owner_shift_opened` and `owner_shift_closed` (owners and managers, SMS, Email and Telegram), from
`TellOwnersShiftOpenedListener` / `TellOwnersShiftClosedListener` on `ShiftOpened` / `ShiftClosed`, in short lines of plain characters so a close stays one SMS (no till name; owner, 2026-11-16): who,
when, the start cash; on close how long, orders, sales and cash counted against expected. Never the person who did it
(`ShiftAlertPeople::except`). Every close says Cash MATCHES or SHORT / OVER by how much, so the cash-variance alert
`owner_shift_variance` is retired (owner, 2026-11-16); never bring back a second message for one close. The opening float is never compared with the last close (retired 2026-11-16). `ShiftOpenCloseAlertsTest`.

## Alert channels per role and person

Staff and owner alerts go to **people**, by channel (SMS, Email, Telegram): the
alert type's switch, the person's channels (their own, else their role's, set in
Admin → System → Notifications → People) and whether they can be
reached that way. Staff without a phone are addressed as `user:{id}` and get
email / Telegram (order alerts and shift reminders too); when nothing reaches
someone who has a phone, the SMS goes. Customers are untouched. See
`docs/NOTIFICATION_CHANNELS.md` (`NotificationChannels`,
`SmsService::sendByOtherChannels`).

**Who gets an alert is its audience** (owner, 2026-10-10: "each user group
settings must be able to control group wise and each staff separately"):
`App\Domains\Notifications\Support\AlertAudience`, `{groups, users, except,
phones, emails}` per alert, groups `role:{slug}`, `perm:{slug}`, `on_shift`,
`catering_team`, `business_phone`. A sender calls
`AlertAudience::addresses($type, $context)` (or `OwnerPhones::for`, which
delegates); a new staff or owner alert goes into `DEFAULT_GROUPS` or it has
no audience and Admin cannot aim it. Edited on the row (Messages → Edit → Who
gets it) and from the person's card (People → Alerts: Mute / Add); `?to=role:x`
or `?to=user:id` filters Messages to what reaches them. Never read a
recipient list from a settings key of your own: no second place to say who
gets an alert. Details: `docs/NOTIFICATION_CHANNELS.md` § Who gets each alert.

One alert reaches each person once per channel (owner, 2026-10-10: an alert
came twice on Telegram). Phones are stored as typed, so compare addresses
with `AlertAudience::addressKey()` (seven digits) and build lists with
`AlertAudience::unique()`, never a plain `unique()`; the Telegram and email
copiers claim each person in `AlertOnce` (scoped to the request or job), and a
Telegram send that timed out is not resent. Details: same file, § One alert,
one message per person.

One event sends one message to each person (owner, 2026-10-10: "Fix" the
seven doubles). A new message for an event that already sends one is folded
into it, not sent beside it: the delivered text carries the receipt, the
refund code text is the request notice, the catering confirmation covers its
payment, "order confirmed" skips staff told "new order", a late delivery is
reported once (`delay_alerted_at`), and the payment confirmation email is
claimed once per order (`receipts.confirmation_email_sent_at`). Details: same
file, § One event, one message; `OneMessagePerEventTest` replays each.

## Notifications: one page, one switch per alert

Owner, 2026-10-10 ("to make setting less complicated"). Every text, email and
Telegram alert is on **Admin → System → Notifications** (Messages, People,
Rules, Log); SMS & Messaging is "SMS campaigns" (campaigns, contacts,
scheduled, templates). An alert's row (its SMS, Email and Telegram switches)
is its only on/off: never add a second switch on a domain page; link to the
row instead (`/notifications/messages?open=<type>`). A sender asks
`AlertSwitch::isOn($type)` before working an alert out. A number that says
when an alert goes lives under the row's Edit ("When it sends") and refuses 0;
off is the row. A shared switch is split, one per message. Every row has one
switch per channel it can go by (`SmsTypeRegistry::channels($entry)`); a
message with an email of its own puts that email behind the row's Email
switch (`SmsTypeRegistry::isEmailEnabled`, `HAS_OWN_EMAIL`), and there is no
master email switch (the "email copies" category switches went on
2026-10-10). A Telegram-only alert is a registry row with `channels:
['telegram']`. Details: `docs/NOTIFICATION_CHANNELS.md` § One page, one
switch per alert and § Who gets each alert.

## Who may change something may see it

Owner, 2026-10-08: "If the manager has given the permission he must see the
permission." A write must not be open to someone its screen's read refuses:
`GET /api/site-settings` takes `settings.update` as well as `website.manage`, and
without the latter returns `SiteSettingsController::operationsReadableKeys()` (a new
display-only key goes in `OPERATIONS_DISPLAY_KEYS`). A settings screen never saves
values that did not load (Save off, switches locked). Anyone who cannot edit roles
sees their own access on Settings → Roles & permissions (`GET /api/auth/me/permissions`).
Route permissions change only with the owner's yes, and the change updates
`backend/tests/Fixtures/admin_route_permissions.txt`. Details:
`docs/ADMIN_THEMING_MOBILE_PLAN.md` § Stage 3f.

The role editor shows the permission groups as tiles in six sections that follow
the admin menu (owner, 2026-10-09: "group and make it easier"). A new permission
group goes into a section in `pages/SettingsPage/permissionSections.ts`; one left
out still shows, under "Other". One person is edited like a role (owner, 2026-10-12):
the same switches and All on / All off, starting from what the role gives; a switch set
away from the role is theirs alone and wears a "For them" mark that puts it back (All
as role for a group). Never bring back a three-way As role / Allow / Deny control.
Team → Staff → More → Permissions opens this editor on that person (`?user=<id>&from=staff`,
with Back to Staff), not a pop-up. Settings tabs keep scrolling short: long forms are
tabs (Business), wordings fold to one line until Edit (Notifications → Messages). A
`position: fixed` bar inside a page now sits on the screen, not the page
(`.animate-fade-in` no longer leaves a transform behind); words on a rust fill are
`--color-on-primary`. Details: same file, § Stage 3g. An iPhone leaves the phone's tab bar where the keyboard's top was after the keyboard closes (owner, 2026-11-23: the bar across the middle of Labels): `settleFixedBar()` in `MobileTabBar.tsx` redraws it on focus-out and when the visual viewport changes; a new bar fixed to the bottom of the phone calls it too. A label row's picture is `LabelThumb`, which steps to the brand's logo, then an icon, when a picture fails to load.

## TEST and production share one Redis

The Redis socket is per cPanel *account* (`REDIS_PATH=/home/bakeandgrill/.redis/redis.sock`),
so both sites talk to the same server. Nothing separates them by default —
`REDIS_PREFIX` and `CACHE_PREFIX` both fall back to a slug of `APP_NAME`, which is
the same `"Bake & Grill"` on both, and `REDIS_DB`/`REDIS_CACHE_DB` default to 0 and 1.

Left at the defaults the two environments share a **queue**, and whichever worker
pops a job runs it against its *own* database and credentials — so a TEST
campaign-SMS job can be executed by the production worker and delivered to real
customers. They also share a **cache**, and `cache:clear` on either site wipes both:
`RedisStore::flush()` is a `FLUSHDB`, which ignores prefixes.

Production keeps the defaults. TEST sets all four explicitly (fixed 2026-08-23):

```
REDIS_DB=2
REDIS_CACHE_DB=3
REDIS_PREFIX=bg-test-database-
CACHE_PREFIX=bg-test-cache-
```

Any third environment on this account needs its own set. Separate prefixes isolate
the keys; separate databases are what make a `cache:clear` on one site harmless to
the other. `app:verify-production-config` cannot catch this — it only sees one
environment — so it is a convention, not an enforced check.

## Menu layout (website and order app)

Owner, 2026-10-07. The rail lists main categories only. One banner, pinned
under the header, shows the section in view (photo, name, count, Share,
search icon) with its sub-categories as a row of buttons; the list underneath
is continuous, each sub-category starting at a thin label with its own Share.
Banner, buttons and rail highlight animate on scroll and tap (transform and
opacity only, off under reduced motion); an "All" panel appears when the
buttons do not fit. Website: `.mh` markup and script in `menu.blade.php`.
Order app: `components/menu/MenuHead.tsx`. Keep the two in step. Shared links
`/menu/c/{slug}` open the full menu at that category or sub-category
(`data-menu-start`), with a preview built from its photo or a dish photo
(`MenuPageController::sharedLink`).

The button row and search panel float under the banner (`.mh-under`), so a
section without sub-categories shows no strip and nothing jumps. The search
panel is a card of its own (surface, rust-tinted edge, lifted shadow, hanging
straight from the banner or row): in the page's cream it vanished over dishes
without photos, whose tiles are that same cream. On phones the
order app's day and order-type bars are not pinned: they fold into a button at
the head of the rail (`RailOrderButton`) that drops them back down. On phones
the menu opens with a brand row (`HomePhoneHeader pinned={false}`) that scrolls away;
the website's phone header slides away while scrolling down the menu and returns on
the way up (`menu-header-away`, which also sets `--menu-sticky` to 0). The first
Add with no order type chosen asks once (`OrderModeSheet` with `onChosen`) and
adds the dish in the same tap; the cards' quick "+" goes through the same question
and opens the sheet instead for a dish with sizes, extras, a platter, packaging or a
minimum quantity.

## Menu speed: one page, asked early, timed

Menu audit, 2026-11-15 (owner: "I think it takes some time to load"). The public items list (`GET /api/items`
without a staff view) answers with every dish in one page (500): at 133 dishes the order app fetched page 1, waited,
then page 2 before it could draw anything. Should there ever be more pages, `loadItemsForChannel()` asks for the rest
together, never one after another. The order app asks for the menu as it starts (`primeMenu()` in `main.tsx`, on
`/order/menu`), while the menu page's code is still downloading, and the page joins that answer (`sharedBriefly()` in
`api/menu.ts`, five seconds, a failure not remembered; tests call `resetMenuShare()`). The cards wait for three reads
only: categories, items and `ordering/status`; never add a fourth to that `Promise.all`. `index.html` preloads nothing
the page may not use (a 112 KB `/logo.png` preload was fetched first on every visit and then not used). The search
button puts the cursor in the box, inside the tap, as the website's does. Every answer carries `Server-Timing`
(`App\Http\Middleware\ServerTiming`: `boot`, `db` with the query count, `app`), durations only, so a slow page is
measured from outside with `curl -sI`; measure before changing anything for speed. `ServerTimingTest`,
`menu.pagination.test.ts`.

## Photo frames follow the stored shape

Owner, 2026-10-22 ("some photos are not showing correctly": a best-seller card cut the tip off a
bajiya). A dish photo is saved at 4:3 (`MenuImageProcessor`, 1200 × 900, a 400 × 300 thumb), a
category banner at 7:3 (1400 × 600, with a 4:3 `thumb_url` cut from the same upload), a Content
hub picture at 4:3; review, order-message, delivery-proof, inventory and poster photos keep their
own shape. A frame that shows one of them takes that shape (`aspect-ratio: 4 / 3`, never a fixed
height) so `cover` has nothing to cut: the website home's cards, the offer page hero, the Rewards
cards and the signage magazine hero are 4:3, the order app's rail draws the category's 4:3 thumb,
and the newsletter's thumbs are 64 × 48 with width and height attributes (mail apps ignore
`object-fit`; a square box squashed them). The round cards (website menu, order app, home
specials, offers, signage lists) and the till's square tiles crop a 4:3 photo by design (the ZUS
look; a cut-out is never cropped). The menu banner (`.mh` on both menus) is a cover photo above a
title strip (owner, 2026-10-22: a strip that grew to the photo and folded back was "not smooth",
and sections without a photo became tall boxes): at the top of the menu the first section's whole
7:3 crop (`.mh-hero`, capped at 320 px; drawn `contain` from `--mh-hero-img` over the same
picture blurred, so it is never cut: a computer's box wider than 7:3, and a banner picked from the
media library, which keeps the library's shape (TEST's is 1200 × 900), show it whole in the
middle with the blur either side) sits above the strip (`--mh-strip`), and the head pins
`--mh-hero` (the photo and its gap, measured by the website script and by `MenuHead`) above the
sticky line, so the photo scrolls away with the page while the strip stays and the head's height
in the page never changes. Pinned (`is-stuck`, read from the zero-height `.mh-sentinel` just above
the head, since the head's own position is still gliding while the phone's header slides away),
the strip shows the section in view with its photo filling the strip behind the name, cut to its
middle under a dark wash (`.mh-img::after`; owner, 2026-10-24: "Wouldn't it be great if the category
pic fills the bar?"), on the section's tint (`--mh-tint`; `.mh-banner--plain` without a photo) and
hides the count; the hero fades while pinned, since on a computer its last rows would
show between the header and the strip. A new frame for a stored picture uses its ratio, and a new
email thumb carries width and height attributes in that ratio. A dish whose only picture is its cut-out opens on
that cut-out, whole, on the card's backdrop (owner, 2026-11-15: Frozen Momo's card showed its picture and the opened
dish the logo): `cutout_only` from `ItemDisplayPhoto` on the website's dish and offer pages, `cutoutOnlySrc` in the order
app's `ItemSheet`; a dish with a photo of its own still opens on the photo.

## One picture stands for a dish

Photo audit (owner, 2026-12-11: "What photo does both menu displays show? Now there is main photo, thumbnail, gallery
photo and video" → "Can u audit this fully" → "Go"). The menu cards showed the starred gallery photo while the till, the
TV, offers, specials, the newsletter, the catalogue feeds and posters read the main photo alone, so a dish with gallery
photos and no main photo was fine on the menu and blank everywhere else, and two pictures could stand for one dish.
**The rule, in one place: `App\Support\ItemPicture::of($item)`**: the starred gallery photo (else the first ready one, a
video by its still), else the main photo; `url`, `thumb`, `webp`, `thumb_webp`, `original`, `from`. `PosMenuBuilder`,
`SignageResolver`'s Bestsellers, `OffersService`, `SpecialPricingService`, `Newsletter`, `CatalogFeed` and
`PosterContent::photoSource()` read it (each eager-loads `photos`), and the assistant's "no photo" lists leave out a dish
with a gallery photo (`whereDoesntHave('photos')`). The menu cards keep `ItemDisplayPhoto` (the same order, with the site's
stand-in and the cut-out). The cut-out is never this picture: it is for menu cards and till tiles only. **The website's
opened dish** (`menu-item.blade.php`) shows the gallery as the order app does: starred first, each at full size, a video as
`<video controls muted loop playsinline preload="none">` with its still, small pictures in a wrapping row beneath
(`.menu-item-thumbs`, `data-testid="item-gallery"`) that swap the slide; with no gallery the main photo is drawn from its
full size, never the 400 × 300 card copy. Deleting a gallery photo removes its two WebP copies too (`ItemPhotoObserver`).
The Photos tab's "Which picture shows where" says this. A new screen that shows a dish's photo asks `ItemPicture`, never
`image_url` by itself. `OnePictureForADishTest`.

## Dhivehi addresses on the website

iruali import plan, feature 3b, part 1 (2026-10-18). With **"Dhivehi on the website and in the
order app"** on (the content key `language_switcher_enabled`, Admin → Website), a public page
answers in English at its usual address and in Dhivehi under `/dv/...`: `App\Http\Middleware\LocalePrefix`
runs before routing, strips the prefix and marks the request Dhivehi (read by `SetContentLocale`).
A page that is not public (`App\Support\LocaleUrl::isPublic`: home, menu and dishes, hours,
contact, terms, refund, privacy, offers, prayer times; never `/menu/print`) is a 404 under
`/dv`; switched off, every `/dv` address is a 302 to its English page; an old `?lang=dv` link on a
public page is a 301 to its `/dv` address. Each public page carries `hreflang` en, dv and
x-default and a canonical in its own language; the sitemap lists `/dv/...`; the header's EN / ދވ
links go to the two addresses. The order app keeps the language in the account. A new public page
goes into `LocaleUrl::PUBLIC` and the sitemap. `DhivehiUrlsTest`. It is **one switch** for both
apps (`ContentWriter::ONE_SWITCH`): a save in either hub writes both, and the order app reads the
website's value. The order app's `LanguageSwitcherGate` puts English back only once the settings
have loaded (`loaded` on the settings context), never on the defaults. The phone-width spec runs
every website page under `/dv` and the order app in Dhivehi, checking right to left as well as
width; it skips while the switch is off on the server. Never hide something at `left: -9999px`:
in right to left it widens the page by that much (hide above the page, or clip it).

## Customer pages: icons, hours, request limits

UI audit, 2026-10-10. Icons on the website and in the order app are drawn
(lucide), never emoji: the website uses `App\Support\UiIcon` (`svg()`, and
`label()` for wording the owner types with a leading emoji), the order app
`utils/emojiIcon.tsx` (`EmojiIcon`, `ORDER_MODE_ICONS`, `HeartIcon`,
`SpiceFlames`). Keep the two emoji maps in step. A dish without a photo shows
the brand flame (`/brand/flame-mark.svg`), faded. Text on these pages is 11px
at the smallest.

Opening hours come from one place, the Admin schedule: the website through
`App\Support\OpeningHoursText` (`range()`, `groups()`), the order app through
`GET /api/opening-hours` (`schedule` keyed `sunday`…`saturday`), both written
"7:00 AM – 11:00 PM". Do not type hours into page wording.

The order app's "~N min wait" pill (menu, cart, checkout) is `WaitTimeEstimator` (open
tickets of the last 2 hours, each dish's prep time, two tickets at once, 5 to 60
minutes) behind one switch, Admin → Settings → Ordering → Features → Order app
(`order_app_wait_time_enabled`, off by default; owner, 2026-10-12). Off, `GET
/api/wait-time` answers an empty queue, which is what hides the pill.

A numbered `throttle:N,M` counts per route, not one count shared by every
route on the address: `App\Http\Middleware\ThrottleRequestsPerRoute`, bound in
place of the framework class in `AppServiceProvider` (so
`withoutMiddleware(ThrottleRequests::class)` still works in tests). Named
limiters are unchanged (`RateLimitPerRouteTest` fails if the binding goes). The order app retries a refused read once after
`Retry-After` and says the menu is busy rather than blaming the connection.

## The complaint page

Owner, 2026-11-27 ("Can u enhance this page", `/complain`, `complain.blade.php`). A dark brand hero with three
promises (goes straight to the owner, anonymous if you like, we can message you back), then the form in three numbered
steps: what it is about (a grid of chips, each with a drawn icon from `$catIcons`; at the most allowed the rest grey out
and a line says "2 of 3 picked"), what happened (the order number and the day fold under one optional row, open when the
link brought an order, with Today and Yesterday chips), and how to get back. Beside it from 900px, under it on a phone:
What happens next and Need us right now? with the shop's number as a `tel:` link (Business Details' `business_phone`).
The thank-you card has the reference in a box with Copy. The form's fields, the `data-` hooks and `POST
/api/complaint-box` are as they were. The box bots fill is clipped in place (`.cb-trap`), never at `left: -9999px`. A new
complaint category gets an icon in `$catIcons`. `ComplaintBoxTest`.

## Website wording in Dhivehi

iruali import plan, feature 3b, part 3 (2026-10-18). On a Dhivehi page (`/dv/...`, switch on)
`SetContentLocale` sets the app locale, so the fixed wording in the public views, wrapped in
`__('English')`, reads from `backend/lang/dv.json` (keyed by the English as written). Content
fallbacks follow the same file: when a dv lookup in `ContentResolver` ends on English (the en
row, the registry default or the `content()` default) it goes through `DhivehiText::of()`, so
built-in wording reads in Dhivehi and English the owner typed stays as typed until they type
a Dhivehi version. Hero slides are the English list on a Dhivehi page (`HeroSlides::localize()`
in `ContentResolver`): a dv row only lends its words to the slide at the same place with the same
picture (owner, 2026-10-18: one slide in English, three old ones in Dhivehi). A new string on a public page is `__()` with its Dhivehi in `lang/dv.json`
(`WebsiteDhivehiWordingTest` fails otherwise); in a script use `@json(__('…'))`. The legal
pages (privacy, terms, refund) have Dhivehi drafts in `resources/views/legal/dv/`, shown only
once **Dhivehi legal pages approved** (`legal_dv_approved`, Website → Legal) is on
(`App\Support\LegalDhivehi`); until then a `/dv` legal page shows the English with a note
(`legal/dv/notice`), and a body the owner typed in Content wins over both. A change to an English
legal page needs the same change in its Dhivehi draft. `LegalDhivehiTest`. What only the owner can
do (deploys, switches, cPanel steps, keys) is listed in `docs/OWNER_CHECKLIST.md`: add to it when
a change needs the owner.

## Customer texts and emails in Dhivehi

iruali import plan, feature 3b, part 4 (2026-10-18). With the switch on, a customer whose
account keeps Dhivehi (`customers.preferred_language`) gets texts and emails in Dhivehi.
Texts: `App\Domains\Notifications\Support\CustomerSmsText` (`language($phone)`, matched on the
last seven digits; `body($slug, $english, $phone)`): the template's `sms_templates.body_dv`,
typed under the row's wording in Admin → Notifications → Messages (`DhivehiWording`,
`dv_templates` on `PATCH /admin/sms/types/{key}`), else the built-in draft in
`CustomerSmsText::DEFAULTS`, else the English. `CustomerSmsMessageBuilder::build()` takes the
number it sends to as its fourth argument, and the refund, complaint and credit senders pass it
to their own `renderTemplate`; a new customer message passes its number the same way and adds
its draft to `DEFAULTS` (a slug there is what offers the Dhivehi box). The drafts leave out
English-only fragments (`{{greeting}}`, `{{ready_hint}}`). Emails: each customer mail is sent
with `->locale(CustomerSmsText::languageFor($phone, $email))`; its views and subject use `__()`
from `lang/dv.json`, and the layout turns right to left. Staff alerts, campaigns and the
newsletter issue (the owner's own words) are not translated.

## Order app strings: English and Dhivehi

iruali import plan, feature 3a (2026-10-17). The order app's copy is
`apps/online-order-web/src/i18n/en.json` and `dv.json`; `t()` (`LanguageContext`) shows
the Dhivehi where it exists and the English otherwise, and only while Admin's language
switch (`language_switcher_enabled`) is on (`LanguageSwitcherGate` puts English back when
it is off). Every key has Dhivehi (3b, 2026-10-18), so a new key goes into both files:
`i18n.test.ts` fails on a key without Dhivehi, a stale key or a lost `{placeholder}`. The account keeps the language
(`customers.preferred_language`, saved by Account → Settings, taken on sign-in). Dhivehi
copy is drafted and must be read by a Dhivehi speaker before the switch goes on.

## Points about to expire

iruali import plan, feature 13 (2026-10-18). With a points life set
(`loyalty_points_expiry_days`), `loyalty:warn-expiring` at 09:10 tells each customer once
per batch (`loyalty_ledger.expiry_warned_at`) how many points (never more than the balance)
expire within 30 days and when (row `customer_points_expiring`, marketing, so Offers and
news applies). `App\Domains\Loyalty\Support\ExpiringPoints`; `GET /api/loyalty/me`
carries `expiring`, shown on the order app's Rewards card.

## Customers can sign in with Google, Facebook and Apple

iruali import plan, feature 1 (2026-10-17; `docs/SOCIAL_SIGN_IN.md`). A button shows only
when its keys are in `.env` (`services.google|facebook|apple`). `/auth/social/{provider}`
→ provider → `/callback` (Apple's form post hands over through the cache, without the
session). `SocialLoginService::resolve()`: a linked sign-in, else a customer whose
checked email matches when the provider vouches for it; anything else waits in the
session (`customer_social.pending`) and the order app asks for the phone, then
`CustomerAuthController::establishCustomerSession` links it after the phone code or
password (never after a guest session). A phone is needed for every order, so a social
sign-in never makes a customer without one; an email or phone that belongs to active staff
is refused. `customer_social_accounts`, Account → Sign-in methods with Unlink.

## Guest checkout numbers nobody checked

Owner, 2026-10-18 ("he might enter someone else's number by mistake"; "admin should see the
history of unverified numbers"; "verify your number to get rewards"). Guest checkout (name and
phone, no code; Admin → Settings → Ordering → Features → Order app, `guest_checkout_enabled`,
on by default, `GET /api/auth/customer/guest-rules`) makes an account with
`customers.phone_unverified`. `App\Domains\Customers\Support\GuestNumbers`: while unchecked the
account earns no points (`LoyaltyLedgerService::earnPointsForOrder`), its typed email gets no
code (`CustomerOtpService::accountEmail`, the email channel in `requestOtp`), and the order app
shows "Verify your number to collect your rewards" (`VerifyNumberCard` on Account, Rewards and
the order page; `GET /api/customer/phone`, `POST /api/customer/phone/send-code` and `/verify`,
purpose `verify_phone`, text only). Verifying from the guest's own session is `claim()`: the
history stays and the held points are added. A code sign-in on that number from anyone else
(`verifyOtp`, `resetPassword` via `provedPhone()`) is the number's owner: `setAside()` moves the
guest account out of the way (`phone` becomes `unverified-{id}`, `unverified_phone` keeps the
typed number, inactive, `set_aside_for_customer_id`) and the owner starts on a clean account,
so they never see a stranger's orders, address or name. Admin: Customers → Number not verified
(`?phone=unverified`), a mark on the row, a note on the card (and the owner's card links the
guest accounts), and "not verified" beside the phone on the order page
(`customer_phone_unverified`). Before Place order an unchecked guest reads their number back
(`ConfirmNumberSheet`). Accounts from before 2026-10-18 count as checked. Online orders are
paid before the kitchen gets them, so there is no cash-on-collection path to guard.
`GuestNumbersTest`, `VerifyNumberCard.test.tsx`.

## A customer's email is checked with a code

iruali import plan, feature 2 (2026-10-17). `customers.email_verified_at` is set when the
customer types the 6-digit code sent to the account's email (`POST /api/customer/email/
send-code` and `/verify`, `CustomerEmailController`; codes from `CustomerOtpService` with
purpose `verify_email`, 10 minutes, 5 tries, one a minute; the email reads "Check your
email"). Changing the email clears it (`Customer::booted`), and a code sent to the old
email does not prove the new one. `Customer::hasVerifiedEmail()` is what offers and
newsletters by email and social sign-in ask; receipts still go to any email given.
Account → Profile shows Checked or Send code under the email (`EmailCheck.tsx`).

## A customer chooses which messages, by SMS and email

iruali import plan, feature 5 (2026-10-17). Account → Messages (`AccountMessagesBlock`):
order updates (both by default), delivery updates (SMS), offers and news (SMS unless
`sms_opt_out`; email only when asked for and the email is checked) and sign-in and security
(always on). `App\Domains\Customers\Support\MessageChoices` decides: `kindOf($type)` from
the registry (fixed order and delivery types; category marketing → offers, auth → security;
anything else, such as refunds, complaints, credit, catering, reservations and wholesale,
has no customer say), `allows($customer, $kind, $channel)`, `customers.message_prefs`, saved
through `message_choices` on `PATCH /customer/profile`. `SmsService` (step 5b), the email
copier and the order and payment confirmation emails ask it; the shop's switches stay the
first word. Offers by SMS is still `sms_opt_out` (STOP replies and the SMS page keep
working), and the one-click link in an offers email stops offer emails only (its page offers a
second button for offer texts, code audit 2026-10-19). The admin
Customer 360 shows the choices. A new customer-facing registry row that the customer
should be able to turn off goes into `kindOf()`.

## Ordering from the table (QR)

Admin → Tables prints a card per table whose QR encodes `APP_URL/order/?table=<token>`
(`RestaurantTable::qrUrl`); the website root forwards an old card's `/?table=` there.
The token, never the table id, decides the table (`OrderCreationController`, public
lookup `GET /api/tables/qr/{token}` answers with a name only). The order app reads the
scan once, on any page, in `TableSessionProvider` (owner, 2026-10-12: the checkout page
alone read it, so the table was gone by the time the guest got there), keeps it for the
tab, settles the mode on eat-here, shows one seated chip on the menu in place of the
order-type switch, and at checkout a "Eating here · Table T4" banner first, no order
type, arrival time or party size; the table branch runs before delivery in
`useCheckout`. The eat-here pre-order switch does not apply to a seated guest. Checked
end to end in `TableQrOrderingTest` and `TableSessionContext.test.tsx`.

## Variants are separate products in reports

Owner, 2026-10-07: "variant should treat as a separate product". Every sales
ranking groups by item **and** variant and names the row "Water (Small)"
(`App\Domains\Reporting\Support\ProductName`): Admin daily summary and
breakdown, stock velocity, menu engineering, item forecast, customer
favourites, wholesale top items and shop analytics, Telegram best sellers.
Rows carry `variant_id` and a `key` unique per product. Removed (soft-deleted)
order lines do not count. Waste logs have no variant, so waste stays per item.
New sales reports follow the same rule.

## A paid order is a sale at any stage

Owner, 2026-10-22: a pickup paid by its online link sat at Ready, and the Telegram day report
left it out until someone tapped Picked up. Every report asks one test,
`ReportMoneySql::sale($prefix, $also)` (`->where(ReportMoneySql::sale('orders.'))`): a status in
`SALE_STATUSES`, or `payment_status` paid and not cancelled, refunded, void, failed or expired,
whatever kitchen or delivery stage the order is at. Never write `whereIn('status',
SALE_STATUSES)` in a new report. `PaidOrderStillInKitchenCountsTest`.

## Best sellers: an item can opt out

Owner, 2026-10-13: "Some items like water bottles are always in the best sellers
section but I don't want some items be there." `items.hide_from_bestsellers` (the item
editor's Best sellers section, "Keep out of best sellers"; a column and a bulk action
on the menu grid) leaves the item out of every best-sellers and popular list: the
website home's Best Sellers (`HomeController`, the content preview), the order app's
Top sellers filter and sort (the public items list reports `sales_30d` 0 for it, which
the signage board reads too), the till's Popular now row (`PosPopularNowService::rank`,
read fresh so the switch takes effect on the next menu refresh) and the signage
Bestsellers slide (`SignageResolver`). Sales reports and the Telegram best sellers still
count it: a report is not a promotion. The flag is in the model's `$hidden` and listed
by `ItemController` for staff only, so the public contract snapshots do not carry it.
A new best-sellers or popular surface honours the flag too. `BestSellerOptOutTest`.
The website home's Best Sellers rank each size as its own product (owner, 2026-10-26: "cant u
show variants in best selers?"): `App\Domains\Menu\Support\BestSellerCards::top()` groups the
last 30 days' sold lines by item and variant (`ReportMoneySql::sale`), one card per size named
under the dish (`.product-size`) at that size's own price (`BestSellerCards::price()`), never
"From"; a switched-off size is skipped. The content preview uses the same. `BestSellerVariantsTest`.

## Back in stock and coming soon

iruali import plan, feature 8 (2026-10-17). A dish that is sold out, snoozed or switched off
offers a signed-in customer "Tell me when it's back" in the order app's dish sheet
(`ItemAlertButton`, not for closed hours or a channel); a dish with `items.launch_at` in the
future is kept off sale (`Item::booted` forces `is_available` off), shows "Coming soon" with
its date (`coming_soon_until` on the public item, only while it is still coming) and offers
"Tell me when it's on sale". Set in the item editor's Coming soon section, which also shows
how many are waiting (`alerts_waiting`). `items:alerts` (every five minutes,
`App\Domains\Menu\Services\ItemAlerts`) puts launched dishes on sale and texts each waiting
customer once (`item_alerts.sent_at`), only while the shop is open; rows
`customer_back_in_stock` and `customer_item_launched`. `ItemAlertsTest`.

## Reviews: photos, verified, helpful, reply

iruali import plan, feature 6 (2026-10-17). A review carries up to three photos
(`App\Domains\Reviews\ReviewPhotos`: GD re-encode so EXIF is gone, 1600 px and a 480 px
thumbnail on the private disk), served by `GET /api/reviews/{id}/photos/{n}` (`?thumb=1`) only
once approved, and to staff by `/api/admin/reviews/{id}/photos/{n}`. Every review waits for
staff. "Verified order" is `Review::isVerified()` (it came from an order). A signed-in customer
marks another's review Helpful once (`review_votes`, `helpful_count`); lists sort by helpful,
then newest. Admin → Reviews → Reply (`POST /api/admin/reviews/{id}/reply`) shows under the
review as "Reply from Bake & Grill" and texts the customer on the first reply (row
`customer_review_reply`, kind orders). Shown in the order app's dish sheet (`ItemReviewList`),
on the website dish page with `aggregateRating` in its JSON-LD, and picked on both review
forms with `ReviewPhotoPicker`. `BetterReviewsTest`.

## Questions about a dish

iruali import plan, feature 7 (2026-10-17). A signed-in customer asks from the order app's
dish sheet (`ItemQuestions`, 300 characters, `throttle:5,10`, five waiting at most);
`item_questions` waits for staff and only answered ones show (order app, and the website dish
page with an Ask a question link). Customers → Dish questions (`DishQuestionsPage`,
`customers.manage`, `/api/admin/item-questions`) answers, hides, or answers and adds the answer
to the dish's description. An answer touching allergens (`ItemQuestion::mentionsAllergens()`)
carries "Please tell staff about any allergy when you order." Rows `staff_new_question`
(audience `perm:customers.manage`, so whoever is told can answer) and
`customer_question_answered` (first answer only). `ItemQuestionsTest`.

## Order messages

iruali import plan, feature 9 (2026-10-17). "Message us" on the order app's order page
(`OrderMessages`): up to 1000 characters and one photo, keyed by the order's tracking token
(`/api/orders/track/{token}/messages`, so guests can write; the owner's order detail carries
`tracking_token`), open while the order is and for two days after `completed_at`, never once
cancelled (`OrderMessageController::canWrite`). Photos sit on the private disk
(`order-message-photos/`, through `ReviewPhotos`) and open only through a signed link that
lasts 30 minutes (`order-messages.photo`). Admin's order drawer has `OrderMessagesPanel`
(Reply, texted to the customer with a link back; Turn into a complaint, `complaints.manage`,
`source` order_message); `GET /api/admin/order-messages` lists orders waiting for a reply. The
till's Active orders card shows "Customer: …" from `customer_message` on the orders list
(`unreadFor`). Rows `staff_order_message` (audience on shift) and
`customer_order_message_reply` (kind orders). Complaints stay separate. `OrderMessagesTest`.

## Gift orders

iruali import plan, feature 10 (2026-10-17). "This is a gift" at checkout for delivery and pickup
(`GiftOptions`, never for eat-in or a table QR): receiver's name and phone and a 200-character
message, `orders.is_gift`, `gift_to_name`, `gift_to_phone`, `gift_message`, kept by
`App\Domains\Orders\Support\GiftOrder::apply()` after the order is made (`rules()` on both
checkout endpoints). A gift delivery's drop-off contact is the receiver; the driver app shows
"Gift: hand it to …" with the receiver and the buyer as second contact (`is_gift`,
`gift_to_*`, `buyer_phone` on the driver's delivery). The kitchen slip prints GIFT, who for and
the message (`gift` in the print payload, `print-proxy/src/tickets.ts`); it never carried
prices. The buyer's receipt is unchanged and goes to the buyer. The till marks the ticket
"Gift for …". The receiver gets one text when it is on the way (`TellGiftReceiverListener`,
row `customer_gift_on_the_way`, SMS only, off by default, `gift_sms_sent_at`). Order app
strings are `giftOrder.*` (`gift.*` is gift cards). `GiftOrdersTest`.

## Store credit and the wallet

iruali import plan, feature 12 (2026-10-17). A refund's card or online share can be paid out as
**Store credit (customer wallet)** (`store_credit` on `POST /refunds/{id}/paid-out`): one
`customer_deposit_ledger` entry with the refund's id (`DepositLedgerService::creditFromRefund`,
once per refund), needs a customer on the order, and the customer gets
`customer_refund_to_wallet` instead of "refund completed" (one event, one message). No cash
leaves the drawer. The order app's Account → Wallet has Add a gift card
(`POST /api/customer/wallet/gift-card`, `AddGiftCardToWallet`): the whole balance moves in and the
card is used up; a card held on an unpaid order is refused. Checkout offers Pay from my wallet
(`POST /api/customer/orders/{id}/pay-wallet`, payment method `customer_deposit`, then
`completeZeroBalanceOnlineOrder`) **only when the wallet covers everything due**, so a card
payment that fails can never strand wallet money on a cancelled order. The ledger names the
owner as actor, as gateway settlements do. `CustomerWalletTest`,
`RefundExternalPayoutTest::test_store_credit_puts_the_refund_in_the_wallet_and_says_so`.

## Search-engine data and catalogue feeds

iruali import plan, feature 11 (2026-10-17). Every website page carries the Restaurant JSON-LD
from `App\Support\StructuredData::restaurant()` (business phone and address from Business
Details, `openingHoursSpecification` from the Admin schedule, the same rows as
`OpeningHoursText`, an OrderAction to the order app); the menu page keeps its Menu block (coming
soon dishes left out), the dish page its MenuItem (with `aggregateRating` from feature 6), and
both a dish page and a shared category link add `BreadcrumbList`
(`StructuredData::breadcrumbs()`). Compute a JSON-LD array in `@php` first: Blade's `@json`
splits its argument on commas. Feeds sit behind a secret link, `/feeds/{token}/google.xml` and
`facebook.csv` (`App\Domains\Menu\Feeds\CatalogFeed`, token in the site setting
`catalog_feed_token`), one row per dish and size, inactive and coming soon left out, sold out or
snoozed as out of stock, cached 30 minutes under the menu's last change. System → Integrations
→ Catalogue feeds (`website.manage`, `GET /api/admin/feeds`, `POST /api/admin/feeds/rotate`)
shows, copies and renews the links. `StructuredDataAndFeedsTest`.

## Email newsletter

iruali import plan, feature 4 (2026-10-17). Sign-up is the website footer's box
(`POST /newsletter/subscribe`, honeypot, `throttle:5,10`), double opt-in: a confirm email
(`NewsletterConfirmMail`, `/newsletter/confirm/{token}`) and nothing goes until it is clicked.
An issue reaches confirmed `newsletter_subscribers` plus customers with a checked email who allow
offers by email (feature 5's switch is the order app's newsletter switch), once per address and
never an address that stopped (`App\Domains\Newsletter\Newsletter::audience()`, which gives each
customer a subscriber row so every email has its own unsubscribe link). Customers & Marketing →
Newsletter (`NewsletterPage`, `newsletter.manage`, owner-only by default; `/api/admin/newsletter/*`)
writes an issue in English and Dhivehi with a header picture and ticked sections (new dishes in N
days, specials, an offer, coming soon; dishes removable one by one), previews both languages at
phone and computer width, sends tests, sends, retries failed rows and lists or downloads
subscribers. Send freezes the picks, writes one `newsletter_deliveries` row per address (unique per
issue and address) and queues `SendNewsletterBatch` jobs of 100, five seconds apart; each claims a
row (pending → sending) before mailing, so a retried batch never sends twice. Every issue carries
`List-Unsubscribe` one-click; `/newsletter/unsubscribe/{token}` asks first and also turns off the
customer's offers email. Needs the queue worker; on TEST that relies on TEST's own `REDIS_DB` and
prefix (above, checked by `app:ready`). Bounces (2026-10-18): the sending mailbox is piped into
`newsletter:bounce` (cPanel forwarder, `docs/MAIL_SETUP.md` § Newsletter bounces), which reads the
DSN or spam complaint (`App\Domains\Newsletter\Bounces::parse()`); a hard bounce or three soft
ones set `newsletter_subscribers.bounced_at` and the address leaves `audience()`, a complaint
unsubscribes, and an SMTP refusal while sending (`fromSendError`, 450/452/55x only) counts the
same with the delivery marked `bounced`. Only list addresses are touched; confirming again clears
it. **Bots in the sign-up box** (owner, 2026-12-11: 44 strangers' addresses in one day, one confirm email refused
by Gmail): `App\Domains\Newsletter\SignupGuard`. The footer form carries a stamp (`nl_k`, the time it was drawn, encrypted)
and the page's script copies it, turned round, into `nl_p` once a person touches the form; a sign-up passes only with both,
a stamp 3 seconds to a day old and never used before, and one that fails gets the usual answer with no row and no email.
One confirm email an address a day (`Newsletter::subscribe`, by cache). Sign-ups never confirmed
(`Newsletter::unconfirmed()`: not stopped, not bounced) are removed after 7 days by `newsletter:prune-unconfirmed` (04:45),
and Subscribers has All / Confirmed / Not confirmed and Remove all not confirmed
(`DELETE /admin/newsletter/subscribers/unconfirmed`). A new public form that emails a typed address gets the same guard.
`NewsletterTest`, `NewsletterBouncesTest`, `NewsletterPage.test.tsx`.

## POS order type colours

Owner, 2026-10-11: "add more visual colors to differentiate between order type in
pos". On the till each order type has one colour: dine-in teal, takeaway mustard,
pickup purple, delivery blue, anything else slate (`orderTypePalette` in
`apps/pos-web/src/theme.ts`, read through `orderTypeTone()` in `orderTypeLabels.ts`,
which takes slugs or the till's labels). It fills the chosen type in the cart, runs
across the top of the ticket and through the phone's folded cart bar, leads each Active
orders card as a solid chip (`OrderTypeChip`) with the card's left edge in the same colour,
marks the type filters, receipt rows and the new-order pop-up. Always with the type's
icon and word; never the brand rust, which means selected. A new screen that shows an
order's type uses these, not colours of its own.

## POS Active orders: a takeaway paid online waits for Collected

Owner, 2026-10-15. A dine-in or takeaway leaves the till's Active orders once paid, but a
takeaway with a gateway payment (the cashier sent the invoice or pay link and the customer
paid online; `OrderCreationController::ONLINE_PAYMENT_METHODS`) stays, like an online
pickup, until the till takes it through Start cooking, Mark ready and **Collected**. A
takeaway paid at the till still leaves as soon as it is paid. `PaidOnlineTakeawayTest`.
Such a ticket says **Paid online** (`paid_online` on the orders list), not plain Paid.

Mark ready and Collected / Picked up / Delivered ask in a pop-up (`StatusConfirmModal`), and
Send pay link and Send Bill SMS always open the number to check first, even with a linked
customer (owner, 2026-10-15: "all need 2nd time approval"); Fire to kitchen and Start
cooking stay tap-twice. More → Copy bill link / Share bill link open `BillLinkModal`: the
invoice link from `send-bill` with no phone (silent), a QR, Copy link, Share… (the iPad's
share sheet) and WhatsApp / Viber links. Nothing is sent from the till.

## Receipts and bills show every fee

Owner, 2026-10-15: a 10.00 packaging fee was in the total but on no line. Packaging,
small-order and delivery fees print between Subtotal and GST, and an item with a packaging
fee carries "+ Packaging fee · 5.00 × 2 = 10.00", from one place, `App\Support\OrderFeeLines`:
the receipt page and PDF, the bill page and PDF (`partials/order-fee-lines`), the till's
Receipts pane (`fee_lines` and `items[].packaging_note` on the orders list) and the printed
slip (`fee_lines`, `packaging_note` in the print payload; `print-proxy/src/tickets.ts`).
Built from the stored order on every open, so old orders show it too. The GST on a fee
follows its switch on Settings → Ordering → **Fees & slots** (`packaging_fee_taxable` and kin,
`OrderFeeTaxCalculator`; linked from Finance → GST settings), not the items' tax codes.

## One switch for GST on sales

Owner, 2026-11-11 ("How can i turn off all gst from admin?"). Finance → GST → Settings → **Charge GST on
sales** (`gst_settings.charge_gst`, on by default). Off, nothing sold is taxed: `GstSettingsService::salesTaxRateBp()`
is 0, and `GstTaxCalculator`, the fees, the service charge, wholesale invoices and the bootstrap the till and the
order app read (`default_tax_rate_bp`, `tax_rate_percent`, the fee flags) all follow it; the stored rate and each
dish's tax code are kept. A new place that taxes a sale reads `salesTaxRateBp()` or `GstTaxCalculator`, never
`defaultTaxRateBp()` (that one is the stored rate, for supplier bills and the ledger). "GST registered" is about
filing and tax invoices, not about charging. `FeeGstTest::test_the_one_switch_turns_every_gst_off`. The till asks `/gst/bootstrap` again every minute and when it comes back to the front, and a failed ask keeps the last good answer (owner, 2026-11-12: a cashier saved a ticket and Charge asked for less than the cart showed; the till had kept the rate from when it opened, and a failed request answered a made-up 8% that was saved as the offline copy). `fetchGstBootstrap()` in the till throws; never give it a hard-coded rate to fall back on. `useCart.gstRefresh.test.ts`. Till totals audit (owner, 2026-11-12: "Before it was 419 but when charge clicked it was 400"): Charge on a saved ticket always took the server's total while the cart showed the till's own sums. A saved ticket opened and not changed now shows the order's own figures (`savedTicket` from `useOrderCreation`, `shown` in `usePosApp`: total, GST, service charge, packaging from `GET /orders/{id}` and the save reply), and the till's sums return only while it is being edited; the service charge settings are asked again every minute like the GST rate (`fetchPublicSiteSettingsStrict()`, which throws; a failed ask used to read as no service charge and was saved as the offline copy). A new money line on an order goes into `figuresOf()` and the save reply. `SavedTicketFiguresTest`, `useOrderCreation.savedTicket.test.ts`.

## An invoice from a customer's purchase order

Owner, 2026-11-15 ("a place where I can upload PO and generate invoice": a resort's PO for short eats). Finance →
Invoices → **+ From a PO** (`components/poinvoice/PoInvoiceModal.tsx`): pick the PO's PDF, it is read **in the browser**
(`pdfText.ts`: pdf.js, loaded only then, as an ordinary `.js` worker through `?worker`, never the bare `.mjs`, which not
every host serves as script; `readPo.ts`: `linesOf()` puts the words back into lines by their place on the page,
`readPo()` finds the PO number, dates, who to bill from the PO's own "issue the invoice to" block with that block's TIN
and never the supplier's, where to deliver, and each row where quantity × price is the amount), every value lands in a
box that can be changed, the totals are held against the PO's printed total, and Create invoice goes through the one
manual path, `InvoiceController::store`. So the server needs no PDF software. The invoice keeps `invoices.po_number`,
`deliver_to`, `delivery_date` and `po_file_path` (the file on the private disk under `invoice-pos/`, uploaded by
`POST /api/invoices/po-file`, opened again by `GET /api/invoices/{id}/po-file`; the path is hidden, and `store` takes
only a path `InvoicePoController::checkedPath()` made). `GET /api/invoices/po-check` names invoices already made for a
PO number (void ones aside) and the pop-up warns; the list is searched by PO number and shows it under the invoice's.
The public invoice page and both PDFs print PO No., Delivery and Deliver to (`partials/invoice-po`), and Bill to carries
the address and TIN. **A scan or a photo is read from the picture** (owner, 2026-11-15: "what if I get a scanned PO" →
"yes add it"; `ocrText.ts`): a PDF's own text is tried first, as it is exact, and a PDF with none, or a JPG / PNG, goes
to Tesseract (tesseract.js, in the browser, nothing sent anywhere), whose three files are served from this site at
`/ocr/` (`backend/public/ocr/`: the worker, the two LSTM engines, `eng.traineddata.gz`), never a CDN, since the admin's
CSP allows scripts from here only; the worker is loaded by address (`workerBlobURL: false`) and the admin's CSP carries
`'wasm-unsafe-eval'` (header in `SecurityHeaders` and the meta in `index.html`), which lets WebAssembly run and nothing
else. The picture is scaled to 2400 px on its long edge, a small one enlarged (`readingScale()`; at chat-app size
"200.00" read as "20000"), straightened (`rotateAuto`) and read as one block (PSM 6) so a row stays a row;
`linesOfScan()` hands its words to the same `linesOf()` and `readPo()`. A figure that lost its point or had a digit read
as a letter is worked out from the row's amount, and only when its digits agree with what was read (`mendedRow()`;
`mended` on the draft); a row that cannot be checked is left out, never guessed. The screen says "Read from a scan" and
to check every box, and the totals are held against the PO's as before. A file nothing can be made of is typed and is
still kept. Tax invoice is
off unless switched on (it takes a number from the GST series and posts to the GST ledger). A new PO layout that reads
badly gets a case in `readPo()` and a fixture in `readPo.test.ts` (with the supplier's own details changed), never a
second reader. `InvoiceFromPoTest`, `readPo.test.ts`, `ocrText.test.ts`, `PoInvoiceModal.test.tsx`.

## A shop paid at the counter is not owed

Owner, 2026-11-15 ("when I create a manual PO… it says I owe to the shops. But I pay and bring items"; the third time
this has come up, after 2026-09-21 and 2026-10-23). `purchases.paid_amount` against `total` is what "Owed to suppliers"
adds up (`Purchase::owed`, `SupplierProfileService::payables()`), so every way an order is made or changed has to leave
a cash-and-carry order paid: the manual PO's Did you pay? starts on Paid in full (`recordPaidAtPurchase`); **a purchase
paid in full in cash stays paid in full when its total changes** (`Purchase::booted`, `PAID_ON_THE_SPOT`; a part payment
and a transfer of an exact sum are left as they were); **a shop run turned into a purchase is paid** by the buyer
(`PurchaseRequestVerificationService::convertToPurchase`); and what still shows is cleared in a tap on the card,
Purchasing → Suppliers → Owed to suppliers → **Paid** beside a shop or **All paid** (`POST /purchasing/payables/settle`,
`PayablesSettleController`, `suppliers.purchases`: `supplier_id`, the typed `name` for a shop with no record, or `all`;
each order dated its own purchase day, cash, `payment_ref` "Marked paid together", one audit entry for the lot). A new
way to create or re-total a purchase goes through these, never leaves `paid_amount` behind. `SupplierPaymentsTest`,
`OneShopRunOnePotTest`.

## Supplier bills are read into the manual PO

Owner, 2026-11-15 ("I have a pile of bills to enter. But I have no time. Can u add google or claude ocr… and fill the
manual po. So admin just need to check and approve"). Purchasing → Orders → **Bills to check** (`components/purchasebills/
BillsToCheck.tsx`): Read bills takes photos or PDFs, as many as picked, each kept as a `purchase_bills` row
(`PurchaseBill`: queued → reading → ready | failed, done once it became a purchase; the file under
`purchase-receipts/bills/` on the private disk, one sha1 per file so the same file is refused twice) and read on the
server by Claude (`App\Domains\Inventory\Bills\BillVision`, the only place that calls the Claude API: the official PHP
SDK `anthropic-ai/sdk`, `claude-opus-5-5` unless another is typed, the answer held to
`BillVision::SCHEMA` by structured output, the instructions and the inventory and supplier lists cached; without a key
for the picked service `enabled` is false, the button is off and says why). `BillReader` sends a photo
upright and at most 2200 px, tells Claude what is on file (`context()`: each active inventory item with its unit and packs,
the suppliers), and `tidy()` holds the answer to what the form takes: an item id that is not on file is dropped, a date
in the future is left blank, and a line whose quantity × price is not its amount is `unsure`. The screen that sent a bill
reads it at once (`POST /purchases/bills/{id}/read`, one reader per bill by a claimed update); `purchases:read-bills`
(every minute) reads what a closed phone left and frees a reading killed part way (`STALE_MINUTES`). Check opens the
manual PO filled in (`openManualPoFromBill`, `linesFromBill()`): a matched line keeps the bill's price and unit
(`costTyped`, `unitTyped`, so the last purchase never replaces them; a unit the item has no pack for asks how many it
holds, as any typed unit does), a line with no item says "Not in your inventory" with the bill's words and opens the new
item form, the banner holds the lines against the bill's total and points out a bill number already on file
(`seen_before`), and **a line from the bill with no item stops Create PO, never dropped without a word**. Nothing is a
purchase until Create PO, which goes through the one manual path with `bill_id`: `BillReader::used()` makes the bill's
file the order's receipt and takes it off the list. Needs attention carries `purchase_bills`. A new thing read from a
picture goes through `BillVision`'s pattern (one class that calls the service, swapped in tests), never a key in the browser.
`PurchaseBillsTest`, `ReadBills.test.tsx`. **The service and its key are the owner's, in the admin** (owner, 2026-11-15:
"add api key entry to admin so I can switch between claude, google etc."): Purchasing → Settings → 7 · Reading bills
(`BillReaderCard.tsx`, `GET` / `PUT /purchasing/bill-reader`, `POST …/test`, `settings.update`), read through
`BillReaderSettings`: `PROVIDERS` (claude, google), the picked one (`bill_reader_provider`; none picked is whichever has
a key, Claude first), each one's key and model. A typed key is kept encrypted under the site-setting scope `secret`,
which the settings list never returns, and **never goes back to a screen**, only `key_hint` (its last four) and where it
came from; a key in `.env` (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`) is used until one is typed. `BillVision::read()`
hands the bill to the picked service: Claude through the SDK, Google through `GeminiVision` (the `generateContent` REST
call, `gemini-flash-latest`, the same `INSTRUCTIONS`, `SCHEMA` turned to Gemini's dialect by `GeminiVision::schema()`).
Test sends a bill drawn on the spot (`BillReader::trial()`). The reader is told the business's own names
(`BillReaderSettings::ourNames()`, the card's Bills are made out to, "Bake & Grill, Akuru Institute" unless typed;
owner, 2026-11-15: "Akuru is main company. Bake and grill is under akuru"), so a bill addressed to the parent company
is ours and is never the shop nor worth a note. A new service is a row in `PROVIDERS` and a reader class
`BillVision::read()` dispatches to, answering in `SCHEMA`; never a second place to type a key.
A reading takes longer than the 20 seconds the admin gives every other call (owner, 2026-11-16: Test said "The server took too long to answer" with a good Google key), so Test and Read wait `BILL_READ_TIMEOUT_MS` (170 s, `api/purchasing.ts`), a little past the 150 s the server allows the service; a new call that waits on a reading takes it too.
Test then answered "Server error (500)" (owner, 2026-11-16): Google is asked for little thinking (`thinkingConfig.thinkingLevel` low, asked again without it when a model refuses that), Test sends no inventory list and waits `BillReader::TRIAL_SECONDS` (40) so a slow service is a message and never the host cutting the request off, a 400 says Google's own words, and anything else that breaks in Test is said on the screen (`BillReaderSettingsController::test` catches `Throwable`).
`BillReaderSettingsTest`, `BillReaderCard.test.tsx`. **Bills through the staff bot** (owner, 2026-11-15: "Can I upload and
approve slip via telegram"): a photo or a PDF sent to the bot in a private chat is a bill
(`TelegramUpdateHandler` → `TelegramBills::receive()`, `suppliers.purchases`): fetched with `TelegramClient::download()`,
kept by `BillReader::keep()` (the one place a bill's file is stored, the Admin upload too) with `telegram_link_id`, read
after the webhook has answered (`DeferAfterResponse`; the scheduler reads it if that is cut short), and `BillReader::read()`
sends the reading back to that chat (`TelegramBills::tell()`, `card()`). The card reads as the manual order's form does (owner,
2026-11-15: "show more like admin form"): Bought from, Purchase date, Bill no., each item with its quantity × price, GST,
its pack and what one unit comes to (`BillReader::unitsIn()`), the bill's own words, the Order total against the bill's,
and Did you pay? as the buttons. `BillReader::review()` sorts
what is left to decide (owner, 2026-11-15: a bill for a product not on file sent them to Admin): `blocking` needs the
form (a line unsure, no shop or date, the lines more than 0.05 off the bill's total, the bill number on file, a product
not on file for someone without `inventory.manage`), while `new_items` (a line with `new_name` and `new_unit`),
`new_packs` (a pack the item lacks whose size the bill gave, the line's `pack_size`) and `ask_packs` (no size: the bot
asks, `pbs`, and the typed number is kept by `setPackSize()`) are settled in the chat. The card says what approving will
set up before it does it; Approve (`pba` paid in cash, `pbn` not paid yet; `pbr` removes) asks the permission and
`review()` again at the press, runs `settle()` (an item already on file under that name is used, never doubled; stock
untouched), holds `purchasePayload()` to `StorePurchaseRequest`'s rules and goes through
`PurchaseController::createManual()`, the one manual path the form's `store` uses too, with `status: received`, since a
bill in hand means the goods are on the shelf (the Admin form still saves a draft). A new way to make a purchase from a
bill goes through `review()`, `settle()` and `createManual()`. `TelegramBillsTest`. **What bills call things is remembered**
(owner, 2026-11-15: "one shop may have 2-3 branches so invoice will be in different shops name. But actually its one
shop. Some items also like that. And how do u deal with brands?"): `bill_names` (`BillNames`), learned and never typed.
Every purchase made from a bill sends each line's `bill_name` (the bill's wording; the Admin form and
`purchasePayload()` both, stripped in `createManual()` before the order is made), and `BillNames::learn()` keeps the
shop as the bill wrote it (`data.shop_as_read`) beside the supplier the order went to and each wording beside its item,
where they differ from the name on file; a later answer replaces an earlier one. `tidy()` then puts a known branch name
on its supplier and a known wording on its item whatever the reader guessed (`shopFor()`, `itemFor()`, compared through
`BillNames::key()`: lower case, letters and digits only), and `context()` shows the reader both lists (`hints()`) so a
wording that is only close follows. The reader also returns each line's `brand`: the inventory stays one item per
product, and the brand goes on the purchase line (the form's Brand box, `items.*.brand`), where price history already
keeps brands apart. A line is in the item's own unit unless the bill sells it by a pack; a new item is counted in the
smallest unit (`new_unit`) with the pack on top. `BillNamesTest`.

**A bill is checked before it is approved** (owner, 2026-11-30: "now I have just to approve so it directly goes to
list. But I need to check whether items, unit, shop name and everything are correctly recorded… many items are listed in
kg but in the system I use gram"). **An item's own unit is its default, and a bill is turned into it**: the reader gives
the bill's unit as printed and never converts (`BillVision::INSTRUCTIONS`), `tidy()` spells it one way
(`App\Support\MetricUnits::canon`: "Kgs." is kg), and a weight or a volume converts with nothing on file
(`MetricUnits::factor`, the fallback behind Inventory → Unit Conversions in `PurchasePackResolver` and
`UnitConversionService::conversionsTo`), so kg on an item counted in g is neither a made-up pack nor a question
(`BillReader::converts()`, `how()`; `purchasePayload()` sends the line's `unit` and the one manual path converts it,
the total kept as paid). `present()` gives each line `check`: what it puts on the shelf in the own unit, the cost of
one, the item's last purchase cost (`lastCost()`) and `price_off` when the two are `BillReader::PRICE_OFF` (5) times
apart, which is most often a unit read wrong; the card says "Goes in as 2000 g at MVR 0.09 a g" and the Admin form the
same under On the bill (`billCheckText()`). `review()` gained `price_off` (Approve waits until the line is fixed or
The prices are right, `pbk`, `data.prices_ok`, forgotten by any later fix) and `ask_units`: **a new item is asked for
its unit** (`pbu`, buttons from `BillReader::NEW_UNITS` with the bill's guess said; `unit_ok` on the line), never given
one silently. **Fix something** (`pbf`, await `bill_fix`, `App\Domains\Inventory\Bills\BillFix`): one fix a row typed
in the chat (`shop …`, `date …`, `bill …`, `total …`, `2 item sugar`, `2 new Brown sugar`, `2 qty 5`, `2 unit kg`,
`2 price 45`, `2 amount 90`, `2 pack 24`, `2 brand Lily`, `2 ok`, `2 remove`), the card sent again; the help is worded as "Wrong shop: shop the right name" and says they are examples (owner, same day: "Why sto came?", of a made-up shop name in it), under the lines this very bill is waiting for; it is on every
card, so a hard-to-read line or a wrong total no longer needs Admin. A fixed unit is remembered with its wording
(`bill_names.unit`, `BillNames::unitFor()`, learned in `createManual()` from the line's `unit` or its pack's name) and
fills in when a later bill prints none. **What Approve makes is the owner's pick**: Purchasing → Settings → 7 · Reading
bills → Approve on the staff bot makes (`bill_approve_as`, `BillReaderSettings::approveAs()`): a received order
(the start) or a draft to receive under Purchasing → Orders. **A pack the bill spells out is not asked about** (owner,
same day, of "CHICKEN SAUSAGES (24X340 GM)" bought by the carton for an item counted in pieces: "it didn't say how many
sausages is one pack. Its 10"): the reader gives `inner_per_unit`, `each_size`, `each_unit` as printed (24, 340, g; 1
when a single bottle out of a "6X3 KG" case was bought) and `BillReader::sized()` works the pack out: by weight or
volume at once (24 × 340 g is 8160 g), by count from what one inner pack holds (`each_holds`), which is the only thing
asked (`asksInner()`, "how many piece in one 340 g pack", `setEachHolds()`, or `2 each 10` in Fix) and is kept on the
item as its own pack beside the carton's (`innerName()`, "340 g pack" = 10, made in `settle()`), so a later carton, box
or loose pack of it asks nothing. The reader's own `pack_size` never stands in for it (24 there was packs, not
sausages); a person's figure (`pack_ok`) wins over both. A new item's quantity stays in the unit the bill suggested when
another is picked (`setNewUnit()`: 1 bottle of an item counted in g is a bottle of 3000 g, never 1 g). A single one bought by its own unit is asked about by that unit ("how many ml in one bottle (3 kg)",
`innerLabel()`; owner, same day: "it clearly says uom is btl, and qty is 1"), and a weight on the bill for an item
counted by volume, or the reverse, offers a kilo as a litre in one tap (`liquidGuess()`, `pbv`, "It is 3000 ml"), offered
and never assumed. On the Admin form a bill line's Brand box shows the brand read off the bill before the item is picked or saved
(`manual-po-bill-brand-N`; owner, same day: "why it didn't pick the brand for vinegar?", it had, behind a locked
"Pick an item first" box). **Fix is buttons, then one value** (owner, same day, of the typed rows: "Still
confused. Cant u make more easy. One item at a time. Or when clicked fix, what to fix, then I can write easily"):
`pbf` sends What is wrong? (`fixMenu()`: The shop, The date, The bill no. and a button an item), `pbi` an item's parts
(`fixItem()`: It is another item, Quantity, Unit, Price of one, How many in one pack or in one 340 g pack, It is right
as read, Take this item off), and `pbm` either does it at once (remove, ok) or asks one question and keeps the row's
start as the await's `prefix`, so only the value is typed ("new Name" after It is another item makes a new item);
`BillFix::apply()` is still what changes the bill, and its typed rows are still taken but no longer shown. The card
asks its own questions item by item, in the card's order. Never put a list of codes to type in front of the owner
again. A question on the card says which item it is for, in its words and on each button
("2: bottle"; owner, same day: "This bottom part (g, kg…) is for item 1 or 2?"), and a unit is compared by its word, not
its spelling (`BillReader::unitWord()`, `SAME_UNIT`: "btl" is bottle, "pcs" is piece), so a bill's BTL for an item
counted in bottles is its own unit and is never sent on as a pack. **A bill that may already be entered is asked about** (owner, same day: "If the date and all the items
and prices match notify and ask to check"): `seenBefore()` finds a purchase with the bill's number (`why` number), a
purchase of the same day whose line amounts are the same whatever their order (`same`, the second photo of a handwritten
bill with no number), or an earlier copy still waiting on the list (`waiting`); `review()` puts it in `same_bill`, which
is no longer `blocking`: the card says which order it resembles and offers Remove or It is a different bill (`pbd`,
`data.different_ok`) before any other question, and the Admin banner says the same (`billSeenText()`). It is never
decided for the person, since two real bills can look alike. **No limit on how old a purchase may be** (owner, 2026-12-02: "Remove 90 days limit", of a year-old bill the
bot refused at Approve): `BackdatePolicy::maxDays()` is null unless Purchasing → Settings → 3 · Buying → Limit how far
back a purchase may be dated is switched on (`backdate_max_days` null or a number; a migration cleared the stored
window), `rules()` then carries no `after_or_equal`, and a future date is still refused. Since nothing stops a year read
wrong any more, the card marks a date more than `OLD_AFTER_DAYS` (60) back and points to Fix something → The date.
Never bring a default window back. A new thing to check on a bill is a list in `review()`
that `ready()` holds empty; a new fix is a case in `BillFix::one()` and a line in `HELP`; never a second converter
beside `MetricUnits`. `TelegramBillsTest`, `BillReaderSettingsTest`, `ReadBills.test.tsx`, `BillReaderCard.test.tsx`.

**What the bill makes clear is confirmed, not asked** (owner, 2026-12-04, of nine cases of cans, "Bitter Lemon 330ml x 24
can": "Clearly it says 24 can… If its clear why enter every thing but just can ask for confirmation"). An item counted by
its container (`BillReader::CONTAINERS`: can, bottle, packet, jar…) whose bill sizes each one by weight or volume has an
inner pack of one (`oneEach()`, the last step of `sized()`, after a typed figure and a kept pack), so a case of 24 cans is
24 with no question and no made-up "330 ml pack"; an item counted in pieces is still asked (a 340 g pack of sausages is
ten), with One 330 ml pack is 1 piece as a tap (`pbo`). New items whose unit the bill suggested are listed once with unit
and pack and take one Yes, that is right for all (`pby`, `acceptNewUnits()`); Let me pick the units (`pbw`,
`data.units_by_hand`) brings back the unit buttons item by item, which is also what an item with no suggested unit gets.
Never ask the owner to type what the card already shows.

**A charge on the bill is not stock** (owner, 2026-12-05, of a fish shop's receipt with "Woven Fabric Bags 1 BAG 2.00": "the
bot thinks it is a new item bought… how to handle it?" → "Go"). A purchase line may have no inventory item when it says
`charge` and has a `name` (`PurchaseController::lineItem()`, the one place both the create and the edit path ask; any other
line without an item is refused on `items.N.inventory_item_id`, as before). It is a `purchase_items` row with
`inventory_item_id` null and its words in `description`: in the order's total, GST and what was paid, received as complete,
and it moves no stock, makes no inventory item and no price history. The reader marks such a line (`charge` in
`BillVision::SCHEMA`: a carrier bag charged for, delivery, a fee; bags bought to use are goods), `review()` asks nothing
about it, the card says "extra charge, not stock", and Fix something → the item has It is a charge, not stock / It is
stock: I keep it (`BillFix` `charge` / `stock`). The manual order form draws a charge as its own short row (What it is,
Amount, GST inside; `ManualPoLine.charge`), offers A charge, not stock on a line with no item, It is stock on a charge,
and + Add a charge (bag, delivery); the order's page shows the line under its words, and saving an order's lines again
keeps it. A line whose own words say fee or charge beside bag, delivery, service, handling or packing is a charge whatever
the reader said, and with Tesseract too (`BillReader::saysCharge()`, in `tidy()`; "Plastic Bag Fee 2/-"); "Woven Fabric
Bags" alone is left to the reader. Never make an inventory item for a charge, and never drop the line: the order must come to what the bill says.
`PurchaseChargeLinesTest`, `TelegramBillsTest`, `ReadBills.test.tsx`.

**A bill that prints its amounts before GST adds up** (owner, 2026-12-05, of the same receipt: the bag's 3.70 with 0.30 GST
in its own column, lines 647.19 against a total of 647.51, "The lines do not add up to the bill's total"). When the lines
miss the total and the lines plus `gst_total` meet it (0.05 either way), `BillReader::gstIntoLines()`, the last step of
`tidy()`'s lines, puts the GST into the lines marked GST (all of them when none is), by their share, and sets each one's
price from its new amount; a gap that is not the GST is left for a person, and GST already inside is never added twice.
**A total that does not match is settled in a tap** (owner, 2026-12-06, a cafe's receipt: 3 × 35.00 = 105.00 against a total
of 115.00, the card only said the lines do not add up, with nothing to tap). The card says "The items come to MVR x but the
bill says MVR y" and offers I paid MVR y: fit the items and The items are right: MVR x (`pbt`, `BillReader::settleTotal()`):
the first shares the difference over the lines by their amounts and sets each price from its new amount (the prices are
looked at again), the second makes the total the lines'. Never leave a mismatch with only words. Fix something also has The bill's
total (owner, same day, after an item taken off left the total with no way to change it): one number typed.
**The date is picked, never typed** (owner, 2026-12-06: "cant u add to pick year, month, day instead of writing. Always
minimum writing"). Fix something → The date opens `TelegramBills::datePicker()` (`pbc`): Today, Yesterday and the six days
before as buttons, This month, Last month, and Another month or year (year, then month, then day), never a day that has
not come; the pick goes through `BillFix` as `date YYYY-MM-DD`. A new thing to fix on a bill that has a small set of
answers is buttons; typing is for a name or a number only.
**The bill's own size is checked against the item's pack** (owner, 2026-12-09, a MU Store receipt for "Garlic Fresh White
10kg Bag", qty 1, 490.00: the card said "1 gab of 10kg = 9000 g" because the garlic's pack of that name was set to 9000 g,
"Still something is v wrong"). `BillReader::stated()` reads what one of the line's unit holds as the bill spells it: the
reader's `each_size` / `each_unit`, else a single weight or volume in the bill's words ("10kg", "10Kg"; never a carton like
"24X340 GM"), when it turns into the item's own unit; `how()` uses it when nothing else knows. `sizeOff()` holds it against
what the bot would put on the shelf (a pack, a typed size) and `review()` lists `size_off` when they differ by more than 2%:
the card says "the bill says one bag is 10 kg, but your pack is set to 9000 g. Which is right?" with two buttons (`pbz`):
the bill (`useStated()`: the line is written again in the bill's unit, 10 kg at 49.00, so no pack stands between) or my
pack (`size_ok`). Fix something → an item offers As the bill says: 10 kg each (`stated`) and Unit is buttons
(`unitChoices()`, `pbq`: the own unit, the weights or volumes that turn into it, the item's packs with their size; Another
unit: type it is the old box). The item's pack itself is changed in Inventory (Edit → Brands and packs), never from a tap.
**The size the bill states comes first, then the item's usual pack** (owner, 2026-12-11, Fahimaa Traders' "COOKING OIL 18
LTR", Qty 1, 650.00 went in as 1 ml for an item counted in ml: "18L should be converted to ml and entered to the stock…
propose more solid solution" → "Go"). The seven rules of `how()` took a line with no unit as the item's own unit before
anything the bill said. Now `BillReader::settleSizes()` runs once on a read bill (from `present()`, kept, `data.sized`) for
every item counted by weight or volume whose line is not already in one: with a size on the bill (`stated()`), the line is
written again in the bill's own unit (1 × 18 l is 18 l at 36.11, `read` keeps what was printed, `sized_from` bill,
`sized_each`), so it converts like any other and the bot, the Admin form and the order all read one line; a pack of the item
that says otherwise is kept as `pack_was`, said on the card and chosen from Fix something → the item → Use my pack (`pbz`
keep puts the line back as read). With no size on the bill, a bare quantity stands for `inventory_items.usual_purchase_unit_id`
(`sized_from` usual, "taken as your usual pack"). Neither is done when the last purchase price says the line was right as
read and would be 5 times off after (500 ml poured out stays 500 ml). `learnUsual()` (in `used()`) keeps what was approved:
the stated size becomes a pack of the item ("18 l" = 18000 ml) when it has none of that size, and the usual pack when it has
none; never typed, no screen. A person's own unit (`BillFix` unit) sets `size_ok` and is left alone; another item picked
resets `data.sized`. The price warning for a bare quantity offers the item's packs as buttons ("1: each is 18 l (18000 ml)").
The reader is told bills print the day first (10/12/2026 is 10 December). **Never take a bare quantity as ml or g before
asking the bill and the usual pack**; a new rule about what a line puts on the shelf goes into `settleSizes()`, not a new
branch of `how()`. `TelegramBillsTest` (the oil, the garlic, the poured 500 ml).

**An item's other names** (owner, 2026-12-05, of "Kundi Big" on a bakery's receipt for bread crumbs: "some shops use local
name or their own name… is it possible to add other names to each inventory item?"). It is the memory bills already taught
(`bill_names`, kind item), now also typed ahead and shown: Inventory → the item's pencil → Other names (`ItemOtherNames.tsx`,
`GET` / `POST` / `DELETE /api/inventory/{id}/names`, `InventoryNamesController`, `inventory.view` to read and
`inventory.manage` to change), each name a chip marked "from a bill" when learned (`bill_names.source`: typed | learned).
`BillNames::add()` holds **one name to one item**: the item's own name and another item's own name are refused, a name
another item has is refused with `held_by` and moved only on `move`. A typed name is matched in `tidy()` like a learned one
(`itemFor()`), is shown to the reader in `hints()`, is what the card means by "On the bill: Kundi Big, another name of Bread
crumbs" (`other_name` on a presented line), and is searched by the stock list's `search` and by the bot's It is another item
(`itemIdsLike()`). Names are for every shop; a later answer on a bill still replaces an earlier one. Never keep a second list
of aliases: a new place that looks an item up by words asks `BillNames`. `InventoryOtherNamesTest`, `ItemOtherNames.test.tsx`.

## What reads documents is its own pick

Owner, 2026-11-27 ("I want to add Claude, Gemini, Tesseract switch option where OCR tool is used only. Because Claude and
Gemini API has other uses"). System → Integrations → API keys → **Reads documents** (`ReadsDocuments` in
`BillReaderCard.tsx`, `ocr_provider` on `PUT /purchasing/bill-reader`): Claude, Google Gemini or Tesseract, kept as the
setting `ocr_provider` and read through `BillReaderSettings::ocrProvider()` (unset, it is the assistant's service, as
before). It decides who reads supplier bills (`BillVision::read()`), scanned customer POs and a photographed menu plan
(`AiTasks::reader()`, the `provider` argument of `Assistant::ask()`; `AiFeatures::READS_DOCUMENTS`); the other pick,
"Use for the assistant" (`provider()`), is every other job. **Tesseract is free and runs in the browser**, so with it
picked the server reads nothing: `BillReader::read()` and `readWaiting()` leave a bill queued, the Bills to check screen
reads each waiting bill itself (`billLinesInBrowser()`: a PDF's own text, else `ocrLines()`, the PO reader's files) and
posts the lines to `POST /purchases/bills/{id}/text`, where `BillText` turns them into the reading by plain rules (a
supplier on file named on the bill, a row whose quantity × price is its amount, an item matched only by its name or a
wording `BillNames` has, sums and cash rows left out, nothing guessed) and `BillReader::readText()` tidies and tells it
as any reading. A bill sent to the staff bot is kept and read when someone opens the list; `po_scans` reports off so the
PO pop-up uses its browser reader; a photo of a menu plan is refused in words. A new reader is a row in
`BillReaderSettings::OCR`; a new job that reads a document asks `ocrProvider()`, never `provider()`. `OcrProviderTest`,
`BillReaderCard.test.tsx`, `ReadBills.test.tsx`.

## QR and card payments are checked by hand

Owner, 2026-10-28: a QR customer types the bill amount themselves and the cashier keys the card
machine by hand, and the cashier cannot see MPOS. So Finance → Bank settlements opens on **Check
payments** (`PaymentChecksTab.tsx`, `?view=checks`): each paid QR, card and transfer payment
(`App\Domains\Finance\Support\PaymentChecks::METHODS`) is ticked Matches, or Different with the
amount MPOS, the slip or the bank app showed, an optional reference and note (`payments.check_status`,
`checked_amount_laar`, `check_reference`, `check_note`, `checked_by`, `checked_at`; audited).
A check never changes the payment: a short one is collected or fixed on the order (tender
correction, refund). Filters: state, QR or card, cashier, station, amount range, order number or
reference, sort; many can be marked matching at once (Different always needs its own amount).
Payments before `payment_check_start_date` (set to the day it shipped, changed under More filters)
are not listed. Needs attention counts those not checked from before today (`payment_checks`, red
after 3 days). Routes under `/settlements/payment-checks`, `finance.settlements`. Cash is checked
by the shift's blind count and Settlements → Cash. Transfers are on the list too (owner,
2026-10-29: ticked against the bank app the same day): a transfer the bank statement matched on
the Transfers tab counts as checked by the statement, read live (`PaymentChecks::STATE`, a hand
check first, then the matched `bank_statement_lines` row, so Matches or Different follows the
line's amount), shows "Bank statement" with a link to the Transfers tab instead of Undo, and
refuses a hand tick, so no payment is ticked twice. The tab is one column, phone first (owner, 2026-10-29: "now its a mess"): date presets with Pick dates behind them (the page's own From / To row is hidden on this tab), one summary whose QR / Card / Transfer boxes are the method filter, the state chips, a search box and the rest under Filters (shown as chips that clear with a tap), and the list day by day with each day's count and total and a tick for the whole day; picked payments get one bar along the bottom. From 1100 px (owner, 2026-10-29: "too much empty space") the dates, summary and filters stand in a pinned left column and the list fills the rest (`.pc-layout`, `.pc-side`, `.pc-main` in `index.css`). The QR / Card / Transfer boxes are counted without the method filter (`methods` on the reply while one is picked; owner, 2026-10-29: with QR picked, today's card payments looked gone and the Card box read 0.00), a picked method says "Showing QR only" with Show all, and an empty list names what the filter hides (`emptyWords()`). Only the newest reply is drawn, a filter change starts at page 1 in the same render, and picks still on the list survive a reload. `PaymentChecksTest`, `PaymentChecksTab.test.tsx`.

## A discount on every sale in a period

Owner, 2026-10-16. An automatic promotion (Promotions → "Automatic (all customers, no
code)", scope order, with Starts at and Expires at) takes its discount off every order
saved in the period, on the till and online; `PromotionEvaluator::applyAutomatic` at
`OrderCreationService::createFromPayload`. **The discount is decided when the order is
saved**, not when it is paid: a ticket saved before the end and charged after keeps it
(resume and `addPayments` never re-price; `ConsumePromoRedemptionsListener` redeems the
draft as it is), an online order placed before the end and paid at BML after keeps it
(the gateway amount was fixed at place time), and a ticket saved after the end gets
nothing. A ticket **changed** after the end loses it: every recalculation re-measures
the drafts (`DiscountRevalidator` → `revalidateOrderPromotions`), the dropped offer is
named in `discount_notes` on `PATCH /orders/{id}/items` (`DiscountNotes`, filled by
`OrderTotalsCalculator::recalculateAndPersist`), and the till flashes it. Before the order
exists the carts ask `POST /promotions/auto-preview`
(`PromotionEvaluator::previewAutomatic`, item-level offers skipped because the line
prices already carry them): the till's `useAutoPromoPreview` → `useCart.autoPromo` →
"Offer · name · until 10:00 PM" on the cart, and the order app's `autoPromo` in
`useCheckout` → the Offer row at checkout; both re-ask at `ends_at` and every five
minutes. If the saved order did not get the offer the cart showed, Charge stops with
"The offer has ended. The total is now MVR x" and the order waits as pending payment,
and Place order stops with `checkout.offer_ended` and the next tap reuses the order at
the price shown. `AutoPromoTimingTest`, `useAutoPromoPreview.test.ts`.

An offer can be for some orders only (owner, 2026-11-08: "today all online orders will get 10%
discount", "all dine in customers will get 100% discount on a dish"; "online mean order app"):
Promotions → the offer → **Which orders**, where ordered (`promotions.order_channels`: `till`,
`online` = the order app, table QR included) and order type (`promotions.order_types`: `dine_in`,
`takeaway`, `online_pickup`, `delivery`); nothing or everything picked is every order (stored null).
One gate, `Promotion::orderLimitRejection()` through `PromotionEvaluator::orderLimitCheck()`, in
both the automatic and the coded paths: a saved order is online when no staff is on it, a cart not
saved yet carries what the caller said (`order_type` on `POST /promotions/auto-preview` and
`/cart-rewards`; a staff token is the till, anything else online), and a cart whose type is not
known yet gets no limited offer, so the till shows it once the cashier picks the type
("Offer · name · Dine-in only", `limit_label`; the order app sends its mode, `promoOrderType()`).
A limited offer is never baked into menu prices (`isItemLevelPromo()` and `AutoPromotionPricing`
skip it) and applies at order time instead. Switching a saved ticket's type re-runs
`applyAutomatic` (`OrderItemController::updateItems`), so it drops or gains the offer, and a
released draft comes back to life. Strict: no manual override. A free-item offer gives one free
per order or one for each item the customer must buy (`metadata.free_per`: `order` | `trigger`,
`PromotionEvaluator::freePer()` / `triggerTimes()`; two curries, two free roshi), and the earned
reward says what and how many ("You've earned 2 free Roshi"). `OrderLimitedPromotionTest`,
`PromotionOrderLimits.test.tsx`, `useAutoPromoPreview.test.ts`.

When two offers fit one order or dish, Promotions → Controls → When offers overlap decides
(owner, 2026-10-17): Best one wins (default; free delivery still comes on top) or Add them
up, the setting `discount_stacking_policy`, read only through
`DiscountSettings::stackingPolicy()` (an unknown value reads as best wins). Promo codes,
discount cards, automatic offers and daily specials follow it; a manual till discount always
comes on top. A code goes on an order only through `PromotionEvaluator::attachCode()` (discount
audit, 2026-11-10; the till, the order app and offline sync): under Best one wins the bigger of the
code and what the ticket already has stays, a smaller code is refused with the reason, and
`applyAutomatic` measures against a code already there (`againstCodesOnOrder`); a code removed and
typed again revives its row. The per-offer `stackable` column no longer decides anything and the
form no longer offers it. An item offer baked into menu prices, like a special, is a price, so a
code still comes off that price. Daily Specials, Loyalty and Referrals stay beside their own jobs, and the top of
Promotions links them (`ELSEWHERE_LINKS` in `PromotionsHub.tsx`, only the ones the reader can
open): a new money-off page kept outside Promotions goes into that list.

Discount audit (owner, 2026-11-10: "audit all discounts and promotions" → "Fix all"). An offer's
dates are moments: the admin form shows them as local clock time and sends ISO (`toDateBox`,
`toInstant` in `PromotionsPage.tsx`), and `PromotionController::checkedOffer()` turns them to the
shop's timezone before saving (a "...Z" string saved raw moved the end five hours earlier on every
edit) and runs the same checks on create and edit, on the offer as it would be stored: a percentage
at most 100 (tiers and quantity breaks too), a fixed amount at most MVR 5,000, the end after the
start, a free item with something picked. A new rule for a saved offer goes there. An automatic
item offer with a minimum order is never in menu prices (`isItemLevelPromo()`,
`AutoPromotionPricing`) and comes off at order time once the minimum is met; the free-item prompt
asks the same gates as the discount (`rewardGateFails`); a happy hour past midnight belongs to the
day it opened (`Promotion::matchesScheduleWindow`); and saving an offer asks `promotions.manage`,
never a role name. "The first 50 customers" (owner, 2026-11-10) is Max uses 50 with Uses per
customer 1 (`max_uses_per_customer`, now on the offer form): the order needs a customer on it, and
an item offer limited per customer is, like one with a minimum order, never in menu prices.
`DiscountAuditTest`, `PromotionDates.test.ts`.

## POS suggestions: a row, never a pop-up

Owner, 2026-10-11: the "Goes with" card that rose over the ticket's footer caught taps
meant for Charge ("accidentally items are added without intention"). Suggestions now live
in one row above the menu tiles that is always there (`components/SuggestionStrip.tsx`,
passed to `MenuGrid` as `suggestionStrip`): Popular now, then Goes with {item} once the
newest ticket line has pairings. A changed set ignores taps for 600 ms. Admin → Settings →
Ordering → Features → Till turns it off (`pos_suggestion_strip_enabled`, default on, sent
as `suggestion_strip` in the till tabs). Do not bring back anything that appears over the
ticket or moves under the cashier's finger.

## Till: a new ticket has no order type until the cashier says

Owner, 2026-10-21: cashiers charged takeaways as dine-in, with the service charge instead of
the packaging fee, because Dine-in was preselected; and the last ticket's type carried over to
the next. A new ticket starts on no type (`startingOrderType` in `usePosPermissions.ts`: the one
type when a person may ring only one, else null), and the type clears after every sale and
Clear. The first tap on a dish, a chip or a scan is held by `useOrderTypeGate` while
`OrderTypeSheet` asks: Dine-in and Takeaway as the big tiles, Pickup and Delivery under them,
and only the types the person may ring (`allowedOrderTypes`, so one turned off in Admin → Staff
is not there). Dine-in goes on to the tables (free ones bright, in use greyed with the ticket
they hold, "Not seated yet"); the held tap runs once the type has landed, so packaging and the
Configure decision follow it (`itemNeedsConfigure` in `utils/tileRules.ts`, one rule for the
tiles, the strip and the gate). The cart's type buttons stay unchosen with a hint, the phone's
folded cart bar reads "Tap to choose", and Charge, Save and `useOrderCreation` refuse with
"Choose dine-in or takeaway first." A dine-in ticket with no table is reminded at Save (the
modal's own picker, with a note) and at Charge (the sheet in table mode, "No table" a tap
away). Switching the type or the table stays as it was, before and after save. Never bring
back a preselected type. `useOrderTypeGate.test.ts`, `OrderTypeSheet.test.tsx`; the e2e
helper `answerOrderTypeIfAsked` answers the sheet where a spec only wants an item on the ticket.
Two money bugs the browser check of this change turned up (2026-10-21): the public settings
(`GET /api/site-settings/public`, `GET /api/content?app=order_app`) are built from the content
registry, which carries copy and branding only, so the till's cart and the order app's checkout
never received the service charge settings, a dine-in cart showed a total without it and Charge
stopped with "Order total changed". `App\Support\PublicOperationalSettings::KEYS` is the named
list of operational keys those two payloads carry beside the registry (the service charge, the
till's quick notes, the delivery estimate), read live from `site_settings` and never a second
place to edit them; a new key the till or the order app reads by name from the public settings
goes there (`PublicOperationalSettingsTest` holds the list to the apps' source; the website's
payload stays registry only). And `reconcilePackagingOnEligibleSwitch` gives a flat-fee item
with no packaging options its own fee on a switch to takeaway, as a fresh add does; it left
with none, which the server took as sent.

## Number stands: self-seating dine-in

Owner, 2026-10-22 ("here people sit on their own … assign a virtual table … automatically
assigned a random number"). A number stand is a `restaurant_tables` row of `kind = 'stand'`,
named "No. 1" upward, made from Admin → Tables → Number stands (`PUT /api/tables/stands
{count}`, `App\Domains\Orders\Support\NumberStands::ensureCount()`; zero turns them off; a stand
has no QR card). **A till dine-in ticket with no table gets the lowest free number by itself**:
the sheet's Dine-in tile takes it at once (`lowestFreeStand()` in `utils/tableLabels.ts`,
`onChoose(type, id, auto: true)`), the cart says "No. 12 picked by the till" (`tableAuto` in
`usePosApp`, cleared by the cashier's own pick through `chooseTable`), and Charge asks once
before the customer pays (the sheet in table mode with `autoTableId`: "Keep No. 12", or a
table or another number). The server decides last: `NumberStands::assign()` at
`OrderCreationService::createFromPayload` (staff orders only, never a customer's) and on
`PATCH /orders/{id}/items` gives a ticket with no table the lowest free number, and a number
taken on another till meanwhile the next free one (the till says so through `seatName` /
`noteSeatChange` in `useOrderCreation`); a real table in use is still refused. **A number is
held through payment until the order is served**: `RestaurantTable::holdingOrdersQuery()`
counts a stand's paid order for `PAID_HOLD_MINUTES` (90) or until it is completed on the
kitchen screen or at the till (`syncOccupancy` after bump and collect), and
`ReleaseTableOnOrderPaidListener` leaves a stand on its order; a real table still frees at
payment as before. "Free number" is the floor `close` (it lets a paid, unserved order go).
**A dine-in ticket is paid with a seat on it** (owner, 2026-10-22: "still without selecting
table also can complete the payment"): the Charge ask offers no "No table" while any table or
number is free, and `SettleOrderPaymentAction` refuses the payment of a dine-in order with no
table while `NumberStands::anySeatFree()` says one is; only with everything in use does the
ticket go without (the sheet's "Everything is in use: pay without", a notice on the till). A
saved ticket may still wait without a table. Nobody types a name for a dine-in ticket
(`SaveTicketModal` names it from the customer and the seat; a takeaway keeps an optional name
box for the call-out). The kitchen slip, the kitchen
screen, the printed receipt (`PrintJobService::seatLine()`, `table` in both payloads) and the
receipt page and PDF ("Your number") carry it. In-use table tiles are dark grey with the
ticket's name, and the sheet re-reads the tables as it opens. `NumberStandsTest`,
`OrderTypeSheet.test.tsx`, `SaveTicketModal.test.tsx`, `tableLabels.test.ts`.

## Pay first: a till pickup or delivery is cooked once it is paid

Owner, 2026-11-29 (a MVR 700 pickup rung up at the till was fired, "customer didn't pay and didn't come. It was a
waste"; then: "options to cancel orders when the invoice is received… if the items are not fired. But before canceling
he must state a reason", and "in the sms and invoice state that order will be confirmed once payment is done").
`App\Domains\Orders\Support\PayFirst`, one switch (`pos_pay_first_enabled`, on unless switched off; Settings → Ordering →
Features → Till). It **covers** an order of type `online_pickup` or `delivery` that staff rang up (`user_id` set) and
nobody has paid; such an order is **waiting** while it is unfired and not cooking. Dine-in and takeaway are never
covered (the customer is at the counter), nor is an order placed in the order app (paid before the kitchen sees it).
While waiting: `fireToKitchen` and `startCooking` answer 422 with `code: pay_first` and `can_override`
(`PayFirst::refusal()`), the kitchen screen leaves it out (`KitchenBoard::holds`), and the orders list carries
`pay_first` so the card says "Kitchen once paid". Paid, it reaches the kitchen as it always did (the paid status shows
on the board, `DispatchKitchenPrintListener` prints on `OrderPaid`). **Someone allowed sends it unpaid with a reason**:
the permission `pos.fire_unpaid` (owner and managers; never read a role name), `unpaid_reason` on the same two calls,
kept as `orders.unpaid_fire_reason` / `unpaid_fired_by`, audited as `order.fired_unpaid`, and told to the owners by the
Telegram-only row `owner_sent_unpaid` (`TelegramOwnerTools::sentUnpaid`, with the customer's earlier no-shows). On the
till: `PayFirstModal` opens on the refusal (Send pay link; for someone allowed, a reason and Send to kitchen unpaid),
`SaveTicketModal` saves a pickup or delivery without a Fire choice for someone who may not override (`payFirst` from the
till tabs' `pay_first`), and a Save & Fire the server refuses is parked with a notice, never lost. `markReady` refuses an
unpaid `online_pickup` only when the customer placed it: a till pickup sent unpaid for a regular can be marked ready
(its card said "Online order is unpaid"), and `markPickedUp` still refuses to hand it over unpaid. **A no-show**
(`App\Domains\Orders\Support\NoShow`): the cancel pop-up's "Customer did not come" sends `no_show` with the cancel;
`orders.no_show`, `customers.no_show_count` (the till's card and the pop-up say "1 no-show"; both columns are hidden
from customers and added for staff by hand), and food that had reached the kitchen is written to `waste_logs` at each
dish's cost, stock not put back. **The customer cancels from the bill** (`POST /invoices/{token}/cancel`,
`CustomerOrderCancellationService::cancellableFromInvoice()` / `cancelFromInvoice()`): a till ticket, unpaid, not fired
and not cooking, with a reason of the customer's own (required; kept as "Customer cancelled: …"); the invoice goes to
`cancelled`, the pay page refuses a cancelled order, and once the order is fired the page offers no cancel. **The
customer is told**: `PayFirst::smsNote()` adds "Your order is confirmed once payment is done." (Dhivehi for a Dhivehi
account) to the pay link and bill texts while the order waits, and the invoice and pay pages carry the same line
(`data-awaiting-payment`). A new way to send an order to the kitchen asks `PayFirst::refusal()`; a new text about an
unpaid order appends `smsNote()`. `PayFirstTest`, `PayFirstModal.test.tsx`, `SaveTicketModal.test.tsx`.

## Credit account and wallet: what the customer is told

Owner, 2026-10-21 (credit and deposit audit): a sale on credit said only "Receipt for #…", a
repayment said nothing, and the wallet never spoke. Now every money movement is one text, each
its own row in Admin → Notifications with its own switch and editable wording, Dhivehi drafts
in `CustomerSmsText::DEFAULTS`, templates seeded by migration through
`SmsTemplateWording::ensure()` (a built-in wording changes only through
`replaceIfUnchanged()`, so an owner's edit is never written over). A till sale charged to the
account is told by `customer_credit_charged` **in place of** the receipt text (amount, due
date, what is owed and available, the invoice link to view or pay; `PaymentConfirmationNotifier`
picks it when `ReceiptAccountLines::for($order)['credit']` is set and the row is on, with the
receipt text's idempotency key, so one sale is one text; switched off, the receipt text goes
as before, and the row's email is the order confirmation email, in `HAS_OWN_EMAIL`). Every
repayment, at the till, in Admin, online from the pay link or moved from the wallet, sends
`customer_credit_repayment` through `CreditLedgerService::recordRepayment` (`$source` 'online'
or 'wallet' words the method; the `customer_credit_repayment_settled` wording when the balance
is cleared; a wholesale shop gets none, it has its own). The wallet: `DepositNotifier` sends
`customer_deposit_received`, `customer_deposit_paid_out` and `customer_deposit_on_hold` (with
`customer_deposit_active` when a frozen wallet is reactivated); a sale paid from the wallet
carries "MVR x from your wallet, balance MVR y" inside the receipt text (`{{wallet_note}}`,
appended when the wording has no place for it), never a second text. The receipt page, the
receipt PDF and the confirmation email show the same account lines (`ReceiptAccountLines`:
invoice, due date, owed, available, Pay online; wallet amount and balance), read from the
ledgers on every open. Reminders say "Pay online:" and carry the whole balance beside the one
invoice (`SendCreditPaymentReminders::WORDING_*`; Send reminder on an invoice not yet due uses
the "due on" wording, never "0 days overdue"). One opt-out rule: a customer who stopped offer
texts (`sms_opt_out`) still hears about money owed, by hand as by the schedule; the customer's
own reminder switch is for the schedule. `CreditAndWalletTextsTest`. A new money text for the
customer goes into the registry, `DEFAULTS`, the migration and that test; a new place money
moves sends through these notifiers, never a text of its own.

## Money into the wallet by card

Owner, 2026-10-21 ("when customer log in, option to pay deposit to his acc"). A card top-up is a
`wallet_topups` row (`App\Models\WalletTopUp`), never an order: its BML payment carries
`payments.wallet_topup_id` the way an invoice payment carries `invoice_id`, so nothing in the order
code sees it, and `PaymentService::confirmPaymentOnce` takes that branch first
(`confirmTopUpPaymentOnce` → `WalletTopUpService::settle`, which credits the wallet once per payment
through `DepositLedgerService::topUp` with method `online`, the ledger row keeping `payment_id`).
Three ways in: the order app's Account → Wallet → Add money (`AddMoneyCard`, `POST
/api/customer/wallet/top-ups`, the bank sends them back to `/order/account?topup=…&payment=…`
where `WalletTopUpResult` asks `GET /api/customer/wallet/top-ups/{token}` until paid); a link staff
send from Admin (Customer → Deposit → Send top-up link) or the till's Customers panel (`POST
/api/admin/customers/{id}/deposit/top-up-link`, `customers.deposit.receive`, texted as row
`customer_wallet_topup_link`, with an amount or open so the customer picks one); and the public page
`/wallet/top-up/{token}` (`WalletTopUpPageController`, `wallet/topup.blade.php`), which is also the
receipt once paid. Whichever of the webhook, the return URL (`topUpId`, `topUpToken`, `topUpBack` on
`bml.return`), the page, the app's poll or `payments:reconcile-pending-bml` (`WalletTopUpService::sweep`)
hears first settles it; the rest find it paid. The rules are `WalletTopUpRules` (Settings → Credit &
wallet: on/off, presets, smallest and largest, a daily cap, the most a wallet may hold; keys in
`WRITABLE_KEYS`): only a number checked with a code may add money (a guest account on an unchecked
number is set aside the day its owner signs in, so card money on it would be stranded), a wallet on
hold takes none, and a top-up at or above `wallet_topup_owner_alert_mvr` (the "When it sends" of
row `owner_deposit_large_topup`) texts the owners. The customer's "money added" text carries the
page as the receipt (`{{receipt}}`). A pending top-up past its date is expired, unless a payment the
bank may still confirm keeps it open. `WalletTopUpTest`, `AddMoneyCard.test.tsx`. A new way to put
money in the wallet goes through `WalletTopUpService` and its rules, never a second ledger path.

## Spending the wallet and the credit account

Owner, 2026-10-21 (phase 3 of the deposit plan). **Part of an online order from the wallet**: when
the wallet does not cover the order, checkout offers "Use my wallet (MVR x) and pay the rest (MVR y)
by card"; `POST /api/customer/orders/{id}/hold-wallet` puts a pending `customer_deposit` Payment on
the order (`App\Domains\Deposits\Support\DepositHolds`, one hold per order, resized on a second
call), nothing leaves the wallet, `PaymentService::getRemainingBalanceLaar` counts the hold as
covered so the BML session is for the rest, and the order confirm transaction takes the held money
through `DepositLedgerService::recordUsage` (`DepositHolds::settle`, the owner as actor and looked up
only when a hold exists). A failed or cancelled card releases it (`cancelOrderOnPaymentFailure`), and
`DELETE …/hold-wallet` releases it when the customer unticks the wallet (`releaseWalletHold` in
`useCheckout`, called on any card tap that is not from the wallet). Held money is not spendable
anywhere meanwhile: `DepositEligibilityService` subtracts `DepositHolds::heldLaar()` (`held_laar` /
`available_laar` on the summaries, `held_mvr` / `available_mvr` to the customer), the till's Charge
reads `available_laar`, and a hold older than 48 h is not a hold. **Wallet first** is the customer's
own switch (`customers.wallet_first`, Account → Wallet, `PATCH /customer/profile`): the checkout box
comes ticked, and the till's Charge picks the wallet tender once when it covers the ticket
(`ChargeOverlay` `walletFirst`, never over a tender being counted) and says so in the wallet box.
**The credit account paid online as a whole**: `GET /api/customer/credit/statement`
(`CreditPaymentService::statement`: balance, overdue, every open invoice) and the public statement
page `/credit/{token}` (`customers.credit_statement_token`, `CreditStatementPageController`,
`credit/statement.blade.php`, `noindex`); Pay now in the app (`CreditPayCard`, `POST
/api/customer/credit/pay`, whole balance or an amount) or Pay by card on the page makes a
`credit_payments` row (`App\Models\CreditPayment`) whose BML payment carries
`payments.credit_payment_id`, the fourth leg of the XOR beside order, invoice and wallet top-up;
`confirmPaymentOnce` settles it through `CreditPaymentService::settle` (one repayment, card, source
`online`, oldest invoices first; anything over what is owed by then goes into the wallet, never
refused); the bank's return (`creditPayId` / `creditPayToken` / `creditBack` app|page) lands on
Account → Credit (`?creditpay=&payment=`, `CreditPaymentResult`) or back on the page, which heals
the latest pending row by asking the bank; `payments:reconcile-pending-bml` sweeps these too. The
standalone BML plumbing (`initiateStandaloneBmlPayment`, `confirmStandalonePaymentOnce`) is shared
with wallet top-ups: a new thing paid by card with no order adds a column to the XOR and a branch
there, not a second copy. **The monthly statement**: `credit:send-statements` on the 1st texts every
retail customer owing money (row `customer_credit_statement`, their reminder switch honoured, once
per month) what they owe, what is overdue and the statement link. **Overdue to the owners**:
`credit:alert-overdue` daily texts owners and managers once when an invoice crosses 30 and again at
60 days (`invoices.overdue_alert_stage`, row `owner_credit_overdue`), and Needs attention carries
`credit_overdue` (red once one is a month late). **Near the limit**: the charged text ends with
" Only MVR x of your MVR y limit is left." when a fifth or less remains
(`CreditAccountNotifier::limitNote`, `{{limit_note}}`, appended when the wording lacks it).
`CreditSpendTest`. A new way to spend the wallet online goes through `DepositHolds` or
`payOrder`, never a ledger write of its own.

## Wallet and credit extras (phase 4)

Owner, 2026-10-21 (phase 4 of the deposit plan; the four till items saved on 2026-10-06 are
built). **A repayment larger than the balance** repays the balance and puts the rest into the
wallet in one step when the caller asks (`surplus_to_wallet` on `POST /credit/repayments`,
`CreditLedgerService::recordRepayment(surplusToWallet:)` → `DepositLedgerService::topUp(…,
bonusEligible: false, notify: false)`; one text, the repayment's, ending " MVR x extra is in your
wallet."); without the flag it is refused as before. **Cash the owner holds away from the till**
is the repayment method `owner_cash` (owner only, no shift, no `CashMovement`; the customer's text
says "cash"). **Take repayment** sits on the till's customer card (`CustomerRewardsPanel`
`canTakeRepayment`, the shared `MoneyForm` exported from `CustomersPanel.tsx`), and **Pay from
deposit** on the till's Customers tab (`transferDepositToCredit`, `customers.deposit.transfer_credit`).
**Settled from the wallet nightly**: `customers.credit_settle_from_wallet` (Admin → Customer →
Credit, action `set_settle_from_wallet`; the order app's Account → Credit through `PATCH
/customer/credit/preferences`), run by `credit:settle-from-wallet` at 23:40 through
`DepositLedgerService::transferToCredit` (held money left alone), so the customer gets the usual
"from your wallet" repayment text. **A bonus on top-ups**: `wallet_topup_bonus_percent` and
`wallet_topup_bonus_min_mvr` (Settings → Credit & wallet, `WalletTopUpRules::bonusLaar()`); every
`topUp()` at or above the minimum, by card or at the counter, writes a second ledger row of type
`bonus` (method `bonus`, no cash movement, counted as received in the customer's totals and apart
as `bonus` in `ReportsService::depositActivity`), and the "money added" text carries " Plus a MVR x
bonus." (`{{bonus_note}}`). Money that only moves pots passes `bonusEligible: false` (the credit
surplus; a refund and a gift card never go through `topUp()`). The app's Add money card says what
an amount earns (`bonus_percent` on the rules). **Online orders on account**:
`credit_online_orders_enabled` (default on, `CreditPolicy::onlineOrdersEnabled()`, also off while
credit is closed); `GET /customer/credit` carries `online_orders`, checkout offers "Charge MVR x to
my credit account" (never together with the wallet; `useCredit` in `useCheckout`), and `POST
/api/customer/orders/{id}/pay-credit` (`CustomerCreditPaymentController::payOrder`) releases any
wallet hold, asserts the limit, writes a paid `house_account` Payment, `recordCharge` (the invoice),
then `completeZeroBalanceOnlineOrder`; `PaymentConfirmationNotifier` sends the charged text with
the ready hint and the tracking link in place of the online confirmation. A new ledger type goes
into the MySQL enum and the PostgreSQL check in a migration (as `bonus` did), `activityTotals`,
`customerFacingLedgerLabel` and `depositActivity`. `CreditExtrasTest`.

**The family wallet** (phase 4, last part): a customer shares their wallet with up to four others
(`wallet_members`, `App\Domains\Deposits\Support\WalletMembers`: add by phone from the order
app's Account → Wallet → Family wallet, `WalletMembersCard`, `GET` / `POST` / `DELETE
/api/customer/wallet/members`, `DELETE …/members/leave`; a member cannot share theirs or join a
second one, nor can a number nobody checked be added; the member is texted `customer_wallet_shared`
once). **Who spends from which wallet is decided in one place**,
`DepositEligibilityService::spendingAccount()`: the member's own wallet while it has money and is
active, else the shared one; `depositSummary()` and `canUseDeposit()` with no account resolve
through it, so the till's `pos-summary`, `GET /customer/deposit`, the checkout, `pay-wallet`,
`hold-wallet` and the till's deposit tender (`PaymentAllocationService` → `recordUsage`) all
follow without a branch of their own. A usage row written on the shared wallet carries
`customer_deposit_ledger.spent_by_customer_id`; the owner is texted `customer_wallet_member_spend`
per payment; the member's ledger lists it as "(shared wallet)", the owner's as "· by {name}". Holds
count against the wallet they draw on (`DepositHolds::heldLaar($ownerId)` reads the owner's and the
members' orders), and a refund goes back to the wallet that paid (`reverseUsageForOrderRefund`
reads the usage row). Money in always lands in the wallet of the person adding it. The receipt,
the PDF, the email and the confirmation text say "from Aisha's wallet" when it was not their own
(`ReceiptAccountLines` `shared_from`, `DepositNotifier::walletNote(…, $sharedFrom)`). The summaries
carry `shared_from` (whose wallet this balance is), `shares_wallet_of` and `shared_with`; the till
and Admin show them on the customer's deposit section. `SharedWalletTest`.

## Wholesale: shops that sell for a commission

Owner, 2026-11-29 ("we put different items to different shops. After selling each item they will take a commission and
give the money. Each shop takes different commission rates… What are the items I give. How much is sold? Did the shop
pay?"; audit → "All"). A shop is a `TradeAccount` on a customer; its commission is `trade_accounts.default_discount_bp`,
worded **Shop's commission** on every screen (15% on a MVR 100 dish: the shop keeps 15 and pays us 85; a price-list row
or a standard wholesale price wins, `TradePriceResolver`). **A shop takes its own rate on an item** (owner, 2026-11-30:
"Shops takes different rates for different items"): a `trade_price_list_entries` row carries either `commission_bp` (the
price is worked out from the item's or the size's selling price each time, `afterCommission()`, so it follows a price
change; `price_laar` beside it is only a record), `commission_laar` (an amount the shop keeps on each one, same day: "momo packs are 65/- they take 5/-"; the selling price less it, never more than the price) or a fixed `price_laar`; set on the shop's page under Rates by item
(`components/wholesale/ItemRates.tsx`; owner, same day: "Search option. Category ect"): one row per dish and per size
(`GET …/resolved-prices` lists each active size of a dish with sizes, with `category_name` "Parent › Child", the shop's
own `entry_id` / `entry` for exactly that dish or size, and `from_dish_entry` when a size is priced by the dish's row),
a search box, a section list, and All / Set for this shop / Usual rate / No price with counts; Set or Change on a row
opens the rate pop-up for that dish or size (`POST …/prices` with `variant_id`, which replaces the row the shop already
had), Clear deletes it. Rows show Pays you, Keeps and where the price came from (`commission_percent`,
`commission_laar`, `retail_laar`). The order is the
item's own row, the standard wholesale price, then the shop's usual commission. **A count is a visit, not the end** (`TradeReconciliationService::reconcile`):
each line is split into sold, still there (`still_there_qty`), back good and back spoiled (`returned_good_qty`,
`returned_waste_qty`; the old all-good-or-all-spoiled `return_action` still works), and what is left over is not
returned. What is still there leaves the counted delivery (its `qty_sent` drops, `qty_carried` keeps the number) and goes
onto a new dispatched delivery (`carryOver()`: `carried_from_id`, `first_sent_at`, the same price and cost, key
`carry:{id}`) with no stock movement, no credit check and no text; so every sum that reads `qty_sent` (billing, exposure,
sell-through) stays right with no change, and only what sold is billed. A carried delivery is counted, never cancelled.
A count screen starts empty, never "all sold", and Save waits until every line has a number and none is over what was
sent (`countOf()` / `countPayload()` in the till's `WholesaleReconcilePanel.tsx` and Admin's
`components/wholesale/count.ts`: keep the two in step). **With shops** is the hub's first tab (`/wholesale/with-shops`,
`WholesaleWithShopsPage`, `GET /api/trade/deliveries/holdings`, `TradeHoldings`): per shop, on their shelf (item by item,
with the days since first sent), sold and not billed, owes, with Count, Send more, Bill it and Statement; the Shops list
carries Has of ours, Owes and Commission from the same read, and a shop's own page has `ShopNowCard`. Send
(`SendToShopModal`: each size its own line, typed quantities, Delivery note (PDF) from `GET /trade/deliveries/{id}/note`,
`trade/delivery-note.blade.php`) and Count (`CountDeliveryModal`) work from Admin on a phone as on the till. Add shop is
one step: `new_customer_phone` makes the customer, `credit_limit_mvr` approves credit through
`CreditLedgerService::approveCredit` (needs `customers.credit.manage`), and the commission is typed there. **A shop is
changed on its own page** (owner, 2026-11-30: "There is no way to edit shops… when I clicked credit it opened customer
credit page"): each Shops row has Edit and each With shops card Edit shop, the page's first part is Shop details (a box
saves when it is left), and Credit limit there sets or changes the limit (`credit_limit_mvr` on `PATCH`, the same
`approveCredit`), so the owner is never sent to the customer record to make a shop usable. **A shop is a partner, not a customer** (owner, 2026-11-30: "It should not see in the customer list. Its totally
different"; then, of the four kinds of sale: a shop that sells for us and a reseller who buys outright are partners under
Wholesale, sale or return and firm sale; a customer buying a lot once stays on the till and pays first; a party is
Catering). The record underneath stays a customer row, because the invoices, payments, statements and the shop's own
sign-in are built on it, but one made by Add shop → A new shop is `customers.is_shop` (hidden from the model's JSON; a
shop made on a person who already buys from us is not marked, and stays a customer too). **Every customer list, count,
search and marketing audience reads `Customer::people()`**: the Admin customer list and segments, the till's customer
search, the SMS campaign audience, the newsletter, birthday offers, the customer counts and the bot's Find a customer.
Money is never hidden: Accounts on credit still lists a shop, marked "Shop: see Wholesale" (`is_shop`,
`trade_account_id` on the row), and sums keep it. Stop sending / Allow sending again on the shop's page puts its credit
on hold or back (`PATCH /admin/customers/{id}/credit`, `set_status`), and a rename there renames the record. A new
screen that lists or counts customers, or sends them offers, starts from `people()`; one that works on a known record or
adds up money does not. **The wholesale price is typed on the dish** (owner, 2026-11-30, "Go"
to the three gaps): `items.wholesale_price_laar` had no box anywhere, and a size had no price of its own. The item
editor's Wholesale price (MVR, optional) and each size card's Wholesale price send `wholesale_price` in MVR (absent
leaves it alone, an empty box clears it; `ItemController::wholesaleInLaar()`, `VariantSyncService`), kept as
`wholesale_price_laar` on the item and now on `variants` (hidden on both models; staff payloads list it by hand), and
`TradePriceResolver` takes a size's own before the dish's. **On the till it is a discount, never a second price list**:
the till's menu carries `wholesale_price` for staff (`PosMenuBuilder`), `wholesaleSavingOf()` (`utils/wholesaleSaving.ts`)
adds up what the ticket comes down by (a size's own first; a line already cheaper, and every extra, left alone), and
Wholesale price in Discounts and rewards (`ManualDiscountField`, `wholesaleSaving`) fills the manual discount with it
under the reason `ManualDiscountPolicy::WHOLESALE_REASON`, which the server always allows beside the owner's list. So the
permission, the cap, the manager's code, the totals the till and the server agree on, the receipt and the reports are the
manual discount's own, and nothing in line pricing changed. It is worked out when tapped: a ticket changed afterwards is
tapped again. Never price a till line at wholesale another way. **Resellers** are the second kind of partner
(`settlement_mode` `firm_sale`, worded Buys from you / Buys outright; Add shop asks How they work with you): billed in
full when sent, no count, no returns. A new figure
about a shop goes into `TradeHoldings`; a new way to count goes through `reconcile()`, never a second path.
`TradeVisitCountTest`, `WholesaleWithShopsPage.test.tsx`, `WholesaleReconcilePanel.test.tsx`.

## Poster print PDFs (PDF/X-4)

Posters render through TCPDF via `App\Domains\Posters\Pdf\PdfX4Document`, not dompdf
(`docs/POSTERS.md`, `docs/POSTER_PLAN.md`). The admin page is `/posters`
(`posters.make` / `posters.manage`). Keep core fonts out (the subclass drops
Helvetica), pass Dhivehi in visual order with TCPDF bidi off, and run
`scripts/install-poster-icc.sh` once per host so the FOGRA39 output intent is embedded.
TCPDF fonts are made into `storage/app/posters/fonts/` on first use; nothing to commit.
Exports run on the queue (`ExportPosterJob`): the page waits on `GET /posters/exports/{id}`
before downloading, and a shop order is emailed by the job once its file is ready
(`PosterOrders::exportFinished()`), never in the web request. A poster prints an upload kept
for posters (`PosterPhoto::storeUpload()`, 4800 px, the `photo_path` slot), else the dish's
`image_original_url`, never only its 1200 × 900 web crop (preflight red). Stand-offs and
eyelets grow the safe zone past the corner circles (`PaperSize::mounted()`). "Tell us how we
did" is `external` (the complaint poster's own page): never made here. Print shops are
suppliers with `kind = print_shop`. Send, proof links, quotes-as-expenses and the morning
`posters:alert` command are Phase 2. Phase 3 adds `/p/{code}` scan counts,
a 1920×1080 image slide on the dining playlist (`date_end` is the take-down
date), a social draft (approval, best time, channel rules) plus WhatsApp and
Viber share links, and an optional home hero slide for the offer's period.

## Poster templates (the 136 designs)

Owner, 2026-10-21. Make a poster opens on 136 ready-made designs in 13 categories (BG-111 … BG-136
added 2026-11-05, two per category, numbered after the first 110 by `catalog.py` so no saved key
moves: `posters6.py`, `merge_more.py`, handoff § 6b; a new batch is numbered after them too, never
sorted in)
(`backend/resources/poster-themes/`, spec `docs/POSTER_THEMES_HANDOFF.md`), each with a `large`
variant for A2/A3 and a `small` one for A4/A5; "No template (classic layout)" keeps the
purposes. A template poster is purpose `themed` with `posters.theme`; its words and photo
choices are `slots` keyed `t1…` (null = the design's words, `false` = blanked, since an empty
string arrives as null) and `p1…` (`{item_id, use}` or `{photo_path}`). `PosterThemes` reads and
validates the assets and never falls back; `PosterThemePieces` builds the pieces with the
handoff § 1 mapping (variant by paper size, A5's 0.343 mm offset); `PdfX4Document` carries the
draw-list helpers (fills by rule, strokes, alpha, gradients, clips); `PosterPdf::drawThemedCopy`
draws them; `BrandCmyk::forHex` picks the ink (swatch picks for the brand five, the handoff's
mixes for the extras). Anton and Fraunces italic sit in `public/fonts/pdf/` as poster fonts.
Preflight skips the mood contrast for a template and checks each photo slot, the first price
slot against the menu, the design's own safe area and the corner keep-out on A2/A3 only (A4/A5
offer no stand-offs). TV, social and proof pictures come from `PosterThemeRaster` (GD; the host
has no Ghostscript). The admin picker, editor and layered preview are `components/posters/`;
the backdrop SVG is served in layers split at its photo markers. Existing layouts and moods are
untouched. Details: `docs/POSTERS.md` § Templates.

TV designs (owner, 2026-10-22: "more templates and sizes for tv displays"): three screen sizes
beside the paper ones (`PaperSize::SCREENS`: `TV` 1920 × 1080, `TV4K` 3840 × 2160, `TVP`
1080 × 1920; no bleed, a 60 px safe inset, page units are pixels, `screenScale()` 2 at 4K) and 39
themes of `kind: screen` (`TV-001…`, variants `tv` and `tvp`, `PosterThemes::KIND_VARIANTS`),
drawn by `PosterThemeRaster` into one PNG per screen (`PosterPack::png`), never a PDF. A design
takes only sizes of its kind (`PosterController::sizesFit`, 422 otherwise); preflight on a screen is
`PosterPreflight::screen()` (photo pixels against the frame, 24 px type floor, safe inset, QR size).
The picker's Print | TV screens switch, the editor's Screen row, Send to TV and Download pictures
are in `components/posters/` and `PostersPage.tsx`. Saved templates keep `sizes` and `bindings`
(migration 2026-10-22); a locked one refuses edits and deletes. The designs come from
`docs/poster-themes/generator-source/` (`POSTER_VARIANT=tv|tvp python3 build_tv.py`, then
`merge_tv.py`; handoff § 6). Audit and recommendations: `docs/POSTER_AUDIT_2026-10.md`.

## Social posts: one set of words, every design and shape

Owner, 2026-11-14 ("a separate poster maker for social media… It should be easy. One click… From 1 poster
automatically makes poster for different platforms"; "many different designs… saved for later… change the design and
layout but information remains same"). Social Hub → **Make a post** (`components/socialposter/SocialPosterMaker.tsx`,
a tab of `SocialHubPage`): pick a dish (name, price, offer price and photo fill in from `GET /admin/social/item-preview`,
which now carries `cutout_url` and `photo_url`) or type the words, tap a design and a colour, switch parts on and off
(`PART_ORDER`: price, old price, sticker, order button, second button, phone, website, logo, QR code, small line above, line below).
The post is a `PostSpec` (`types.ts`), drawn in the browser on a canvas by `renderPost()` (`draw.ts`) with any of
`LAYOUTS` (100; 56 of them built from parts by `compose()` and `RECIPES` in draw.ts, a ground, a pattern, a photo frame, a font and a word box, so a new one is a row there and in `LAYOUTS`; the twelve added 2026-11-16, owner: "Can u add more designs", lay out through `twoUp()`, words beside the dish on a wide picture and above or below it otherwise, with `room` kept round the photo for a frame or rings; twelve more on 2026-11-17, owner: "more advanced design", frosted panels, outlined letters, stage lights, steam and bulbs that move in a video through `ANIM`, each word colour picked by `accentOn()` so a dark second colour on a dark ground never hides it) in any of `PALETTES` (100, most made by `pal()` from a ground, a second colour and a highlight; every word colour on the built ones is picked by brightness difference, `lum()` / `contrast()` / `popFor()`, never by light-or-dark alone, as a mid colour like Lavender sits on the line). **A hundred of each, shown by group** (owner, 2026-11-17: "Make it 100 each. And group for easy use"): every design, colour, ready-made post and motion carries a `group` from `DESIGN_GROUPS`, `COLOUR_GROUPS`, `TEMPLATE_GROUPS` or `MOTION_GROUPS`, and each picker opens on a group with `GroupChips` (each group's count, then All), keeping the picked item's group in view; a new item goes into a group (the test holds every list to 100 items, all grouped) at any of `SIZES` (feed 1080 × 1350, square 1080 × 1080, story 1080 × 1920,
wide 1200 × 630), so **a design is a pair of keys, never a copy of the words**. Every length is a share of the
picture (`u`), each layout places its parts by the picture's shape (`wide`, `tall`), never by cropping, and the word
stack (`stack()`) shrinks as one until it fits, so nothing is cut. A cut-out photo is drawn whole and, in a circle, inside it whatever its shape (owner, 2026-11-15: a tall can ran over the ring and the price sticker; `photo()` fits it so neither its width nor its height passes the ring); a story keeps its
top and bottom clear. A new design is a function in `LAYOUT_DRAW` and a row in `LAYOUTS`; a new colour is a row in
`PALETTES`; neither needs anything on the server (`layout` and `palette` are kept as plain keys). Saved posts are
`social_posters` (`SocialPosterController`, `/api/admin/social/posters`, read with `social.view`, writes check
`social.compose` in the controller, as the composer does); Download makes a PNG per size, Share uses the phone's share
sheet, and Post it sends the feed shape as a JPEG (`POST /admin/social/posters/picture`, redrawn by GD, kept under
`storage/social-posters/`) and opens `ComposeModal` with the picture and `captionOf()` (`initial.imageUrl`,
`initial.caption`). Fonts are the site's own (`/fonts/`: Lobster, Anton, Fraunces, Plus Jakarta, Noto Sans Thaana),
loaded once by `assets.ts`. More of everything (owner, 2026-11-15: "more designs, colors templates and more than one button option"): ready-made posts (`TEMPLATES`, `withTemplate()`: a design, a colour, which parts show and the usual words, never the headline, price or photo), a second button (`cta2`, the part `cta2`, drawn beside the first in the other look, on a row of its own when the two do not fit) and Button style (`ctaStyle`: `auto` the design's own, `solid`, `outline`, `pop`; `BUTTON_STYLES`, mirrored in the controller). A new ready-made post is a row in `TEMPLATES` and must name a real layout and colour (the test holds it). Below 1024px the picture is pinned under the top bar while the steps scroll (owner, 2026-11-15: "When I change the content, I have to scroll up to see the change"): `.sp-pin`, sticky because `.sp-preview` is `display: contents` on a phone, with Hide the picture / Show the picture; from 1024px the whole preview column is pinned on the right. Never put the preview back in a card above the form. **Animated posts** (owner, 2026-11-15: "advanced animations with plenty of templates"; no GIF, "if it's not useful no need"): a post carries a motion (`spec.motion`, one of `MOTIONS`, 100 (64 of them every family in `FAMILIES` in every mood in `MOODS`; 2026-11-17 added the effects `glide`, `slam`, `unfold`, `tilt`, `elastic`, `wipeup` and the idles `orbit`, `bob`): how the photo, each row of words, the price, the sticker and the footer arrive (`Fx`), what the photo does afterwards (`idle`), what draws the eye (`accent`) and what the camera does). `renderPost()` takes a `PostMoment` (`motion`, `t`, `dur`) and the part helpers (`photo`, `stack`'s rows, `sticker`, `priceSticker`, `footer`) go through `moved()`, so **a motion names parts, never designs**, and every motion plays on every design; a new motion is a row in `MOTIONS`, a new effect a case in `moved()`. Step 4, Make it move, plays the motion on the pinned picture (`PostCanvas` `play`) and Make the video films the post in the browser (`record.ts`: `canvas.captureStream` + `MediaRecorder`, MP4 on Safari, WebM elsewhere) and sends it to `POST /admin/social/posters/video`, where ffmpeg makes an H.264 MP4 with no sound (`SocialPosterController::video`; without ffmpeg an MP4 is kept as it came and a WebM refused). A draw helper that sets `globalAlpha` multiplies it (`*=`), never assigns, or a fade is lost. **Save or share** (owner, 2026-11-15: "When download is clicked, it opens each pic separately. Make it iPhone compatible and make it easier to share, save, each size and video"): one button opens `SaveSheet`, which makes all four sizes first and shows them, each with Share or save (the phone's share sheet through `navigator.share({ files })`: Save Image, WhatsApp, Instagram…), one button for all four, and the video beside them once made; where there is no share sheet (a computer) the buttons say Download. The files are ready before a button shows, because an iPhone opens its share sheet only straight from a tap: never `await` between the tap and `navigator.share`, and never bring back an `<a download>` loop on a phone (it opens each picture in a viewer). A change to the post forgets its video. `SaveSheet.test.tsx`. It is separate from Posters (print and TV, drawn on the server). `SocialPosterTest`,
`socialposter.test.tsx`.

## Item videos render from the scheduler

Owner, 2026-11-15 ("Long time now video doesn't render": a clip sat at "queued"). Social Hub → Videos puts
`RenderSocialVideoJob` on the `social` queue, whose worker the deploy starts with `--max-time=3600`; after the hour
nothing brought it back, so a render asked for later waited for ever. `social:render-waiting` (every minute, in the
background) renders waiting clips itself, with no worker: one clip at a time (it starts nothing while any clip is
`processing`), claimed first (`RenderSocialVideoJob::claim()`, queued → processing in one update, which the job uses
too, so a worker and the command never render one clip twice), and a clip left at `processing` for 30 minutes by a
killed run is marked failed so the screen offers Generate again. A new background render of any kind is picked up by a
scheduled command like this one, never by a worker that only a deploy starts. `SocialVideoTest`. The Videos tab (`VideoStudio` in `SocialHubPage.tsx`) opens on Videos you have made (owner, 2026-11-15: "when I click video, it doesn't show created videos"; `GET /admin/social/videos`, every clip with its dish's name, newest first), each with Play (a pop-up `<video>`; "there is no video preview option"), Download and Open; a dish's own rows have Play too, the states read in plain words (`VIDEO_STATUS`), and the tab looks again every ten seconds while a clip is waiting or rendering.

## The assistant: Claude's drafts, each behind a switch

Owner, 2026-11-24 ("Is there any place where I can use Claude API", then "Build all. But add admin settings to on/off").
Beside the bill reader, eight jobs ask Claude through one class, `App\Domains\Ai\Assistant::ask()` (instructions, the thing
to work on, the JSON shape of the answer; Claude through the SDK or Google Gemini, whichever is picked), with the service,
key and model of System → Integrations → API keys (`BillReaderSettings`): **one key, typed in one place**. Each job is
a method of `AiTasks` with its own instructions, and **every answer is a draft or a suggestion put in a box**: nothing the
assistant writes is saved, sent or printed until a person presses the screen's own button. `AiFeatures::FEATURES` is the
list: `po_scans` (a scanned customer PO read on the server before the browser's reader is tried, `PoInvoiceModal`),
`reply_drafts` (Draft reply on Reviews, Complaints, Dish questions and Social Hub → Comments), `glossary` (Suggest Dhivehi
for the label glossary's missing words, a guess marked "please check"), `dhivehi` (`DhivehiDraft` under every Dhivehi box
(owner, 2026-11-24: "Add draft dhivehi to the rest of the screens"): menu items, categories and modifiers, every label form
including the tap-to-edit sheet and the settings wording, printed cards, signage notices and closures, social posts and
announcements, the newsletter, the classic poster and the notification wordings; a new Dhivehi box gets one, from the
English box beside it), `nutrition` (Suggest
values per 100 g for ingredients with none, held to what a food can be, unknown ones left blank), `captions` (Write a
caption in Make a post, kept as `spec.caption`, which `captionOf()` returns before the plain one), `newsletter` (Draft the
words from what is ticked on the form, saved or not) and `telegram_ask` (🧰 More → Ask a question or `/ask`, `reports.view`:
the assistant names the dates, `SalesTrend` and `ItemsSold` are run here, and it words the answer from those figures alone,
after the webhook has answered). System → Integrations → **Assistant** (`AssistantPage`, `settings.update`, `GET` / `PUT
/api/admin/ai/settings`) has the master switch (`ai_enabled`) and one per feature (`ai_feature_<key>`), all on until
switched off; a feature runs only when `AiFeatures::on()` says so (master, its switch, a key), and a call to one that is
off answers 422 with the reason. A button is `AiButton` (or `DhivehiDraft`), which shows only while `useAi(feature)` is true
(`GET /api/admin/ai/status`, any staff, asked once and shared) and says what went wrong under itself. A new assistant job
is a row in `FEATURES`, a method in `AiTasks`, a route under `/admin/ai` with the permission of the screen it serves, and
an `AiButton`; never a prompt in a controller, a second key, or a job that saves what it wrote. `AssistantFeaturesTest`,
`AiButton.test.tsx`, `AssistantPage.test.tsx`.

**What it proposes by itself waits for a yes** (owner, 2026-11-24: "since menu is public add admin approval. And can add
automatic dhivehi and rest of the possible automatic updates?"). `ai:suggest` (03:35 nightly) and Look now on a card ask
the assistant for each kind in `AiSuggestions::KINDS` whose switch is on (`auto_menu`, `auto_inventory`, `auto_labels`) and
keep every idea as an `ai_suggestions` row, changing nothing else: `menu_dhivehi` (a dish with no Dhivehi name or short
line; the words can be changed in the box before approving), `menu_category` (a dish in the wrong section),
`menu_order` (a section's dishes in a clearer order; an answer that does not name every dish once is dropped),
`menu_section` (owner, 2026-11-24: "When i click look now, it should look in to all the items listed and all the category and subcategory and suggest new category and subcategory and items belong to them": **one look at the whole menu**, `AiTasks::newSections()`, given every dish, in a section or not, on the menu or switched off, and every section with its parent, and asked to be thorough; each new section or sub-section for two or more dishes is a row, a sub-section either under a main section we have (`parent_id`) or under one the same answer asks for (`parent_is_new`, made with it on approval); never a name we have under that parent, a dish in one proposal only; a look by hand replaces the plan still waiting, the nightly run leaves a waiting plan alone (`look($kind, asked: false)`), and the look's reply carries `note`, what it went through; the name can be changed and dishes unticked, `edits.name` and `edits.skip`; approving makes the category through `sectionNamed()`, which uses one of that name made by hand since, and moves the dishes still where they were found; kept under `section:<parent key>/<name key>` so one turned down is not proposed again),
`menu_duplicate` (owner, 2026-11-24: "is there any way to check for duplicate items": two dishes that look like one, every dish looked at, switched off or not, `AiTasks::menuDuplicates()`, shown side by side with section and price, pointed out and never merged: Dismiss only),
`inventory_category` (an item with none, into an existing category only), `inventory_duplicate` (two items that look
like one, pointed out and never merged: Dismiss only), `label_glossary` and `label_nutrition`. System → Integrations →
**Suggestions** (`SuggestionsPage`, `GET /api/admin/ai/suggestions`, `POST …/look`, `POST …/decide`) lists them by kind
with ticks, Approve and Turn down; a person sees and decides only the kinds whose screen they may change (`menu.manage`,
`inventory.manage`, `labels.manage`, checked in the controller), and Needs attention carries a row for each
(`ai_menu`, `ai_inventory`, `ai_labels`). **Only `AiSuggestions::approve()` changes anything**, one change per row, and
only when what the row found is still there: a dish moved or given Dhivehi by hand since goes `stale` and is left alone.
A subject with a row waiting, or turned down in the last 60 days, is not proposed again (`busy()`). Dietary and allergen
tags are never proposed: a wrong "vegan" or a missed allergen is not a guess to put in front of a customer. A new kind is
a row in `KINDS`, a job in `AiTasks`, a case in `look()` and one in `apply()`; never a change made straight from the
assistant's answer, on the menu or anywhere else. `AiSuggestionsTest`, `SuggestionsPage.test.tsx`.

**The owner's plan for the menu** (owner, 2026-11-24: "Is there any way to upload recommended menu and category so api can
rethink about that before suggestions" → "File upload" → "Both"). The New sections card carries Your plan for the menu
(`MenuPlanBox`, `GET` / `PUT /api/admin/ai/menu-plan`, `menu.manage` asked in the controller): the sections and sub-sections
the owner wants, typed or pasted, kept as the setting `ai_menu_plan` (`AiSuggestions::menuPlan()`, 8,000 characters) and
handed to `newSections()` on every look, which then follows it and adds a section of its own only for dishes that fit
nowhere in it; the look's note says the plan was followed. Upload a file (`POST …/menu-plan/read`) reads a text file as it
is, an Excel sheet with PhpSpreadsheet and no assistant (owner, 2026-11-24: "Couldn't upload the excel file"; `AiController::sheetAsPlan()`: a row a line, a row that starts in a later column indented under the one before, so sections in column A, sub-sections in B and dishes in C read as the plan), and a photo, scan or PDF through `AiTasks::readMenuPlan()`, and **only fills the box**: nothing is kept until Save plan. A file of a kind nothing reads is refused in words, by what it is and not only its name.
Never a second place for the plan, and never a look that saves what it read.

**Photos** (owner, 2026-11-24: "How about menu and other photos?" → "I need generate food photo too. And build all the
features"). Claude reads a picture and cannot make or change one, so: **one look at each dish photo** (`AiTasks::dishPhoto`,
the uploaded master when kept, sent at 1400 px; `items.ai_photo_seen` holds the hash of the photo looked at, so a photo is
looked at once and a new one the next night; `PHOTOS_A_LOOK` a go) makes up to three suggestions: `photo_crop` (the 4:3
cut round where the dish is, `PhotoWork::cropFor()`, proposed only when it is plainly another cut than the one from the
middle and only from a kept master, shown Now beside Proposed from a preview file under `ai-previews/`), `photo_check`
(blurry, dark, cut off, writing on it, not this dish: pointed out, Dismiss only) and `photo_cutout` (on a plain background
with no cut-out yet: pointed out). `media_describe` proposes a library picture's `alt_text` and `tags` (`media.manage`,
`media_assets.ai_described_at`). `photo_generate` (its own switch) makes a picture for the best-selling dishes with no
photo, three a look, through `ImageMaker` (Google's image model by the `generateContent` call, the Google key of Reading
bills whichever service reads the bills, the model's name typed on the Assistant card as `ai_image_model` since Google
renames them); approved, it goes on a dish that still has no photo and sets `items.image_ai_generated`. An approved crop or
made photo is put on the dish by `PhotoWork::install()`, the same steps an upload takes (`MenuImageProcessor`), and a
preview is deleted whatever is decided. `ReviewPhotoNotes` (switch `review_photos`, in the same nightly run) writes one
line on a waiting review's first photo (`reviews.photo_note`, "Check before showing: …" when it needs care), shown to
staff on Reviews and never to a customer; it decides nothing. Suggestions also lists Dishes with no photo, best sellers
first (no assistant in that). A made picture is never put on the menu without a yes, and never over a real photo. A new
thing done with a picture goes through `PhotoWork` and the queue. `AiPhotoSuggestionsTest`.

**The keys have a tab of their own** (owner, 2026-11-24: "Where to setup api. Before i added claude and google api to bill.
How about make all api related in admin separately"). System → Integrations → **API keys** (`/integrations/keys`,
`ApiKeysPage`, `settings.update`): each service's key, model, Test and Use this one (`BillReaderCard part="keys"`, the
same `GET` / `PUT /purchasing/bill-reader` routes; the picked service says In use, since it reads the bills and does
the assistant's work) and the picture model (`ai_image_model`), which left the Assistant tab; Assistant is the switches
only. Purchasing → Settings → 7 · Reading bills keeps what is about bills alone, Bills are made out to, and a line that
links to the tab (`part="names"`). Every "no key yet" message, on screen, from the server and from the bot, says
System → Integrations → API keys. A new outside service's key goes on that tab; never a key box on a domain page.
`BillReaderCard.test.tsx`, `ApiKeysPage.test.tsx`.

**The Menu page says the assistant is there** (owner, 2026-12-12: "why its not there in menu item page"; the suggestions
live under System → Integrations and, with no key or a switch off, every assistant button is not drawn, so Menu showed
nothing). `components/ai/MenuAssistantBar.tsx`, for someone with `menu.manage`: `MenuSuggestionsButton` in the page
header (Suggestions with the `ai_menu` count from `useInbox`, opens `/integrations/suggestions?only=menu`, which lists the `menu_` kinds alone with Show everything, owner 2026-12-12: "when i click it open and look everything"; shown while there is a
key and the master switch is on) and `MenuAssistantNote`, one line under the header only when something is off (no key →
Add a key, `/integrations/keys`; master, Draft Dhivehi or menu suggestions off → `/integrations/assistant`; without
`settings.update`, "Ask the owner"), read from `useAiStatus()`. A domain page whose assistant tools live elsewhere links
to them the same way; never a second switch or key box there. `MenuAssistantBar.test.tsx`.

## TV signage: what reaches a running screen

TV audit, 2026-11-26 (owner: "Can u audit tv signage"). A board (`apps/online-order-web/src/pages/SignagePage.tsx`,
`/order/tv`) asks `GET /api/signage/{screen}` every `refresh_seconds` and swaps its slides, on a slide boundary, only
when `playlist_version` differs from the one it holds; with the same version it takes the live fields alone
(`mergeLiveFields`: mode, ticker, look), never the slides. So **`playlist_version` follows what is playing**, not what
was last saved: `SignageResolver::resolveFresh()` hashes the saved version with the source, the mode and the slides.
A prayer break, a scheduled closure, a campaign's hours and a slide's own dates all start by the clock with nothing
saved, and none of them reached a TV that was already on. A new thing that changes the slides by the clock needs
nothing more; never hand a board the bare `SignageCache::version()`. The answer is cached 30 seconds, but **the clock
in it is not**: `resolve()` writes `server_time`, `current_time` and `today` after the cache, since the board sets its
clock from `server_time`. **The board keeps the shop's time whatever zone the TV is set to**:
`zoneShiftFromServerTime()` reads the offset on `server_time` and `wallNow` (the shop's wall clock) is what the sleep
hours, the day parts, the clock and the ticker's schedules read (`SignageBanner` `zoneShiftMs`; `formatPrayerClock()`
prints the hour the server wrote); countdowns and use-by times keep the true `nowMs`. A new thing read as an hour or
a weekday on the board takes `wallNow`, never `new Date(nowMs)`. The Bestsellers slide is what was paid for, in
pieces (`ItemSales::soldSubquery()`, the reports' own rule), never a dish that has not sold, is kept out of best
sellers or is not on sale yet. The heartbeat is open to anyone, so at most `SignageDeviceController::MAX_WAITING` (20)
screens wait to be paired, one never seen for a week is forgotten by `signage:check-devices`, and TV status has
Remove for any TV (`DELETE /admin/signage/devices/{device}`, audited). A TV that goes quiet while the shop is closed
(`OpeningHoursService::isOpenNow()`) is not reported until the shop is open and it is still off. `SignageAuditTest`.

## Admin: what loads, what polls, what a phone shows first

Admin audit, 2026-12-11 (owner: "audit admin layout and everything… better performance and layout for mobile and
desktop" → "Go"). **The first script is small and stays small**: `App.tsx` reads who may open a hub, and the addresses
it answers on, from `pages/hubAccess.ts` (plain data, never a page or component import); it used to read them from
`LabelsHub.tsx` and `PurchasingPage.tsx`, which put the whole Labels section and Purchasing's settings in every visit's
first download (846 KB, now 190 KB). A new hub's permissions that `App.tsx` needs go into `hubAccess.ts`, with a test
that holds them to the hub's tabs as `LabelsHub.routes.test.ts` does. React, the router and react-query are the `vendor`
file, picked by path in `vite.config.ts` (the name list missed `react-dom/client`). **A timer rests while the tab is
hidden**: `utils/whileVisible.ts` `everyWhileVisible(run, ms)` skips ticks while hidden and makes up one on return;
every page poll uses it (react-query's `refetchInterval` already rests), never a bare `setInterval` that asks the
server. `useInbox` is one fetch and one timer however many screens show it. **A section far down a long page asks when
it comes near**: `hooks/useSeen.ts` (true from the start where there is no IntersectionObserver, so tests and old
browsers load everything); the dashboard's spend and restock read and All time use it, and its open orders are asked
every 20 s. The poster designs open on the first category once there are more than 24 (`OPEN_ON_ALL_UP_TO` in
`ThemePicker.tsx`); All and search still show every one. **On a phone the first screen is the page's work**: a
`PageHeader` title that only repeats the top bar (`repeatsTopBar()`: the menu page's own name, or the menu page itself)
is kept for screen readers and not drawn below 768px, while a title that says more (a shop's name) stays; this replaces
the 2026-09-17 "the title stays" for those titles only. The red health banner is one line until tapped
(`.health-banner`), Business details' note is one line until tapped and its save bar is not drawn with nothing to save,
Help folds each page's guides under its name, and the Go-live checklist opens one section at a time. Notifications →
Messages starts with its groups folded at every width once there are more than 40 messages (`FOLD_FROM`). The top bar's
order sound button is a speaker (`Volume2` / `VolumeX`), never a second bell. **A filter row in a table head is `<td>`
cells with `data-label`, class `sf-filter-row`, behind a `sf-cards-toggle` Filters button** (as `SortFilterHead` does
and Inventory's stock table now does): as `<th>` cells `tableCards.ts` took them for the headings, so every card read
"Filter by SKU" for SKU. **A list that does not poll has Refresh** (owner, 2026-12-12, of Purchasing → Purchase lines: "Will it refresh automatically or can u add manual refresh button"): `purchase-lines-refresh` asks again for the same window and keeps the list on screen meanwhile (the skeleton is for a new window only). **Every page has Refresh** (same day: "Can u check other pages too"; about 130 page files load once in an effect, each its own way): the top bar's round arrows (`refresh-page` in `AppShell`, in the section sheet on a phone, `admin-sheet-refresh`) call `refreshData()` of the app update context, the same thing as My Account → Reload data: the query cache is cleared and the page remounts, so every load it does on opening runs again. A page with changes not saved says so through a `beforeunload` listener that calls `preventDefault()`, which Refresh fires first and then asks before going on; a new form that guards unsaved work that way is covered, so never a per-page Refresh for a list that Refresh already reloads, unless it must keep its filters on screen as Purchase lines does. `AppShell.test.tsx`, `whileVisible.test.ts`, `useInbox.test.tsx`, `repeatsTopBar.test.ts`.

## Help: short guides inside the admin

Owner, 2026-11-10 ("there are lots of different features that I don't know how to use"). Team →
Help (`/help`, `HelpPage.tsx`, no permission of its own) lists short "How do I…" guides from
`apps/admin-dashboard/src/help/guides.ts`: a title as the reader would say it, a few steps in the
screen's own words, Good to know, and a button that opens the screen. Each guide belongs to one
menu page (`page`, a `to` from `navConfig.ts`) and shows only to someone who may open that page.
The "?" in the top bar (`HelpButton` in `AppShell`) opens `/help?page=<the page you are on>`, with
that page's guides first; `?guide=<id>` opens one. **A change to a screen changes its guide in the
same commit**, and a new page gets a guide or a line in `PAGES_WITHOUT_GUIDE` (`guides.test.ts`
fails otherwise, and when a page on that list gains a guide). Every menu page has at least one
guide since 2026-11-10 (62 in all); only Help itself is on that list. Guides are written from the screen:
check the button and field names before writing them, no long dashes. Not a manual: one task per
guide; a concept that needs explaining belongs on the screen itself. The offer form picks an item
or category by name (`ItemSearch`, a category select; the server names each target,
`PromotionController::nameTargets`), never by ID.

## Needs attention

iruali import plan, feature 14 (2026-10-18). One list of what wants a person today:
`App\Domains\System\AdminInbox` rows (refunds to approve or pay out, complaints not answered,
red after a day, bank lines to match, reviews, dish questions, customer order messages, online
orders paid and not started for 10 minutes, failed jobs, label rolls low, packed stock near its
use-by), each with a label, count, link, level and **the permission of the page it links to**,
so nobody sees a row they cannot open. A row that throws is logged and skipped; a domain adds one
with `AdminInbox::register()`. `GET /api/admin/inbox` (any staff sign-in, allowlisted in
`StaffRouteAuthCoverageTest`; the rows do the checking). Admin: System → Needs attention
(`NeedsAttentionPage`), the inbox button with its count beside the bell (`InboxButton` in
`AppShell`), and the top rows on the dashboard (`DashboardInbox`), all through `useInbox`
(every minute); empty, it says "Nothing waiting. Good job." Telegram: 🧰 More → 📋 Needs
attention and `/attention` on the owner bot (`TelegramOwnerTools::needsAttention`). A new kind of
work waiting for staff becomes a row here, not a page of its own.

## Code audit fixes (PR #132, 2026-10-19)

A tracking link (`POST /api/orders/track/{token}/pay`, `OrderTrackingController::payByToken`)
pays only an online order still waiting for payment (`payment_pending`, online pickup,
delivery or dine-in, not paid); a till ticket is refused before any BML session opens.
The public tracking reply leaves out the delivery name, phone and street unless the
signed-in owner asks. `POST /api/auth/customer/check-phone` still says whether a number
has an account: guest checkout and the code request refuse such numbers anyway, so
hiding it in one place only adds a step. A customer can ask to be erased
(`customer_erasure_requests`); the owners are texted once per request (row
`owner_erasure_request`), Needs attention shows it (`erasure_requests`, `settings.manage`,
red after 7 days) and Customers → Asked to be erased (`?erasure=1`) lists them. BML
webhooks without a valid signature are refused outside the test harness, so
`BML_WEBHOOK_SECRET` is a fail in `app:ready` on production and a warning elsewhere.
`CodeAuditFindingsTest`.

## Errors are counted here, Sentry or not

iruali import plan, feature 17 (2026-10-17). Every reported exception except the everyday
ones (validation, 404, sign-in, throttled) is counted by kind and day in `error_events`
(`App\Domains\System\ErrorTracker::record`, called from the report hook in
`bootstrap/app.php`; it never throws). An error in the money code (BML, gift cards, the
wallet, refunds) tells the owner at once, once an hour per kind (row `owner_payment_error`),
`errors:digest` at 07:50 sends yesterday's list (row `owner_error_digest`) and forgets rows
older than 30 days, and System → Health shows the last 24 hours. Sentry still gets every
exception when its DSN is set.

## Is the site ready (app:ready) and the restore drill

iruali import plan, feature 15 (2026-10-17). `App\Domains\System\ReadyChecks` is one list,
each check pass / warn / fail / skip with a one-line fix: the live checks from
`SystemHealthService` plus debug mode, mail, BML keys and callbacks, SMS keys and recent
sends, the last `backup:run` (26 h), the last restore drill and, off production, the TEST
Redis separation above. `php artisan app:ready` prints it (exit 1 on a fail) and System →
Health shows it as System status (`ready` on the detailed health; shown, not added to the page's overall status).
`backup:restore-drill` (monthly, 1st, 04:10; `RestoreDrill`) restores the newest backup into
`BACKUP_DRILL_DATABASE`, compares key tables with live, empties it again, keeps the result in
the site setting `system_restore_drill_last` and tells the owner (`owner_restore_drill`).
A new thing the site needs to run unattended becomes a check here, not a page of its own.
Setup: `docs/DEPLOY_COMMAND.md`.

## Fingerprint clock (ZKTeco ADMS)

Owner, 2026-10-19: a ZKTeco P160/ID (fingerprint, palm, card). The clock pushes over plain
HTTP to `/iclock/cdata` and `/iclock/getrequest` (`ClockMachinePushController`, registered in
`bootstrap/app.php` outside the web group: no session, no CSRF), known by its serial alone: an
unknown serial waits in `clock_devices` (at most ten) until Admin → Time Clock → Clock machine
allows it, and a refused clock keeps its punches. `App\Domains\Shifts\ClockMachine\ClockMachine`
keeps every punch once (`clock_device_punches`, unique per clock, number and time) and turns it
into the till's `time_punches`: no open punch clocks in, an open one clocks out, a second scan
within two minutes is ignored, an open punch older than 16 hours is closed at no hours with a
note, punches from before the clock was allowed stay history; the clock's in / out keys are not
trusted. A staff member's number on the clock is `users.clock_user_no` ("007" is "7"); numbers
nobody has wait, show under Numbers nobody has and in Needs attention (`clock_machine`), and go
on the time clock when given. The clock keeps Maldives time (`TimeZone=5`). The HTTPS redirect
is the root `.htaccess`'s, which lets `/iclock/` through; cPanel's Force HTTPS Redirect
and Cloudflare's Always Use HTTPS stay off, as neither can leave a path out
(`docs/OWNER_CHECKLIST.md` § 7c). `ClockMachineTest`,
`ClockMachinePanel.test.tsx`.

## Website visitors

Owner, 2026-10-24 ("Add maximum detail u can get"). Every website page (the beacon at the end of
`layout.blade.php`) and every order app page (`PageViewTracker`, inside the router) sends
`POST /api/visits/beacon` with the page, referrer, `utm_*` / `s`, screen width, language, a
"been before" mark (`localStorage['bg_seen']`) and a tab tag (`sessionStorage['bg_sid']`), and a
`type: leave` beacon with the seconds on screen. `SiteVisitCounter::record()` still bumps the daily
totals (`site_visits_daily`, the Dashboard card) and keeps the view in `site_visit_events` with the
device, browser and system (`UserAgentInfo`), the country (`CF-IPCountry`, so unknown off Cloudflare)
and a visitor hash that changes daily; **no IP address, no user agent, no cookie, no query string**,
and a secret in an address (`/order/track/{token}`) is kept as `:token` (`VisitPath::clean`). Admin
→ Analyze → Website visitors (`VisitorsPage`, `reports.view`, `GET /api/admin/site-analytics`,
`SiteAnalytics`) shows totals against the period before, live now, the daily trend, busiest hours,
the way to an order (`SiteAnalytics::FUNNEL`, by page reached), pages, entry and exit pages, sources,
campaigns, devices, browsers, systems, countries, languages, screens and the latest views; "Don't
count this device" there sets `localStorage['bg_no_track']`, which both beacons honour.
The detail is **kept for ever** (owner, 2026-10-24: "3. When data is large add manual del or auto
del settings in the admin"): the page's Stored visit details card shows the rows, the oldest day and
the size (`VisitRetention::storage()`, `large` past 2 million views), and with `settings.update` sets
Delete automatically (`visits_detail_keep_days`: never, 3, 6, 12 or 24 months, `PUT
/api/admin/site-analytics/retention`, applied nightly by `visits:prune`) or deletes everything before
a date after a confirm (`POST /api/admin/site-analytics/delete`); both are audited, and the daily
totals are never touched. The privacy pages (website,
its Dhivehi draft, the order app's) say what is recorded. A new public page needs nothing; a new
step towards an order goes into `FUNNEL` and a friendly page name into `pageName()`. `SiteAnalyticsTest`,
`VisitorsPage.test.tsx`.

## The dashboard

Owner, 2026-10-25 ("Can u enhance layout and all related to dash board"). Monitor → Dashboard
(`DashboardPage.tsx`) reads top to bottom: Needs attention; **Today so far** (sales, orders,
net profit, refunds and discounts, with the same day last week beside them, and a row of smaller
figures); **Right now** (only on today: open orders from the till's own Active orders,
`fetchOrders({ active_only: true })` and its `meta.total`, never a status list or the page size;
online not started; ready to collect; deliveries out; shifts open from `GET /admin/pos/overview`,
every till, never `/shifts/current`, which is the signed-in person's own; clocked in), the no-shift
warning only when no till is open; **Worth a look**, cards only when they hold something (stock,
price rises, owed to suppliers, waiting to print, texts that failed, owed on credit); open orders
and what just changed; the day's sales by type, by payment method and best sellers; stock and
buying; the till; All time (`SiteStatsSection`); and system health, open only when something is
wrong. Words follow the till: `typeWord()`, `methodWord()`, `statusWord()` (in progress is
Cooking). Sales count every paid order (§ A paid order is a sale at any stage), so never call them
"completed". `DashboardPage.test.tsx`. **Sales over time** (owner, 2026-10-27, after Loyverse's sales
summary: "more advanced graphics and features and animations"; `components/dashboard/SalesInsights.tsx`,
`reports.view`, `GET /api/reports/sales-trend`, `App\Domains\Reporting\Services\SalesTrend`) sits after
Worth a look: one row of filters (presets, ‹ › that step by the period's length or by a calendar month,
two dates, time of day, staff, order type) scopes eight tiles against the period just before of the same
length (count-up, sparkline, tap to chart it), the picked figure by hour (up to 7 days), day, week or
month as an area or columns with the period before as a grey line, crosshair and keyboard, a weekday ×
hour grid, order type, payment, staff and best sellers (each size apart), and the table with Export (CSV
in the browser). Net is sales less refunds and GST; refunds count on the day approved; gift card sales
are left out. Read at hour grain in one query and rolled up in PHP. Animations are CSS (`.si-*` in
`index.css`) and stop under reduced motion. The day's breakdown shows only to someone without
`reports.view`. `SalesTrendTest`, `SalesInsights.test.tsx`. **Items Sold** (owner, 2026-10-27: "all the items sold by a
specific date and specific time of period, with or without category"): Reports → Sales → Items Sold
(`pages/ReportsPage/ItemsSoldReport.tsx`, `GET /api/reports/items-sold`, `App\Domains\Reporting\Services\ItemsSold`,
`reports.view`): dates, then the same hours on each day (`time_from` / `time_to`, HH:MM, a range past
midnight takes both sides), a category with its sub-categories, staff and order type; every item, each
size apart, grouped by category with subtotals or one list, search, sort, Export. The picks live in the
address (`from`, `to`, `time_from`, `time_to`, `category`, `staff`, `type`), so the dashboard's Best
sellers links there with the same period. A phone gets a compact list (`.is-list`), a tablet up the
table. `ItemsSoldTest`, `ItemsSoldReport.test.tsx`. A tap on an item's name opens its own page (owner, 2026-10-27: "When i
select an item, which time this item is bought in a graph and different forms and different times, dates,
months"; `ItemSalesView.tsx`, `GET /api/reports/items-sold/{item}`, `ItemSales`, `item` and `size` in the
address): sold, sales, orders and a day on average against the period before; over time by hour, day,
week or month (the dashboard's `TrendChart`); by hour of the day and by day of the week (`ColumnChart`);
the weekday × hour grid (`HeatGrid`, both in `components/charts/`); and by size, order type and staff;
every size or one, count or money, its own period chips. `ItemSalesTest`, `ItemSalesView.test.tsx`.

**A dish's sales on its own pop-up and on the menu list** (owner, 2026-11-24: "a brief summary of the item in admin each item
details. Like total sold" → "Build both"). `ItemSalesStrip` sits on top of `MenuItemEditorModal` for a saved dish: sold and sales
for the last 30 days and all time, last sold, up or down on the 30 days before, each size apart, then reviews, questions to answer
and people waiting, and See full sales (the item's page above, `item` in the address). `GET /api/reports/items-sold/{item}/brief`
(`ItemSales::brief()`, `reports.view`, built on the report's own `base()` so the two agree; asked after the pop-up opens, left out
when it fails). The admin items list carries `sold_30d` (`ItemSales::soldByItem()`, one query a page) and sorts by `sold_desc` /
`sold` (`soldSubquery()`), both only for someone with `reports.view`; `MenuItemTable` shows the Sold (30 days) column, its two
sort choices and a line on the phone's card whenever the figure came, and the edit-in-table grid has it as a read-only column
(`sold_30d`, off by default). Never to the till or a customer, and no profit here: not every dish has a recipe cost.
`ItemSalesTest`, `ItemSalesStrip.test.tsx`, `MenuItemTable.sort.test.tsx`.

**A dish's sizes are cards** (owner, 2026-11-25: on a phone the sizes table in the item pop-up fell apart into loose boxes, a
tick with no name and a bare red cross). `VariantsEditor` in `MenuItemEditorModal.tsx` draws one card a size at every width
(`.mie-vars`, `.mie-var` in `index.css`, no table): the name with the two order arrows (32px), then Price, Cost, SKU and Uses of
the recipe, each under its own name, In stock and Alert at only while Count stock is on, and a foot with On sale and Count stock
as `Switch` and Remove as `danger-outline`; a size not on sale is drawn with a dashed edge. A new value on a size is a named
box in `.mie-var-grid`, never a bare column. `MenuItemEditorModal.variantOrder.test.tsx`.

## Ticket times

Owner, 2026-11-07 ("Will the site record time for each ticket and can admin view that?" → "Both").
Every order keeps its own stamps (`created_at`, `held_at`, `fired_at`, `kitchen_started_at`,
`kitchen_done_at` / `ready_at`, `paid_at`, `driver_assigned_at`, `picked_up_at`, `delivered_at`,
`completed_at`, `cancelled_at`); `OrderObserver` stamps cooking, ready, cancelled and, since this
change, completed on every path. `App\Domains\Orders\Support\OrderTimeline::for()` turns them into
the steps in the order they happened with the minutes between ("Rung up" or "Placed online", Sent to
kitchen, Cooking started, Ready, Paid, Collected / Completed / Delivered…), carried as `timeline` on
the staff order detail (`GET /api/orders/{id}`) and drawn by `TicketTimeline` in the Orders panel.
Reports → Operations → **Ticket times** (`TicketTimesReport.tsx`, `GET /api/reports/ticket-times`,
`reports.view`, `App\Domains\Reporting\Services\TicketTimes`) measures five stages from the same
`OrderTimeline::stamps()`: rung up → kitchen, cooking, ready → collected, waiting to pay (till tickets
only) and the whole ticket; typical (median), average, slow (one in ten slower) and longest, by hour,
day, order type and cashier, and the 15 slowest tickets opening their order (`/orders?order=`). A
stage over `TicketTimes::MAX_MINUTES` (12 h) is a ticket closed long after and is left out and
counted. A new stamp on an order goes into `OrderTimeline` (and `stamps()` if a stage reads it).
`TicketTimesTest`, `TicketTimeline.test.tsx`, `TicketTimesReport.test.tsx`.

## A customer is added from Admin too

Owner, 2026-12-11 ("How to add a customer in admin and set credit limit to him" → "I need it from admin also"). Customers →
**+ Add customer** (`AddCustomerModal.tsx`, shown with `customers.create`): phone, name and, for someone with
`customers.credit.manage`, an optional Credit limit (MVR) with its payment terms. It adds nothing on the server: the customer
is made by the till's own `POST /customers/quick` and the limit approved by the Credit section's own
`PATCH /admin/customers/{id}/credit` (`approve`), then the customer's 360 opens. A number already on file is opened and its
credit never changed from this form; a limit the server refuses (above the maximum) leaves the customer added and says so.
Never a second way to make a customer or approve credit. `AddCustomerModal.test.tsx`.

**A customer with no phone** (owner, same day: "Can we add customer without mobile number ?" → "Yes. Build."). The form's No
phone number switch sends `no_phone: true` with a name (required) to the same `POST /customers/quick`; the till's own quick
add still asks for a number. `customers.phone` stays not null and unique: such a customer keeps the stand-in
"No phone (<id>)" there (`App\Domains\Customers\Support\NoPhone`: `PREFIX`, `is()`, `create()`), which reads as what it
is on every list and is found by name. **`Customer::reachablePhone()` is null for them, and a new place that texts, bills
or normalises a customer's number asks it, never `phone`** (`MaldivesPhone::normalize()` throws on the stand-in): the
refund and complaint contact, the pay link, bill and receipt fallbacks, an invoice's recipient, the manual credit
reminder. `SmsService::send()` never calls the provider for a stand-in: the log says `NO_PHONE_NOTE` and an email copy
still goes; campaigns leave them out (`BulkSmsService::audienceQuery`) and a direct text from their card is refused in
words. The till starts its number boxes empty for them (`utils/textablePhone.ts`). Credit and the wallet work as for
anyone; they cannot sign in to the order app, which needs a phone for every order, until Change Phone Number puts a real
one on. **Email in the phone's place** (owner, same day: "Can use email instead" → "Go"): the form's Email (optional) box
goes with either kind of customer (`email` on `POST /customers/quick`, kept only for a customer that call makes, one
customer to an email), and `SmsEmailCopier::recipient()` finds a no-phone customer by their stand-in, so every message
with an email copy reaches them by email whether or not the sender named the customer. The order app still needs a
phone. `CustomerWithoutPhoneTest`, `textablePhone.test.ts`.

## Finding an order by its day and amount

Owner, 2026-11-28 (a customer asked for a bill from another day, with no name or number on the order: "there is no
search button, and I don't see older day orders"). Monitor → Orders hid its whole filter row on a computer: the fold
(`details.mobile-filters`) was closed and its summary is hidden from 768px, so nothing showed; it is now open whenever
the page is not the phone layout (`open={!isMobile || filtersOpen}`), and a new page using that fold does the same. The
search box sent `search` while `GET /api/orders` read `q` alone, so it found nothing: the admin sends `q` and the
server takes either. The row gained the days (Today, Yesterday, Last 7 days, All, and From / To, sent as `date_from` /
`date_to`; All is the start, every day) and Amount (`amount`: "419" is 419.00 to 419.99, "419.50" exactly; anything
that is not an amount filters nothing). The order's pop-up hid Copy link and Send receipt SMS whenever the order had no
customer's phone, which is exactly the order this is for: the block now shows on every order not cancelled, with
Download PDF (the receipt page's PDF, its window opened inside the tap), Copy invoice / receipt link, and a number box
(`order-receipt-phone`: the customer's unless one is typed) that Send receipt SMS goes to. The list never had a Next
(same day: "only 100 seen, no next"): `GET /api/orders` answers with Laravel's paginator, whose `last_page` and `total`
sit beside `data`, while every screen read `meta`; `fetchOrders()` now builds `meta` from them, which also puts the
dashboard's open-orders count right past one page, and the page says "640 orders · page 2 of 7". From 768px the filter
row is a wrapping row again (`.mobile-filters-body` lost its `display: flex` to a `revert-layer`). A held ticket's
Resume is inside View only (owner, 2026-11-29: "whats the use of resume?"; on the list it sat beside View and only
turned Held to Pending, with no payment and nothing sent to the kitchen); never put a status change on the list's rows. `ReceiptsAllTillsTest`, `OrdersPage.test.tsx`.

## Date presets end with All

Owner, 2026-11-08 ("today, yesterday, … all"). Every row of date chips (Repayments, Check payments,
the dashboard's Sales over time, Items Sold and an item's page, Ticket times, the Reports page's
quick ranges) ends with **All**: from the first day on record to today. The first day comes with the
reply (`first_day`, `App\Support\FirstDay::orders()` / `creditRepayments()`; Check payments uses
its start date; the Reports page asks `GET /api/reports/first-day`, `reports.view`). A range check
measures through `FirstDay::clamp()` and `tooLong()`, so a range from the first day on is everything
there is and is never refused for its length. A new row of date chips gets All the same way.
`AllDatesPresetTest`.

## Live order streams: the cursor is in the app's timezone

Owner, 2026-10-29: Admin → Orders "flicks, content appears and dissapears quickly". The
`/stream/orders` and `/stream/kds` cursor (`timestamp_ms.id`, `OrderStreamProvider::parseCursor`)
was read back as UTC while `updated_at` is stored in Maldives time, so every one-second poll
matched the last five hours of orders again, the page reloaded every second, the server fell
behind and each timed-out reload emptied the list. The cursor is turned to `config('app.timezone')`
before it is compared (`OrderStreamCursorTest`). The Orders page reloads once per burst of events
(800 ms) and keeps its list when a refresh fails. A new stream cursor is compared in the app's
timezone too.

## Audit fixes, 2026-12-03

Owner: "Can u audit important areas" then "Fix all". **PHP 8.4 or newer**: `composer.json` said `^8.2` while the lock
held packages that need 8.4.1, which is how the owner was told 8.2; it now says `^8.4`. Updating packages on a machine
with an older PHP: `composer config platform.php 8.4.1`, update, unset it, `composer update --lock`, so nothing is
resolved for the local PHP. **One order a bill**: `PurchaseController::createManual()` claims the bill
(`Cache::lock('purchase-bill-used:{id}')`) and refuses one already used with a 422 on `bill_id`; the bill used to be
marked only after its order was made, so two taps in one moment made two orders. **A list reads a switch once**:
`PayFirst::waiting($order, $on)` takes the switch from the caller, since the till's open tickets list read it from the
database once a ticket on every poll (`PollingQueryCountTest`); a new per-row flag on a polled list reads its setting
before the loop. **More time for a slow call** is `App\Support\TimeLimit::allow()`, never a bare `set_time_limit()`:
the limit is for the whole process, and one test that reached it stopped a single-process run of the suite part way.
The bot's bill approval takes the GST rate from `GstSettingsService::defaultTaxRateBp()`. What the host must keep when
the server changes is `docs/OWNER_CHECKLIST.md` § 7h. Left for after the server move: the JavaScript packages
(`npm audit fix` rewrites about 160 versions across the four apps and needs every bundle rebuilt and tested).

## Queue worker vs synchronous SMS

The queue worker (`php artisan queue:work redis`) is only needed for async listeners
(loyalty, inventory, outgoing webhooks, campaign SMS). Payment/order SMS send
synchronously.

## Scheduled tasks: a lock outlives a killed run by minutes, not a day

A `schedule:run` that dies mid-task (the deploy's composer and database backup
steps are when the host kills processes) never releases the task's
`withoutOverlapping()` lock, and Laravel's default lock lasts 24 hours: the task is
then skipped silently on every tick for a day. On 2026-10-12 the admin said
"Scheduler stopped" minutes after a production deploy for a scheduler that was
running; its heartbeat task sat behind such a lock. `App\Support\ScheduleLock::apply()`
at the end of `routes/console.php` gives every lock still at the default an expiry by
cadence (5 min for every-minute tasks, up to 3 h for daily ones), `ScheduleLockTest`
holds every task to it, and the two heartbeats (`scheduler:heartbeat`,
`QueueWorkerHeartbeatJob`) take no lock at all. A task that honestly runs longer than
its window passes its own expiry to `withoutOverlapping(N)`, which `apply()` keeps.
`php artisan schedule:clear-cache` releases a stuck lock by hand
(`docs/DEPLOY_COMMAND.md` § Scheduled tasks and the queue worker).
