const BOT_TOKEN = "9278238865:AAEkEfDGfXxwi5Xz3k_5Pn3BIvnnUKSzlME";
const CHAT_IDS = ["7147866072", "6414628483"];

const MIN_LEN = 7;
const MAX_LEN = 11;
const CONCURRENCY = 5;
const TIMEOUT_MS = 7000;
// Лимит бесплатного плана: 50 подзапросов на запуск.
// 36 (t.me) + 8 (fragment.com) + 2 (Telegram API) = 46
const MAX_CHECKS = 36;
const MAX_FRAGMENT = 8;
const MAX_SEEN_SIZE = 5000;

const words = (s) => [...new Set(s.toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z0-9_]/g, "")).filter(Boolean))];

const BASES = words(`
  alpha astro atom axis blaze bolt byte chrome cipher cloud cobalt comet core cosmo crypt cyber
  delta drift echo ember flux forge frost glitch halo hyper ion karma logic lumen lunar matrix
  meta mint neon nexus night nova omega onyx orbit phantom pixel prime pulse quant raven rift
  rune shadow signal solar sonic spark storm titan turbo ultra vapor vector volt vortex wave zen
`);
const PREFIXES = words(`
  go my the get neo pro top mr its hey just real true dark ultra hyper meta cyber un re
`);
const ENDS = words(`
  lab labs hub ify ly io go up on ex ix ox er zone base verse core flow craft mind nest port
  gram wire dock grid byte kit
`);
const TAILS = words(`
  v2 v3 v7 x1 x7 x9 2k7 2k9 007 404 808 911 _v2 _v3 _x7 _404 01x 77x
`);

const seen = new Set();

function remember(name) {
  seen.delete(name);
  seen.add(name);
  while (seen.size > MAX_SEEN_SIZE) seen.delete(seen.values().next().value);
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

function cvc() {
  const c = "bcdfghklmnprstvxz";
  const v = "aeiou";
  const len = Math.random() < 0.5 ? 7 : 8;
  let out = "";
  for (let i = 0; i < len; i++) out += pick(i % 3 === 1 ? v : c);
  return out;
}

const STRATEGIES = [
  () => pick(BASES) + pick(ENDS),
  () => pick(PREFIXES) + pick(BASES),
  cvc,
  () => pick(BASES) + pick(TAILS),
];

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9_]/g, "");

function isValid(name) {
  return (
    name.length >= MIN_LEN &&
    name.length <= MAX_LEN &&
    /^[a-z]/.test(name) &&
    !name.endsWith("_") &&
    !name.includes("__")
  );
}

function generate(count) {
  const out = new Set();
  for (let i = 0; out.size < count && i < count * 30; i++) {
    const name = normalize(STRATEGIES[i % STRATEGIES.length]());
    if (isValid(name) && !seen.has(name)) out.add(name);
  }
  return [...out];
}

async function fetchWithTimeout(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const body = await res.text(); // тело читается под тем же таймаутом
    return { status: res.status, ok: res.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

// "free" | "taken" | "unknown"
async function checkTelegram(name) {
  try {
    const res = await fetchWithTimeout(`https://t.me/${name}`, { headers: HEADERS, redirect: "manual" });
    if (res.status !== 200) return "unknown";
    const html = res.body;
    if (/tgme_page_title|tgme_page_photo|tgme_page_extra/.test(html)) return "taken";
    return html.includes("tgme_page") ? "free" : "unknown";
  } catch (err) {
    console.warn(`t.me ${name}: ${err.message}`);
    return "unknown";
  }
}

// Только пометка: Fragment не отсеивает находки.
async function checkFragment(name) {
  try {
    const res = await fetchWithTimeout(`https://fragment.com/username/${name}`, {
      headers: HEADERS,
      redirect: "manual",
    });
    if (res.status === 200) return "есть страница на Fragment";
    if (res.status >= 300 && res.status < 400) return "на Fragment не найден";
    return "Fragment не проверен";
  } catch (err) {
    console.warn(`fragment ${name}: ${err.message}`);
    return "Fragment не проверен";
  }
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function sendToAll(text) {
  return Promise.all(
    CHAT_IDS.map(async (chatId) => {
      try {
        const res = await fetchWithTimeout(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        });
        if (!res.ok) console.error(`Telegram ${chatId}: ${res.status} ${res.body}`);
        return { chatId, ok: res.ok, status: res.status, body: res.body };
      } catch (err) {
        console.error(`Telegram ${chatId}: ${err.message}`);
        return { chatId, ok: false, status: 0, body: String(err.message) };
      }
    })
  );
}

async function runSearch(isPing) {
  const found = [];
  let checked = 0;
  let errors = 0;
  let fragmentUsed = 0;

  await mapLimit(generate(MAX_CHECKS), CONCURRENCY, async (name) => {
    const state = await checkTelegram(name);
    if (state === "unknown") {
      errors++; // не запоминаем: ник так и не был проверен
      return;
    }
    checked++;
    remember(name);
    if (state !== "free") return;

    let note = "Fragment не проверен";
    if (fragmentUsed < MAX_FRAGMENT) {
      fragmentUsed++;
      note = await checkFragment(name);
    }
    found.push(`@${name} — ${note}\nhttps://t.me/${name}`);
  });

  let tg = [];
  if (found.length > 0) {
    tg = await sendToAll(`Возможно свободные ники (${found.length}):\n\n${found.join("\n\n")}`);
  } else if (isPing) {
    tg = await sendToAll(`Пинг: бот работает. Проверено: ${checked}, ошибок: ${errors}, найдено: 0.`);
  }

  const result = { status: "ok", checked, found: found.length, errors, tg };
  console.log(JSON.stringify({ checked, found: found.length, errors }));
  return result;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/" && url.searchParams.get("ping") === "1") {
      return Response.json(await runSearch(true));
    }
    return new Response("Not Found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSearch(false));
  },
};
