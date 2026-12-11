# AGENTS.md — SmartBerg (AT.S Multi-Timeframe Screener & 6-Pane Terminal)

## 1. What We Are Building

**SmartBerg** is a multi-timeframe technical screener and 6-pane interactive charting terminal (`D, W, M, 3M, 6M, 12M`) built around the **AT.S (Analyse Technique Systémique)** reversal method across **Stonks** (S&P 500, STOXX 600, Russell 2000), **Shitcoins** (Top 100 Crypto), and **Fiat** (Top 50 FX).

### Official AT.S Technical Indicators (ProRealTime Specs)
All calculations live in `src/lib/atsIndicators.ts` (using identical history depth — `2000-01-01` for stocks/FX, 4,000 days for crypto — across scans and charts):
- **M7 ATS:** Simple Moving Average, 7 periods, shift `0`, **Close**, Green rising / Red falling.
- **M20 ATS:** Simple Moving Average, 20 periods, shift `0`, **Close**, Green rising / Red falling.
- **BOLL ATS:** Bollinger Bands, 20 periods, `2σ`, Simple, **Typical Price `(H+L+C)/3`**, Upper & Lower plotted (Green rising / Red falling), Middle band hidden (`M20` on Close is plotted separately).
- **SAR ATS v.11:** Reprogrammed Wilder Parabolic SAR (`facteur=0.02`, `increment=0.02`, `maxfacteur=0.2`). Unlike classic SAR (which flips immediately on the breakout bar), SAR ATS plots the previous bar's state (`tmpSAR[1]` colored by `tendance[1]`, Green bullish / Red bearish) so it **flips on the period *following* the breakout**.
- **OGGY ATS:** Vertical dashed line 8 periods back (`t-7`) + polarity levels (`t-8, t-7, t-6`).
- **JACK ATS:** Vertical dashed line 21 periods back (`t-20`) + polarity levels (`t-21, t-20, t-19`).

### How the AT.S 1-2-3-4 Setup System Works (ProRealTime Method + `setup1234.pine`)
Exact 1:1 port of `setup1234.pine` (**Strict Mode**, `src/lib/atsIndicators.ts` → `src/lib/atsScreener.ts`), using the **expert's ProRealTime 4-step numbering**:
1. **Step 1 & Step 2 (`S1–2` — Wall + Didi / `setup1234.pine` Candidate):**
   - **Step 1 (Wall):** Price touches/approaches at least one unbroken **strictly higher-timeframe** level (`SMA7`, `SMA20`, `Oggy Pol6–8`, `Jack Pol19–21`, `SAR AT.S`, `BBLow`/`BBHigh`) within `2.0%` approach / `1.0%` (`W/M`) or `1.4%` (`3M/6M/12M`) wick overshoot while closing on the valid side.
   - **Step 2 (Didi):** Trigger-TF Typical-price Bollinger Bands strongly diverge (`>= 5% × ATR(14)` on both bands for 2 consecutive bars) AND price breaks `>= 0.2%` outside the outer band (`low <= bb_lower * 0.998` for BUY; `high >= bb_upper * 1.002` + falling lower BB for SELL), locking the breakout extreme as **Didi (Stop-Loss)**.
2. **Step 3 (`S3` — Reversal Confirmed / `setup1234.pine` Confirmed):**
   - On a strictly later bar within the monitoring window (`D: 10, W: 4, M: 3, 3M/6M: 20`) while Didi holds, the **opposite Bollinger Band reverses direction inward** (`bb_upper < bb_upper[1]` for BUY; `bb_lower > bb_lower[1]` for SELL).
   - **Intermediate TP1 (`S3·M7`):** Price reaches trigger-TF **`M7`** (1st black target dot / Bille 1) after Step 3 confirmation.
3. **Step 4 (`S4` — `M20` Target Hit):**
   - Price reaches trigger-TF **`M20`** (2nd black target dot / Bille 2).
4. **Multi-Day / Week / Month Lifecycle & Invalidation:** Setups remain monitored across their full lifecycle (`D` up to 25 bars, `W` up to 12 weeks, `M` up to 8 months, `3M/6M` up to 20 periods) until invalidated (any close breaks `Didi` by `> 0.5%`, or after Step 3 confirmation the opposite BB switches direction back outward / starts diverging again) or completed (close crosses `M20`, keeping fresh `S4` hits visible for 1–2 bars). Daily scans diff against the previous snapshot (`NEW`, `→S3`, `→M7`, `→S4`), show all active timeframes (`MTF: D:S3·M7 · W:S1-2`), and support a persisted **📌 Monitored** watchlist.

### 0–100 Conviction Score (v2)
- **Timeframe Power (25 pts):** Trigger TF (`D`–`6M`) + Highest HTF S/R (`W`–`12M`).
- **HTF S/R Count (20 pts):** Unbroken HTF supports/resistances + multi-HTF breadth bonus.
- **S/R Closeness (15 pts):** Directional distance to nearest HTF supports/resistances.
- **Risk/Reward (25 pts):** Baseline **50/50** blended R/R (50% TP at trigger-TF `M7`, 50% TP at trigger-TF `M20`, SL at `Didi`; e.g. entry `105`, Didi `100`, M7 `115`, M20 `120` → `(2.0 + 3.0) / 2 = 2.5R`). Detailed chart page includes an interactive `M7 / M20` split slider.
- **Step & BB Signal (15 pts):** **Step 3 Reversal Confirmed (`15/15`) strictly outscores Step 1–2 Wall+Didi (`5–10/15`)**; `S3·M7` / `S4` receive `12/15`.

---

## 2. Tech Stack

- **Language:** TypeScript 5.8 (`.ts`, `.tsx`, `.mts`)
- **Framework:** Next.js 15 (App Router) + React 19
- **Styling:** Tailwind CSS 3.4 (strict v3 opacity scale: multiples of 5 or arbitrary `/[0.12]`), `lucide-react`, `clsx`, `tailwind-merge`, `class-variance-authority`
- **State:** Zustand 5 (persisted to `localStorage`)
- **Charts:** TradingView `lightweight-charts` v4.2
- **Market Data:** `yahoo-finance2` v4 (Stocks & FX) + Binance REST API (Crypto) + batch live-quote re-scoring (`/api/quotes`)
- **Automation & Hosting:** Node.js 22 (`--experimental-strip-types`), GitHub Actions (`.github/workflows/daily-scan.yml` → compact `v: 2` snapshots on orphan `scan-data` / `scan-data-beta` branches), Vercel (`smartberg.xyz` on `main`, `beta.smartberg.xyz` on `beta`).

---

## 3. Exact Commands to Run & Test

> Note: Ensure Node.js 22 is on `PATH` (locally via nvm: `PATH="/Users/bct/.nvm/versions/node/v22.22.1/bin:$PATH"`).

```bash
# Start local dev server (http://localhost:3000)
npm run dev

# TypeScript typecheck
npm run typecheck

# ESLint check
npm run lint

# Full production build (compile + typecheck + lint)
npm run build

# Run a quick local snapshot scan test (e.g. 20 stocks)
node scripts/daily-scan.mts --out scan-output --categories stocks --limit 20 --concurrency 4
```

---

## 4. Agent Rules

1. **Always run checks & tests before finishing:** Run `npm run typecheck`, `npm run lint`, and `npm run build` after code changes (and targeted unit checks when touching indicator or scoring math). Never leave broken builds or type errors.
2. **Ask before making big changes:** Always explain the plan and get explicit user approval before changing core AT.S detection rules, scoring weights, data schemas, chart visual styling (`ATSChart.tsx`), or branching/deployment architecture.
3. **Never push to Git automatically:** Leave commits/pushes for the user (provide copy-paste `git add / commit / push` snippets when helpful).
4. **Preserve Vercel limits & branding:** Keep `/api/snapshot` compact (`snapshotCodec.ts`) well under Vercel's 4.5 MB serverless limit, and preserve SmartBerg branding (`Stonks · Shitcoins · Fiat`, Dark/Day theme, Konami YOLO, `YOLO 🔪`, `PLZ HALP!`) unless asked otherwise.
