# Design System — Precision Exchange Ledger

## Visual World & Mode
- **Surface Mode:** `operate` (`src/pages/MarketPage.tsx`)
- **Direction:** Precision Exchange Ledger (`seed:1227c7b9097e1eab`)
- **Core Rule:** Restrained light/dark adaptive ledger (`<meta name="color-scheme">` synced with `localStorage.getItem("color-scheme")` + `storage` event listener, mapped via `:root:has(> head > meta[name="color-scheme"][content="light"|"dark"])`, `light-dark()` with `prefers-color-scheme` fallbacks), 1px hairline seams (`1px solid var(--border)`), zero decorative drop shadows, `tabular-nums` alignment on all meso prices and counts, and quarantined bordered plates for game item pixel icons (`referrerPolicy="no-referrer"`).

## Color Tokens (`src/index.css`)
- **Canvas (`--bg-canvas`):** Light `#f6f7f9` / Dark `#101216`
- **Surface (`--bg-surface`):** Light `#ffffff` / Dark `#16191f`
- **Subtle (`--bg-subtle`):** Light `#eef0f4` / Dark `#1d2129`
- **Text Primary (`--text-primary`):** Light `#11141a` / Dark `#eceff4`
- **Text Secondary (`--text-secondary`):** Light `#4a5260` / Dark `#9aa4b5`
- **Hairline Border (`--border` / `--border-strong`):** Light `#d7dce4` / `#9ea8b8`; Dark `#282d37` / `#3e4656`
- **Primary Accent (`--accent`):** Light `#c25900` / Dark `#f08a24` (used strictly for active sorting, primary CTAs, and lowest-price emphasis)
- **Semantic Spread (`--positive` / `--negative`):** Light `#0d7a4a` / `#c42b2b`; Dark `#38c984` / `#f26868`

## Typography & Data Formatting
- **Font Stack:** `"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, -apple-system, sans-serif`
- **Numerical Alignment:** `.tabular-nums` (`font-variant-numeric: tabular-nums`) on all prices, quantities, and countdowns.

## Component Contracts
- **Two-Tier Ledger Rows (`MarketCardList.tsx`, `JobSpotlightPanel.tsx`, `StatBadges.tsx`):** Each market and spotlight item renders as a breathable two-tier hairline card/row: Tier 1 pairs item icon + bilingual title on the left with `tabular-nums` lowest price, spread badge, stock count, and bookmark action on the right; Tier 2 spans full row width (`sm:pl-[52px]` on desktop, full width on mobile) with grouped `StatBadges` separated by a 1px divider between base stats and potential lines plus `+N` overflow badge.
- **Responsive Sidebar & Mobile Bottom-Sheet Inspector (`MarketPage.tsx`, `CategorySidebar.tsx`, `ItemInspector.tsx`):** Desktop uses a slim `228px` sticky category rail and `380px` sticky `ItemInspector`; mobile (`< lg`) collapses category/option filters into an explicit toggle bar above the fold and presents `ItemInspector` as a bottom sheet with drag handle and segmented `賣家清單` / `歷史走勢` tabs.
- **Native Modals & Tabs (`AdvancedOptionsDialog.tsx`, `AdminPage.tsx`):** `<dialog>` opened via `showModal()`, `overscroll-behavior: contain` on `dialog:modal` and `dialog::backdrop { overflow: hidden; }`, pointer outside-click fallback; single-row scrollable `role="tablist"` with `[role="tab"][aria-selected="true"]::after` underline.
