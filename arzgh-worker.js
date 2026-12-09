// ══════════════════════════════════════════════
//  arzgh price bot — Cloudflare Worker (v4, migration-ready)
//  Bindings : USERS_DB (KV)
//  Vars     : CHANNEL_ID, BOT_USERNAME, ADMIN_ID   (اختیاری؛ پیش‌فرض‌ها پایین هست)
//  Secrets  : BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, DEBUG_TOKEN,
//             BALE_BOT_TOKEN, BALE_WEBHOOK_SECRET, BALE_CHANNEL_ID, BALE_ADMIN_ID,
//             BALE_CHANNEL_USERNAME, BALE_BOT_USERNAME, TALASANJ_API_KEY (اختیاری)
//  History  : تاریخچه‌ی روزانه‌ی tgju (دلار/یورو/طلا/سکه) + کندل ساعتی والکس برای تتر
//             + نمونه‌گیری خودکار هر ۱۵ دقیقه؛ سری در همان کلید cache_state ذخیره می‌شود
// ══════════════════════════════════════════════

const DEFAULTS = {
  channelId: "@arzghchanell",
  botUsername: "arzgh_bot",
  adminId: "123411975",
};

const CFG = {
  activeHours: { start: 10, end: 22 },     // ساعت تهران
  scrapeTimeoutMs: 8000,
  apiTimeoutMs: 10000,
  cacheTtlMs: 30 * 60 * 1000,              // بعد از این مدت «قدیمی» حساب می‌شود
  cacheRefreshMs: 5 * 60 * 1000,           // حداقل فاصله‌ی scrape (کاهش نوشتن KV)
  maxAgeMs: 24 * 60 * 60 * 1000,           // قیمت قدیمی‌تر از این کلاً حذف می‌شود
  goldMaxAgeMs: 2 * 60 * 60 * 1000,        // حداکثر سن قابل قبول برای منابع طلا
  historyKeepMs: 7 * 24 * 60 * 60 * 1000,   // تاریخچه‌ی قیمت برای نمودار روند (۷ روز)
  historyPointsMax: 1200,                  // حداکثر نقطه‌ی ذخیره‌شده برای هر قیمت
  historyApiPoints: 600,                   // حداکثر نقطه‌ی برگشتی در API تاریخچه
  historySampleMs: 15 * 60 * 1000,         // حداقل فاصله‌ی نمونه‌گیری برای نمودار (حتی بدون تغییر قیمت)
  historySeedMs: 6 * 60 * 60 * 1000,       // هر ۶ ساعت تاریخچه از منبع بیرونی به‌روز/کامل شود
  historySeedBatch: 2,                     // چند نماد در هر اجرا (برای محدود ماندن CPU ورکر)
  historySeedTimeoutMs: 15000,
};

const BALE = { apiBase: "https://tapi.bale.ai" };

const channelId   = env => env.CHANNEL_ID   || DEFAULTS.channelId;
const botUsername = env => env.BOT_USERNAME || DEFAULTS.botUsername;
const adminId     = env => String(env.ADMIN_ID || DEFAULTS.adminId);
const isAdmin     = (env, id) => id != null && String(id) === adminId(env);
const bare        = s => String(s || "").replace(/^@/, "");

const TG_SOURCES = ["irancurrency", "se_pz", "do_l4", "dolar_403"];

// ترتیب مهم است: الگوهای خاص‌تر اول
const PRICE_PATTERNS = [
  { key:"usdt",    emoji:"🔵", label:"تتر",          rx:/تتر|USDT/i },
  { key:"dollar",  emoji:"💵", label:"دلار",         rx:/دلار/, exclude:/استرالیا|کانادا|هنگ\s*کنگ|سنگاپور|نیوزیلند|تتر/ },
  { key:"euro",    emoji:"💶", label:"یورو",         rx:/یورو/ },
  { key:"dirham",  emoji:"💴", label:"درهم",         rx:/درهم/ },
  { key:"pound",   emoji:"💷", label:"پوند",         rx:/پوند/ },
  { key:"lira",    emoji:"💴", label:"لیر",          rx:/لیر/ },
  { key:"yuan",    emoji:"💴", label:"یوان",         rx:/یوان/ },
  { key:"nim",     emoji:"🪙", label:"نیم سکه",      rx:/نیم\s*سکه/ },
  { key:"rob",     emoji:"🪙", label:"ربع سکه",      rx:/ربع\s*سکه/ },
  { key:"gerami",  emoji:"🪙", label:"سکه گرمی",     rx:/سکه\s*گرمی/ },
  { key:"sekke",   emoji:"🪙", label:"سکه امامی",    rx:/امامی|سکه\s*تمام/ },
  // طلا از منبع مستقل با واحد مشخص گرفته می‌شود
  { key:"gold18",  emoji:"✨", label:"طلا ۱۸ عیار",  rx:/۱۸\s*عیار|18\s*عیار/ },
  { key:"mesghal", emoji:"✨", label:"مثقال طلا",    rx:/مثقال/ },
  { key:"ons",     emoji:"🌍", label:"انس جهانی",    rx:/انس/ },
];
const GOLD_KEYS = new Set(["gold18", "mesghal", "ons"]);
const ALERT_KEYS = { دلار:"dollar", یورو:"euro", طلا:"gold18", سکه:"sekke", تتر:"usdt" };

const NOISE = [
  /https?:\/\/\S+/g, /t\.me\/\S+/g,
  /\d+\s*views/gi, /\d+\s*subscribers/gi, /channel\s*created/gi,
  /این رسانه[^.،\n]*/g, /صرفاً?\s*اعلامی[^.،\n]*/g,
  /لیست بر اساس[^.،\n]*/g, /هیچ نقشی[^.،\n]*/g,
  /قیمت‌?ها ذیل[^.،\n]*/g, /❌[^❌\n]{0,120}❌/g,
  /#[\p{L}\p{N}_]+/gu,
];

// ══════════════════════════════════════════════
//  ENTRY POINTS
// ══════════════════════════════════════════════
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (e) {
      console.error("FETCH_ERROR", e?.name, e?.message);
      await logError(env, "fetch", e?.message || "unknown");
      return new Response("Internal Server Error", { status: 500 });
    }
  }
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Bot-Api-Secret-Token, X-Debug-Token",
      "Access-Control-Max-Age": "86400"
    }});
  }

  if (request.method === "GET") {
    const debugOk = () => env.DEBUG_TOKEN && safeEqual(request.headers.get("X-Debug-Token"), env.DEBUG_TOKEN);

    if (path === "/health") {
      return jsonResponse({
        ok: true,
        telegramConfigured: !!env.BOT_TOKEN,
        telegramWebhookSecretConfigured: !!env.TELEGRAM_WEBHOOK_SECRET,
        baleConfigured: !!env.BALE_BOT_TOKEN,
        baleWebhookSecretConfigured: !!env.BALE_WEBHOOK_SECRET,
        baleChannelConfigured: !!env.BALE_CHANNEL_ID,
        baleAdminConfigured: !!env.BALE_ADMIN_ID,
        storageConfigured: !!env.USERS_DB
      });
    }
    if (path === "/prices") {
      if (!env.USERS_DB) return jsonResponse({ ok: false, error: "USERS_DB KV binding is missing" }, 503);
      try { return jsonResponse(await apiPrices(env)); }
      catch (e) {
        await logError(env, "prices", e?.message || "unknown");
        return jsonResponse({ ok: false, error: "Price service temporarily unavailable" }, 503);
      }
    }
    if (path === "/history") {
      if (!env.USERS_DB) return jsonResponse({ ok: false, error: "USERS_DB KV binding is missing" }, 503);
      try { return jsonResponse(await apiHistory(env, url)); }
      catch (e) {
        await logError(env, "history", e?.message || "unknown");
        return jsonResponse({ ok: false, error: "History temporarily unavailable" }, 503);
      }
    }
    if (path === "/debug") {
      if (!debugOk()) return new Response("Not found", { status: 404 });
      if (!env.USERS_DB) return jsonResponse({ ok: false, error: "USERS_DB KV binding is missing" }, 503);
      try { return jsonResponse(await apiDebug(env)); }
      catch (e) {
        await logError(env, "debug", e?.message || "unknown");
        return jsonResponse({ ok: false, error: "Debug request failed" }, 500);
      }
    }
    if (path === "/bale/channel-id") {
      if (!debugOk()) return new Response("Not found", { status: 404 });
      const discovered = env.USERS_DB ? await env.USERS_DB.get("bale_channel_id_discovered") : null;
      return jsonResponse({ channelId: discovered || null });
    }
    if (path === "/links") {
      return jsonResponse({
        baleChannel: env.BALE_CHANNEL_USERNAME ? `https://ble.ir/${bare(env.BALE_CHANNEL_USERNAME)}` : null,
        baleBot: env.BALE_BOT_USERNAME ? `https://ble.ir/${bare(env.BALE_BOT_USERNAME)}` : null
      });
    }
    return new Response(getLandingHTML(env), { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }

  if (request.method === "POST") {
    const isBalePath = path.startsWith("/bale/webhook/");
    const isTelegramPath = path === "/telegram/webhook";
    if (!isBalePath && !isTelegramPath) return new Response("Not found", { status: 404 });
    if (!env.USERS_DB) return new Response("Storage unavailable", { status: 503 });

    // احراز هویت قبل از خواندن بدنه
    if (isBalePath) {
      if (!env.BALE_WEBHOOK_SECRET || !safeEqual(path, `/bale/webhook/${env.BALE_WEBHOOK_SECRET}`))
        return new Response("Unauthorized", { status: 401 });
    } else {
      if (!env.TELEGRAM_WEBHOOK_SECRET || !safeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.TELEGRAM_WEBHOOK_SECRET))
        return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try { update = await request.json(); } catch { return new Response("Bad Request", { status: 400 }); }

    try {
      if (isBalePath) await handleBaleUpdate(update, env);
      else await handleUpdate(update, env, ctx);
      return new Response("OK", { status: 200 });
    } catch (e) {
      console.error("WEBHOOK_ERROR", e?.name, e?.message);
      await logError(env, "webhook", e?.message || "unknown error");
      // 200 برمی‌گردانیم تا تلگرام/بله یک آپدیتِ خراب را بی‌نهایت دوباره نفرستند
      return new Response("OK", { status: 200 });
    }
  }
  return new Response("Method Not Allowed", { status: 405 });
}

// ══════════════════════════════════════════════
//  SCHEDULED
// ══════════════════════════════════════════════
async function handleScheduled(env) {
  try {
    if (!env.USERS_DB) return;
    await runBroadcast(env, 20000).catch(e => logError(env, "broadcast", e.message));
    if (!isActiveHour()) return;
    await getPricesWithCache(env);
    const tasks = [];
    if (env.BOT_TOKEN) tasks.push(sendToChannel("telegram", env, false));
    if (env.BALE_BOT_TOKEN && env.BALE_CHANNEL_ID) tasks.push(sendToChannel("bale", env, false));
    await Promise.allSettled(tasks);
  } catch (e) { await logError(env, "scheduled", e.message); }
}

// ══════════════════════════════════════════════
//  TELEGRAM UPDATE HANDLER
// ══════════════════════════════════════════════
async function handleUpdate(update, env, ctx) {
  const from = update.message?.from?.id ?? update.callback_query?.from?.id;
  // فقط آپدیت‌های ادمین (ارسال همگانی، تنظیمات) نباید دوبار اجرا شوند؛ بقیه idempotent‌اند و نوشتن KV نمی‌خواهند.
  if (isAdmin(env, from) && update.update_id != null) {
    const key = `telegram_update_${update.update_id}`;
    if (await env.USERS_DB.get(key)) return;
    await env.USERS_DB.put(key, "1", { expirationTtl: 86400 });
  }
  await processTelegramUpdate(update, env, ctx);
}

async function processTelegramUpdate(update, env, ctx) {
  const BOT = env.BOT_TOKEN;
  const msg = update.message;
  const cb = update.callback_query;
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
  const userId = msg?.from?.id ?? cb?.from?.id;
  if (chatId == null || userId == null) return;
  if (msg && msg.chat?.type && msg.chat.type !== "private") return;

  const admin = isAdmin(env, userId);
  const text = String(msg?.text || "").trim();
  const isStart = /^\/start(?:@\w+)?(?:\s|$)/i.test(text);

  await trackUser(env, userId);

  if (cb) { await handleTgCallback(env, cb, chatId, userId, admin); return; }
  if (!msg) return;

  if (admin && await handleAdminMessage(env, ctx, msg, text, isStart)) return;

  if (!admin && !await checkAllSponsors(env, userId)) {
    await sendJoinWall(env, chatId, null); return;
  }

  if (isStart) {
    const name = escMd(msg.from?.first_name || "کاربر");
    await sendMsg(BOT, chatId, `سلام *${name}* 👋\nبه ربات نرخ لحظه‌ای خوش اومدی!`);
  }
  await sendMainMenu(BOT, chatId);
}

async function handleTgCallback(env, cb, chatId, userId, admin) {
  const BOT = env.BOT_TOKEN;
  const msgId = cb.message?.message_id;
  const d = String(cb.data || "");
  await tg(BOT, "answerCallbackQuery", { callback_query_id: cb.id });
  if (msgId == null) return;

  if (admin && d.startsWith("adm_") && await handleAdminCallback(env, d, msgId)) return;

  if (d === "check_join") {
    if (await checkAllSponsors(env, userId)) await editToMenu(BOT, chatId, msgId);
    else await sendJoinWall(env, chatId, msgId);
    return;
  }

  // همه‌ی دکمه‌های کاربر پشت عضویت اجباری هستند (قبلاً callbackها این بررسی را دور می‌زدند)
  if (!admin && !await checkAllSponsors(env, userId)) { await sendJoinWall(env, chatId, msgId); return; }

  if (d === "main_menu") { await editToMenu(BOT, chatId, msgId); return; }

  if (["dollar", "gold", "coin", "other"].includes(d)) {
    const { prices, fresh } = await getPricesWithCache(env);
    const subset = filterByCategory(prices, d);
    const stale = !fresh || isStale(prices);
    const footer = `📌 ${escMd("@" + bare(channelId(env)))}`;
    await editMsg(BOT, chatId, msgId,
      formatBotMsg(subset, d, getPersianTime(), footer) + (stale ? "\n\n⚠️ _داده قدیمی_" : ""),
      { inline_keyboard: [
        [{ text: "🔄 بروزرسانی", callback_data: d }],
        [{ text: "🏠 منوی اصلی", callback_data: "main_menu" }]
      ]});
  }
}

// ══════════════════════════════════════════════
//  ADMIN
// ══════════════════════════════════════════════
async function handleAdminMessage(env, ctx, msg, text, isStart) {
  const BOT = env.BOT_TOKEN, ADM = adminId(env);
  if (/^\/admin(?:@\w+)?$/i.test(text) || isStart) { await showAdminHome(env); return true; }

  const state = await env.USERS_DB.get("admin_state") || "none";
  if (state === "none") return false;

  if (state === "waiting_broadcast") {
    await env.USERS_DB.put("admin_state", "none");
    await startBroadcast(env, ctx, msg);
    return true;
  }
  if (state === "waiting_interval") {
    const n = parseLocalizedNumber(text);
    if (Number.isInteger(n) && n >= 5 && n <= 360) {
      await env.USERS_DB.put("cfg_interval", String(n));
      await env.USERS_DB.put("admin_state", "none");
      await sendMsg(BOT, ADM, `✅ فاصله ارسال به *${n} دقیقه* تنظیم شد.`);
      await showAdminHome(env);
    } else await sendMsg(BOT, ADM, "⚠️ عدد بین ۵ تا ۳۶۰ دقیقه وارد کن:");
    return true;
  }
  if (state === "waiting_add_sponsor") {
    const raw = text.replace(/^@/, "");
    if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(raw)) {
      await sendMsg(BOT, ADM, "⚠️ آیدی کانال معتبر نیست. مثال: @mychannel"); return true;
    }
    const ch = "@" + raw;
    const list = safeJson(await env.USERS_DB.get("cfg_sponsors"), []);
    if (!list.includes(ch)) {
      list.push(ch);
      await env.USERS_DB.put("cfg_sponsors", JSON.stringify(list));
      await sendMsg(BOT, ADM, `✅ کانال *${escMd(ch)}* اضافه شد.`);
    } else await sendMsg(BOT, ADM, "⚠️ این کانال قبلاً ثبت شده.");
    await env.USERS_DB.put("admin_state", "none");
    await showAdminHome(env);
    return true;
  }
  if (state === "waiting_alert_price") {
    const parts = text.split(/\s+/);
    const key = parts.length === 2 ? resolveAlertKey(parts[0]) : null;
    const threshold = parts.length === 2 ? parseLocalizedNumber(parts[1]) : NaN;
    if (!key) { await sendMsg(BOT, ADM, "⚠️ فرمت: `دلار 180000`\nنام‌های مجاز: دلار، یورو، طلا، سکه، تتر"); return true; }
    if (!Number.isFinite(threshold) || threshold <= 0) {
      await sendMsg(BOT, ADM, "⚠️ آستانه باید یک عدد معتبر و بزرگ‌تر از صفر باشد."); return true;
    }
    const alerts = safeJson(await env.USERS_DB.get("cfg_alerts"), []);
    alerts.push({ id: Date.now().toString(36), asset: parts[0], threshold, ts: Date.now() });
    await env.USERS_DB.put("cfg_alerts", JSON.stringify(alerts));
    await env.USERS_DB.put("admin_state", "none");
    await sendMsg(BOT, ADM, `✅ آلارم ثبت شد: *${escMd(parts[0])}* بالای *${threshold.toLocaleString("en-US")}*`);
    await showAdminHome(env);
    return true;
  }
  return false;
}

async function handleAdminCallback(env, d, msgId) {
  const BOT = env.BOT_TOKEN, ADM = adminId(env);
  const back = (cb = "adm_home") => ({ inline_keyboard: [[{ text: "🔙 بازگشت", callback_data: cb }]] });
  const cancel = cb => ({ inline_keyboard: [[{ text: "❌ لغو", callback_data: cb }]] });

  if (d === "adm_home")  { await showAdminHome(env, msgId); return true; }
  if (d === "adm_stats") { await showAdminStats(env, msgId); return true; }
  if (d === "adm_broadcast") {
    await env.USERS_DB.put("admin_state", "waiting_broadcast");
    await editMsg(BOT, ADM, msgId, "📢 *ارسال همگانی*\n\nپیام یا مدیا بفرست:", cancel("adm_home"));
    return true;
  }
  if (d === "adm_channel") { await showChannelPanel(env, msgId); return true; }
  if (d === "adm_set_interval") {
    await env.USERS_DB.put("admin_state", "waiting_interval");
    const cur = await env.USERS_DB.get("cfg_interval") || "60";
    await editMsg(BOT, ADM, msgId, `⏱ *تنظیم فاصله ارسال*\nفعلی: *${cur} دقیقه*\n\nعدد جدید (۵–۳۶۰) بفرست:`, cancel("adm_channel"));
    return true;
  }
  if (d === "adm_send_now") {
    await editMsg(BOT, ADM, msgId, "⏳ در حال ارسال...", null);
    const results = await forceSendToChannel(env);
    const ok = r => !!(r?.status === "fulfilled" && r.value?.ok);
    const lt = await env.USERS_DB.get("last_sent_time") || "—";
    const status = `تلگرام: ${env.BOT_TOKEN ? (ok(results[0]) ? "✅" : "❌") : "غیرفعال"}\nبله: ${env.BALE_BOT_TOKEN && env.BALE_CHANNEL_ID ? (ok(results[1]) ? "✅" : "❌") : "تنظیم نشده"}`;
    await editMsg(BOT, ADM, msgId, `نتیجه ارسال دستی\n${status}\n🕐 ${lt}`, back("adm_channel"));
    return true;
  }
  if (d === "adm_sponsors") { await showSponsors(env, msgId); return true; }
  if (d === "adm_add_sponsor") {
    await env.USERS_DB.put("admin_state", "waiting_add_sponsor");
    await editMsg(BOT, ADM, msgId, "➕ آیدی کانال را بفرست (مثال: @mychannel):", cancel("adm_sponsors"));
    return true;
  }
  if (d.startsWith("adm_del_sp_")) {
    const ch = d.slice("adm_del_sp_".length);
    const list = safeJson(await env.USERS_DB.get("cfg_sponsors"), []);
    await env.USERS_DB.put("cfg_sponsors", JSON.stringify(list.filter(s => s !== ch)));
    await showSponsors(env, msgId);
    return true;
  }
  if (d === "adm_logs") { await showLogs(env, msgId); return true; }
  if (d === "adm_clear_logs") {
    await env.USERS_DB.put("error_logs", "[]");
    await editMsg(BOT, ADM, msgId, "🗑 لاگ‌ها پاک شدند.", back());
    return true;
  }
  if (d === "adm_prices_now") {
    const st = await loadState(env);
    let out = `🔍 *وضعیت cache قیمت‌ها*\n_آخرین بروزرسانی: ${st.time || "—"}_\n\n`;
    for (const v of Object.values(st.prices)) {
      const age = v.ts ? Math.round((Date.now() - v.ts) / 60000) : "?";
      out += `${v.emoji} ${v.label}: *${v.price}* _(${age} دقیقه پیش)_\n`;
    }
    await editMsg(BOT, ADM, msgId, Object.keys(st.prices).length ? out : "خالی", back());
    return true;
  }
  if (d === "adm_alerts") { await showAlerts(env, msgId); return true; }
  if (d === "adm_add_alert") {
    await env.USERS_DB.put("admin_state", "waiting_alert_price");
    await editMsg(BOT, ADM, msgId, "🔔 *افزودن آلارم*\n\nبفرست: `نام_ارز عدد`\nمثال: `دلار 180000`", cancel("adm_alerts"));
    return true;
  }
  if (d.startsWith("adm_del_alert_")) {
    const idx = parseInt(d.slice("adm_del_alert_".length), 10);
    const alerts = safeJson(await env.USERS_DB.get("cfg_alerts"), []);
    if (idx >= 0 && idx < alerts.length) alerts.splice(idx, 1);
    await env.USERS_DB.put("cfg_alerts", JSON.stringify(alerts));
    await showAlerts(env, msgId);
    return true;
  }
  return false;
}

async function showAdminHome(env, msgId = null) {
  const BOT = env.BOT_TOKEN, ADM = adminId(env);
  await env.USERS_DB.put("admin_state", "none");
  const [totalU, sentC, interval, lastT, logsRaw, st] = await Promise.all([
    env.USERS_DB.get("stat_users"), env.USERS_DB.get("stat_channel_sent"),
    env.USERS_DB.get("cfg_interval"), env.USERS_DB.get("last_sent_time"),
    env.USERS_DB.get("error_logs"), loadState(env),
  ]);
  const logs = safeJson(logsRaw, []);
  const logBadge = logs.length ? ` 🔴${logs.length}` : " ✅";
  const priceBadge = isStale(st.prices) ? " ⚠️" : " ✅";
  const text =
    `🛠 *پنل مدیریت*\n━━━━━━━━━━━━━━━\n` +
    `👤 کل کاربران: *${totalU || 0}*\n📡 پیام‌های کانال: *${sentC || 0}*\n` +
    `⏱ فاصله ارسال: *${interval || 60} دقیقه*\n🕐 آخرین ارسال: *${lastT || "—"}*`;
  const kb = { inline_keyboard: [
    [{ text: "📊 آمار کامل", callback_data: "adm_stats" }, { text: `💰 cache قیمت${priceBadge}`, callback_data: "adm_prices_now" }],
    [{ text: `📋 لاگ خطا${logBadge}`, callback_data: "adm_logs" }, { text: "🔔 آلارم قیمت", callback_data: "adm_alerts" }],
    [{ text: "📢 ارسال همگانی", callback_data: "adm_broadcast" }],
    [{ text: "📡 مدیریت کانال", callback_data: "adm_channel" }],
    [{ text: "🔗 کانال‌های اسپانسر", callback_data: "adm_sponsors" }],
    [{ text: "💎 منوی کاربر", callback_data: "main_menu" }],
  ]};
  if (msgId) await editMsg(BOT, ADM, msgId, text, kb); else await sendMsg(BOT, ADM, text, kb);
}

async function showAdminStats(env, msgId) {
  const [totalU, sentC, interval, lastT] = await Promise.all([
    env.USERS_DB.get("stat_users"), env.USERS_DB.get("stat_channel_sent"),
    env.USERS_DB.get("cfg_interval"), env.USERS_DB.get("last_sent_time"),
  ]);
  const keys = await listAllKeys(env.USERS_DB, "user_last_");
  const now = Date.now();
  let active7 = 0, active1 = 0, legacyReads = 0;
  for (const k of keys) {
    let ts = k.metadata?.ts;
    if (!ts && legacyReads < 200) { ts = await env.USERS_DB.get(k.name); legacyReads++; } // کلیدهای قدیمی بدون metadata
    const t = ts ? new Date(ts).getTime() : 0;
    if (now - t < 7 * 864e5) active7++;
    if (now - t < 864e5) active1++;
  }
  const text =
    `📊 *آمار کامل*\n━━━━━━━━━━━━━━━\n👥 کل کاربران: *${totalU || 0}*\n` +
    `🟢 فعال (۲۴ ساعت): *${active1}*\n🟡 فعال (۷ روز): *${active7}*\n━━━━━━━━━━━━━━━\n` +
    `📡 پیام‌های کانال: *${sentC || 0}*\n⏱ فاصله ارسال: *${interval || 60} دقیقه*\n🕐 آخرین ارسال: *${lastT || "—"}*`;
  await editMsg(env.BOT_TOKEN, adminId(env), msgId, text, { inline_keyboard: [[{ text: "🔙 بازگشت", callback_data: "adm_home" }]] });
}

async function showChannelPanel(env, msgId) {
  const interval = clampInt(await env.USERS_DB.get("cfg_interval") || "60", 5, 360, 60);
  const lastT = await env.USERS_DB.get("last_sent_time") || "—";
  const lastTs = Number(await env.USERS_DB.get("last_sent_ts") || 0);
  const remain = Math.max(0, Math.round((lastTs + interval * 60000 - Date.now()) / 60000));
  const text =
    `📡 *مدیریت ارسال کانال*\n━━━━━━━━━━━━━━━\n🕐 آخرین ارسال: *${lastT}*\n⏱ فاصله: *${interval} دقیقه*\n` +
    `⏳ ارسال بعدی: *${remain} دقیقه دیگر*\n🌅 بازه فعال: *${CFG.activeHours.start}:00 تا ${CFG.activeHours.end}:00*\n` +
    `${isActiveHour() ? "🟢 _الان فعاله_" : "🔴 _خارج از بازه_"}`;
  await editMsg(env.BOT_TOKEN, adminId(env), msgId, text, { inline_keyboard: [
    [{ text: "⚡ ارسال الان", callback_data: "adm_send_now" }, { text: "⏱ تغییر فاصله", callback_data: "adm_set_interval" }],
    [{ text: "🔙 بازگشت", callback_data: "adm_home" }],
  ]});
}

async function showSponsors(env, msgId) {
  const list = safeJson(await env.USERS_DB.get("cfg_sponsors"), []);
  let text = `🔗 *کانال‌های اسپانسر*\n━━━━━━━━━━━━━━━\n`;
  text += list.length ? list.map((c, i) => `${i + 1}. ${escMd(c)}`).join("\n") : "_هیچ کانالی ثبت نشده_";
  const rows = list.map(c => [{ text: `🗑 حذف ${c}`, callback_data: `adm_del_sp_${c}` }]);
  rows.push([{ text: "➕ افزودن", callback_data: "adm_add_sponsor" }]);
  rows.push([{ text: "🔙 بازگشت", callback_data: "adm_home" }]);
  await editMsg(env.BOT_TOKEN, adminId(env), msgId, text, { inline_keyboard: rows });
}

async function showLogs(env, msgId) {
  const logs = safeJson(await env.USERS_DB.get("error_logs"), []);
  let text = `📋 *لاگ خطاها*\n━━━━━━━━━━━━━━━\n`;
  if (!logs.length) text += "✅ خطایی ثبت نشده";
  else logs.slice(-5).reverse().forEach(l => { text += `${escMd(l.time)} *${escMd(l.type)}*\n${escMd(l.msg)}\n\n`; });
  await editMsg(env.BOT_TOKEN, adminId(env), msgId, text, { inline_keyboard: [
    ...(logs.length ? [[{ text: "🗑 پاک کردن", callback_data: "adm_clear_logs" }]] : []),
    [{ text: "🔙 بازگشت", callback_data: "adm_home" }],
  ]});
}

async function showAlerts(env, msgId) {
  const alerts = safeJson(await env.USERS_DB.get("cfg_alerts"), []);
  let text = `🔔 *آلارم‌های قیمت*\n━━━━━━━━━━━━━━━\n`;
  text += alerts.length
    ? alerts.map((a, i) => `${i + 1}. ${escMd(a.asset)} > ${Number(a.threshold).toLocaleString("en-US")}`).join("\n")
    : "_هیچ آلارمی ثبت نشده_";
  const rows = alerts.map((a, i) => [{ text: `🗑 حذف: ${a.asset}`, callback_data: `adm_del_alert_${i}` }]);
  rows.push([{ text: "➕ افزودن آلارم", callback_data: "adm_add_alert" }]);
  rows.push([{ text: "🔙 بازگشت", callback_data: "adm_home" }]);
  await editMsg(env.BOT_TOKEN, adminId(env), msgId, text, { inline_keyboard: rows });
}

// ══════════════════════════════════════════════
//  BROADCAST (چانک‌شده؛ با cron ادامه پیدا می‌کند)
// ══════════════════════════════════════════════
async function startBroadcast(env, ctx, message) {
  const p = await sendMsg(env.BOT_TOKEN, adminId(env), "⏳ ارسال همگانی شروع شد...");
  const job = { mid: message.message_id, chat: message.chat.id, pId: p?.result?.message_id, cursor: null, ok: 0, fail: 0, lockUntil: 0 };
  await env.USERS_DB.put("broadcast_job", JSON.stringify(job));
  const run = runBroadcast(env, 25000).catch(e => logError(env, "broadcast", e.message));
  if (ctx?.waitUntil) ctx.waitUntil(run); else await run;
}

async function runBroadcast(env, budgetMs) {
  const job = safeJson(await env.USERS_DB.get("broadcast_job"), null);
  if (!job || (job.lockUntil && job.lockUntil > Date.now())) return;
  const BOT = env.BOT_TOKEN, ADM = adminId(env);
  const started = Date.now();
  const save = async lock => { job.lockUntil = lock; await env.USERS_DB.put("broadcast_job", JSON.stringify(job)); };
  await save(Date.now() + budgetMs + 15000);

  while (Date.now() - started < budgetMs) {
    const page = await env.USERS_DB.list({ prefix: "user_", limit: 100, ...(job.cursor ? { cursor: job.cursor } : {}) });
    const ids = page.keys.map(k => k.name).filter(n => !n.startsWith("user_last_")).map(n => n.slice(5)).filter(id => id !== ADM);
    for (let i = 0; i < ids.length; i += 20) {
      const rs = await Promise.all(ids.slice(i, i + 20).map(uid =>
        tg(BOT, "copyMessage", { chat_id: uid, from_chat_id: job.chat, message_id: job.mid })));
      rs.forEach(r => r?.ok ? job.ok++ : job.fail++);
      await sleep(1000); // ~۲۰ پیام در ثانیه؛ زیر محدودیت تلگرام
    }
    job.cursor = page.list_complete ? null : page.cursor;
    if (page.list_complete) {
      await env.USERS_DB.delete("broadcast_job");
      if (job.pId) await editMsg(BOT, ADM, job.pId, `✅ *ارسال همگانی تموم شد*\n\n✅ ${job.ok}  ❌ ${job.fail}`,
        { inline_keyboard: [[{ text: "🔙 پنل مدیریت", callback_data: "adm_home" }]] });
      return;
    }
    await save(Date.now() + budgetMs + 15000);
    if (job.pId) await editMsg(BOT, ADM, job.pId, `⏳ در حال ارسال...\n\n✅ ${job.ok}  ❌ ${job.fail}`);
  }
  await save(0); // آزاد می‌شود تا اجرای بعدی cron ادامه بدهد
}

// ══════════════════════════════════════════════
//  PRICE CORE
// ══════════════════════════════════════════════
let refreshPromise = null; // جلوگیری از scrape هم‌زمان داخل یک isolate (بدون نوشتن KV)

async function loadState(env) {
  const s = safeJson(await env.USERS_DB.get("cache_state"), null);
  if (s && s.prices && typeof s.prices === "object") return { prices: s.prices, lastFetch: Number(s.lastFetch) || 0, time: s.time || null, history: s.history && typeof s.history === "object" ? s.history : {}, seeded: s.seeded && typeof s.seeded === "object" ? s.seeded : {} };
  return { prices: {}, lastFetch: 0, time: null, history: {}, seeded: {} };
}

async function getPricesWithCache(env, force = false) {
  const state = await loadState(env);
  const has = Object.keys(state.prices).length > 0;
  const needsSeed = Object.keys(HISTORY_SEED_SYMBOLS).some(k => !state.seeded?.[k] || Date.now() - Number(state.seeded[k]) >= CFG.historySeedMs);
  const due = force || !has || needsSeed || Date.now() - state.lastFetch >= CFG.cacheRefreshMs;
  if (!due) return { prices: state.prices, fresh: !isStale(state.prices), time: state.time };

  if (!refreshPromise) refreshPromise = refreshPrices(env, state).finally(() => { refreshPromise = null; });
  try {
    const out = await refreshPromise;
    return { prices: out.prices, fresh: !isStale(out.prices), time: out.time };
  } catch (e) {
    await logError(env, "refresh", e?.message || "unknown");
    return { prices: state.prices, fresh: false, time: state.time };
  }
}

async function refreshPrices(env, state) {
  const fresh = await fetchAndParse(env);
  const now = Date.now();
  const merged = { ...state.prices };
  delete merged.goldmelt; // کلید منسوخ
  for (const [k, v] of Object.entries(fresh || {})) {
    const ts = Number(v.ts) || now;
    if (!merged[k] || ts >= Number(merged[k].ts || 0)) merged[k] = { ...v, ts };
  }
  for (const [k, v] of Object.entries(merged)) if (!v?.ts || now - v.ts > CFG.maxAgeMs) delete merged[k];

  // تاریخچه از منبع بیرونی پر/تازه می‌شود (tgju برای ارز و طلا/سکه، والکس برای تتر)
  const seed = await seedHistory(state.history || {}, state.seeded || {}, now).catch(() => null);
  const history = updateHistory(seed ? seed.history : state.history, merged, now);
  const seeded = seed ? seed.seeded : (state.seeded || {});
  for (const [k, v] of Object.entries(merged)) {
    const tr = computeTrend(history[k], v, now);
    if (tr) v.trend = tr; else delete v.trend;
  }

  const time = fresh ? getPersianTime() : state.time;
  await env.USERS_DB.put("cache_state", JSON.stringify({ prices: merged, lastFetch: now, time, history, seeded }));
  if (fresh) await checkAlerts(env, merged);
  return { prices: merged, time };
}

const GOLD_FROM_TG = new Set(["gold18", "mesghal"]);

async function fetchAndParse(env) {
  const results = await Promise.allSettled(TG_SOURCES.map(s => scrapeTg(s)));
  const best = {};     // ارز و سکه از کانال‌ها
  const tgGold = {};   // طلا از کانال‌ها (فقط به‌عنوان پشتیبان و پس از اعتبارسنجی)
  const now = Date.now();
  for (const r of results) {
    if (r.status !== "fulfilled" || !r.value) continue;
    for (const m of r.value.slice(-12)) {
      const ts = m.ts ?? now;
      if (now - ts > CFG.maxAgeMs || ts > now + 5 * 60000) continue;
      for (const [k, v] of Object.entries(extractPrices(m.text, true))) {
        const target = GOLD_FROM_TG.has(k) ? tgGold : GOLD_KEYS.has(k) ? null : best;
        if (!target) continue;
        // جدیدترین پیام بین همه‌ی کانال‌ها برنده است
        if (!target[k] || ts > target[k].ts) target[k] = { ...v, ts, source: "Telegram" };
      }
    }
  }

  // ─── طلا: ۱) منابع مستقیم  ۲) انس جهانی رایگان  ۳) کانال‌ها (با اعتبارسنجی)  ۴) محاسبه‌ی تقریبی ───
  const gold = { ...((await fetchGoldPricesFromEnv(env).catch(() => null)) || {}) };
  if (!gold.ons) {
    const o = await fetchGlobalOunce().catch(() => null);
    if (o) gold.ons = o;
  }
  const expected = expectedGram18(gold.ons, best.dollar);   // تومان/گرم، فقط برای اعتبارسنجی یا تخمین

  if (!gold.gold18) {
    const c = tgGold.gold18;
    const cv = c ? parseLocalizedNumber(c.price) : NaN;
    if (c && expected && Math.abs(cv - expected) / expected <= 0.15) {
      gold.gold18 = { ...c, unit: "تومان/گرم" };
    } else if (expected) {
      gold.gold18 = {
        key: "gold18", emoji: "✨", label: "طلا ۱۸ عیار", price: Math.round(expected).toLocaleString("en-US"),
        dir: "", change: "", unit: "تومان/گرم (تقریبی)", ts: Math.min(gold.ons.ts, best.dollar.ts), source: "Derived"
      };
    }
  }
  if (!gold.mesghal && tgGold.mesghal && gold.gold18) {
    const mv = parseLocalizedNumber(tgGold.mesghal.price);
    const g = parseLocalizedNumber(gold.gold18.price);
    const ratio = mv / g;
    if (ratio >= 4.0 && ratio <= 4.8) gold.mesghal = { ...tgGold.mesghal, unit: "تومان/مثقال" };
  }

  if (Object.keys(gold).length) Object.assign(best, gold);
  else await logGoldMissing(env);
  return Object.keys(best).length ? best : null;
}

// انس جهانی از gold-api.com (رایگان، بدون کلید)
async function fetchGlobalOunce() {
  const r = await fetchTextWithTimeout("https://api.gold-api.com/price/XAU", "application/json");
  if (!r?.text) return null;
  let data; try { data = JSON.parse(r.text); } catch { return null; }
  const v = Number(data?.price);
  if (!Number.isFinite(v) || v < 100 || v > 20000) return null;
  return {
    key: "ons", emoji: "🌍", label: "انس جهانی", price: v.toLocaleString("en-US", { maximumFractionDigits: 2 }),
    dir: "", change: "", unit: "دلار/اونس", ts: Date.now(), source: "GoldAPI"
  };
}

// طلا ۱۸ عیار (تومان/گرم) از انس جهانی × دلار آزاد؛ ۳۱.۱۰۳۵ گرم در هر اونس، ۷۵٪ خلوص
function expectedGram18(ons, dollar) {
  const o = ons ? parseLocalizedNumber(ons.price) : NaN;
  const d = dollar ? parseLocalizedNumber(dollar.price) : NaN;
  if (!Number.isFinite(o) || !Number.isFinite(d) || o < 100 || d < 1000) return null;
  return (o * d / 31.1035) * 0.75;
}

let lastGoldLogAt = 0;
async function logGoldMissing(env) {
  if (Date.now() - lastGoldLogAt < 3600000) return;
  lastGoldLogAt = Date.now();
  await logError(env, "gold_source", "No fresh gold data from Talasanj/NerkhAra (page format or freshness check failed)");
}

async function fetchGoldPricesFromEnv(env) {
  if (env?.TALASANJ_API_KEY) {
    const data = await fetchTalasanj(env.TALASANJ_API_KEY);
    if (data) return data;
  }
  return fetchNerkhAraGold();
}

const tsOk = (t, maxAge) => Number.isFinite(t) && Date.now() - t <= maxAge && t <= Date.now() + 5 * 60000;

async function fetchTalasanj(apiKey) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CFG.scrapeTimeoutMs);
  try {
    const response = await fetch("https://talasanj.info/api/v1/prices?unit=toman", {
      headers: { "Authorization": `Bearer ${apiKey}`, "X-Client-Name": "ArzghPriceBot", "X-Client-Url": "https://t.me/arzghchanell", "Accept": "application/json" },
      signal: ctrl.signal
    });
    if (!response.ok) return null;
    const data = await response.json();
    const p = data?.prices || {};
    const ts = Date.parse(data?.updated_at || "");
    if (!tsOk(ts, CFG.goldMaxAgeMs)) return null;
    const out = {};
    const add = (key, item, label, emoji, unit, min, max) => {
      const value = Number(item?.price);
      if (!Number.isFinite(value) || value < min || value > max) return;
      const ch = Number(item?.change_pct);
      out[key] = {
        key, emoji, label, price: Math.round(value).toLocaleString("en-US"), dir: "",
        change: Number.isFinite(ch) ? `${ch > 0 ? "▲ +" : ch < 0 ? "▼ " : ""}${Math.abs(ch).toFixed(2)}%` : "",
        unit, ts, source: "Talasanj", sourceUrl: "https://talasanj.info"
      };
    };
    add("gold18", p.gram18, "طلا ۱۸ عیار", "✨", "تومان/گرم", 100000, 500000000);
    add("mesghal", p.mazaneh, "مثقال طلا", "✨", "تومان/مثقال", 100000, 3000000000);
    add("ons", p.ounce, "انس جهانی", "🌍", "دلار/اونس", 100, 20000);
    return out.gold18 ? out : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

async function fetchNerkhAraGold() {
  const [p1, p2] = await Promise.all([
    fetchTextWithTimeout("https://nerkhara.com/en/tala-18-ayar/"),
    fetchTextWithTimeout("https://nerkhara.com/en/tala/"),
  ]);
  const out = {};

  // هر صفحه مستقل پردازش می‌شود؛ خرابی یکی دیگری را از بین نمی‌برد
  if (p1?.text) {
    const detail = htmlToPlainText(p1.text);
    const ts = parseNerkhAraUpdatedAt(detail);
    const m = textAfter(detail, "18-carat gold, per gram price today", 1200).match(/([\d,]{6,})\s*Toman/i);
    const v = m ? parseStrictPrice(m[1]) : null;
    if (tsOk(ts, CFG.goldMaxAgeMs) && v && v >= 100000 && v <= 500000000) {
      out.gold18 = { key: "gold18", emoji: "✨", label: "طلا ۱۸ عیار", price: v.toLocaleString("en-US"), dir: "", change: "",
        unit: "تومان/گرم", ts, source: "NerkhAra", sourceUrl: "https://nerkhara.com/en/tala-18-ayar/" };
    }
  }
  if (p2?.text) {
    const overview = htmlToPlainText(p2.text);
    const ts = parseNerkhAraUpdatedAt(overview);
    if (tsOk(ts, CFG.goldMaxAgeMs)) {
      const mm = overview.match(/Gold\s+mesghal[\s\S]{0,100}?([\d,]{6,})\s*Toman/i);
      const mv = mm ? parseStrictPrice(mm[1]) : null;
      if (mv && mv >= 100000 && mv <= 3000000000) {
        out.mesghal = { key: "mesghal", emoji: "✨", label: "مثقال طلا", price: mv.toLocaleString("en-US"), dir: "", change: "",
          unit: "تومان/مثقال", ts, source: "NerkhAra", sourceUrl: "https://nerkhara.com/en/tala/" };
      }
      const om = overview.match(/Gold,\s*troy\s+ounce[\s\S]{0,100}?([\d,.]{3,})\s*USD/i);
      const ov = om ? Number(om[1].replace(/,/g, "")) : NaN;
      if (Number.isFinite(ov) && ov >= 100 && ov <= 20000) {
        out.ons = { key: "ons", emoji: "🌍", label: "انس جهانی", price: ov.toLocaleString("en-US", { maximumFractionDigits: 2 }), dir: "", change: "",
          unit: "دلار/اونس", ts, source: "NerkhAra", sourceUrl: "https://nerkhara.com/en/tala/" };
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

async function fetchTextWithTimeout(url, accept = "text/html", timeoutMs = CFG.scrapeTimeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ArzghPriceBot/4.0)", "Accept": accept, "Accept-Language": "en-US,en;q=0.9" },
      signal: ctrl.signal
    });
    return r.ok ? { text: await r.text() } : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

function htmlToPlainText(html) {
  const cp = (n, base) => { const c = parseInt(n, base); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : " "; };
  return String(html || "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h1|h2|h3|table)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ").replace(/&[rl]lm;/gi, "")
    .replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => cp(n, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => cp(n, 16))
    .replace(/[ \t]+/g, " ").replace(/\n\s*/g, "\n").trim();
}

function textAfter(text, needle, maxChars = 1000) {
  const i = String(text || "").toLowerCase().indexOf(String(needle).toLowerCase());
  return i < 0 ? "" : text.slice(i + needle.length, i + needle.length + maxChars);
}

function parseNerkhAraUpdatedAt(text) {
  const m = String(text || "").match(/Last updated\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s+UTC/i);
  if (!m) return null;
  const ts = Date.parse(`${m[1]}T${m[2]}:00Z`);
  return Number.isFinite(ts) ? ts : null;
}

function parseStrictPrice(value) {
  const n = String(value || "").replace(/[٬،,]/g, "").replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d));
  if (!/^\d{5,}$/.test(n)) return null;
  const v = Number(n);
  return Number.isSafeInteger(v) ? v : null;
}

// اولین عدد «شبیه قیمت» در یک خط (تاریخ/ساعت/سال را رد می‌کند)
function pickPrice(part) {
  const re = /[\d\u06F0-\u06F9][\d\u06F0-\u06F9,،]*[\d\u06F0-\u06F9]/g;
  let m;
  while ((m = re.exec(part))) {
    const before = part[m.index - 1] || "";
    const after = part[m.index + m[0].length] || "";
    if (/[\/:.]/.test(before) || /[\/:]/.test(after)) continue;
    const hasSep = /[,،]/.test(m[0]);
    const digits = m[0].replace(/[,،]/g, "").length;
    if (!hasSep && digits < 5) continue;
    const n = parseLocalizedNumber(m[0]);
    if (Number.isFinite(n) && n >= 1000) return m[0].replace(/،/g, ",");
  }
  return null;
}

function extractPrices(raw, includeGold = false) {
  let text = String(raw || "");
  for (const rx of NOISE) text = text.replace(rx, "");
  text = text.replace(/[\u200c\u200f\u200e]/g, "").replace(/[ \t]+/g, " ").trim();
  const parts = (text.includes("|") ? text.split("|") : text.split("\n")).map(s => s.trim()).filter(s => s.length > 3);

  const found = {};
  for (const part of parts) {
    if (!/[\d\u06F0-\u06F9]/.test(part)) continue;
    const p = PRICE_PATTERNS.find(p => (includeGold || !GOLD_KEYS.has(p.key)) && p.rx.test(part) && !(p.exclude && p.exclude.test(part)));
    if (!p || found[p.key]) continue;
    const price = pickPrice(part);
    if (!price) continue;
    const dir = /خرید/.test(part) ? " خرید" : /فروش/.test(part) ? " فروش" : "";
    const cm = part.match(/([▲▼🔺🔻↑↓][^\s|،\n]{0,15})/u);
    const change = cm ? " " + cm[1].replace(/[*_`\[\]\\]/g, "") : "";
    found[p.key] = { key: p.key, emoji: p.emoji, label: p.label, price, dir, change };
  }
  return found;
}

async function scrapeTg(source) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), CFG.scrapeTimeoutMs);
  try {
    const r = await fetch("https://t.me/s/" + encodeURIComponent(source), {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; PriceBot/2.0)", "Accept": "text/html", "Accept-Language": "fa,en;q=0.9" },
      signal: ctrl.signal
    });
    if (!r.ok) return null;
    const html = await r.text();
    const out = [];
    for (const block of html.split("tgme_widget_message_wrap").slice(1)) {
      // فقط متن اصلی پیام (نه پیش‌نمایش ریپلای که کلاس مشابه دارد)
      const tm = block.match(/<div class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/);
      if (!tm) continue;
      const text = htmlToPlainText(tm[1]);
      if (text.length <= 10) continue;
      const dm = block.match(/<time[^>]*datetime="([^"]+)"/);
      const ts = dm ? Date.parse(dm[1]) : NaN;
      out.push({ text, ts: Number.isFinite(ts) ? ts : null });
    }
    return out.length ? out : null;
  } catch { return null; } finally { clearTimeout(tid); }
}

function isStale(prices) {
  const entries = Object.values(prices || {});
  if (!entries.length) return true;
  // فقط کلیدهای اصلی تعیین‌کننده‌اند؛ یک قیمت کم‌رفت‌وآمد (مثل یوان) کل داده را قدیمی نمی‌کند
  const core = ["dollar", "gold18"].map(k => prices[k]).filter(Boolean);
  const list = core.length ? core : entries;
  const ts = list.map(p => Number(p?.ts || 0));
  return Date.now() - Math.min(...ts) > CFG.cacheTtlMs;
}

// ─── روند قیمت (تاریخچه به‌صورت نقطه‌های تغییر داخل همان کلید cache_state ذخیره می‌شود؛ بدون نوشتن اضافه) ───
const TREND_WINDOWS = {
  h1: 60 * 60 * 1000,        // ۱ ساعت
  h6: 6 * 60 * 60 * 1000,    // ۶ ساعت
  d1: 24 * 60 * 60 * 1000,   // ۱ روز
  d7: 7 * 24 * 60 * 60 * 1000, // ۷ روز
};

// ─── تاریخچه‌ی بیرونی: ارز/طلا/سکه از تاریخچه‌ی روزانه‌ی tgju (تومانی، عمومی، بدون کلید)
//     و تتر از کندل ساعتی والکس (تومانی، عمومی) ───
const HISTORY_SEED_URL = "https://raw.githubusercontent.com/hidevs/tabloo/main/data/history/";
const HISTORY_SEED_SYMBOLS = {
  dollar:  "USD_IRR_FREE",
  euro:    "EUR_IRR_FREE",
  pound:   "GBP_IRR_FREE",
  dirham:  "AED_IRR_FREE",
  lira:    "TRY_IRR_FREE",
  yuan:    "CNY_IRR_FREE",
  sekke:   "COIN_EMAMI_IRR",
  nim:     "COIN_HALF_IRR",
  rob:     "COIN_QUARTER_IRR",
  gerami:  "COIN_GRAMI_IRR",
  gold18:  "GOLD_18K_IRR",
  mesghal: "GOLD_MESGHAL_IRR",
};
const WALLEX_USDT_URL = "https://api.wallex.ir/v1/udf/history?symbol=USDTTMN&resolution=60";

async function seedHistory(prevHistory, seededAt, now) {
  const keep = now - CFG.historyKeepMs;
  const history = { ...prevHistory };
  const seeded = { ...seededAt };
  const isDue = k => !seeded[k] || now - Number(seeded[k]) >= CFG.historySeedMs;

  // فقط چند نماد در هر بار تا CPU ورکر بالا نرود
  const due = Object.keys(HISTORY_SEED_SYMBOLS).filter(isDue).slice(0, CFG.historySeedBatch);
  if (due.length) {
    const rowsList = await Promise.all(due.map(k => fetchSeedSeries(HISTORY_SEED_SYMBOLS[k]).catch(() => null)));
    due.forEach((k, i) => {
      seeded[k] = now; // حتی در خطا، شش ساعت بعد دوباره تلاش می‌شود
      if (rowsList[i] && rowsList[i].length) history[k] = mergeSeries(history[k], rowsList[i], keep);
    });
  }
  if (isDue("usdt")) {
    seeded.usdt = now;
    const rows = await fetchWallexSeries(now).catch(() => null);
    if (rows && rows.length) history.usdt = mergeSeries(history.usdt, rows, keep);
  }
  return { history, seeded };
}

async function fetchSeedSeries(symbol) {
  const r = await fetchTextWithTimeout(HISTORY_SEED_URL + symbol + ".json", "application/json", CFG.historySeedTimeoutMs);
  const data = safeJson(r?.text, null);
  const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : null;
  if (!rows) return null;
  const out = [];
  for (const c of rows) {
    const ts = Date.parse(c?.t || "");
    const v = Number(c?.close);
    if (Number.isFinite(ts) && Number.isFinite(v) && v > 0) out.push([ts, v]);
  }
  return out;
}

async function fetchWallexSeries(now) {
  const from = Math.floor((now - CFG.historyKeepMs) / 1000);
  const to = Math.floor(now / 1000);
  const r = await fetchTextWithTimeout(`${WALLEX_USDT_URL}&from=${from}&to=${to}`, "application/json", CFG.historySeedTimeoutMs);
  const d = safeJson(r?.text, null);
  if (!d || !Array.isArray(d.t) || !Array.isArray(d.c)) return null;
  const out = [];
  for (let i = 0; i < d.t.length; i++) {
    const ts = Number(d.t[i]) * 1000;
    const v = Number(d.c[i]);
    if (Number.isFinite(ts) && Number.isFinite(v) && v > 0) out.push([ts, v]);
  }
  return out;
}

// ادغام نمونه‌های خودمان با نمونه‌های منبع (بدون تکرار زمان، مرتب، در بازه‌ی نگهداری)
function mergeSeries(existing, rows, keep) {
  const map = new Map();
  const add = (ts, v) => {
    const t = Number(ts), val = Number(v);
    if (Number.isFinite(t) && Number.isFinite(val) && val > 0 && t >= keep) map.set(t, val);
  };
  for (const p of Array.isArray(existing) ? existing : []) add(p?.[0], p?.[1]);
  for (const p of Array.isArray(rows) ? rows : []) add(p?.[0], p?.[1]);
  return [...map.entries()].sort((a, b) => a[0] - b[0]).slice(-CFG.historyPointsMax);
}

function updateHistory(prev, prices, now) {
  const hist = {};
  const cutoff = now - CFG.historyKeepMs;
  for (const [k, v] of Object.entries(prices)) {
    const cur = parseLocalizedNumber(v.price);
    const arr = Array.isArray(prev?.[k]) ? prev[k].slice() : [];
    if (Number.isFinite(cur)) {
      const last = arr[arr.length - 1];
      // نمونه‌گیری با «زمان مشاهده» تا یک سری زمانی واقعی ساخته شود؛
      // قبلاً فقط تغییر قیمت و زمانِ پیام منبع ثبت می‌شد و نمودار خالی می‌ماند.
      if (!last) arr.push([now, cur]);
      else if (last[1] !== cur) arr.push([now, cur]);
      else if (now - Number(last[0]) >= CFG.historySampleMs) arr.push([now, cur]);
    }
    // قدیمی‌ها حذف می‌شوند، ولی جدیدترین نمونه‌ی قبل از cutoff نگه داشته می‌شود تا مبنای مقایسه بماند
    let i = 0;
    while (i + 1 < arr.length && arr[i + 1][0] <= cutoff) i++;
    hist[k] = arr.slice(Math.max(i, arr.length - CFG.historyPointsMax));
  }
  return hist;
}

function sampleAt(samples, t) {
  let r = null;
  for (const p of samples || []) { if (Number(p[0]) <= t) r = p; else break; }
  return r;
}

function valueAt(samples, t) {
  const r = sampleAt(samples, t);
  return r ? Number(r[1]) : null;
}

function computeTrend(samples, price, now) {
  const cur = parseLocalizedNumber(price?.price);
  if (!Number.isFinite(cur) || !samples?.length) return null;
  const first = samples[0];
  const trackedMs = now - Number(first?.[0] || now);
  const out = {};
  for (const [name, win] of Object.entries(TREND_WINDOWS)) {
    const target = now - win;
    const hit = sampleAt(samples, target);
    // نمونه پایه نباید بی‌اندازه قدیمی باشد (مثلاً با تاریخچه‌ی روزانه، «۱ ساعت» نباید با کف قیمت دیروز ساخته شود)
    const tolerance = Math.max(win * 0.25, 30 * 60 * 1000);
    let base = hit && target - Number(hit[0]) <= tolerance ? Number(hit[1]) : null;
    let partial = false;
    // تا وقتی تاریخچه به اندازه‌ی کل بازه نیست، مبدأ را اولین نمونه‌ی ثبت‌شده می‌گذاریم
    if ((!base || base <= 0) && first && Number(first[1]) > 0 && trackedMs >= 10 * 60 * 1000 && trackedMs < win) {
      base = Number(first[1]);
      partial = true;
    }
    if (!base || base <= 0) { out[name] = null; continue; }
    out[name] = {
      pct: Math.round(((cur - base) / base) * 10000) / 100,
      abs: Math.round((cur - base) * 100) / 100,
      ...(partial ? { partial: true } : {}),
    };
  }
  return Object.values(out).some(Boolean) ? out : null;
}

// ─── جهت روند برای کانال و ربات: فقط «صعودی/نزولی» (درصد و میزان نوسان فقط در سایت) ───
function trendWord(p) {
  const t = p?.trend || {};
  const ref = t.d1 || t.h1 || t.h6 || t.d7;
  const pct = Number(ref?.pct);
  if (Number.isFinite(pct)) return pct > 0 ? "📈 صعودی" : pct < 0 ? "📉 نزولی" : "▬ ثابت";
  const c = String(p?.change || "");
  if (/[▲🔺↑]/.test(c)) return "📈 صعودی";
  if (/[▼🔻↓]/.test(c)) return "📉 نزولی";
  return "";
}

// ─── Alerts ───
function resolveAlertKey(asset) {
  return ALERT_KEYS[asset] || (PRICE_PATTERNS.some(p => p.key === asset) ? asset : null);
}

async function checkAlerts(env, prices) {
  try {
    const alerts = safeJson(await env.USERS_DB.get("cfg_alerts"), []);
    if (!alerts.length || !env.BOT_TOKEN) return;
    for (let i = 0; i < alerts.length; i++) {
      const a = alerts[i];
      const key = resolveAlertKey(a.asset);
      if (!key || !prices[key]) continue;
      const val = parseLocalizedNumber(prices[key].price);
      if (!Number.isFinite(val) || val < Number(a.threshold)) continue;
      const marker = `alert_sent_${a.id || i}_${Math.floor(Number(a.threshold))}`;
      if (await env.USERS_DB.get(marker)) continue;
      const r = await sendMsg(env.BOT_TOKEN, adminId(env),
        `🔔 *آلارم قیمت*\n${prices[key].emoji} ${escMd(a.asset)} به *${prices[key].price}* رسید!\n_(آستانه: ${Number(a.threshold).toLocaleString("en-US")})_`);
      if (r?.ok) await env.USERS_DB.put(marker, String(Date.now()), { expirationTtl: 86400 });
    }
  } catch (e) { await logError(env, "alerts", e.message); }
}

// ─── Format ───
function filterByCategory(prices, cat) {
  const map = {
    dollar: ["dollar", "usdt"],
    gold:   ["gold18", "mesghal", "ons"],
    coin:   ["sekke", "nim", "rob", "gerami"],
    other:  ["euro", "dirham", "pound", "lira", "yuan"],
  };
  const out = {};
  for (const k of map[cat] || Object.keys(prices)) if (prices[k]) out[k] = prices[k];
  return out;
}

function priceRow(p, bold = false) {
  const val = bold ? `*${p.price}*` : p.price;
  const dir = p.dir ? ` (${String(p.dir).trim()})` : "";
  const word = trendWord(p);
  const chg = word ? ` | ${word}` : "";
  return `${p.label}${dir}: ${val}${p.unit ? ` ${p.unit}` : ""}${chg}`;
}

function formatChannelMsg(prices, time, date, fresh, channelTag = "") {
  const CATS = [
    { keys: ["dollar", "usdt", "euro", "dirham", "pound", "lira", "yuan"], title: "💱 ارز" },
    { keys: ["gold18", "mesghal", "ons"], title: "✨ طلا" },
    { keys: ["sekke", "nim", "rob", "gerami"], title: "🪙 سکه" },
  ];
  const staleNote = !fresh || isStale(prices) ? "\n⚠️ _داده قدیمی_" : "";
  let out = `📊 *قیمت لحظه‌ای بازار*\n`;
  for (const cat of CATS) {
    const rows = cat.keys.filter(k => prices[k]).map(k => priceRow(prices[k]));
    if (rows.length) out += `\n*${cat.title}*\n${rows.join("\n")}\n`;
  }
  out += `\n━━━━━━━━━━━━━━━\n🕐 ${time}  |  📅 ${date}${channelTag ? `\n📌 ${channelTag}` : ""}`;
  return out + staleNote;
}

function formatBotMsg(prices, cat, time, footer = "") {
  if (!Object.keys(prices).length) return "🛑 اطلاعات یافت نشد.";
  const rows = Object.values(prices).map(p => priceRow(p, true));
  return rows.join("\n") + `\n\n🕐 ${time}${footer ? `\n${footer}` : ""}`;
}

// ─── ارسال به کانال ───
async function forceSendToChannel(env) {
  await getPricesWithCache(env); // cache یک‌بار آماده می‌شود تا دو مقصد رقابت نکنند
  return Promise.allSettled([
    env.BOT_TOKEN ? sendToChannel("telegram", env, true) : Promise.resolve(null),
    env.BALE_BOT_TOKEN && env.BALE_CHANNEL_ID ? sendToChannel("bale", env, true) : Promise.resolve(null),
  ]);
}

async function sendToChannel(platform, env, force = false) {
  const isBale = platform === "bale";
  const token = isBale ? env.BALE_BOT_TOKEN : env.BOT_TOKEN;
  const chan = isBale ? env.BALE_CHANNEL_ID : channelId(env);
  if (!token || !chan) return { ok: false, skipped: true };
  const key = isBale ? "bale" : "telegram";
  const interval = clampInt(await env.USERS_DB.get(isBale ? "bale_cfg_interval" : "cfg_interval") || "60", 5, 360, 60);
  const lastTs = Number(await env.USERS_DB.get(`${key}_last_sent_ts`) || (isBale ? 0 : await env.USERS_DB.get("last_sent_ts")) || 0);
  // ۴۵ ثانیه تلورانس: بدون آن، به‌خاطر چند ثانیه اختلاف cron یک نوبت کامل از دست می‌رفت
  if (!force && Date.now() - lastTs < interval * 60000 - 45000) return { ok: false, skipped: true };

  const { prices, fresh } = await getPricesWithCache(env);
  if (!Object.keys(prices || {}).length) {
    await logError(env, `${key}_channel_send`, "No cached price data; publication skipped");
    return { ok: false, description: "No price data" };
  }
  const time = getPersianTime(), date = getPersianDate();
  const rawTag = isBale ? (env.BALE_CHANNEL_USERNAME ? "@" + bare(env.BALE_CHANNEL_USERNAME) : "") : "@" + bare(chan);
  const msgText = formatChannelMsg(prices, time, date, fresh, isBale ? rawTag : escMd(rawTag));
  const bot = isBale ? env.BALE_BOT_USERNAME : botUsername(env);
  const kb = bot ? { inline_keyboard: [[{ text: "🤖 دریافت لحظه‌ای در ربات", url: `${isBale ? "https://ble.ir/" : "https://t.me/"}${bare(bot)}` }]] } : null;

  let res;
  try {
    res = isBale
      ? await baleApi(token, "sendMessage", { chat_id: chan, text: stripMarkdownForBale(msgText), ...(kb ? { reply_markup: kb } : {}) })
      : await sendMsg(token, chan, msgText, kb);
  } catch (e) {
    await logError(env, `${key}_channel_send`, e.message);
    return { ok: false, description: e.message };
  }
  if (res?.ok) {
    const nowTs = Date.now();
    await env.USERS_DB.put(`${key}_last_sent_ts`, String(nowTs));
    await env.USERS_DB.put(`${key}_last_sent_time`, time);
    if (!isBale) {
      await env.USERS_DB.put("last_sent_ts", String(nowTs));
      await env.USERS_DB.put("last_sent_time", time);
    }
    const statKey = isBale ? "bale_stat_channel_sent" : "stat_channel_sent";
    await env.USERS_DB.put(statKey, String(Number(await env.USERS_DB.get(statKey) || 0) + 1));
    return res;
  }
  await logError(env, `${key}_channel_send`, JSON.stringify(res || {}));
  return res || { ok: false };
}

// ══════════════════════════════════════════════
//  API ENDPOINTS
// ══════════════════════════════════════════════
async function apiPrices(env) {
  const { prices, fresh, time: cacheTime } = await getPricesWithCache(env);
  const now = Date.now();
  const enriched = {};
  for (const [k, v] of Object.entries(prices)) {
    enriched[k] = { ...v, ageMin: v.ts ? Math.max(0, Math.round((now - v.ts) / 60000)) : null, sourceUpdatedAt: v.ts ? new Date(v.ts).toISOString() : null };
  }
  return {
    prices: enriched, time: getPersianTime(), date: getPersianDate(), fresh, stale: isStale(prices), cacheTime,
    goldSource: enriched.gold18?.source || null, goldSourceUpdatedAt: enriched.gold18?.sourceUpdatedAt || null
  };
}

// ─── تاریخچه/نمودار: سری زمانی هر قیمت برای «نرخ تغییر در مرور زمان» ───
function decimateSamples(samples, maxPoints) {
  const arr = Array.isArray(samples) ? samples : [];
  if (!arr.length || arr.length <= maxPoints) return arr.slice();
  const out = [];
  const step = arr.length / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0, count = 0, ts = 0;
    for (let j = from; j < to && j < arr.length; j++) {
      sum += Number(arr[j][1]) || 0;
      ts = Number(arr[j][0]) || ts;
      count++;
    }
    if (count) out.push([ts, Math.round((sum / count) * 100) / 100]);
  }
  return out;
}

async function apiHistory(env, url) {
  const st = await loadState(env);
  const now = Date.now();
  const keep = now - CFG.historyKeepMs;
  const wanted = String(url?.searchParams?.get("keys") || "").split(",").map(s => s.trim()).filter(Boolean);
  const keys = wanted.length ? wanted : [...new Set([...Object.keys(st.history), ...Object.keys(st.prices)])];
  const series = {};
  for (const k of keys) {
    const points = (Array.isArray(st.history[k]) ? st.history[k] : [])
      .filter(p => Array.isArray(p) && Number(p[0]) >= keep && Number.isFinite(Number(p[1])))
      .map(p => [Number(p[0]), Number(p[1])]);
    series[k] = decimateSamples(points, CFG.historyApiPoints);
  }
  const prices = {};
  for (const [k, v] of Object.entries(st.prices)) {
    prices[k] = { key: k, label: v.label, emoji: v.emoji, price: v.price, unit: v.unit || "", trend: v.trend || null, ts: v.ts || null };
  }
  return { ok: true, now, keepMs: CFG.historyKeepMs, cacheTime: st.time, prices, series };
}

async function apiDebug(env) {
  const out = [];
  for (const src of TG_SOURCES) {
    try {
      const msgs = await scrapeTg(src);
      let parsed = {};
      if (msgs) for (const m of msgs.slice(-5)) parsed = { ...parsed, ...extractPrices(m.text) };
      const last = msgs?.[msgs.length - 1];
      out.push({ src, count: msgs ? msgs.length : 0, keys: Object.keys(parsed), lastMessageAt: last?.ts ? new Date(last.ts).toISOString() : null, sample: last?.text?.substring(0, 120) || "—" });
    } catch (e) { out.push({ src, count: -1, error: e.message }); }
  }
  let gold = null, ounce = null;
  try { gold = await fetchGoldPricesFromEnv(env); } catch {}
  try { ounce = await fetchGlobalOunce(); } catch {}
  const st = await loadState(env);
  return { sources: out, goldKeys: gold ? Object.keys(gold) : [], globalOunceOk: !!ounce, globalOunce: ounce?.price || null, cached_keys: Object.keys(st.prices), stale: isStale(st.prices), lastFetch: st.lastFetch ? new Date(st.lastFetch).toISOString() : null };
}

// ══════════════════════════════════════════════
//  BALE BOT ADAPTER
// ══════════════════════════════════════════════
async function handleBaleUpdate(update, env) {
  // بله ممکن است پست کانال را به‌شکل channel_post یا message با chat.type=channel بفرستد
  const post = update?.channel_post || (update?.message?.chat?.type === "channel" ? update.message : null);
  if (post?.chat?.id != null) {
    const id = String(post.chat.id);
    if (await env.USERS_DB.get("bale_channel_id_discovered") !== id) await env.USERS_DB.put("bale_channel_id_discovered", id);
    return; // هرگز داخل کانال جواب نده
  }
  const from = update.message?.from?.id ?? update.callback_query?.from?.id;
  if (isBaleAdmin(env, from) && update.update_id != null) {
    const key = `bale_update_${update.update_id}`;
    if (await env.USERS_DB.get(key)) return;
    await env.USERS_DB.put(key, "1", { expirationTtl: 86400 });
  }
  await processBaleUpdate(update, env);
}
const isBaleAdmin = (env, id) => id != null && !!env.BALE_ADMIN_ID && String(id) === String(env.BALE_ADMIN_ID);

async function processBaleUpdate(update, env) {
  const token = env.BALE_BOT_TOKEN;
  if (!token) return;
  const msg = update.message, cb = update.callback_query;
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
  const userId = msg?.from?.id ?? cb?.from?.id;
  if (chatId == null || userId == null) return;
  const chatType = msg?.chat?.type ?? cb?.message?.chat?.type;
  if (["channel", "group", "supergroup"].includes(chatType) || msg?.from?.is_bot) return;

  await trackUser(env, userId, "bale_");
  const admin = isBaleAdmin(env, userId);
  const text = String(msg?.text || "").trim();
  const msgId = cb?.message?.message_id;

  if (cb) {
    await baleApi(token, "answerCallbackQuery", { callback_query_id: cb.id }).catch(() => {});
    const d = String(cb.data || "");
    if (d === "bale_home") { await baleShowMenu(token, chatId, msgId, admin); return; }
    if (admin && d === "bale_admin") {
      await env.USERS_DB.put("bale_admin_state", "none");
      await baleShowAdmin(token, env, chatId, msgId); return;
    }
    if (admin && d === "bale_set_interval") {
      await env.USERS_DB.put("bale_admin_state", "waiting_interval");
      const cur = clampInt(await env.USERS_DB.get("bale_cfg_interval") || "60", 5, 360, 60);
      await baleEdit(token, chatId, msgId, `⏱ فاصله ارسال کانال بله\nمقدار فعلی: ${cur} دقیقه\nعدد جدید بین ۵ تا ۳۶۰ دقیقه را ارسال کن.`, { inline_keyboard: [[{ text: "❌ لغو", callback_data: "bale_admin" }]] });
      return;
    }
    if (admin && d === "bale_send_now") {
      await baleEdit(token, chatId, msgId, "⏳ در حال ارسال به کانال بله...");
      const r = await sendToChannel("bale", env, true);
      await baleEdit(token, chatId, msgId, r?.ok ? "✅ پیام با موفقیت در کانال بله منتشر شد." : "❌ ارسال ناموفق بود. تنظیمات توکن، شناسه کانال و دسترسی ادمین ربات را بررسی کن.", { inline_keyboard: [[{ text: "🔙 پنل مدیریت", callback_data: "bale_admin" }]] });
      return;
    }
    if (admin && d === "bale_stats") {
      const [sent, users, last] = await Promise.all([env.USERS_DB.get("bale_stat_channel_sent"), env.USERS_DB.get("bale_stat_users"), env.USERS_DB.get("bale_last_sent_time")]);
      await baleEdit(token, chatId, msgId, `📊 آمار بله\n👥 کاربران: ${users || 0}\n📡 ارسال کانال: ${sent || 0}\n🕐 آخرین ارسال: ${last || "—"}`, { inline_keyboard: [[{ text: "🔙 بازگشت", callback_data: "bale_admin" }]] });
      return;
    }
    if (["dollar", "gold", "coin", "other"].includes(d)) {
      const { prices, fresh } = await getPricesWithCache(env);
      const footer = env.BALE_CHANNEL_USERNAME ? `📌 @${bare(env.BALE_CHANNEL_USERNAME)}` : "";
      const staleNote = !fresh || isStale(prices) ? "\n\n⚠️ داده قدیمی است" : "";
      await baleEdit(token, chatId, msgId, formatBotMsg(filterByCategory(prices, d), d, getPersianTime(), footer) + staleNote,
        { inline_keyboard: [[{ text: "🔄 بروزرسانی", callback_data: d }], [{ text: "🏠 منوی اصلی", callback_data: "bale_home" }]] });
    }
    return;
  }
  if (!msg) return;

  if (text === "/id") { await baleSend(token, chatId, `شناسه عددی شما در بله: ${userId}`); return; }

  if (admin) {
    const st = await env.USERS_DB.get("bale_admin_state") || "none";
    if (st === "waiting_interval") {
      const n = parseLocalizedNumber(text);
      if (Number.isInteger(n) && n >= 5 && n <= 360) {
        await env.USERS_DB.put("bale_cfg_interval", String(n));
        await env.USERS_DB.put("bale_admin_state", "none");
        await baleSend(token, chatId, `✅ فاصله ارسال کانال بله روی ${n} دقیقه تنظیم شد.`);
        await baleShowAdmin(token, env, chatId);
      } else await baleSend(token, chatId, "⚠️ عددی بین ۵ تا ۳۶۰ دقیقه وارد کن.");
      return;
    }
    if (text === "/admin") {
      await env.USERS_DB.put("bale_admin_state", "none");
      await baleShowAdmin(token, env, chatId); return;
    }
    if (text === "/send") {
      const r = await sendToChannel("bale", env, true);
      await baleSend(token, chatId, r?.ok ? "✅ ارسال به کانال انجام شد." : "❌ ارسال انجام نشد؛ لاگ Worker را بررسی کن.");
      return;
    }
  }
  if (/^\/start(?:@\w+)?(?:\s|$)/i.test(text)) {
    await baleSend(token, chatId, `سلام ${msg.from?.first_name || "دوست عزیز"} 👋\nبه ربات نرخ لحظه‌ای بازار خوش آمدی.`);
  }
  await baleShowMenu(token, chatId, null, admin);
}

async function baleShowMenu(token, chatId, msgId = null, admin = false) {
  const text = "💎 منوی اصلی — قیمت مورد نظرت را انتخاب کن:";
  const rows = [[{ text: "💵 دلار و تتر", callback_data: "dollar" }, { text: "💱 سایر ارزها", callback_data: "other" }], [{ text: "✨ طلا", callback_data: "gold" }, { text: "🪙 سکه", callback_data: "coin" }]];
  if (admin) rows.push([{ text: "🛠 پنل مدیریت", callback_data: "bale_admin" }]);
  const kb = { inline_keyboard: rows };
  return msgId ? baleEdit(token, chatId, msgId, text, kb) : baleSend(token, chatId, text, kb);
}
async function baleShowAdmin(token, env, chatId, msgId = null) {
  const [sent, users, interval, last] = await Promise.all([env.USERS_DB.get("bale_stat_channel_sent"), env.USERS_DB.get("bale_stat_users"), env.USERS_DB.get("bale_cfg_interval"), env.USERS_DB.get("bale_last_sent_time")]);
  const text = `🛠 پنل مدیریت بله\n👥 کاربران: ${users || 0}\n📡 ارسال کانال: ${sent || 0}\n⏱ فاصله ارسال بله: ${interval || 60} دقیقه\n🕐 آخرین ارسال: ${last || "—"}`;
  const kb = { inline_keyboard: [[{ text: "⚡ ارسال به کانال", callback_data: "bale_send_now" }], [{ text: "⏱ تنظیم فاصله ارسال", callback_data: "bale_set_interval" }], [{ text: "📊 آمار", callback_data: "bale_stats" }], [{ text: "🏠 منوی اصلی", callback_data: "bale_home" }]] };
  return msgId ? baleEdit(token, chatId, msgId, text, kb) : baleSend(token, chatId, text, kb);
}
async function baleApi(token, method, body = {}) {
  if (!token) throw new Error("BALE_BOT_TOKEN is not configured");
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), CFG.apiTimeoutMs);
  try {
    const r = await fetch(`${BALE.apiBase}/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    const data = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
    if (!r.ok || data?.ok === false) {
      console.error("BALE_API_ERROR", method, r.status, data?.description || "API error");
      return { ...data, ok: false, description: data?.description || `HTTP ${r.status}` };
    }
    return data;
  } catch (e) {
    return { ok: false, description: e.name === "AbortError" ? "Bale API timeout" : e.message };
  } finally { clearTimeout(tid); }
}
function stripMarkdownForBale(text) {
  return String(text ?? "").replace(/\*/g, "").replace(/(^|[^\w])_([^_]+)_/g, "$1$2");
}
const baleSend = (token, chatId, text, kb = null) => baleApi(token, "sendMessage", { chat_id: chatId, text: stripMarkdownForBale(text), ...(kb ? { reply_markup: kb } : {}) });
const baleEdit = (token, chatId, messageId, text, kb = null) => baleApi(token, "editMessageText", { chat_id: chatId, message_id: messageId, text: stripMarkdownForBale(text), ...(kb ? { reply_markup: kb } : {}) });

// ══════════════════════════════════════════════
//  HELPERS
// ══════════════════════════════════════════════
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function listAllKeys(ns, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await ns.list({ prefix, ...(cursor ? { cursor } : {}) });
    out.push(...(page.keys || []));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out;
}
function safeJson(value, fallback) { try { return value ? JSON.parse(value) : fallback; } catch { return fallback; } }
function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
function parseLocalizedNumber(value) {
  const n = String(value ?? "")
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[٬،,]/g, "").replace(/[^0-9.\-]/g, "");
  return Number.parseFloat(n);
}
function safeEqual(a, b) {
  a = String(a ?? ""); b = String(b ?? "");
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
// escape برای Markdown قدیمی تلگرام (underscore در آیدی کانال‌ها باعث خطای parse می‌شد)
function escMd(v) { return String(v ?? "").replace(/([_*`\[])/g, "\\$1"); }
function stripMd(v) { return String(v ?? "").replace(/\\([_*`\[])/g, "$1").replace(/[*`]/g, ""); }

function isActiveHour() {
  const h = parseInt(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tehran", hour: "numeric", hourCycle: "h23" }).format(new Date()), 10);
  return h >= CFG.activeHours.start && h < CFG.activeHours.end;
}
const getPersianTime = () => new Date().toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tehran" });
const getPersianDate = () => new Date().toLocaleDateString("fa-IR", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Tehran" });

async function logError(env, type, msg) {
  try {
    const logs = safeJson(await env.USERS_DB.get("error_logs"), []);
    logs.push({ time: getPersianTime(), type, msg: String(msg).substring(0, 200) });
    if (logs.length > 50) logs.splice(0, logs.length - 50);
    await env.USERS_DB.put("error_logs", JSON.stringify(logs));
  } catch {}
}

async function trackUser(env, userId, prefix = "") {
  if (userId == null) return;
  try {
    const id = String(userId);
    const lastKey = `${prefix}user_last_${id}`;
    const last = await env.USERS_DB.get(lastKey);
    if (last && Date.now() - Date.parse(last) < 30 * 60000) return; // کاهش نوشتن KV
    const now = new Date().toISOString();
    if (!(await env.USERS_DB.get(`${prefix}user_${id}`))) {
      await env.USERS_DB.put(`${prefix}user_${id}`, now);
      const statKey = prefix === "bale_" ? "bale_stat_users" : "stat_users";
      await env.USERS_DB.put(statKey, String(Number(await env.USERS_DB.get(statKey) || 0) + 1));
    }
    await env.USERS_DB.put(lastKey, now, { metadata: { ts: now } });
  } catch (e) { await logError(env, "track_user", e.message); }
}

// کش عضویت (فقط نتیجه‌ی مثبت، ۵ دقیقه) برای کم کردن subrequest
const joinCache = new Map();
async function checkJoin(token, ch, uid) {
  const ck = `${ch}:${uid}`;
  const hit = joinCache.get(ck);
  if (hit && hit > Date.now()) return true;
  try {
    const d = await tg(token, "getChatMember", { chat_id: ch, user_id: uid }, "GET");
    const st = d?.result?.status;
    const ok = d?.ok === true && (["member", "administrator", "creator"].includes(st) || (st === "restricted" && d.result.is_member === true));
    if (ok) joinCache.set(ck, Date.now() + 5 * 60000);
    return ok;
  } catch { return false; }
}
async function checkAllSponsors(env, userId) {
  const list = safeJson(await env.USERS_DB.get("cfg_sponsors"), []);
  const res = await Promise.all([channelId(env), ...list].map(ch => checkJoin(env.BOT_TOKEN, ch, userId)));
  return res.every(Boolean);
}
async function sendJoinWall(env, chatId, msgId) {
  const BOT = env.BOT_TOKEN;
  const list = safeJson(await env.USERS_DB.get("cfg_sponsors"), []);
  const all = [channelId(env), ...list];
  const btns = all.map(ch => [{ text: `📢 عضویت در ${ch}`, url: `https://t.me/${bare(ch)}` }]);
  btns.push([{ text: "✅ عضو شدم", callback_data: "check_join" }]);
  const text = `⚠️ *برای استفاده از ربات عضو کانال‌های زیر شو:*\n\n` + all.map((c, i) => `${i + 1}. ${escMd(c)}`).join("\n");
  if (msgId) await editMsg(BOT, chatId, msgId, text, { inline_keyboard: btns });
  else await sendMsg(BOT, chatId, text, { inline_keyboard: btns });
}

const MENU_KB = { inline_keyboard: [
  [{ text: "💵 دلار", callback_data: "dollar" }, { text: "💱 سایر ارزها", callback_data: "other" }],
  [{ text: "✨ طلا", callback_data: "gold" }, { text: "🪙 سکه", callback_data: "coin" }],
]};
const MENU_TEXT = "💎 *منوی اصلی* — قیمت مورد نظرت رو انتخاب کن:";
const sendMainMenu = (BOT, chatId) => sendMsg(BOT, chatId, MENU_TEXT, MENU_KB);
const editToMenu = (BOT, chatId, msgId) => editMsg(BOT, chatId, msgId, MENU_TEXT, MENU_KB);

// ─── Telegram API ───
async function tg(token, method, body = {}, httpMethod = "POST") {
  if (!token) return { ok: false, description: "BOT_TOKEN is not configured" };
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), CFG.apiTimeoutMs);
  try {
    let url = `https://api.telegram.org/bot${token}/${method}`;
    const options = { method: httpMethod, signal: ctrl.signal };
    if (httpMethod === "GET") url += `?${new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]))}`;
    else { options.headers = { "Content-Type": "application/json" }; options.body = JSON.stringify(body); }
    const r = await fetch(url, options);
    const data = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
    if (!r.ok || data?.ok === false) {
      if (!/message is not modified/i.test(data?.description || "")) console.error("TELEGRAM_API_ERROR", method, r.status, data?.description || "API error");
      return { ...data, ok: false, description: data?.description || `HTTP ${r.status}` };
    }
    return data;
  } catch (e) {
    console.error("TELEGRAM_API_NETWORK_ERROR", method, e?.name || "Error");
    return { ok: false, description: e.name === "AbortError" ? "Telegram API timeout" : e.message };
  } finally { clearTimeout(tid); }
}
async function sendWithFallback(token, method, base, text, kb) {
  const body = { ...base, text, parse_mode: "Markdown", ...(kb ? { reply_markup: kb } : {}) };
  let r = await tg(token, method, body);
  if (!r.ok && /can't parse entities/i.test(r.description || "")) {
    delete body.parse_mode; body.text = stripMd(text);
    r = await tg(token, method, body);
  }
  return r;
}
const sendMsg = (token, chatId, text, kb = null) => sendWithFallback(token, "sendMessage", { chat_id: chatId }, text, kb);
const editMsg = (token, chatId, mid, text, kb = null) => sendWithFallback(token, "editMessageText", { chat_id: chatId, message_id: mid }, text, kb);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" }
  });
}

// ══════════════════════════════════════════════
//  WEB PAGE
// ══════════════════════════════════════════════
function getLandingHTML(env) {
  const ch = bare(channelId(env));
  const bot = bare(botUsername(env));
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>نرخ لحظه‌ای بازار | ${ch}</title>
<link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;700&display=swap" rel="stylesheet">
<style>
:root{--bg:#060d1f;--bg2:#0b1630;--bg3:#0f1e3d;--accent:#2979ff;--accent2:#00c6ff;--gold:#ffc947;--red:#ef5350;--green:#26a69a;--text:#e8f0ff;--muted:#7a93c8;--border:rgba(41,121,255,.18);--card:rgba(11,22,48,.85)}
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Vazirmatn',Tahoma,Arial,sans-serif;background:var(--bg);color:var(--text);min-height:100vh;overflow-x:hidden}
body::before{content:'';position:fixed;inset:0;z-index:0;background:radial-gradient(ellipse 80% 50% at 20% 10%,rgba(41,121,255,.1) 0%,transparent 60%),radial-gradient(ellipse 60% 40% at 80% 80%,rgba(0,198,255,.07) 0%,transparent 55%);pointer-events:none}
body::after{content:'';position:fixed;inset:0;z-index:0;background-image:linear-gradient(var(--border) 1px,transparent 1px),linear-gradient(90deg,var(--border) 1px,transparent 1px);background-size:60px 60px;opacity:.25;pointer-events:none}
.wrap{position:relative;z-index:1;max-width:960px;margin:0 auto;padding:0 16px 60px}
header{display:flex;align-items:center;justify-content:space-between;padding:22px 0 18px;border-bottom:1px solid var(--border);margin-bottom:20px}
.logo{display:flex;align-items:center;gap:11px}
.logo-icon{width:42px;height:42px;border-radius:11px;background:linear-gradient(135deg,var(--accent),var(--accent2));display:flex;align-items:center;justify-content:center;font-size:19px;box-shadow:0 0 18px rgba(41,121,255,.4)}
.logo-text h1{font-size:1.15rem;font-weight:700}
.logo-text span{font-size:.7rem;color:var(--muted)}
.header-time{text-align:left}
.clock{font-size:1.45rem;font-weight:700;direction:ltr;background:linear-gradient(90deg,var(--accent),var(--accent2));-webkit-background-clip:text;-webkit-text-fill-color:transparent;font-variant-numeric:tabular-nums}
.datefa{font-size:.68rem;color:var(--muted)}
.sbar{display:flex;align-items:center;gap:8px;margin-bottom:18px;padding:8px 13px;background:var(--card);border:1px solid var(--border);border-radius:10px;backdrop-filter:blur(10px)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--accent2);box-shadow:0 0 7px var(--accent2);animation:pulse 2s infinite;flex-shrink:0}
.dot.stale{background:#ffc947;box-shadow:0 0 7px #ffc947}
.dot.error{background:var(--red);box-shadow:0 0 7px var(--red)}
@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(1.5)}}
.stxt{font-size:.78rem;color:var(--muted);flex:1}
.rbtn{background:none;border:1px solid var(--border);color:var(--muted);padding:4px 11px;border-radius:7px;font-family:inherit;font-size:.74rem;cursor:pointer;transition:.2s}
.rbtn:hover{border-color:var(--accent);color:var(--accent)}
.rbtn:disabled{opacity:.4;cursor:default}
.sec-title{font-size:.68rem;font-weight:600;letter-spacing:.07em;color:var(--muted);margin:18px 0 9px}
.sec-title b{color:var(--accent2)}
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:9px;margin-bottom:2px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:13px 15px;backdrop-filter:blur(12px);transition:transform .18s,box-shadow .18s,border-color .18s;animation:fu .3s ease both;position:relative;overflow:hidden;cursor:default}
.card::after{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,var(--accent),var(--accent2));opacity:0;transition:.18s}
.card:hover{transform:translateY(-2px);box-shadow:0 5px 20px rgba(41,121,255,.14);border-color:rgba(41,121,255,.28)}
.card:hover::after{opacity:1}
.card.gc .cv{color:var(--gold)}
.card.gc::after{background:linear-gradient(90deg,#ffc947,#ff9800)}
.card.stale-card{opacity:.75}
.card.stale-card .cv::after{content:' ⏱';font-size:.6rem;opacity:.6}
@keyframes fu{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
.cl{font-size:.68rem;color:var(--muted);margin-bottom:4px}
.cv{font-size:1.08rem;font-weight:600;direction:ltr;text-align:right;line-height:1.3}
.cage{font-size:.62rem;color:var(--muted);margin-top:3px;opacity:.7}
.cch{font-size:.65rem;margin-top:2px}
.cch.up{color:var(--green)}
.cch.dn{color:var(--red)}
.sk{background:linear-gradient(90deg,var(--bg3) 25%,var(--bg2) 50%,var(--bg3) 75%);background-size:200% 100%;animation:sh 1.4s infinite;border-radius:12px;height:68px;border:1px solid var(--border)}
@keyframes sh{to{background-position:-200% 0}}
.cta{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-top:22px}
@media(max-width:460px){.cta{grid-template-columns:1fr}}
.ctac{display:flex;align-items:center;gap:11px;padding:13px 16px;border-radius:12px;text-decoration:none;transition:transform .18s,box-shadow .18s}
.ctac:hover{transform:translateY(-2px)}
.ctac.ch{background:linear-gradient(135deg,#1565c0,#0d47a1);border:1px solid rgba(255,255,255,.1);box-shadow:0 3px 18px rgba(21,101,192,.35)}
.ctac.ch:hover{box-shadow:0 7px 26px rgba(21,101,192,.55)}
.ctac.bt{background:linear-gradient(135deg,#00695c,#004d40);border:1px solid rgba(255,255,255,.1);box-shadow:0 3px 18px rgba(0,105,92,.35)}
.ctac.bt:hover{box-shadow:0 7px 26px rgba(0,105,92,.55)}
.ci{font-size:1.75rem;flex-shrink:0}
.cn strong{display:block;font-size:.85rem;color:#fff;margin-bottom:1px}
.cn small{font-size:.67rem;color:rgba(255,255,255,.58)}
footer{text-align:center;margin-top:20px;padding-top:16px;border-top:1px solid var(--border);color:var(--muted);font-size:.68rem}
footer a{color:var(--accent);text-decoration:none}
@media(max-width:580px){
  header{flex-direction:column;gap:10px;text-align:center}
  .datefa{text-align:center}
  .pgrid{grid-template-columns:repeat(2,1fr)}
}
/* ── نمودار تاریخچه ── */
.card{cursor:pointer}
.card:active{transform:scale(.985)}
.card .hint{font-size:.6rem;color:var(--muted);opacity:.75;margin-top:4px}
.sheet-back{position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.55);opacity:0;pointer-events:none;transition:opacity .25s}
.sheet-back.open{opacity:1;pointer-events:auto}
.sheet{position:fixed;left:0;right:0;bottom:0;z-index:41;max-width:960px;margin:0 auto;max-height:88vh;overflow-y:auto;background:#0d1830;border-top:1px solid var(--border);border-radius:18px 18px 0 0;padding:8px 18px 20px;transform:translateY(105%);transition:transform .3s cubic-bezier(.22,.9,.3,1);box-shadow:0 -10px 40px rgba(0,0,0,.55)}
.sheet.open{transform:translateY(0)}
.sheet-grab{width:42px;height:4px;border-radius:2px;background:rgba(255,255,255,.18);margin:4px auto 12px}
.sheet-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.sheet-id{display:flex;align-items:center;gap:10px}
.sheet-emoji{width:38px;height:38px;border-radius:50%;background:var(--bg3);display:flex;align-items:center;justify-content:center;font-size:1.05rem;flex-shrink:0}
.sheet-name{font-size:.95rem;font-weight:600}
.sheet-sub{font-size:.66rem;color:var(--muted);letter-spacing:.06em}
.sheet-close{background:none;border:none;color:var(--text);font-size:1.1rem;line-height:1;padding:6px;cursor:pointer;opacity:.7}
.sheet-close:hover{opacity:1}
.sheet-price{font-size:1.85rem;font-weight:700;direction:ltr;text-align:right;margin-top:10px;font-variant-numeric:tabular-nums}
.sheet-price small{font-size:.68rem;font-weight:400;color:var(--muted);margin-right:6px}
.sheet-chg{font-size:.85rem;font-weight:600;direction:ltr;text-align:right;margin-top:3px;color:var(--muted)}
.sheet-chg.up{color:var(--green)}
.sheet-chg.dn{color:var(--red)}
.sheet-hl{font-size:.68rem;color:var(--muted);margin-top:8px}
.sheet-hl b{color:var(--text);font-weight:600}
.chart-box{position:relative;height:150px;margin:12px -4px 0}
.chart-box svg{width:100%;height:100%;display:block}
.chart-empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;color:var(--muted);font-size:.75rem}
.chart-axis{display:flex;justify-content:space-between;font-size:.62rem;color:var(--muted);margin-top:4px}
.ranges{display:flex;gap:4px;margin-top:14px;background:rgba(255,255,255,.05);border-radius:10px;padding:4px}
.ranges button{flex:1;background:none;border:none;color:var(--muted);font-family:inherit;font-size:.72rem;padding:7px 0;border-radius:8px;cursor:pointer;transition:.18s}
.ranges button.on{background:rgba(255,255,255,.14);color:#fff}
</style>
</head>
<body>
<div class="wrap">
<header>
  <div class="logo">
    <div class="logo-icon">📊</div>
    <div class="logo-text"><h1>نرخ لحظه‌ای بازار</h1><span>دلار · طلا · سکه</span></div>
  </div>
  <div class="header-time">
    <div class="clock" id="clk">--:--:--</div>
    <div class="datefa" id="dfa"></div>
  </div>
</header>

<div class="sbar">
  <div class="dot" id="dot"></div>
  <span class="stxt" id="stxt">در حال دریافت...</span>
  <button class="rbtn" id="rbtn" onclick="load()">🔄 بروزرسانی</button>
</div>

<div id="mc">${Array(9).fill(0).map((s,i)=>`<div class="sk" style="animation-delay:${i*.05}s"></div>`).join('')}</div>

<div class="cta">
  <a href="https://t.me/${ch}" target="_blank" rel="noopener" class="ctac ch">
    <span class="ci">📢</span><div class="cn"><strong>کانال تلگرام</strong><small>@${ch}</small></div>
  </a>
  <a href="https://t.me/${bot}" target="_blank" rel="noopener" class="ctac bt">
    <span class="ci">🤖</span><div class="cn"><strong>ربات تلگرام</strong><small>دریافت لحظه‌ای</small></div>
  </a>
  <a href="#" target="_blank" rel="noopener" class="ctac ch" id="baleChannelLink" style="display:none">
    <span class="ci">📢</span><div class="cn"><strong>کانال بله</strong><small>دریافت قیمت‌ها در بله</small></div>
  </a>
  <a href="#" target="_blank" rel="noopener" class="ctac bt" id="baleBotLink" style="display:none">
    <span class="ci">🤖</span><div class="cn"><strong>ربات بله</strong><small>دریافت لحظه‌ای</small></div>
  </a>
</div>
<footer><a href="https://t.me/${ch}">@${ch}</a> — قیمت‌ها به تومان هستند مگر واحد دیگری کنار آن‌ها نوشته شده باشد.</footer>
</div>

<div class="sheet-back" id="sheetBack"></div>
<div class="sheet" id="sheet" role="dialog" aria-modal="true" aria-labelledby="sName">
  <div class="sheet-grab"></div>
  <div class="sheet-head">
    <div class="sheet-id">
      <span class="sheet-emoji" id="sEmoji">📈</span>
      <div><div class="sheet-name" id="sName">—</div><div class="sheet-sub" id="sSub">—</div></div>
    </div>
    <button class="sheet-close" id="sClose" aria-label="بستن">✕</button>
  </div>
  <div class="sheet-price" id="sPrice">—</div>
  <div class="sheet-chg" id="sChg"></div>
  <div class="sheet-hl" id="sHl"></div>
  <div class="chart-box"><svg id="chart" viewBox="0 0 340 150" preserveAspectRatio="none"></svg><div class="chart-empty" id="chartEmpty">داده‌ی تاریخی کافی نیست</div></div>
  <div class="chart-axis" id="sAxis"></div>
  <div class="ranges" id="ranges"></div>
</div>

<script>
const SECS=[
  {id:'dollar',label:'💱 <b>ارز</b>',  keys:['dollar','usdt','euro','dirham','pound','lira','yuan'],gold:false},
  {id:'gold',  label:'✨ <b>طلا</b>',  keys:['gold18','mesghal','ons'],                  gold:true},
  {id:'coin',  label:'🪙 <b>سکه</b>',  keys:['sekke','nim','rob','gerami'],                         gold:true},
];

function tick(){
  const n=new Date();
  document.getElementById('clk').textContent=n.toLocaleTimeString('fa-IR',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  document.getElementById('dfa').textContent=n.toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran',weekday:'long',year:'numeric',month:'long',day:'numeric'});
}
tick();setInterval(tick,1000);
fetch('/links').then(r=>r.json()).then(x=>{
  if(x.baleChannel){const a=document.getElementById('baleChannelLink');a.href=x.baleChannel;a.style.display='flex';}
  if(x.baleBot){const a=document.getElementById('baleBotLink');a.href=x.baleBot;a.style.display='flex';}
}).catch(()=>{});

function escapeHtml(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function trendLine(label,t){
  if(!t)return'';
  const c=t.pct>0?'up':t.pct<0?'dn':'';
  const a=t.pct>0?'▲':t.pct<0?'▼':'▬';
  const lab=t.partial?'از شروع ثبت':label;
  return '<div class="cch '+c+'">'+a+' '+Math.abs(t.pct).toFixed(2)+'٪ <span style="opacity:.6">'+lab+'</span></div>';
}
function trendHtml(p){
  const tr=p.trend||{};
  const h=trendLine('۱ ساعت',tr.h1)+trendLine('۲۴ ساعت',tr.d1);
  if(h)return h;
  if(!p.change)return'';
  const c=(p.change.includes('▲')||p.change.includes('🔺')||p.change.includes('↑'))?'up':'dn';
  return '<div class="cch '+c+'">'+escapeHtml(p.change)+'</div>';
}
function ageLabel(min){
  if(min===null)return'';
  if(min<2)return'لحظاتی پیش';
  if(min<60)return min+' دقیقه پیش';
  if(min<1440)return Math.round(min/60)+' ساعت پیش';
  return Math.round(min/1440)+' روز پیش';
}

async function load(){
  const btn=document.getElementById('rbtn');
  const stxt=document.getElementById('stxt');
  const dot=document.getElementById('dot');
  const mc=document.getElementById('mc');
  btn.disabled=true;btn.textContent='⏳';
  stxt.textContent='در حال دریافت...';
  try{
    const res=await fetch('/prices');
    const data=await res.json();
    if(!res.ok||data.ok===false)throw new Error('bad response');
    LAST=data;
    const pr=data.prices||{};
    let html='';
    let delay=0;
    let total=0;
    for(const sec of SECS){
      const cards=sec.keys.filter(k=>pr[k]);
      if(!cards.length)continue;
      total+=cards.length;
      html+=\`<div class="sec-title">\${sec.label}</div><div class="pgrid">\`;
      for(const k of cards){
        const p=pr[k];
        const staleCard=p.ageMin!==null&&p.ageMin>30;
        const chDir=p.change?(p.change.includes('▲')||p.change.includes('🔺')||p.change.includes('↑')?'up':'dn'):'';
        html+=\`<div class="card\${sec.gold?' gc':''}\${staleCard?' stale-card':''}" data-key="\${k}" onclick="openSheet('\${k}')" style="animation-delay:\${delay}s">
          <div class="cl">\${escapeHtml(p.emoji)} \${escapeHtml(p.label)}</div>
          <div class="cv">\${escapeHtml(p.price)}\${p.unit?'<small style="font-size:.62rem;opacity:.72;margin-right:5px">'+escapeHtml(p.unit)+'</small>':''}\${p.dir?'<span style="font-size:.7rem;opacity:.7"> '+escapeHtml(p.dir)+'</span>':''}</div>
          \${trendHtml(p)}
          \${p.ageMin!==null?\`<div class="cage">🕐 \${ageLabel(p.ageMin)}</div>\`:''}
        </div>\`;
        delay+=0.04;
      }
      html+='</div>';
    }
    if(!total)html='<div style="text-align:center;padding:40px;color:var(--muted)">📡 داده‌ای یافت نشد</div>';
    mc.innerHTML=html;
    if(data.stale){
      dot.className='dot stale';
      stxt.textContent='داده قدیمی — آخرین بروزرسانی: '+(data.cacheTime||'—');
    }else{
      dot.className='dot';
      stxt.textContent='بروزرسانی: '+data.time;
    }
  }catch(e){
    mc.innerHTML='<div style="text-align:center;padding:40px;color:var(--muted)">⚠️ خطا در دریافت داده‌ها</div>';
    dot.className='dot error';
    stxt.textContent='خطا در اتصال';
  }finally{
    btn.disabled=false;btn.textContent='🔄 بروزرسانی';
  }
}
load();
setInterval(load,3*60*1000);

// ───────── شیت نمودار «نرخ تغییر قیمت در مرور زمان» ─────────
let LAST=null, HIST=null, HIST_AT=0, SELKEY=null, SELRANGE='24h';
const RANGES=[
  {id:'1h', label:'۱ ساعت', ms:3600000},
  {id:'6h', label:'۶ ساعت', ms:21600000},
  {id:'24h',label:'۱ روز',  ms:86400000},
  {id:'7d', label:'۷ روز',  ms:604800000},
  {id:'all',label:'همه',    ms:0}
];
function toNum(v){const n=Number(String(v==null?'':v).replace(/[^0-9.\-]/g,''));return Number.isFinite(n)?n:null;}
function fmtNum(n){return Number(n).toLocaleString('en-US',{maximumFractionDigits:Math.abs(n)>=1000?0:2});}
async function getHistory(force){
  if(!force&&HIST&&Date.now()-HIST_AT<60000)return HIST;
  const r=await fetch('/history');
  const j=await r.json();
  if(!r.ok||j.ok===false)throw new Error('history unavailable');
  HIST=j;HIST_AT=Date.now();return j;
}
function renderRanges(){
  const box=document.getElementById('ranges');
  box.innerHTML=RANGES.map(function(r){return '<button type="button" data-r="'+r.id+'" class="'+(r.id===SELRANGE?'on':'')+'">'+r.label+'</button>';}).join('');
  box.querySelectorAll('button').forEach(function(b){b.onclick=function(){setRange(b.getAttribute('data-r'));};});
}
function setRange(id){
  SELRANGE=id;
  document.querySelectorAll('#ranges button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-r')===id);});
  drawChart();
}
function openSheet(key){
  const p=(LAST&&LAST.prices&&LAST.prices[key])||{};
  SELKEY=key;SELRANGE='24h';
  document.getElementById('sEmoji').textContent=p.emoji||'📈';
  document.getElementById('sName').textContent=p.label||key;
  document.getElementById('sSub').textContent=String(key).toUpperCase();
  document.getElementById('sPrice').innerHTML=escapeHtml(p.price||'—')+(p.unit?'<small>'+escapeHtml(p.unit)+'</small>':'');
  const chg=document.getElementById('sChg');chg.textContent='';chg.className='sheet-chg';
  document.getElementById('sHl').textContent='';
  document.getElementById('sAxis').textContent='';
  document.getElementById('chart').innerHTML='';
  document.getElementById('chartEmpty').style.display='none';
  renderRanges();
  document.getElementById('sheetBack').classList.add('open');
  document.getElementById('sheet').classList.add('open');
  document.body.style.overflow='hidden';
  drawChart();
}
function closeSheet(){
  document.getElementById('sheet').classList.remove('open');
  document.getElementById('sheetBack').classList.remove('open');
  document.body.style.overflow='';
}
async function drawChart(){
  const svg=document.getElementById('chart');
  const empty=document.getElementById('chartEmpty');
  const chgBox=document.getElementById('sChg');
  const hlBox=document.getElementById('sHl');
  const axis=document.getElementById('sAxis');
  const win=RANGES.find(function(r){return r.id===SELRANGE;})||RANGES[2];
  empty.style.display='none';svg.innerHTML='';axis.textContent='';
  let data;
  try{data=await getHistory();}catch(e){empty.textContent='خطا در دریافت تاریخچه';empty.style.display='flex';return;}
  if(SELKEY==null)return;
  const p=(data.prices&&data.prices[SELKEY])||{};
  const live=toNum(p.price);
  const all=((data.series&&data.series[SELKEY])||[])
    .filter(function(x){return Array.isArray(x)&&Number.isFinite(Number(x[0]))&&Number.isFinite(Number(x[1]));})
    .map(function(x){return [Number(x[0]),Number(x[1])];})
    .sort(function(a,b){return a[0]-b[0];});
  const now=Number(data.now)||Date.now();
  const from=win.ms?now-win.ms:(all.length?all[0][0]:now);
  let pts=all.filter(function(x){return x[0]>=from;});
  if(live!==null&&(!pts.length||pts[pts.length-1][1]!==live)){
    const lts=pts.length?Math.max(pts[pts.length-1][0],now):now;
    pts=pts.concat([[lts,live]]);
  }
  // با یک نقطه هم یک خط صاف می‌کشیم تا شیت خالی نماند
  if(pts.length===1)pts=[[pts[0][0]-3600000,pts[0][1]],[pts[0][0],pts[0][1]]];
  if(!pts.length){empty.textContent='داده‌ی تاریخی کافی نیست';empty.style.display='flex';return;}
  const vals=pts.map(function(q){return q[1];});
  const min=Math.min.apply(null,vals),max=Math.max.apply(null,vals);
  const first=vals[0],lastV=vals[vals.length-1];
  const diff=lastV-first;
  const pct=first?diff/first*100:0;
  const color=diff>0?'#26a69a':diff<0?'#ef5350':'#8fa6d8';
  const W=340,H=150,PAD=12;
  const span=(max-min)||Math.max(max*0.002,1);
  const lo=min-span*0.15,hi=max+span*0.15;
  const t0=pts[0][0],t1=pts[pts.length-1][0];
  const X=function(t){return t1===t0?W/2:PAD+((t-t0)/(t1-t0))*(W-2*PAD);};
  const Y=function(v){return H-PAD-((v-lo)/(hi-lo))*(H-2*PAD);};
  let d='';
  pts.forEach(function(q,i){d+=(i?'L':'M')+X(q[0]).toFixed(1)+' '+Y(q[1]).toFixed(1)+' ';});
  const gid='grad'+Math.random().toString(36).slice(2,8);
  svg.innerHTML='<defs><linearGradient id="'+gid+'" x1="0" y1="0" x2="0" y2="1">'+
    '<stop offset="0" stop-color="'+color+'" stop-opacity="0.40"/>'+
    '<stop offset="1" stop-color="'+color+'" stop-opacity="0"/>'+
    '</linearGradient></defs>'+
    '<path d="'+d+'L'+X(t1).toFixed(1)+' '+(H-PAD)+' L'+X(t0).toFixed(1)+' '+(H-PAD)+' Z" fill="url(#'+gid+')"/>'+
    '<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>'+
    '<circle cx="'+X(t1).toFixed(1)+'" cy="'+Y(lastV).toFixed(1)+'" r="3.2" fill="'+color+'"/>';
  const arrow=diff>0?'▲':diff<0?'▼':'▬';
  chgBox.className='sheet-chg '+(diff>0?'up':diff<0?'dn':'');
  chgBox.innerHTML=arrow+' '+Math.abs(pct).toFixed(2)+'٪ <span style="opacity:.6">('+fmtNum(Math.abs(diff))+')</span>';
  hlBox.innerHTML='بیشترین: <b>'+fmtNum(max)+'</b> · کمترین: <b>'+fmtNum(min)+'</b> · '+pts.length+' نقطه'+(pts.length<3?' · در حال جمع‌آوری داده':'');
  const isIntraday=!!win.ms&&win.ms<=86400000;
  const label=function(t){return isIntraday
    ?new Date(t).toLocaleTimeString('fa-IR',{timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit'})
    :new Date(t).toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran',month:'2-digit',day:'2-digit'});};
  axis.innerHTML='<span>'+label(t0)+'</span><span>'+label((t0+t1)/2)+'</span><span>'+label(t1)+'</span>';
}
document.getElementById('sheetBack').onclick=closeSheet;
document.getElementById('sClose').onclick=closeSheet;
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeSheet();});
</script>
</body>
</html>`;
}
