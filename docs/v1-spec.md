# Rebirth Maple Market Companion — v1 Technical Specification & Execution Plan

> **Project Root:** `/home/ivan/PUMS`  
> **Upstream Target:** `https://rebirth-maple.com/zh-tw/market`  
> **Status:** Revised v1 Spec (incorporating REA verification & 5-agent EGM Review)

---

## 0. Domain Glossary & Process Abbreviations

- **MapleStory Worlds / Rebirth Maple (`玩樂宇宙：楓之谷`):** A MapleStory-based game world whose web marketplace API serves Korean item names and prices in **mesos** (the in-game currency, formatted in Taiwan Traditional Chinese as `億` = $10^8$, `萬` = $10^4$, or exact integer).
- **Market Item Categories:** `EQUIPMENT` (裝備: weapons, armour, accessories), `CONSUME` (消耗: scrolls/卷軸, cubes/方塊, throwing stars, potions), `ETC` (其他: crafting stones/drops), `CASH` (캐시/商城: cosmetic equips & pets), and `EXTENDED` (special market entries mapped via `marketItemId`).
- **Equipment Mechanics:** `upgrade` = remaining scroll slots (可升級次數); `enhance` = star/scroll enhancement count applied (強化次數); `recovery` = item recovery count; `pop` = Fame requirement (名聲值); `watt` / `matt` = Physical / Magic Attack; `POTENTIAL` (`潛在能力`) = bonus randomized lines graded `0` (無), `1` (特殊/Rare), `2` (稀有/Epic), `3` (罕見/Unique).
- **Tooling Terms:** **REA** = *Reverse Engineer Anything* (used to extract & verify the live frontend bundles and API contracts); **EGM** = Multi-perspective specification review (`egm-zoom-out`, `egm-design`, `egm-implementation-readiness`, `egm-codebase-details`, `egm-comprehension`); **Impeccable** & **Modern Web Guidance** = UI design-system and browser-standard compliance guides.

---

## 1. Product Scope & Goals

Build a synchronized market price companion for **玩樂宇宙：楓之谷 (Rebirth Maple)** deployed on **Cloudflare Pages** with **Supabase** historical persistence.

### Core v1 Capabilities
1. **Official Query Parity:** Mirror official search/filter types:
   - Full category tree (`EQUIPMENT`, `CONSUME`, `ETC`, `CASH` and all nested subtypes, merged with the verified local fallback tree for `CASH`)
   - Bilingual search (Traditional Chinese `zhTw` + Korean `ko` item names via cached upstream dictionaries)
   - All **67** official 5-digit `option` filter codes (`REQUIRE`, `BASIC`, `ENHANCE`, `POTENTIAL`, max 5 UI conditions; `20105` expands to 4 API codes)
   - Equipment `itemOption` grouping and exact `extra[...]` attribute filtering + mandatory client-side post-filtering
2. **Lowest-Price-First Discovery (`PRICE_ASC`):**
   - Seller listing drilldowns (`/itemOption`) default to server-side `sort=PRICE_ASC`, where **`listing.price` is already the per-unit price** (confirmed in `Marketplace-B4yHaBO4.js`: total stack cost = `listing.price * listing.quantity`).
   - Grouped search results (`/grouped` has no server-side `sort` param) support client-side sorting across loaded rows (`minPrice ASC` default, `minPrice DESC`, `onSaleCount DESC`, `latestCreatedAt DESC`), with clear pagination scope indication.
3. **Watchlist & Intraday History Persistence (Supabase):**
   - Scheduled **Cloudflare Cron Worker** (every 15 minutes) checks upstream maintenance status, polls up to **20** active `watchlist_items` per run (well under Cloudflare Workers Free's 50-subrequest limit), and writes deduplicated intraday snapshots to Supabase `price_snapshots` (30-day retention).
   - Watchlist cards show latest `minPrice`, target-price threshold badges (`minPrice <= target_price`), and calibrated 7-day min/median/max price-range rails.
   - Item detail view overlays intraday Supabase `price_snapshots` (when tracked) alongside upstream `/stats/timeseries` (`7` / `30` / `90` days) in `TrendChart`.
4. **Zero-Friction Access & Lightweight Write Protection:**
   - Searching, sorting, viewing watchlists, and inspecting charts require **no login**.
   - Mutating watchlist entries (`POST`/`PATCH`/`DELETE /api/watchlist`) requires a shared-circle secret header (`X-Watchlist-Key`), entered once in an inline unlock `<dialog>` and stored in `localStorage`.

### Explicit Non-Goals (Out of Scope for v1)
- Game account login, automated purchasing, or syncing `/api/marketplace/favorites`.
- Official "Recent Trades" / "My Trades" tabs (upstream "Coming Soon").
- Query-time write-through (`?record=1`) on public search endpoints or full-catalog scraping.

---

## 2. System Architecture & Proxy Contract

### 2.1 Why a Proxy & `no-referrer` Are Mandatory (Verified via REA)
- **API CORS `403`:** `https://rebirth-maple.com/api/marketplace/*` returns `HTTP/2 403` when sent an external `Origin` header (e.g. `https://example.pages.dev`), whereas server-side requests without an external `Origin` return `HTTP/2 200`.
- **Image Hotlink `403` vs `no-referrer` `200`:** `https://rebirth-maple.com/images/items/*.png` returns `403` when sent a cross-origin `Referer` header, but returns **`HTTP/2 200`** directly when loaded with `<img referrerPolicy="no-referrer">`! Therefore, v1 loads item icons directly from `rebirth-maple.com` with `referrerPolicy="no-referrer"`, avoiding unnecessary image proxy bandwidth.

```text
Browser (React SPA on *.pages.dev or custom domain)
  │
  ├── <img src="https://rebirth-maple.com/images/items/..." referrerPolicy="no-referrer">
  │
  ├── GET /api/market/* ──────────► CF Pages Function (functions/api/market/[[path]].ts)
  │     (Pure read-only proxy)        ├─ Strict path & query param allowlist (size <= 50)
  │                                   ├─ Strips browser Origin/Referer; sets JSON Accept
  │                                   ├─ Caches valid JSON (`code==="SUCCESS"`) in CF Cache / KV
  │                                   └─ Returns upstream JSON envelope
  │
  ├── GET /api/dict/* ────────────► CF Pages Function (functions/api/dict/[name].ts)
  │                                   ├─ Caches name-locale.json & gameinfo-items in KV (24h)
  │                                   └─ Dynamically resolves hashed gameinfo-items-*.json URL
  │
  └── /api/watchlist* ────────────► CF Pages Function (functions/api/watchlist/*)
        (All Supabase access)         ├─ GET /api/watchlist: reads watchlist + latest snapshots
                                      ├─ GET /api/watchlist/[id]/history: reads 30d snapshots
                                      └─ POST/PATCH/DELETE: constant-time X-Watchlist-Key check

Cloudflare Cron Worker (every 15 min)
  ├─ 1. GET /marketplace/status -> abort if closed===true
  ├─ 2. Bulk SELECT <= 20 active watchlist_items (ordered by last_synced_at ASC NULLS FIRST)
  ├─ 3. Poll GET /marketplace/items/itemOption (PRICE_ASC, size=20) w/ 250ms pacing + backoff
  ├─ 4. Post-filter listings (Xt/Bt) -> compute min_price, max_price, sampled_count, lowest_listing
  └─ 5. Bulk INSERT price_snapshots ON CONFLICT (item_key, bucket_ts) DO NOTHING + update last_synced_at
```

### 2.2 Caching Strategy (`*.pages.dev` vs Custom Domain)
- **Important Cloudflare Constraint:** `caches.default` silently no-ops on `*.pages.dev` and `workers.dev` without a Cloudflare-zoned custom domain.
- **v1 Strategy:**
  - **Dictionaries (`/api/dict/*`) & Categories (`/api/market/categories`):** Cache in **Cloudflare KV (`MARKET_CACHE`)** with 24h TTL (`categories`: 1h TTL), so caching works identically on `*.pages.dev` and custom domains.
  - **Dynamic Market Queries (`/grouped`, `/grouped/options`, `/itemOption`, `/timeseries`):** Set `Cache-Control: public, max-age=15` (300s for `timeseries`) and opportunistically use `caches.default` (which activates automatically if a custom domain is attached).
  - **Cache Poisoning Guard:** Only write to KV or `caches.default` when `res.ok`, `content-type` includes `application/json`, and parsed JSON satisfies `envelope?.code === "SUCCESS"`.

### 2.3 Strict Proxy Allowlist & Dynamic `gameinfo-items` Resolution
- **Allowed Market Paths (`functions/api/market/[[path]].ts`):**
  - `status` → `/marketplace/status`
  - `categories` → `/marketplace/categories`
  - `items/grouped` → `/marketplace/items/grouped`
  - `items/grouped/options` → `/marketplace/items/grouped/options`
  - `items/itemOption` → `/marketplace/items/itemOption`
  - `items/stats/timeseries` → `/marketplace/items/stats/timeseries`
  - **Param Sanitization:** Strip unknown query params; clamp `size` to `1..50` (`1..100` for `grouped/options`); canonicalize param order to prevent cache-busting.
- **Dictionary Endpoints (`functions/api/dict/[name].ts`):**
  - `GET /api/dict/name-locale` → streams `https://rebirth-maple.com/gameinfo/name-locale.json` (KV TTL 24h).
  - `GET /api/dict/items` → resolves current `gameinfo-items-*.json` by:
    1. Checking KV key `dict:items:url` (TTL 6h).
    2. On miss: fetching `https://rebirth-maple.com/zh-tw/market` HTML → extracting `assets/_virtual_gameinfo-items-url-[A-Za-z0-9_-]+\.js` (or `gameinfo-items-[A-Za-z0-9_-]+\.json` directly from `<link rel="modulepreload">` / script text via regex), then fetching the JSON and validating `Array.isArray(data.items)`.
    3. On discovery failure: falling back to `env.GAMEINFO_ITEMS_PATH` or last-known-good KV payload.

---

## 3. Official Upstream API & Filter Contract (REA-Verified)

### 3.1 Verified Response Envelopes & Payloads

1. **`GET /api/marketplace/status`**
   ```json
   { "code": "SUCCESS", "message": "Success", "data": { "closed": false, "reopenAt": null } }
   ```
2. **`GET /api/marketplace/categories`**
   - Upstream omits `CASH` (and some `CASH_Equipment_*` children); frontend merges upstream tree with the verified static category fallback (`EQUIPMENT`, `CONSUME`, `ETC`, `CASH`) and `topCategoryOrder` (`EQUIPMENT -> CONSUME -> ETC -> CASH`).
   - Leaf nodes map to query params: `itemCategory` (`apiCategory`), `itemMainType` (`apiMainType` or parent value, e.g. `Helmet`/`Gloves`/`Shoes`/`Cape` send `apiMainType: "ACCESSORY"`, `Shield`/`Blade`/`MagicArrow` send `apiMainType: "SHIELD"`), and `itemSubType`.
   - Selecting top-level `EQUIPMENT` alone (`depth === 1`) disables `/grouped` queries and prompts choosing a subtype (`WEAPON`, `ARMOUR`, `ACCESSORY`), matching official behavior.
3. **`GET /api/marketplace/items/grouped`**
   - Params: `itemCategory`, `itemMainType`, `itemSubType`, `itemName` (Korean), `cursor`, `size` (`20`), `level`, `job`, `gender`, `option` (note: `level`/`job`/`gender` are sent inside `option` codes `11005`/`11307`/`11308`; top-level `level`/`job`/`gender` remain optional pass-throughs). **No server-side `sort` param exists.**
   - Sample item:
     ```json
     {
       "itemMainType": "WEAPON", "itemSubType": "Polearm", "itemCode": "56rqqgjwnl2dc",
       "itemName": "핼버드", "itemOption": null, "onSaleCount": 14,
       "maxPrice": 20000000, "minPrice": 400000, "latestCreatedAt": "1795795007445",
       "itemRequirement": { "level": 90, "str": 280, "dex": null, "int": null, "luk": null, "pop": null, "jobs": ["Warrior"], "gender": null }
     }
     ```
4. **`GET /api/marketplace/items/grouped/options`**
   - Params: `itemCode` (required), `itemMainType`, `itemSubType`, `cursor`, `size` (`100`), `option`.
   - Returns `{ size, hasNext, nextCursor, items[] }` where each item has `itemOption` (e.g. `{"c12":"8","e3":"7","c1":"102","g1":"1","g2":{...}}`), `onSaleCount`, `minPrice`, `maxPrice`. Client sorts variants by `minPrice ASC`.
5. **`GET /api/marketplace/items/itemOption`**
   - Params: `itemCode`, `itemMainType`, `itemSubType`, `itemName`, `status` (`"LISTED"`), `sort` (`"PRICE_ASC"`), `cursor`, `size` (`20`), `extra[<key>]`.
   - Sample item:
     ```json
     {
       "listingId": null, "itemCode": "l7ebfkfoo64vq", "itemName": "소환의 돌",
       "price": 3888, "quantity": 999, "sellerName": "supekk",
       "status": "LISTED", "createdAt": "1795738994652", "expiresDate": "2026-12-04", "extra": null
     }
     ```
   - **Unit Price Rule:** `listing.price` is **per-unit**; stack total = `listing.price * listing.quantity`.
6. **`GET /api/marketplace/items/stats/timeseries`**
   - Params: `itemCode`, `itemMainType`, `itemSubType`, `days` (`7` | `30` | `90`), `extra[<key>]`.
   - Sample point:
     ```json
     { "bucketDate": "2026-11-27", "sampleCount": 8431, "totalQuantity": 8301237, "averagePrice": 93866.19, "medianPrice": 3999.0, "minPrice": 1, "maxPrice": 200000000 }
     ```
   - Note on `merged` & `priceBasis`: `ALL` = all options; `EXACT` = exact option match; `POTENTIAL_GRADE` = fallback to same potential grade when exact option has no trades; `merged === true` without `POTENTIAL_GRADE` indicates partial/fallback aggregation (UI shows scope badge).

### 3.2 Bilingual Dictionary & Icon Lookup
- `name-locale.json`: `{ "<compactKo>": { ko, zhTw, zhCn, en, ja, i: 1 } }` (no `itemId`).
- `gameinfo-items-*.json`: `{ generatedAt, items: [{ itemId, marketItemId?, name, mainType, subType, level, jobs, stats, price, img, req, loc: { en, ja, zhCn, zhTw } }] }`.
  - `Extended` items map `itemCode = marketItemId`, `itemMainType = "EXTENDED"`, `itemSubType = "Extended"`.
  - Item icon URL: `"https://rebirth-maple.com" + item.img` (or fallback `/images/items/${encodeURIComponent(koName)}.png` / `gi_${subType}_${itemCode}.png`) rendered with `referrerPolicy="no-referrer"`.
- Client normalizes queries via `str.normalize("NFKC").replace(/\s+/g, "").toLowerCase()`. If multiple Chinese items match, show up to 20 candidate chips (or if `<= 200` share a common Korean substring, query `/grouped` using that substring, matching official `nameLocale-Hm7C3Njn.js`).

### 3.3 Complete 67 Official 5-Digit `option` Filter Codes (`code:min:max`)
- Eligible only when `itemCategory[0] === "EQUIPMENT"` at tree depth `>= 2`.
- Comma-separated triplets sorted ascending by `code`. Max **5 UI conditions** (`MAX_OPTION_FILTERS = 5`).
- **Special `20105` Rule:** `20105` (`allStat%`) counts as **1** UI slot (mutually exclusive with `20101..20104`), and expands to `[20101, 20102, 20103, 20104]` on API serialization (so API queries can carry up to **8** triplets).
- **Validation Rules:**
  - `range`: `min`/`max` integers within `[0, maxBound]` and `min <= max` (at least one bound provided; open side left empty, e.g., `10011:10:`).
  - `choice`: `min === max` and value in `choices`.
  - `toggle`: `min === 1 && max === 1` (`20201:1:1`).
- **Complete Code Table (67 codes):**
  - `REQUIRE` (8): `11307` job (`choice [0..5]`), `11308` gender (`choice [0..2]`), `11005` level (`0..300`), `11006` pop (`0..999`), `11001..11004` str/dex/int/luk (`0..999`).
  - `BASIC` (16): `10001..10004` str/dex/int/luk (`0..999`), `10011` watt (`0..999`), `10012` matt (`0..999`), `10013` def (`0..999`), `10014` mdef (`0..999`), `10021` hp (`0..999`), `10022` mp (`0..999`), `10031` acc (`0..999`), `10032` eva (`0..999`), `10033` speed (`0..999`), `10034` jump (`0..999`), `10035` attSpeed (`STAGE 0..20`), `10037` knockback (`0..999`).
  - `ENHANCE` (3): `12002` upgrade (`0..99`), `12001` enhance (`0..99`), `12003` recovery (`0..99`).
  - `POTENTIAL` (40): `20301` grade (`choice [0..3]`: 0無/1特殊/2稀有/3罕見), `20105` allStat% (`0..100`), `20001..20004` str/dex/int/luk (`0..999`), `20101..20104` str/dex/int/luk% (`0..100`), `20011` watt (`0..999`), `20111` watt% (`0..100`), `20012` matt (`0..999`), `20112` matt% (`0..100`), `20013` def (`0..999`), `20014` mdef (`0..999`), `20021` hp (`0..999`), `20121` hp% (`0..100`), `20022` mp (`0..999`), `20122` mp% (`0..100`), `20033` speed (`0..999`), `20034` jump (`0..999`), `20035` attSpeed (`STAGE 0..20`), `20136` crit% (`0..100`), `20141` ignoreDef% (`0..100`), `20144` recoveryUp% (`0..100`), `20145` itemDrop% (`0..100`), `20146` mesoDrop% (`0..100`), `20147` hpSteal% (`0..100`), `20148` mpSteal% (`0..100`), `20149` bossDamage% (`0..100`), `20161..20165` resFire/Cold/Lightning/Poison/Holy% (`0..100`), `20142` pkStatus% (`0..100`), `20143` pkKnockback% (`0..120`), `20201` pkFreeze (`toggle`), `20202` pkCritWound (`toggle`).

### 3.4 `extra[...]` Attribute Keys, Serialization & Post-Filtering
- **Key Map:**
  - `b1`: STR, `b2`: DEX, `b3`: INT, `b4`: LUK, `b5`: POP
  - `c1`: ATT, `c2`: MAGIC_ATT, `c3`: DEF, `c4`: MAGIC_DEF (`c5` aliases `c4`), `c6`: ACC, `c7`: EVA, `c8`: HP, `c9`: MP, `c10`: SPEED, `c11`: JUMP, `c12`: ATT_SPEED, `c13`: KNOCKBACK (`c14` aliases `c13`), `c15`: CRIT_RATE, `c16`: ATT_SPEED_STAGE
  - `r1`: RES_COLD, `r2`: RES_FIRE, `r3`: RES_LIGHTNING, `r4`: RES_POISON, `r5`: RES_HOLY
  - `e1`: ENHANCE, `e2`: ENHANCE_TRIES, `e3`: UPGRADE, `e4`: CHARGE, `e5`: REFINED
  - `g1`: POTENTIAL_GRADE, `g2`: POTENTIALS (`{ "1": { id, text, go, gr, ge, gv }, ... }`)
  - `m1`: MAKER_GEMS, `m2`: MAKER_APPLIED
- **Canonicalization & Filtering Parity (`shared/extraFilter.ts`):**
  1. `normalizeExtra(raw)`: strips `e1` when `"0"`, `0`, or `""`; converts non-`g2`/`m1` values to `String(val)`; converts `g2` & `m1` via upstream `cn()` (strip `"__json__:"`, JSON-parse, sort numeric indices / object keys into canonical bracket/JSON string).
  2. **Request params:**
     - `/itemOption`: omit `g2` and `m1` (`dn = new Set(["g2", "m1"])`); send remaining keys as `extra[<k>]=<v>`.
     - `/stats/timeseries`: send all normalized keys including canonical `g2` and `m1` as `extra[<k>]=<v>`.
  3. **Mandatory Post-Filtering on `/itemOption`:** Because `g2`/`m1` are omitted from `/itemOption` params, both the UI and Cron Worker **must** filter returned listings so `normalizeExtra(listing.extra)` matches `targetExtra` on all keys AND decoded potential signature (`grade + sorted potential lines`) equals target!

---

## 4. Supabase Schema & Cron Sync Pipeline

### 4.1 Canonical `item_key` Format
Shared helper `canonicalizeItemKey(itemMainType, itemSubType, itemCode, extraFilter)` (in `shared/itemKey.ts`, imported by frontend, Pages Functions, and Cron Worker):
- Format: `` `${itemMainType}:${itemSubType ?? "_"}:${itemCode}::${optionSignature}` ``
- `optionSignature`: if `extraFilter` is empty → `"*"`; otherwise SHA-256 (or deterministic sorted `key=value` string joined by `&` over `normalizeExtra(extraFilter)` keys sorted ascending). Using sorted `k1=v1&k2=v2` (with SHA-256 fallback if > 256 chars) keeps keys human-inspectable in DB.

### 4.2 PostgreSQL Schema (`supabase/migrations/0001_init.sql`)
Minimal **2-table** schema (upstream `/stats/timeseries` serves 7/30/90d daily buckets directly; CF Worker logs replace `sync_runs`):

```sql
create table public.watchlist_items (
  id uuid primary key default gen_random_uuid(),
  item_key text not null unique,
  item_code text not null,
  item_main_type text not null,
  item_sub_type text, -- nullable for ETC / top-level items
  item_name_ko text not null,
  item_name_zhtw text,
  extra_filter jsonb not null default '{}'::jsonb,
  target_price bigint check (target_price is null or target_price >= 0), -- per-unit mesos
  is_active boolean not null default true,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_watchlist_active_sync on public.watchlist_items (is_active, last_synced_at asc nulls first);

create table public.price_snapshots (
  id bigint generated always as identity primary key,
  item_key text not null references public.watchlist_items(item_key) on delete cascade,
  bucket_ts timestamptz not null, -- 15-minute UTC floor bucket for atomic dedupe
  on_sale_count integer not null default 0, -- sampled listing count from fetched page (or null/exact if !hasNext)
  has_more_listings boolean not null default false,
  min_price bigint, -- per-unit lowest price (null when 0 listings)
  max_price bigint, -- max price within fetched page
  lowest_listing jsonb, -- { price, quantity, expiresDate, extra } (omit sellerName if not needed)
  captured_at timestamptz not null default now(),
  unique (item_key, bucket_ts)
);

create index idx_snapshots_item_time on public.price_snapshots (item_key, captured_at desc);
create index idx_snapshots_captured_at on public.price_snapshots (captured_at);

-- updated_at trigger
create or replace function public.set_updated_at() returns trigger as $$
begin new.updated_at = now(); return new; end;
$$ language plpgsql;

create trigger trg_watchlist_updated_at
  before update on public.watchlist_items
  for each row execute function public.set_updated_at();

-- Strict RLS: deny all anon/authenticated direct access; CF Functions/Worker use service_role only
alter table public.watchlist_items enable row level security;
alter table public.price_snapshots enable row level security;
```

### 4.3 Watchlist & History Endpoints (CF Pages Functions)
All Supabase access runs through `functions/api/watchlist/*` using `SUPABASE_SERVICE_ROLE_KEY` via raw PostgREST `fetch`:
- `GET /api/watchlist` → returns active `watchlist_items` joined with their latest `price_snapshots` row (`min_price`, `on_sale_count`, `captured_at`).
- `GET /api/watchlist/[id]/history?days=7|30` → returns `price_snapshots` (`bucket_ts`, `captured_at`, `min_price`, `max_price`, `on_sale_count` — **excluding `lowest_listing`** to minimize egress).
- `POST /api/watchlist` → validates `X-Watchlist-Key` (constant-time comparison against `env.WATCHLIST_WRITE_KEY`), canonicalizes `item_key`, inserts `watchlist_items` (`201 Created`).
- `PATCH /api/watchlist/[id]` → validates `X-Watchlist-Key`, updates `target_price` or `is_active`.
- `DELETE /api/watchlist/[id]` → validates `X-Watchlist-Key`, deletes row (cascades `price_snapshots`).

### 4.4 Cron Worker Budget & Execution (`worker/src/index.ts`)
- Schedule: `*/15 * * * *`.
- **Subrequest Cap Discipline (<= 50 subrequests on CF Workers Free):**
  1. `GET /marketplace/status` (**1 subrequest**). If `closed === true`, log maintenance and exit immediately without writing `0`-listing snapshots.
  2. Bulk `GET` from Supabase `watchlist_items` (`is_active=eq.true&order=last_synced_at.asc.nullsfirst&limit=20`) (**1 subrequest**).
  3. For each item (up to **20 items**, 250ms spacing, retry once on `429`/`5xx` respecting `Retry-After`, abort remaining on persistent WAF `403`/`429` circuit-break):
     - Fetch `GET /marketplace/items/itemOption?itemCode=...&itemMainType=...&itemSubType=...&status=LISTED&sort=PRICE_ASC&size=20` (+ `extra[...]` excluding `g2`/`m1`) (**<= 20 subrequests**).
     - Apply `extraFilter` post-filtering (`Xt` + `Bt`) to isolate matching listings; extract `min_price = filtered[0]?.price ?? null` (`on_sale_count = filtered.length`, `has_more_listings = data.hasNext`).
  4. Bulk `POST /rest/v1/price_snapshots?on_conflict=item_key,bucket_ts` (`Prefer: resolution=ignore-duplicates`) (**1 subrequest**) and bulk `PATCH` `last_synced_at` (**1 subrequest**).
  5. On `00:15 UTC` run: `DELETE /rest/v1/price_snapshots?captured_at=lt.<30d_ago>` (**1 subrequest**).
  - **Total per run:** `~24` subrequests (`< 50` Free Tier cap).

---

## 5. WebUI Design & Accessibility Spec (Impeccable + Modern Web Guidance)

- **Design System (`src/index.css`):**
  - `<meta name="color-scheme" content="light dark">` + blocking inline `<script>` immediately after `<meta>` in `<head>` setting `meta[name="color-scheme"].content` from `localStorage.getItem("color-scheme")` before first paint (zero FOUC), plus `window` `storage` event sync across tabs.
  - `:root { color-scheme: light dark; }`, mapped back via `:root:has(> head > meta[name="color-scheme"][content="light"|"dark"]) { color-scheme: light|dark; }` so author CSS never overrides the `<meta>` toggle.
  - Color tokens defined with `@media (prefers-color-scheme: dark)` fallback + `@supports (color: light-dark(#000, #fff))` enhancement.
  - Typography: system sans stack + `font-variant-numeric: tabular-nums` on all prices/counts; 1px hairline borders (`1px solid var(--border)`), zero decorative drop shadows.
- **Top Command Bar (`CommandBar.tsx`):**
  - Market status pill, Bilingual Combobox Search (`/` shortcut guarded against `input`/`textarea` focus and `e.isComposing || e.keyCode === 229` IME events), Watchlist count badge, Watchlist Unlock (`X-Watchlist-Key`) button, Theme toggle.
- **Category & 67-Code Advanced Filters (`CategorySidebar.tsx` + `AdvancedOptionsDialog.tsx`):**
  - Left collapsible rail for Categories (`EQUIPMENT` -> requires subtype before querying).
  - Native `<dialog>` for the 67-code Option Filter builder (max 5 UI conditions, `20105` mutual exclusion with `20101..20104`).
- **Watchlist Quick-Check Strip (`WatchlistStrip.tsx`):**
  - Horizontal scrollable strip of tracked items displaying latest `minPrice`, `target_price` indicator (`<= target_price` emerald badge), last-synced time, and a calibrated 7-day range rail (or quick inline `target_price` edit).
- **Market Comparison Table (`MarketTable.tsx`):**
  - Fed by single `/grouped` request (no N+1 `/timeseries` per row).
  - Semantic `<table>` with `<caption>`, `<thead>`, `<tbody>`, stable non-index row keys (`${itemMainType}:${itemSubType ?? '_'}:${itemCode}`), `<button type="button">` inside sortable `<th scope="col">` with `aria-sort="ascending" | "descending"` on the active column only, and one visually hidden `role="status"` live announcement. (Standard React-reconciled `<tr>` sorting; do not mutate React-owned rows with `moveBefore()`).
  - `.table-wrapper` has `role="region"`, `aria-label="市場商品最低價比較表"`, `tabindex="0"`, `container-type: inline-size`. Under `@container (width < 600px)`, collapses to stacked cards preserving explicit ARIA table roles (`role="table"`, `role="row"`, `role="cell"`).
  - Item icon rendered via `<img src="..." referrerPolicy="no-referrer">` inside a bordered pixel plate (`36x36`).
- **Item Detail Inspector (`ItemInspector.tsx`):**
  - Desktop (`>= 1024px`): right-hand persistent split-pane inspector; Mobile (`< 1024px`): native `<dialog>` opened via `showModal()` ref.
  - Native `<dialog>` CSS: `dialog:modal { overflow: auto; overscroll-behavior: contain; }` and `dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }` + `pointerdown`/`pointerup` outside-click fallback for `closedby="any"` + `cancel` event sync.
  - Shows: Option-variant picker (`/grouped/options` sorted `minPrice ASC`), `PRICE_ASC` seller listings (`/itemOption` with `listing.price` unit price, `listing.price * listing.quantity` stack total, decoded `extra` stat/potential chips), "+ Track / Update Target" action, and custom responsive SVG `TrendChart` (7/30/90d upstream daily median/min/max + Supabase intraday `price_snapshots` overlay + `priceBasis` badge).

---

## 6. Repository Structure

```text
/home/ivan/PUMS/
├── PRODUCT.md
├── docs/
│   ├── surface-brief-market.md
│   └── v1-spec.md
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── wrangler.toml                     # Pages config + KV binding (MARKET_CACHE)
├── supabase/
│   └── migrations/
│       └── 0001_init.sql             # 2-table schema + updated_at trigger + strict RLS
├── shared/                           # Pure TS shared across src/, functions/, and worker/
│   ├── types.ts                      # Upstream & Supabase DTOs
│   ├── extraKeys.ts                  # b1..m2 decoder + normalizeExtra (Xt/cn/Bt) + post-filter
│   ├── optionCodes.ts                # 67 5-digit codes + validation + 20105 expansion
│   └── itemKey.ts                    # canonicalizeItemKey()
├── functions/                        # Cloudflare Pages Functions (/api/*)
│   └── api/
│       ├── _lib/
│       │   ├── upstream.ts           # Allowlist, header stripping, KV + CF Cache, envelope check
│       │   └── supabase.ts           # Service-role PostgREST fetch client + constant-time auth
│       ├── market/
│       │   └── [[path]].ts           # Pure read-only proxy for /api/market/*
│       ├── dict/
│       │   └── [name].ts             # Proxies & KV-caches name-locale & dynamic gameinfo-items
│       └── watchlist/
│           ├── index.ts              # GET list + latest snapshots, POST create
│           └── [id]/
│               ├── index.ts          # PATCH target_price/active, DELETE item
│               └── history.ts        # GET 30d intraday snapshots (excludes lowest_listing)
├── worker/                           # Cloudflare Cron Worker (*/15 * * * *)
│   ├── wrangler.toml
│   └── src/
│       └── index.ts                  # Status check -> bulk read <=20 -> itemOption poll -> bulk insert
└── src/
    ├── main.tsx
    ├── index.css                     # light-dark() tokens + fallbacks, @container table, dialog CSS
    ├── lib/
    │   ├── api.ts                    # Calls /api/* + X-Watchlist-Key header management
    │   ├── dictionary.ts             # Client NFKC bilingual matcher (in-memory over cached /api/dict)
    │   └── format.ts                 # Meso formatter (億/萬/exact), relative timestamps
    ├── hooks/
    │   ├── useDictionary.ts
    │   ├── useMarketSearch.ts
    │   └── useWatchlist.ts
    ├── components/
    │   ├── CommandBar.tsx
    │   ├── CategorySidebar.tsx
    │   ├── AdvancedOptionsDialog.tsx
    │   ├── WatchlistStrip.tsx
    │   ├── MarketTable.tsx
    │   ├── PriceRangeRail.tsx
    │   ├── ItemInspector.tsx         # Desktop split-pane + Mobile <dialog>
    │   └── TrendChart.tsx            # Custom responsive SVG chart (daily + intraday + target line)
    └── pages/
        └── MarketPage.tsx
```

---

## 7. Numbered v1 Implementation Steps

1. **Step 1 — Scaffold Project & Tooling:**
   - Initialize Vite + React + TypeScript + Tailwind CSS v4 (CSS-first `@theme` + custom tokens in `src/index.css`), ESLint, Vitest, and `wrangler` in `/home/ivan/PUMS`.
   - Standardize local dev via `wrangler pages dev --proxy 5173 -- vite` (or `npm run dev:full`) so `/api/*` Pages Functions and Vite HMR run together seamlessly.
2. **Step 2 — Shared Domain Modules & Unit Tests (`shared/`):**
   - Implement `shared/types.ts`, `shared/optionCodes.ts` (all 67 codes, bounds, `20105` expansion), `shared/extraKeys.ts` (`Xt`, `cn`, `Bt`, `dn`, listing post-filter), and `shared/itemKey.ts`.
   - **Verify:** Vitest suite covering `option` serialization, `20105` mutual exclusion, `e1=0` stripping, `c5`/`c14` aliases, `g2`/`m1` post-filtering, and `canonicalizeItemKey`.
3. **Step 3 — Supabase Schema (`supabase/migrations/0001_init.sql`):**
   - Create `watchlist_items` and `price_snapshots` with `bucket_ts` unique constraint, `updated_at` trigger, and strict `RLS` (no `anon` access).
   - Provide `.dev.vars.example` documenting `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WATCHLIST_WRITE_KEY`, and optional `GAMEINFO_ITEMS_PATH`.
4. **Step 4 — Cloudflare Pages Functions Proxy & Watchlist API (`functions/api/`):**
   - Implement `upstream.ts`, `market/[[path]].ts`, `dict/[name].ts` (with KV `MARKET_CACHE` + dynamic `gameinfo-items-*.json` discovery), and `watchlist/*` endpoints.
   - **Verify:** Local `wrangler pages dev` `curl` smoke tests AND deployed preview test from Cloudflare edge to confirm upstream WAF allows CF egress IPs (`200 OK`, JSON `code === "SUCCESS"`).
5. **Step 5 — Cloudflare Cron Worker (`worker/`):**
   - Implement `scheduled()` handler respecting the 50-subrequest Free-Tier budget (`<= 20` items/run, maintenance `/status` check, `itemOption` polling + post-filtering, bulk snapshot upsert, daily 30d cleanup).
   - **Verify:** Vitest unit tests for bucket truncation/dedupe/post-filter + `wrangler dev --test-scheduled`.
6. **Step 6 — Design Tokens, Core Layout & Search Table (`src/`):**
   - Implement `index.html` FOUC script, `src/index.css` (`light-dark()` + fallbacks, `<dialog>` backdrop rules, `@container` table), `CommandBar`, `CategorySidebar`, `AdvancedOptionsDialog`, `MarketTable`, and `WatchlistStrip`.
7. **Step 7 — Item Inspector, `PRICE_ASC` Listings, Trend Chart & Watchlist Unlock:**
   - Implement `ItemInspector` (desktop split-pane / mobile `<dialog>`), `TrendChart` (custom SVG overlaying upstream 7/30/90d daily stats + Supabase intraday snapshots), and `X-Watchlist-Key` unlock `<dialog>`.
8. **Step 8 — Verification, Finish Audit & Documentation:**
   - Run `npm run build`, `vitest run`, live browser E2E checks (desktop `1440x900` + mobile `390x844`, light & dark mode, keyboard nav), `impeccable detect --json`, `impeccable-finish-reviewer` audit + verdict, and generate `DESIGN.md` + `.impeccable/design.json`.
