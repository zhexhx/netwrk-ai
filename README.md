# NETWRK AI — Telegram Bot

A standalone Telegram bot: live crypto prices (CoinGecko Pro), GPT-powered chat as NETWRK AI, and price alerts that push to users automatically.

## What it does
- Answers free-form crypto questions as **NETWRK AI**, grounded in live prices.
- `/price btc` — instant live price + 24h change.
- `/alert eth 4000` — pings the user when a coin crosses that price.
- `/myalerts`, `/delalert <id>` — manage alerts.
- Checks all alerts every 60 seconds and messages users when they trigger.

---

## You'll need 3 keys
1. **Telegram token** — from @BotFather (you already have this ✅).
2. **OpenAI API key** — platform.openai.com → API keys.
3. **CoinGecko key** — your paid `CG-…` key (already have it ✅).

---

## Easiest way to run it 24/7: Railway (free tier)

1. Put these files in a **GitHub repo** (create a repo, upload `index.js`, `package.json`, `README.md` — do NOT upload real keys).
2. Go to **railway.app** → sign in with GitHub → **New Project → Deploy from GitHub repo** → pick your repo.
3. In the project, open **Variables** and add:
   - `TELEGRAM_TOKEN` = your BotFather token
   - `OPENAI_API_KEY` = your OpenAI key
   - `CG_API_KEY` = your CoinGecko `CG-…` key
   - (optional) `OPENAI_MODEL` = `gpt-4o-mini`
4. Railway auto-installs and runs `npm start`. That's it — open Telegram, message your bot, send `/start`.

**Render** works the same way: New → Background Worker → connect repo → set the same environment variables → Start command `npm start`.

---

## Run it locally first (optional, to test)
```bash
# In this folder:
cp .env.example .env        # then paste your real keys into .env
npm install
# load .env into your shell (mac/linux):
export $(grep -v '^#' .env | xargs)
npm start
```
Then message your bot on Telegram and send `/start`.

---

## Notes & next steps
- **Alerts are one-shot** (they fire once, then delete). Easy to change to repeating if you want.
- **Storage** is a local `data.json`. On free hosts the filesystem can reset on redeploy, which would clear saved alerts. For production, swap it for a small database (e.g. Supabase/Postgres) — ask and I'll wire it in.
- **Cost:** Telegram is free; you pay only for OpenAI usage (tiny with `gpt-4o-mini`) and your existing CoinGecko plan.
- **Extend it:** add `/news`, liquidation-cluster alerts (tie into your heatmap logic), daily market briefings, or multi-language replies. Ask and I'll add them.
