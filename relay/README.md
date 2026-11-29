# PUMS Egress Relay（Cloudflare Tunnel 上游中繼）

極簡、零相依（純 Node.js `>= 20`）的上游 HTTP 中繼服務，用來搭配 **Cloudflare Tunnel** 解決 Cloudflare Pages 共享出口 IP 遭 `rebirth-maple.com` 限流（429 / 403 / timeout）的問題。

## 為什麼用 Egress Relay 而不是把整個網站搬離 CF Pages？

- **零單點故障**：前端、Edge Cache、KV、Supabase 與 Cron 仍留在 Cloudflare。萬一你的家用主機或 Tunnel 離線，Pages Functions 與 Cron Worker 會**自動降級**回直連或讀取 Supabase Stale 快取。
- **乾淨的獨立出口 IP**：所有對 `rebirth-maple.com` 的請求從你的主機發起。
- **全域協調**：內建 **Single-Flight 請求合併**、**全域限速佇列**（預設每 250ms 1 次、併發上限 2）、**15 秒記憶體 LRU 快取** 與 **429 斷路器**。
- **嚴格白名單 + 密鑰保護**：只允許 `/api/marketplace/*` 等指定路徑，並透過 `X-Relay-Secret` 驗證（constant-time 比對）。

---

## 快速啟動（3 步驟）

### 1. 產生隨機密鑰並啟動 Relay
```bash
export RELAY_SECRET="$(openssl rand -hex 24)"
echo "你的密鑰：$RELAY_SECRET"

node relay/server.mjs
```
預設監聽 `http://127.0.0.1:8799`（健康檢查：`curl http://127.0.0.1:8799/healthz`）。

可選環境變數：
- `PORT`（預設 `8799`）
- `HOST`（預設 `127.0.0.1`）
- `RELAY_MIN_GAP_MS`（預設 `250`）
- `RELAY_MAX_CONCURRENCY`（預設 `2`）
- `RELAY_CACHE_TTL_MS`（預設 `15000`）
- `RELAY_COOLDOWN_MS`（預設 `15000`）

### 2. 用 Cloudflare Tunnel 暴露到自訂子網域
在 Cloudflare Zero Trust → Networks → Tunnels 設定 Public Hostname：
- **Subdomain / Domain**：例如 `relay.你的網域.com`
- **Service**：`HTTP` → `http://127.0.0.1:8799`

驗證健康檢查：
```bash
curl https://relay.你的網域.com/healthz
```

### 3. 在 Cloudflare Pages 與 Cron Worker 設定環境變數
- **Cloudflare Pages Dashboard → Settings → Environment variables**（Production）：
  - `UPSTREAM_RELAY_URL` = `https://relay.你的網域.com`
  - `UPSTREAM_RELAY_SECRET` = `<步驟 1 產生的密鑰>`
- **Cron Worker**（選配，於 `worker/` 目錄執行）：
  ```bash
  npx wrangler secret put UPSTREAM_RELAY_URL
  npx wrangler secret put UPSTREAM_RELAY_SECRET
  ```

設定完成並重新部署 Pages 後，代理請求便會自動改走 Tunnel（回應標頭會顯示 `X-Proxy-Cache: RELAY-MISS`）。
