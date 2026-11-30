# 玩樂宇宙交易所看板（Rebirth Maple Market Companion）

> 目前版本：**`v0.5.0`**（Discord OAuth2 登入驗證 + 個人追蹤清單隔離 + 6 位數驗證碼 Discord Webhook 低價推送 + Spotlight 防具 UI 一致化 + 防具基礎物攻精準過濾）

整合 **繁體中文雙語詞典**、**67 項官方能力與潛能進階篩選**、**各職業重點裝備即時掃描**、**30 日歷史均價價差比較（方案 A）** 與 **5 分鐘定時低價追蹤看板** 的全端 Web 應用，部署架構採用 **Cloudflare Pages（靜態前端 + Pages Functions）**、**Cloudflare Workers Cron** 與 **Supabase（PostgreSQL）**。

---

## 核心功能

- **雙語搜尋與進階能力篩選（全部商品）**
  - 自動載入並合併上游 `name-locale.json` 與 `gameinfo-items-*.json`，支援 **繁中 / 簡中 / 英文 / 韓文** 自動補全與跨分類多候選查詢。
  - 左側分類樹預設全部收合，選取武器、防具或飾品子分類後，提供雙欄快速屬性門檻、潛能階級與完整 **67 項官方能力／潛能條件**（含「全屬性 %」`20105` 自動展開與衝突保護）。
- **各職業重點裝備排行榜（Spotlight）**
  - 依「劍士／弓箭手／盜賊／法師／海盜」與「武器重點 / 防具與飾品（主屬%）」條件即時聚合掃描在售變體。
  - 每張卡片採 4 排清晰結構：**物品名稱 → 潛能階級・重點%數・可用卷數・已衝／結晶加工狀態 → 潛能明細 → 裝備能力數值**。
- **方案 A 歷史均價比對（列表與明細 100% 一致）**
  - 列表與右側 `ItemInspector` 均透過 `canonicalizeItemKey` 嚴格比對精確屬性變體（包含強化、潛能與加工結晶），並共用 `shared/marketMath.ts` 的 `computePeriodAvgMedian` 加權均價公式。
  - 列表整合 `IntersectionObserver` 可視範圍延遲載入、序列佇列節流與斷路保護；若遇上游短時間限流會標示「暫時略過」並提供「重試均價」按鈕，點開右側明細查回 30 天資料時亦會自動回填列表快取。
- **低價追蹤清單與背景定時快照**
  - 可針對特定裝備或指定潛能變體設定目標提醒價格，由 Cron Worker 每 5 分鐘抓取一次市場最低價寫入 Supabase，支援 7 天 / 30 天趨勢與快照紀錄檢視（最多保留 30 天）。

---

## 系統架構

```mermaid
flowchart LR
  Browser["使用者瀏覽器\nReact 19 + Vite + Tailwind v4"] -->|"HTTP / JSON"| Pages["Cloudflare Pages\n靜態資源 + Functions (/api/*)"]
  Pages -->|"KV 快取（可選）\nMARKET_CACHE"| KV["Cloudflare KV"]
  Pages -->|"市場查詢 / 詞典 / 圖床代理"| Upstream["上游交易所 API\nrebirth-maple.com"]
  Pages -->|"追蹤清單讀寫 / 歷史快照"| DB["Supabase PostgreSQL\n(Service Role + RLS)"]
  Cron["Cloudflare Cron Worker\n每 5 分鐘排程"] -->|"PRICE_ASC 巡檢"| Upstream
  Cron -->|"寫入 5 分鐘快照 & 30 天清理"| DB
```

---

## 目錄結構

```text
.
├── src/                        # React 19 前端應用程式
│   ├── components/             # UI 元件（CommandBar, CategorySidebar, MarketCardList, JobSpotlightPanel, ItemInspector 等）
│   ├── hooks/                  # 狀態與查詢 Hook（useBenchmarks, useMarketSearch, useWatchlist, useDictionary）
│   ├── lib/                    # API Client、雙語搜尋詞典與格式化工具
│   └── pages/                  # 主頁 Workbench（MarketPage）
├── shared/                     # 前後端共用純函式與型別定義
│   ├── __tests__/              # Vitest 單元測試（domain.test.ts, spotlight.test.ts）
│   ├── categories.ts           # 分類樹映射與參數解析
│   ├── extraKeys.ts            # 裝備 extra 鍵別名正規化與潛能/結晶解析
│   ├── itemKey.ts              # canonicalizeItemKey 與時間桶截斷函式
│   ├── marketMath.ts           # 30 日加權均價與 KST 時間校正（前後端共用）
│   ├── optionCodes.ts          # 67 項官方能力編碼表與 URL/API 序列化
│   ├── spotlight.ts            # 各職業武器/防飾品門檻定義與評估規則
│   └── types.ts                # 共用 TypeScript 型別
├── functions/api/              # Cloudflare Pages Functions 後端代理與業務 API
│   ├── _lib/                   # upstream 代理、concurrency 控制、Supabase REST 驗證工具
│   ├── dict/[name].ts          # /api/dict/name-locale, items, image
│   ├── market/
│   │   ├── [[path]].ts         # 市場白名單 GET 代理（status, categories, grouped, itemOption, timeseries）
│   │   ├── benchmarks.ts       # POST /api/market/benchmarks（方案 A 批次 30 日均價）
│   │   └── spotlight.ts        # GET /api/market/spotlight（各職業重點裝備掃描）
│   └── watchlist/              # 追蹤清單 CRUD 與歷史快照 API（需 X-Watchlist-Key）
├── worker/                     # Cloudflare Cron Worker（每 5 分鐘抓取市場最低價快照）
├── supabase/migrations/        # Supabase PostgreSQL Schema 與 RLS 規則（0001_init.sql）
├── public/_headers             # Cloudflare Pages 靜態資源安全標頭
├── wrangler.toml               # Cloudflare Pages 設定檔
└── package.json
```

---

## API 端點總覽

| 端點 | 方法 | 說明 |
| :--- | :--- | :--- |
| `/api/market/*` | `GET` | 轉發白名單市場路由（`status`、`categories`、`items/grouped`、`items/grouped/options`、`items/itemOption`、`items/stats/timeseries`） |
| `/api/market/benchmarks` | `POST` | 接收 `{ items }`（單批上限 10 筆，依 `canonicalizeItemKey` 與精確 `extra` 計算 30 日加權均價，限流時回 `no-store`）；`GET` 回傳 `405` |
| `/api/market/spotlight` | `GET` | 掃描各職業武器／主屬 % 重點裝備並評估卷軸、加工與潛能條件 |
| `/api/dict/name-locale` | `GET` | 雙語名稱對照詞典快取代理 |
| `/api/dict/items` | `GET` | 自動探索最新資產檔名的道具主詞典代理（含失效自動清除重抓） |
| `/api/dict/image?file=...` | `GET` | 道具圖示快取代理（嚴格白名單副檔名、封鎖 SVG 並加掛 `nosniff`） |
| `/api/watchlist` | `GET` / `POST` | 讀取／新增或更新追蹤清單（最多 20 筆，`POST` 需驗證 `X-Watchlist-Key`） |
| `/api/watchlist/:id` | `PATCH` / `DELETE` | 修改目標價／停用／刪除（需驗證 `X-Watchlist-Key`） |
| `/api/watchlist/:id/history` | `GET` | 查詢指定追蹤項目的 7 天或 30 天歷史快照 |

---

## 本機開發與驗證

### 1. 環境前置需求
- Node.js `>= 20`
- npm

### 2. 安裝相依套件與設定環境變數
```bash
npm install
cp .dev.vars.example .dev.vars
```
請編輯 `.dev.vars`（此檔已被 `.gitignore` 忽略，**切勿提交至版本庫**）：

| 變數名稱 | 用途說明 |
| :--- | :--- |
| `SUPABASE_URL` | 你的 Supabase 專案 REST URL（格式如 `https://<PROJECT_REF>.supabase.co`） |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase Service Role Secret（僅供伺服器端 `functions/` 與 `worker/` 使用） |
| `WATCHLIST_WRITE_KEY` | 追蹤清單寫入/修改/刪除的管理驗證金鑰（建議使用高強度隨機密碼） |
| `GAMEINFO_ITEMS_PATH` | 選填，當上游自動資產探索失敗時的備援路徑 |

### 3. 常用指令
```bash
# 啟動 Vite 前端開發伺服器
npm run dev

# 執行前後端共用測試（Vitest）
npm test

# TypeScript 全域型別檢查 + Vite 正式建置
npm run build

# 透過 Wrangler Pages 本機模擬前端 + Functions API（http://127.0.0.1:8788）
npm run dev:pages

# 本機測試 Cloudflare Cron Worker 排程任務
npm run worker:dev
```

---

## 雲端部署建議

1. **Supabase 資料庫**：於新專案 SQL Editor 執行 [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) 建立 `watchlist_items` 與 `price_snapshots` 資料表與強制 RLS。
2. **Cloudflare KV（強烈建議）**：建立 KV Namespace 並於 [`wrangler.toml`](wrangler.toml) 解除 `MARKET_CACHE` 註解綁定，可大幅減少重複上游請求與限流機率。
3. **Cloudflare Pages Secrets**：於 Pages Dashboard 設定 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`、`WATCHLIST_WRITE_KEY`。
4. **Cloudflare Cron Worker**：進入 `worker/` 目錄設定上述 `SUPABASE_URL` 與 `SUPABASE_SERVICE_ROLE_KEY` secret 後透過 `wrangler deploy` 部署每 5 分鐘執行的排程同步器。
