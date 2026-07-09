// ─────────────────────────────────────────────────────────────────────────
//  NETWRK AI — Telegram bot
//  Live crypto prices (CoinGecko) + GPT chat + price alerts.
//
//  Set these environment variables (see .env.example):
//    TELEGRAM_TOKEN   – from @BotFather
//    OPENAI_API_KEY   – your OpenAI key
//    CG_API_KEY       – your CoinGecko PAID (Pro) key, starts with CG-
//  Optional:
//    OPENAI_MODEL     – defaults to gpt-4o-mini
// ─────────────────────────────────────────────────────────────────────────

import TelegramBot from "node-telegram-bot-api";
import fs from "fs";

// Optionally load a local .env file for local testing. On hosts like Railway the
// keys are injected directly, so dotenv isn't needed there — wrapped in try/catch
// so a missing 'dotenv' package can never crash the bot.
try { await import("dotenv/config"); } catch { /* no .env / dotenv — fine */ }

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const CG_API_KEY = process.env.CG_API_KEY;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";

// Paid CoinGecko plan → Pro base URL + Pro header.
const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CG_HEADERS = { "x-cg-pro-api-key": CG_API_KEY };

if (!TELEGRAM_TOKEN || !OPENAI_API_KEY || !CG_API_KEY) {
  console.error("Missing env vars. Need TELEGRAM_TOKEN, OPENAI_API_KEY, CG_API_KEY.");
  process.exit(1);
}

const bot = new TelegramBot(TELEGRAM_TOKEN, { polling: true });

// ── Keep the process alive no matter what ────────────────────────────────
// These handlers stop a single bad request/response from crashing the bot.
process.on("unhandledRejection", (err) => {
  console.error("unhandledRejection:", err?.message || err);
});
process.on("uncaughtException", (err) => {
  console.error("uncaughtException:", err?.message || err);
});

// Polling errors (e.g. 409 Conflict = another copy of the bot is running on
// this same token). Log instead of crashing. If you see 409, make sure only
// ONE instance is running (stop local copies / duplicate deploys).
bot.on("polling_error", (err) => {
  console.error("polling_error:", err?.code || "", err?.message || err);
});

// ── Tiny JSON persistence (chat ids + alerts) ────────────────────────────
// NOTE: on some free hosts the filesystem resets on redeploy. Fine for MVP;
// swap for a real database later if you need alerts to survive restarts.
const DB_FILE = "./data.json";
let db = { chats: {}, alerts: [], nextAlertId: 1 };
try {
  if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
} catch (e) { console.error("Could not read data.json:", e.message); }
function saveDB() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }
  catch (e) { console.error("Could not save data.json:", e.message); }
}

// ── CoinGecko helpers ────────────────────────────────────────────────────
let symbolToId = {};      // "btc" -> "bitcoin"
let coinsCache = [];      // markets list
let coinsCacheAt = 0;

async function cgFetch(path) {
  const res = await fetch(`${CG_BASE}${path}`, { headers: CG_HEADERS });
  if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
  return res.json();
}

// Refresh the top-markets list (also builds symbol→id map). Cached ~60s.
async function getMarkets() {
  if (Date.now() - coinsCacheAt < 60_000 && coinsCache.length) return coinsCache;
  const data = await cgFetch(
    "/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=false"
  );
  coinsCache = data;
  coinsCacheAt = Date.now();
  for (const c of data) if (!symbolToId[c.symbol]) symbolToId[c.symbol] = c.id;
  return data;
}

// Resolve a user-typed symbol/name to a CoinGecko id.
async function resolveId(query) {
  const q = query.toLowerCase().trim();
  await getMarkets();
  if (symbolToId[q]) return symbolToId[q];
  const byId = coinsCache.find((c) => c.id === q);
  if (byId) return byId.id;
  const byName = coinsCache.find((c) => c.name.toLowerCase() === q);
  if (byName) return byName.id;
  // Fall back to CoinGecko search for less common coins.
  try {
    const s = await cgFetch(`/search?query=${encodeURIComponent(q)}`);
    if (s.coins && s.coins[0]) return s.coins[0].id;
  } catch {}
  return null;
}

async function getPrice(id) {
  const data = await cgFetch(
    `/simple/price?ids=${id}&vs_currencies=usd&include_24hr_change=true`
  );
  return data[id]; // { usd, usd_24h_change }
}

function fmt(n) {
  if (n == null) return "?";
  if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 1) return "$" + n.toFixed(2);
  return "$" + n.toFixed(6);
}

// ── Build live market context for the AI ─────────────────────────────────
async function marketContext() {
  try {
    const m = await getMarkets();
    const top = m.slice(0, 10).map(
      (c) => `${c.symbol.toUpperCase()} $${c.current_price} (${(c.price_change_percentage_24h ?? 0).toFixed(2)}% 24h)`
    );
    return `Live prices (updated now): ${top.join(", ")}.`;
  } catch {
    return "Live price data is temporarily unavailable.";
  }
}

// ── OpenAI ───────────────────────────────────────────────────────────────
async function askGPT(userText, extraContext) {
  const system =
    "You are NETWRK AI, a specialized cryptocurrency assistant for the NETWRK ANALYTICS app. " +
    "Be concise, accurate, and current. Use the live market data provided. " +
    "Always add a brief note that this is informational only, not financial advice, when giving any market view. " +
    "If you don't have live data for something, say so instead of guessing numbers. " +
    "\n\nAbout NETWRK AG: If the user expresses interest in investing with NETWRK AG, becoming a member/client, " +
    "or getting in touch with the company, respond warmly and point them to the official channels. " +
    "Give them the website https://www.netwrkag.com and the contact email info@netwrkag.com, and encourage them " +
    "to reach out there to learn more or get started. Do NOT give generic 'do your own research' brush-offs for " +
    "these requests — be welcoming and helpful, and hand them the website and email. " +
    "You may still add the short informational-only, not-financial-advice note. " +
    "\n\nFormatting: write URLs and emails as plain text exactly like https://www.netwrkag.com and " +
    "info@netwrkag.com. Never use Markdown link syntax, brackets, or parentheses around links — " +
    "just the bare URL, so it shows once as a clean clickable link.";
  const messages = [
    { role: "system", content: system },
    { role: "system", content: extraContext },
    { role: "user", content: userText },
  ];
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model: OPENAI_MODEL, messages, temperature: 0.5 }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`OpenAI ${res.status}: ${t}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || "…";
}

// ── Commands ─────────────────────────────────────────────────────────────
bot.onText(/^\/start/, (msg) => {
  const id = msg.chat.id;
  db.chats[id] = { username: msg.chat.username || msg.chat.first_name || "" };
  saveDB();
  bot.sendMessage(
    id,
    "👋 *Welcome to NETWRK AI*\n\n" +
      "Ask me anything about crypto, or use:\n" +
      "• `/price btc` — live price\n" +
      "• `/alert eth 4000` — alert when a coin crosses a price\n" +
      "• `/myalerts` — your active alerts\n" +
      "• `/delalert 3` — delete alert #3\n\n" +
      "_Informational only, not financial advice._",
    { parse_mode: "Markdown" }
  );
});

bot.onText(/^\/price\s+(.+)/i, async (msg, m) => {
  const id = await resolveId(m[1]);
  if (!id) return bot.sendMessage(msg.chat.id, "Couldn't find that coin.");
  try {
    const p = await getPrice(id);
    const arrow = (p.usd_24h_change ?? 0) >= 0 ? "🟢" : "🔴";
    bot.sendMessage(
      msg.chat.id,
      `*${id.toUpperCase()}* ${fmt(p.usd)}  ${arrow} ${(p.usd_24h_change ?? 0).toFixed(2)}% (24h)`,
      { parse_mode: "Markdown" }
    );
  } catch {
    bot.sendMessage(msg.chat.id, "Couldn't fetch the price right now.");
  }
});

bot.onText(/^\/alert\s+(\S+)\s+([\d.,]+)/i, async (msg, m) => {
  const chatId = msg.chat.id;
  const query = m[1];
  const target = parseFloat(m[2].replace(/,/g, ""));
  if (!target || target <= 0) return bot.sendMessage(chatId, "Give a valid price, e.g. `/alert btc 65000`", { parse_mode: "Markdown" });
  const id = await resolveId(query);
  if (!id) return bot.sendMessage(chatId, "Couldn't find that coin.");
  try {
    const p = await getPrice(id);
    const direction = target >= p.usd ? "above" : "below"; // trigger when it crosses toward target
    const alert = { alertId: db.nextAlertId++, chatId, coinId: id, symbol: query.toUpperCase(), target, direction };
    db.alerts.push(alert);
    saveDB();
    bot.sendMessage(
      chatId,
      `🔔 Alert #${alert.alertId} set: notify me when *${alert.symbol}* goes *${direction}* ${fmt(target)}.\n_Current: ${fmt(p.usd)}_`,
      { parse_mode: "Markdown" }
    );
  } catch {
    bot.sendMessage(chatId, "Couldn't set the alert right now.");
  }
});

bot.onText(/^\/myalerts/i, (msg) => {
  const mine = db.alerts.filter((a) => a.chatId === msg.chat.id);
  if (!mine.length) return bot.sendMessage(msg.chat.id, "You have no active alerts. Set one with `/alert btc 65000`.", { parse_mode: "Markdown" });
  const lines = mine.map((a) => `#${a.alertId} — ${a.symbol} ${a.direction} ${fmt(a.target)}`);
  bot.sendMessage(msg.chat.id, "*Your alerts:*\n" + lines.join("\n"), { parse_mode: "Markdown" });
});

bot.onText(/^\/delalert\s+(\d+)/i, (msg, m) => {
  const alertId = parseInt(m[1], 10);
  const before = db.alerts.length;
  db.alerts = db.alerts.filter((a) => !(a.chatId === msg.chat.id && a.alertId === alertId));
  saveDB();
  bot.sendMessage(msg.chat.id, db.alerts.length < before ? `Deleted alert #${alertId}.` : "No such alert.");
});

// ── Free-form chat → GPT with live context ───────────────────────────────
bot.on("message", async (msg) => {
  const text = msg.text || "";
  if (text.startsWith("/")) return; // commands handled above
  const chatId = msg.chat.id;
  db.chats[chatId] = db.chats[chatId] || {};
  bot.sendChatAction(chatId, "typing");
  try {
    // If the user mentions a coin, add its live price to the context.
    let extra = await marketContext();
    const words = text.toLowerCase().match(/[a-z0-9]+/g) || [];
    for (const w of words.slice(0, 6)) {
      if (symbolToId[w]) {
        try {
          const p = await getPrice(symbolToId[w]);
          extra += ` ${w.toUpperCase()} is ${fmt(p.usd)} (${(p.usd_24h_change ?? 0).toFixed(2)}% 24h).`;
        } catch {}
        break;
      }
    }
    const reply = await askGPT(text, extra);
    bot.sendMessage(chatId, reply);
  } catch (e) {
    console.error("chat error:", e.message);
    bot.sendMessage(chatId, "Sorry, I couldn't answer that right now.");
  }
});

// ── Alert checker (runs every 60s) ───────────────────────────────────────
async function checkAlerts() {
  if (!db.alerts.length) return;
  const ids = [...new Set(db.alerts.map((a) => a.coinId))];
  try {
    const data = await cgFetch(
      `/simple/price?ids=${ids.join(",")}&vs_currencies=usd`
    );
    const stillActive = [];
    for (const a of db.alerts) {
      const price = data[a.coinId]?.usd;
      if (price == null) { stillActive.push(a); continue; }
      const hit =
        (a.direction === "above" && price >= a.target) ||
        (a.direction === "below" && price <= a.target);
      if (hit) {
        bot.sendMessage(
          a.chatId,
          `🚨 *${a.symbol}* is now ${fmt(price)} — crossed ${a.direction} your ${fmt(a.target)} alert (#${a.alertId}).\n_Informational only, not financial advice._`,
          { parse_mode: "Markdown" }
        );
        // one-shot alert: don't keep it after firing
      } else {
        stillActive.push(a);
      }
    }
    db.alerts = stillActive;
    saveDB();
  } catch (e) {
    console.error("alert check failed:", e.message);
  }
}
setInterval(checkAlerts, 60_000);

// Warm the coin map on boot.
getMarkets().catch(() => {});
console.log("NETWRK AI Telegram bot is running.");
