# SmartBerg Serverless Telegram Bot Setup

This bot runs **100% serverless** inside your existing SmartBerg Next.js app on **Vercel** + **GitHub Actions** (zero 24/7 server to maintain).

---

## 1. Create the Bot on Telegram (`@BotFather`)

1. Open Telegram and message **`@BotFather`**.
2. Send `/newbot`, choose a name (e.g., `SmartBerg AT.S`) and username ending in `bot` (e.g., `SmartBergATSBot`).
3. Copy the **Bot API Token** (`TELEGRAM_BOT_TOKEN`).
4. Configure group access in `@BotFather`:
   - Send `/mybots` → select your bot → **Bot Settings** → **Allow Groups** → **Enabled**.
   - Under **Group Privacy**, turn it **Off** so members can reply with numbers when modifying `/log` / `/edit` fields in the group.
5. Add `@YourBotUsername` to your existing Telegram group.

---

## 2. Connect Free Serverless Storage (Upstash Redis on Vercel)

1. Open your **Vercel Dashboard** → your SmartBerg project → **Storage** (or **Marketplace**).
2. Add **Upstash Redis** (free tier: 500k commands/month).
3. Link it to your project — Vercel automatically injects:
   - `UPSTASH_REDIS_REST_URL` (or `KV_REST_API_URL`)
   - `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_TOKEN`)

*(For local testing with `npm run dev`, if Redis env vars are unset the bot automatically falls back to `.telegram-bot-store.json`.)*

---

## 3. Add Environment Variables in Vercel

In Vercel → Project → **Settings → Environment Variables**, add:

| Variable | Description |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token from `@BotFather` |
| `TELEGRAM_WEBHOOK_SECRET` | Any random secret string (e.g. `openssl rand -hex 24`) |
| `TELEGRAM_CRON_SECRET` | Any random secret string to protect `/api/telegram/cron/*` and `/api/telegram/setup` |
| `TELEGRAM_OWNER_USER_ID` | Your numeric Telegram User ID (comma-separated if multiple owners). *Don't know it yet? Leave blank first, register the webhook, run `/whoami` in Telegram, then paste it here and redeploy.* |
| `TELEGRAM_GROUP_CHAT_ID` | *(Optional)* Your group's negative Chat ID — or simply run `/bindgroup` inside the group as an Owner/Admin |
| `TELEGRAM_WEBHOOK_BASE_URL` | Your deployed URL, e.g. `https://smartberg.xyz` (or preview branch URL for testing) |

---

## 4. Register the Webhook & Command Menu (One-Time)

After deploying this branch to Vercel, run once:

```bash
curl -X POST "https://<YOUR_VERCEL_URL>/api/telegram/setup" \
  -H "Authorization: Bearer <YOUR_TELEGRAM_CRON_SECRET>"
```

This registers `https://<YOUR_VERCEL_URL>/api/telegram/webhook` with Telegram and populates the `/` command menu.

---

## 5. Enable Automated Reports & 5-Minute Live Trade Alerts (GitHub Actions)

In your GitHub repo → **Settings → Secrets and variables → Actions**, add two repository secrets:
- `TELEGRAM_WEBHOOK_BASE_URL` = `https://smartberg.xyz` (or your test deployment URL)
- `TELEGRAM_CRON_SECRET` = same secret you set in Vercel

Once set:
- `.github/workflows/daily-scan.yml` automatically triggers the **Top 50 Stocks** report right after each scan finishes.
- `.github/workflows/telegram-monitor.yml` checks all open trades every **5 minutes** against live prices, dynamic **M7 (TP1)**, dynamic **M20 (TP2)**, and snapshotted **Didi (S/L)**.

---

## 6. Quick First Test in Your Group

1. Run `/whoami` in the group → copy your User ID into `TELEGRAM_OWNER_USER_ID` in Vercel (if not set yet).
2. Run `/bindgroup` in the group (or inside the specific Topic you want reports/alerts posted to).
3. Run `/sendreport` to test the Top 50 Stocks ranking with pagination buttons.
4. Run `/crypto` and `/forex` to test Top 10 Crypto & Forex.
5. Run `/log AAPL LONG D` (or just `/log`) to test pre-populated Entry, Didi S/L, M7, M20, edit fields, and confirm!
