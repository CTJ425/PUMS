---
version: 1
slug: "src-pages-marketpage-tsx"
primary_target: "src/pages/MarketPage.tsx"
related_targets: []
---

# Market Surface Brief

- **Mode:** operate
- **Target:** `src/pages/MarketPage.tsx`
- **Users & Job:** MapleStory Worlds (Rebirth Maple) players scanning market listings to spot the lowest active price (`PRICE_ASC`), filter equipment by exact official 5-digit stats/potentials, and track historical price trends in Supabase.

## Direction contract

THESIS: A precision exchange order-book and price-comparison ledger that puts active lowest prices, watchlist spread benchmarks, and instant bilingual lookup at the front of the screen—refusing the official site's modal-by-modal browse-first layout.

OWN-WORLD: Restrained slate-and-graphite exchange ledger supporting system light/dark (`color-scheme: light dark` and `light-dark()` with media-query fallbacks), 1px hairline seams without drop-shadow clutter, `tabular-nums` monospaced numerical alignment, a single maple-amber primary action accent, semantic green/red spread indicators (under-median vs over-median), and bordered pixel-art item plates.

STORY: On first load, the visitor immediately sees live lowest-price benchmarks on their Watchlist strip and a synchronized bilingual search bar + category tree; searching or filtering yields a sortable market comparison table fed by a single `/grouped` call (no N+1 timeseries burst) where clicking any item opens its option-grouped breakdowns, `PRICE_ASC`-sorted seller listings, and 7/30/90-day Supabase + upstream trend chart.

FIRST VIEWPORT: Top compact command bar (Watchlist badge, API maintenance status pill, theme toggle, bilingual search combobox with `/` shortcut guarded against IME composition); left collapsible category tree + 67-code advanced option filter access; primary main canvas containing the Watchlist Quick-Check strip (with calibrated 7-day min/median/max price-range rail) above the sortable market comparison table (each row showing quarantined pixel plate with `referrerPolicy="no-referrer"`, zh-TW + Korean name, lowest price, max price, active listing count, and latest listed time).

FORM: Precision Exchange Ledger (Candidate #5, raised with `operate-c-emission-line-rail` calibrated price-range rail on watchlist & detail views, `rw-lexicon-shoulder-and-plate` quarantined item plates, and `digital-design-canon-dark-first-developer-console` 1px hairline separation). seed:1227c7b9097e1eab

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
