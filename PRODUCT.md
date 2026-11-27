# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React + Vite + TypeScript + Tailwind CSS v4 deployed on Cloudflare Pages, paired with Cloudflare Pages Functions (`functions/api/*` serving `/api/*`) as a same-origin proxy to `https://rebirth-maple.com/api/*` (required because cross-origin browser requests receive HTTP 403), Cloudflare KV (`MARKET_CACHE`) for dictionary/category caching on `*.pages.dev`, a Cloudflare Cron Worker for periodic watchlist snapshots, and Supabase (PostgreSQL) for persisting watchlist items and price snapshots (accessed exclusively server-side via `SUPABASE_SERVICE_ROLE_KEY`).

## Users

- **Primary users:** The creator and a small circle of MapleStory Worlds (玩樂宇宙：楓之谷 / Rebirth Maple) players checking item prices (in *mesos*, the in-game currency), hunting for underpriced listings, and monitoring target equipment options.
- **Operating context:** Open alongside or between game sessions on desktop and mobile browsers, scanning multiple items quickly to spot the lowest listed price (`PRICE_ASC`) and inspect 7/30/90-day historical trends.

## Product Purpose

Provide a synchronized, low-friction market companion for `https://rebirth-maple.com/zh-tw/market` that mirrors official query capabilities while elevating **price-ascending comparison**, **lowest-price discovery**, and **persistent watchlist tracking** in Supabase.

Success in v1 means:
1. Searching any Traditional Chinese or Korean item name with full official category and 67-code 5-digit equipment option parity (`option`) plus 2–3 character `extra[...]` attribute drilldowns.
2. Immediately seeing the lowest active listing price (`PRICE_ASC` on item drilldown; client-side lowest-price sorting across loaded grouped search results).
3. Tracking selected items (and specific option combinations) in Supabase via scheduled Cloudflare Cron Worker snapshots, with target-price threshold badges and 7/30/90-day trend charts.

## Positioning

Unlike the official marketplace UI (which opens individual item modals one by one, hides price-sorted cross-item comparison, and does not save personal price alerts or custom intraday snapshot history), this companion puts **lowest-price sorting (`PRICE_ASC`)** and **persistent watchlist history in Supabase** at the center of the workflow.

## Operating Context

- **No login required for browsing:** All market queries, option breakdowns, and historical charts work immediately without Rebirth Maple account authentication.
- **Cross-origin & hotlink constraints (verified via REA):**
  - `https://rebirth-maple.com/api/*` returns HTTP 403 when called with an external browser `Origin` header, so all upstream API fetches must run server-side via Cloudflare Pages Functions or Workers without forwarding browser `Origin`.
  - `https://rebirth-maple.com/images/items/*` returns HTTP 403 when sent with an external `Referer` header, but returns HTTP 200 directly when loaded with `referrerPolicy="no-referrer"`.
- **Upstream naming contract (verified via REA):** Upstream `itemName` queries and responses use Korean names; Traditional Chinese (`zhTw`) search and rendering rely on cached `/gameinfo/name-locale.json` and `/assets/gameinfo-items-*.json` dictionaries.

## Capabilities and Constraints

- **Official query parity (v1):** Full category tree (`EQUIPMENT`, `CONSUME`, `ETC`, `CASH` and subtypes), Chinese/Korean keyword search, cursor pagination, and all 67 official 5-digit `option` filter parameters (`REQUIRE`, `BASIC`, `ENHANCE`, `POTENTIAL`) plus `extra[...]` attribute filtering and client-side post-filtering.
- **Sorting:** Server-side `PRICE_ASC` (price low-to-high) as the primary default on seller listings (`/itemOption`), plus client-side sorting across loaded `/grouped` search results (`minPrice ASC/DESC`, `onSaleCount DESC`, `latestCreatedAt DESC`).
- **Historical persistence:** Scheduled Cloudflare Cron Worker polling (`watchlist_items`, capped within Cloudflare Workers Free 50-subrequest limit) writing deduplicated intraday snapshots to Supabase `price_snapshots` (30-day retention), paired with upstream `/stats/timeseries` for 7/30/90-day daily history.
- **Rate & quota discipline:** Respect upstream Cloudflare rate limits and Supabase free-tier storage/egress limits via edge/KV caching, maintenance-status checks before polling, and keeping `/api/market/*` as a pure read-only proxy.
- **Upstream read-only:** Strictly read-only observation; no automated purchasing, account login, or bypassing of anti-bot challenges.

## Evidence on Hand

- Live endpoint verification and frontend bundle extraction performed via REA (Reverse Engineer Anything) on `https://rebirth-maple.com/zh-tw/market` (covering `/api/marketplace/status`, `/api/marketplace/categories`, `/api/marketplace/items/grouped`, `/api/marketplace/items/grouped/options`, `/api/marketplace/items/itemOption`, `/api/marketplace/items/stats/timeseries`, `/gameinfo/name-locale.json`, `/assets/gameinfo-items-DFB6Qaax.json`, and item icon `no-referrer` verification).
- No source code exists in `/home/ivan/PUMS` yet (greenfield v1 specification phase).

## Product Principles

1. **Lowest price first:** Every search and item drilldown leads with the lowest available price and clear unit/total pricing.
2. **Official query fidelity:** Filter semantics (`itemCategory`, `itemMainType`, `itemSubType`, 5-digit `option`, `extra[...]`) map 1:1 to official endpoints so results match what players see in-game/on the official web market.
3. **Zero-friction access:** Open directly into search and watchlist viewing without mandatory sign-in walls; gate only shared watchlist mutations with a lightweight write key.
4. **Respect upstream & free-tier budgets:** Cache static dictionaries in KV, avoid N+1 per-row API bursts, deduplicate snapshots atomically, and keep database reads/writes strictly server-side.
