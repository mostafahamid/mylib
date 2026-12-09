var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js - Version 3: full feature retention + optimized result persistence
var SESSION_TTL = 8 * 60 * 60;
var MAX_PROFILES = 12;
var MAX_FEEDS = 6;
var STATE_KEEP = 400;
var LINK_KEEP = 400;
var TITLE_KEEP = 250;
var FEED_TAKE = 30;
var PUBLISH_GAP_MS = 55 * 1e3;
var OUTBOX_MAX = 50;
var OUTBOX_TTL_MS = 24 * 60 * 60 * 1e3;
var AGE_MAX_MS = 12 * 60 * 60 * 1e3;
var STATS_DAYS = 31;
var TITLE_WINDOW_MS = 48 * 60 * 60 * 1e3;
var DEDUP = { normal: 0.6, high: 0.45 };
var SUB_BUDGET = 40;
var MAX_FEED_BYTES = 2e6;
var MAX_FAILS = 3;
var META_REFRESH_MS = 60 * 60 * 1e3;
var CRON_LOCK_TTL_SECONDS = 300;
var CRON_LOCK_RENEW_MS = 60 * 1e3;
var DLQ_TTL_SECONDS = 30 * 24 * 60 * 60;
var APP_KV_CLEANUP_BATCH = 500;
function isAmbiguousDeliveryError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.name === "AbortError" || error?.name === "TimeoutError" ||
    /timeout|timed out|abort|network|fetch failed|connection reset|connection closed|socket|econn|http 5\d\d|\b50[0234]\b/.test(message);
}
var PENDING_MAX = 50;
var PENDING_TTL_MS = 24 * 60 * 60 * 1e3;
var TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;
var TOKEN_ANY = /^[A-Za-z0-9:_.\-]{8,300}$/;
var TOKEN_WA = /^\d{4,}:[A-Za-z0-9]{10,}(\|https:\/\/[^\s|]+)?$/;
var TOKEN_RULES = { tg: TOKEN_RE, bale: TOKEN_ANY, eitaa: TOKEN_ANY, rubika: TOKEN_ANY, wa: TOKEN_WA, splus: TOKEN_ANY };
var CHAT_RULES = {
  tg: /^(@[A-Za-z][A-Za-z0-9_]{4,}|-100\d+)$/,
  bale: /^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{3,})$/,
  eitaa: /^(@?[A-Za-z][A-Za-z0-9_]{2,}|\d{3,})$/,
  rubika: /^[A-Za-z0-9_\-]{5,}$/,
  wa: /^[\d-]{5,}@(g|c)\.us$/,
  splus: /^(@?[A-Za-z][A-Za-z0-9_]{2,}|-?\d{3,})$/
};
var CHAT_HINT = { tg: "\u0645\u062B\u0644 @mychannel", bale: "\u0645\u062B\u0644 @mychannel", eitaa: "\u0645\u062B\u0644 mychannel \u06CC\u0627 \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u0639\u062F\u062F\u06CC", rubika: "\u0645\u062B\u0644 c0AbCdEf...", wa: "\u0645\u062B\u0644 120363012345678901@g.us", splus: "\u0645\u062B\u0644 @mychannel" };
var LABELS = { tg: "\u062A\u0644\u06AF\u0631\u0627\u0645", bale: "\u0628\u0644\u0647", eitaa: "\u0627\u06CC\u062A\u0627", rubika: "\u0631\u0648\u0628\u06CC\u06A9\u0627", wa: "\u0648\u0627\u062A\u0633\u0627\u067E (\u06AF\u0631\u0648\u0647)", splus: "\u0633\u0631\u0648\u0634 \u067E\u0644\u0627\u0633" };
var PLATS = ["tg", "bale", "eitaa", "rubika", "wa", "splus"];
var UA = "Mozilla/5.0 (compatible; RSSBot/1.0)";
var FULL_MIN = 500;
var FULL_MAX = 8e3;
var DEFAULT_PLANS = { tiers: { bronze: 5, silver: 10, gold: 20 }, days: { m1: 30, m3: 90, m6: 180, y1: 365 } };
var TIER_IDS = ["none", "bronze", "silver", "gold", "custom"];
var DUR_IDS = ["none", "m1", "m3", "m6", "y1", "custom"];
var STALE_MS = 6 * 60 * 60 * 1e3;
var TEHRAN_OFFSET_MS = 210 * 60 * 1e3;
// D1-backed compatibility storage. All existing application storage calls are
// routed through this adapter; the Worker does not use a KV namespace at runtime.
class D1KVStore {
  constructor(db) { this.db = db; this.pending = []; this.flushScheduled = false; this.flushing = null; }
  async enqueue(statement) {
    return new Promise((resolve, reject) => {
      this.pending.push({ statement, resolve, reject });
      if (!this.flushScheduled) {
        this.flushScheduled = true;
        queueMicrotask(() => { this.flushScheduled = false; this.flush().catch(() => {}); });
      }
    });
  }
  async flush() {
    if (this.flushing) { await this.flushing; if (this.pending.length) return this.flush(); return; }
    if (!this.pending.length) return;
    const batch = this.pending.splice(0, 50);
    this.flushing = this.db.batch(batch.map(x => x.statement));
    try {
      await this.flushing;
      for (const item of batch) item.resolve();
    } catch (error) {
      for (const item of batch) item.reject(error);
      throw error;
    } finally {
      this.flushing = null;
    }
    if (this.pending.length) return this.flush();
  }
  async get(key, options = {}) {
    await this.flush();
    const row = await this.db.prepare("SELECT value FROM app_kv WHERE key = ?1 AND (expires_at IS NULL OR expires_at > ?2)").bind(String(key), Math.floor(Date.now() / 1000)).first();
    if (!row) return null;
    if (options && options.type === "json") { try { return JSON.parse(row.value); } catch { return null; } }
    return row.value;
  }
  async put(key, value, options = {}) {
    const now = Math.floor(Date.now() / 1000);
    const ttl = Number(options?.expirationTtl);
    const expiresAt = Number.isFinite(ttl) && ttl > 0 ? now + Math.floor(ttl) : (Number.isFinite(Number(options?.expiration)) && Number(options.expiration) > 0 ? Math.floor(Number(options.expiration)) : null);
    // Avoid a physical UPDATE when both the stored value and expiration are
    // unchanged. SQLite's IS NOT comparison is NULL-safe, so NULL expirations
    // are handled correctly without an extra SELECT.
    return this.enqueue(this.db.prepare(
      "INSERT INTO app_kv (key, value, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4) " +
      "ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at " +
      "WHERE app_kv.value IS NOT excluded.value OR app_kv.expires_at IS NOT excluded.expires_at"
    ).bind(String(key), String(value), expiresAt, now));
  }
  async putIfAbsent(key, value, options = {}) {
    // Atomic lock acquisition for operations that must not run concurrently.
    // Expired rows are replaced in the same SQL statement, so a crashed Worker
    // cannot leave a permanent lock behind.
    await this.flush();
    const now = Math.floor(Date.now() / 1000);
    const ttl = Number(options?.expirationTtl);
    const expiresAt = Number.isFinite(ttl) && ttl > 0 ? now + Math.floor(ttl) : null;
    const result = await this.db.prepare(
      "INSERT INTO app_kv (key, value, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at WHERE app_kv.expires_at IS NOT NULL AND app_kv.expires_at <= ?4"
    ).bind(String(key), String(value), expiresAt, now).run();
    return Number(result?.meta?.changes || 0) > 0;
  }
  async deleteIfValue(key, expectedValue) {
    // Release only the lock owned by this invocation.
    await this.flush();
    const result = await this.db.prepare("DELETE FROM app_kv WHERE key = ?1 AND value = ?2")
      .bind(String(key), String(expectedValue)).run();
    return Number(result?.meta?.changes || 0) > 0;
  }
  async delete(key) {
    return this.enqueue(this.db.prepare("DELETE FROM app_kv WHERE key = ?1").bind(String(key)));
  }
  async list(options = {}) {
    await this.flush();
    const prefix = String(options.prefix || "");
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 1000));
    const cursor = options.cursor ? String(options.cursor) : "";
    const rows = await this.db.prepare("SELECT key, expires_at FROM app_kv WHERE substr(key, 1, ?1) = ?2 AND key > ?3 AND (expires_at IS NULL OR expires_at > ?4) ORDER BY key LIMIT ?5")
      .bind(prefix.length, prefix, cursor, Math.floor(Date.now() / 1000), limit + 1).all();
    const found = rows.results || [];
    const more = found.length > limit;
    const page = more ? found.slice(0, limit) : found;
    return { keys: page.map(r => ({ name: r.key, expiration: r.expires_at || undefined })), list_complete: !more, cursor: more && page.length ? page[page.length - 1].key : undefined };
  }
}
var __errLogLast = 0;
async function logError(env, scope, err) {
  try {
    const kv = env && env.BOT_KV;
    if (!kv) return;
    const now = Date.now();
    if (now - __errLogLast < 3e3) return;
    __errLogLast = now;
    const msg = String(err && err.message || err || "").slice(0, 300);
    let list = [];
    try { list = JSON.parse(await kv.get("log:errors") || "[]"); } catch {}
    if (!Array.isArray(list)) list = [];
    const last = list[0];
    if (last && last.scope === scope && last.msg === msg) { last.n = (last.n || 1) + 1; last.at = now; }
    else list.unshift({ at: now, scope: String(scope).slice(0, 80), msg, n: 1 });
    await kv.put("log:errors", JSON.stringify(list.slice(0, 50)), { expirationTtl: 2592e3 });
  } catch {}
}
__name(logError, "logError");
function runtimeEnv(env) {
  if (!env?.DB) throw new Error("D1 binding DB is not configured");
  const out = Object.create(env);
  Object.defineProperty(out, "BOT_KV", { value: new D1KVStore(env.DB), enumerable: true });
  return out;
}
var worker_default = {
  async fetch(request, env) {
    try {
      return await route(request, runtimeEnv(env));
    } catch (err) {
      console.error(err?.stack || err);
      const missingDb = /D1 binding DB is not configured/.test(String(err?.message || err));
      return json({ ok: false, error: missingDb ? "اتصال D1 با نام DB تنظیم نشده است. ابتدا دیتابیس و Binding را بسازید." : "\u062E\u0637\u0627\u06CC \u062F\u0627\u062E\u0644\u06CC \u0633\u0631\u0648\u0631 \u0631\u062E \u062F\u0627\u062F." }, missingDb ? 503 : 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAll(runtimeEnv(env)).catch(err => { console.error("Scheduled D1 error", err?.stack || err); return logError(runtimeEnv(env), "cron", err); }));
  }
};

// ---------------------------------------------------------------------------
// Customer portal for the multi-platform news publishing system (isolated from the legacy administrator session)
// Storage uses namespaced keys in the existing D1-backed BOT_KV adapter.
// Required secrets: RESEND_API_KEY, RESEND_FROM, AUTH_BOT_TOKEN,
// AUTH_BOT_USERNAME, AUTH_BOT_WEBHOOK_SECRET. Optional: ADMIN_NOTIFY_CHAT_ID.
// ---------------------------------------------------------------------------
function customerKey(kind, id) { return `khcustomer:${kind}:${id}`; }
function randomHex(bytes = 24) { return [...crypto.getRandomValues(new Uint8Array(bytes))].map(x => x.toString(16).padStart(2, '0')).join(''); }
function safeText(v, max = 180) { return String(v || '').trim().slice(0, max); }
async function customerPasswordHash(password, saltHex) {
  const salt=Uint8Array.from(String(saltHex).match(/.{2}/g)||[],x=>parseInt(x,16));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(password)),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:100000},key,256);
  return [...new Uint8Array(bits)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
async function setCustomerPassword(user,password) {
  user.passwordSalt=randomHex(16);
  user.passwordHash=await customerPasswordHash(password,user.passwordSalt);
  user.passwordUpdatedAt=Date.now();
}
async function customerSession(req, env) {
  const m = (req.headers.get('Cookie') || '').match(/(?:^|;\s*)kh_user_session=([^;]+)/);
  if (!m || !env.SESSION_SECRET) return null;
  const parts = m[1].split('.'); if (parts.length !== 2) return null;
  if (!safeEqual(parts[1], await hmac(parts[0], env.SESSION_SECRET))) return null;
  try {
    const d = JSON.parse(unb64url(parts[0]));
    if (d.exp <= Date.now() || !d.uid) return null;
    const u = await env.BOT_KV.get(customerKey('user', d.uid));
    if (!u) return null;
    const user = JSON.parse(u); return user.status === 'active' ? user : null;
  } catch { return null; }
}
async function customerSessionResponse(uid, env) {
  const payload = b64url(JSON.stringify({ uid, iat: Date.now(), exp: Date.now() + 30 * 86400 * 1000 }));
  const sig = await hmac(payload, env.SESSION_SECRET);
  return new Response(JSON.stringify({ ok: true }), { headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'set-cookie': `kh_user_session=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`
  }});
}
function customerLogout() { return new Response(JSON.stringify({ok:true}), {headers:{'content-type':'application/json','cache-control':'no-store','set-cookie':'kh_user_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0'}}); }
async function sendCustomerEmail(to, code, env) {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM) throw new Error('تنظیم RESEND_API_KEY و RESEND_FROM کامل نیست.');
  const r = await fetch('https://api.resend.com/emails', { method:'POST', headers:{ authorization:`Bearer ${env.RESEND_API_KEY}`, 'content-type':'application/json' }, body:JSON.stringify({ from:env.RESEND_FROM, to:[to], subject:'کد ورود سامانه انتشار خبر', text:`کد تأیید شما: ${code}\nاین کد تا ۵ دقیقه معتبر است. اگر این درخواست از طرف شما نیست، این پیام را نادیده بگیرید.` }), signal:AbortSignal.timeout(15000) });
  const d = await r.json().catch(()=>({})); if (!r.ok) throw new Error(d.message || `خطای سرویس ایمیل (${r.status})`);
}
async function incrementCustomerRateCounter(env, key, ttlSeconds) {
  await env.BOT_KV.flush();
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + Math.max(1, Math.floor(Number(ttlSeconds) || 3600));
  const row = await env.DB.prepare(
    "INSERT INTO app_kv (key, value, expires_at, updated_at) VALUES (?1, '1', ?2, ?3) " +
    "ON CONFLICT(key) DO UPDATE SET " +
    "value = CASE WHEN app_kv.expires_at IS NOT NULL AND app_kv.expires_at <= ?3 THEN '1' ELSE CAST(CAST(app_kv.value AS INTEGER) + 1 AS TEXT) END, " +
    "expires_at = CASE WHEN app_kv.expires_at IS NOT NULL AND app_kv.expires_at <= ?3 THEN excluded.expires_at ELSE app_kv.expires_at END, " +
    "updated_at = ?3 RETURNING value"
  ).bind(String(key), expiresAt, now).first();
  return Math.max(0, Number(row?.value) || 0);
}
async function incrementChallengeAttempt(env, key) {
  for (let retry = 0; retry < 4; retry++) {
    const raw = await env.BOT_KV.get(key);
    if (!raw) return { ok: false, missing: true };
    let challenge;
    try { challenge = JSON.parse(raw); } catch { return { ok: false, missing: true }; }
    if (Number(challenge.expiresAt || 0) < Date.now()) return { ok: false, expired: true };
    if (Number(challenge.attempts || 0) >= 5) {
      await env.BOT_KV.deleteIfValue(key, raw);
      return { ok: false, locked: true };
    }
    const now = Math.floor(Date.now() / 1000);
    const row = await env.DB.prepare(
      "UPDATE app_kv SET value = json_set(value, '$.attempts', COALESCE(CAST(json_extract(value, '$.attempts') AS INTEGER), 0) + 1), updated_at = ?1 " +
      "WHERE key = ?2 AND value = ?3 AND (expires_at IS NULL OR expires_at > ?1) " +
      "AND COALESCE(CAST(json_extract(value, '$.attempts') AS INTEGER), 0) < 5 RETURNING value"
    ).bind(now, String(key), raw).first();
    if (row?.value) {
      let updated = {};
      try { updated = JSON.parse(row.value); } catch {}
      const attempts = Number(updated.attempts) || 0;
      if (attempts >= 5) await env.BOT_KV.deleteIfValue(key, row.value);
      return { ok: true, attempts, locked: attempts >= 5 };
    }
  }
  return { ok: false, conflict: true };
}
async function createCustomerCode(env, id, extra = {}) {
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6,'0');
  await env.BOT_KV.put(customerKey('challenge', id), JSON.stringify({ hash:await sha256(code), expiresAt:Date.now()+5*60*1000, attempts:0, ...extra }), {expirationTtl:600});
  return code;
}
async function customerPasswordLogin(req,env) {
  const b=await readJson(req),identifier=safeText(b.identifier,254).toLowerCase(),password=String(b.password||'');
  if(!identifier||!password||password.length>200) return json({ok:false,error:'ایمیل یا شناسه عددی تلگرام و رمز عبور را وارد کنید.'},400);
  const ip=await sha256(req.headers.get('CF-Connecting-IP')||'unknown');
  const rateKey=customerKey('pwlimit',await sha256(ip+':'+identifier));
  const attempts=await incrementCustomerRateCounter(env,rateKey,3600);
  if(attempts>10) return json({ok:false,error:'تعداد تلاش‌های ورود بیش از حد مجاز است؛ یک ساعت دیگر دوباره تلاش کنید.'},429);
  let uid='';
  if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) uid=await env.BOT_KV.get(customerKey('email',await sha256(identifier)))||'';
  else if(/^\d{4,20}$/.test(identifier)) uid=await env.BOT_KV.get(customerKey('telegram',identifier))||'';
  const raw=uid?await env.BOT_KV.get(customerKey('user',uid)):null;
  const user=raw?JSON.parse(raw):null;
  let valid=false;
  if(user?.passwordSalt&&user?.passwordHash) valid=safeEqual(await customerPasswordHash(password,user.passwordSalt),user.passwordHash);
  else await customerPasswordHash(password,'00112233445566778899aabbccddeeff');
  if(!valid||user.status!=='active') return json({ok:false,error:'اطلاعات ورود نادرست است یا برای حساب رمز عبور تعیین نشده است.'},401);
  await env.BOT_KV.delete(rateKey);
  await ensureCustomerAdminProfile(env,user);
  return customerSessionResponse(uid,env);
}
async function customerAuthStart(req, env) {
  const b=await readJson(req), method=String(b.method||''), value=safeText(b.value,254).toLowerCase();
  if (!['email','telegram'].includes(method)) return json({ok:false,error:'روش تأیید نامعتبر است.'},400);
  const ipKey=customerKey('ratelimit', await sha256(req.headers.get('CF-Connecting-IP')||'unknown'));
  const count=await incrementCustomerRateCounter(env,ipKey,3600); if(count>10) return json({ok:false,error:'تعداد درخواست‌ها زیاد است؛ بعداً دوباره تلاش کنید.'},429);
  if(method==='email') {
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return json({ok:false,error:'ایمیل معتبر وارد کنید.'},400);
    const id='em_'+await sha256(value); const code=await createCustomerCode(env,id,{method,email:value});
    try { await sendCustomerEmail(value,code,env); } catch(e) { await env.BOT_KV.delete(customerKey('challenge',id)); return json({ok:false,error:e.message},503); }
    return json({ok:true,message:'کد تأیید به ایمیل شما ارسال شد.'});
  }
  if(!env.AUTH_BOT_TOKEN || !env.AUTH_BOT_USERNAME) return json({ok:false,error:'ربات مستقل تأیید هویت هنوز پیکربندی نشده است.'},503);
  const nonce=randomHex(16), id='tg_'+nonce;
  await env.BOT_KV.put(customerKey('tgstart',nonce),JSON.stringify({createdAt:Date.now()}),{expirationTtl:600});
  return json({ok:true,telegramUrl:`https://t.me/${String(env.AUTH_BOT_USERNAME).replace(/^@/,'')}?start=${nonce}`,challenge:id,message:'لینک را باز کنید و Start را بزنید؛ کد در گفت‌وگوی ربات برایتان ارسال می‌شود.'});
}
async function customerAuthConfirm(req, env) {
  const b=await readJson(req), method=String(b.method||''), code=safeText(b.code,6);
  if(!/^\d{6}$/.test(code)) return json({ok:false,error:'کد باید شش رقم باشد.'},400);
  let id='', challenge=null;
  if(method==='email') { const email=safeText(b.value,254).toLowerCase(); id='em_'+await sha256(email); }
  else if(method==='telegram') id=safeText(b.challenge,80);
  else return json({ok:false,error:'روش تأیید نامعتبر است.'},400);
  const challengeKey=customerKey('challenge',id);
  const raw=await env.BOT_KV.get(challengeKey); if(!raw) return json({ok:false,error:'کد منقضی شده یا درخواست پیدا نشد.'},400);
  try { challenge=JSON.parse(raw); } catch { return json({ok:false,error:'درخواست تأیید معتبر نیست.'},400); }
  if(challenge.expiresAt<Date.now()) return json({ok:false,error:'کد منقضی شده است.'},400);
  if(challenge.method && challenge.method!==method) return json({ok:false,error:'روش تأیید با درخواست اولیه یکسان نیست.'},400);
  if((challenge.attempts||0)>=5) { await env.BOT_KV.deleteIfValue(challengeKey,raw); return json({ok:false,error:'تعداد تلاش‌ها بیش از حد مجاز است.'},429); }
  if(!safeEqual(await sha256(code),challenge.hash)) {
    const bumped=await incrementChallengeAttempt(env,challengeKey);
    if(bumped.locked) return json({ok:false,error:'تعداد تلاش‌ها بیش از حد مجاز است؛ کد جدید درخواست کنید.'},429);
    if(!bumped.ok) return json({ok:false,error:'کد منقضی شده یا درخواست هم‌زمان مصرف شده است.'},409);
    return json({ok:false,error:'کد تأیید اشتباه است.'},401);
  }
  let uid, user;
  const newPassword=String(b.newPassword||''),confirmPassword=String(b.confirmPassword||'');
  if(newPassword||confirmPassword) {
    if(newPassword.length<10||newPassword.length>200) return json({ok:false,error:'رمز عبور باید حداقل ۱۰ نویسه باشد.'},400);
    if(newPassword!==confirmPassword) return json({ok:false,error:'تکرار رمز عبور با رمز عبور یکسان نیست.'},400);
  }
  if(method==='email') {
    const email=challenge.email; const existing=await env.BOT_KV.get(customerKey('email',await sha256(email)));
    uid=existing||('u_'+randomHex(12));
    const old=await env.BOT_KV.get(customerKey('user',uid)); user=old?JSON.parse(old):{id:uid,createdAt:Date.now(),status:'active',botRequestId:null};
    user.email=email; user.emailVerifiedAt=Date.now();
  } else {
    if(!challenge.chatId) return json({ok:false,error:'ابتدا ربات تأیید هویت را Start کنید.'},400);
    const oldId=await env.BOT_KV.get(customerKey('telegram',String(challenge.chatId)));
    uid=oldId||('u_'+randomHex(12)); const old=await env.BOT_KV.get(customerKey('user',uid));
    user=old?JSON.parse(old):{id:uid,createdAt:Date.now(),status:'active',botRequestId:null};
    user.telegramChatId=String(challenge.chatId); user.telegramVerifiedAt=Date.now();
  }
  if(!user.passwordHash&&!newPassword) return json({ok:false,error:'برای تکمیل ثبت‌نام، رمز عبور و تکرار آن را وارد کنید.'},400);
  // Consume only after all input checks pass; this exact-value delete is atomic.
  if(!await env.BOT_KV.deleteIfValue(challengeKey,raw)) return json({ok:false,error:'این کد قبلاً استفاده شده یا درخواست تغییر کرده است؛ کد جدید بگیرید.'},409);
  if(method==='email') await env.BOT_KV.put(customerKey('email',await sha256(challenge.email)),uid);
  else await env.BOT_KV.put(customerKey('telegram',String(challenge.chatId)),uid);
  if(newPassword) await setCustomerPassword(user,newPassword);
  await env.BOT_KV.put(customerKey('user',uid),JSON.stringify(user)); await ensureCustomerAdminProfile(env,user);
  return customerSessionResponse(uid,env);
}
async function customerAuthTelegramWebhook(req, env, url) {
  // Telegram only accepts A-Z, a-z, 0-9, underscore and hyphen in secret_token.
  // Derive a stable hexadecimal token from the configured secret so punctuation
  // in the Cloudflare secret cannot make setWebhook fail.
  const configuredSecret=String(env.AUTH_BOT_WEBHOOK_SECRET||'');
  if(!configuredSecret) return new Response('Not found',{status:404});
  const telegramSecret=await sha256(configuredSecret);
  const secret=String(url.pathname.split('/').pop()||'');
  if(!safeEqual(secret,telegramSecret) || !safeEqual(req.headers.get('x-telegram-bot-api-secret-token')||'',telegramSecret)) return new Response('Not found',{status:404});
  const update=await readJson(req), msg=update.message, chatId=msg?.chat?.id, text=String(msg?.text||'').trim();
  if(!chatId) return new Response('ok');
  const startMatch=text.match(/^\/start(?:@\w+)?\s+([a-f0-9]{32})$/i);
  if(!startMatch) return new Response('ok');
  const nonce=startMatch[1].toLowerCase(), startKey=customerKey('tgstart',nonce), start=await env.BOT_KV.get(startKey);
  if(!start || !await env.BOT_KV.deleteIfValue(startKey,start)) {
    await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{chat_id:chatId,text:'لینک ورود منقضی شده یا قبلاً استفاده شده است؛ از صفحه ورود لینک تازه دریافت کنید.'}).catch(()=>{});
    return new Response('ok');
  }
  const challengeId='tg_'+nonce; const code=await createCustomerCode(env,challengeId,{method:'telegram',chatId:String(chatId)});
  try {
    await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{chat_id:chatId,text:`کد تأیید سامانه انتشار خبر: ${code}\nاین کد تا ۵ دقیقه معتبر است.`});
  } catch(e) {
    await env.BOT_KV.delete(customerKey('challenge',challengeId));
    console.error('auth bot send:',e.message);
    await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{chat_id:chatId,text:'ارسال کد با خطا روبه‌رو شد؛ از صفحه ورود لینک تازه دریافت کنید.'}).catch(()=>{});
  }
  return new Response('ok');
}
async function customerBotSubmit(req, env, user) {
  const b=await readJson(req), token=safeText(b.token,300);
  if(!TOKEN_RE.test(token)) return json({ok:false,error:'توکن تلگرام معتبر نیست.'},400);
  if(user.botRequestId) {
    const prev=await env.BOT_KV.get(customerKey('request',user.botRequestId));
    // Prevent duplicate simultaneous submissions, but allow an active bot token to be replaced.
    if(prev && JSON.parse(prev).status==='pending') return json({ok:false,error:'درخواست قبلی هنوز در انتظار بررسی مدیر است؛ پس از بررسی می‌توانید توکن را تغییر دهید.'},409);
  }
  let me; try { me=await telegram(token,'getMe',{}); } catch(e) { return json({ok:false,error:'اعتبارسنجی ربات ناموفق بود: '+String(e.message).slice(0,180)},400); }
  const existingRequests=await env.BOT_KV.list({prefix:'khcustomer:request:',limit:1000});
  for(const k of existingRequests.keys||[]) { const raw=await env.BOT_KV.get(k.name); if(!raw) continue; const old=JSON.parse(raw); if(String(old.botId)===String(me.id) && old.userId!==user.id && ['pending','active'].includes(old.status)) return json({ok:false,error:'این ربات قبلاً توسط حساب دیگری ثبت شده است.'},409); }
  const rid='br_'+randomHex(12), now=Date.now();
  const request={id:rid,userId:user.id,botTokenEnc:await encryptText(token,env),botId:String(me.id),botUsername:String(me.username||''),botName:String(me.first_name||''),status:'pending',createdAt:now,updatedAt:now};
  await env.BOT_KV.put(customerKey('request',rid),JSON.stringify(request));
  user.botRequestId=rid; await env.BOT_KV.put(customerKey('user',user.id),JSON.stringify(user));
  // The token has already passed getMe validation. Copy it immediately to
  // the same customer's dedicated management-bot field, still encrypted.
  const customerProfile=await ensureCustomerAdminProfile(env,user);
  if(!customerProfile || String(customerProfile.customerUserId)!==String(user.id)) return json({ok:false,error:'توکن معتبر است اما پروفایل مدیریتی اختصاصی مشتری ساخته نشد.'},500);
  customerProfile.controlBotTokenEnc=request.botTokenEnc;
  customerProfile.controlBotUsername=request.botUsername;
  customerProfile.controlWebhookKey=''; customerProfile.controlWebhookSecret=''; customerProfile.controlStartHash='';
  await env.BOT_KV.delete('control:owner:'+String(customerProfile.id));
  const customerProfiles=await getProfiles(env); customerProfiles.items[customerProfile.id]=normProfile(customerProfile); await putProfiles(env,customerProfiles);
  if(env.ADMIN_NOTIFY_CHAT_ID && env.AUTH_BOT_TOKEN) await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{chat_id:env.ADMIN_NOTIFY_CHAT_ID,text:`درخواست اتصال ربات جدید سامانه انتشار خبر\nربات: @${request.botUsername}\nتوکن به‌صورت خودکار در پروفایل اختصاصی مشتری ذخیره شد.\nشناسه درخواست: ${rid}\nبرای بررسی وارد پنل مدیریت شوید.`}).catch(e=>console.error('admin notify:',e.message));
  return json({ok:true,status:'pending',message:'درخواست ثبت شد و پس از بررسی مدیر فعال خواهد شد.'});
}
async function customerBotStatus(env,user) {
  if(!user.botRequestId) return json({ok:true,request:null});
  const raw=await env.BOT_KV.get(customerKey('request',user.botRequestId));
  if(!raw) return json({ok:true,request:null});
  const r=JSON.parse(raw); let activationLink=''; if(r.status==='active'&&r.activationLinkEnc&&(!r.activationLinkExpiresAt||r.activationLinkExpiresAt>Date.now())) { try { activationLink=await decryptText(r.activationLinkEnc,env); } catch (e) { await logError(env, "decrypt-activation-link", e); } } return json({ok:true,request:{id:r.id,botUsername:r.botUsername,status:r.status,createdAt:r.createdAt,updatedAt:r.updatedAt,rejectionReason:r.rejectionReason||'',activationLink}});
}
async function ensureCustomerAdminProfile(env, user) {
  if (!user || !user.id) return null;
  const store = await getProfiles(env);
  const id = String(user.adminProfileId || ('customer_' + user.id));
  const old = store.items[id] || null;
  const name = safeText(user.profileName || user.email || ('کاربر ' + (user.telegramChatId || user.id)), 60) || 'پروفایل کاربر';
  const profile = old || normProfile({
    id, name, owner: user.email || (user.telegramChatId ? 'تلگرام ' + user.telegramChatId : user.id),
    customerUserId: user.id, customerManaged: true, enabled: true, feeds: [], manual: [], off: [],
    fullFeeds: [], linkFeeds: [], feedNames: {}, sourceChannels: [], sourceChannelsByPlatform: {},
    sourceChannelMode: 'auto', sourceChannelRoutes: {}, sourceWebhookKey: randomHex(32),
    dedup: 'normal', site: '', sig: '', sub: defaultSub()
  });
  profile.customerUserId = user.id;
  profile.customerManaged = true;
  profile.name = name;
  profile.owner = old ? (profile.owner || user.email || (user.telegramChatId ? 'تلگرام ' + user.telegramChatId : user.id)) : (user.email || (user.telegramChatId ? 'تلگرام ' + user.telegramChatId : user.id));
  if (!Array.isArray(profile.feeds)) profile.feeds = [];
  const rawSettings = await env.BOT_KV.get(customerKey('platforms', user.id));
  let settings = {};
  try { settings = rawSettings ? JSON.parse(rawSettings) : {}; } catch {}
  let tgTokenEnc = '';
  if (user.botRequestId) {
    const requestRaw = await env.BOT_KV.get(customerKey('request', user.botRequestId));
    if (requestRaw) {
      try {
        const request = JSON.parse(requestRaw);
        if (request.status === 'active') tgTokenEnc = request.botTokenEnc || '';
      } catch {}
    }
  }
  for (const platform of PLATS) {
    const saved = settings[platform] || {};
    const tokenEnc = platform === 'tg' ? (tgTokenEnc || profile.tg?.tokenEnc || '') : (saved.tokenEnc || '');
    const chat = String(saved.chat || profile[platform]?.chat || '').trim();
    const previous = profile[platform] || {};
    const wasConfigured = !!(previous.tokenEnc && previous.chat);
    profile[platform] = {
      ...previous,
      on: wasConfigured ? previous.on === true : !!(tokenEnc && chat),
      chat,
      tokenEnc,
      sig: previous.sig || '',
      footer: previous.footer || ''
    };
  }
  store.items[id] = normProfile(profile);
  if (!store.order.includes(id)) store.order.push(id);
  await putProfiles(env, store);
  if (user.adminProfileId !== id) {
    user.adminProfileId = id;
    await env.BOT_KV.put(customerKey('user', user.id), JSON.stringify(user));
  }
  return store.items[id];
}
async function customerProfileUpdate(req, env, user) {
  const b = await readJson(req);
  const name = safeText(b.name, 60);
  if (!name || name.length < 2) return json({ok:false,error:'نام پروفایل باید حداقل ۲ نویسه داشته باشد.'},400);
  user.profileName = name;
  await env.BOT_KV.put(customerKey('user', user.id), JSON.stringify(user));
  const profile = await ensureCustomerAdminProfile(env, user);
  if (!profile || profile.customerUserId !== user.id) return json({ok:false,error:'پروفایل مدیریتی حساب پیدا نشد.'},500);
  return json({ok:true,name:profile.name,message:'نام پروفایل با موفقیت ذخیره و در پنل مدیریت همگام شد.'});
}
async function customerPlatformTest(req, env, user) {
  const b = await readJson(req), id = String(b.platform || '');
  if (!PLATS.includes(id)) return json({ok:false,error:'پیام‌رسان انتخاب‌شده معتبر نیست.'},400);
  try {
    const profile = await ensureCustomerAdminProfile(env, user);
    if (!profile || profile.customerUserId !== user.id) return json({ok:false,error:'پروفایل کاربری پیدا نشد.'},404);
    if (profile.adminSuspended === true || profile.enabled === false) return json({ok:false,error:'این پروفایل توسط مدیریت سامانه غیرفعال شده است؛ ارسال آزمایشی تا زمان فعال‌سازی مجدد توسط مدیر امکان‌پذیر نیست.'},403);
    if (id === 'tg' && !profile.tg?.tokenEnc) return json({ok:false,error:'ابتدا ربات تلگرام را ثبت کنید و منتظر تأیید مدیر بمانید.'},400);
    const sender = await buildPlatform(env, profile, id, true);
    if (!sender) return json({ok:false,error:'ابتدا توکن و شناسه مقصد این پیام‌رسان را ذخیره کنید.'},400);
    const origin = new URL(req.url).origin;
    await sender.send({title:'✅ پیام آزمایشی پنل انتشار خبر',summary:'اتصال ربات به این مقصد برقرار است. این پیام برای آزمایش ارسال شده است.',full:'اتصال ربات به این مقصد برقرار است. این پیام برای آزمایش ارسال شده است.',link:origin,image:'',guid:'customer-test-'+Date.now(),showLink:true,siteName:profile.name});
    return json({ok:true,message:'پیام آزمایشی با موفقیت به '+LABELS[id]+' ارسال شد.'});
  } catch (e) {
    return json({ok:false,error:'ارسال پیام آزمایشی ناموفق بود: '+String(e?.message||e).slice(0,400)},502);
  }
}
async function customerPlatformSettings(req, env, user) {
  const key=customerKey('platforms',user.id);
  if(req.method==='GET') {
    const raw=await env.BOT_KV.get(key), saved=raw?JSON.parse(raw):{};
    const platforms={};
    for(const id of ['tg','bale','eitaa','rubika','wa','splus']) {
      const x=saved[id]||{};
      platforms[id]={configured:!!(x.tokenEnc||id==='tg'&&user.botRequestId),chat:x.chat||'',updatedAt:x.updatedAt||0};
    }
    return json({ok:true,platforms});
  }
  if(req.method!=='POST') return json({ok:false,error:'روش درخواست نامعتبر است.'},405);
  const b=await readJson(req), id=String(b.platform||'');
  if(!['tg','bale','eitaa','rubika','wa','splus'].includes(id)) return json({ok:false,error:'پیام‌رسان انتخاب‌شده معتبر نیست.'},400);
  const token=safeText(b.token,300), chat=safeText(b.chat,180);
  if(id==='tg' && token) return json({ok:false,error:'توکن تلگرام از بخش اتصال ربات تلگرام ثبت و برای تأیید مدیر ارسال می‌شود.'},400);
  if(token && !TOKEN_RULES[id].test(token)) return json({ok:false,error:`قالب توکن ${LABELS[id]} معتبر نیست.`},400);
  if(id==='wa' && token) { try { waParse(token); } catch(e) { return json({ok:false,error:e.message},400); } }
  if(chat && !CHAT_RULES[id].test(chat)) return json({ok:false,error:`شناسه مقصد ${LABELS[id]} معتبر نیست. نمونه: ${CHAT_HINT[id]}`},400);
  const raw=await env.BOT_KV.get(key), saved=raw?JSON.parse(raw):{};
  const old=saved[id]||{};
  const next={...old,updatedAt:Date.now()};
  if(token) next.tokenEnc=await encryptText(token,env);
  if(b.clearToken===true) delete next.tokenEnc;
  if(chat) next.chat=chat;
  else if(b.clearChat===true) delete next.chat;
  saved[id]=next;
  await env.BOT_KV.put(key,JSON.stringify(saved));
  await ensureCustomerAdminProfile(env,user);
  return json({ok:true,message:`تنظیمات ${LABELS[id]} با موفقیت ذخیره شد و در پروفایل مدیریتی شما نیز ثبت شد.`,configured:!!(next.tokenEnc||id==='tg'&&user.botRequestId)});
}
async function adminCustomerRequests(env) {
  const page=await env.BOT_KV.list({prefix:'khcustomer:request:',limit:1000}); const out=[];
  for(const k of page.keys||[]) { const raw=await env.BOT_KV.get(k.name); if(!raw) continue; const r=JSON.parse(raw); const ur=await env.BOT_KV.get(customerKey('user',r.userId)); const u=ur?JSON.parse(ur):{}; out.push({id:r.id,userId:r.userId,email:u.email||'',telegramChatId:u.telegramChatId||'',botUsername:r.botUsername,botName:r.botName,status:r.status,createdAt:r.createdAt,rejectionReason:r.rejectionReason||''}); }
  out.sort((a,b)=>b.createdAt-a.createdAt); return json({ok:true,requests:out});
}
async function adminManageCustomer(req, env) {
  const b=await readJson(req), profileId=safeText(b.profileId,120), action=String(b.action||'');
  const store=await getProfiles(env), p=store.items[profileId];
  if(!p || !p.customerManaged) return json({ok:false,error:'پروفایل مشتری پیدا نشد.'},404);
  if(action==='toggle') {
    p.adminSuspended = b.enabled !== true;
    if (p.adminSuspended) p.enabled = false;
    else p.enabled = true;
  } else if(action==='extend') {
    const days=Math.floor(Number(b.days));
    if(!(days>=1&&days<=3650)) return json({ok:false,error:'مدت تمدید باید بین ۱ تا ۳۶۵۰ روز باشد.'},400);
    const base=Math.max(Date.now(),Number(p.sub?.expiresAt)||0);
    p.sub={...(p.sub||defaultSub()),tier:p.sub?.tier&&p.sub.tier!=='none'?p.sub.tier:'custom',daily:Math.max(1,Number(p.sub?.daily)||100),dur:'custom',days,expiresAt:base+days*86400000};
    if (!p.adminSuspended) p.enabled=true;
  } else if(action==='set-expiry') {
    const date=String(b.date||'');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ok:false,error:'تاریخ پایان اشتراک معتبر نیست.'},400);
    const expiry=Date.parse(date+'T23:59:59+03:30');
    if(!Number.isFinite(expiry)||expiry<=Date.now()) return json({ok:false,error:'تاریخ پایان باید در آینده باشد.'},400);
    p.sub={...(p.sub||defaultSub()),tier:p.sub?.tier&&p.sub.tier!=='none'?p.sub.tier:'custom',daily:Math.max(1,Number(p.sub?.daily)||100),dur:'custom',days:Math.ceil((expiry-Date.now())/86400000),expiresAt:expiry};
    if (!p.adminSuspended) p.enabled=true;
  } else return json({ok:false,error:'عملیات نامعتبر است.'},400);
  store.items[profileId]=normProfile(p); await putProfiles(env,store);
  return json({ok:true,message:action==='toggle'?(p.enabled?'مشتری فعال شد.':'مشتری تعلیق شد و انتشار متوقف شد.'):'اشتراک مشتری تمدید و حساب فعال شد.'});
}
async function customerSubscriptionStatus(env,user) {
  const profile=await ensureCustomerAdminProfile(env,user);
  if(!profile || String(profile.customerUserId)!==String(user.id)) return json({ok:false,error:'پروفایل مشتری پیدا نشد.'},404);
  const expiresAt=Number(profile.sub?.expiresAt)||0;
  return json({ok:true,enabled:profile.enabled!==false && profile.adminSuspended!==true,adminSuspended:profile.adminSuspended===true,expired:subExpired(profile),expiresAt,remainingDays:subRemainingDays(profile),tier:profile.sub?.tier||'none',daily:subDaily(profile,await getPlans(env))});
}
async function adminReviewCustomerRequest(req, env, b) {
  const approve=b.approve===true, rid=safeText(b.id,100), raw=await env.BOT_KV.get(customerKey('request',rid));
  if(!raw) return json({ok:false,error:'درخواست پیدا نشد.'},404);
  const r=JSON.parse(raw); if(r.status!=='pending') return json({ok:false,error:'این درخواست قبلاً بررسی شده است.'},409);
  const userRaw=await env.BOT_KV.get(customerKey('user',r.userId));
  const customer=userRaw?JSON.parse(userRaw):null;
  if(!approve) {
    r.status='rejected'; r.rejectionReason=safeText(b.reason,250)||'درخواست توسط مدیر رد شد.'; r.updatedAt=Date.now(); await env.BOT_KV.put(customerKey('request',rid),JSON.stringify(r));
    if(customer){const profile=await ensureCustomerAdminProfile(env,customer);if(profile&&profile.controlBotTokenEnc===r.botTokenEnc){profile.controlBotTokenEnc='';profile.controlBotUsername='';profile.controlWebhookKey='';profile.controlWebhookSecret='';profile.controlStartHash='';const store=await getProfiles(env);store.items[profile.id]=normProfile(profile);await putProfiles(env,store);}}
    return json({ok:true,message:'درخواست رد شد و توکن ثبت‌شده از فیلد ربات مدیریت اختصاصی این مشتری پاک شد.'});
  }
  if(!customer) return json({ok:false,error:'حساب کاربری صاحب این درخواست پیدا نشد.'},404);
  let token; try { token=await decryptText(r.botTokenEnc,env); const me=await telegram(token,'getMe',{}); if(String(me.id)!==String(r.botId)) throw new Error('مشخصات ربات با توکن ذخیره‌شده مطابقت ندارد.'); r.botUsername=String(me.username||r.botUsername||''); }
  catch(e) { return json({ok:false,error:'بررسی توکن ناموفق بود: '+String(e.message).slice(0,180)},400); }

  // Activate the customer's dedicated management bot directly on the profile
  // webhook. The administrator never needs to copy a webhook URL.
  const profile=await ensureCustomerAdminProfile(env,customer);
  if(!profile || String(profile.customerUserId)!==String(customer.id)) return json({ok:false,error:'پروفایل مدیریتی اختصاصی مشتری پیدا نشد.'},500);
  const profileStore=await getProfiles(env);
  const storedProfile=profileStore.items[profile.id] || profile;
  const previousProfile=JSON.stringify(storedProfile);
  const hookKey=randomHex(32), hookSecret=randomHex(32), origin=new URL(req.url).origin;
  const webhookUrl=`${origin}/tg-webhook/${encodeURIComponent(profile.id)}/${encodeURIComponent(hookKey)}`;
  let activationLink='';
  const currentOwner=await controlOwnerForProfile(env,profile.id);
  if(!currentOwner) {
    const startCode=randomHex(24);
    storedProfile.controlStartHash=await sha256(startCode);
    activationLink=`https://t.me/${encodeURIComponent(r.botUsername)}?start=${startCode}`;
    r.activationLinkEnc=await encryptText(activationLink,env);
    r.activationLinkExpiresAt=Date.now()+7*24*60*60*1000;
  } else {
    storedProfile.controlStartHash='';
    r.activationLinkEnc='';
    r.activationLinkExpiresAt=0;
  }
  storedProfile.controlBotTokenEnc=r.botTokenEnc;
  storedProfile.controlBotUsername=String(r.botUsername||'');
  storedProfile.controlWebhookKey=hookKey;
  storedProfile.controlWebhookSecret=hookSecret;
  profileStore.items[profile.id]=normProfile(storedProfile);
  await putProfiles(env,profileStore);

  try {
    const existing=await telegram(token,'getWebhookInfo',{});
    if(existing?.url && existing.url!==webhookUrl) {
      let ownedPreviousWebhook=existing.url.includes('/tg-webhook/'+encodeURIComponent(profile.id)+'/');
      if(!ownedPreviousWebhook) {
        const priorPage=await env.BOT_KV.list({prefix:'khcustomer:request:',limit:1000});
        for(const item of priorPage.keys||[]) {
          const priorRaw=await env.BOT_KV.get(item.name); if(!priorRaw) continue;
          const prior=JSON.parse(priorRaw);
          if(prior.userId===r.userId && prior.botId===r.botId && ['active','approved'].includes(prior.status) && existing.url.includes('/customer-bot-webhook/'+prior.id+'/')) { ownedPreviousWebhook=true; break; }
        }
      }
      if(!ownedPreviousWebhook) throw new Error('این ربات در حال حاضر وب‌هوک متعلق به سرویس دیگری دارد. ابتدا وب‌هوک قبلی را حذف کنید.');
    }
    await telegram(token,'setWebhook',{url:webhookUrl,secret_token:hookSecret,allowed_updates:['message','callback_query','channel_post'],drop_pending_updates:false});
  } catch(e) {
    try { profileStore.items[profile.id]=normProfile(JSON.parse(previousProfile)); await putProfiles(env,profileStore); } catch(restoreError) { console.error('customer profile rollback:',restoreError?.message||restoreError); }
    return json({ok:false,error:'فعال‌سازی خودکار وب‌هوک ناموفق بود: '+String(e.message).slice(0,200)},502);
  }

  r.status='active'; r.webhookKey=hookKey; r.webhookSecret=hookSecret; r.updatedAt=Date.now();
  await env.BOT_KV.put(customerKey('request',rid),JSON.stringify(r));
  // Re-sync platform credentials now that the request is active.
  const syncedProfile=await ensureCustomerAdminProfile(env,customer);
  if(!syncedProfile || String(syncedProfile.customerUserId)!==String(customer.id)) {
    return json({ok:false,error:'وب‌هوک فعال شد اما همگام‌سازی پروفایل مشتری ناموفق بود.'},500);
  }
  syncedProfile.controlBotTokenEnc=r.botTokenEnc;
  syncedProfile.controlBotUsername=String(r.botUsername||'');
  syncedProfile.controlWebhookKey=hookKey;
  syncedProfile.controlWebhookSecret=hookSecret;
  if(!currentOwner && activationLink) syncedProfile.controlStartHash=storedProfile.controlStartHash;
  const finalStore=await getProfiles(env); finalStore.items[syncedProfile.id]=normProfile(syncedProfile); await putProfiles(env,finalStore);

  let linkSent=false, sendWarning='';
  if(activationLink && customer.telegramChatId && env.AUTH_BOT_TOKEN) {
    try {
      await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{
        chat_id:customer.telegramChatId,
        text:`✅ ربات اختصاصی شما تأیید و فعال شد.\n\nبرای اتصال حساب تلگرام خود به ربات مدیریتی اختصاصی، روی لینک زیر بزنید و Start را انتخاب کنید:\n${activationLink}\n\nاین لینک فقط یک‌بار قابل استفاده است و تا ۷ روز اعتبار دارد.`
      });
      linkSent=true;
    } catch(e) { sendWarning=' وب‌هوک فعال شد، اما ارسال خودکار لینک از ربات تأیید هویت ناموفق بود؛ لینک در پنل کاربری نمایش داده می‌شود.'; console.error('customer activation link send:',e?.message||e); }
  }
  if(env.ADMIN_NOTIFY_CHAT_ID && env.AUTH_BOT_TOKEN) {
    await telegram(env.AUTH_BOT_TOKEN,'sendMessage',{chat_id:env.ADMIN_NOTIFY_CHAT_ID,text:`✅ درخواست ربات مشتری تأیید و وب‌هوک خودکار فعال شد.\nربات: @${r.botUsername}\nپروفایل: ${syncedProfile.name}\nارسال لینک به مشتری: ${linkSent?'موفق':'انجام نشد/نیازی نبود'}\nشناسه درخواست: ${rid}`}).catch(e=>console.error('admin notify:',e.message));
  }
  return json({ok:true,linkSent,activationLink:activationLink||'',message:`ربات @${r.botUsername} تأیید شد؛ وب‌هوک به‌صورت خودکار فعال و توکن در پروفایل اختصاصی ثبت شد.${linkSent?' لینک اتصال نیز برای مشتری ارسال شد.':sendWarning}`});
}
async function customerBotWebhook(req, env, url) {
  const parts=url.pathname.split('/').filter(Boolean), rid=parts[1]||'', key=parts[2]||'';
  const raw=await env.BOT_KV.get(customerKey('request',rid)); if(!raw) return new Response('Not found',{status:404});
  const r=JSON.parse(raw); if(r.status!=='active'||!safeEqual(key,r.webhookKey)||!safeEqual(req.headers.get('x-telegram-bot-api-secret-token')||'',r.webhookSecret)) return new Response('Forbidden',{status:403});
  const update=await readJson(req), msg=update.message;
  if(msg?.chat?.id && msg?.text) { let token=''; try {
    token=await decryptText(r.botTokenEnc,env);
    const command=String(msg.text).trim().split(/\s+/)[0].split('@')[0];
    const reply=command==='/start' ? 'ربات شما با موفقیت به سامانه انتشار خبر متصل شده است. برای مشاهده وضعیت اتصال و مدیریت حساب، وارد پنل کاربری سامانه انتشار خبر شوید.' : command==='/help' ? 'راهنما: این ربات به حساب سامانه انتشار خبر شما متصل است. مدیریت اتصال و وضعیت درخواست از پنل کاربری انجام می‌شود.' : command==='/status' ? 'وضعیت ربات: فعال و متصل به سامانه انتشار خبر.' : 'برای راهنما دستور /help را ارسال کنید.';
    await telegram(token,'sendMessage',{chat_id:msg.chat.id,text:reply});
  } catch(e) { console.error('customer bot webhook:',e.message); } }
  return new Response('ok');
}
function customerPortalPage() {
 return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>پنل کاربران سامانه انتشار خبر</title>${styles()}<style>
:root{color-scheme:light;--pbg:#f3f6fa;--pcard:#fff;--pline:#d8e0ea;--ptxt:#172334;--pmuted:#687789;--pinput:#fff;--pstatus:#eef3f8}
body{background:var(--pbg);color:var(--ptxt);transition:background .2s,color .2s}.portal{max-width:760px;margin:30px auto}
.portal .card{background:var(--pcard);border:1px solid var(--pline);border-radius:14px;padding:18px;margin:14px 0}
.portal input,.portal select{width:100%;padding:12px;margin:7px 0 12px;border:1px solid var(--pline);border-radius:8px;background:var(--pinput);color:var(--ptxt)}
.portal button{padding:11px 16px;border:0;border-radius:8px;cursor:pointer}.portal .primary{background:#1769aa;color:white}.portal .test-btn{background:#e8f1fb;color:#14558b;margin-top:8px}.portal .guidebox{border:1px solid var(--pline);border-radius:9px;padding:10px;margin:10px 0;background:var(--pstatus)}.portal .guidebox summary{cursor:pointer;font-weight:700}.portal .guidebox ol{padding-right:22px;line-height:2}.portal .guidebox li{margin:4px 0}.portal .test-result{display:block;margin-top:8px;overflow-wrap:anywhere}.muted{color:var(--pmuted);font-size:13px}
.status{padding:10px;border-radius:8px;background:var(--pstatus);margin-top:10px;overflow-wrap:anywhere}.theme-toggle{float:left;background:transparent!important;color:var(--ptxt);border:1px solid var(--pline)!important}
body[data-theme=dark]{color-scheme:dark;--pbg:#0b1220;--pcard:#142033;--pline:#2b3d55;--ptxt:#e8eef7;--pmuted:#a5b4c7;--pinput:#0e1929;--pstatus:#1c2c42}body[data-theme=dark] a{color:#8dbbff}
/* Customer sign-in */
body:has(#auth:not([hidden])){min-height:100vh;background:radial-gradient(ellipse at 75% 4%,#e0f1ec,transparent 58%),#f3f5f2}
body[data-theme=dark]:has(#auth:not([hidden])){background:radial-gradient(ellipse at 75% 4%,#163832,transparent 58%),#101c20}
.portal:has(>#auth:not([hidden])){max-width:468px!important;width:calc(100% - 32px)!important;margin:clamp(16px,5vh,58px) auto!important;padding:0!important;background:transparent!important;box-shadow:none!important}
.portal:has(>#auth:not([hidden]))>h1,.portal:has(>#auth:not([hidden]))>p.muted{display:none}
.portal:has(>#auth:not([hidden]))>#themeToggle{float:none;display:block;margin:0 auto 12px 0;padding:7px 12px;border-radius:20px;font-size:12px}
#auth{--accent:#116451;--accent-bg:#e9f4ef;--action:#105f4e;background:var(--pcard);color:var(--ptxt);border:1px solid var(--pline);box-shadow:0 18px 54px #133c3212;border-radius:24px;overflow:hidden;text-align:start}
body[data-theme=dark] #auth{--accent:#88dcc1;--accent-bg:#1a3534;--action:#125d4c}
#auth[hidden],#auth [hidden]{display:none!important}
#auth .access-brand{display:flex;align-items:center;gap:14px;min-height:88px;padding:20px clamp(20px,7vw,34px);color:#fff;background:repeating-radial-gradient(ellipse at 0% 180%,transparent 0 17px,#8bd2b71f 18px 19px,transparent 20px 34px),#174c40}
#auth .access-brand strong{font-size:19px;color:#fff}
#auth .access-emblem{display:grid;place-items:center;width:42px;height:42px;border-radius:13px;background:#d3f0d7}
#auth .access-emblem i{position:relative;width:19px;height:22px;border:2px solid #185541;border-radius:2px;box-shadow:-3px 3px #8dbfa9}
#auth .access-emblem i:after{content:"";position:absolute;inset:4px 3px;background:linear-gradient(to bottom,#185541 0 4px,transparent 4px 6px,#185541 6px 8px,transparent 8px 10px,#185541 10px 12px)}
#auth .access-content{padding:24px clamp(18px,7vw,34px) 28px}
#auth .access-modes{display:flex;padding:4px;background:var(--pstatus);border-radius:13px;margin:0 0 24px}
#auth .access-modes button{flex:1;background:transparent;color:var(--pmuted);border:0;box-shadow:none;padding:9px;border-radius:10px;font:inherit;font-weight:bold}
#auth .access-modes button[aria-pressed=true]{background:var(--pcard);color:var(--accent);box-shadow:0 1px 5px #122c2926}
#auth h1{margin:0 0 5px;color:var(--ptxt);font-size:26px;line-height:1.55}
#auth #accessHint{color:var(--pmuted);font-size:14px;line-height:1.9;margin:0 0 20px;overflow-wrap:anywhere}
#auth form{margin:0;display:block}
#auth label{display:block;color:var(--ptxt);font-weight:600;font-size:14px;margin:0}
#auth small{font-weight:normal;color:var(--pmuted)}
#auth .access-label{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
#auth input,#auth select{height:47px;font:inherit;font-size:16px;width:100%;margin:6px 0 16px;padding:0 12px;border:1px solid var(--pline);border-radius:10px;background:var(--pinput);color:var(--ptxt);box-shadow:none}
#auth #code{text-align:center;letter-spacing:.35em}
#auth :is(button,input,select,a):focus-visible{outline:3px solid var(--accent);outline-offset:2px}
#auth button{cursor:pointer;font:inherit;line-height:1.6;margin:0}
#auth .access-submit,#auth .access-alternate{display:block;width:100%;border-radius:11px;padding:12px;border:0;font-weight:700;box-shadow:none}
#auth .access-submit{background:var(--action);color:white;margin-top:3px}
#auth .access-submit:hover{filter:brightness(1.12)}
#auth .access-alternate{color:var(--accent);background:var(--accent-bg);margin-top:10px}
#auth .access-link,#auth #accessBot{color:var(--accent);background:transparent;padding:5px 0;border:none;box-shadow:none;font-size:13px;font-weight:600;text-decoration:underline;text-underline-offset:4px}
#auth #accessBot{display:inline-block;margin-bottom:14px}
#auth #accessBack{margin-top:14px}
#auth #accessMessage{color:var(--ptxt);background:var(--pstatus);border-radius:9px;overflow-wrap:anywhere;padding:10px;font-size:14px;line-height:1.8;margin:14px 0 0}
#auth #accessMessage:empty{display:none}
#auth button:disabled{opacity:.6;cursor:wait}
</style></head><body><main class="box portal"><button type="button" id="themeToggle" class="theme-toggle">☾ حالت تاریک</button><h1>پنل کاربران سامانه انتشار خبر</h1><p class="muted">ثبت‌نام و اتصال ربات تلگرام اختصاصی</p><section id="auth" aria-labelledby="accessTitle">
  <header class="access-brand">
    <span class="access-emblem" aria-hidden="true"><i></i></span>
    <strong>سامانه انتشار خبر</strong>
  </header>
  <div class="access-content">
    <nav class="access-modes" aria-label="انتخاب فرم">
      <button type="button" id="accessLogin" aria-pressed="true">ورود</button>
      <button type="button" id="accessRegister" aria-pressed="false">ثبت‌نام</button>
    </nav>
    <h1 id="accessTitle" tabindex="-1">ورود به حساب</h1>
    <p id="accessHint">با ایمیل یا شناسهٔ عددی تلگرام خود وارد شوید.</p>
    <form id="accessPasswordForm">
      <label for="loginIdentifier">ایمیل یا شناسهٔ تلگرام</label>
      <input id="loginIdentifier" name="username" dir="ltr" autocomplete="username" maxlength="254" required>
      <div class="access-label"><label for="loginPassword">رمز عبور</label><button type="button" class="access-link" id="accessRecover">رمز را فراموش کرده‌اید؟</button></div>
      <input id="loginPassword" name="password" dir="auto" type="password" autocomplete="current-password" maxlength="200" required>
      <button class="access-submit" type="submit">ورود به حساب</button>
      <button class="access-alternate" id="accessOtp" type="button">ورود با کد یک‌بارمصرف</button>
    </form>
    <form id="accessRequest" hidden>
      <label for="method">دریافت کد از طریق</label>
      <select id="method" name="method"><option value="email">ایمیل</option><option value="telegram">تلگرام</option></select>
      <div id="emailWrap"><label for="email">آدرس ایمیل</label><input id="email" name="email" dir="ltr" type="email" maxlength="254" autocomplete="email" placeholder="name@example.com" required></div>
      <button class="access-submit" type="submit">دریافت کد تأیید</button>
    </form>
    <form id="accessConfirm" hidden>
      <a id="accessBot" target="_blank" rel="noopener noreferrer" hidden>باز کردن ربات تلگرام ↗</a>
      <label for="code">کد شش‌رقمی</label>
      <input id="code" name="code" dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" minlength="6" required>
      <div id="accessSecrets">
        <label for="newPassword">رمز عبور جدید <small>حداقل ۱۰ نویسه</small></label>
        <input id="newPassword" name="newPassword" dir="auto" type="password" minlength="10" maxlength="200" autocomplete="new-password">
        <label for="confirmPassword">تکرار رمز عبور جدید</label>
        <input id="confirmPassword" name="confirmPassword" dir="auto" type="password" maxlength="200" autocomplete="new-password">
      </div>
      <button id="accessFinish" class="access-submit" type="submit">تأیید کد</button>
      <button type="button" class="access-alternate" id="accessRetry">تغییر روش یا دریافت کد جدید</button>
    </form>
    <p id="accessMessage" role="status" aria-live="polite"></p>
    <button id="accessBack" class="access-link" type="button" hidden>بازگشت به ورود</button>
  </div>
</section><section id="account" class="card" hidden><div style="display:flex;justify-content:space-between;gap:10px;align-items:center"><h2>حساب کاربری</h2><button id="logout">خروج</button></div><p id="who"></p><section class="card" style="margin:12px 0"><h3>نام دلخواه پروفایل</h3><p class="muted">این نام در پنل مدیریت و فهرست پروفایل‌های انتشار نمایش داده می‌شود. شناسه داخلی پروفایل توسط سامانه تعیین می‌شود.</p><label for="profileName">نام پروفایل</label><input id="profileName" type="text" maxlength="60" minlength="2" placeholder="مثلاً خبرگزاری خوز خبر"><button id="saveProfileName" class="primary" type="button">ذخیره نام پروفایل</button><div id="profileNameMsg" class="status" aria-live="polite"></div></section><h3>اتصال ربات تلگرام</h3><p class="muted">توکن ربات را از <a href="https://t.me/BotFather" target="_blank" rel="noopener">BotFather</a> دریافت یا در صورت نیاز جایگزین کنید. اگر درخواست قبلی در انتظار بررسی باشد ابتدا باید همان درخواست بررسی شود؛ پس از فعال‌شدن ربات می‌توانید توکن را ویرایش کنید. توکن جدید پس از اعتبارسنجی در پروفایل مدیریتی اختصاصی شما ثبت و برای بررسی مدیر ارسال می‌شود.</p><input id="botToken" type="password" autocomplete="new-password" placeholder="توکن جدید ربات تلگرام را وارد کنید"><button id="submitBot" class="primary">ارسال درخواست بررسی</button><div id="botStatus" class="status"></div><hr style="margin:22px 0;border:0;border-top:1px solid var(--pline)"><h3>تنظیمات سایر پیام‌رسان‌ها</h3><p class="muted">توکن و شناسه مقصد هر پیام‌رسان را در این قسمت وارد کنید. اطلاعات محرمانه به‌صورت رمزنگاری‌شده ذخیره می‌شود. برای حفظ توکن قبلی، فیلد توکن را خالی بگذارید.</p><div id="platformSettings"></div><div id="platformMsg" class="status">در حال بارگذاری تنظیمات...</div></section></main><script>
const $=id=>document.getElementById(id),esc=s=>String(s??'').replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]));function setTheme(t){document.body.dataset.theme=t;try{localStorage.setItem('news-admin-theme',t)}catch(e){}$('themeToggle').textContent=t==='dark'?'☀ حالت روشن':'☾ حالت تاریک'}let initialTheme='light';try{initialTheme=localStorage.getItem('news-admin-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}setTheme(initialTheme);$('themeToggle').onclick=()=>setTheme(document.body.dataset.theme==='dark'?'light':'dark');
(() => {
  const copy = {
    login: ['ورود به حساب', 'با ایمیل یا شناسهٔ عددی تلگرام خود وارد شوید.'],
    register: ['ساخت حساب', 'برای تأیید هویت، یک کد شش‌رقمی دریافت کنید.'],
    recover: ['بازیابی رمز عبور', 'همان ایمیل یا حساب تلگرامی را انتخاب کنید که با آن ثبت‌نام کرده‌اید.'],
    otp: ['ورود با کد یک‌بارمصرف', 'از طریق ایمیل یا تلگرام متصل به حسابتان کد ورود بگیرید.']
  };
  let mode = 'login';
  let pending = null;
  let busy = false;
  const message = text => { $('accessMessage').textContent = text; };
  function digits(text) {
    return text.replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632));
  }
  function updateMethod() {
    const email = $('method').value === 'email';
    $('emailWrap').hidden = !email;
    $('email').disabled = !email;
  }
  function show(next) {
    mode = next;
    pending = null;
    $('accessConfirm').reset();
    $('accessBot').removeAttribute('href');
    $('accessBot').hidden = true;
    $('accessPasswordForm').hidden = mode !== 'login';
    $('accessRequest').hidden = mode === 'login';
    $('accessConfirm').hidden = true;
    $('accessBack').hidden = !['recover','otp'].includes(mode);
    $('accessLogin').setAttribute('aria-pressed', String(mode !== 'register'));
    $('accessRegister').setAttribute('aria-pressed', String(mode === 'register'));
    $('accessTitle').textContent = copy[mode][0];
    $('accessHint').textContent = copy[mode][1];
    $('loginPassword').value = '';
    message('');
    updateMethod();
    $('accessTitle').focus();
  }
  async function post(path, body) {
    const response = await fetch('/user/auth/' + path, {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw Error(data.error || 'درخواست انجام نشد. دوباره تلاش کنید.');
    return data;
  }
  function onSubmit(id, action) {
    $(id).addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const controls = Array.from($('auth').querySelectorAll('button, input, select')).filter(el => !el.disabled);
      controls.forEach(el => { el.disabled = true; });
      message('در حال بررسی…');
      try { await action(); }
      catch (err) { message(err instanceof TypeError ? 'ارتباط برقرار نشد. دوباره تلاش کنید.' : err.message); }
      finally {
        controls.forEach(el => { el.disabled = false; });
        updateMethod();
        busy = false;
        if (!$('accessConfirm').hidden && !$('auth').hidden && !$('code').value) $('code').focus();
      }
    });
  }
  $('accessLogin').onclick = $('accessBack').onclick = () => show('login');
  $('accessRegister').onclick = () => show('register');
  $('accessRecover').onclick = () => {
    const identifier = $('loginIdentifier').value.trim();
    if (identifier.includes('@')) { $('email').value = identifier; $('method').value = 'email'; }
    else if (/^[0-9]{4,20}$/.test(digits(identifier))) $('method').value = 'telegram';
    show('recover');
  };
  $('accessOtp').onclick = () => show('otp');
  $('accessRetry').onclick = () => show(mode);
  $('method').onchange = () => { updateMethod(); message(''); };
  async function enterAccount() {
    await load();
    if (!$('auth').hidden) throw Error('نشست برقرار نشد. دوباره وارد شوید.');
    $('accessPasswordForm').reset();
    $('accessConfirm').reset();
    pending = null;
    message('');
  }
  onSubmit('accessPasswordForm', async () => {
    const identifier = $('loginIdentifier').value.trim();
    await post('password', {
      identifier: identifier.includes('@') ? identifier : digits(identifier),
      password: $('loginPassword').value
    });
    await enterAccount();
  });
  onSubmit('accessRequest', async () => {
    const method = $('method').value;
    const value = method === 'email' ? $('email').value.trim() : '';
    const data = await post('start', {method, value});
    if (method === 'telegram') {
      const url = new URL(data.telegramUrl);
      if (url.origin !== 'https://t.me' || !data.challenge) throw Error('لینک ربات معتبر نیست. دوباره کد بگیرید.');
      $('accessBot').href = url.href;
      $('accessBot').hidden = false;
    }
    pending = {method, value, challenge: data.challenge || ''};
    $('accessRequest').hidden = true;
    $('accessConfirm').hidden = false;
    $('accessSecrets').hidden = mode === 'otp';
    $('newPassword').required = $('confirmPassword').required = mode !== 'otp';
    $('accessTitle').textContent = mode === 'recover' ? 'تعیین رمز جدید' : 'تأیید هویت';
    $('accessHint').textContent = method === 'email'
      ? 'کد ارسال‌شده به ' + value + ' را وارد کنید. کد تا ۵ دقیقه معتبر است.'
      : 'ربات را باز کنید و Start را بزنید. سپس کد دریافتی را اینجا وارد کنید.';
    $('accessFinish').textContent = mode === 'recover' ? 'ذخیرهٔ رمز جدید و ورود' : mode === 'register' ? 'تکمیل ثبت‌نام' : 'تأیید و ورود';
    message('');
  });
  onSubmit('accessConfirm', async () => {
    if (!pending) throw Error('ابتدا کد تأیید دریافت کنید.');
    const code = digits($('code').value.trim());
    if (!/^[0-9]{6}$/.test(code)) throw Error('کد تأیید باید شش رقم باشد.');
    const body = {...pending, code};
    if (mode !== 'otp') {
      body.newPassword = $('newPassword').value;
      body.confirmPassword = $('confirmPassword').value;
      if (body.newPassword !== body.confirmPassword) throw Error('رمز جدید و تکرار آن یکسان نیستند.');
    }
    await post('confirm', body);
    await enterAccount();
  });
})();
async function load(){const r=await fetch('/user/me');if(!r.ok){$('auth').hidden=false;$('account').hidden=true;return;}const d=await r.json();$('auth').hidden=true;$('account').hidden=false;$('who').textContent='حساب شما: '+(d.user.email||('تلگرام '+d.user.telegramChatId));$('profileName').value=d.user.profileName||'';$('profileNameMsg').textContent=d.user.profileName?'نام فعلی پروفایل شما.':'هنوز نام دلخواهی ثبت نکرده‌اید؛ نام پیش‌فرض حساب استفاده می‌شود.';$('botToken').disabled=false;$('submitBot').textContent=d.user.botRequestId?'ثبت یا جایگزینی توکن ربات':'ارسال درخواست بررسی ربات';await status();try{await loadPlatforms();$('platformMsg').textContent='تنظیمات پیام‌رسان‌ها آماده است.'}catch(e){$('platformMsg').textContent=e.message}}
async function status(){const r=await fetch('/user/bot/status');if(!r.ok)return;const d=await r.json();if(!d.request){$('botStatus').textContent='هنوز رباتی ثبت نکرده‌اید.';loadCustomerSubscription();return;}const q=d.request;$('botStatus').textContent='ربات @'+q.botUsername+' — وضعیت: '+({pending:'در انتظار بررسی مدیر',approved:'تأییدشده',active:'فعال',rejected:'ردشده',disabled:'غیرفعال'}[q.status]||q.status)+(q.rejectionReason?' — '+q.rejectionReason:'');if(q.activationLink){const a=document.createElement('a');a.href=q.activationLink;a.target='_blank';a.rel='noopener';a.textContent='باز کردن لینک اتصال ربات اختصاصی';a.style.display='inline-block';a.style.marginTop='10px';$('botStatus').appendChild(document.createElement('br'));$('botStatus').appendChild(a);}loadCustomerSubscription();} async function loadCustomerSubscription(){try{const r=await fetch('/user/subscription',{cache:'no-store'}),d=await r.json();if(!r.ok||!d.ok)return;let box=document.getElementById('customerSub');if(!box){box=document.createElement('section');box.id='customerSub';box.className='card';const anchor=document.getElementById('botStatus')?.closest('.card')||document.querySelector('.portal');anchor?.appendChild(box);}const expiry=d.expiresAt?new Date(d.expiresAt).toLocaleDateString('fa-IR'):'تعیین نشده';box.innerHTML='<h3>وضعیت اشتراک</h3><p>وضعیت حساب: <b>'+(d.adminSuspended?'تعلیق توسط مدیریت':!d.enabled?'خاموش':'فعال')+'</b></p><p>پایان اشتراک: '+expiry+'</p><p>روزهای باقی‌مانده: '+(d.remainingDays===null?'نامحدود':d.remainingDays)+'</p><p>سقف روزانه: '+(d.daily||'طبق تنظیمات طرح')+'</p>';}catch(e){console.error('subscription status',e)}}
const platformDefs=[['tg','تلگرام','توکن تلگرام از بخش بالای همین صفحه ثبت می‌شود','شناسه یا نام کاربری کانال مقصد، مثل @mychannel'],['bale','بله','توکن ربات بله','شناسه یا نام کاربری کانال مقصد، مثل @mychannel'],['eitaa','ایتا','توکن ایتایار','نام کاربری بدون @ یا شناسه کانال'],['rubika','روبیکا','توکن ربات روبیکا','شناسه کانال روبیکا، مثل c0AbCdEf...'],['wa','واتساپ','شناسه و توکن Green-API','شناسه گروه، مثل 120363012345678901@g.us'],['splus','سروش‌پلاس','توکن ربات سروش‌پلاس','شناسه یا نام کاربری کانال مقصد']];
function platformGuide(id){const g={
tg:'<ol><li>در تلگرام گفت‌وگوی <a href="https://t.me/BotFather" target="_blank" rel="noopener">@BotFather</a> را باز کنید و <code>/newbot</code> بفرستید.</li><li>نام نمایشی و سپس نام کاربری یکتای ربات را تعیین کنید؛ نام کاربری ربات باید به <code>bot</code> ختم شود.</li><li>توکن نمایش‌داده‌شده را کپی کنید و در بخش «اتصال ربات تلگرام» بالای همین صفحه ثبت کنید؛ توکن تلگرام در کارت بالا مدیریت می‌شود.</li><li>ربات را از تنظیمات کانال مقصد به‌عنوان مدیر اضافه کنید و مجوز ارسال پست را بدهید.</li><li>شناسه مقصد را وارد کنید: برای کانال عمومی مانند <code>@mychannel</code> و برای کانال خصوصی شناسه عددی مانند <code>-100123456789</code>.</li></ol>',
bale:'<ol><li>در پیام‌رسان بله، ربات رسمی ساخت ربات <code>@botfather</code> را پیدا کنید و از منو یا دستور <code>/newbot</code> ربات جدید بسازید.</li><li>نام و شناسه ربات را طبق راهنمای خود ربات تعیین و توکن API را دریافت کنید.</li><li>توکن را در همین کارت وارد کنید.</li><li>ربات را به کانال بله اضافه و مدیر کنید؛ دسترسی ارسال پیام/پست باید فعال باشد.</li><li>شناسه مقصد را به‌صورت نام کاربری عمومی مانند <code>@mychannel</code> یا شناسه‌ای که بله برای کانال ارائه می‌کند وارد کنید.</li></ol><p>در بله، پیام آزمایشی معیار نهایی دسترسی ارسال است؛ موفقیت بررسی توکن به‌تنهایی مجوز کانال را ثابت نمی‌کند.</p>',
eitaa:'<ol><li>به <a href="https://eitaayar.ir" target="_blank" rel="noopener">سامانه رسمی ایتایار</a> بروید و با حساب ایتای خود وارد شوید یا ثبت‌نام کنید.</li><li>در پنل ایتایار، بخش «برنامه» را باز کنید و در صورت نیاز با «افزودن برنامه» یک برنامه بسازید.</li><li>در همان برنامه، بخش افزودن/مدیریت برنامک یا ربات را باز کنید و ربات را طبق مراحل نمایش‌داده‌شده در ایتایار ایجاد و به کانال موردنظر متصل کنید.</li><li>توکن API ارائه‌شده توسط ایتایار را کپی کنید و در این کارت قرار دهید. این توکن با توکن ربات تلگرام یکسان نیست.</li><li>نام کاربری کانال را بدون @ (مانند <code>mychannel</code>) یا شناسه عددی قابل استفاده در ایتایار وارد کنید. ربات/برنامه باید مجوز ارسال به مقصد را داشته باشد.</li></ol><p>API ایتایار متدهای محدودی دارد؛ بررسی خودکار عضویت/مدیر بودن در کانال در این پنل انجام نمی‌شود، بنابراین حتماً پیام آزمایشی را اجرا کنید.</p>',
rubika:'<ol><li>در روبیکا ربات رسمی ساخت ربات <code>@BotFather</code> را باز کنید و طبق منو یا دستورهای آن ربات جدید بسازید.</li><li>نام و شناسه ربات را تعیین و توکن API را دریافت کنید؛ توکن را در همین کارت وارد کنید.</li><li>ربات را به کانال روبیکا اضافه کنید و دسترسی مدیر و ارسال پیام را به آن بدهید.</li><li>شناسه کانال را وارد کنید؛ شناسه کانال معمولاً یک رشته یکتا با پیشوند <code>c0</code> است، مانند <code>c0AbCdEf...</code>. نام نمایشی کانال جایگزین شناسه واقعی نیست.</li><li>ذخیره را بزنید و سپس پیام آزمایشی را ارسال کنید. خطای <code>INVALID_ACCESS</code> معمولاً به توکن نامعتبر یا نداشتن دسترسی ربات به مقصد مربوط است.</li></ol>',
wa:'<ol><li>در <a href="https://green-api.com" target="_blank" rel="noopener">GREEN-API</a> حساب بسازید و وارد کنسول شوید.</li><li>یک Instance ایجاد کنید و پلن موردنظر را انتخاب کنید؛ پس از آماده‌شدن Instance وارد صفحه همان Instance شوید.</li><li>در بخش اتصال، QR را نمایش دهید و با واتساپ گوشی اسکن کنید: واتساپ ← دستگاه‌های متصل ← اتصال دستگاه. وضعیت Instance باید <code>authorized</code> شود.</li><li>از صفحه Instance دو مقدار <code>idInstance</code> و <code>apiTokenInstance</code> را بردارید و در کادر توکن این پنل دقیقاً با قالب <code>idInstance:apiTokenInstance</code> وارد کنید؛ بین دو مقدار فقط یک دونقطه باشد.</li><li>ربط حساب واتساپ باید عضو گروه مقصد باشد و اگر گروه فقط به مدیران اجازه ارسال می‌دهد، این حساب باید مدیر باشد.</li><li>شناسه گروه باید مانند <code>120363012345678901@g.us</code> باشد. لینک دعوت گروه کافی نیست؛ شناسه را از فهرست چت‌ها/گروه‌ها در کنسول GREEN-API پیدا کنید.</li><li>ذخیره و سپس پیام آزمایشی را بزنید. ارسال ممکن است چند ثانیه در صف GREEN-API بماند.</li></ol><p>نکته: اتصال GREEN-API وابسته به آنلاین و متصل‌بودن حساب واتساپ روی گوشی است. محدودیت‌ها و هزینه‌های پلن ارائه‌دهنده را بررسی کنید.</p>',
splus:'<ol><li>مستندات رسمی را در <a href="https://soroushplus.com/p/documents" target="_blank" rel="noopener">صفحه مستندات توسعه‌دهندگان سروش‌پلاس</a> باز کنید و بخش مستندات بات را ببینید.</li><li>در سروش‌پلاس وارد بخش ساخت ربات شوید، ربات جدید بسازید و توکن API را دریافت کنید.</li><li>توکن را محرمانه در همین کارت وارد کنید.</li><li>ربات را به کانال مقصد اضافه کنید و مجوز مدیر/ارسال پیام بدهید.</li><li>شناسه مقصد را دقیقاً به‌شکل <code>chat_id</code> قابل استفاده در Bot API وارد کنید؛ برای کانال عمومی معمولاً <code>@mychannel</code> است. اگر کانال شناسه اختصاصی دارد همان شناسه را وارد کنید.</li><li>ذخیره را بزنید و پیام آزمایشی ارسال کنید تا دسترسی واقعی ربات به کانال بررسی شود.</li></ol><p>الگوی Bot API: <code>https://api.splus.ir/bot&lt;TOKEN&gt;/METHOD</code>. متد <code>getMe</code> فقط توکن را بررسی می‌کند؛ پیام آزمایشی دسترسی ارسال به مقصد را می‌سنجد.</p>'};return '<details class="guidebox"><summary>📘 آموزش گام‌به‌گام دریافت توکن و شناسه '+(id==='wa'?'گروه':'مقصد')+'</summary>'+g[id]+'</details>';}
async function loadPlatforms(){const r=await fetch('/user/platforms',{cache:'no-store'});if(!r.ok)throw Error('دریافت تنظیمات پیام‌رسان‌ها ناموفق بود');const d=await r.json();const box=$('platformSettings');box.innerHTML='';for(const [id,name,tokenHint,chatHint] of platformDefs){const x=d.platforms[id]||{};const card=document.createElement('div');card.className='card';card.style.margin='12px 0';card.innerHTML='<h4>'+name+'</h4><p class="muted">وضعیت: '+(x.configured?'اطلاعات توکن ثبت شده':'توکنی ثبت نشده')+'</p><label>توکن</label><input type="password" autocomplete="new-password" data-token="'+id+'" placeholder="'+(id==='tg'?'برای تغییر توکن، از بخش اتصال ربات تلگرام در بالا استفاده کنید':tokenHint+' (برای حفظ مقدار قبلی خالی بگذارید)')+'"><label>شناسه مقصد</label><input type="text" data-chat="'+id+'" value="'+esc(x.chat||'')+'" placeholder="'+chatHint+'"><button class="primary" data-save="'+id+'">ذخیره تنظیمات '+name+'</button><button type="button" class="test-btn" data-test="'+id+'">ارسال پیام آزمایشی</button><span class="muted" data-result="'+id+'" style="display:block;margin-top:8px"></span><span class="test-result" data-test-result="'+id+'"></span>';card.insertAdjacentHTML('beforeend',platformGuide(id));box.appendChild(card);card.querySelector('[data-save]').onclick=async()=>{const btn=card.querySelector('[data-save]'),out=card.querySelector('[data-result]');btn.disabled=true;out.textContent='در حال ذخیره...';try{const body={platform:id,token:card.querySelector('[data-token]').value.trim(),chat:card.querySelector('[data-chat]').value.trim()};const z=await fetch('/user/platforms',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),q=await z.json();if(!z.ok||!q.ok)throw Error(q.error||'ذخیره ناموفق بود');card.querySelector('[data-token]').value='';out.textContent=q.message;await loadPlatforms();}catch(e){out.textContent='خطا: '+e.message;}finally{btn.disabled=false;}};card.querySelector('[data-test]').onclick=async()=>{const btn=card.querySelector('[data-test]'),out=card.querySelector('[data-test-result]');btn.disabled=true;out.textContent='در حال ارسال پیام آزمایشی...';try{const z=await fetch('/user/platforms/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({platform:id})}),q=await z.json();if(!z.ok||!q.ok)throw Error(q.error||'ارسال ناموفق بود');out.textContent='✓ '+q.message;}catch(e){out.textContent='✕ '+e.message;}finally{btn.disabled=false;}};}}
$('saveProfileName').onclick=async()=>{const b=$('saveProfileName'),out=$('profileNameMsg'),name=$('profileName').value.trim();if(name.length<2||name.length>60){out.textContent='نام پروفایل باید بین ۲ تا ۶۰ نویسه باشد.';return;}b.disabled=true;out.textContent='در حال ذخیره نام پروفایل...';try{const r=await fetch('/user/profile',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name})}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'ذخیره ناموفق بود');$('profileName').value=d.name;out.textContent=d.message;}catch(e){out.textContent='خطا: '+e.message;}finally{b.disabled=false;}};
$('platformSettings').addEventListener('change',e=>{if(e.target.matches('[data-chat]'))$('platformMsg').textContent='برای ثبت تغییرات، دکمه ذخیره همان پیام‌رسان را بزنید.';});
$('submitBot').onclick=async()=>{try{const r=await fetch('/user/bot/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:$('botToken').value})});const d=await r.json();if(!r.ok)throw Error(d.error);$('botStatus').textContent=d.message;$('botToken').value='';await load();}catch(e){$('botStatus').textContent=e.message;}};
$('logout').onclick=async()=>{await fetch('/user/logout',{method:'POST'});location.reload();};load();
</script></body></html>`;
}
function adminCustomerPage() {
 return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>مدیریت کاربران سامانه انتشار خبر</title>${styles()}<style>
:root{color-scheme:light;--abg:#f3f6fa;--acard:#fff;--aline:#d8e0ea;--atxt:#172334;--amuted:#687789}
body{background:var(--abg);color:var(--atxt);transition:background .2s,color .2s}.wrap{max-width:1100px;margin:25px auto}
.req{border:1px solid var(--aline);background:var(--acard);color:var(--atxt);border-radius:12px;padding:14px;margin:12px 0;overflow-wrap:anywhere}.req p{color:var(--amuted)}
.req button{padding:9px 13px;margin:5px;border:0;border-radius:7px;cursor:pointer}.ok{background:#18794e;color:white}.no{background:#a83232;color:white}
.theme-toggle{float:left;background:transparent!important;color:var(--atxt);border:1px solid var(--aline)!important}#msg{margin:12px 0;padding:8px;border-radius:8px;overflow-wrap:anywhere}
body[data-theme=dark]{color-scheme:dark;--abg:#0b1220;--acard:#142033;--aline:#2b3d55;--atxt:#e8eef7;--amuted:#a5b4c7}body[data-theme=dark] a{color:#8dbbff}
</style></head><body><main class="box wrap"><button type="button" id="themeToggle" class="theme-toggle">☾ حالت تاریک</button><h1>مدیریت کاربران و درخواست ربات‌ها</h1><p><a href="/admin">بازگشت به پنل اصلی مدیریت</a></p><button id="authHook">تنظیم وب‌هوک ربات تأیید هویت</button><button id="refresh">به‌روزرسانی درخواست‌ها</button><div id="msg"></div><div id="list"></div></main><script>
const $=id=>document.getElementById(id),esc=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function setTheme(t){document.body.dataset.theme=t;try{localStorage.setItem('news-admin-theme',t)}catch(e){}$('themeToggle').textContent=t==='dark'?'☀ حالت روشن':'☾ حالت تاریک'}
let initialTheme='light';try{initialTheme=localStorage.getItem('news-admin-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}setTheme(initialTheme);
$('themeToggle').onclick=()=>setTheme(document.body.dataset.theme==='dark'?'light':'dark');
async function load(){ $('msg').textContent='در حال دریافت درخواست‌ها...';try{const r=await fetch('/api/customer/requests',{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.error||'دریافت درخواست‌ها ناموفق بود');$('msg').textContent=d.requests.length?'':'درخواستی برای بررسی وجود ندارد.';$('list').innerHTML='';for(const x of d.requests){const el=document.createElement('section');el.className='req';const date=new Date(x.createdAt).toLocaleString('fa-IR');el.innerHTML='<b>@'+esc(x.botUsername||'بدون نام')+'</b><p>کاربر: '+esc(x.email||x.telegramChatId||x.userId)+'</p><p>شناسه درخواست: '+esc(x.id)+'</p><p>وضعیت: '+esc(x.status)+' — '+date+'</p>'+(x.status==='pending'?'<button class="ok" data-a="1">تأیید و فعال‌سازی وب‌هوک</button><button class="no" data-a="0">رد درخواست</button>':'');el.querySelectorAll('button').forEach(b=>b.onclick=async()=>{const approve=b.dataset.a==='1',reason=approve?'':(prompt('دلیل رد درخواست:')||'درخواست توسط مدیر رد شد.');const buttons=[...el.querySelectorAll('button')];buttons.forEach(v=>v.disabled=true);$('msg').textContent=approve?'در حال بررسی توکن و فعال‌سازی وب‌هوک ربات...':'در حال ثبت رد درخواست...';try{const z=await fetch('/api/customer/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:x.id,approve,reason})});const q=await z.json();if(!z.ok||!q.ok)throw Error(q.error||'عملیات ناموفق بود');$('msg').textContent=q.message||'عملیات با موفقیت انجام شد.';await load()}catch(e){$('msg').textContent='خطا: '+e.message;buttons.forEach(v=>v.disabled=false)}});$('list').appendChild(el)}}catch(e){$('msg').textContent='خطا در دریافت درخواست‌ها: '+e.message}}

async function loadManagedCustomers(){try{const r=await fetch('/api/profiles',{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.error||'دریافت مشتریان ناموفق بود');let h='<h2>مدیریت اشتراک و دسترسی مشتریان</h2>';const rows=(d.profiles||[]).filter(p=>p.customerManaged||String(p.id).startsWith('customer_'));if(!rows.length)h+='<p>هنوز پروفایل مشتری ثبت نشده است.</p>';for(const p of rows){const exp=p.sub?.expiresAt?new Date(p.sub.expiresAt).toLocaleDateString('fa-IR'):'بدون تاریخ پایان';h+='<section class="req"><b>'+esc(p.name)+'</b><p>شناسه: '+esc(p.id)+' | وضعیت: '+(p.adminSuspended?'تعلیق‌شده':p.enabled?'فعال':'خاموش')+' | پایان اشتراک: '+exp+' | '+(p.expired?'منقضی':'معتبر')+'</p><button class="ok" data-toggle="1" data-id="'+esc(p.id)+'">'+(p.adminSuspended?'رفع تعلیق مشتری':'تعلیق مشتری')+'</button><label>تمدید به روز: <input type="number" min="1" max="3650" value="30" data-days="'+esc(p.id)+'" style="width:90px"></label><button data-extend="1" data-id="'+esc(p.id)+'">تمدید اشتراک</button></section>';}let box=document.getElementById('managedCustomers');if(!box){box=document.createElement('div');box.id='managedCustomers';$('list').after(box);}box.innerHTML=h;box.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>manageCustomer({profileId:b.dataset.id,action:'toggle',enabled:b.textContent.includes('تعلیق')}));box.querySelectorAll('[data-extend]').forEach(b=>b.onclick=()=>{const days=Number(box.querySelector('[data-days="'+CSS.escape(b.dataset.id)+'"]').value);manageCustomer({profileId:b.dataset.id,action:'extend',days});});}catch(e){$('msg').textContent='خطا در مدیریت اشتراک: '+e.message;}}
async function manageCustomer(payload){try{const r=await fetch('/api/customer/manage',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'عملیات ناموفق بود');$('msg').textContent=d.message;await loadManagedCustomers();}catch(e){$('msg').textContent='خطا: '+e.message;}}
$('refresh').onclick=load;$('authHook').onclick=async()=>{const b=$('authHook');b.disabled=true;$('msg').textContent='در حال تنظیم وب‌هوک...';try{const r=await fetch('/api/customer/auth-webhook/setup',{method:'POST'}),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'تنظیم وب‌هوک ناموفق بود');$('msg').textContent=d.message}catch(e){$('msg').textContent='خطا: '+e.message}finally{b.disabled=false}};load();loadManagedCustomers();
</script></body></html>`;
}
async function setupCustomerAuthWebhook(req,env) {
 if(!env.AUTH_BOT_TOKEN||!env.AUTH_BOT_WEBHOOK_SECRET) return json({ok:false,error:'AUTH_BOT_TOKEN و AUTH_BOT_WEBHOOK_SECRET را تنظیم کنید.'},503);
 // Telegram secret_token has a restricted character set. Use a deterministic
 // SHA-256 hex digest for both the URL path and Telegram's secret header.
 const telegramSecret=await sha256(String(env.AUTH_BOT_WEBHOOK_SECRET));
 const url=new URL(req.url).origin+'/auth/telegram-webhook/'+telegramSecret;
 try {
   await telegram(env.AUTH_BOT_TOKEN,'setWebhook',{url,secret_token:telegramSecret,allowed_updates:['message'],drop_pending_updates:false});
   return json({ok:true,message:'وب‌هوک ربات مستقل تأیید هویت با موفقیت تنظیم شد.'});
 }
 catch(e){return json({ok:false,error:'تنظیم وب‌هوک ناموفق بود: '+e.message},502);}
}

async function route(req, env) {
  const url = new URL(req.url);
  if ((url.pathname === "/" || url.pathname === "/user") && req.method === "GET") return html(customerPortalPage());
  if ((url.pathname === "/admin" || url.pathname === "/admin/") && req.method === "GET") return html(await hasSession(req, env) ? adminPage() : loginPage());
  if (url.pathname === "/admin/users" && req.method === "GET") return html(await hasSession(req, env) ? adminCustomerPage() : loginPage());
  if ((url.pathname === "/auth/telegram-webhook/setup" || url.pathname === "/api/customer/auth-webhook/setup") && req.method === "POST") return await hasSession(req, env) ? setupCustomerAuthWebhook(req, env) : json({ok:false,error:"Unauthorized"},401);
  if (url.pathname.startsWith("/auth/telegram-webhook/") && req.method === "POST") return customerAuthTelegramWebhook(req, env, url);
  if (url.pathname.startsWith("/customer-bot-webhook/") && req.method === "POST") return customerBotWebhook(req, env, url);
  if (url.pathname === "/user/auth/password" && req.method === "POST") return customerPasswordLogin(req, env);
  if (url.pathname === "/user/auth/start" && req.method === "POST") return customerAuthStart(req, env);
  if (url.pathname === "/user/auth/confirm" && req.method === "POST") return customerAuthConfirm(req, env);
  if (url.pathname === "/user/logout" && req.method === "POST") return customerLogout();
  if (url.pathname.startsWith("/user/")) {
    const cu = await customerSession(req, env);
    if (url.pathname === "/user/me" && req.method === "GET") return cu ? json({ok:true,user:{id:cu.id,email:cu.email||"",telegramChatId:cu.telegramChatId||"",botRequestId:cu.botRequestId||null,profileName:cu.profileName||""}}) : json({ok:false,error:"ابتدا وارد شوید."},401);
    if (url.pathname === "/user/profile" && req.method === "POST") return customerProfileUpdate(req,env,cu);
    if (!cu) return json({ok:false,error:"ابتدا وارد شوید."},401);
    if (url.pathname === "/user/bot/submit" && req.method === "POST") return customerBotSubmit(req,env,cu);
    if (url.pathname === "/user/bot/status" && req.method === "GET") return customerBotStatus(env,cu);
    if (url.pathname === "/user/subscription" && req.method === "GET") return customerSubscriptionStatus(env,cu);
    if (url.pathname === "/user/platforms" && (req.method === "GET" || req.method === "POST")) return customerPlatformSettings(req,env,cu);
    if (url.pathname === "/user/platforms/test" && req.method === "POST") return customerPlatformTest(req,env,cu);
  }
  if (url.pathname.startsWith("/api/customer/")) {
    if (!await hasSession(req,env)) return json({ok:false,error:"Unauthorized"},401);
    if (url.pathname === "/api/customer/requests" && req.method === "GET") return adminCustomerRequests(env);
    if (url.pathname === "/api/customer/review" && req.method === "POST") { const b=await readJson(req); return adminReviewCustomerRequest(req,env,b); }
    if (url.pathname === "/api/customer/manage" && req.method === "POST") return adminManageCustomer(req,env);
    if (url.pathname === "/api/customer/auth-webhook/setup" && req.method === "POST") return setupCustomerAuthWebhook(req,env);
  }
  if (url.pathname === "/health") {
    const st = await getProfiles(env);
    return json({ ok: true, v: "profile-admins-v4-reliability-hardening-2026-11-25", ctl: st.order.filter((id) => !!st.items[id]?.controlBotTokenEnc).length, wh: st.order.filter((id) => !!st.items[id]?.controlWebhookKey).length, admins: true });
  }
  if (url.pathname === "/login" && req.method === "POST") return login(req, env);
  if (url.pathname === "/logout" && req.method === "POST") return logout();
  if (url.pathname.startsWith("/tg-webhook/") && req.method === "POST") return controlWebhook(req, env, url);
  if (url.pathname.startsWith("/source-webhook/") && req.method === "POST") return handleSourceWebhook(req, env, url);
  if (url.pathname.startsWith("/api/")) {
    if (!await hasSession(req, env)) return json({ ok: false, error: "\u0646\u0634\u0633\u062A \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A\u061B \u062F\u0648\u0628\u0627\u0631\u0647 \u0648\u0627\u0631\u062F \u0634\u0648\u06CC\u062F." }, 401);
    if (url.pathname === "/api/profiles" && req.method === "GET") return json(await listProfiles(env));
    if (url.pathname === "/api/profile/save" && req.method === "POST") return saveProfile(req, env);
    if (url.pathname === "/api/profile/delete" && req.method === "POST") return deleteProfile(req, env);
    if (url.pathname === "/api/plans" && req.method === "GET") return json({ ok: true, plans: await getPlans(env) });
    if (url.pathname === "/api/plans/save" && req.method === "POST") return savePlans(req, env);
    if (url.pathname === "/api/errors" && req.method === "GET") { let errors = []; try { errors = JSON.parse(await env.BOT_KV.get("log:errors") || "[]"); } catch {} return json({ ok: true, errors: Array.isArray(errors) ? errors : [] }); }
    if (url.pathname === "/api/errors/clear" && req.method === "POST") { await env.BOT_KV.delete("log:errors"); return json({ ok: true }); }
    if (url.pathname === "/api/test" && req.method === "POST") return testPlatform(req, env);
    if (url.pathname === "/api/usage" && req.method === "GET") return usage(env);
    if (url.pathname === "/api/stats" && req.method === "GET") return statsApi(url, env);
    if (url.pathname === "/api/overview" && req.method === "GET") return overviewApi(env);
    if (url.pathname === "/api/check" && req.method === "POST") return checkPlatform(req, env);
    if (url.pathname === "/api/control/setup" && req.method === "POST") return controlSetup(req, env);
    if (url.pathname === "/api/control/status" && req.method === "POST") return controlStatus(req, env);
    if (url.pathname === "/api/run" && req.method === "POST") {
      const b = await readJson(req);
      const out = await runAll(env, { force: true, only: b.id ? String(b.id) : "" });
      if (!out.length) return json({ ok: false, error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u06CC \u0628\u0631\u0627\u06CC \u0627\u062C\u0631\u0627 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
      const ok = out.every((x) => x.ok);
      const message = out.length === 1 ? out[0].message : out.map((x) => `${x.name}: ${x.message}`).join(" \u2016 ");
      return json({ ok, message }, ok ? 200 : 502);
    }
    return json({ ok: false, error: "\u0645\u0633\u06CC\u0631 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
  }
  return new Response("Not found", { status: 404 });
}
__name(route, "route");
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
__name(json, "json");
function html(body) {
  return new Response(body, { headers: {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  } });
}
__name(html, "html");
async function readJson(req) {
  try {
    return await req.json();
  } catch {
    return {};
  }
}
__name(readJson, "readJson");
var sleep = /* @__PURE__ */ __name((ms) => new Promise((r) => setTimeout(r, ms)), "sleep");
async function login(req, env) {
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET || !env.ENCRYPTION_KEY || !env.DB) {
    return json({ ok: false, error: "Secretها یا اتصال D1 کامل نیست." }, 503);
  }
  const attemptKey = "login-attempt:" + await sha256(req.headers.get("CF-Connecting-IP") || "unknown");
  const attempts = Number(await env.BOT_KV.get(attemptKey) || 0);
  if (attempts >= 8) return json({ ok: false, error: "\u062A\u0644\u0627\u0634\u200C\u0647\u0627 \u0632\u06CC\u0627\u062F \u0627\u0633\u062A\u061B \u06F1\u06F5 \u062F\u0642\u06CC\u0642\u0647 \u062F\u06CC\u06AF\u0631 \u0627\u0645\u062A\u062D\u0627\u0646 \u06A9\u0646\u06CC\u062F." }, 429);
  const body = await readJson(req);
  if (!safeEqual(String(body.password || ""), String(env.ADMIN_PASSWORD))) {
    await env.BOT_KV.put(attemptKey, String(attempts + 1), { expirationTtl: 900 });
    return json({ ok: false, error: "\u0631\u0645\u0632 \u0639\u0628\u0648\u0631 \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A." }, 401);
  }
  if (attempts) await env.BOT_KV.delete(attemptKey);
  const payload = b64url(JSON.stringify({ iat: Date.now(), exp: Date.now() + SESSION_TTL * 1e3 }));
  const sig = await hmac(payload, env.SESSION_SECRET);
  return new Response(JSON.stringify({ ok: true }), { headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": `panel_session=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_TTL}`
  } });
}
__name(login, "login");
async function hasSession(req, env) {
  if (!env.SESSION_SECRET) return false;
  const m = (req.headers.get("Cookie") || "").match(/(?:^|;\s*)panel_session=([^;]+)/);
  if (!m) return false;
  const parts = m[1].split(".");
  if (parts.length !== 2) return false;
  if (!safeEqual(parts[1], await hmac(parts[0], env.SESSION_SECRET))) return false;
  try {
    const d = JSON.parse(unb64url(parts[0]));
    return d.exp > Date.now();
  } catch {
    return false;
  }
}
__name(hasSession, "hasSession");
function logout() {
  return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": "panel_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0" } });
}
__name(logout, "logout");
function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
  return diff === 0;
}
__name(safeEqual, "safeEqual");
async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64urlBytes(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}
__name(hmac, "hmac");
async function sha256(value) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
__name(sha256, "sha256");
function b64url(v) {
  return b64urlBytes(new TextEncoder().encode(v));
}
__name(b64url, "b64url");
function b64urlBytes(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
__name(b64urlBytes, "b64urlBytes");
function unb64url(v) {
  const s = v.replace(/-/g, "+").replace(/_/g, "/");
  return atob(s + "=".repeat((4 - s.length % 4) % 4));
}
__name(unb64url, "unb64url");
async function aesKey(env) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.ENCRYPTION_KEY));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
__name(aesKey, "aesKey");
async function encryptText(value, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), new TextEncoder().encode(value));
  return "v1." + b64urlBytes(iv) + "." + b64urlBytes(new Uint8Array(c));
}
__name(encryptText, "encryptText");
async function decryptText(value, env) {
  const [v, ivT, dT] = String(value || "").split(".");
  if (v !== "v1" || !ivT || !dT) throw new Error("\u062A\u0648\u06A9\u0646 \u0630\u062E\u06CC\u0631\u0647\u200C\u0634\u062F\u0647 \u0642\u0627\u0628\u0644 \u062E\u0648\u0627\u0646\u062F\u0646 \u0646\u06CC\u0633\u062A.");
  const iv = Uint8Array.from(unb64url(ivT), (c) => c.charCodeAt(0));
  const data = Uint8Array.from(unb64url(dT), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aesKey(env), data));
}
__name(decryptText, "decryptText");
async function usage(env) {
  try {
    const storageRow = await env.DB.prepare("SELECT COUNT(*) AS keyCount, COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS byteCount FROM app_kv").first();
    let workers = { requests: 0, errors: 0, subrequests: 0, cpuP50: 0, cpuP99: 0 };
    let series = [], seriesError = "";
    const cfConfigured = !!(env.CF_ACCOUNT_ID && env.CF_API_TOKEN);
    if (cfConfigured) {
      const now = new Date();
      const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
      const query = `query($acc:String!,$from:Time!,$to:Time!){viewer{accounts(filter:{accountTag:$acc}){w:workersInvocationsAdaptive(limit:1,filter:{datetime_geq:$from,datetime_leq:$to}){sum{requests errors subrequests}quantiles{cpuTimeP50 cpuTimeP99}}}}}`;
      const r = await fetch("https://api.cloudflare.com/client/v4/graphql", {
        method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env.CF_API_TOKEN },
        body: JSON.stringify({ query, variables: { acc: env.CF_ACCOUNT_ID, from, to: now.toISOString() } }), signal: AbortSignal.timeout(2e4)
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.errors?.length) throw new Error(d.errors?.[0]?.message || `HTTP ${r.status}`);
      const w = d.data?.viewer?.accounts?.[0]?.w?.[0] || {};
      workers = { requests: Number(w.sum?.requests) || 0, errors: Number(w.sum?.errors) || 0, subrequests: Number(w.sum?.subrequests) || 0, cpuP50: Math.round((w.quantiles?.cpuTimeP50 || 0) / 1e3 * 10) / 10, cpuP99: Math.round((w.quantiles?.cpuTimeP99 || 0) / 1e3 * 10) / 10 };
      // Last 24h CPU time in 15-minute buckets (account-wide, like the figures above).
      try {
        const from24 = new Date(now.getTime() - 24 * 3600 * 1e3).toISOString();
        const seriesQuery = `query($acc:String!,$from:Time!,$to:Time!){viewer{accounts(filter:{accountTag:$acc}){s:workersInvocationsAdaptive(limit:96,orderBy:[datetimeFifteenMinutes_ASC],filter:{datetime_geq:$from,datetime_leq:$to}){dimensions{datetimeFifteenMinutes}sum{requests errors subrequests}quantiles{cpuTimeP50 cpuTimeP99}}}}}`;
        const sr = await fetch("https://api.cloudflare.com/client/v4/graphql", {
          method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env.CF_API_TOKEN },
          body: JSON.stringify({ query: seriesQuery, variables: { acc: env.CF_ACCOUNT_ID, from: from24, to: now.toISOString() } }), signal: AbortSignal.timeout(2e4)
        });
        const sd = await sr.json().catch(() => ({}));
        if (!sr.ok || sd.errors?.length) throw new Error(sd.errors?.[0]?.message || `HTTP ${sr.status}`);
        series = (sd.data?.viewer?.accounts?.[0]?.s || []).map((x) => ({
          t: x.dimensions?.datetimeFifteenMinutes || "",
          p50: Math.round((x.quantiles?.cpuTimeP50 || 0) / 1e3 * 100) / 100,
          p99: Math.round((x.quantiles?.cpuTimeP99 || 0) / 1e3 * 100) / 100,
          req: Number(x.sum?.requests) || 0, err: Number(x.sum?.errors) || 0, sub: Number(x.sum?.subrequests) || 0
        })).filter((x) => x.t);
      } catch (e) { seriesError = String(e?.message || e).slice(0, 200); }
    }
    return json({ ok: true, configured: true, storage: { keyCount: Number(storageRow?.keyCount) || 0, byteCount: Number(storageRow?.byteCount) || 0, date: new Date().toISOString().slice(0, 10) }, d1: { keyCount: Number(storageRow?.keyCount) || 0, byteCount: Number(storageRow?.byteCount) || 0 }, kv: { read: 0, write: 0, delete: 0, list: 0 }, workers, cfConfigured, series, seriesError });
  } catch (e) {
    return json({ ok: false, error: "دریافت مصرف منابع ناموفق بود: " + String(e?.message || e) }, 502);
  }
}
__name(usage, "usage");
async function getPlans(env) {
  let s = {};
  try {
    s = JSON.parse(await env.BOT_KV.get("settings:plans")) || {};
  } catch {
  }
  const num = /* @__PURE__ */ __name((v, d, max) => {
    const n = Math.floor(Number(v));
    return n >= 1 && n <= max ? n : d;
  }, "num");
  const tiers = {}, days = {};
  for (const k of Object.keys(DEFAULT_PLANS.tiers)) tiers[k] = num(s.tiers?.[k], DEFAULT_PLANS.tiers[k], 1e5);
  for (const k of Object.keys(DEFAULT_PLANS.days)) days[k] = num(s.days?.[k], DEFAULT_PLANS.days[k], 3650);
  return { tiers, days };
}
__name(getPlans, "getPlans");
async function savePlans(req, env) {
  const b = await readJson(req), P = b.plans || {};
  const cur = await getPlans(env);
  const tiers = {}, days = {};
  for (const k of Object.keys(DEFAULT_PLANS.tiers)) {
    const n = P.tiers?.[k] === void 0 ? cur.tiers[k] : Math.floor(Number(P.tiers[k]));
    if (!(n >= 1 && n <= 1e5)) return json({ ok: false, error: "\u062A\u0639\u062F\u0627\u062F \u062E\u0628\u0631 \u0631\u0648\u0632\u0627\u0646\u0647\u200C\u06CC \u0647\u0631 \u0633\u0637\u062D \u0628\u0627\u06CC\u062F \u0639\u062F\u062F\u06CC \u0628\u06CC\u0646 \u06F1 \u062A\u0627 \u06F1\u06F0\u06F0\u066C\u06F0\u06F0\u06F0 \u0628\u0627\u0634\u062F." }, 400);
    tiers[k] = n;
  }
  for (const k of Object.keys(DEFAULT_PLANS.days)) {
    const n = P.days?.[k] === void 0 ? cur.days[k] : Math.floor(Number(P.days[k]));
    if (!(n >= 1 && n <= 3650)) return json({ ok: false, error: "\u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632 \u0647\u0631 \u0645\u062F\u062A \u0628\u0627\u06CC\u062F \u0639\u062F\u062F\u06CC \u0628\u06CC\u0646 \u06F1 \u062A\u0627 \u06F3\u06F6\u06F5\u06F0 \u0628\u0627\u0634\u062F." }, 400);
    days[k] = n;
  }
  await env.BOT_KV.put("settings:plans", JSON.stringify({ tiers, days }));
  return json({ ok: true, plans: { tiers, days }, message: "\u062A\u0646\u0638\u06CC\u0645 \u067E\u0644\u0646\u200C\u0647\u0627 \u0630\u062E\u06CC\u0631\u0647 \u0634\u062F. \u0633\u0642\u0641\u200C\u0647\u0627\u06CC \u062C\u062F\u06CC\u062F \u0641\u0648\u0631\u06CC \u0628\u0631\u0627\u06CC \u0647\u0645\u0647\u200C\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0647\u0645\u200C\u0633\u0637\u062D \u0627\u0639\u0645\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0641\u0639\u0644\u06CC \u062A\u063A\u06CC\u06CC\u0631 \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F." });
}
__name(savePlans, "savePlans");
var tehranDay = /* @__PURE__ */ __name(() => new Date(Date.now() + TEHRAN_OFFSET_MS).toISOString().slice(0, 10), "tehranDay");
function defaultSub() {
  return { tier: "none", daily: 0, dur: "none", days: 0, expiresAt: 0 };
}
__name(defaultSub, "defaultSub");
function subDaily(p, plans2) {
  const s = p.sub;
  if (!s || !s.tier || s.tier === "none") return 0;
  if (s.tier === "custom") return Number(s.daily) || 0;
  return plans2.tiers[s.tier] || 0;
}
__name(subDaily, "subDaily");
function subExpired(p) {
  const e = Number(p.sub?.expiresAt) || 0;
  return e > 0 && Date.now() > e;
}
__name(subExpired, "subExpired");
function subRemainingDays(p) {
  const e = Number(p.sub?.expiresAt) || 0;
  return e > 0 ? Math.max(0, Math.ceil((e - Date.now()) / 864e5)) : null;
}
__name(subRemainingDays, "subRemainingDays");
function usedToday(st) {
  return st.dc && st.dc.d === tehranDay() ? st.dc.n : 0;
}
__name(usedToday, "usedToday");
function bumpToday(st) {
  const d = tehranDay();
  if (!st.dc || st.dc.d !== d) st.dc = { d, n: 0 };
  st.dc.n++;
}
__name(bumpToday, "bumpToday");
async function quotaCheck(env, p) {
  if (p?.adminSuspended === true) return { ok: false, message: "\u26D4 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062A\u0648\u0633\u0637 \u0645\u062F\u06CC\u0631\u06CC\u062A \u0633\u0627\u0645\u0627\u0646\u0647 \u062A\u0639\u0644\u06CC\u0642 \u0634\u062F\u0647 \u0627\u0633\u062A." };
  if (p?.enabled === false) return { ok: false, message: "\u23F8 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062E\u0627\u0645\u0648\u0634 \u0627\u0633\u062A؛ \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u062A\u0648\u0633\u0637 \u0645\u062F\u06CC\u0631 \u0644\u0627\u0632\u0645 \u0627\u0633\u062A." };
  if (subExpired(p)) return { ok: false, message: "\u0627\u0634\u062A\u0631\u0627\u06A9 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A؛ \u0627\u0628\u062A\u062F\u0627 \u0622\u0646 \u0631\u0627 \u062A\u0645\u062F\u06CC\u062F \u06A9\u0646\u06CC\u062F." };
  const lim = subDaily(p, await getPlans(env));
  if (lim) {
    const used = usedToday(await getState(env, p.id));
    if (used >= lim) return { ok: false, message: `\u0633\u0642\u0641 \u062E\u0628\u0631 \u0627\u0645\u0631\u0648\u0632 (${used} \u0627\u0632 ${lim}) \u067E\u0631 \u0634\u062F\u0647 \u0627\u0633\u062A\u061B \u0641\u0631\u062F\u0627 \u062F\u0648\u0628\u0627\u0631\u0647 \u0627\u0645\u062A\u062D\u0627\u0646 \u06A9\u0646\u06CC\u062F \u06CC\u0627 \u0633\u0642\u0641 \u0631\u0627 \u062F\u0631 \u067E\u0646\u0644 \u0628\u0627\u0644\u0627 \u0628\u0628\u0631\u06CC\u062F.` };
  }
  return { ok: true };
}
__name(quotaCheck, "quotaCheck");
var tehranHour = /* @__PURE__ */ __name(() => new Date(Date.now() + TEHRAN_OFFSET_MS).getUTCHours(), "tehranHour");
function statDay(st) {
  const d = tehranDay();
  if (!st.sx[d]) st.sx[d] = { s: 0, m: 0, d: 0, e: 0, fe: 0, x: 0, q: 0, h: new Array(24).fill(0), f: {}, p: {}, u: {} };
  const day = st.sx[d];
  if (!day.u || typeof day.u !== "object") day.u = {};
  for (const k of ["received", "parsedNews", "sendAttempts", "sendSuccess", "sendFailures", "contentBytes", "mediaBytes"]) day.u[k] = Number(day.u[k]) || 0;
  return day;
}
__name(statDay, "statDay");
async function addProfileUsage(env, pid, delta) {
  const st = await getState(env, pid), day = statDay(st);
  for (const [k, v] of Object.entries(delta || {})) day.u[k] = (Number(day.u[k]) || 0) + (Number(v) || 0);
  await putState(env, pid, st);
}
__name(addProfileUsage, "addProfileUsage");
async function quotaUse(env, p, fid, ids) {
  const st = await getState(env, p.id);
  bumpToday(st);
  const day = statDay(st);
  day.s++;
  day.m++;
  day.h[tehranHour()]++;
  if (fid) day.f[fid] = (day.f[fid] || 0) + 1;
  for (const id of ids || []) day.p[id] = (day.p[id] || 0) + 1;
  await putState(env, p.id, st);
}
__name(quotaUse, "quotaUse");
async function recordPublicationStats(env, p, delta, fid, ids) {
  const st = await getState(env, p.id);
  const day = statDay(st);
  for (const [k, v] of Object.entries(delta || {})) day.u[k] = (Number(day.u[k]) || 0) + (Number(v) || 0);
  if (ids && ids.length) {
    bumpToday(st);
    day.s++;
    day.m++;
    day.h[tehranHour()]++;
    if (fid) day.f[fid] = (day.f[fid] || 0) + 1;
    for (const id of ids) day.p[id] = (day.p[id] || 0) + 1;
  }
  await putState(env, p.id, st);
}
__name(recordPublicationStats, "recordPublicationStats");
function normProfile(p) {
  if (!p) return p;
  // One-time migration: old profiles now default every publication destination to ON.
  // The administrator can still opt out per platform; that choice is persisted thereafter.
  if (p.publicationTargetsMigrated !== true) {
    for (const id of PLATS) {
      if (!p[id] || typeof p[id] !== "object" || Array.isArray(p[id])) p[id] = {};
      p[id].on = true;
    }
    p.publicationTargetsMigrated = true;
  }
  if (!Array.isArray(p.feeds)) p.feeds = p.rss ? [p.rss] : [];
  if (!["off", "normal", "high"].includes(p.dedup)) p.dedup = "normal";
  if (!Array.isArray(p.manual)) p.manual = p.approval === "manual" ? p.feeds.slice() : [];
  p.manual = p.manual.filter((u) => p.feeds.includes(u));
  if (!Array.isArray(p.off)) p.off = [];
  p.off = p.off.filter((u) => p.feeds.includes(u));
  p.manual = p.manual.filter((u) => !p.off.includes(u));
  if (!Array.isArray(p.sourceChannels)) p.sourceChannels = [];
  p.sourceChannels = p.sourceChannels.slice(0,5);
  if (!p.sourceChannelsByPlatform || typeof p.sourceChannelsByPlatform !== "object" || Array.isArray(p.sourceChannelsByPlatform)) p.sourceChannelsByPlatform = {};
  for (const id of ["bale", "eitaa", "rubika", "wa", "splus"]) if (!Array.isArray(p.sourceChannelsByPlatform[id])) p.sourceChannelsByPlatform[id] = [];
  p.sourceChannelsByPlatform.eitaa = p.sourceChannelsByPlatform.eitaa.slice(0,5);
  p.sourceChannelsByPlatform.bale = p.sourceChannelsByPlatform.bale.slice(0,5);
  if (!p.sourceWebhookKey) p.sourceWebhookKey = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  p.controlUsers = Array.isArray(p.controlUsers) ? [...new Set(p.controlUsers.map((x) => String(x || "").trim()).filter((x) => /^\d{4,15}$/.test(x)))].slice(0, 2) : [];
  p.adminSuspended = p.adminSuspended === true;
  if (typeof p.controlBotTokenEnc !== "string") p.controlBotTokenEnc = "";
  if (typeof p.controlBotUsername !== "string") p.controlBotUsername = "";
  if (typeof p.controlWebhookKey !== "string") p.controlWebhookKey = "";
  if (typeof p.controlWebhookSecret !== "string") p.controlWebhookSecret = "";
  if (typeof p.controlStartHash !== "string") p.controlStartHash = "";
  p.sourceChannelMode = ["auto", "manual", "off"].includes(p.sourceChannelMode) ? p.sourceChannelMode : "auto";
  if (!Array.isArray(p.fullFeeds)) p.fullFeeds = p.textMode === "full" ? p.feeds.slice() : [];
  p.fullFeeds = p.fullFeeds.filter((u) => p.feeds.includes(u));
  delete p.textMode;
  if (!Array.isArray(p.linkFeeds)) p.linkFeeds = p.showLink !== false ? p.feeds.slice() : [];
  p.linkFeeds = p.linkFeeds.filter((u) => p.feeds.includes(u));
  if (!p.feedNames || typeof p.feedNames !== "object" || Array.isArray(p.feedNames)) p.feedNames = {};
  for (const u of Object.keys(p.feedNames)) if (!p.feeds.includes(u)) delete p.feedNames[u];
  delete p.showLink;
  delete p.approval;
  const s = p.sub && typeof p.sub === "object" ? p.sub : {};
  p.sub = {
    tier: TIER_IDS.includes(s.tier) ? s.tier : "none",
    daily: Math.max(0, Math.floor(Number(s.daily)) || 0),
    dur: DUR_IDS.includes(s.dur) ? s.dur : "none",
    days: Math.max(0, Math.floor(Number(s.days)) || 0),
    expiresAt: Math.max(0, Number(s.expiresAt) || 0)
  };
  return p;
}
__name(normProfile, "normProfile");
async function getProfiles(env) {
  const raw = await env.BOT_KV.get("profiles:v1");
  if (raw) {
    try {
      const st = JSON.parse(raw);
      if (st && st.items && Array.isArray(st.order)) {
        let changed = false;
        for (const id of Object.keys(st.items)) {
          if (!st.items[id]?.sourceWebhookKey || st.items[id]?.publicationTargetsMigrated !== true) changed = true;
          normProfile(st.items[id]);
        }
        if (changed) await env.BOT_KV.put("profiles:v1", JSON.stringify(st));
        return st;
      }
    } catch {
    }
  }
  const store = { items: {}, order: [] };
  const [rss, channel, site, sig, tokenEnc, multiRaw] = await Promise.all([
    env.BOT_KV.get("settings:rss"),
    env.BOT_KV.get("settings:channel"),
    env.BOT_KV.get("settings:site"),
    env.BOT_KV.get("settings:signature"),
    env.BOT_KV.get("settings:bot_token"),
    env.BOT_KV.get("settings:multi")
  ]);
  if (rss) {
    let m = {};
    try {
      m = JSON.parse(multiRaw) || {};
    } catch {
    }
    store.items.main = normProfile({
      id: "main",
      name: site || "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC",
      enabled: true,
      feeds: [rss],
      dedup: "normal",
      approval: "auto",
      site: site || "",
      sig: sig || channel || "",
      showLink: true,
      tg: { on: m.tg?.on !== false && !!tokenEnc && !!channel, chat: channel || "", tokenEnc: tokenEnc || "" },
      bale: { on: !!m.bale?.on, chat: m.bale?.chat || "", tokenEnc: m.bale?.tokenEnc || "" }
    });
    store.order = ["main"];
    await env.BOT_KV.put("profiles:v1", JSON.stringify(store));
  }
  return store;
}
__name(getProfiles, "getProfiles");
async function putProfiles(env, store) {
  await env.BOT_KV.put("profiles:v1", JSON.stringify(store));
}
__name(putProfiles, "putProfiles");
var newPid = /* @__PURE__ */ __name(() => crypto.randomUUID().replace(/-/g, "").slice(0, 8), "newPid");
async function listProfiles(env) {
  const store = await getProfiles(env);
  const plans = await getPlans(env);
  let results = {};
  try {
    results = JSON.parse(await env.BOT_KV.get("meta:results")) || {};
  } catch {
  }
  const list = store.order.map((id) => store.items[id]).filter(Boolean);
  const infos = await Promise.all(list.map(async (p) => {
    const [q, st] = await Promise.all([getQueue(env, p.id), getState(env, p.id)]);
    return { n: q.length, used: usedToday(st) };
  }));
  const owners = await Promise.all(list.map((p) => env.BOT_KV.get("control:owner:" + p.id)));
  const profiles = await Promise.all(list.map(async (p, i) => ({
    id: p.id,
    name: p.name,
    owner: p.owner || "",
    controlBotConfigured: !!p.controlBotTokenEnc,
    controlBotUsername: p.controlBotUsername || "",
    controlUsers: p.controlUsers || [],
    controlOwnerBound: !!owners[i],
    sessionActive: await profileSessionActive(env, p.id),
    enabled: p.enabled !== false,
    adminSuspended: p.adminSuspended === true,
    feeds: p.feeds,
    dedup: p.dedup,
    site: p.site,
    sourceChannels: p.sourceChannels || [],
    sourceChannelsByPlatform: p.sourceChannelsByPlatform || {},
    sourceWebhookKey: p.sourceWebhookKey || "",
    sourceChannelMode: p.sourceChannelMode || "manual",
    sourceChannelRoutes: p.sourceChannelRoutes || {},
    linkFeeds: p.linkFeeds || [],
    feedNames: p.feedNames || {},
    fullFeeds: p.fullFeeds || [],
    manual: p.manual || [],
    off: p.off || [],
    pending: infos[i].n,
    sub: p.sub,
    daily: subDaily(p, plans),
    used: infos[i].used,
    expired: subExpired(p),
    remainingDays: subRemainingDays(p),
    plats: Object.fromEntries(PLATS.map((k) => [k, {
      on: !!p[k]?.on,
      chat: p[k]?.chat || "",
      tokenConfigured: !!p[k]?.tokenEnc,
      sig: p[k]?.sig !== void 0 ? p[k].sig : p.sig || "",
      footer: p[k]?.footer || ""
    }])),
    result: results[p.id] || null
  })));
  return { ok: true, profiles, plans };
}
__name(listProfiles, "listProfiles");
async function saveProfile(req, env) {
  const b = await readJson(req), P = b.p || {};
  const store = await getProfiles(env);
  const old = b.id ? store.items[String(b.id)] : null;
  if (b.id && !old) return json({ ok: false, error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
  if (!old && store.order.length >= MAX_PROFILES) return json({ ok: false, error: `\u062D\u062F\u0627\u06A9\u062B\u0631 ${MAX_PROFILES} \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u062C\u0627\u0632 \u0627\u0633\u062A.` }, 400);
  const site = String(b.site || "").trim().slice(0, 60);
  const owner = String(b.owner || "").trim().slice(0, 60);
  const rawControlUsers = b.controlUsers === void 0 ? old?.controlUsers || [] : Array.isArray(b.controlUsers) ? b.controlUsers : String(b.controlUsers || "").split(/[\s,;،]+/);
  const controlUsers = [...new Set(rawControlUsers.map((x) => String(x || "").trim()).filter(Boolean))];
  if (controlUsers.some((x) => !/^\d{4,15}$/.test(x))) return json({ ok: false, error: "شناسه مدیران تلگرام باید عددی و بین ۴ تا ۱۵ رقم باشد." }, 400);
  if (controlUsers.length > 2) return json({ ok: false, error: "حداکثر دو مدیر همکار علاوه بر مالک اصلی قابل ثبت است." }, 400);
  const dedup = ["off", "normal", "high"].includes(b.dedup) ? b.dedup : "normal";
  const feedsIn = Array.isArray(b.feeds) ? b.feeds : String(b.feeds || "").split(/\s+/);
  const feeds = [], manual = [], off = [], fullFeeds = [], linkFeeds = [], feedNames = {};
  for (const f of feedsIn) {
    const isObj = f && typeof f === "object";
    const u = String(isObj ? f.url : f).trim();
    if (!u) continue;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(u)) return json({ ok: false, error: `\u0622\u062F\u0631\u0633 RSS \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A: ${u.slice(0, 60)}` }, 400);
    if (!feeds.includes(u)) {
      feeds.push(u);
      let mode = isObj ? f.mode || (f.manual ? "manual" : "auto") : "auto";
      if (mode === "keep") mode = old ? feedMode(old, u) : "auto";
      if (mode === "manual") manual.push(u);
      else if (mode === "off") off.push(u);
      if (isObj && f.text === "full") fullFeeds.push(u);
      if (isObj && f.link) linkFeeds.push(u);
      const nm = isObj ? String(f.name || "").trim().slice(0, 60) : "";
      if (nm) feedNames[u] = nm;
    }
  }
  if (feeds.length > MAX_FEEDS) return json({ ok: false, error: `\u062D\u062F\u0627\u06A9\u062B\u0631 ${MAX_FEEDS} \u0622\u062F\u0631\u0633 RSS \u062F\u0631 \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u062C\u0627\u0632 \u0627\u0633\u062A.` }, 400);
  const name = String(b.name || "").trim().slice(0, 60) || site || "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062C\u062F\u06CC\u062F";
  let sub = old ? normProfile(old).sub : defaultSub();
  if (b.sub && typeof b.sub === "object") {
    const S = b.sub;
    const tier = TIER_IDS.includes(S.tier) ? S.tier : "none";
    let daily = 0;
    if (tier === "custom") {
      daily = Math.floor(Number(S.daily));
      if (!(daily >= 1 && daily <= 1e5)) return json({ ok: false, error: "\u0633\u0642\u0641 \u062E\u0628\u0631 \u0631\u0648\u0632\u0627\u0646\u0647\u200C\u06CC \u062F\u0644\u062E\u0648\u0627\u0647 \u0628\u0627\u06CC\u062F \u0639\u062F\u062F\u06CC \u0628\u06CC\u0646 \u06F1 \u062A\u0627 \u06F1\u06F0\u06F0\u066C\u06F0\u06F0\u06F0 \u0628\u0627\u0634\u062F." }, 400);
    }
    const dur = DUR_IDS.includes(S.dur) ? S.dur : "none";
    const days = Math.max(0, Math.min(3650, Math.floor(Number(S.days)) || 0));
    let expiresAt = 0;
    const ex = String(S.expires || "").trim();
    if (ex) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ex)) return json({ ok: false, error: "\u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u0627\u0634\u062A\u0631\u0627\u06A9 \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A." }, 400);
      expiresAt = Date.parse(ex + "T23:59:59+03:30");
      if (!expiresAt) return json({ ok: false, error: "\u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u0627\u0634\u062A\u0631\u0627\u06A9 \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A." }, 400);
    }
    sub = { tier, daily, dur, days, expiresAt };
  }
  const sourceChannels = (Array.isArray(b.sourceChannels) ? b.sourceChannels : String(b.sourceChannels || "").split(/[\s,]+/)).map((x) => String(x || "").trim()).filter(Boolean).map((x) => {
    x = x.replace(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?/i, "").replace(/[?#].*$/, "").replace(/\/\d+.*$/, "").replace(/\/+$/, "");
    return x.startsWith("-100") ? x : x.startsWith("@") ? x : "@" + x;
  }).filter((x, i, a) => a.indexOf(x) === i).slice(0, 5);
  const sourceChannelsByPlatform = {};
  for (const id of ["bale", "eitaa", "rubika", "wa", "splus"]) {
    const rawList = b.sourceChannelsByPlatform && b.sourceChannelsByPlatform[id];
    const values = (Array.isArray(rawList) ? rawList : String(rawList || "").split(/[\s,،]+/)).map((x) => String(x || "").trim()).filter(Boolean).map((x) => { x = x.replace(/^https?:\/\/(?:www\.)?(?:eitaa\.com|ble\.ir)\/(?:s\/)?/i, "").replace(/[?#].*$/, "").replace(/\/.*$/, "").replace(/^https?:\/\//i, "").replace(/\/$/, ""); return id === "eitaa" && !/^@|^\d/.test(x) ? "@" + x : x; });
    sourceChannelsByPlatform[id] = [...new Set(values)].slice(0, (id === "eitaa" || id === "bale") ? 5 : 30);
  }
  const sourceWebhookKey = old?.sourceWebhookKey || crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const sourceChannelMode = b.sourceChannelMode === "off" ? "off" : b.sourceChannelMode === "manual" ? "manual" : "auto";
  const routeText = String(b.sourceChannelRoutesText || "").trim();
  const sourceChannelRoutes = {};
  for (const line of routeText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(/^\s*([^=|]+?)\s*(?:=|\|)\s*(.*?)\s*$/);
    if (!m) return json({ ok: false, error: `\u0642\u0627\u0644\u0628 \u0645\u0642\u0635\u062F \u06A9\u0627\u0646\u0627\u0644 \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A: ${line.slice(0, 80)}` }, 400);
    let rawKey = m[1].trim(), platformPrefix = "";
    const pm = rawKey.match(/^(tg|bale|eitaa|rubika|wa|splus)\s*:/i);
    if (pm) {
      const pid = pm[1].toLowerCase();
      platformPrefix = pid + ":";
      rawKey = rawKey.slice(pm[0].length).trim();
    }
    let key = rawKey.replace(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?/i, "").replace(/[?#].*$/, "").replace(/\/\d+.*$/, "").replace(/\/+$/, "");
    if (!key.startsWith("-100") && !/^\d+$/.test(key) && !key.includes("@g.us")) key = key.startsWith("@") ? key.toLowerCase() : "@" + key.toLowerCase();
    key = platformPrefix + key;
    const ids = m[2].split(/[,،\s]+/).map((x) => x.trim()).filter(Boolean);
    if (ids.length === 1 && ids[0] === "none") {
      sourceChannelRoutes[key] = [];
      continue;
    }
    if (ids.some((x) => !PLATS.includes(x))) return json({ ok: false, error: `\u0645\u0642\u0635\u062F \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0628\u0631\u0627\u06CC ${key}. \u0634\u0646\u0627\u0633\u0647\u200C\u0647\u0627: ${PLATS.join(", ")}` }, 400);
    sourceChannelRoutes[key] = [...new Set(ids)];
  }
  // For customer-managed profiles, the website administrator's checkbox is
  // the authoritative suspension switch. Persist it separately from the
  // customer's day-to-day enabled state so the control bot cannot undo it.
  // Applies to every profile (not only customer-managed ones). When the admin did not touch the
  // checkbox, the previous state is kept so a bot-side "off" is not turned into a suspension by accident.
  const enabledTouched = !old || b.enabledTouched === true;
  const adminSuspended = enabledTouched ? b.enabled === false : old?.adminSuspended === true;
  const nextEnabled = enabledTouched ? b.enabled !== false : (adminSuspended ? false : old?.enabled !== false);
  const next = { id: old ? old.id : newPid(), name, owner, controlUsers, customerManaged: old?.customerManaged === true, customerUserId: old?.customerUserId || "", controlBotTokenEnc: old?.controlBotTokenEnc || "", controlBotUsername: old?.controlBotUsername || "", controlWebhookKey: old?.controlWebhookKey || "", controlWebhookSecret: old?.controlWebhookSecret || "", controlStartHash: old?.controlStartHash || "", enabled: nextEnabled, adminSuspended, feeds, manual, off, fullFeeds, linkFeeds, feedNames, sourceChannels, sourceChannelsByPlatform, sourceWebhookKey, sourceChannelMode, sourceChannelRoutes, dedup, site, sig: "", sub, publicationTargetsMigrated: true };
  const controlToken = String(b.controlBotToken || "").trim();
  if (controlToken && !TOKEN_RE.test(controlToken)) return json({ ok: false, error: "\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u062A\u0644\u06AF\u0631\u0627\u0645 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A." }, 400);
  if (controlToken) {
    next.controlBotTokenEnc = await encryptText(controlToken, env);
    next.controlBotUsername = "";
    next.controlWebhookKey = "";
    next.controlWebhookSecret = "";
    next.controlStartHash = "";
    await env.BOT_KV.delete("control:owner:" + next.id);
  }
  for (const id of PLATS) {
    const c = P[id] || {}, o = old?.[id] || {};
    const chat = c.chat === void 0 ? o.chat || "" : String(c.chat || "").trim();
    const tok = String(c.token || "").trim();
    if (chat && !CHAT_RULES[id].test(chat)) return json({ ok: false, error: `\u0634\u0646\u0627\u0633\u0647\u200C\u06CC ${id === "wa" ? "\u06AF\u0631\u0648\u0647" : "\u06A9\u0627\u0646\u0627\u0644"} ${LABELS[id]} \u062F\u0631\u0633\u062A \u0646\u06CC\u0633\u062A (${CHAT_HINT[id]}).` }, 400);
    if (tok && !TOKEN_RULES[id].test(tok)) return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 ${LABELS[id]} \u0645\u0639\u062A\u0628\u0631 \u0628\u0647 \u0646\u0638\u0631 \u0646\u0645\u06CC\u200C\u0631\u0633\u062F${id === "wa" ? " (\u0634\u06A9\u0644 \u062F\u0631\u0633\u062A: idInstance:apiTokenInstance)" : ""}.` }, 400);
    const sigP = c.sig === void 0 ? o.sig !== void 0 ? o.sig : old?.sig || "" : String(c.sig || "").trim().slice(0, 100);
    const footer = c.footer === void 0 ? o.footer || "" : String(c.footer || "").trim().slice(0, 500);
    const cfg = { on: c.on !== false, chat, sig: sigP, footer, tokenEnc: tok ? await encryptText(tok, env) : o.tokenEnc || "" };
    next[id] = cfg;
  }
  store.items[next.id] = next;
  if (!old) store.order.push(next.id);
  await putProfiles(env, store);
  if (old) {
    const resumed = (old.off || []).filter((u) => next.feeds.includes(u) && !next.off.includes(u));
    if (subExpired(old) && !subExpired(next)) {
      for (const u of next.feeds) if (!resumed.includes(u)) resumed.push(u);
    }
    if (resumed.length) await resumeFeeds(env, next.id, resumed);
    const newly = PLATS.filter((id) => next[id].on && !old[id]?.on);
    if (newly.length) {
      const st = await getState(env, next.id);
      st.ip = st.ip.filter((x) => !newly.includes(x));
      await putState(env, next.id, st);
    }
  }
  return json({ ok: true, id: next.id, message: "\u0630\u062E\u06CC\u0631\u0647 \u0634\u062F." });
}
__name(saveProfile, "saveProfile");
async function deleteProfile(req, env) {
  const b = await readJson(req);
  const store = await getProfiles(env);
  const id = String(b.id || "");
  if (!store.items[id]) return json({ ok: false, error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
  delete store.items[id];
  store.order = store.order.filter((x) => x !== id);
  await putProfiles(env, store);
  await env.BOT_KV.delete("st:" + id);
  await env.BOT_KV.delete("pq:" + id);
  await env.BOT_KV.delete("control:owner:" + id);
  return json({ ok: true, message: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062D\u0630\u0641 \u0634\u062F." });
}
__name(deleteProfile, "deleteProfile");
async function purgeOutboxRecord(st, item) {
  if (!item) return;
  if (item.k) delete st.it[item.k];
  if (item.link) {
    const hash = await linkHash(item.link);
    st.lk = st.lk.filter((x) => x !== hash);
  }
  if (item.title) {
    const tokenText = titleTokens(item.title).slice(0, 12).join(" ");
    const at = Number(item.at) || 0;
    let removed = false;
    st.tt = st.tt.filter((x) => {
      if (!removed && x && x.t === tokenText && Math.abs((Number(x.at) || 0) - at) < 12e4) {
        removed = true;
        return false;
      }
      return true;
    });
  }
}
__name(purgeOutboxRecord, "purgeOutboxRecord");
async function getQueue(env, id) {
  let q = [];
  try {
    q = JSON.parse(await env.BOT_KV.get("pq:" + id)) || [];
  } catch {
  }
  if (!Array.isArray(q)) return [];
  const min = Date.now() - PENDING_TTL_MS;
  const valid = q.filter((x) => x && x.k && (x.at || 0) > min);
  const stale = q.filter((x) => x && x.k && (x.at || 0) <= min);
  if (stale.length) {
    await Promise.all(stale.flatMap((x) => [
      env.BOT_KV.delete(`pqitem:${id}:${x.k}`),
      env.BOT_KV.delete(`pqn:${id}:${x.k}`)
    ]));
  }
  // Newest source publication first. Older legacy/manual items fall back to receive time.
  const sorted = valid.slice().sort((a, b) =>
    (Number(b.ts || b.publishedAt || b.published_at || b.at) || 0) -
    (Number(a.ts || a.publishedAt || a.published_at || a.at) || 0)
  );
  if (stale.length || sorted.length > PENDING_MAX ||
      sorted.some((item, index) => item.k !== valid[index]?.k)) {
    await putQueue(env, id, sorted);
  }
  return sorted.slice(0, PENDING_MAX);
}
__name(getQueue, "getQueue");
async function clearPendingQueue(env, id) {
  const q = await getQueue(env, id);
  await putQueue(env, id, []);
  await Promise.all(q.flatMap((x) => x?.k ? [
    env.BOT_KV.delete(`pqitem:${id}:${x.k}`),
    env.BOT_KV.delete(`pqn:${id}:${x.k}`)
  ] : []));
  return q.length;
}
__name(clearPendingQueue, "clearPendingQueue");
async function putQueue(env, id, q) {
  const ordered = Array.isArray(q) ? q.filter((x) => x && x.k).slice().sort((a, b) =>
    (Number(b.ts || b.publishedAt || b.published_at || b.at) || 0) -
    (Number(a.ts || a.publishedAt || a.published_at || a.at) || 0)
  ) : [];
  const kept = ordered.slice(0, PENDING_MAX);
  const dropped = ordered.slice(PENDING_MAX);
  // Remove evicted old records from both the index and their per-item lookup keys.
  if (dropped.length) await Promise.all(dropped.flatMap((x) => [
    env.BOT_KV.delete(`pqitem:${id}:${x.k}`),
    env.BOT_KV.delete(`pqn:${id}:${x.k}`)
  ]));
  if (kept.length) await env.BOT_KV.put("pq:" + id, JSON.stringify(kept));
  else await env.BOT_KV.delete("pq:" + id);
}
__name(putQueue, "putQueue");
async function notifyOutboxDeadLetter(env, p, record) {
  const item = record?.item || {}, key = `dlqn:${p.id}:${item.k}`;
  if (await env.BOT_KV.get(key)) return true;
  const token = await controlTokenForProfile(env, p);
  const ownerId = await controlOwnerForProfile(env, p.id);
  if (!token || !ownerId) return false;
  const failed = (record.failedIds || []).map((id) => LABELS[id] || id);
  const uncertain = (record.unknownIds || []).map((id) => LABELS[id] || id);
  const details = [failed.length ? `مقصدهای دارای سه خطا: ${failed.join("، ")}` : "علت: خروج از صف یا محدودیت پردازش", uncertain.length ? `وضعیت نامشخص: ${uncertain.join("، ")}` : "", record.reason || ""].filter(Boolean).join("\n");
  const kb = [[{ text: "🔁 بازگرداندن به صف پس از بررسی مقصد", callback_data: `dlqr:${p.id}:${item.k}` }]];
  await telegram(token, "sendMessage", {
    chat_id: ownerId,
    text: `<b>⚠️ خبر به صف خطاهای قابل بررسی منتقل شد</b>\nپروفایل: ${esc(p.name || p.id)}\nخبر: ${esc(String(item.title || "بدون عنوان").slice(0, 220))}\n\n${esc(details)}\n\nقبل از تلاش مجدد، مقصدهای ناموفق یا دارای وضعیت نامشخص را بررسی کنید.`,
    parse_mode: "HTML", ...kbMarkup(kb)
  }, false);
  await env.BOT_KV.put(key, "1", { expirationTtl: DLQ_TTL_SECONDS });
  return true;
}
async function moveOutboxToDeadLetter(env, p, item, failedIds = [], reason = "", unknownIds = [], notify = true) {
  if (!item?.k) return null;
  const key = `dlq:${p.id}:${item.k}`;
  let previous = null;
  try { previous = JSON.parse(await env.BOT_KV.get(key) || "null"); } catch {}
  const record = {
    version: 1, profileId: p.id, item: JSON.parse(JSON.stringify(item)),
    failedIds: [...new Set([...(previous?.failedIds || []), ...failedIds])],
    unknownIds: [...new Set([...(previous?.unknownIds || []), ...unknownIds])],
    reason: String(reason || previous?.reason || "ارسال خودکار به پایان رسید."),
    failedAt: previous?.failedAt || Date.now()
  };
  await env.BOT_KV.put(key, JSON.stringify(record), { expirationTtl: DLQ_TTL_SECONDS });
  if (notify) {
    try { await notifyOutboxDeadLetter(env, p, record); }
    catch (e) { console.error("dead-letter notification:", e?.message || e); }
  }
  return record;
}
async function retryOutboxDeadLetter(env, p, itemKey) {
  const key = `dlq:${p.id}:${itemKey}`;
  let record = null;
  try { record = JSON.parse(await env.BOT_KV.get(key) || "null"); } catch {}
  if (!record?.item?.k || record.item.k !== itemKey) return { ok: false, message: "این خبر در صف خطاها پیدا نشد یا مهلت نگهداری آن تمام شده است." };
  const st = await getState(env, p.id);
  if (st.ob.some((x) => x?.k === itemKey)) return { ok: false, message: "این خبر هم‌اکنون در صف انتشار قرار دارد." };
  if (st.ob.length >= OUTBOX_MAX) return { ok: false, message: "صف انتشار پر است؛ ابتدا بخشی از خبرهای صف را پردازش کنید." };
  const item = record.item;
  item.d = Array.isArray(item.d) ? [...new Set(item.d)] : [];
  item.f = item.f && typeof item.f === "object" ? item.f : {};
  item.s = {};
  item.u = [];
  const resetIds = new Set([...(record.failedIds || []), ...(record.unknownIds || []), ...Object.keys(item.f)]);
  for (const id of resetIds) if (!item.d.includes(id)) item.f[id] = 0;
  st.ob.push(item);
  st.la = 0;
  await putState(env, p.id, st);
  await env.BOT_KV.delete(key);
  await env.BOT_KV.delete(`dlqn:${p.id}:${itemKey}`);
  return { ok: true, item };
}
// Remove the full temporary payload after a terminal decision. Keep the
// pqd tombstone and src-seen deduplication keys so old source posts cannot
// be imported and published again.
async function deleteTemporaryQueuedContent(env, p, key) {
  const queue = await getQueue(env, p.id);
  await putQueue(env, p.id, queue.filter((x) => x.k !== key));
  await env.BOT_KV.delete(`pqitem:${p.id}:${key}`);
  await env.BOT_KV.delete(`pqn:${p.id}:${key}`);
}
__name(deleteTemporaryQueuedContent, "deleteTemporaryQueuedContent");
async function deliverQueuedItem(env, p, key, item, platforms, errs, okLabels, okIds, preFailed = []) {
  const failedIds = [.../* @__PURE__ */ new Set([...platforms.filter((x) => !okIds.includes(x.id)).map((x) => x.id), ...preFailed.map((x) => x.id)])];
  await recordPublicationStats(env, p, {
    sendAttempts: platforms.length,
    sendSuccess: okIds.length,
    sendFailures: failedIds.length,
    contentBytes: new TextEncoder().encode(String(item.full || item.summary || item.title || "")).length
  }, !item.quotaCounted && okIds.length ? item.fid || "" : "", !item.quotaCounted && okIds.length ? okIds : []);
  if (okIds.length && !item.quotaCounted) item.quotaCounted = true;
  const allSuccessful = failedIds.length === 0;
  const previousSuccess = Array.isArray(item.publishedPlatforms) ? item.publishedPlatforms : [];
  const successful = [.../* @__PURE__ */ new Set([...previousSuccess, ...okIds])];
  if (!allSuccessful) {
    item.targetPlatforms = failedIds;
    item.publishedPlatforms = successful;
    item.lastAttemptAt = Date.now();
    const fresh2 = await getQueue(env, p.id);
    await putQueue(env, p.id, fresh2.map((x) => x.k === key ? item : x));
    await env.BOT_KV.put(`pqitem:${p.id}:${key}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
    await env.BOT_KV.delete(`pqn:${p.id}:${key}`);
    if (item.isTelegramSource) await saveSourcePublishLog(env, p, {
      at: Date.now(),
      source: item.sourceChannel || "\u06A9\u0627\u0646\u0627\u0644 \u062A\u0644\u06AF\u0631\u0627\u0645",
      sourceId: item.sourceChannelId || "",
      messageId: item.sourceMessageId || 0,
      title: item.title,
      status: successful.length ? "partial" : "failed",
      results: [
        ...successful.map((id) => ({ id, label: LABELS[id] || id, ok: true })),
        ...errs.map((e) => ({ label: e.split(":")[0], ok: false, error: e.slice(0, 500) }))
      ],
      successful,
      errors: errs,
      approved: true
    });
    return {
      ok: false,
      successful: successful.map((id) => LABELS[id] || id),
      failed: failedIds.map((id) => LABELS[id] || id),
      errors: errs,
      message: (successful.length ? `\u2705 \u0645\u0646\u062A\u0634\u0631 \u0634\u062F \u062F\u0631: ${successful.map((id) => LABELS[id] || id).join("\u060C ")}. ` : "\u2705 \u062F\u0631 \u0647\u06CC\u0686 \u0645\u0642\u0635\u062F\u06CC \u0645\u0646\u062A\u0634\u0631 \u0646\u0634\u062F. ") + `\u274C \u0646\u0627\u0645\u0648\u0641\u0642: ${failedIds.map((id) => LABELS[id] || id).join("\u060C ")}\u061B \u062E\u0628\u0631 \u0628\u0631\u0627\u06CC \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F \u062F\u0631 \u0635\u0641 \u0628\u0627\u0642\u06CC \u0645\u0627\u0646\u062F. ${errs.join(" | ")}`
    };
  }
  await deleteTemporaryQueuedContent(env, p, key);
  await env.BOT_KV.put(`pqd:${p.id}:${key}`, "published", { expirationTtl: 30 * 24 * 60 * 60 });
  if (item.isTelegramSource) await saveSourcePublishLog(env, p, {
    at: Date.now(),
    source: item.sourceChannel || "\u06A9\u0627\u0646\u0627\u0644 \u062A\u0644\u06AF\u0631\u0627\u0645",
    sourceId: item.sourceChannelId || "",
    messageId: item.sourceMessageId || 0,
    title: item.title,
    status: "success",
    results: successful.map((id) => ({ id, label: LABELS[id] || id, ok: true })),
    successful,
    errors: [],
    approved: true
  });
  return {
    ok: true,
    successful: successful.map((id) => LABELS[id] || id),
    failed: [],
    errors: [],
    message: (() => {
      const excluded = PLATS.filter((id) => !successful.includes(id) && !failedIds.includes(id)).map((id) => {
        const c = p[id] || {};
        let why = "";
        if (Array.isArray(item.targetPlatforms) && !item.targetPlatforms.includes(id)) why = "در مسیر این کانال انتخاب نشده";
        else if (!c.on) why = "به‌دست ادمین غیرفعال شده";
        else if (!c.chat) why = "شناسه مقصد ثبت نشده";
        else if (!c.tokenEnc) why = "توکن ثبت نشده";
        else return null;
        return `${LABELS[id] || id}: ${why}`;
      }).filter(Boolean);
      const published = "\u2705 \u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u0648\u0641\u0642 \u062F\u0631: " + successful.map((id) => LABELS[id] || id).join("\u060C ");
      return published + (excluded.length ? "\n\u26A0\uFE0F \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u062F\u06CC\u06AF\u0631 \u0645\u0646\u062A\u0634\u0631 \u0646\u0634\u062F\u0646\u062F: " + excluded.join(" | ") : "\n\u2705 \u0647\u0645\u0647 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0622\u0645\u0627\u062F\u0647 \u0645\u0646\u062A\u0634\u0631 \u0634\u062F\u0646\u062F.");
    })()
  };
}
__name(deliverQueuedItem, "deliverQueuedItem");
function publicationTargetDiagnostics(p, selectedTargets, buildErrors = []) {
  return PLATS.map((id) => {
    const c = p[id] || {}, buildError = buildErrors.find((x) => x.id === id);
    let reason = "\u0622\u0645\u0627\u062F\u0647 \u0627\u0631\u0633\u0627\u0644";
    if (Array.isArray(selectedTargets) && !selectedTargets.includes(id)) reason = "\u062F\u0631 \u0645\u0633\u06CC\u0631 \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u0627\u0646\u062A\u062E\u0627\u0628 \u0646\u0634\u062F\u0647";
    else if (buildError) reason = "\u062E\u0637\u0627\u06CC \u0622\u0645\u0627\u062F\u0647\u200C\u0633\u0627\u0632\u06CC: " + buildError.error;
    else if (!c.on) reason = "\u063A\u06CC\u0631\u0641\u0639\u0627\u0644";
    else if (!c.chat) reason = "\u0634\u0646\u0627\u0633\u0647 \u0645\u0642\u0635\u062F \u062B\u0628\u062A \u0646\u0634\u062F\u0647";
    else if (!c.tokenEnc) reason = "\u062A\u0648\u06A9\u0646 \u062B\u0628\u062A \u0646\u0634\u062F\u0647";
    return { id, label: LABELS[id] || id, ok: reason === "\u0622\u0645\u0627\u062F\u0647 \u0627\u0631\u0633\u0627\u0644", error: reason === "\u0622\u0645\u0627\u062F\u0647 \u0627\u0631\u0633\u0627\u0644" ? "" : reason };
  });
}
__name(publicationTargetDiagnostics, "publicationTargetDiagnostics");
async function approveQueued(env, p, key) {
  const q = await getQueue(env, p.id);
  let item = q.find((x) => x.k === key);
  if (!item && !await env.BOT_KV.get(`pqd:${p.id}:${key}`)) {
    try {
      const backup = JSON.parse(await env.BOT_KV.get(`pqitem:${p.id}:${key}`) || "null");
      if (backup && backup.k === key && Number(backup.at || 0) > Date.now() - PENDING_TTL_MS) item = backup;
    } catch {
    }
  }
  if (!item) return { ok: false, gone: true, message: "\u0627\u06CC\u0646 \u062E\u0628\u0631 \u062F\u06CC\u06AF\u0631 \u062F\u0631 \u0635\u0641 \u0646\u06CC\u0633\u062A \u06CC\u0627 \u0645\u0647\u0644\u062A \u06F2\u06F4 \u0633\u0627\u0639\u062A\u0647 \u0622\u0646 \u062A\u0645\u0627\u0645 \u0634\u062F\u0647 \u0627\u0633\u062A. \u0641\u0647\u0631\u0633\u062A \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A\u06CC \u0631\u0627 \u062F\u0648\u0628\u0627\u0631\u0647 \u0628\u0627\u0632 \u06A9\u0646\u06CC\u062F." };
  if (item.sourceMediaUnavailable) {
    const refreshed = await refreshPublicSourceMedia(item).catch((e) => { console.error("source media refresh:", e?.message || e); return false; });
    if (refreshed) {
      item.sourceMediaUnavailable = false;
      item.sourceMediaIssue = "";
      await putQueue(env, p.id, q);
      await env.BOT_KV.put(`pqitem:${p.id}:${key}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
    } else return { ok:false, message: item.sourceMediaIssue || "رسانهٔ پست از صفحه عمومی دریافت نشد؛ انتشار ناقص متوقف شد." };
  }
  if (!item.quotaCounted) {
    const qc = await quotaCheck(env, p);
    if (!qc.ok) return { ok: false, message: qc.message };
  }
  const allActivePlatforms = await activePlatforms(env, p);
  const buildErrors = (allActivePlatforms.errors || []).filter((x) => !Array.isArray(item.targetPlatforms) || item.targetPlatforms.includes(x.id));
  const platforms = allActivePlatforms.filter((x) => !Array.isArray(item.targetPlatforms) || item.targetPlatforms.includes(x.id));
  if (!platforms.length && !buildErrors.length) {
    const reason = buildErrors.length ? "\u062A\u0648\u06A9\u0646 \u06CC\u0627 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u06CC\u06A9 \u06CC\u0627 \u0686\u0646\u062F \u0645\u0642\u0635\u062F \u0647\u0646\u06AF\u0627\u0645 \u0622\u0645\u0627\u062F\u0647\u200C\u0633\u0627\u0632\u06CC \u062E\u0637\u0627 \u062F\u0627\u062F." : allActivePlatforms.length ? "\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644\u060C \u0647\u06CC\u0686\u200C\u06CC\u06A9 \u0627\u0632 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0641\u0639\u0627\u0644 \u062F\u0631 \u0645\u0633\u06CC\u0631 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0646\u062A\u062E\u0627\u0628 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." : "\u0647\u06CC\u0686 \u0645\u0642\u0635\u062F \u0641\u0639\u0627\u0644\u06CC \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A\u061B \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0628\u0647\u200C\u062A\u0646\u0647\u0627\u06CC\u06CC \u0645\u0642\u0635\u062F \u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u062D\u0633\u0648\u0628 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.";
    const diagnostics = publicationTargetDiagnostics(p, item.targetPlatforms, buildErrors);
    const details = diagnostics.map((x) => `${x.label}: ${x.ok ? "\u0622\u0645\u0627\u062F\u0647" : x.error}`).join(" | ");
    if (item.isTelegramSource) await saveSourcePublishLog(env, p, {
      at: Date.now(),
      source: item.sourceChannel || "\u06A9\u0627\u0646\u0627\u0644 \u062A\u0644\u06AF\u0631\u0627\u0645",
      sourceId: item.sourceChannelId || "",
      messageId: item.sourceMessageId || 0,
      title: item.title,
      status: "failed",
      approved: true,
      results: diagnostics.map((x) => ({ ...x, ok: false })),
      successful: [],
      errors: [reason, details]
    });
    return {
      ok: false,
      successful: [],
      failed: diagnostics.filter((x) => !x.ok).map((x) => x.label),
      errors: [reason, details],
      message: "\u26A0\uFE0F \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F. " + reason + "\n\u0648\u0636\u0639\u06CC\u062A \u0645\u0642\u0635\u062F\u0647\u0627: " + details + "\n\u062E\u0628\u0631 \u062F\u0631 \u0635\u0641 \u062A\u0623\u06CC\u06CC\u062F \u0628\u0627\u0642\u06CC \u0645\u0627\u0646\u062F."
    };
  }
  item.fullMode = !!item.fm;
  item.showLink = !!item.sl;
  item.siteName = item.sn || siteLabel(p, item.link);
  const needFull = item.fullMode && String(item.full || "").length < FULL_MIN;
  if (!item.isTelegramSource && (!item.image || !item.summary || needFull)) await fillMeta(item, needFull);
  const errs = buildErrors.map((x) => `${x.label}: ${x.error}`), okLabels = [], okIds = [];
  for (const x of platforms) {
    try {
      await x.send(item);
      okLabels.push(x.label);
      okIds.push(x.id);
    } catch (e) {
      errs.push(`${x.label}: ${e.message}`);
    }
  }
  return await deliverQueuedItem(env, p, key, item, platforms, errs, okLabels, okIds, buildErrors);
}
__name(approveQueued, "approveQueued");
async function rejectQueued(env, p, key) {
  const q = await getQueue(env, p.id);
  if (!q.some((x) => x.k === key)) return { ok: false, gone: true, message: "\u0627\u06CC\u0646 \u062E\u0628\u0631 \u062F\u06CC\u06AF\u0631 \u062F\u0631 \u0635\u0641 \u0646\u06CC\u0633\u062A (\u0642\u0628\u0644\u0627\u064B \u0628\u0631\u0631\u0633\u06CC \u0634\u062F\u0647 \u06CC\u0627 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647)." };
  await deleteTemporaryQueuedContent(env, p, key);
  await env.BOT_KV.put(`pqd:${p.id}:${key}`, "rejected", { expirationTtl: 30 * 24 * 60 * 60 });
  return { ok: true, message: "\u0631\u062F \u0634\u062F \u0648 \u0645\u062D\u062A\u0648\u0627\u06CC \u0645\u0648\u0642\u062A \u067E\u0627\u06A9 \u0634\u062F." };
}
__name(rejectQueued, "rejectQueued");
async function controlTokenForProfile(env, p) {
  if (env.CONTROL_PROFILE_ID && String(env.CONTROL_PROFILE_ID) === String(p?.id) && env.CONTROL_BOT_TOKEN) return env.CONTROL_BOT_TOKEN;
  if (!p?.controlBotTokenEnc) return "";
  try {
    return await decryptText(p.controlBotTokenEnc, env);
  } catch (e) {
    console.error("control bot token decrypt:", e?.message || e);
    return "";
  }
}
__name(controlTokenForProfile, "controlTokenForProfile");
async function controlOwnerForProfile(env, pid) {
  return String(await env.BOT_KV.get("control:owner:" + String(pid)) || "");
}
__name(controlOwnerForProfile, "controlOwnerForProfile");
async function sourceBotTokenForItem(env, item, fallback = "") {
  if (item?._sourceBotToken) return String(item._sourceBotToken);
  if (item?.sourceBotTokenEnc) {
    try {
      return await decryptText(item.sourceBotTokenEnc, env);
    } catch (e) {
      console.error("source bot token decrypt:", e?.message || e);
    }
  }
  return String(fallback || "");
}
__name(sourceBotTokenForItem, "sourceBotTokenForItem");
async function notifyPending(env, p, bud, onlyChat) {
  const tok = await controlTokenForProfile(env, p);
  if (!tok) {
    p._left = true;
    console.error(`pending notification skipped profile=${p.id}: management bot token is missing`);
    return 0;
  }
  const ownerId = await controlOwnerForProfile(env, p.id);
  const ids = onlyChat ? [String(onlyChat)] : ownerId ? [ownerId] : [];
  if (!ids.length) {
    p._left = true;
    console.error(`pending notification skipped profile=${p.id}: management owner chat id is missing`);
    return 0;
  }
  const q = await getQueue(env, p.id);
  const todo = onlyChat ? q.slice(-10) : [];
  if (!onlyChat) {
    for (const candidate of q) {
      if (!await env.BOT_KV.get(`pqn:${p.id}:${candidate.k}`)) todo.push(candidate);
      if (todo.length >= 15) break;
    }
  }
  let n = 0;
  for (const it of todo) {
    if (bud && bud.n > SUB_BUDGET + 4) break;
    const notifiedKey = `pqn:${p.id}:${it.k}`;
    if (!onlyChat && await env.BOT_KV.get(notifiedKey)) continue;
    let sentToAll = true;
    if (!it.isTelegramSource && it.link && !it.imageQualityChecked) {
      try {
        if (bud) bud.n += 1;
        await fillMeta(it, false);
        await env.BOT_KV.put(`pqitem:${p.id}:${it.k}`, JSON.stringify(it), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
        const refreshedQueue = await getQueue(env, p.id);
        await putQueue(env, p.id, refreshedQueue.map((entry) => entry.k === it.k ? it : entry));
      } catch (imageErr) {
        console.warn("pending RSS image upgrade:", imageErr?.message || imageErr);
      }
    }
    const kb = it.isTelegramSource ? [[{ text: "\u{1F3AF} انتخاب مقصد و انتشار", callback_data: `sr:${p.id}:${it.k}` }, ...(it.translatedText ? [{ text: "ترجمه فارسی", callback_data: `at:${p.id}:${it.k}` }] : []), { text: "ویرایش متن", callback_data: `e:${p.id}:${it.k}` }, { text: "رد", callback_data: `r:${p.id}:${it.k}` }]] : [[{ text: "\u2705 \u0627\u0646\u062A\u0634\u0627\u0631", callback_data: `a:${p.id}:${it.k}` }, { text: "\u270F\uFE0F \u0648\u06CC\u0631\u0627\u06CC\u0634 \u0645\u062A\u0646", callback_data: `e:${p.id}:${it.k}` }, { text: "\u274C \u0631\u062F", callback_data: `r:${p.id}:${it.k}` }]];
    for (const cid of ids) {
      if (bud) bud.n += 1;
      try {
        if (it.isTelegramSource) {
          const sourceToken = await sourceBotTokenForItem(env, it, tok);
          const sourceItem = { ...it, _sourceBotToken: sourceToken };
          const header = `\u{1F4E1} \u067E\u0633\u062A \u062F\u0631\u06CC\u0627\u0641\u062A\u200C\u0634\u062F\u0647 \u0627\u0632 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627${it.sourcePlatformLabel && it.sourcePlatform && it.sourcePlatform !== "tg" ? ` (${it.sourcePlatformLabel})` : ""}
\u270D\uFE0F \u0646\u0627\u0645 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0642\u0635\u062F \u0647\u0646\u06AF\u0627\u0645 \u0627\u0646\u062A\u0634\u0627\u0631\u060C \u0645\u062A\u0646\u0627\u0633\u0628 \u0628\u0627 \u0647\u0631 \u067E\u0644\u062A\u0641\u0631\u0645 \u062F\u0631\u062C \u0645\u06CC\u200C\u0634\u0648\u062F.
${it.translationError ? `\n\u26A0\uFE0F \u062A\u0631\u062C\u0645\u0647 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F: ${it.translationError}` : ""}${it.autoPublishError ? `\n\u26A0\uFE0F \u0627\u0646\u062A\u0634\u0627\u0631 \u062E\u0648\u062F\u06A9\u0627\u0631 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F: ${it.autoPublishError}` : ""}\n\u{1F517} \u0645\u0646\u0628\u0639: ${it.link || ""}\n\u23F3 \u0645\u0646\u062A\u0638\u0631 \u0627\u062C\u0627\u0632\u0647 \u0634\u0645\u0627 \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0633\u062A.

${it.title || "این پست کپشن ندارد؛ فقط رسانه دریافت شده است."}${it.sourceMediaUnavailable ? "\n\n⚠️ رسانه کامل از صفحه عمومی دریافت نشد؛ انتشار آن پس از بررسی دستی ممکن نیست." : it.sourceMediaIssue ? `\n\n⚠️ ${it.sourceMediaIssue}` : ""}`;
          if (it.tgVideoFileId) await telegram(tok, "sendVideo", { chat_id: cid, video: it.tgVideoFileId, caption: cut(header, 950), ...kbMarkup(kb) }, false);
          else if (it.tgAnimationFileId) await telegram(tok, "sendAnimation", { chat_id: cid, animation: it.tgAnimationFileId, caption: cut(header, 950), ...kbMarkup(kb) }, false);
          else if (it.tgDocumentFileId) await telegram(tok, "sendDocument", { chat_id: cid, document: it.tgDocumentFileId, caption: cut(header, 950), ...kbMarkup(kb) }, false);
          else if (it.publicVideoUrl) {
            try {
              const { buf, type } = await sourceVideoBlob(it);
              const fd = new FormData();
              fd.append("chat_id", String(cid));
              fd.append("caption", cut(header, 950));
              fd.append("parse_mode", "HTML");
              fd.append("reply_markup", JSON.stringify({ inline_keyboard: kb }));
              fd.append("video", new Blob([buf], { type }), "source-video.mp4");
              const vr = await fetch(`https://api.telegram.org/bot${tok}/sendVideo`, { method: "POST", body: fd, signal: AbortSignal.timeout(6e4) });
              const vd = await vr.json().catch(() => ({}));
              if (!vr.ok || !vd.ok) throw new Error(vd.description || `HTTP ${vr.status}`);
            } catch (ve) {
              await telegram(tok, "sendMessage", { chat_id: cid, text: cut(header + `
\u26A0\uFE0F \u062F\u0631\u06CC\u0627\u0641\u062A \u0641\u0627\u06CC\u0644 \u0648\u06CC\u062F\u06CC\u0648 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${String(ve?.message || ve).slice(0, 250)}
${it.link || ""}`, 3900), ...kbMarkup(kb) }, false);
            }
          } else if (it.isSourceVideo) {
            await telegram(tok, "sendMessage", { chat_id: cid, text: cut(header + `
\u26A0\uFE0F \u0635\u0641\u062D\u0647 \u0639\u0645\u0648\u0645\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0641\u0642\u0637 \u06A9\u0627\u0648\u0631 \u0648\u06CC\u062F\u06CC\u0648 \u0631\u0627 \u0627\u0631\u0627\u0626\u0647 \u06A9\u0631\u062F\u0647 \u0648 \u0644\u06CC\u0646\u06A9 \u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.
${it.link || ""}`, 3900), ...kbMarkup(kb) }, false);
          } else if (it.tgFilePath) {
            const photoCaption = cut(header, 950);
            try {
              await telegram(tok, "sendPhoto", { chat_id: cid, photo: it.tgFileId, caption: photoCaption, ...kbMarkup(kb) }, false);
            } catch (photoErr) {
              try {
                await sendSourcePhotoUpload(tok, cid, sourceItem, photoCaption, kb);
              } catch (uploadErr) {
                throw new Error(`\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u0628\u0647 \u0645\u062F\u06CC\u0631 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${photoErr?.message || photoErr} | ${uploadErr?.message || uploadErr}`);
              }
            }
          } else if (it.tgFileId) await telegram(tok, "sendPhoto", { chat_id: cid, photo: it.tgFileId, caption: cut(header, 950), ...kbMarkup(kb) }, false);
          else if (it.image) {
            try { await telegram(tok, "sendPhoto", { chat_id: cid, photo: it.image, caption: cut(header, 950), ...kbMarkup(kb) }, false); }
            catch (photoErr) { try { await sendSourcePublicPhotoUpload(tok, cid, sourceItem, cut(header, 950), kb); } catch (uploadErr) { throw new Error(`ارسال تصویر برای مدیر ناموفق بود: ${photoErr?.message || photoErr} | ${uploadErr?.message || uploadErr}`); } }
          } else await telegram(tok, "sendMessage", { chat_id: cid, text: cut(header + (it.sourceMediaUnavailable ? "\n\n🔗 لینک منبع برای بررسی دستی: " + (it.link || "") : ""), 3900), ...kbMarkup(kb) }, false);
          for (const part of packFull("", it.full || it.summary || "", "", 3900)) await telegram(tok, "sendMessage", { chat_id: cid, text: part, link_preview_options: { is_disabled: true } }, false);
          if (it.translatedText) for (const part of packFull("نسخه ترجمه‌شده به فارسی:\n\n", it.translatedText, "", 3900)) await telegram(tok, "sendMessage", { chat_id: cid, text: part, link_preview_options: { is_disabled: true } }, false);
        } else {
          const text = `📥 <b>${esc(cut(it.title, 250))}</b>

${it.full ? `${esc(cut(it.full, 2600))}\n\n` : `${esc(cut(it.summary, 600))}\n\n`}<a href="${esc(it.link)}">مشاهده خبر</a>
پروفایل: ${esc(p.name)}`;
          const caption = `📥 <b>${esc(cut(it.title, 220))}</b>\n\nمنبع: <a href="${esc(it.link)}">مشاهده خبر</a>\nپروفایل: ${esc(p.name)}\n\nبرای بررسی متن کامل، پیام بعدی را ببینید.`;
          if (it.image) {
            try {
              await telegram(tok, "sendPhoto", { chat_id: cid, photo: it.image, caption: cut(caption, 1000), parse_mode: "HTML", ...kbMarkup(kb) }, false);
            } catch (photoErr) {
              try {
                await sendSourcePublicPhotoUpload(tok, cid, { image: it.image }, cut(caption, 1000), kb);
              } catch (uploadErr) {
                await telegram(tok, "sendMessage", { chat_id: cid, text: cut(text + `\n\n⚠️ دریافت تصویر ناموفق بود: ${String(uploadErr?.message || photoErr?.message || photoErr).slice(0,180)}`, 3900), parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...kbMarkup(kb) }, false);
              }
            }
            await telegram(tok, "sendMessage", { chat_id: cid, text: cut(text, 3900), parse_mode: "HTML", link_preview_options: { is_disabled: true } }, false);
          } else {
            await telegram(tok, "sendMessage", { chat_id: cid, text: cut(text, 3900), parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...kbMarkup(kb) }, false);
          }
        }
        n++;
      } catch (e) {
        sentToAll = false;
        console.error("notify pending:", e?.message || e);
      }
    }
    if (!onlyChat) {
      if (sentToAll) await env.BOT_KV.put(notifiedKey, "1", { expirationTtl: 7 * 24 * 60 * 60 });
      else {
        // Keep this item pending for retry, but do not block notifications for
        // newer items in the same profile. The next Cron run retries it.
        p._left = true;
        console.error(`pending notification will retry profile=${p.id} item=${it.k}`);
        continue;
      }
    }
  }
  p._left = false;
  if (!onlyChat) {
    for (const candidate of q) {
      if (!await env.BOT_KV.get(`pqn:${p.id}:${candidate.k}`)) {
        p._left = true;
        break;
      }
    }
  }
  return n;
}
__name(notifyPending, "notifyPending");
async function getState(env, id) {
  let st = null;
  try {
    st = JSON.parse(await env.BOT_KV.get("st:" + id));
  } catch {
  }
  if (!st || typeof st !== "object") st = {};
  return {
    ip: Array.isArray(st.ip) ? st.ip : [],
    fi: Array.isArray(st.fi) ? st.fi : null,
    it: st.it && typeof st.it === "object" ? st.it : {},
    lk: Array.isArray(st.lk) ? st.lk : [],
    tt: Array.isArray(st.tt) ? st.tt : [],
    dc: st.dc && typeof st.dc === "object" ? { d: String(st.dc.d || ""), n: Number(st.dc.n) || 0 } : { d: "", n: 0 },
    ob: Array.isArray(st.ob) ? st.ob : [],
    // صف انتشار
    la: Number(st.la) || 0,
    // زمان آخرین انتشار خودکار
    np: st.np ? 1 : 0,
    // هنوز خبر تاییدیِ اعلام‌نشده داریم
    sx: st.sx && typeof st.sx === "object" ? st.sx : {}
    // آمار روزانه
  };
}
__name(getState, "getState");
async function putState(env, id, st) {
  const keys = Object.keys(st.it);
  if (keys.length > STATE_KEEP) for (const k of keys.slice(0, keys.length - STATE_KEEP)) delete st.it[k];
  if (st.lk.length > LINK_KEEP) st.lk = st.lk.slice(-LINK_KEEP);
  if (st.tt.length > TITLE_KEEP) st.tt = st.tt.slice(-TITLE_KEEP);
  const sx = st.sx || {}, days = Object.keys(sx).sort();
  if (days.length > STATS_DAYS) for (const d of days.slice(0, days.length - STATS_DAYS)) delete sx[d];
  await env.BOT_KV.put("st:" + id, JSON.stringify({ ip: st.ip, fi: st.fi || [], it: st.it, lk: st.lk, tt: st.tt, dc: st.dc || { d: "", n: 0 }, ob: st.ob || [], la: st.la || 0, np: st.np || 0, sx }));
}
__name(putState, "putState");
var MODE_ICON = { auto: "\u{1F7E2}", manual: "\u{1F7E1}", off: "\u26D4" };
var MODE_TEXT = { auto: "\u062E\u0648\u062F\u06A9\u0627\u0631", manual: "\u0628\u0627 \u062A\u0627\u06CC\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646", off: "\u0645\u062A\u0648\u0642\u0641" };
var MODE_ACK = { auto: "\u0631\u0648\u06CC \u062E\u0648\u062F\u06A9\u0627\u0631 \u062A\u0646\u0638\u06CC\u0645 \u0634\u062F \u2713", manual: "\u0631\u0648\u06CC \xAB\u0628\u0627 \u062A\u0627\u06CC\u06CC\u062F\xBB \u062A\u0646\u0638\u06CC\u0645 \u0634\u062F \u2713", off: "\u0645\u062A\u0648\u0642\u0641 \u0634\u062F \u2713" };
var MODE_CODE = { a: "auto", m: "manual", o: "off" };
var kbMarkup = /* @__PURE__ */ __name((kb) => kb && kb.length ? { reply_markup: { inline_keyboard: kb } } : {}, "kbMarkup");
var PROFILE_ON_TEXT = "🟢 روشن کردن پروفایل";
var PROFILE_OFF_TEXT = "⏸ خاموش کردن پروفایل";
var PROFILE_MENU_TEXT = "📋 مدیریت و امکانات";
function profilePowerMarkup(active) {
  return { reply_markup: { keyboard: [[{ text: PROFILE_ON_TEXT }], [{ text: PROFILE_OFF_TEXT }], [{ text: PROFILE_MENU_TEXT }]], resize_keyboard: true, is_persistent: true, one_time_keyboard: false } };
}
async function profileSessionActive(env, pid) {
  // A single persisted source of truth is shared by the website and Telegram bot.
  const store = await getProfiles(env);
  const profile = store.items[String(pid)];
  return !!profile && profile.enabled !== false && profile.adminSuspended !== true;
}

var controlSuperAdminIds = /* @__PURE__ */ __name((env) => [...new Set(String(env.ADMIN_TG_IDS || env.CONTROL_SUPERADMIN_TG_IDS || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))], "controlSuperAdminIds");
async function controlProfileScope(env, userId) {
  const uid = String(userId || "");
  if (controlSuperAdminIds(env).includes(uid)) return null;
  if (env.CONTROL_PROFILE_ID) {
    const pid = String(env.CONTROL_PROFILE_ID), profile = (await getProfiles(env)).items[pid];
    const isOwner = String(env.CONTROL_OWNER_ID || "") === uid;
    const isProfileManager = (profile?.controlUsers || []).includes(uid);
    return isOwner || isProfileManager ? [pid] : [];
  }
  const store = await getProfiles(env);
  const hasBindings = store.order.some((id) => (store.items[id]?.controlUsers || []).length);
  if (!hasBindings) return null;
  return store.order.filter((id) => (store.items[id]?.controlUsers || []).includes(uid));
}
__name(controlProfileScope, "controlProfileScope");
async function canControlProfile(env, userId, pid) {
  const scope = await controlProfileScope(env, userId);
  return scope === null || scope.includes(String(pid));
}
__name(canControlProfile, "canControlProfile");
async function scopedProfiles(env, userId) {
  const store = await getProfiles(env), scope = await controlProfileScope(env, userId);
  return store.order.map((id) => store.items[id]).filter((p) => p && (scope === null || scope.includes(p.id)));
}
__name(scopedProfiles, "scopedProfiles");
async function canUseGlobalControl(env, userId) {
  return await controlProfileScope(env, userId) === null;
}
__name(canUseGlobalControl, "canUseGlobalControl");
var fidOf = /* @__PURE__ */ __name(async (u) => (await sha256(u)).slice(0, 10), "fidOf");
function siteLabel(p, u) {
  const n = String((p.feedNames || {})[u] || "").trim() || String(p.site || "").trim();
  if (n) return n;
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "\u0633\u0627\u06CC\u062A";
  }
}
__name(siteLabel, "siteLabel");
function feedMode(p, u) {
  return (p.off || []).includes(u) ? "off" : (p.manual || []).includes(u) ? "manual" : "auto";
}
__name(feedMode, "feedMode");
function feedLabel(u) {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "")).slice(0, 40);
  } catch {
    return String(u).slice(0, 40);
  }
}
__name(feedLabel, "feedLabel");
async function resumeFeeds(env, pid, urls) {
  const st = await getState(env, pid);
  if (!Array.isArray(st.fi)) return;
  const fids = await Promise.all(urls.map(fidOf));
  st.fi = st.fi.filter((f) => !fids.includes(f));
  await putState(env, pid, st);
}
__name(resumeFeeds, "resumeFeeds");
async function setFeedMode(env, pid, fid, mode) {
  const store = await getProfiles(env);
  const p = store.items[pid];
  if (!p) throw new Error("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
  let url = "";
  for (const u of p.feeds) if (await fidOf(u) === fid) {
    url = u;
    break;
  }
  if (!url) throw new Error("\u0627\u06CC\u0646 RSS \u062F\u06CC\u06AF\u0631 \u062F\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u06CC\u0633\u062A.");
  const was = feedMode(p, url);
  if (was === mode) return { changed: false };
  p.manual = (p.manual || []).filter((u) => u !== url);
  p.off = (p.off || []).filter((u) => u !== url);
  if (mode === "manual") p.manual.push(url);
  if (mode === "off") p.off.push(url);
  await putProfiles(env, store);
  if (was === "off") await resumeFeeds(env, p.id, [url]);
  return { changed: true };
}
__name(setFeedMode, "setFeedMode");
async function ctlProfilesView(env, userId) {
  const store = await getProfiles(env);
  const list = await scopedProfiles(env, userId);
  const infos = await Promise.all(list.map(async (p) => {
    const [q, st] = await Promise.all([getQueue(env, p.id), getState(env, p.id)]);
    const lim = subDaily(p, await getPlans(env)), used = usedToday(st), days = subRemainingDays(p);
    return { pending: q.length, quota: lim ? `${used}/${lim}` : "\u221E", days: days === null ? "\u221E" : `${days}\u0631\u0648\u0632` };
  }));
  const kb = list.map((p, i) => [{ text: `${p.adminSuspended === true ? "\u{1F512}" : subExpired(p) ? "\u26D4" : p.enabled === false ? "\u23F8" : "\u{1F4F0}"} ${cut(p.name, 20)} | ${infos[i].quota} | ${infos[i].days}` + (infos[i].pending ? ` | ${infos[i].pending} \u0627\u0646\u062A\u0638\u0627\u0631` : ""), callback_data: "p:" + p.id }]);
  const globalAccess = await canUseGlobalControl(env, userId);
  if (globalAccess) {
    kb.push([{ text: "\u{1F4CA} \u0622\u0645\u0627\u0631 \u0648 \u06AF\u0632\u0627\u0631\u0634 \u06A9\u0644\u06CC", callback_data: "ov" }, { text: "\u{1F9FE} \u062A\u0646\u0638\u06CC\u0645 \u067E\u0644\u0646\u200C\u0647\u0627", callback_data: "pl" }]);
  }
  kb.push([{ text: "\u270D\uFE0F \u0627\u0631\u0633\u0627\u0644 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC (\u0645\u062A\u0646\u060C \u0639\u06A9\u0633 \u06CC\u0627 \u0648\u06CC\u062F\u06CC\u0648)", callback_data: "md" }]);
  const totalPending = infos.reduce((sum, info) => sum + (Number(info.pending) || 0), 0);
  const scope = await controlProfileScope(env, userId);
  const intro = scope !== null && !list.length
    ? "هنوز هیچ پروفایلی به حساب تلگرام شما اختصاص داده نشده است. برای فعال‌شدن دسترسی، با مدیر سامانه تماس بگیرید."
    : scope !== null
      ? "از این ربات برای مدیریت پروفایل اختصاص‌یافته و بررسی خبرهای در انتظار انتشار استفاده کنید."
      : "برای مدیریت پروفایل‌ها، بررسی خبرها یا مشاهده گزارش‌ها، گزینه موردنظر را انتخاب کنید.";
  const accessNote = scope !== null && list.length
    ? "\nدسترسی شما فقط به پروفایل اختصاص‌یافته محدود است."
    : "";
  return { text: `<b>مرکز مدیریت ربات انتشار</b>
پروفایل در دسترس: ${list.length} | خبر در انتظار بررسی: ${totalPending}

${intro}${accessNote}`, kb };
}
__name(ctlProfilesView, "ctlProfilesView");
async function outboxDestinationStats(env, p) {
  const st = await getState(env, p.id), platforms = await activePlatforms(env, p);
  const counts = {};
  for (const x of platforms) counts[x.id] = 0;
  for (const item of st.ob) {
    for (const x of platforms) {
      if (!(item.d || []).includes(x.id) && Number((item.f || {})[x.id] || 0) < MAX_FAILS) counts[x.id]++;
    }
  }
  return { st, platforms, counts };
}
__name(outboxDestinationStats, "outboxDestinationStats");
async function clearOutbox(env, p, platformId = "") {
  const st = await getState(env, p.id), before = st.ob.length;
  if (!platformId) {
    for (const item of st.ob) await purgeOutboxRecord(st, item);
    st.ob = [];
  } else {
    const platforms = await activePlatforms(env, p);
    if (!platforms.some((x) => x.id === platformId)) throw new Error("\u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u062F\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0641\u0639\u0627\u0644 \u0646\u06CC\u0633\u062A.");
    const kept = [];
    for (const item of st.ob) {
      item.d = (item.d || []).filter((x) => x !== platformId);
      if (item.f) delete item.f[platformId];
      const left = platforms.filter((x) => x.id !== platformId && !(item.d || []).includes(x.id) && Number((item.f || {})[x.id] || 0) < MAX_FAILS);
      if (!left.length) await purgeOutboxRecord(st, item);
      else kept.push(item);
    }
    st.ob = kept;
  }
  await putState(env, p.id, st);
  return before - st.ob.length;
}
__name(clearOutbox, "clearOutbox");
async function ctlOutboxView(env, pid) {
  const p = (await getProfiles(env)).items[pid];
  if (!p) return { text: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.", kb: [[{ text: "\u2B05\uFE0F \u0628\u0627\u0632\u06AF\u0634\u062A", callback_data: "h" }]] };
  const { st, platforms, counts } = await outboxDestinationStats(env, p);
  const kb = [];
  for (const x of platforms) kb.push([{ text: `\u{1F5D1} ${LABELS[x.id]} \u2014 ${counts[x.id] || 0} \u062E\u0628\u0631`, callback_data: `od:${pid}:${x.id}` }]);
  if (st.ob.length) kb.unshift([{ text: `\u{1F9F9} \u062D\u0630\u0641 \u0647\u0645\u0647 \u062E\u0628\u0631\u0647\u0627\u06CC \u0635\u0641 (${st.ob.length})`, callback_data: `oa:${pid}` }]);
  kb.push([{ text: "\u{1F504} \u062A\u0627\u0632\u0647\u200C\u0633\u0627\u0632\u06CC", callback_data: `oq:${pid}` }, { text: "\u2B05\uFE0F \u0628\u0627\u0632\u06AF\u0634\u062A \u0628\u0647 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", callback_data: `p:${pid}` }]);
  const lines = platforms.map((x) => `${LABELS[x.id]}: ${counts[x.id] || 0} \u062E\u0628\u0631 \u0642\u0627\u0628\u0644 \u0627\u0631\u0633\u0627\u0644`);
  return { text: `<b>\u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 \u2014 ${esc(p.name)}</b>
\u062A\u0639\u062F\u0627\u062F \u062E\u0628\u0631\u0647\u0627\u06CC \u0635\u0641: ${st.ob.length}

${lines.join("\n") || "\u0647\u06CC\u0686 \u0645\u0642\u0635\u062F \u0641\u0639\u0627\u0644\u06CC \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A."}

\u062D\u0630\u0641 \u0647\u0631 \u0645\u0642\u0635\u062F \u0641\u0642\u0637 \u0647\u0645\u0627\u0646 \u0645\u0642\u0635\u062F \u0631\u0627 \u0627\u0632 \u062E\u0628\u0631\u0647\u0627\u06CC \u0635\u0641 \u06A9\u0646\u0627\u0631 \u0645\u06CC\u200C\u06AF\u0630\u0627\u0631\u062F\u061B \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u062F\u06CC\u06AF\u0631 \u062D\u0641\u0638 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F.`, kb };
}
__name(ctlOutboxView, "ctlOutboxView");


async function ctlFeedsView(env, pid) {
  const store = await getProfiles(env);
  const p = store.items[pid];
  if (!p) return { text: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.", kb: [[{ text: "\u2B05\uFE0F \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  const pending = (await getQueue(env, p.id)).length;
  const lines = [], kb = [];
  for (let i = 0; i < p.feeds.length; i++) {
    const u = p.feeds[i], m = feedMode(p, u), fid = await fidOf(u);
    lines.push(`${i + 1}. ${MODE_ICON[m]} ${esc(feedLabel(u))} \u2014 ${MODE_TEXT[m]}`);
    kb.push([{ text: String(i + 1), callback_data: "n" }, ...["auto", "manual", "off"].map((k) => ({ text: (m === k ? "\u2713 " : "") + MODE_ICON[k], callback_data: `m:${p.id}:${fid}:${k[0]}` })), { text: "\u{1F5D1} حذف", callback_data: `fdel:${p.id}:${fid}` }]);
  }
  kb.push([{ text: "\u2795 افزودن منبع RSS", callback_data: `fadd:${p.id}` }]);
  if (pending) {
    kb.push([{ text: `\u{1F4E5} \u0646\u0645\u0627\u06CC\u0634 \u062A\u06CC\u062A\u0631 \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 (${pending})`, callback_data: "q:" + p.id }]);
    kb.push([{ text: `\u{1F5D1} \u062D\u0630\u0641 \u0647\u0645\u0647 \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 (${pending})`, callback_data: "pqa:" + p.id }]);
  }
  kb.push([{ text: "\u{1F4E1} \u0645\u062F\u06CC\u0631\u06CC\u062A \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627", callback_data: "ch:" + p.id }, { text: "\u{1F4CA} \u0622\u0645\u0627\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", callback_data: "st:" + p.id }]);
  kb.push([{ text: `\u{1F4E6} \u0645\u062F\u06CC\u0631\u06CC\u062A \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 (${(await getState(env, p.id)).ob.length})`, callback_data: "oq:" + p.id }]);
  kb.push([{ text: p.adminSuspended === true ? "\u{1F512} تعلیق‌شده توسط مدیر" : p.enabled === false ? "\u25B6\uFE0F \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644" : "\u23F8 \u062A\u0648\u0642\u0641 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", callback_data: "pt:" + p.id }, { text: "\u{1F680} \u0627\u062C\u0631\u0627\u06CC \u0647\u0645\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", callback_data: "run:" + p.id }]);
  kb.push([{ text: "\u{1F504} \u062A\u0627\u0632\u0647\u200C\u0633\u0627\u0632\u06CC", callback_data: "p:" + p.id }, { text: "\u2B05\uFE0F \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]);
  const plans2 = await getPlans(env), st = await getState(env, p.id), lim = subDaily(p, plans2), used = usedToday(st);
  const remaining = subRemainingDays(p);
  const subLine = subExpired(p) ? "\u26D4 \u0627\u0634\u062A\u0631\u0627\u06A9 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647" : remaining === null ? "\u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9: \u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627" : `\u0645\u062F\u062A \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647: ${remaining} \u0631\u0648\u0632`;
  const quotaLine = lim ? `\u0633\u0647\u0645\u06CC\u0647 \u0627\u0645\u0631\u0648\u0632: ${used} \u0627\u0632 ${lim} \u062E\u0628\u0631 | \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647: ${Math.max(0, lim - used)} \u062E\u0628\u0631` : "\u0633\u0647\u0645\u06CC\u0647 \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0648\u0632\u0627\u0646\u0647: \u0646\u0627\u0645\u062D\u062F\u0648\u062F";
  const text = `<b>${esc(p.name)}</b>${p.adminSuspended === true ? " (\u{1F512} تعلیق توسط مدیر)" : p.enabled === false ? " (\u063A\u06CC\u0631\u0641\u0639\u0627\u0644)" : ""}
${subLine}
${quotaLine}

${lines.join("\n") || "\u0647\u0646\u0648\u0632 RSS \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A."}

\u{1F7E2} \u062E\u0648\u062F\u06A9\u0627\u0631 | \u{1F7E1} \u0628\u0627 \u062A\u0627\u06CC\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646 | \u26D4 \u0645\u062A\u0648\u0642\u0641` + (subExpired(p) ? "\n\n\u26D4 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u062A\u0648\u0642\u0641 \u0627\u0633\u062A." : "") + (pending ? `

\u{1F4E5} ${pending} \u062E\u0628\u0631 \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u062A\u0627\u06CC\u06CC\u062F.` : "");
  return { text, kb };
}
__name(ctlFeedsView, "ctlFeedsView");
async function ctlChannelsView(env, pid) {
  const store = await getProfiles(env), p = store.items[pid];
  if (!p) return { text: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.", kb: [[{ text: "\u2B05\uFE0F \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  const channels = p.sourceChannels || [], routes = p.sourceChannelRoutes || {};
  const eitaaSources = (p.sourceChannelsByPlatform || {}).eitaa || [];
  const baleSources = (p.sourceChannelsByPlatform || {}).bale || [];
  const splus = p.splus || {};
  const splusDestination = splus.chat ? esc(splus.chat) : "ثبت نشده";
  const splusStatus = splus.on && splus.tokenEnc && splus.chat ? "فعال" : "غیرفعال یا ناقص";
  const modeText = { auto: "\u{1F7E2} \u0627\u0646\u062A\u0634\u0627\u0631 \u062E\u0648\u062F\u06A9\u0627\u0631", manual: "\u{1F7E1} \u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u062A\u0627\u06CC\u06CC\u062F", off: "\u26D4 \u063A\u06CC\u0631\u0641\u0639\u0627\u0644" };
  const kb = [];
  const lines = [];
  let sourceMeta = {}; try { sourceMeta = JSON.parse(await env.BOT_KV.get(`public-src-meta:${pid}`) || "{}"); } catch {}
  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i], key = String(ch).toLowerCase(), route2 = routes[key] || routes[String(ch).replace(/^@/, "").toLowerCase()];
    const paused = p.sourceChannelPaused?.[sourcePauseIdentity("tg", ch)] === true;
    kb.push([{ text: `تلگرام ${i + 1}. ${ch}`, callback_data: "n" }, { text: paused ? "▶️ ادامه دریافت" : "⏸ توقف دریافت", callback_data: `sp:${pid}:tg:${i}` }, { text: "\u{1F5D1} حذف", callback_data: `cr:${pid}:${i}` }]);
    if (route2) kb.push([{ text: `\u{1F3AF} مقصد: ${route2.join("\u060C ")}`, callback_data: `rt:${pid}` }, { text: "\u{1F9F9} حذف مقصد", callback_data: `rd:${pid}:${i}` }]);
  }
  for (let i = 0; i < eitaaSources.length; i++) {
    const paused = p.sourceChannelPaused?.[sourcePauseIdentity("eitaa", eitaaSources[i])] === true;
    kb.push([{ text: `ایتا ${i + 1}. ${eitaaSources[i]}`, callback_data: "n" }, { text: paused ? "▶️ ادامه دریافت" : "⏸ توقف دریافت", callback_data: `sp:${pid}:eitaa:${i}` }, { text: "\u{1F5D1} حذف", callback_data: `er:${pid}:${i}` }]);
  }
  for (let i = 0; i < baleSources.length; i++) {
    const x = baleSources[i];
    const uname = balePublicUsername(x);
    const st = sourceMeta["bale:" + uname] || null;
    const state = st ? (st.ok ? ` | آخرین بررسی: ${new Date(st.at).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran" })} | پست تازه: ${Number(st.received) || 0}` : ` | خطا: ${esc(st.error || "نامشخص")}`) : " | هنوز بررسی اولیه انجام نشده";
    lines.push(`${i + 1}. [بله] ${esc(x)}${state}`);
    const paused = p.sourceChannelPaused?.[sourcePauseIdentity("bale", x)] === true;
    kb.push([{ text: `بله ${i + 1}. ${cut(x, 28)}`, callback_data: "n" }, { text: paused ? "▶️ ادامه دریافت" : "⏸ توقف دریافت", callback_data: `sp:${pid}:bale:${i}` }, { text: "🗑 حذف", callback_data: `bl:${pid}:${i}` }]);
  }
  kb.push([{ text: "➕ افزودن کانال تلگرام", callback_data: `ca:${pid}` }, { text: "➕ افزودن کانال ایتا", callback_data: `ea:${pid}` }]);
  kb.push([{ text: "➕ افزودن کانال بله", callback_data: `ba:${pid}` }]);
  kb.push([{ text: "\u{1F3AF} تنظیم مقصدهای اختصاصی تلگرام", callback_data: `rt:${pid}` }]);
  kb.push([{ text: (p.sourceChannelMode === "auto" ? "\u2713 " : "") + "\u{1F7E2} \u0627\u0646\u062A\u0634\u0627\u0631 \u062E\u0648\u062F\u06A9\u0627\u0631", callback_data: `cm:${pid}:a` }, { text: (p.sourceChannelMode === "manual" ? "\u2713 " : "") + "\u{1F7E1} \u062A\u0627\u06CC\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646", callback_data: `cm:${pid}:m` }, { text: (p.sourceChannelMode === "off" ? "\u2713 " : "") + "\u26D4 \u062A\u0648\u0642\u0641", callback_data: `cm:${pid}:o` }]);
  kb.push([{ text: "\u2B05\uFE0F \u0628\u0627\u0632\u06AF\u0634\u062A \u0628\u0647 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", callback_data: "p:" + pid }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]);
  for (let i = 0; i < channels.length; i++) {
    const x = channels[i], route2 = routes[String(x).toLowerCase()] || routes[String(x).replace(/^@/, "").toLowerCase()];
    const uname = publicUsername(x), st = uname ? sourceMeta["tg:" + uname] || null : null;
    const state = st ? st.ok ? ` | \u0622\u062E\u0631\u06CC\u0646 \u0628\u0631\u0631\u0633\u06CC: ${new Date(st.at).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran" })} | \u067E\u0633\u062A \u062A\u0627\u0632\u0647: ${Number(st.received) || 0}${Number(st.skippedVideos) ? ` | \u0648\u06CC\u062F\u06CC\u0648\u06CC \u0628\u062F\u0648\u0646 \u0644\u06CC\u0646\u06A9 \u0645\u0633\u062A\u0642\u06CC\u0645: ${Number(st.skippedVideos)}` : ""}` : ` | \u062E\u0637\u0627: ${esc(st.error || "\u0646\u0627\u0645\u0634\u062E\u0635")}` : " | \u0647\u0646\u0648\u0632 \u0628\u0631\u0631\u0633\u06CC \u0627\u0648\u0644\u06CC\u0647 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F\u0647\u061B Cron \u06CC\u0627 \u0628\u0631\u0631\u0633\u06CC \u062F\u0633\u062A\u06CC \u0627\u062C\u0631\u0627 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A";
    lines.push(`${i + 1}. ${esc(x)}${route2 ? " \u2192 " + esc(route2.join(", ")) : ""}${state}`);
  }
  for (let i = 0; i < eitaaSources.length; i++) {
    const x = eitaaSources[i];
    const uname = String(x).replace(/^https?:\/\/(?:www\.)?eitaa\.com\/(?:s\/)?/i, "").replace(/^@/, "").split(/[/?#]/)[0].toLowerCase();
    const st = sourceMeta["eitaa:" + uname] || null;
    const state = st ? (st.ok ? ` | آخرین بررسی: ${new Date(st.at).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran" })} | پست تازه: ${Number(st.received) || 0}` : ` | خطا: ${esc(st.error || "نامشخص")}`) : " | هنوز بررسی اولیه انجام نشده";
    lines.push(`${i + 1}. [ایتا] ${esc(x)}${state}`);
  }
  kb.push([{ text: "\u{1F50E} \u0628\u0631\u0631\u0633\u06CC \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627 \u0647\u0645\u06CC\u0646 \u062D\u0627\u0644\u0627", callback_data: `cp:${pid}` }]);
  return { text: `<b>\u0645\u062F\u06CC\u0631\u06CC\u062A \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627 \u2014 ${esc(p.name)}</b>
\u062D\u0627\u0644\u062A \u06A9\u0644\u06CC: ${modeText[p.sourceChannelMode || "auto"]}

<b>مقصد سروش‌پلاس:</b> ${splusDestination} — ${splusStatus}

<b>کانال‌های تلگرام:</b> ${channels.length}/5
${lines.join("\n") || "هنوز کانال تلگرامی ثبت نشده است."}

<b>کانال‌های ایتا:</b> ${eitaaSources.length}/5
${eitaaSources.map((x,i)=>`${i+1}. ${esc(x)}`).join("\n") || "هنوز کانال ایتایی ثبت نشده است."}

<b>کانال‌های بله:</b> ${baleSources.length}/5
${baleSources.map((x,i)=>`${i+1}. ${esc(x)}`).join("\n") || "هنوز کانال بله ثبت نشده است."}

کانال‌های عمومی تلگرام، ایتا و بله با پایش زمان‌بندی‌شده بررسی می‌شوند. نیازی به ادمین‌کردن ربات نیست. در حالت انتشار خودکار، پست‌های واجد شرایط پس از دریافت مستقیماً به مقصدهای فعال و انتخاب‌شده ارسال می‌شوند؛ در حالت تأیید ادمین، ابتدا برای بررسی مدیر فرستاده می‌شوند؛ حالت توقف، انتشار خودکار را غیرفعال می‌کند. بررسی در هر اجرای Cron انجام می‌شود (پیشنهاد: هر ۱ دقیقه). محتوای ناقص و آلبوم‌های چندرسانه‌ای برای جلوگیری از انتشار ناقص متوقف می‌شوند.`, kb };
}
__name(ctlChannelsView, "ctlChannelsView");
async function ctlStatsView(env, pid) {
  const store = await getProfiles(env), p = store.items[pid];
  if (!p) return { text: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.", kb: [[{ text: "\u2B05\uFE0F \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  const st = await getState(env, pid), d = st.sx[tehranDay()] || {}, q = await getQueue(env, pid);
  let logs = [];
  try {
    logs = JSON.parse(await env.BOT_KV.get(`source-publish-log:${pid}`)) || [];
  } catch {
  }
  const recent = logs.slice(0, 5).map((x) => `${x.status === "success" ? "\u2705" : x.status === "partial" ? "\u26A0\uFE0F" : "\u274C"} ${esc(cut(x.title || "\u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644", 55))} \u2014 ${new Date(x.at || Date.now()).toLocaleTimeString("fa-IR", { timeZone: "Asia/Tehran" })}`).join("\n");
  const plans2 = await getPlans(env), lim = subDaily(p, plans2), used = usedToday(st), remaining = subRemainingDays(p), u = d.u || {};
  const subLine = subExpired(p) ? "\u26D4 \u0627\u0634\u062A\u0631\u0627\u06A9 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647" : remaining === null ? "\u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9: \u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627" : `\u0631\u0648\u0632\u0647\u0627\u06CC \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647: ${remaining}`;
  const quotaLine = lim ? `\u0633\u0647\u0645\u06CC\u0647 \u0627\u0645\u0631\u0648\u0632: ${used} \u0627\u0632 ${lim} \u062E\u0628\u0631 (${Math.max(0, lim - used)} \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647)` : "\u0633\u0647\u0645\u06CC\u0647 \u0631\u0648\u0632\u0627\u0646\u0647: \u0646\u0627\u0645\u062D\u062F\u0648\u062F";
  const text = `<b>\u06AF\u0632\u0627\u0631\u0634 ${esc(p.name)}</b>
${subLine}
${quotaLine}
\u0627\u0645\u0631\u0648\u0632 (${tehranDay()}):
\u2705 \u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u0648\u0641\u0642: ${Number(d.s) || 0}
\u{1F7E1} \u0646\u06CC\u0627\u0632\u0645\u0646\u062F \u062A\u0627\u06CC\u06CC\u062F: ${q.length}
\u{1F501} \u062A\u06A9\u0631\u0627\u0631\u06CC: ${Number(d.d) || 0}
\u274C \u062E\u0637\u0627\u06CC \u0627\u0631\u0633\u0627\u0644: ${Number(d.e) || 0}
\u26A0\uFE0F \u062E\u0637\u0627\u06CC RSS: ${Number(d.fe) || 0}
\u{1F4E5} \u062F\u0631\u06CC\u0627\u0641\u062A \u062E\u0628\u0631: ${Number(u.received) || 0}
\u{1F4F0} \u062E\u0628\u0631 \u062A\u0627\u0632\u0647 \u067E\u0631\u062F\u0627\u0632\u0634\u200C\u0634\u062F\u0647: ${Number(u.parsedNews) || 0}
\u{1F4E4} \u062A\u0644\u0627\u0634 \u0627\u0631\u0633\u0627\u0644: ${Number(u.sendAttempts) || 0}
\u2705 \u0627\u0631\u0633\u0627\u0644 \u0645\u0648\u0641\u0642 \u0645\u0642\u0635\u062F\u0647\u0627: ${Number(u.sendSuccess) || 0}
\u274C \u0627\u0631\u0633\u0627\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0645\u0642\u0635\u062F\u0647\u0627: ${Number(u.sendFailures) || 0}
\u{1F4E6} \u062D\u062C\u0645 \u0645\u062A\u0646 \u067E\u0631\u062F\u0627\u0632\u0634\u200C\u0634\u062F\u0647: ${formatBytes(Number(u.contentBytes) || 0)}
\u{1F39E} \u062D\u062C\u0645 \u0631\u0633\u0627\u0646\u0647 \u0648\u0631\u0648\u062F\u06CC: ${formatBytes(Number(u.mediaBytes) || 0)}
\u{1F4E6} \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631: ${(st.ob || []).length}

<b>\u0622\u062E\u0631\u06CC\u0646 \u067E\u0633\u062A\u200C\u0647\u0627\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627:</b>
${recent || "\u06AF\u0632\u0627\u0631\u0634\u06CC \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A."}`;
  return { text, kb: [[{ text: "\u{1F504} \u062A\u0627\u0632\u0647\u200C\u0633\u0627\u0632\u06CC", callback_data: "st:" + pid }, { text: "\u2B05\uFE0F \u0628\u0627\u0632\u06AF\u0634\u062A", callback_data: "p:" + pid }], [{ text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
}
__name(ctlStatsView, "ctlStatsView");
async function ctlOverviewView(env, userId) {
  const list = await scopedProfiles(env, userId);
  let active = 0, feeds = 0, pending = 0, published = 0, errors = 0;
  const rows = [];
  for (const p of list) {
    const st = await getState(env, p.id), q = await getQueue(env, p.id), d = st.sx[tehranDay()] || {}, lim = subDaily(p, await getPlans(env)), used = usedToday(st), left = subRemainingDays(p);
    if (p.enabled !== false && !subExpired(p)) active++;
    feeds += (p.feeds || []).filter((u) => !(p.off || []).includes(u)).length;
    pending += q.length;
    published += Number(d.s) || 0;
    errors += (Number(d.e) || 0) + (Number(d.fe) || 0);
    rows.push(`${esc(p.name)}: ${Number(d.s) || 0} \u0627\u0646\u062A\u0634\u0627\u0631 | ${q.length} \u062A\u0627\u06CC\u06CC\u062F | ${lim ? `${used}/${lim} \u062E\u0628\u0631 \u0627\u0645\u0631\u0648\u0632` : "\u0646\u0627\u0645\u062D\u062F\u0648\u062F"} | ${left === null ? "\u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627" : `${left} \u0631\u0648\u0632 \u0645\u0627\u0646\u062F\u0647`}`);
  }
  return { text: `<b>\u0622\u0645\u0627\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0642\u0627\u0628\u0644 \u062F\u0633\u062A\u0631\u0633 \u2014 \u0627\u0645\u0631\u0648\u0632</b>
\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0641\u0639\u0627\u0644: ${active} \u0627\u0632 ${list.length}
RSS \u0641\u0639\u0627\u0644: ${feeds}
\u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u0648\u0641\u0642: ${published}
\u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u062A\u0627\u06CC\u06CC\u062F: ${pending}
\u062E\u0637\u0627\u0647\u0627\u06CC \u0627\u0631\u0633\u0627\u0644 \u0648 \u062F\u0631\u06CC\u0627\u0641\u062A: ${errors}

${rows.join("\n") || "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u06CC \u062F\u0631 \u062F\u0633\u062A\u0631\u0633 \u0646\u06CC\u0633\u062A."}`, kb: [[{ text: "\u{1F504} \u062A\u0627\u0632\u0647\u200C\u0633\u0627\u0632\u06CC", callback_data: "ov" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
}
__name(ctlOverviewView, "ctlOverviewView");
async function ctlPlansView(env) {
  const p = await getPlans(env);
  return { text: `<b>\u062A\u0646\u0638\u06CC\u0645 \u067E\u0644\u0646\u200C\u0647\u0627</b>
\u062E\u0628\u0631 \u0631\u0648\u0632\u0627\u0646\u0647: \u0628\u0631\u0646\u0632\u06CC ${p.tiers.bronze} | \u0646\u0642\u0631\u0647\u200C\u0627\u06CC ${p.tiers.silver} | \u0637\u0644\u0627\u06CC\u06CC ${p.tiers.gold}
\u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9: \u06CC\u06A9\u200C\u0645\u0627\u0647\u0647 ${p.days.m1}\u060C \u0633\u0647\u200C\u0645\u0627\u0647\u0647 ${p.days.m3}\u060C \u0634\u0634\u200C\u0645\u0627\u0647\u0647 ${p.days.m6}\u060C \u06CC\u06A9\u200C\u0633\u0627\u0644\u0647 ${p.days.y1} \u0631\u0648\u0632

\u0628\u0631\u0627\u06CC \u062A\u063A\u06CC\u06CC\u0631\u060C \u062F\u06A9\u0645\u0647 \u0632\u06CC\u0631 \u0631\u0627 \u0628\u0632\u0646\u06CC\u062F \u0648 \u0627\u0639\u062F\u0627\u062F \u0631\u0627 \u0628\u0627 \u0627\u06CC\u0646 \u0642\u0627\u0644\u0628 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0628\u0641\u0631\u0633\u062A\u06CC\u062F:
<code>bronze=5 silver=10 gold=20 m1=30 m3=90 m6=180 y1=365</code>
\u0641\u0642\u0637 \u0645\u0642\u0627\u062F\u06CC\u0631\u06CC \u06A9\u0647 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u06CC\u062F \u062A\u063A\u06CC\u06CC\u0631 \u06A9\u0646\u0646\u062F \u0631\u0627 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC\u062F.`, kb: [[{ text: "\u270F\uFE0F \u0648\u06CC\u0631\u0627\u06CC\u0634 \u067E\u0644\u0646\u200C\u0647\u0627", callback_data: "pe" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
}
__name(ctlPlansView, "ctlPlansView");
async function controlWebhook(req, env, url) {
  const parts = url.pathname.split("/").filter(Boolean), pid = String(parts[1] || ""), key = String(parts[2] || "");
  if (!pid || !key) return new Response("Not found", { status: 404 });
  const store = await getProfiles(env), p = store.items[pid];
  if (!p || !p.controlBotTokenEnc || !p.controlWebhookKey || !p.controlWebhookSecret) return new Response("profile bot not configured", { status: 404 });
  if (!safeEqual(key, p.controlWebhookKey) || !safeEqual(req.headers.get("x-telegram-bot-api-secret-token") || "", p.controlWebhookSecret)) return new Response("Forbidden", { status: 403 });
  let token = "";
  try {
    token = await decryptText(p.controlBotTokenEnc, env);
  } catch {
    return new Response("bot token unavailable", { status: 503 });
  }
  const update = await readJson(req);
  const ctx = Object.assign(Object.create(Object.getPrototypeOf(env)), env, { CONTROL_BOT_TOKEN: token, CONTROL_PROFILE_ID: pid, CONTROL_OWNER_ID: await controlOwnerForProfile(env, pid), WEBHOOK_SECRET: p.controlWebhookSecret });
  try {
    await handleControl(ctx, update);
  } catch (e) {
    console.error("profile control bot:", e?.stack || e);
  }
  return new Response("ok");
}
__name(controlWebhook, "controlWebhook");
function sourceChannelMatch(p, chat, platform = "tg") {
  const id = String(chat?.id || "").trim();
  const username = String(chat?.username || "").trim().replace(/^@/, "").toLowerCase();
  const configured = platform === "tg" ? p.sourceChannels || [] : (p.sourceChannelsByPlatform || {})[platform] || [];
  return configured.map((x) => String(x).trim()).filter(Boolean).some((raw) => {
    const x = raw.toLowerCase();
    if (x === id.toLowerCase() || x.replace(/^@/, "") === id.toLowerCase()) return true;
    const normalized = platform === "tg" ? publicUsername(raw) : platform === "bale" ? balePublicUsername(raw) :
      platform === "eitaa" ? raw.replace(/^https?:\/\/(?:www\.)?(?:eitaa\.com|ble\.ir)\/(?:s\/)?/i, "").replace(/^@/, "").split(/[/?#]/)[0].toLowerCase() :
        raw.replace(/^@/, "").toLowerCase();
    return !!(username && normalized && normalized === username);
  });
}
__name(sourceChannelMatch, "sourceChannelMatch");
function rxEscape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
__name(rxEscape, "rxEscape");
// ---- Promo / source-attribution detection (fixed words, emoji-only lines, "| Link", "کانال تلگرام: @x") ----
const PROMO_INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00a0]/g;
const PROMO_DECOR = /[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0E\uFE0F\u20e3]/gu;
const PROMO_SEPARATORS = /[\s|•·\-–—:：،,.!?؟…؛;\/\\*#~=+<>«»()\[\]{}"'`^]+/u;
const PROMO_WORDS = new Set([
  "link", "links", "source", "src", "join", "subscribe", "follow", "channel", "group", "telegram", "whatsapp", "bale", "eitaa", "rubika", "instagram", "twitter",
  "لینک", "منبع", "عضویت", "عضو", "شوید", "بشوید", "بپیوندید", "کانال", "گروه", "ما", "را", "دنبال", "کنید", "تلگرام", "بله", "ایتا", "روبیکا", "واتساپ", "واتس‌اپ", "اینستاگرام", "توییتر", "ایکس", "پیج", "صفحه", "ورود"
]);
function isPromoOnlyLine(line) {
  const raw = String(line || "");
  if (!raw.trim()) return false;
  let t = raw.replace(PROMO_INVISIBLE, "").replace(PROMO_DECOR, " ");
  t = t.replace(/لینک\s+(?:خبر|کامل|مطلب|منبع|اصلی|پست)/g, "لینک");
  const tokens = t.split(PROMO_SEPARATORS).map((x) => x.trim().toLowerCase()).filter(Boolean);
  // Only emoji / punctuation / separators (e.g. "📲🇮🇷 ✊ |")
  if (!tokens.length) return true;
  // Only fixed promo words and optional @handles (e.g. "📲 | Link", "کانال تلگرام: @name")
  let hasPromo = false;
  for (const tk of tokens) {
    if (PROMO_WORDS.has(tk) || /^@[a-z0-9_.]{3,}$/i.test(tk)) { hasPromo = true; continue; }
    return false;
  }
  return hasPromo;
}
__name(isPromoOnlyLine, "isPromoOnlyLine");
function stripTrailingSourceHandle(text) {
  const lines = String(text || "").split("\n");
  let i = lines.length - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  if (i < 0) return String(text || "");
  const cleaned = lines[i].replace(/[\s|•·\-–—:：]*(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200d]\s*)*[\u200b-\u200f\u202a-\u202e\u2066-\u2069]*@[A-Za-z0-9_]{4,}[\u200b-\u200f\u202a-\u202e\u2066-\u2069]*\s*$/u, "").trimEnd();
  if (cleaned === lines[i]) return String(text || "");
  lines[i] = cleaned;
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
__name(stripTrailingSourceHandle, "stripTrailingSourceHandle");
function sourceIdentityKey(value) {
  return String(value || "").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/^@+/, "").replace(/[\s_]+/g, "").trim().toLocaleLowerCase();
}
__name(sourceIdentityKey, "sourceIdentityKey");
function isSourceIdentityOnlyText(value, sourceChat) {
  const text = String(value || "").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").trim();
  if (!text) return true;
  const candidates = [sourceChat?.title, sourceChat?.username, sourceChat?.username ? "@" + sourceChat.username : ""];
  const key = sourceIdentityKey(text);
  if (key && candidates.some((x) => key === sourceIdentityKey(x))) return true;
  // A scraped page may expose only its channel attribution as the description.
  if (/^(?:کانال(?:\s+تلگرام)?|گروه)\s*[:：-]?\s*@?[A-Za-z0-9_.-]{3,}$/iu.test(text)) {
    const handle = text.match(/@?([A-Za-z0-9_.-]{3,})$/)?.[1] || "";
    return !handle || candidates.some((x) => sourceIdentityKey(x) === sourceIdentityKey(handle));
  }
  return false;
}
__name(isSourceIdentityOnlyText, "isSourceIdentityOnlyText");
function rewriteTelegramSourceText(raw, sourceChat, destinationName, platformId) {
  const dest = String(destinationName || "").trim();
  const aliases = [sourceChat?.title, sourceChat?.username, sourceChat?.username ? "@" + sourceChat.username : ""].map((x) => String(x || "").trim()).filter((x) => x.length >= 2);
  // Telegram may wrap channel handles in bidi-isolation characters. Remove those
  // before matching source metadata so invisible wrappers cannot leave ghost lines.
  let text = String(raw || "").replace(/\r/g, "").replace(/&lrm;|&rlm;/gi, "").replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
  // Keep each 🔹 item as a separate paragraph, even when the source joined it
  // to the preceding sentence on the same line.
  text = text.replace(/[\t ]*🔹[\t ]*/gu, "\n🔹 ").replace(/\n{3,}/g, "\n\n").trim();
  // Remove source-channel promotion/subscribe calls, but do not remove ordinary news text or topical hashtags.
  const promoLine = /(?:کانال.{0,35}(?:معرفی|عضو|دنبال|دنبال‌کننده|اخبار موثق|فوری)|(?:به دوستانتان|به دوستان خود).{0,35}(?:معرفی|ارسال|بفرستید)|(?:عضو شوید|ما را دنبال کنید|برای عضویت|دعوت به عضویت|در فضای مجازی)\s*[👇⬇️📣📢🔔]*|اخبار موثق و فوری.{0,50}(?:معرفی|دوستان))/iu;
  const cleanUrl = /(?:https?:\/\/)?(?:t\.me|telegram\.me|ble\.ir|eitaa\.com|rubika\.ir)\/[A-Za-z0-9_+\-/?.=%#-]+/ig;
  const lines = text.split("\n");
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const normalized = line.trim().replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
    if (/^\[\s*video\s*\]$/i.test(normalized)) continue;
    // Drop channel-name/handle-only lines (including repeated channel labels),
    // but preserve the same words when they are part of an actual news sentence.
    if (isSourceIdentityOnlyText(normalized, sourceChat)) continue;
    if (aliases.some((a) => sourceIdentityKey(normalized) === sourceIdentityKey(a))) continue;
    if (promoLine.test(normalized)) continue;
    if (isPromoOnlyLine(line)) continue;
    // A standalone channel handle or a channel-attribution line is promotional metadata, not news.
    if (/^\s*(?:کانال(?:\s+تلگرام)?|گروه\s+واتساپ|کانال\s+واتساپ)\s*[:：]/iu.test(normalized)) continue;
    if (/^\s*@{1,2}[a-z0-9_]{4,}\s*$/i.test(normalized)) continue;
    if (/^\s*(?:منبع|source|channel)\s*[:：\-]/i.test(normalized)) continue;
    // Remove explicit source-channel URLs anywhere in the caption; leave unrelated article URLs intact.
    for (const a of aliases) {
      const bare = a.replace(/^@/, "");
      if (bare) line = line.replace(new RegExp("(?:https?:\\/\\/)?t\\.me\\/" + rxEscape(bare) + "(?:\\/\\S*)?", "ig"), "");
    }
    line = line.replace(cleanUrl, (url) => {
      const u = url.toLowerCase();
      return /(?:t\.me|telegram\.me)\/(?:khozkhabar|akhbartehran|iribnews1405)(?:\/|$)/i.test(u) ? "" : url;
    });
    // Remove channel handles attached to obvious promotional footer text.
    if (/(?:معرفی|عضو شوید|دنبال کنید|دوستانتان|کانال تلگرام)/iu.test(line) && /@[A-Za-z0-9_]{4,}/.test(line)) continue;
    kept.push(line);
  }
  text = kept.join("\n");
  // Remove only a source handle appended at the end of a line. Do not erase
  // channel-name words that may legitimately appear inside the news itself.
  const aliasHandles = [...new Set([sourceChat?.username, ...aliases.filter((x) => /^@/.test(x))]
    .map((x) => String(x || "").replace(/^@+/, "").trim()).filter((x) => /^[A-Za-z0-9_]{4,}$/.test(x)))];
  if (aliasHandles.length) {
    const suffixRx = new RegExp("[\\t ]+@?(?:" + aliasHandles.map(rxEscape).join("|") + ")[\\t ]*$", "giu");
    text = text.split("\n").map((line) => line.replace(suffixRx, "").trimEnd()).join("\n");
  }
  text = text.replace(/\b@@+/g, "@").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  text = stripTrailingSourceHandle(text);
  if (dest) {
    const shown = `\u2066${dest.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u200b\u200c\u200d]/g, "").trim()}\u2069`;
    text = text + (text ? "\n\n" : "") + shown;
  }
  return text;
}
__name(rewriteTelegramSourceText, "rewriteTelegramSourceText");
function sourceRouteFor(p, chat, platform = "tg") {
  const routes = p.sourceChannelRoutes && typeof p.sourceChannelRoutes === "object" ? p.sourceChannelRoutes : {};
  const id = String(chat?.id || "");
  const uname = String(chat?.username || "").trim().toLowerCase();
  const keys = [id, uname ? "@" + uname : ""].filter(Boolean);
  for (const key of keys) {
    const scoped = routes[platform + ":" + key];
    const legacy = platform === "tg" ? routes[key] : undefined;
    const configured = Array.isArray(scoped) ? scoped : Array.isArray(legacy) ? legacy : null;
    if (configured !== null) {
      // An empty/unselected route means use every active destination in this profile.
      // A non-empty route is an explicit per-source restriction.
      const selected = [...new Set(configured.map((x) => String(x).toLowerCase()).filter((x) => PLATS.includes(x)))];
      return selected.length ? selected : null;
    }
  }
  // No per-source route: publish to all active destinations configured for this profile.
  return null;
}
__name(sourceRouteFor, "sourceRouteFor");
async function saveSourcePublishLog(env, p, entry) {
  const key = `source-publish-log:${p.id}`;
  let rows = [];
  try {
    rows = JSON.parse(await env.BOT_KV.get(key)) || [];
  } catch {
  }
  rows.unshift(entry);
  await env.BOT_KV.put(key, JSON.stringify(rows.slice(0, 200)));
}
__name(saveSourcePublishLog, "saveSourcePublishLog");
function isSourceVideoPost(post) {
  if (!post || typeof post !== "object") return false;
  if (post.video || post.animation || post.video_note || post.publicVideoUrl || post.isSourceVideo) return true;
  const mime = String(post.document?.mime_type || post.document?.mimeType || "").toLowerCase();
  return mime.startsWith("video/");
}
__name(isSourceVideoPost, "isSourceVideoPost");
async function receiveSourceChannelPost(env, post, assertLock = () => {}, onlyProfile = "") {
  const chat = post?.chat || {};
  const sourcePlatform = String(post?.sourcePlatform || "tg");
  const sourceLabelPlatform = { tg: "\u062A\u0644\u06AF\u0631\u0627\u0645", bale: "\u0628\u0644\u0647", eitaa: "\u0627\u06CC\u062A\u0627", rubika: "\u0631\u0648\u0628\u06CC\u06A9\u0627", wa: "\u0648\u0627\u062A\u0633\u0627\u067E" }[sourcePlatform] || sourcePlatform;
  const store = await getProfiles(env);
  const matches = [];
  for (const id of store.order) {
    if (onlyProfile && String(id) !== String(onlyProfile)) continue;
    const p = store.items[id];
    if (!p || (env.CONTROL_PROFILE_ID && String(p.id) !== String(env.CONTROL_PROFILE_ID)) || p.enabled === false || subExpired(p) || p.sourceChannelMode === "off") continue;
    if (!await profileSessionActive(env, p.id)) continue;
    if (sourceChannelMatch(p, chat, sourcePlatform)) matches.push(p);
  }
  if (!matches.length) return;
  // Empty captions stay empty; media-only source posts are valid.
  const rawCandidate = String(post.text || post.caption || "").replace(/\r/g, "").trim();
  // Some public-page metadata returns the channel name as if it were a post caption.
  // Treat that as an empty caption so a media-only post never republishes the channel name.
  const raw = isSourceIdentityOnlyText(rawCandidate, chat) ? "" : rawCandidate;
  const photos = Array.isArray(post.photo) ? post.photo : [];
  const documentMime = String(post.document?.mime_type || post.document?.mimeType || "").toLowerCase();
  const photo = photos.length ? photos[photos.length - 1].file_id : /^image\//i.test(documentMime) ? String(post.document?.file_id || "") : "";
  const docIsVideo = /^video\//i.test(documentMime);
  const video = post.video?.file_id || (docIsVideo ? post.document?.file_id : "") || "";
  const document = post.document?.file_id && !docIsVideo && !/^image\//i.test(documentMime) ? String(post.document.file_id) : "";
  const animation = post.animation?.file_id || "";
  const publicMedia = Array.isArray(post.publicMedia) ? post.publicMedia.slice(0, 10).map((m) => ({
    type: ["video", "document"].includes(String(m?.type)) ? String(m.type) : "photo",
    url: String(m?.url || ""), name: String(m?.name || ""),
    mimeType: String(m?.mimeType || m?.mime_type || "")
  })).filter((m) => /^https?:\/\//i.test(m.url)) : [];
  const actualPublicPhoto = publicMedia.find((m) => m.type === "photo");
  const publicImageUrl = photo ? String(post.publicImageUrl || "") : (actualPublicPhoto?.url || "");
  const publicVideoUrl = String(post.publicVideoUrl || "");
  const sourceVideo = isSourceVideoPost(post);
  const hasPublicMedia = Array.isArray(post.publicMedia) && post.publicMedia.some((m) => /^https?:\/\//i.test(String(m?.url || "")));
  const hasAnyMedia = !!(photo || video || animation || publicImageUrl || publicVideoUrl || sourceVideo || hasPublicMedia || post.document?.file_id);
  if (!raw && !hasAnyMedia) return;
  const destName = /* @__PURE__ */ __name((p) => String(p.tg?.sig || p.site || p.name || "").trim(), "destName");
  const sourceName = String(chat.title || (chat.username ? "@" + chat.username : chat.id));
  // Do not invent a title or caption for a media-only post.
  const title = cut((raw.split("\n")[0] || "").replace(/^#+\s*/, "").trim(), 250);
  let photoPath = "", videoPath = "", animationPath = "", documentPath = "";
  const sourceTok = env.CONTROL_BOT_TOKEN || await controlTokenForProfile(env, matches[0]);
  const sourceBotTokenEnc = sourcePlatform === "tg" && sourceTok ? await encryptText(sourceTok, env) : "";
  if (sourcePlatform === "tg" && sourceTok) {
    if (photo) {
      try {
        const f = await telegram(sourceTok, "getFile", { file_id: photo }, false);
        photoPath = String(f.file_path || "");
      } catch (e) {
        console.error("source photo getFile:", e?.message || e);
      }
    }
    if (video) {
      try {
        const f = await telegram(sourceTok, "getFile", { file_id: video }, false);
        videoPath = String(f.file_path || "");
      } catch (e) {
        console.error("source video getFile:", e?.message || e);
      }
    }
    if (animation) {
      try {
        const f = await telegram(sourceTok, "getFile", { file_id: animation }, false);
        animationPath = String(f.file_path || "");
      } catch (e) {
        console.error("source animation getFile:", e?.message || e);
      }
    }
    if (document) {
      try {
        const f = await telegram(sourceTok, "getFile", { file_id: document }, false);
        documentPath = String(f.file_path || "");
      } catch (e) {
        console.error("source document getFile:", e?.message || e);
      }
    }
  }
  const sourceIdentity = String(chat.username || chat.id || "").toLowerCase();
  const unique = sourcePlatform + "src:" + sourceIdentity + ":" + (post.message_id || post.update_id || post.id || Date.now());
  for (const p of matches) {
    assertLock();
    const sourceMessageId = String(post.message_id || post.update_id || post.id || unique);
    const seenKey = `src-seen:${p.id}:${sourcePlatform}:${sourceIdentity}:${sourceMessageId}`;
    const claimToken = "processing:" + randomHex(12);
    // Atomically claim each source post across webhooks, polling and Worker isolates.
    if (!await env.BOT_KV.putIfAbsent(seenKey, claimToken, { expirationTtl: 900 })) continue;
    try {
    const full = (raw ? rewriteTelegramSourceText(raw, chat, "", "") : "").slice(0, FULL_MAX);
    const item = {
      k: "t" + (await sha256(unique + ":" + p.id)).slice(0, 16),
      title: cut(full.split("\n")[0] || title, 250),
      link: post.link || (sourcePlatform === "tg" ? chat.username ? `https://t.me/${chat.username}/${post.message_id}` : `https://t.me/c/${String(chat.id).replace(/^-100/, "")}/${post.message_id}` : ""),
      summary: cut(full, 1e3),
      full,
      sourceOriginalText: raw || full,
      sourceChatTitle: String(chat.title || ""),
      sourceChatUsername: String(chat.username || ""),
      fm: 1,
      sl: 0,
      sn: destName(p),
      image: photo ? publicImageUrl : (actualPublicPhoto?.url || ""),
      tgFileId: photo,
      tgFilePath: photoPath,
      sourceBotTokenEnc,
      tgVideoFileId: video,
      tgVideoFilePath: videoPath,
      tgAnimationFileId: animation,
      tgAnimationFilePath: animationPath,
      isSourceVideo: sourceVideo ? 1 : 0,
      isSourceAnimation: animation ? 1 : 0,
      publicVideoUrl,
      sourceMedia: publicMedia,
      sourceDocumentUrl: publicMedia.find((m) => m.type === "document")?.url || "",
      sourceDocumentName: publicMedia.find((m) => m.type === "document")?.name || "",
      sourceDocumentMime: publicMedia.find((m) => m.type === "document")?.mimeType || "",
      sourceMediaCount: Number(post.sourceMediaCount || (Array.isArray(post.publicMedia) ? post.publicMedia.length : 0)),
      sourceVideoSize: Number(post.video?.file_size || post.document?.file_size || 0),
      sourceChannel: sourceName,
      sourcePlatform,
      sourcePlatformLabel: sourceLabelPlatform,
      sourceChannelId: String(chat.id),
      sourceMessageId,
      at: Date.now(),
      n: 0,
      isTelegramSource: 1,
      sourceMediaUnavailable: !!post.sourceMediaUnavailable,
      sourceMediaIssue: String(post.sourceMediaIssue || "")
    };
    if (raw && env.GROQ_API_KEY) { try { item.translatedText = await translateSourceToPersian(env, raw); } catch(e) { item.translationError = String(e?.message || e).slice(0,220); console.error("source translation:",e?.message||e); } }
    const sourceMediaSize = Number(post.video?.file_size || post.document?.file_size || photos[photos.length - 1]?.file_size || 0);
    const initialState = await getState(env, p.id), initialDay = statDay(initialState);
    initialDay.u.received++;
    initialDay.u.contentBytes += new TextEncoder().encode(full).length;
    initialDay.u.mediaBytes += sourceMediaSize;
    await putState(env, p.id, initialState);
    const allowed = sourceRouteFor(p, chat, sourcePlatform);
    if (allowed) item.targetPlatforms = allowed;
    if (p.sourceChannelMode === "auto") {
      const qc = await quotaCheck(env, p);
      const platforms = qc.ok ? (await activePlatforms(env, p)).filter((x) => !allowed || allowed.includes(x.id)) : [];
      const errs = [], okIds = [], okLabels = [], outcomes = [], unknownIds = [];
      const sourceDeliveryHash = (await sha256(`${sourcePlatform}:${sourceIdentity}:${sourceMessageId}`)).slice(0, 24);
      if (qc.ok && allowed && !platforms.length) errs.push("\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u0647\u06CC\u0686 \u0645\u0642\u0635\u062F \u0641\u0639\u0627\u0644\u06CC \u0627\u0632 \u0641\u0647\u0631\u0633\u062A \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647 \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
      if (platforms.length) {
        item.fullMode = true;
        item.showLink = false;
        item.siteName = "";
        for (const x of platforms) {
          assertLock();
          const deliveryKey = `src-pub:${p.id}:${sourceDeliveryHash}:${x.id}`;
          const prior = await env.BOT_KV.get(deliveryKey);
          if (prior === "sent") {
            okIds.push(x.id); okLabels.push(x.label);
            outcomes.push({ id: x.id, label: x.label, ok: true, recovered: true });
            continue;
          }
          if (prior && prior.startsWith("sending:")) {
            unknownIds.push(x.id);
            const message = "نتیجه تلاش قبلی نامشخص است؛ برای جلوگیری از انتشار تکراری، ارسال خودکار تکرار نشد. مقصد را بررسی کنید.";
            errs.push(`${x.label}: ${message}`);
            outcomes.push({ id: x.id, label: x.label, ok: false, uncertain: true, error: message });
            continue;
          }
          const attemptToken = randomHex(12), sendingValue = `sending:${attemptToken}`;
          if (!await env.BOT_KV.putIfAbsent(deliveryKey, sendingValue, { expirationTtl: DLQ_TTL_SECONDS })) {
            const current = await env.BOT_KV.get(deliveryKey);
            if (current === "sent") {
              okIds.push(x.id); okLabels.push(x.label);
              outcomes.push({ id: x.id, label: x.label, ok: true, recovered: true });
            } else {
              unknownIds.push(x.id);
              const message = "نتیجه تلاش قبلی نامشخص است؛ ارسال خودکار تکرار نشد و بررسی مقصد لازم است.";
              errs.push(`${x.label}: ${message}`);
              outcomes.push({ id: x.id, label: x.label, ok: false, uncertain: true, error: message });
            }
            continue;
          }
          try {
            await x.send(item);
          } catch (e) {
            const ambiguous = isAmbiguousDeliveryError(e);
            if (ambiguous) unknownIds.push(x.id);
            else await env.BOT_KV.deleteIfValue(deliveryKey, sendingValue).catch(() => {});
            const message = String(e?.message || e).slice(0, 500);
            errs.push(`${x.label}: ${message}`);
            outcomes.push({ id: x.id, label: x.label, ok: false, uncertain: ambiguous, error: message });
            continue;
          }
          try {
            await env.BOT_KV.put(deliveryKey, "sent", { expirationTtl: DLQ_TTL_SECONDS });
          } catch (persistError) {
            // The remote API accepted the send, but its durable success marker
            // could not be written. Keep the "sending" claim to prevent a duplicate.
            unknownIds.push(x.id);
            const message = `ارسال انجام شد اما ثبت نتیجه در D1 ناموفق بود: ${String(persistError?.message || persistError).slice(0, 300)}`;
            errs.push(`${x.label}: ${message}`);
            outcomes.push({ id: x.id, label: x.label, ok: false, uncertain: true, error: message });
            continue;
          }
          assertLock();
          okIds.push(x.id);
          okLabels.push(x.label);
          outcomes.push({ id: x.id, label: x.label, ok: true });
        }
      }
      const usageKey = `src-usage:${p.id}:${sourceDeliveryHash}`;
      if (await env.BOT_KV.putIfAbsent(usageKey, "counting", { expirationTtl: DLQ_TTL_SECONDS })) {
        // Claim first so a replay after an interrupted write cannot double-count quota.
        // A crash in this tiny window can under-count, but will never over-count or republish.
        await addProfileUsage(env, p.id, { sendAttempts: platforms.length, sendSuccess: okIds.length, sendFailures: errs.length });
        if (okIds.length) await quotaUse(env, p, "", okIds);
        await env.BOT_KV.put(usageKey, "counted", { expirationTtl: DLQ_TTL_SECONDS });
      }
      if (okIds.length) {
        await saveSourcePublishLog(env, p, { at: Date.now(), source: sourceName, sourceId: String(chat.id), messageId: Number(post.message_id) || 0, title: item.title, status: errs.length ? "partial" : "success", results: outcomes, successful: okIds, errors: errs });
        if (errs.length) {
          item.publishedPlatforms = okIds.slice();
          item.d = okIds.slice();
          item.f = item.f && typeof item.f === "object" ? item.f : {};
          for (const outcome of outcomes.filter((x) => !x.ok)) item.f[outcome.id] = outcome.uncertain ? MAX_FAILS : Math.max(1, Number(item.f[outcome.id]) || 0);
          item.uncertainPlatforms = unknownIds.slice();
          item.u = unknownIds.slice();
          item.targetPlatforms = platforms.filter((x) => !okIds.includes(x.id) && !unknownIds.includes(x.id)).map((x) => x.id);
          item.quotaCounted = true;
          const retryQueue = await getQueue(env, p.id);
          if (!retryQueue.some((x) => x.k === item.k)) retryQueue.push(item);
          await putQueue(env, p.id, retryQueue);
          await env.BOT_KV.put(`pqitem:${p.id}:${item.k}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
          try { await notifyPending(env, p, null, null); } catch (notifyError) { console.error("auto-publish partial-failure notification:", notifyError?.message || notifyError); }
        }
        await env.BOT_KV.put(seenKey, "1", { expirationTtl: 30 * 24 * 60 * 60 });
        console.log(`${sourceLabelPlatform} source auto-published profile=${p.id} message=${sourceMessageId} platforms=${okLabels.join(",")}${errs.length ? " errors=" + errs.join(" | ") : ""}`);
        continue;
      }
      item.autoPublishError = !qc.ok ? qc.message : !platforms.length ? allowed ? "\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0642\u0635\u062F \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647 \u0648 \u0641\u0639\u0627\u0644\u06CC \u0648\u062C\u0648\u062F \u0646\u062F\u0627\u0631\u062F." : "\u0647\u06CC\u0686 \u0645\u0642\u0635\u062F \u0641\u0639\u0627\u0644\u06CC \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." : errs.join(" | ");
      item.publishedPlatforms = okIds.slice();
      item.d = okIds.slice();
      item.f = item.f && typeof item.f === "object" ? item.f : {};
      for (const outcome of outcomes.filter((x) => !x.ok)) item.f[outcome.id] = outcome.uncertain ? MAX_FAILS : Math.max(1, Number(item.f[outcome.id]) || 0);
      item.uncertainPlatforms = unknownIds.slice();
      item.u = unknownIds.slice();
      item.targetPlatforms = platforms.filter((x) => !okIds.includes(x.id) && !unknownIds.includes(x.id)).map((x) => x.id);
      await saveSourcePublishLog(env, p, { at: Date.now(), source: sourceName, sourceId: String(chat.id), messageId: Number(post.message_id) || 0, title: item.title, status: unknownIds.length ? "uncertain" : "failed", results: outcomes, successful: okIds, errors: [item.autoPublishError, ...errs] });
      const retryQueue = await getQueue(env, p.id);
      if (!retryQueue.some((x) => x.k === item.k)) retryQueue.push(item);
      await putQueue(env, p.id, retryQueue);
      await env.BOT_KV.put(`pqitem:${p.id}:${item.k}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
      await env.BOT_KV.put(seenKey, "1", { expirationTtl: 30 * 24 * 60 * 60 });
      try { await notifyPending(env, p, null, null); } catch (notifyError) { console.error("auto-publish failure notification:", notifyError?.message || notifyError); }
      console.error(`source auto-publish failed profile=${p.id} message=${sourceMessageId}: ${item.autoPublishError}`);
      continue;
    }
    const q = await getQueue(env, p.id);
    if (!q.some((x) => x.k === item.k)) {
      q.push(item);
      await putQueue(env, p.id, q);
      await env.BOT_KV.put(`pqitem:${p.id}:${item.k}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
    }
    await env.BOT_KV.put(seenKey, "1", { expirationTtl: 30 * 24 * 60 * 60 });
    await notifyPending(env, p, null, null);
    } finally {
      // Keep a completed 30-day seen marker; only release an abandoned claim.
      await env.BOT_KV.deleteIfValue(seenKey, claimToken).catch((claimError) => console.error("source post claim cleanup:", claimError?.message || claimError));
    }
  }
}
__name(receiveSourceChannelPost, "receiveSourceChannelPost");
async function sendSourceReviewPreview(env, p, it, cid) {
  const tok = await controlTokenForProfile(env, p);
  if (!tok) throw new Error("\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
  const kb = [[
    { text: "\u{1F3AF} \u0627\u0646\u062A\u062E\u0627\u0628 \u0645\u0642\u0635\u062F \u0648 \u0627\u0646\u062A\u0634\u0627\u0631", callback_data: `sr:${p.id}:${it.k}` },
    { text: "\u270F\uFE0F \u0648\u06CC\u0631\u0627\u06CC\u0634 \u0645\u062A\u0646", callback_data: `e:${p.id}:${it.k}` },
    { text: "\u274C \u0631\u062F", callback_data: `r:${p.id}:${it.k}` }
  ]];
  const intro = `\u{1F4E1} \u067E\u0633\u062A \u062F\u0631\u06CC\u0627\u0641\u062A\u200C\u0634\u062F\u0647 \u0627\u0632 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627
\u270D\uFE0F \u0645\u062A\u0646 \u062A\u0648\u0633\u0637 \u0627\u062F\u0645\u06CC\u0646 \u0642\u0627\u0628\u0644 \u0648\u06CC\u0631\u0627\u06CC\u0634 \u0627\u0633\u062A.
\u23F3 \u067E\u0633 \u0627\u0632 \u0628\u0631\u0631\u0633\u06CC\u060C \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0627 \u062A\u0623\u06CC\u06CC\u062F \u06A9\u0646\u06CC\u062F.

`;
  const body = String(it.full || it.summary || it.title || "").trim();
  const captionBody = body.length > 850 ? String(it.title || "").trim() : body || "این پست کپشن ندارد؛ فقط رسانه دریافت شده است.";
  const caption = cut(intro + captionBody, 1e3);
  const sourceToken = await sourceBotTokenForItem(env, it, tok);
  it = { ...it, _sourceBotToken: sourceToken };
  const common = { chat_id: cid, caption, ...kbMarkup(kb) };
  if (it.tgVideoFileId) {
    await telegram(tok, "sendVideo", { ...common, video: it.tgVideoFileId }, false);
  } else if (it.tgAnimationFileId) {
    await telegram(tok, "sendAnimation", { ...common, animation: it.tgAnimationFileId }, false);
  } else if (it.tgFilePath) {
    try {
      await telegram(tok, "sendPhoto", { ...common, photo: it.tgFileId }, false);
    } catch (photoErr) {
      try {
        await sendSourcePhotoUpload(tok, cid, it, caption, kb);
      } catch (uploadErr) {
        throw new Error(`\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${photoErr?.message || photoErr} | ${uploadErr?.message || uploadErr}`);
      }
    }
  } else if (it.tgFileId) {
    await telegram(tok, "sendPhoto", { ...common, photo: it.tgFileId }, false);
  } else if (it.publicVideoUrl) {
    const { buf, type } = await sourceVideoBlob(it);
    const fd = new FormData();
    fd.append("chat_id", String(cid));
    fd.append("caption", caption);
    fd.append("parse_mode", "HTML");
    fd.append("reply_markup", JSON.stringify({ inline_keyboard: kb }));
    fd.append("video", new Blob([buf], { type }), "source-video.mp4");
    const r = await fetch(`https://api.telegram.org/bot${tok}/sendVideo`, { method: "POST", body: fd, signal: AbortSignal.timeout(6e4) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) throw new Error(data.description || `Telegram preview error (${r.status})`);
  } else if (it.isSourceVideo) {
    await telegram(tok, "sendMessage", { chat_id: cid, text: cut(intro + body + "\n\n\u26A0\uFE0F \u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u0631 \u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 \u0639\u0645\u0648\u0645\u06CC \u0641\u0642\u0637 \u06A9\u0627\u0648\u0631 \u0648\u06CC\u062F\u06CC\u0648 \u0631\u0627 \u0627\u0631\u0627\u0626\u0647 \u06A9\u0631\u062F\u0647 \u0648 \u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC \u062F\u0631 \u062F\u0633\u062A\u0631\u0633 \u0646\u06CC\u0633\u062A. \u0644\u06CC\u0646\u06A9 \u067E\u0633\u062A: " + (it.link || ""), 3900), ...kbMarkup(kb) }, false);
  } else if (it.image) {
    try {
      await telegram(tok, "sendPhoto", { ...common, photo: it.image }, false);
    } catch (e) {
      await telegram(tok, "sendMessage", { chat_id: cid, text: cut(intro + body, 3900), ...kbMarkup(kb) }, false);
    }
  } else {
    await telegram(tok, "sendMessage", { chat_id: cid, text: cut(intro + body, 3900), ...kbMarkup(kb) }, false);
  }
  if (body.length > 850) {
    for (const part of packFull("", body, "", 3900)) {
      await telegram(tok, "sendMessage", { chat_id: cid, text: part, link_preview_options: { is_disabled: true } }, false);
    }
  }
}
__name(sendSourceReviewPreview, "sendSourceReviewPreview");
async function loadPendingSourceItem(env, pid, key) {
  const q = await getQueue(env, pid);
  let item = q.find((x) => x.k === key);
  if (!item && !await env.BOT_KV.get(`pqd:${pid}:${key}`)) {
    try { item = JSON.parse(await env.BOT_KV.get(`pqitem:${pid}:${key}`) || "null"); } catch {}
    if (item && item.k === key && Number(item.at || 0) > Date.now() - PENDING_TTL_MS) {
      q.push(item);
      await putQueue(env, pid, q);
    } else item = null;
  }
  return item || null;
}
__name(loadPendingSourceItem, "loadPendingSourceItem");
async function savePendingSourceItem(env, pid, item) {
  const q = await getQueue(env, pid);
  const next = q.some((x) => x.k === item.k) ? q.map((x) => x.k === item.k ? item : x) : [...q, item];
  await putQueue(env, pid, next);
  await env.BOT_KV.put(`pqitem:${pid}:${item.k}`, JSON.stringify(item), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
}
__name(savePendingSourceItem, "savePendingSourceItem");
async function sourceRouteSelectionView(env, p, item) {
  const active = await activePlatforms(env, p);
  const activeIds = active.map((x) => x.id);
  const published = Array.isArray(item.publishedPlatforms) ? item.publishedPlatforms : [];
  const uncertain = new Set(Array.isArray(item.uncertainPlatforms) ? item.uncertainPlatforms : []);
  const selected = Array.isArray(item.targetPlatforms)
    ? item.targetPlatforms.filter((id) => activeIds.includes(id) && !published.includes(id))
    : activeIds.filter((id) => !published.includes(id) && !uncertain.has(id));
  item.targetPlatforms = [...new Set(selected)];
  await savePendingSourceItem(env, p.id, item);
  const unavailable = (active.errors || []).map((x) => `${LABELS[x.id] || x.id}: ${x.error}`);
  const rows = [];
  for (let i = 0; i < PLATS.length; i += 2) {
    const row = [];
    for (const id of PLATS.slice(i, i + 2)) {
      const isActive = activeIds.includes(id);
      const alreadyPublished = published.includes(id);
      const checked = selected.includes(id);
      row.push({
        text: `${alreadyPublished ? "✅" : uncertain.has(id) ? checked ? "⚠️☑" : "⚠️" : isActive ? checked ? "☑" : "☐" : "▫"} ${LABELS[id] || id}${alreadyPublished ? " (منتشر شد)" : uncertain.has(id) ? " (بررسی وضعیت ارسال)" : ""}`,
        callback_data: isActive && !alreadyPublished ? `srt:${p.id}:${item.k}:${id}` : "n"
      });
    }
    rows.push(row);
  }
  rows.push([{ text: `✅ تأیید و انتشار (${selected.length} مقصد)`, callback_data: `srf:${p.id}:${item.k}` }]);
  rows.push([{ text: "↩️ بازگشت به پست", callback_data: `srb:${p.id}:${item.k}` }]);
  const selectedLabels = selected.map((id) => LABELS[id] || id);
  const source = item.sourceChannel || item.sourcePlatformLabel || "کانال مبدأ";
  const title = String(item.title || "پست بدون عنوان").slice(0, 220);
  const text = `<b>🎯 انتخاب مسیر انتشار</b>
منبع: ${esc(source)}
پست: ${esc(title)}

مقصدهای فعال را انتخاب کنید. فقط مقصدهای تیک‌خورده پس از تأیید نهایی دریافت‌کننده پست خواهند بود.

<b>انتخاب‌شده:</b> ${selectedLabels.length ? selectedLabels.map(esc).join("، ") : "هیچ‌کدام"}${uncertain.size ? `

⚠️ <b>وضعیت ارسال نامشخص:</b> ${[...uncertain].map((id) => esc(LABELS[id] || id)).join("، ")}؛ پیش از انتخاب این مقصدها، کانال را بررسی کنید.` : ""}${unavailable.length ? `

<b>مقصدهای آماده‌نشده:</b>
${unavailable.map(esc).join("\n")}` : ""}`;
  return { text, kb: rows };
}
__name(sourceRouteSelectionView, "sourceRouteSelectionView");
async function sourceReviewReturnView(env, p, item) {
  const kb = [[
    { text: "🎯 انتخاب مقصد و انتشار", callback_data: `sr:${p.id}:${item.k}` },
    { text: "✏️ ویرایش متن", callback_data: `e:${p.id}:${item.k}` },
    { text: "❌ رد", callback_data: `r:${p.id}:${item.k}` }
  ]];
  return { text: `<b>📡 پست دریافتی از کانال مبدأ</b>
منبع: ${esc(item.sourceChannel || "نامشخص")}

${esc(String(item.full || item.summary || item.title || "پست بدون متن").slice(0, 3000))}`, kb };
}
__name(sourceReviewReturnView, "sourceReviewReturnView");
async function applyAdminEditedText(env, adminId, rawText) {
  const stateKey = `ctl-edit:${adminId}`;
  let st = null;
  try {
    st = JSON.parse(await env.BOT_KV.get(stateKey) || "null");
  } catch {
  }
  if (!st?.pid || !st?.key) return false;
  const store = await getProfiles(env);
  const p = store.items[st.pid];
  if (!p) {
    await env.BOT_KV.delete(stateKey);
    return { error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u06CC\u06AF\u0631 \u0648\u062C\u0648\u062F \u0646\u062F\u0627\u0631\u062F." };
  }
  const q = await getQueue(env, p.id);
  let it = q.find((x) => x.k === st.key);
  if (!it && st.item && st.item.k === st.key && !await env.BOT_KV.get(`pqd:${p.id}:${st.key}`)) {
    it = st.item;
    q.push(it);
  }
  if (!it) {
    await env.BOT_KV.delete(stateKey);
    return { error: "\u0627\u06CC\u0646 \u067E\u0633\u062A \u062F\u06CC\u06AF\u0631 \u062F\u0631 \u0635\u0641 \u0627\u0646\u062A\u0638\u0627\u0631 \u0646\u06CC\u0633\u062A \u0648 \u0646\u0633\u062E\u0647 \u067E\u0634\u062A\u06CC\u0628\u0627\u0646 \u0622\u0646 \u0645\u0648\u062C\u0648\u062F \u0646\u06CC\u0633\u062A." };
  }
  const edited = String(rawText || "").replace(/\r/g, "").trim();
  if (!edited) return { error: "\u0645\u062A\u0646 \u062E\u0627\u0644\u06CC \u0627\u0633\u062A\u061B \u0645\u062A\u0646 \u06A9\u0627\u0645\u0644 \u067E\u0633\u062A \u0631\u0627 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC\u062F." };
  it.full = edited.slice(0, FULL_MAX);
  it.sourceOriginalText = it.full; it.publishText = ""; it.translatedText = ""; it.publishTranslated = 0;
  it.title = cut(edited.split("\n")[0].replace(/^#+\s*/, "").trim() || "\u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644", 250);
  it.summary = cut(edited, 1e3);
  it.adminEdited = 1;
  it.editedAt = Date.now();
  await putQueue(env, p.id, q);
  await env.BOT_KV.put(`pqitem:${p.id}:${it.k}`, JSON.stringify(it), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
  await env.BOT_KV.delete(stateKey);
  await sendSourceReviewPreview(env, p, it, adminId);
  return { ok: true };
}
__name(applyAdminEditedText, "applyAdminEditedText");
async function manualProfilesView(env, userId) {
  const list = await scopedProfiles(env, userId), kb = [];
  for (const p of list) {
    const id = p.id;
    let ready = 0;
    for (const pid of PLATS) {
      const x = await buildPlatform(env, p, pid, true);
      if (x) ready++;
    }
    const st = await getState(env, id), lim = subDaily(p, await getPlans(env)), used = usedToday(st), days = subRemainingDays(p);
    const quota = lim ? `${used}/${lim} \u0627\u0645\u0631\u0648\u0632` : "\u0646\u0627\u0645\u062D\u062F\u0648\u062F";
    const remain = subExpired(p) ? "\u0645\u0646\u0642\u0636\u06CC" : days === null ? "\u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627" : `${days} \u0631\u0648\u0632`;
    kb.push([{ text: `\u{1F4F0} ${cut(p.name, 18)} \u2014 ${ready} \u0645\u0642\u0635\u062F | ${quota} | ${remain}`, callback_data: `mdp:${id}` }]);
  }
  kb.push([{ text: "\u2B05\uFE0F \u0628\u0627\u0632\u06AF\u0634\u062A \u0628\u0647 \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]);
  const scope = await controlProfileScope(env, userId);
  return { text: "<b>\u0627\u0631\u0633\u0627\u0644 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC</b>\n" + (scope !== null ? "\u0641\u0642\u0637 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u062E\u062A\u0635\u0627\u0635\u200C\u06CC\u0627\u0641\u062A\u0647 \u0628\u0647 \u0634\u0645\u0627 \u0646\u0645\u0627\u06CC\u0634 \u062F\u0627\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F." : "\u0627\u0628\u062A\u062F\u0627 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u06CC \u0631\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646 \u06A9\u0647 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u0622\u0646 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u0634\u0648\u062F."), kb };
}
__name(manualProfilesView, "manualProfilesView");
function manualDestinationCaption(raw, p, id) {
  let caption = String(raw || "").replace(/\r/g, "").replace(/[\u200e\u200f\u2066-\u2069]/g, "").trim();
  const c = p[id] || {};
  let signature = String(c.sig !== void 0 ? c.sig : p.sig || "").trim();
  if (!signature) {
    const chat = String(c.chat || "").trim();
    const m = chat.match(/(?:^|\/)(?:@)?([A-Za-z0-9_]{4,})$/);
    if (m && (chat.startsWith("@") || /t\.me\//i.test(chat))) signature = "@" + m[1];
  }
  const footerProfile = { ...p, [id]: { ...c, sig: signature } };
  const footer = footerLines(footerProfile, id);
  const lines = caption.split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length) {
    const last = lines[lines.length - 1].trim();
    const looksLikeChannel = /^@[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\s*(?:\||•|-)\s*[a-z0-9.-]+\.[a-z]{2,})?$/i.test(last) || /^(?:کانال|گروه)(?:\s|:|：)/i.test(last) || /^https?:\/\/(?:t\.me|telegram\.me)\//i.test(last) || /^\[\s*video\s*\]$/i.test(last);
    if (!looksLikeChannel) break;
    lines.pop();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  }
  while (lines.length) {
    const last = lines[lines.length - 1].trim().replace(/[\u200e\u200f\u2066-\u2069]/g, "");
    if (/^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,48}\s+@([A-Za-z0-9_]{4,})$/u.test(last) || /^@([A-Za-z0-9_]{4,})$/i.test(last)) {
      lines.pop();
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      continue;
    }
    break;
  }
  caption = lines.join("\n").trim();
  return [caption, footer].filter(Boolean).join("\n\n");
}
__name(manualDestinationCaption, "manualDestinationCaption");
async function manualDraftView(env, userId) {
  let d = null;
  try {
    d = JSON.parse(await env.BOT_KV.get(`manual:draft:${userId}`) || "null");
  } catch {
  }
  if (!d) return { text: "\u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F \u06CC\u0627 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A.", kb: [[{ text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  const store = await getProfiles(env), p = store.items[d.pid];
  if (!p) return { text: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u06CC\u0646 \u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.", kb: [[{ text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  if (!await canControlProfile(env, userId, p.id)) return { text: "\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.", kb: [[{ text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] };
  const kb = [];
  const st = await getState(env, p.id), lim = subDaily(p, await getPlans(env)), used = usedToday(st), left = subRemainingDays(p);
  const quota = lim ? `\u0633\u0647\u0645\u06CC\u0647 \u0627\u0645\u0631\u0648\u0632: ${used} \u0627\u0632 ${lim} \u062E\u0628\u0631 (${Math.max(0, lim - used)} \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647)` : "\u0633\u0647\u0645\u06CC\u0647 \u0627\u0645\u0631\u0648\u0632: \u0646\u0627\u0645\u062D\u062F\u0648\u062F";
  const days = subExpired(p) ? "\u26D4 \u0627\u0634\u062A\u0631\u0627\u06A9 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647" : left === null ? "\u0645\u062F\u062A: \u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627" : `\u0631\u0648\u0632\u0647\u0627\u06CC \u0628\u0627\u0642\u06CC\u200C\u0645\u0627\u0646\u062F\u0647: ${left}`;
  for (let i = 0; i < d.available.length; i += 2) {
    const row = [];
    for (const id of d.available.slice(i, i + 2)) row.push({ text: `${d.selected.includes(id) ? "\u2705" : "\u2B1C"} ${LABELS[id]}`, callback_data: `mdt:${id}` });
    kb.push(row);
  }
  const publishButtonText = d.retryRequired === true
    ? "\u{1F504} \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 (\u067E\u0633 \u0627\u0632 \u0628\u0631\u0631\u0633\u06CC)"
    : d.item.manualMediaCaption ? "\u2705 \u062A\u0623\u06CC\u06CC\u062F \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0633\u0627\u0646\u0647\u200C\u0647\u0627 \u0628\u0627 \u06A9\u067E\u0634\u0646" : "\u{1F680} \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0631 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647";
  kb.push([{ text: publishButtonText, callback_data: d.retryRequired === true ? "mdretry" : "mdpub" }]);
  kb.push([{ text: "\u{1F5D1} \u0644\u063A\u0648 \u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633", callback_data: "mdcancel" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]);
  const mediaList = Array.isArray(d.item.manualMedia) ? d.item.manualMedia : [];
  const media = mediaList.length ? `\u{1F5C2} ${mediaList.length} \u0641\u0627\u06CC\u0644 \u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC (${mediaList.filter((x) => x.type === "photo").length} \u0639\u06A9\u0633\u060C ${mediaList.filter((x) => x.type === "video").length} \u0648\u06CC\u062F\u06CC\u0648، ${mediaList.filter((x) => x.type === "document").length} \u0641\u0627\u06CC\u0644)` : d.item.tgVideoFilePath || d.item.tgAnimationFilePath ? "\u{1F3AC} \u0648\u06CC\u062F\u06CC\u0648" : d.item.tgDocumentFilePath ? "\u{1F4CE} \u0641\u0627\u06CC\u0644" : d.item.tgFilePath ? "\u{1F5BC} \u0639\u06A9\u0633" : "\u{1F4DD} \u0645\u062A\u0646";
  const body = String(d.item.manualMediaCaption ? d.item.manualCaptionText : d.item.summary || "").slice(0, 1800);
  const preview = d.item.manualMediaCaption ? esc(body) : `<b>${esc(d.item.title)}</b>${body ? `

${esc(body)}` : ""}`;
  const destinations = d.item.manualMediaCaption ? d.selected.map((id) => {
    const suffix = footerLines(p, id) || "\u0646\u0627\u0645/\u0622\u06CC\u062F\u06CC \u0645\u0642\u0635\u062F \u062F\u0631 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A";
    return `\u2022 ${LABELS[id]}: ${esc(suffix)}`;
  }).join("\n") : "";
  const unsupportedText = (d.unsupported || []).length ? `

<b>\u26D4 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0641\u0627\u0642\u062F \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0622\u0644\u0628\u0648\u0645:</b>
${d.unsupported.map((id) => `\u2022 ${LABELS[id]} \u2014 \u0627\u0631\u0633\u0627\u0644 \u0622\u0644\u0628\u0648\u0645 \u062F\u0631 \u0627\u06CC\u0646 \u0646\u0633\u062E\u0647 \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0646\u0645\u06CC\u200C\u0634\u0648\u062F`).join("\n")}` : "";
  const retryNote = d.retryRequired === true
    ? "\n\n\u26A0\uFE0F \u0628\u0631\u062E\u06CC \u0645\u0642\u0635\u062F\u0647\u0627 \u062F\u0631 \u062A\u0644\u0627\u0634 \u0642\u0628\u0644\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F\u0646\u062F. \u0642\u0628\u0644 \u0627\u0632 \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F  \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0642\u0635\u062F \u0631\u0627 \u0628\u0631\u0631\u0633\u06CC \u06A9\u0646. \u0641\u0642\u0637 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 \u062F\u0648\u0628\u0627\u0631\u0647 \u0627\u0631\u0633\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F."
    : "";
  return { text: `<b>\u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC</b>
\u067E\u0631\u0648\u0641\u0627\u06CC\u0644: ${esc(p.name)}
${days}
${quota}
\u0646\u0648\u0639 \u0645\u062D\u062A\u0648\u0627: ${media}

${preview}${destinations ? `

<b>\u0646\u0627\u0645 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0627\u0646\u062A\u0647\u0627\u06CC\u06CC \u0647\u0631 \u0645\u0642\u0635\u062F:</b>
${destinations}` : ""}${unsupportedText}${retryNote}

\u0645\u0642\u0635\u062F\u0647\u0627 \u0631\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646 \u0648 \u0633\u067E\u0633 \u062A\u0623\u06CC\u06CC\u062F \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0627 \u0628\u0632\u0646.`, kb };
}
__name(manualDraftView, "manualDraftView");
async function storeManualTelegramAlbum(env, userId, msg, pid) {
  const groupId = String(msg.media_group_id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (!groupId) throw new Error("\u0634\u0646\u0627\u0633\u0647 \u0622\u0644\u0628\u0648\u0645 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A.");
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const docMime = String(msg.document?.mime_type || "").toLowerCase();
  let entry = null;
  if (photo) entry = { type: "photo", fileId: photo.file_id, fileSize: Number(photo.file_size || 0) };
  else if (msg.video) entry = { type: "video", fileId: msg.video.file_id, fileSize: Number(msg.video.file_size || 0) };
  else if (msg.document && /^video\//i.test(docMime)) entry = { type: "video", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0) };
  else if (msg.document && /^image\//i.test(docMime)) entry = { type: "photo", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0) };
  else if (msg.document?.file_id) entry = { type: "document", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0), fileName: String(msg.document.file_name || "file"), mimeType: docMime || "application/octet-stream" };
  if (!entry) throw new Error("\u06CC\u06A9\u06CC \u0627\u0632 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0622\u0644\u0628\u0648\u0645 \u0646\u0648\u0639 \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC\u200C\u0634\u062F\u0647 \u0646\u062F\u0627\u0631\u062F.");
  if (entry.type === "photo" && entry.fileSize > 10 * 1024 * 1024) throw new Error("\u062D\u062C\u0645 \u0647\u0631 \u0639\u06A9\u0633 \u0646\u0628\u0627\u06CC\u062F \u0628\u06CC\u0634\u062A\u0631 \u0627\u0632 \u06F1\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A \u0628\u0627\u0634\u062F.");
  if (entry.type === "video" && entry.fileSize > 20 * 1024 * 1024) throw new Error("\u062D\u062C\u0645 \u0647\u0631 \u0648\u06CC\u062F\u06CC\u0648 \u0646\u0628\u0627\u06CC\u062F \u0628\u06CC\u0634\u062A\u0631 \u0627\u0632 \u06F2\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A \u0628\u0627\u0634\u062F.");
  if (entry.type === "document" && entry.fileSize > 20 * 1024 * 1024) throw new Error("حجم هر فایل حداکثر ۲۰ مگابایت است؛ محدودیت دریافت فایل تلگرام در این نسخه.");
  const messageId = String(msg.message_id || msg.messageId || entry.fileId).replace(/[^A-Za-z0-9_-]/g, "");
  const key = `manual:group:${userId}:${groupId}:${messageId}`;
  await env.BOT_KV.put(key, JSON.stringify(entry), { expirationTtl: 1800 });
  await env.BOT_KV.put(`manual:state:${userId}`, JSON.stringify({
    step: "media_collect",
    pid,
    groupId,
    mediaGroup: true,
    updatedAt: Date.now()
  }), { expirationTtl: 1800 });
  return { text: "\u2705 \u0641\u0627\u06CC\u0644 \u0622\u0644\u0628\u0648\u0645 \u062F\u0631\u06CC\u0627\u0641\u062A \u0634\u062F. \u067E\u0633 \u0627\u0632 \u0627\u0631\u0633\u0627\u0644 \u0647\u0645\u0647 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u060C \u06A9\u067E\u0634\u0646 \u0631\u0627 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0645\u062A\u0646\u06CC \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0628\u0641\u0631\u0633\u062A. \u06A9\u067E\u0634\u0646\u0650 \u0645\u062A\u0635\u0644 \u0628\u0647 \u062E\u0648\u062F \u0622\u0644\u0628\u0648\u0645 \u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0646\u0627\u0642\u0635\u200C\u0634\u062F\u0646 \u0622\u0644\u0628\u0648\u0645 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.", kb: [] };
}
__name(storeManualTelegramAlbum, "storeManualTelegramAlbum");
async function makeManualDraft(env, userId, msg, pid, priorState = null) {
  const tok = env.CONTROL_BOT_TOKEN;
  const raw = String(msg.text || (msg.media_group_id ? "" : msg.caption || "") || "").trim();
  const incoming = [];
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo[msg.photo.length - 1] : null;
  const docMime = String(msg.document?.mime_type || "").toLowerCase();
  if (photo) incoming.push({ type: "photo", fileId: photo.file_id, fileSize: Number(photo.file_size || 0) });
  else if (msg.video) incoming.push({ type: "video", fileId: msg.video.file_id, fileSize: Number(msg.video.file_size || 0) });
  else if (msg.animation) incoming.push({ type: "animation", fileId: msg.animation.file_id, fileSize: Number(msg.animation.file_size || 0) });
  else if (msg.document && /^video\//i.test(docMime)) incoming.push({ type: "video", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0) });
  else if (msg.document && /^image\//i.test(docMime)) incoming.push({ type: "photo", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0) });
  else if (msg.document?.file_id) incoming.push({ type: "document", fileId: msg.document.file_id, fileSize: Number(msg.document.file_size || 0), fileName: String(msg.document.file_name || "file"), mimeType: docMime || "application/octet-stream" });
  let mediaItems = Array.isArray(priorState?.mediaItems) ? priorState.mediaItems.slice() : [];
  if (priorState?.mediaGroup && priorState.groupId) {
    const prefix = `manual:group:${userId}:${priorState.groupId}:`;
    const listed = await env.BOT_KV.list({ prefix, limit: 10 });
    const grouped = [];
    for (const key of (listed.keys || []).sort((x, y) => {
      const ax = Number(String(x.name).split(":").pop()), by = Number(String(y.name).split(":").pop());
      return Number.isFinite(ax) && Number.isFinite(by) ? ax - by : String(x.name).localeCompare(String(y.name));
    })) {
      try {
        const entry = JSON.parse(await env.BOT_KV.get(key.name) || "null");
        if (entry?.fileId) {
          const meta = await telegram(tok, "getFile", { file_id: entry.fileId }, false);
          if (!meta?.file_path) throw new Error("\u0645\u0633\u06CC\u0631 \u06CC\u06A9\u06CC \u0627\u0632 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0622\u0644\u0628\u0648\u0645 \u0627\u0632 \u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u0631\u06CC\u0627\u0641\u062A \u0646\u0634\u062F.");
          grouped.push({ type: entry.type, filePath: String(meta.file_path), fileSize: Number(entry.fileSize || 0), fileName: String(entry.fileName || "file"), mimeType: String(entry.mimeType || "application/octet-stream") });
        }
      } catch (e) {
        throw new Error("\u062F\u0631\u06CC\u0627\u0641\u062A \u06CC\u06A9\u06CC \u0627\u0632 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0622\u0644\u0628\u0648\u0645 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: " + String(e?.message || e).slice(0, 180));
      }
    }
    if (grouped.length) mediaItems.push(...grouped);
    for (const key of listed.keys || []) await env.BOT_KV.delete(key.name);
  }
  if (!mediaItems.length && priorState?.step === "caption" && priorState.filePath) {
    mediaItems.push({ type: priorState.media || "photo", filePath: priorState.filePath, fileSize: Number(priorState.fileSize || 0) });
  }
  for (const m of incoming) {
    if (m.type === "photo" && m.fileSize > 10 * 1024 * 1024) throw new Error("\u062D\u062C\u0645 \u0647\u0631 \u0639\u06A9\u0633 \u0646\u0628\u0627\u06CC\u062F \u0628\u06CC\u0634\u062A\u0631 \u0627\u0632 \u06F1\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A \u0628\u0627\u0634\u062F.");
    if ((m.type === "video" || m.type === "animation" || m.type === "document") && m.fileSize > 20 * 1024 * 1024) throw new Error("حجم هر ویدیو یا فایل حداکثر ۲۰ مگابایت است؛ محدودیت دریافت فایل تلگرام در این نسخه.");
    const meta = await telegram(tok, "getFile", { file_id: m.fileId }, false);
    const filePath = String(meta.file_path || "");
    if (!filePath) throw new Error("\u0645\u0633\u06CC\u0631 \u06CC\u06A9\u06CC \u0627\u0632 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627 \u0627\u0632 \u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u0631\u06CC\u0627\u0641\u062A \u0646\u0634\u062F.");
    mediaItems.push({ type: m.type, filePath, fileSize: m.fileSize, fileName: String(m.fileName || "file"), mimeType: String(m.mimeType || "application/octet-stream") });
  }
  if (mediaItems.length > 10) throw new Error("\u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0639\u06A9\u0633/\u0648\u06CC\u062F\u06CC\u0648 \u062F\u0631 \u0647\u0631 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0645\u06CC\u200C\u0634\u0648\u062F.");
  if (mediaItems.length > 1 && mediaItems.some((x) => x.type === "animation")) throw new Error("\u0622\u0644\u0628\u0648\u0645 \u0686\u0646\u062F\u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC \u0627\u0632 GIF/Animation \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F\u061B \u0641\u0627\u06CC\u0644 \u0631\u0627 \u0628\u0647 MP4 \u062A\u0628\u062F\u06CC\u0644 \u06A9\u0646 \u06CC\u0627 \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0628\u0641\u0631\u0633\u062A.");
  const totalBytes = mediaItems.reduce((n, x) => n + Number(x.fileSize || 0), 0);
  if (totalBytes > 40 * 1024 * 1024) throw new Error("\u062D\u062C\u0645 \u0645\u062C\u0645\u0648\u0639 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0627\u06CC\u0646 \u062E\u0628\u0631 \u0646\u0628\u0627\u06CC\u062F \u0628\u06CC\u0634\u062A\u0631 \u0627\u0632 \u06F4\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A \u0628\u0627\u0634\u062F.");
  if (priorState?.step === "media_collect" && !raw && !incoming.length) {
    throw new Error("\u0641\u0627\u06CC\u0644\u200C\u0647\u0627 \u062F\u0631\u06CC\u0627\u0641\u062A \u0634\u062F\u0647\u200C\u0627\u0646\u062F\u061B \u0627\u06A9\u0646\u0648\u0646 \u06A9\u067E\u0634\u0646 \u062E\u0628\u0631 \u0631\u0627 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0645\u062A\u0646\u06CC \u0628\u0641\u0631\u0633\u062A.");
  }
  if (mediaItems.length && !raw) {
    await env.BOT_KV.put(`manual:state:${userId}`, JSON.stringify({
      step: "media_collect",
      pid,
      mediaItems,
      updatedAt: Date.now()
    }), { expirationTtl: 1800 });
    return {
      text: `\u2705 ${mediaItems.length} \u0641\u0627\u06CC\u0644 \u062F\u0631\u06CC\u0627\u0641\u062A \u0634\u062F.

\u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0639\u06A9\u0633\u200C\u0647\u0627/\u0648\u06CC\u062F\u06CC\u0648\u0647\u0627\u06CC \u0628\u06CC\u0634\u062A\u0631\u06CC \u0628\u0641\u0631\u0633\u062A\u06CC\u061B \u0633\u067E\u0633 \u06A9\u067E\u0634\u0646 \u06A9\u0627\u0645\u0644 \u0631\u0627 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0645\u062A\u0646\u06CC \u0628\u0641\u0631\u0633\u062A \u062A\u0627 \u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u0633\u0627\u062E\u062A\u0647 \u0634\u0648\u062F.
\u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0641\u0627\u06CC\u0644 \u0648 \u0645\u062C\u0645\u0648\u0639\u0627\u064B \u06F4\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A.
\u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel \u0631\u0627 \u0628\u0641\u0631\u0633\u062A.`,
      kb: []
    };
  }
  if (!raw && !mediaItems.length) throw new Error("\u0645\u062A\u0646 \u062E\u0628\u0631 \u06CC\u0627 \u0639\u06A9\u0633/\u0648\u06CC\u062F\u06CC\u0648 \u0628\u0641\u0631\u0633\u062A.");
  if (mediaItems.length && !raw) throw new Error("\u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u0647\u0645\u0631\u0627\u0647 \u0631\u0633\u0627\u0646\u0647\u060C \u06A9\u067E\u0634\u0646 \u0627\u0644\u0632\u0627\u0645\u06CC \u0627\u0633\u062A.");
  let title, body, manualMediaCaption = false;
  if (mediaItems.length) {
    manualMediaCaption = true;
    body = raw;
    title = cut(body.split("\n")[0] || "\u067E\u0633\u062A \u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC", 250);
  } else {
    const lines = raw.replace(/\r/g, "").split("\n");
    title = (lines.shift() || "\u062E\u0628\u0631 \u062F\u0633\u062A\u06CC").trim();
    body = lines.join("\n").trim();
  }
  const first = mediaItems[0] || null;
  const item = {
    title: cut(title, 250),
    summary: cut(body, 8e3),
    full: body,
    fullMode: true,
    showLink: false,
    manualMediaCaption,
    manualCaptionText: manualMediaCaption ? body : "",
    manualMedia: mediaItems.map((x) => ({ type: x.type, filePath: x.filePath, fileSize: Number(x.fileSize || 0) })),
    source: "",
    link: "",
    siteName: "",
    guid: `manual-${userId}-${Date.now()}`,
    manual: true,
    image: "",
    tgFilePath: first?.type === "photo" ? first.filePath : "",
    tgVideoFilePath: first?.type === "video" ? first.filePath : "",
    tgAnimationFilePath: first?.type === "animation" ? first.filePath : "",
    tgDocumentFilePath: first?.type === "document" ? first.filePath : "",
    tgDocumentName: first?.type === "document" ? first.fileName : "",
    tgDocumentMime: first?.type === "document" ? first.mimeType : "application/octet-stream",
    tgSourceVideoUrl: ""
  };
  const store = await getProfiles(env), p = store.items[pid];
  if (!p) throw new Error("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647 \u062F\u06CC\u06AF\u0631 \u0648\u062C\u0648\u062F \u0646\u062F\u0627\u0631\u062F.");
  const configured = [];
  for (const id of PLATS) {
    const x = await buildPlatform(env, p, id, true);
    if (x) configured.push(id);
  }
  const isAlbum = mediaItems.length > 1;
  const hasDocument = mediaItems.some((x) => x.type === "document");
  const albumSupported = ["tg", "bale"];
  const available = isAlbum && !hasDocument ? configured.filter((id) => albumSupported.includes(id)) : configured;
  const unsupported = isAlbum && !hasDocument ? ["eitaa", "rubika", "wa"] : [];
  if (!available.length) throw new Error(isAlbum ? "\u0627\u06CC\u0646 \u0622\u0644\u0628\u0648\u0645 \u0641\u0642\u0637 \u062F\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0648 \u0628\u0644\u0647 \u0642\u0627\u0628\u0644 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0633\u062A\u061B \u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0647\u06CC\u0686\u200C\u06CC\u06A9 \u0627\u0632 \u0627\u06CC\u0646 \u062F\u0648 \u0645\u0642\u0635\u062F \u0622\u0645\u0627\u062F\u0647 \u0646\u06CC\u0633\u062A." : "\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0647\u06CC\u0686 \u0645\u0642\u0635\u062F\u06CC \u0628\u0627 \u062A\u0648\u06A9\u0646 \u0648 \u0634\u0646\u0627\u0633\u0647 \u06A9\u0627\u0645\u0644 \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
  const active = available.filter((id) => p[id]?.on);
  const draft = { pid, item, available, unsupported, selected: active.length ? active : [...available], createdAt: Date.now() };
  await env.BOT_KV.put(`manual:draft:${userId}`, JSON.stringify(draft), { expirationTtl: 7200 });
  await env.BOT_KV.delete(`manual:state:${userId}`);
  return manualDraftView(env, userId);
}
__name(makeManualDraft, "makeManualDraft");
function normalizeManualParagraph(value) {
  return String(value || "").split(/\n\s*\n/)[0].replace(/[يى]/g, "\u06CC").replace(/ك/g, "\u06A9").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[\u200c\u200e\u200f]/g, " ").replace(/[\p{P}\p{S}]/gu, " ").replace(/\s+/g, " ").trim().toLowerCase();
}
__name(normalizeManualParagraph, "normalizeManualParagraph");
async function manualDuplicateCheck(env, p, item) {
  const paragraph = normalizeManualParagraph(item.manualMediaCaption ? item.manualCaptionText : `${item.title || ""}
${item.full || item.summary || ""}`);
  const hash = await sha256(paragraph);
  // When duplicate detection is disabled for this profile, manual publishing
  // must bypass both the exact-content hash check and cross-profile similarity.
  if (p && p.dedup === "off") return { duplicate: false, paragraph, hash };
  if (await env.BOT_KV.get("manual:dedup:" + hash) || await env.BOT_KV.get("manual:attempted-content:" + hash)) {
    return { duplicate: true, paragraph, profile: "\u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u0642\u0628\u0644\u06CC \u06CC\u0627 \u062A\u0644\u0627\u0634 \u0627\u0646\u062A\u0634\u0627\u0631 \u0642\u0628\u0644\u06CC" };
  }
  if (paragraph.length >= 18) {
    const tokens = titleTokens(paragraph);
    const store = await getProfiles(env);
    for (const pid of store.order) {
      const profile = store.items[pid];
      if (!profile) continue;
      const st = await getState(env, pid);
      if (findSimilar(tokens, st.tt, DEDUP.normal, Date.now())) {
        return { duplicate: true, paragraph, profile: profile.name || pid };
      }
    }
  }
  return { duplicate: false, paragraph, hash };
}
__name(manualDuplicateCheck, "manualDuplicateCheck");
async function recordManualParagraph(env, p, paragraph, hash) {
  const tokens = titleTokens(paragraph);
  const st = await getState(env, p.id);
  if (tokens.length) st.tt.push({ t: tokens.slice(0, 12).join(" "), at: Date.now() });
  await putState(env, p.id, st);
  if (hash) await env.BOT_KV.put("manual:dedup:" + hash, String(Date.now()), { expirationTtl: 30 * 24 * 60 * 60 });
}
__name(recordManualParagraph, "recordManualParagraph");
async function publishManualDraft(env, userId, allowRetry = false) {
  const key = `manual:draft:${userId}`;
  let d = null;
  try {
    d = JSON.parse(await env.BOT_KV.get(key) || "null");
  } catch {
  }
  if (!d) throw new Error("\u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F \u06CC\u0627 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A.");

  // Keep the legacy draft flag for compatibility, but never interpret a
  // missing/invalid timestamp as "just started". Such a flag is stale.
  const lockMs = 15 * 60 * 1000;
  const previousAt = Number(d.publishingAt);
  const previousAge = Date.now() - previousAt;
  if (d.publishing === true && Number.isFinite(previousAt) && previousAt > 0 && previousAge >= 0 && previousAge < lockMs) {
    throw new Error("\u0627\u06CC\u0646 \u062E\u0628\u0631 \u062F\u0631 \u062D\u0627\u0644 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0633\u062A\u061B \u0686\u0646\u062F \u0644\u062D\u0638\u0647 \u0635\u0628\u0631 \u06A9\u0646.");
  }
  if (d.publishing === true) {
    d.publishing = false;
    delete d.publishingAt;
    delete d.publishingToken;
    await env.BOT_KV.put(key, JSON.stringify(d), { expirationTtl: 7200 });
  }

  if (!Array.isArray(d.selected) || !d.selected.length) throw new Error("\u062D\u062F\u0627\u0642\u0644 \u06CC\u06A9 \u0645\u0642\u0635\u062F \u0631\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646.");
  d.alreadyPublished = Array.isArray(d.alreadyPublished) ? [...new Set(d.alreadyPublished)] : [];

  if (!d.duplicateChecked) {
    const check = await manualDuplicateCheck(env, (await getProfiles(env)).items[d.pid], d.item);
    if (check.duplicate) throw new Error("\u0627\u06CC\u0646 \u062E\u0628\u0631 \u062A\u06A9\u0631\u0627\u0631\u06CC \u062A\u0634\u062E\u06CC\u0635 \u062F\u0627\u062F\u0647 \u0634\u062F \u0648 \u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0648\u0628\u0627\u0631\u0647 \u0645\u062A\u0648\u0642\u0641 \u0634\u062F. \u0645\u0634\u0627\u0628\u0647 \u0622\u0646 \u0642\u0628\u0644\u0627\u064B \u062B\u0628\u062A \u0634\u062F\u0647 \u0627\u0633\u062A.");
    d.duplicateChecked = true;
    d.manualParagraph = check.paragraph;
    d.manualHash = check.hash || "";
  }

  // D1 conditional insert gives this operation an atomic per-user lock.
  const lockKey = `manual:publish-lock:${userId}`;
  const lockToken = randomHex(16);
  const lockAcquired = await env.BOT_KV.putIfAbsent(lockKey, lockToken, { expirationTtl: 15 * 60 });
  if (!lockAcquired) {
    throw new Error("\u0627\u06CC\u0646 \u062E\u0628\u0631 \u062F\u0631 \u062D\u0627\u0644 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u0633\u062A\u061B \u0686\u0646\u062F \u0644\u062D\u0638\u0647 \u0635\u0628\u0631 \u06A9\u0646.");
  }

  try {
    if (allowRetry && d.retryRequired !== true) throw new Error("\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F\u06CC \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
    if (!allowRetry && d.retryRequired === true) throw new Error("\u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 \u0631\u0627 \u0628\u0631\u0631\u0633\u06CC \u06A9\u0646 \u0648 \u0628\u0631\u0627\u06CC \u0627\u0631\u0633\u0627\u0644 \u0645\u062C\u062F\u062F \u0627\u0632 \u062F\u06A9\u0645\u0647 \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u06A9\u0646.");

    // Respect duplicate protection. A retry is allowed only through the
    // explicit confirmation button, after the operator has checked the target.
    const manualDedupEnabled = (await getProfiles(env)).items[d.pid]?.dedup !== "off";
    if (d.manualHash && manualDedupEnabled) {
      for (const id of d.selected.filter((x) => !d.alreadyPublished.includes(x))) {
        const attemptKey = `manual:attempt:${d.manualHash}:${id}`;
        if (await env.BOT_KV.get(attemptKey)) {
          if (allowRetry && d.retryRequired === true) await env.BOT_KV.delete(attemptKey);
          else throw new Error(`\u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u0686\u0646\u062F\u0628\u0627\u0631\u0647\u060C \u0645\u0642\u0635\u062F ${LABELS[id]} \u0642\u0628\u0644\u0627\u064B \u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u0645\u062A\u0646 \u062A\u0644\u0627\u0634 \u0634\u062F\u0647 \u0627\u0633\u062A. \u0627\u0628\u062A\u062F\u0627 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0642\u0635\u062F \u0631\u0627 \u0628\u0631\u0631\u0633\u06CC \u06A9\u0646\u061B \u0627\u0631\u0633\u0627\u0644 \u0645\u062C\u062F\u062F \u062E\u0648\u062F\u06A9\u0627\u0631 \u0627\u0646\u062C\u0627\u0645 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.`);
        }
      }
    }

  d.publishing = true;
  d.publishingAt = Date.now();
  d.publishingToken = lockToken;
  await env.BOT_KV.put(key, JSON.stringify(d), { expirationTtl: 7200 });
    const store = await getProfiles(env);
    const p = store.items[d.pid];
    if (!p) throw new Error("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0646\u062A\u0634\u0627\u0631 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
    if (!await canControlProfile(env, userId, p.id)) {
      throw new Error("\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
    }
    if (!d.quotaCounted) {
      const qc = await quotaCheck(env, p);
      if (!qc.ok) throw new Error(qc.message);
    }

    const results = [];
    for (const id of d.selected.filter((id2) => !d.alreadyPublished.includes(id2))) {
      try {
        const x = await buildPlatform(env, p, id, true);
        if (!x) throw new Error("\u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0645\u0642\u0635\u062F \u06A9\u0627\u0645\u0644 \u0646\u06CC\u0633\u062A.");
        if (d.manualHash && p.dedup !== "off") {
          await env.BOT_KV.put(`manual:attempted-content:${d.manualHash}`, "attempted", { expirationTtl: 30 * 24 * 60 * 60 });
          await env.BOT_KV.put(`manual:attempt:${d.manualHash}:${id}`, "attempted", { expirationTtl: 30 * 24 * 60 * 60 });
        }
        const runtimeItem = {
          ...d.item,
          _controlBotToken: env.CONTROL_BOT_TOKEN,
          manualMedia: (Array.isArray(d.item.manualMedia) ? d.item.manualMedia : []).map((x2) => ({ ...x2 })),
          image: d.item.tgFilePath ? `https://api.telegram.org/file/bot${env.CONTROL_BOT_TOKEN}/${d.item.tgFilePath}` : d.item.image || "",
          tgSourceVideoUrl: d.item.tgVideoFilePath || d.item.tgAnimationFilePath ? `https://api.telegram.org/file/bot${env.CONTROL_BOT_TOKEN}/${d.item.tgVideoFilePath || d.item.tgAnimationFilePath}` : ""
        };
        const warning = await x.send(runtimeItem);
        results.push({ id, ok: true, message: warning || "\u0627\u0631\u0633\u0627\u0644 \u0645\u0648\u0641\u0642" });
      } catch (e) {
        results.push({ id, ok: false, message: String(e.message || e).slice(0, 220) });
      }
    }

    const failed = results.filter((x) => !x.ok).map((x) => x.id);
    const succeeded = results.filter((x) => x.ok).map((x) => x.id);
    await recordPublicationStats(env, p, {
      sendAttempts: results.length,
      sendSuccess: succeeded.length,
      sendFailures: failed.length,
      contentBytes: new TextEncoder().encode(String(d.item.full || d.item.summary || d.item.title || "")).length
    }, !d.quotaCounted && succeeded.length ? "" : "", !d.quotaCounted && succeeded.length ? succeeded : []);
    if (succeeded.length && !d.quotaCounted) d.quotaCounted = true;
    if (succeeded.length && d.manualParagraph) {
      await recordManualParagraph(env, p, d.manualParagraph, d.manualHash);
      d.alreadyPublished = [...new Set([...d.alreadyPublished, ...succeeded])];
    }
    if (failed.length) {
      d.selected = failed.filter((id) => !d.alreadyPublished.includes(id));
      d.retryRequired = true;
      d.publishing = false;
      delete d.publishingAt;
      delete d.publishingToken;
      await env.BOT_KV.put(key, JSON.stringify(d), { expirationTtl: 7200 });
    } else {
      await env.BOT_KV.delete(key);
    }
    return { results, failed, retryView: failed.length ? await manualDraftView(env, userId) : null };
  } finally {
    // Release a stranded draft flag after unexpected errors, but never clear a
    // newer invocation's state. The separate D1 lock is also released by token.
    try {
      const latestRaw = await env.BOT_KV.get(key);
      const latest = latestRaw ? JSON.parse(latestRaw) : null;
      if (latest && latest.publishingToken === lockToken) {
        latest.publishing = false;
        delete latest.publishingAt;
        delete latest.publishingToken;
        await env.BOT_KV.put(key, JSON.stringify(latest), { expirationTtl: 7200 });
      }
    } catch (releaseError) {
      console.error("manual publish draft-lock cleanup:", releaseError?.message || releaseError);
    }
    try {
      await env.BOT_KV.deleteIfValue(lockKey, lockToken);
    } catch (releaseError) {
      console.error("manual publish lock cleanup:", releaseError?.message || releaseError);
    }
  }
}
__name(publishManualDraft, "publishManualDraft");
async function handleControl(env, u) {
  const tok = env.CONTROL_BOT_TOKEN, pid = String(env.CONTROL_PROFILE_ID || "");
  if (u.channel_post) {
    await receiveSourceChannelPost(env, u.channel_post);
    return;
  }
  const cb = u.callback_query, msg = u.message, from = (cb || msg || {}).from, chat = cb ? cb.message?.chat : msg?.chat;
  if (!from || !chat || chat.type !== "private" || !pid) return;
  let ownerId = await controlOwnerForProfile(env, pid);
  const currentProfile = (await getProfiles(env)).items[pid];
  const isProfileManager = (currentProfile?.controlUsers || []).includes(String(from.id));
  if (!ownerId && !controlSuperAdminIds(env).includes(String(from.id)) && msg && /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{8,64}))?$/i.test(String(msg.text || "").trim())) {
    const match = String(msg.text || "").trim().match(/^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{8,64}))?$/i);
    const code = match?.[1] || "";
    const store = await getProfiles(env), profile = store.items[pid];
    if (code && profile?.controlStartHash && await sha256(code) === profile.controlStartHash) {
      ownerId = String(from.id);
      await env.BOT_KV.put("control:owner:" + pid, ownerId);
      profile.controlUsers = (profile.controlUsers || []).filter((x) => String(x) !== ownerId);
      profile.controlStartHash = "";
      await putProfiles(env, store);
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u2705 \u0631\u0628\u0627\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0634\u0645\u0627 \u0641\u0639\u0627\u0644 \u0634\u062F. \u0627\u0632 \u0627\u06CC\u0646 \u067E\u0633 \u0641\u0642\u0637 \u062D\u0633\u0627\u0628 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0628\u0647 \u0627\u0645\u06A9\u0627\u0646\u0627\u062A \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u0633\u062A\u0631\u0633\u06CC \u062F\u0627\u0631\u062F." }, false);
    } else if (!ownerId) {
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0628\u0631\u0627\u06CC \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC\u060C \u0628\u0627\u06CC\u062F \u0627\u0632 \u0644\u06CC\u0646\u06A9 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u06A9\u0647 \u0645\u062F\u06CC\u0631 \u0633\u0627\u0645\u0627\u0646\u0647 \u0628\u0631\u0627\u06CC \u0634\u0645\u0627 \u0641\u0631\u0633\u062A\u0627\u062F\u0647 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u06A9\u0646\u06CC\u062F." }, false);
      return;
    }
  }
  const isGlobalAdmin = controlSuperAdminIds(env).includes(String(from.id));
  if (!isGlobalAdmin && !isProfileManager && (!ownerId || String(ownerId) !== String(from.id))) {
    if (cb) await telegram(tok, "answerCallbackQuery", { callback_query_id: cb.id, text: "\u0627\u06CC\u0646 \u0631\u0628\u0627\u062A \u0628\u0647 \u062D\u0633\u0627\u0628 \u062F\u06CC\u06AF\u0631\u06CC \u0645\u062A\u0635\u0644 \u0627\u0633\u062A.", show_alert: true }, false).catch(() => {
    });
    else await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0627\u06CC\u0646 \u0631\u0628\u0627\u062A \u0628\u0647 \u062D\u0633\u0627\u0628 \u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u06CC\u06AF\u0631\u06CC \u0645\u062A\u0635\u0644 \u0634\u062F\u0647 \u0627\u0633\u062A \u0648 \u0634\u0645\u0627 \u0627\u062C\u0627\u0632\u0647 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u0646\u062F\u0627\u0631\u06CC\u062F." }, false).catch(() => {
    });
    return;
  }
  env = Object.assign(Object.create(Object.getPrototypeOf(env)), env, { CONTROL_OWNER_ID: ownerId || String(from.id) });
  if (msg) {
    const powerText = String(msg.text || "").trim();
    if (powerText === PROFILE_ON_TEXT || powerText === PROFILE_OFF_TEXT) {
      const powerStore = await getProfiles(env);
      const powerProfile = powerStore.items[pid];
      if (!powerProfile) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "پروفایل پیدا نشد." }, false);
        return;
      }
      if (powerText === PROFILE_ON_TEXT && powerProfile.adminSuspended === true) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "⛔ این پروفایل توسط مدیریت سامانه تعلیق شده است و روشن‌کردن آن فقط با رفع تعلیق از پنل مدیریت امکان‌پذیر است.", ...profilePowerMarkup(false) }, false);
        return;
      }
      powerProfile.enabled = powerText === PROFILE_ON_TEXT;
      await putProfiles(env, powerStore);
      await env.BOT_KV.delete(`ctl-session:${pid}`);
      if (powerProfile.enabled) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "✅ پروفایل روشن شد. فعالیت آن تا زمان خاموش کردن دستی ادامه دارد.", ...profilePowerMarkup(true) }, false);
      } else {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "⏸ پروفایل خاموش شد. برای شروع دوباره، دکمه روشن کردن پروفایل را بزنید.", ...profilePowerMarkup(false) }, false);
      }
      return;
    }
    if (!await profileSessionActive(env, pid)) {
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "⏸ پروفایل خاموش است. ابتدا ربات را روشن کنید تا امکان استفاده از مدیریت و امکانات فعال شود.", ...profilePowerMarkup(false) }, false);
      return;
    }
    if (powerText === PROFILE_MENU_TEXT) {
      const v = await ctlProfilesView(env, from.id);
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: v.text, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
      return;
    }
    let manualState = null;
    try {
      manualState = JSON.parse(await env.BOT_KV.get(`manual:state:${from.id}`) || "null");
    } catch {
    }
    if (manualState && msg.media_group_id && !(msg.text && /^\/(?:start|cancel)(?:@\w+)?$/i.test(msg.text.trim()))) {
      if (!await canControlProfile(env, from.id, manualState.pid)) {
        await env.BOT_KV.delete(`manual:state:${from.id}`);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, false);
        return;
      }
      try {
        const view = await storeManualTelegramAlbum(env, from.id, msg, manualState.pid);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text }, false);
      } catch (e) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u274C " + String(e.message || e).slice(0, 300) }, false);
      }
      return;
    }
    if ((manualState?.step === "content" || manualState?.step === "caption" || manualState?.step === "media_collect") && !(msg.text && /^\/(?:start|cancel)(?:@\w+)?$/i.test(msg.text.trim()))) {
      if (!await canControlProfile(env, from.id, manualState.pid)) {
        await env.BOT_KV.delete(`manual:state:${from.id}`);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, false);
        return;
      }
      try {
        const view = await makeManualDraft(env, from.id, msg, manualState.pid, manualState);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text, parse_mode: "HTML", ...kbMarkup(view.kb) }, false);
      } catch (e) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u274C " + String(e.message || e).slice(0, 350) + "\n\u062F\u0648\u0628\u0627\u0631\u0647 \u0645\u062D\u062A\u0648\u0627 \u0631\u0627 \u0628\u0641\u0631\u0633\u062A \u06CC\u0627 /cancel \u0631\u0627 \u0628\u0631\u0627\u06CC \u0644\u063A\u0648 \u0628\u0632\u0646." }, false);
      }
      return;
    }
    let editState = null, inputState = null;
    try {
      editState = JSON.parse(await env.BOT_KV.get(`ctl-edit:${from.id}`) || "null");
      inputState = JSON.parse(await env.BOT_KV.get(`ctl-input:${from.id}`) || "null");
    } catch {
    }
    if (editState && msg.text && !/^\/(start|cancel)(?:@\w+)?$/i.test(msg.text.trim())) {
      if (!await canControlProfile(env, from.id, editState.pid)) {
        await env.BOT_KV.delete(`ctl-edit:${from.id}`);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, false);
        return;
      }
      try {
        const r = await applyAdminEditedText(env, from.id, msg.text);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: r?.error || "\u2705 \u0645\u062A\u0646 \u0648\u06CC\u0631\u0627\u06CC\u0634 \u0634\u062F." }, false);
      } catch (e) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0648\u06CC\u0631\u0627\u06CC\u0634 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F: " + String(e.message).slice(0, 250) }, false).catch(() => {
        });
      }
      return;
    }
    if (inputState && msg.text && !/^\/(start|cancel)(?:@\w+)?$/i.test(msg.text.trim())) {
      if (inputState.pid && !await canControlProfile(env, from.id, inputState.pid)) {
        await env.BOT_KV.delete(`ctl-input:${from.id}`);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, false);
        return;
      }
      const raw = String(msg.text || "").trim();
      try {
        const store = await getProfiles(env), p = store.items[inputState.pid];
        if (!p) throw new Error("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
        if (inputState.action === "feedAdd") {
          const urls = raw.split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean);
          if (!urls.length) throw new Error("آدرس RSS وارد نشده است.");
          const normalized = urls.map((value) => {
            let u;
            try { u = new URL(value); } catch { throw new Error(`آدرس نامعتبر است: ${value}`); }
            if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) throw new Error(`فقط آدرس عمومی HTTP/HTTPS مجاز است: ${value}`);
            u.hash = "";
            return u.toString();
          });
          const existing = Array.isArray(p.feeds) ? p.feeds : [];
          const next = [...new Set([...existing, ...normalized])];
          if (next.length > MAX_FEEDS) throw new Error(`حداکثر ${MAX_FEEDS} منبع برای هر پروفایل مجاز است؛ اکنون ${existing.length} منبع ثبت شده.`);
          p.feeds = next;
          await putProfiles(env, store);
          await env.BOT_KV.delete(`ctl-input:${from.id}`);
          const v = await ctlFeedsView(env, p.id);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: `✅ ${next.length - existing.length} منبع ذخیره شد.\n\n${v.text}`, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
          return;
        }
        if (inputState.action === "baleChannels") {
          const parsed = raw.split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
            const v = balePublicUsername(x);
            if (!v) throw new Error(`شناسه کانال بله نامعتبر است: ${x}`);
            return `https://ble.ir/${v}`;
          });
          if (!parsed.length) throw new Error("شناسه کانال بله وارد نشده است.");
          const field = (p.sourceChannelsByPlatform ||= {}).bale ||= [];
          const next = [...new Set([...field, ...parsed])];
          if (next.length > 5) throw new Error("حداکثر ۵ کانال بله برای هر پروفایل مجاز است.");
          p.sourceChannelsByPlatform.bale = next;
          await putProfiles(env, store);
          await env.BOT_KV.delete(`ctl-input:${from.id}`);
          const v = await ctlChannelsView(env, p.id);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: `✅ ${next.length - field.length} کانال بله ذخیره شد.\n\n${v.text}`, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
          return;
        }
        if (inputState.action === "channels" || inputState.action === "eitaaChannels") {
          const isEitaa = inputState.action === "eitaaChannels";
          const platformLabel = isEitaa ? "ایتا" : "تلگرام";
          const parsed = raw.split(/[\s,،;]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
            let v = x;
            if (isEitaa) v = v.replace(/^https?:\/\/(?:www\.)?eitaa\.com\/(?:s\/)?/i, "");
            else v = v.replace(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?/i, "");
            v = v.replace(/[?#].*$/, "").replace(/\/\d+.*$/, "").replace(/\/+$/, "").replace(/^@/, "");
            if (!/^[A-Za-z0-9_]{3,64}$/.test(v)) throw new Error(`شناسه نامعتبر برای کانال ${platformLabel}: ${x}`);
            return isEitaa ? v : "@" + v;
          });
          if (!parsed.length) throw new Error("شناسه کانال وارد نشده است.");
          const field = isEitaa ? ((p.sourceChannelsByPlatform ||= {}).eitaa ||= []) : (p.sourceChannels ||= []);
          const next = [...new Set([...field, ...parsed].map(x => String(x)))];
          if (next.length > 5) throw new Error(`حداکثر ۵ کانال ${platformLabel} برای هر پروفایل مجاز است.`);
          if (isEitaa) p.sourceChannelsByPlatform.eitaa = next; else p.sourceChannels = next;
          await putProfiles(env, store);
          await env.BOT_KV.delete(`ctl-input:${from.id}`);
          const v = await ctlChannelsView(env, p.id);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: `✅ ${parsed.length} کانال ${platformLabel} ذخیره شد.\n\n${v.text}`, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
          return;
        }
        if (inputState.action === "routes") {
          const routes = { ...p.sourceChannelRoutes || {} };
          for (const line of raw.split(/\r?\n/)) {
            if (!line.trim()) continue;
            const m = line.match(/^\s*([^=|]+?)\s*(?:=|\|)\s*(.*?)\s*$/);
            if (!m) throw new Error("\u0642\u0627\u0644\u0628 \u0647\u0631 \u062E\u0637 \u0628\u0627\u06CC\u062F channel = tg,bale \u0628\u0627\u0634\u062F.");
            let key = m[1].trim().replace(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?/i, "").replace(/[?#].*$/, "").replace(/\/\d+.*$/, "").replace(/\/+$/, "");
            if (!key.startsWith("-100")) key = key.startsWith("@") ? key.toLowerCase() : "@" + key.toLowerCase();
            const ids = m[2].split(/[,،\s]+/).filter(Boolean);
            if (!ids.length || ids.some((x) => !PLATS.includes(x))) throw new Error(`\u0645\u0642\u0635\u062F \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0628\u0631\u0627\u06CC ${key}. \u0645\u0642\u0635\u062F\u0647\u0627: ${PLATS.join(", ")}`);
            if (!(p.sourceChannels || []).some((x) => String(x).toLowerCase() === key)) throw new Error(`\u06A9\u0627\u0646\u0627\u0644 ${key} \u062F\u0631 \u0641\u0647\u0631\u0633\u062A \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627 \u0646\u06CC\u0633\u062A\u061B \u0627\u0628\u062A\u062F\u0627 \u0622\u0646 \u0631\u0627 \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646\u06CC\u062F.`);
            routes[key] = [...new Set(ids)];
          }
          p.sourceChannelRoutes = routes;
          await putProfiles(env, store);
          await env.BOT_KV.delete(`ctl-input:${from.id}`);
          const v = await ctlChannelsView(env, p.id);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u2705 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0630\u062E\u06CC\u0631\u0647 \u0634\u062F.\n\n" + v.text, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
          return;
        }
        if (inputState.action === "plans") {
          const cur = await getPlans(env), next = { tiers: { ...cur.tiers }, days: { ...cur.days } };
          for (const part of raw.split(/[\s,،]+/)) {
            if (!part) continue;
            const m = part.match(/^(bronze|silver|gold|m1|m3|m6|y1)\s*=\s*(\d+)$/i);
            if (!m) throw new Error("\u0642\u0627\u0644\u0628 \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A\u061B \u0646\u0645\u0648\u0646\u0647: bronze=5 m1=30");
            const k = m[1].toLowerCase(), n = Number(m[2]);
            if (n < 1 || n > (["m1", "m3", "m6", "y1"].includes(k) ? 3650 : 1e5)) throw new Error("\u0639\u062F\u062F \u0648\u0627\u0631\u062F\u0634\u062F\u0647 \u062E\u0627\u0631\u062C \u0627\u0632 \u0645\u062D\u062F\u0648\u062F\u0647 \u0645\u062C\u0627\u0632 \u0627\u0633\u062A.");
            if (["m1", "m3", "m6", "y1"].includes(k)) next.days[k] = n;
            else next.tiers[k] = n;
          }
          await env.BOT_KV.put("settings:plans", JSON.stringify(next));
          await env.BOT_KV.delete(`ctl-input:${from.id}`);
          const v = await ctlPlansView(env);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u2705 \u067E\u0644\u0646\u200C\u0647\u0627 \u0630\u062E\u06CC\u0631\u0647 \u0634\u062F.\n\n" + v.text, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
          return;
        }
      } catch (e) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u274C " + String(e.message).slice(0, 350) + "\n\u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel \u0631\u0627 \u0628\u0641\u0631\u0633\u062A\u06CC\u062F." }, false);
        return;
      }
    }
    if (msg.text && /^\/cancel(?:@\w+)?$/i.test(msg.text.trim())) {
      await env.BOT_KV.delete(`ctl-edit:${from.id}`);
      await env.BOT_KV.delete(`ctl-input:${from.id}`);
      await env.BOT_KV.delete(`manual:state:${from.id}`);
      await env.BOT_KV.delete(`manual:draft:${from.id}`);
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u0639\u0645\u0644\u06CC\u0627\u062A \u0644\u063A\u0648 \u0634\u062F." }, false);
      return;
    }
    try {
      const v = await ctlProfilesView(env, from.id);
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: v.text, ...profilePowerMarkup(await profileSessionActive(env, pid)) }, false);
    } catch (e) {
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u062E\u0637\u0627 \u062F\u0631 \u0633\u0627\u062E\u062A \u0645\u0646\u0648: " + String(e.message).slice(0, 250) }, false).catch(() => {
      });
    }
    return;
  }
  const d = String(cb.data || ""), ans = /* @__PURE__ */ __name((text) => telegram(tok, "answerCallbackQuery", { callback_query_id: cb.id, ...text ? { text } : {} }, false).catch(() => {
  }), "ans");
  if (!await profileSessionActive(env, pid) && !d.startsWith("pt:")) return await ans("ابتدا ربات را روشن کنید.");
  const profileCb = d.match(/^(?:p|ch|st|run|q|pqa|pqac|mdp|ca|rt|cm|pt|cp|cr|rd|a|r|e|m|od|oa|fadd|fdel|ba|bl|sp|sr|srt|srf|srb|dlqr):([^:]+)/);
  if (profileCb && !await canControlProfile(env, from.id, profileCb[1])) return await ans("\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
  if (["ov", "pl", "pe", "us"].includes(d) && !await canUseGlobalControl(env, from.id)) return await ans("\u0627\u06CC\u0646 \u0628\u062E\u0634 \u0641\u0642\u0637 \u0628\u0631\u0627\u06CC \u0645\u062F\u06CC\u0631 \u0627\u0635\u0644\u06CC \u062F\u0631 \u062F\u0633\u062A\u0631\u0633 \u0627\u0633\u062A.");
  const edit = /* @__PURE__ */ __name(async (v) => {
    try {
      await telegram(tok, "editMessageText", { chat_id: chat.id, message_id: cb.message.message_id, text: v.text, parse_mode: "HTML", ...kbMarkup(v.kb) }, false);
    } catch (e) {
      if (!/not modified/i.test(e.message)) throw e;
    }
  }, "edit");
  try {
    if (d.startsWith("dlqr:")) {
      const [, pid2, key] = d.split(":");
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const retryOwner = await acquireCronLock(env);
      if (!retryOwner) return await ans("یک اجرای دیگر در حال پردازش صف است؛ چند لحظه دیگر دوباره تلاش کنید.");
      const retryHeartbeat = startCronLockHeartbeat(env, retryOwner);
      let retried;
      try {
        retried = await retryOutboxDeadLetter(env, p, key);
        retryHeartbeat.assert();
      } finally {
        await retryHeartbeat.stop();
        await releaseCronLock(env, retryOwner);
      }
      if (!retried.ok) return await ans(retried.message);
      await edit({
        text: `<b>خبر به صف انتشار بازگردانده شد</b>\n${esc(String(retried.item.title || "بدون عنوان").slice(0, 220))}\n\nمقصدهای موفق قبلی دوباره ارسال نمی‌شوند. مقصدهای ناموفق و مقصدهایی که وضعیت آن‌ها نامشخص بوده، پس از بررسی شما دوباره در صف قرار گرفتند.`,
        kb: [[{ text: "▶️ اجرای فوری پروفایل", callback_data: `run:${pid2}` }, { text: "↩️ بازگشت", callback_data: `p:${pid2}` }]]
      });
      return await ans("خبر پس از بررسی به صف برگشت.");
    }
    if (d === "n") return await ans();
    if (d === "h") {
      await edit(await ctlProfilesView(env, from.id));
      return await ans();
    }
    if (d === "md") {
      await edit(await manualProfilesView(env, from.id));
      return await ans();
    }
    if (d.startsWith("mdp:")) {
      const pid2 = d.slice(4), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      await env.BOT_KV.delete(`manual:draft:${from.id}`);
      await env.BOT_KV.put(`manual:state:${from.id}`, JSON.stringify({ step: "content", pid: pid2 }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: `\u270D\uFE0F \u0645\u062D\u062A\u0648\u0627\u06CC \u062E\u0628\u0631 \u0631\u0627 \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \xAB${p.name}\xBB \u0628\u0641\u0631\u0633\u062A.

\u2022 \u0645\u062A\u0646 \u0633\u0627\u062F\u0647: \u062E\u0637 \u0627\u0648\u0644 \u062A\u06CC\u062A\u0631 \u0648 \u062E\u0637\u0648\u0637 \u0628\u0639\u062F\u06CC \u0645\u062A\u0646 \u062E\u0628\u0631 \u0628\u0627\u0634\u062F.
\u2022 \u06CC\u06A9 \u0639\u06A9\u0633/\u0648\u06CC\u062F\u06CC\u0648 \u0631\u0627 \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0647\u0645\u0631\u0627\u0647 \u06A9\u067E\u0634\u0646 \u0628\u0641\u0631\u0633\u062A\u06CC.
\u2022 \u0628\u0631\u0627\u06CC \u0622\u0644\u0628\u0648\u0645 \u062A\u0644\u06AF\u0631\u0627\u0645\u060C \u0686\u0646\u062F \u0639\u06A9\u0633/\u0648\u06CC\u062F\u06CC\u0648 \u0631\u0627 \u0628\u0647\u200C\u0635\u0648\u0631\u062A \u0622\u0644\u0628\u0648\u0645 \u0628\u0641\u0631\u0633\u062A\u061B \u0633\u067E\u0633 \u06A9\u067E\u0634\u0646 \u0631\u0627 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0645\u062A\u0646\u06CC \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646.
\u2022 \u0647\u0645\u0686\u0646\u06CC\u0646 \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0641\u0627\u06CC\u0644\u200C\u0647\u0627 \u0631\u0627 \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0628\u0641\u0631\u0633\u062A\u06CC \u0648 \u062F\u0631 \u067E\u0627\u06CC\u0627\u0646 \u06A9\u067E\u0634\u0646 \u0631\u0627 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC.
\u2022 \u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0641\u0627\u06CC\u0644 \u0648 \u0645\u062C\u0645\u0648\u0639\u0627\u064B \u06F4\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A\u061B \u0639\u06A9\u0633 \u0647\u0631\u06A9\u062F\u0627\u0645 \u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0648 \u0648\u06CC\u062F\u06CC\u0648 \u0647\u0631\u06A9\u062F\u0627\u0645 \u062D\u062F\u0627\u06A9\u062B\u0631 \u06F2\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A.

\u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel \u0631\u0627 \u0628\u0641\u0631\u0633\u062A.` }, false);
      return await ans("\u0645\u0646\u062A\u0638\u0631 \u062F\u0631\u06CC\u0627\u0641\u062A \u062E\u0628\u0631 \u0647\u0633\u062A\u0645.");
    }
    if (d.startsWith("mdt:")) {
      const id = d.slice(4);
      if (!PLATS.includes(id)) return await ans("\u0645\u0642\u0635\u062F \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A.");
      const key = `manual:draft:${from.id}`;
      let draft = null;
      try {
        draft = JSON.parse(await env.BOT_KV.get(key) || "null");
      } catch {
      }
      if (!draft) return await ans("\u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      if (!await canControlProfile(env, from.id, draft.pid)) return await ans("\u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0647 \u0634\u0646\u0627\u0633\u0647 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0634\u0645\u0627 \u0627\u062E\u062A\u0635\u0627\u0635 \u062F\u0627\u062F\u0647 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
      if (!draft.available.includes(id)) return await ans("\u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.");
      draft.selected = draft.selected.includes(id) ? draft.selected.filter((x) => x !== id) : [...draft.selected, id];
      await env.BOT_KV.put(key, JSON.stringify(draft), { expirationTtl: 7200 });
      await edit(await manualDraftView(env, from.id));
      return await ans();
    }
    if (d === "mdcancel") {
      await env.BOT_KV.delete(`manual:draft:${from.id}`);
      await edit({ text: "\u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u0644\u063A\u0648 \u0634\u062F.", kb: [[{ text: "\u270D\uFE0F \u0627\u0631\u0633\u0627\u0644 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC", callback_data: "md" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] });
      return await ans("\u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u062D\u0630\u0641 \u0634\u062F.");
    }
    if (d === "mdpub" || d === "mdretry") {
      try {
        const out = await publishManualDraft(env, from.id, d === "mdretry");
        const lines = out.results.map((x) => `${x.ok ? "\u2705" : "\u274C"} ${LABELS[x.id]}: ${esc(x.message)}`);
        if (out.failed.length) {
          await edit({ text: "<b>\u0646\u062A\u06CC\u062C\u0647 \u0627\u0631\u0633\u0627\u0644 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC</b>\n" + lines.join("\n") + "\n\n\u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 \u0627\u0646\u062A\u062E\u0627\u0628 \u0634\u062F\u0647\u200C\u0627\u0646\u062F\u061B \u0628\u0631\u0627\u06CC \u062A\u0644\u0627\u0634 \u062F\u0648\u0628\u0627\u0631\u0647 \u062F\u06A9\u0645\u0647 \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0627 \u0628\u0632\u0646.", kb: out.retryView.kb });
        } else {
          await edit({ text: "<b>\u0627\u0646\u062A\u0634\u0627\u0631 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u0627\u0646\u062C\u0627\u0645 \u0634\u062F</b>\n" + lines.join("\n"), kb: [[{ text: "\u270D\uFE0F \u0627\u0631\u0633\u0627\u0644 \u062E\u0628\u0631 \u062F\u06CC\u06AF\u0631", callback_data: "md" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] });
        }
      } catch (e) {
        await ans(String(e.message || e).slice(0, 180));
      }
      return;
    }
    if (d === "ov") {
      await edit(await ctlOverviewView(env, from.id));
      return await ans();
    }
    if (d === "pl") {
      await edit(await ctlPlansView(env));
      return await ans();
    }
    if (d === "pe") {
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: "plans", pid: "global" }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u{1F9FE} \u0627\u0639\u062F\u0627\u062F \u067E\u0644\u0646\u200C\u0647\u0627 \u0631\u0627 \u062F\u0631 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0628\u0641\u0631\u0633\u062A\u06CC\u062F. \u0646\u0645\u0648\u0646\u0647:\nbronze=5 silver=10 gold=20 m1=30 m3=90 m6=180 y1=365\n\u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel" }, false);
      return await ans("\u0645\u0646\u062A\u0638\u0631 \u0627\u0639\u062F\u0627\u062F \u067E\u0644\u0646\u200C\u0647\u0627 \u0647\u0633\u062A\u0645.");
    }
    if (d === "cs") {
      if (!env.CONTROL_BOT_TOKEN) {
        await edit({ text: "\u274C \u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062A\u0646\u0638\u06CC\u0645 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.", kb: [[{ text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] });
        return await ans();
      }
      const me = await telegram(tok, "getMe", {}, false), w = await telegram(tok, "getWebhookInfo", {}, false);
      const parts = [`\u0631\u0628\u0627\u062A: @${me.username || "\u0646\u0627\u0645\u0634\u062E\u0635"}`, w.url ? "\u0648\u0628\u200C\u0647\u0648\u06A9 \u062B\u0628\u062A \u0634\u062F\u0647 \u0627\u0633\u062A." : "\u26A0 \u0648\u0628\u200C\u0647\u0648\u06A9 \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A.", `\u062A\u0639\u062F\u0627\u062F \u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC\u200C\u0647\u0627\u06CC \u0645\u0646\u062A\u0638\u0631: ${w.pending_update_count || 0}`];
      if (w.last_error_message) parts.push("\u0622\u062E\u0631\u06CC\u0646 \u062E\u0637\u0627: " + String(w.last_error_message).slice(0, 500));
      parts.push("\u0627\u06CC\u0646 \u0631\u0628\u0627\u062A \u0641\u0642\u0637 \u0628\u0647 \u062D\u0633\u0627\u0628 \u0645\u0634\u062A\u0631\u06CC \u0645\u062A\u0635\u0644 \u0627\u0633\u062A\u061B \u0645\u062F\u06CC\u0631 \u06A9\u0644 \u0627\u0632 \u067E\u0646\u0644 \u0645\u0631\u06A9\u0632\u06CC \u0645\u062F\u06CC\u0631\u06CC\u062A \u0645\u06CC\u200C\u06A9\u0646\u062F.");
      await edit({ text: "\u{1F916} <b>\u0648\u0636\u0639\u06CC\u062A \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A</b>\n" + parts.map(esc).join("\n"), kb: [[{ text: "\u{1F504} \u0628\u0631\u0631\u0633\u06CC \u062F\u0648\u0628\u0627\u0631\u0647", callback_data: "cs" }, { text: "\u{1F3E0} \u0645\u0646\u0648\u06CC \u0627\u0635\u0644\u06CC", callback_data: "h" }]] });
      return await ans();
    }
    if (d.startsWith("oq:")) {
      await edit(await ctlOutboxView(env, d.slice(3)));
      return await ans();
    }
    if (d.startsWith("od:")) {
      const [, pid2, plat] = d.split(":");
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      await env.BOT_KV.put(`ctl-outbox-confirm:${from.id}`, JSON.stringify({ pid: pid2, plat }), { expirationTtl: 300 });
      return await edit({ text: `\u26A0\uFE0F \u062D\u0630\u0641 \u062E\u0628\u0631\u0647\u0627\u06CC \u0635\u0641 \u0645\u0642\u0635\u062F ${LABELS[plat] || plat}
\u0641\u0642\u0637 \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u0627\u0632 \u062E\u0628\u0631\u0647\u0627\u06CC \u0635\u0641 \u062D\u0630\u0641 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u062F\u06CC\u06AF\u0631 \u062D\u0641\u0638 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F. \u0627\u062F\u0627\u0645\u0647 \u0645\u06CC\u200C\u062F\u0647\u06CC\u062F\u061F`, kb: [[{ text: "\u{1F5D1} \u0628\u0644\u0647\u060C \u062D\u0630\u0641 \u0634\u0648\u062F", callback_data: "odc" }, { text: "\u0627\u0646\u0635\u0631\u0627\u0641", callback_data: "oq:" + pid2 }]] });
    }
    if (d === "odc") {
      let c = null;
      try {
        c = JSON.parse(await env.BOT_KV.get(`ctl-outbox-confirm:${from.id}`) || "null");
      } catch {
      }
      ;
      if (!c) return await ans("\u062F\u0631\u062E\u0648\u0627\u0633\u062A \u062D\u0630\u0641 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A.");
      await env.BOT_KV.delete(`ctl-outbox-confirm:${from.id}`);
      const p = (await getProfiles(env)).items[c.pid];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const n = await clearOutbox(env, p, c.plat);
      await edit(await ctlOutboxView(env, c.pid));
      return await ans(`${n} \u062E\u0628\u0631 \u0627\u0632 \u0635\u0641 \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u062D\u0630\u0641 \u0634\u062F.`);
    }
    if (d.startsWith("oa:")) {
      const pid2 = d.slice(3), p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      await env.BOT_KV.put(`ctl-outbox-confirm:${from.id}`, JSON.stringify({ pid: pid2, all: true }), { expirationTtl: 300 });
      return await edit({ text: `\u26A0\uFE0F \u0647\u0645\u0647 ${((await getState(env, pid2)).ob || []).length} \u062E\u0628\u0631 \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062D\u0630\u0641 \u0634\u0648\u0646\u062F\u061F \u0627\u06CC\u0646 \u06A9\u0627\u0631 \u0642\u0627\u0628\u0644 \u0628\u0627\u0632\u06AF\u0634\u062A \u0646\u06CC\u0633\u062A.`, kb: [[{ text: "\u{1F5D1} \u0628\u0644\u0647\u060C \u062D\u0630\u0641 \u0647\u0645\u0647", callback_data: "oac" }, { text: "\u0627\u0646\u0635\u0631\u0627\u0641", callback_data: "oq:" + pid2 }]] });
    }
    if (d === "oac") {
      let c = null;
      try {
        c = JSON.parse(await env.BOT_KV.get(`ctl-outbox-confirm:${from.id}`) || "null");
      } catch {
      }
      ;
      if (!c || !c.all) return await ans("\u062F\u0631\u062E\u0648\u0627\u0633\u062A \u062D\u0630\u0641 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A.");
      await env.BOT_KV.delete(`ctl-outbox-confirm:${from.id}`);
      const p = (await getProfiles(env)).items[c.pid];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const n = await clearOutbox(env, p);
      await edit(await ctlOutboxView(env, c.pid));
      return await ans(`${n} \u062E\u0628\u0631 \u0627\u0632 \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 \u062D\u0630\u0641 \u0634\u062F.`);
    }
    if (d.startsWith("ba:")) {
      const pid2 = d.slice(3), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      if (((p.sourceChannelsByPlatform || {}).bale || []).length >= 5) return await ans("حداکثر ۵ کانال بله مجاز است.");
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: "baleChannels", pid: pid2 }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "لینک عمومی یا شناسه کانال بله را بفرستید؛ هر کانال در یک خط. نمونه: https://ble.ir/username یا @username\nبرای لغو /cancel" }, false);
      return await ans("منتظر کانال بله هستم.");
    }
    if (d.startsWith("bl:")) {
      const [, pid2, idx] = d.split(":"), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const list = ((p.sourceChannelsByPlatform ||= {}).bale ||= []), i = Number(idx), removed = list[i];
      if (!removed) return await ans("کانال بله پیدا نشد.");
      list.splice(i, 1);
      const uname = balePublicUsername(removed);
      await env.BOT_KV.delete(`srcpoll:v1:${pid2}:bale:${uname}`).catch((e) => logError(env, "source-meta", e));
      let meta = {}; try { meta = JSON.parse(await env.BOT_KV.get(`public-src-meta:${pid2}`) || "{}"); } catch {}
      delete meta["bale:" + uname];
      await env.BOT_KV.put(`public-src-meta:${pid2}`, JSON.stringify(meta), { expirationTtl: 2592000 }).catch((e) => logError(env, "source-meta", e));
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans("کانال بله از منابع این پروفایل حذف شد.");
    }
    if (d.startsWith("fadd:")) {
      const pid2 = d.slice(5), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      if ((p.feeds || []).length >= MAX_FEEDS) return await ans(`حداکثر ${MAX_FEEDS} منبع RSS مجاز است.`);
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: "feedAdd", pid: pid2 }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: `آدرس RSS یا صفحه خبر را بفرستید.\nهر آدرس در یک خط؛ حداکثر ${MAX_FEEDS} منبع برای هر پروفایل.\nنمونه: https://example.com/rss\nبرای لغو /cancel` }, false);
      return await ans("منتظر آدرس منبع هستم.");
    }
    if (d.startsWith("fdel:")) {
      const [, pid2, fid] = d.split(":"), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      let matched = "";
      for (const u of (p.feeds || [])) if (await fidOf(u) === fid) { matched = u; break; }
      if (!matched) return await ans("این منبع دیگر در پروفایل وجود ندارد.");
      await env.BOT_KV.put(`ctl-feed-delete:${from.id}`, JSON.stringify({ pid: pid2, fid }), { expirationTtl: 300 });
      return await edit({ text: `آیا منبع زیر از پروفایل «${esc(p.name)}» حذف شود؟\n\n<code>${esc(matched)}</code>\n\nحذف منبع، تنظیم حالت انتشار آن را نیز پاک می‌کند.`, kb: [[{ text: "🗑 بله، حذف شود", callback_data: "fdelc" }, { text: "انصراف", callback_data: `p:${pid2}` }]] });
    }
    if (d === "fdelc") {
      let c = null;
      try { c = JSON.parse(await env.BOT_KV.get(`ctl-feed-delete:${from.id}`) || "null"); } catch {}
      if (!c) return await ans("درخواست حذف منقضی شده است.");
      await env.BOT_KV.delete(`ctl-feed-delete:${from.id}`);
      if (!await canControlProfile(env, from.id, c.pid)) return await ans("دسترسی به این پروفایل ندارید.");
      const store = await getProfiles(env), p = store.items[c.pid];
      if (!p) return await ans("پروفایل پیدا نشد.");
      let removed = "";
      for (const u of (p.feeds || [])) if (await fidOf(u) === c.fid) { removed = u; break; }
      if (!removed) return await ans("منبع قبلاً حذف شده است.");
      p.feeds = (p.feeds || []).filter((u) => u !== removed);
      p.manual = (p.manual || []).filter((u) => u !== removed);
      p.off = (p.off || []).filter((u) => u !== removed);
      p.fullFeeds = (p.fullFeeds || []).filter((u) => u !== removed);
      p.linkFeeds = (p.linkFeeds || []).filter((u) => u !== removed);
      if (p.feedNames) delete p.feedNames[removed];
      await putProfiles(env, store);
      await resumeFeeds(env, p.id, [removed]);
      await edit(await ctlFeedsView(env, p.id));
      return await ans("منبع RSS حذف شد.");
    }
    if (d.startsWith("p:")) {
      await edit(await ctlFeedsView(env, d.slice(2)));
      return await ans();
    }
    if (d.startsWith("ch:")) {
      await edit(await ctlChannelsView(env, d.slice(3)));
      return await ans();
    }
    if (d.startsWith("cp:")) {
      const pid2 = d.slice(3);
      // Dismiss the Telegram callback spinner immediately; the actual polling can take time.
      await ans();
      try {
        // Manual channel polling must own the same distributed Cron lease as scheduled runs.
        // Without this owner, the per-source finally block cannot renew the lock.
        const pollOwner = await acquireCronLock(env);
        let result;
        if (!pollOwner) {
          result = { checked: 0, received: 0, seeded: 0, errors: [], skipped: ["یک نوبت پایش دیگر در حال اجراست؛ این درخواست دستی برای جلوگیری از هم‌پوشانی اجرا نشد."] };
        } else {
          const pollHeartbeat = startCronLockHeartbeat(env, pollOwner);
          try {
            result = await pollPublicSourceChannels(env, pid2, pollHeartbeat.assert, pollHeartbeat.checkpoint);
            pollHeartbeat.assert();
          } finally {
            await pollHeartbeat.stop();
            await releaseCronLock(env, pollOwner);
          }
        }
        await edit(await ctlChannelsView(env, pid2));
        const summary = result || { checked: 0, received: 0, seeded: 0, errors: [], skipped: [] };
        const parts = [`پایش تمام شد؛ کانال بررسی‌شده: ${summary.checked || 0}`, `پست تازه دریافت‌شده: ${summary.received || 0}`, `ثبت اولیه شناسه‌ها: ${summary.seeded || 0}`];
        if (summary.skipped?.length) parts.push(`موارد اجرا‌نشده: ${summary.skipped.join("؛ ").slice(0, 900)}`);
        if (summary.errors?.length) parts.push(`خطاها: ${summary.errors.join("؛ ").slice(0, 1800)}`);
        if (!summary.checked && !summary.skipped?.length) parts.push("هیچ کانال معتبری در تنظیمات این پروفایل پیدا نشد.");
        // A callback answer is only a short toast and cannot reliably display a long report.
        // Send the complete result as a normal chat message instead.
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: parts.join("\n").slice(0, 3900) }, false);
        return;
      } catch (e) {
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: "خطا هنگام پایش کانال‌ها: " + String(e?.message || e).slice(0, 1000) }, false).catch(() => {});
        return;
      }
    }
    if (d.startsWith("st:")) {
      await edit(await ctlStatsView(env, d.slice(3)));
      return await ans();
    }
    if (d.startsWith("ea:")) {
      const pid2 = d.slice(3);
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const list = (p.sourceChannelsByPlatform || {}).eitaa || [];
      if (list.length >= 5) return await ans("حداکثر ۵ کانال ایتا برای این پروفایل مجاز است.");
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: "eitaaChannels", pid: pid2 }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "لینک عمومی یا @username کانال ایتا را بفرستید؛ حداکثر ۵ کانال و هر کانال در یک خط. نمونه: https://eitaa.com/akharinkhabar\nبرای لغو /cancel" }, false);
      return await ans("منتظر لینک کانال ایتا هستم.");
    }
    if (d.startsWith("er:")) {
      const [, pid2, idx] = d.split(":");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      p.sourceChannelsByPlatform = p.sourceChannelsByPlatform || {};
      p.sourceChannelsByPlatform.eitaa = p.sourceChannelsByPlatform.eitaa || [];
      const i = Number(idx), ch = p.sourceChannelsByPlatform.eitaa[i];
      if (!ch) return await ans("کانال ایتا پیدا نشد.");
      const removed = p.sourceChannelsByPlatform.eitaa.splice(i, 1)[0];
      const uname = String(removed).replace(/^@/, "").toLowerCase();
      await env.BOT_KV.delete(`srcpoll:v1:${pid2}:eitaa:${uname}`).catch((e) => logError(env, "source-meta", e));
      let meta = {}; try { meta = JSON.parse(await env.BOT_KV.get(`public-src-meta:${pid2}`) || "{}"); } catch {}
      delete meta["eitaa:" + uname];
      await env.BOT_KV.put(`public-src-meta:${pid2}`, JSON.stringify(meta), { expirationTtl: 2592000 }).catch((e) => logError(env, "source-meta", e));
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans("کانال ایتا از منابع این پروفایل حذف شد.");
    }
    if (d.startsWith("ca:")) {
      const [, pid2, platformRaw] = d.split(":");
      const platform = platformRaw === "eitaa" ? "eitaa" : "tg";
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const existing = platform === "tg" ? (p.sourceChannels || []) : ((p.sourceChannelsByPlatform || {}).eitaa || []);
      if (existing.length >= 5) return await ans(platform === "tg" ? "حداکثر ۵ کانال تلگرام برای این پروفایل مجاز است." : "حداکثر ۵ کانال ایتا برای این پروفایل مجاز است.");
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: platform === "tg" ? "channels" : "eitaaChannels", pid: pid2 }), { expirationTtl: 1800 });
      const prompt = platform === "tg"
        ? "لینک عمومی یا @username کانال تلگرام را بفرستید. حداکثر ۵ کانال؛ هر کانال در یک خط. نمونه: https://t.me/farsna یا @farsna"
        : "لینک عمومی یا @username کانال ایتا را بفرستید. حداکثر ۵ کانال؛ هر کانال در یک خط. نمونه: https://eitaa.com/akharinkhabar یا @akharinkhabar";
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: prompt + "\nبرای لغو /cancel" }, false);
      return await ans("منتظر لینک کانال هستم.");
    }
    if (d.startsWith("cr:")) {
      const [, pid2, idx] = d.split(":");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      const i = Number(idx), ch = p.sourceChannels?.[i];
      if (!ch) return await ans("\u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      p.sourceChannels.splice(i, 1);
      const keys = [String(ch).toLowerCase(), String(ch).replace(/^@/, "").toLowerCase()];
      for (const k of keys) delete p.sourceChannelRoutes?.[k];
      const uname = String(ch).replace(/^@/, "").toLowerCase();
      await env.BOT_KV.delete(`srcpoll:v1:${pid2}:tg:${uname}`).catch((e) => logError(env, "source-meta", e));
      let meta = {}; try { meta = JSON.parse(await env.BOT_KV.get(`public-src-meta:${pid2}`) || "{}"); } catch {}
      delete meta["tg:" + uname];
      await env.BOT_KV.put(`public-src-meta:${pid2}`, JSON.stringify(meta), { expirationTtl: 2592000 }).catch((e) => logError(env, "source-meta", e));
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans("کانال و مسیر اختصاصی آن حذف شد.");
    }
    if (d.startsWith("rd:")) {
      const [, pid2, idx] = d.split(":");
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const ch = p.sourceChannels?.[Number(idx)];
      if (!ch) return await ans("\u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const keys = [String(ch).toLowerCase(), String(ch).replace(/^@/, "").toLowerCase()];
      for (const k of keys) delete p.sourceChannelRoutes?.[k];
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans("\u0645\u0642\u0635\u062F \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u062D\u0630\u0641 \u0634\u062F\u061B \u06A9\u0627\u0646\u0627\u0644 \u0628\u0647 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u067E\u06CC\u0634\u200C\u0641\u0631\u0636 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0631\u0645\u06CC\u200C\u06AF\u0631\u062F\u062F.");
    }
    if (d.startsWith("rt:")) {
      const pid2 = d.slice(3);
      await env.BOT_KV.put(`ctl-input:${from.id}`, JSON.stringify({ action: "routes", pid: pid2 }), { expirationTtl: 1800 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u{1F3AF} \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0631\u0627 \u0647\u0631 \u062E\u0637 \u062C\u062F\u0627 \u0628\u0641\u0631\u0633\u062A\u06CC\u062F\u061B \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0642\u0628\u0644\u06CC \u0628\u0627 \u062E\u0637\u0648\u0637 \u062C\u062F\u06CC\u062F \u0627\u062F\u063A\u0627\u0645 \u0645\u06CC\u200C\u0634\u0648\u062F.\n\u0646\u0645\u0648\u0646\u0647:\n@source_one = tg,bale\n-1001234567890 = eitaa,rubika\n\u0634\u0646\u0627\u0633\u0647\u200C\u0647\u0627: tg,bale,eitaa,rubika,wa\n\u0628\u0631\u0627\u06CC \u062D\u0630\u0641 \u0645\u0633\u06CC\u0631 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u06CC\u06A9 \u06A9\u0627\u0646\u0627\u0644\u060C \u0622\u0646 \u0631\u0627 \u0627\u0632 \u067E\u0646\u0644 \u0648\u0628 \u067E\u0627\u06A9 \u06A9\u0646\u06CC\u062F\u061B \u06CC\u0627 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u067E\u06CC\u0634\u200C\u0641\u0631\u0636 \u0647\u0645\u0647 \u0641\u0639\u0627\u0644\u200C\u0647\u0627 \u0631\u0627 \u0628\u0627 \u062D\u0630\u0641 \u0645\u0633\u06CC\u0631 \u062F\u0631 \u067E\u0646\u0644 \u062A\u0646\u0638\u06CC\u0645 \u06A9\u0646\u06CC\u062F.\n\u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel" }, false);
      return await ans("\u0645\u0646\u062A\u0638\u0631 \u0645\u0633\u06CC\u0631\u0647\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u0647\u0633\u062A\u0645.");
    }
    if (d.startsWith("sp:")) {
      const [, pid2, platform, idxRaw] = d.split(":");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      const i = Number(idxRaw);
      const list = platform === "tg" ? (p.sourceChannels || [])
        : (((p.sourceChannelsByPlatform || {})[platform]) || []);
      const channel = list[i];
      if (!channel) return await ans("کانال پیدا نشد؛ فهرست را تازه‌سازی کنید.");
      if (!p.sourceChannelPaused || typeof p.sourceChannelPaused !== "object") p.sourceChannelPaused = {};
      const key = sourcePauseIdentity(platform, channel);
      p.sourceChannelPaused[key] = p.sourceChannelPaused[key] !== true;
      store.items[pid2] = p;
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans(p.sourceChannelPaused[key] ? "دریافت از این کانال متوقف شد." : "دریافت از این کانال از سر گرفته شد.");
    }
    if (d.startsWith("cm:")) {
      const [, pid2, c] = d.split(":");
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      p.sourceChannelMode = c === "o" ? "off" : c === "a" ? "auto" : "manual";
      const store = await getProfiles(env);
      store.items[pid2] = p;
      await putProfiles(env, store);
      await edit(await ctlChannelsView(env, pid2));
      return await ans("\u062D\u0627\u0644\u062A \u0627\u0646\u062A\u0634\u0627\u0631 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627 \u0630\u062E\u06CC\u0631\u0647 \u0634\u062F.");
    }
    if (d.startsWith("pt:")) {
      const pid2 = d.slice(3), store = await getProfiles(env), p = store.items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      if (p.adminSuspended === true) return await ans("⛔ این پروفایل توسط مدیریت سامانه تعلیق شده است و امکان فعال‌سازی از این بخش وجود ندارد.");
      p.enabled = p.enabled === false;
      await putProfiles(env, store);
      await edit(await ctlFeedsView(env, pid2));
      return await ans(p.enabled ? "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0641\u0639\u0627\u0644 \u0634\u062F." : "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u062A\u0648\u0642\u0641 \u0634\u062F.");
    }
    if (d.startsWith("run:")) {
      const pid2 = d.slice(4), out = await runAll(env, { force: true, only: pid2 });
      const r = out[0];
      await ans(r ? String(r.message).slice(0, 180) : "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u062C\u0631\u0627 \u0646\u0634\u062F.");
      if (r) await telegram(tok, "sendMessage", { chat_id: chat.id, text: `${r.ok ? "\u2705" : "\u26A0\uFE0F"} \u0646\u062A\u06CC\u062C\u0647 \u0627\u062C\u0631\u0627\u06CC ${r.name}:
${String(r.message || "").slice(0, 1200)}` }, false);
      return;
    }
    if (d.startsWith("pqa:")) {
      const pid2 = d.slice(4), p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("\u062F\u0633\u062A\u0631\u0633\u06CC \u0628\u0647 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u062F\u0627\u0631\u06CC\u062F.");
      const count = (await getQueue(env, pid2)).length;
      if (!count) return await ans("\u0635\u0641 \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u062E\u0627\u0644\u06CC \u0627\u0633\u062A.");
      await env.BOT_KV.put(`ctl-pending-confirm:${from.id}`, JSON.stringify({ pid: pid2 }), { expirationTtl: 300 });
      return await edit({ text: `\u26A0\uFE0F \u062A\u0639\u062F\u0627\u062F ${count} \u062E\u0628\u0631 \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u062A\u0623\u06CC\u06CC\u062F \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \xAB${esc(p.name)}\xBB \u062D\u0630\u0641 \u0634\u0648\u062F\u061F

\u0628\u0627 \u062A\u0623\u06CC\u06CC\u062F \u0634\u0645\u0627\u060C \u0647\u0645\u0647 \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062D\u0630\u0641 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F \u0648 \u0627\u06CC\u0646 \u06A9\u0627\u0631 \u0642\u0627\u0628\u0644 \u0628\u0627\u0632\u06AF\u0634\u062A \u0646\u06CC\u0633\u062A. \u062E\u0628\u0631\u0647\u0627\u06CC \u0645\u0646\u062A\u0634\u0631\u0634\u062F\u0647 \u0648 \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0633\u062A\u200C\u0646\u062E\u0648\u0631\u062F\u0647 \u0645\u06CC\u200C\u0645\u0627\u0646\u0646\u062F.`, kb: [[{ text: "\u{1F5D1} \u0628\u0644\u0647\u060C \u062D\u0630\u0641 \u0647\u0645\u0647 \u062E\u0628\u0631\u0647\u0627\u06CC \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631", callback_data: "pqac" }, { text: "\u0627\u0646\u0635\u0631\u0627\u0641", callback_data: "p:" + pid2 }]] });
    }
    if (d === "pqac") {
      let c = null;
      try {
        c = JSON.parse(await env.BOT_KV.get(`ctl-pending-confirm:${from.id}`) || "null");
      } catch {
      }
      ;
      if (!c) return await ans("\u062F\u0631\u062E\u0648\u0627\u0633\u062A \u062D\u0630\u0641 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647 \u0627\u0633\u062A.");
      await env.BOT_KV.delete(`ctl-pending-confirm:${from.id}`);
      const p = (await getProfiles(env)).items[c.pid];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      if (!await canControlProfile(env, from.id, c.pid)) return await ans("\u062F\u0633\u062A\u0631\u0633\u06CC \u0628\u0647 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u062F\u0627\u0631\u06CC\u062F.");
      const n = await clearPendingQueue(env, c.pid);
      await edit(await ctlFeedsView(env, c.pid));
      return await ans(`${n} \u062E\u0628\u0631 \u062F\u0631 \u0627\u0646\u062A\u0638\u0627\u0631 \u0627\u0632 \u0641\u0647\u0631\u0633\u062A \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062D\u0630\u0641 \u0634\u062F.`);
    }
    if (d.startsWith("q:") || d.startsWith("qn:")) {
      const qParts = d.split(":");
      const isQueueNav = qParts[0] === "qn";
      const pid2 = qParts[1];
      const requestedPage = isQueueNav ? Math.max(0, Number(qParts[2]) || 0) : Math.max(0, Number(qParts[2]) || 0);
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const allPending = (await getQueue(env, pid2)).slice(0, 50); // getQueue is already newest-first
      if (!allPending.length) return await ans("خبری در صف بررسی نیست.");
      const PAGE_SIZE = 10;
      const totalPages = Math.max(1, Math.ceil(allPending.length / PAGE_SIZE));
      const page = Math.min(requestedPage, totalPages - 1);
      const q = allPending.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

      const fmtDate = (value) => {
        if (!value) return "ثبت نشده";
        let n = typeof value === "number" ? value : (/^\\d{9,13}$/.test(String(value)) ? Number(value) : Date.parse(String(value)));
        if (!Number.isFinite(n) || n <= 0) return "ثبت نشده";
        if (n < 1e12) n *= 1000;
        try { return new Date(n).toLocaleString("fa-IR", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
        catch { return "ثبت نشده"; }
      };
      const sent = [];
      for (let i = 0; i < q.length; i++) {
        const it = q[i];
        const absoluteIndex = page * PAGE_SIZE + i;
        const title = String(it.title || "بدون عنوان").slice(0, 250);
        const body = String(it.full || it.summary || it.description || "").trim();
        const source = String(it.source || it.siteName || it.feedTitle || "نامشخص").slice(0, 180);
        const published = fmtDate(it.publishedAt || it.published_at || it.pubDate || it.date || it.sourceDate || it.timestamp);
        const received = fmtDate(it.at);
        const link = String(it.link || "").trim();
        const text = `<b>خبر ${absoluteIndex + 1} از ${allPending.length}</b>\n\n<b>📰 ${esc(title)}</b>\n\n📡 منبع: ${esc(source)}\n🕒 زمان انتشار منبع: ${esc(published)}\n📥 زمان دریافت ربات: ${esc(received)}${link ? `\n🔗 <a href="${esc(link)}">مشاهده خبر اصلی</a>` : ""}\n\n<b>متن خبر:</b>\n${esc(body || "متن یا خلاصه‌ای برای این خبر ذخیره نشده است.")}`;
        const kb = [[
          { text: "✅ تأیید و انتشار", callback_data: `a:${pid2}:${it.k}` },
          { text: "❌ رد خبر", callback_data: `r:${pid2}:${it.k}` }
        ]];
        const markup = kbMarkup(kb);
        const imageUrl = String(it.image || it.imageUrl || it.thumbnail || "").trim();
        try {
          if (imageUrl && /^https:\/\//i.test(imageUrl)) {
            const caption = `<b>خبر ${absoluteIndex + 1} از ${allPending.length}</b>\n\n<b>📰 ${esc(title)}</b>\n📡 منبع: ${esc(source)}\n🕒 زمان انتشار: ${esc(published)}\n📥 زمان دریافت: ${esc(received)}${link ? `\n🔗 <a href="${esc(link)}">خبر اصلی</a>` : ""}`;
            await telegram(tok, "sendPhoto", { chat_id: chat.id, photo: imageUrl, caption, parse_mode: "HTML", ...markup }, false);
            if (body) {
              for (const part of packFull("", body, "", 3900)) {
                await telegram(tok, "sendMessage", { chat_id: chat.id, text: part, parse_mode: "HTML", link_preview_options: { is_disabled: true } }, false);
              }
            }
          } else {
            await telegram(tok, "sendMessage", { chat_id: chat.id, text: cut(text, 3900), parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...markup }, false);
          }
          sent.push(it.k);
        } catch (sendErr) {
          console.error("pending queue review card:", sendErr?.message || sendErr);
        }
      }
      const navKb = [];
      const navRow = [];
      if (page > 0) navRow.push({ text: "⬅️ صفحه قبل", callback_data: `qn:${pid2}:${page - 1}` });
      navRow.push({ text: `صفحه ${page + 1} از ${totalPages}`, callback_data: "n" });
      if (page + 1 < totalPages) navRow.push({ text: "صفحه بعد ➡️", callback_data: `qn:${pid2}:${page + 1}` });
      if (navRow.length > 1) navKb.push(navRow);
      if (navKb.length) await telegram(tok, "sendMessage", {
        chat_id: chat.id,
        text: `📋 نمایش ${page * PAGE_SIZE + 1} تا ${page * PAGE_SIZE + q.length} از حداکثر ${allPending.length} خبر در انتظار بررسی.\nبرای مشاهده موارد بعدی از دکمه‌های صفحه‌بندی استفاده کنید.`,
        ...kbMarkup(navKb)
      }, false);
      return await ans(`${sent.length} خبر از ${q.length} خبر این صفحه ارسال شد. حداکثر ۵۰ خبر نگهداری و در هر صفحه ۱۰ خبر نمایش داده می‌شود.`);
    }
    if (d.startsWith("e:")) {
      const [, pid2, key] = d.split(":");
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const q = await getQueue(env, pid2);
      let it = q.find((x) => x.k === key);
      if (!it && !await env.BOT_KV.get(`pqd:${pid2}:${key}`)) {
        try {
          it = JSON.parse(await env.BOT_KV.get(`pqitem:${pid2}:${key}`) || "null");
        } catch {
        }
      }
      if (!it) return await ans("\u0627\u06CC\u0646 \u067E\u0633\u062A \u062F\u0631 \u0635\u0641 \u0627\u0635\u0644\u06CC \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F \u0648 \u0646\u0633\u062E\u0647 \u067E\u0634\u062A\u06CC\u0628\u0627\u0646 \u0622\u0646 \u0647\u0645 \u062F\u0631 \u062F\u0633\u062A\u0631\u0633 \u0646\u06CC\u0633\u062A\u061B \u062F\u0648\u0628\u0627\u0631\u0647 \u0641\u0647\u0631\u0633\u062A \u062E\u0628\u0631\u0647\u0627 \u0631\u0627 \u0628\u0627\u0632 \u06A9\u0646\u06CC\u062F.");
      await env.BOT_KV.put(`ctl-edit:${from.id}`, JSON.stringify({ pid: pid2, key, item: it }), { expirationTtl: 3600 });
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: "\u270F\uFE0F \u0645\u062A\u0646 \u06A9\u0627\u0645\u0644 \u0648\u06CC\u0631\u0627\u06CC\u0634\u200C\u0634\u062F\u0647 \u0631\u0627 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC\u062F. \u0628\u0631\u0627\u06CC \u0644\u063A\u0648 /cancel" }, false);
      return await ans("\u0645\u0646\u062A\u0638\u0631 \u0645\u062A\u0646 \u0648\u06CC\u0631\u0627\u06CC\u0634\u200C\u0634\u062F\u0647 \u0647\u0633\u062A\u0645.");
    }
    if (d.startsWith("sr:") || d.startsWith("srt:") || d.startsWith("srf:") || d.startsWith("srb:")) {
      const parts = d.split(":"), action = parts[0], pid2 = parts[1], key = parts[2];
      const p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("پروفایل پیدا نشد.");
      if (!await canControlProfile(env, from.id, pid2)) return await ans("دسترسی به این پروفایل ندارید.");
      const item = await loadPendingSourceItem(env, pid2, key);
      if (!item || !item.isTelegramSource) return await ans("این پست دیگر در صف تأیید نیست یا منبع آن معتبر نیست.");
      if (action === "srb") {
        const view = await sourceReviewReturnView(env, p, item);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text, parse_mode: "HTML", ...kbMarkup(view.kb) }, false);
        return await ans("به پیش‌نمایش پست برگشتید.");
      }
      if (action === "sr") {
        const view = await sourceRouteSelectionView(env, p, item);
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text, parse_mode: "HTML", ...kbMarkup(view.kb) }, false);
        return await ans("مقصدهای انتشار را انتخاب کنید.");
      }
      if (action === "srt") {
        const platform = parts[3];
        if (!PLATS.includes(platform)) return await ans("مقصد نامعتبر است.");
        const active = await activePlatforms(env, p);
        if (!active.some((x) => x.id === platform)) return await ans("این مقصد فعال یا آماده ارسال نیست.");
        if ((item.publishedPlatforms || []).includes(platform)) return await ans("این مقصد قبلاً برای همین پست منتشر شده است.");
        const selected = Array.isArray(item.targetPlatforms) ? item.targetPlatforms.slice() : active.map((x) => x.id);
        const next = selected.includes(platform) ? selected.filter((x) => x !== platform) : [...selected, platform];
        item.targetPlatforms = [...new Set(next)];
        await savePendingSourceItem(env, pid2, item);
        await edit(await sourceRouteSelectionView(env, p, item));
        return await ans(item.targetPlatforms.includes(platform) ? "مقصد انتخاب شد." : "مقصد از انتخاب خارج شد.");
      }
      if (!Array.isArray(item.targetPlatforms) || !item.targetPlatforms.length) return await ans("حداقل یک مقصد فعال را انتخاب کنید.");
      const active = await activePlatforms(env, p);
      const activeIds = active.map((x) => x.id);
      item.targetPlatforms = item.targetPlatforms.filter((id) => activeIds.includes(id));
      if (!item.targetPlatforms.length) return await ans("هیچ‌یک از مقصدهای انتخاب‌شده اکنون آماده ارسال نیست.");
      // Reaching the final confirmation means the manager has reviewed any
      // previously uncertain destinations that they explicitly selected.
      item.uncertainPlatforms = (item.uncertainPlatforms || []).filter((id) => !item.targetPlatforms.includes(id));
      await savePendingSourceItem(env, pid2, item);
      const res = await approveQueued(env, p, key);
      if (res.ok) {
        const successful = (res.successful || []).map((id) => LABELS[id] || id);
        const failed = (res.failed || []).map((id) => LABELS[id] || id);
        await edit({ text: `<b>نتیجه انتشار پست</b>
${res.message || "عملیات انتشار انجام شد."}${successful.length ? `

✅ موفق: ${successful.map(esc).join("، ")}` : ""}${failed.length ? `

⚠️ ناموفق: ${failed.map(esc).join("، ")}` : ""}`, kb: [[{ text: "✓ بررسی شد", callback_data: "n" }]] });
        await ans("درخواست انتشار پردازش شد.");
      } else {
        const retryItem = await loadPendingSourceItem(env, pid2, key) || item;
        const view = await sourceRouteSelectionView(env, p, retryItem);
        await edit({ text: `<b>انتشار انجام نشد</b>
${esc(res.message || "خطای نامشخص") }

${view.text}`, kb: view.kb });
        await ans(String(res.message || "انتشار ناموفق بود.").slice(0, 180));
      }
      const report = ["📊 گزارش نتیجه انتشار", `پروفایل: ${p.name || pid2}`, String(res.message || "")];
      if (res.successful?.length) report.push("✅ موفق: " + res.successful.map((id) => LABELS[id] || id).join("، "));
      if (res.failed?.length) report.push("❌ ناموفق: " + res.failed.map((id) => LABELS[id] || id).join("، "));
      if (res.errors?.length) report.push("جزئیات خطا: " + res.errors.join(" | "));
      await telegram(tok, "sendMessage", { chat_id: chat.id, text: report.join("\n\n").slice(0, 3900) }, false).catch(() => {});
      return;
    }
    if (d.startsWith("a:") || d.startsWith("at:") || d.startsWith("r:")) {
      const [, pid2, key] = d.split(":"), p = (await getProfiles(env)).items[pid2];
      if (!p) return await ans("\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
      const isTranslate = d.startsWith("at:"), isApprove = d[0] === "a";
      if (isTranslate) {
        const q0 = await getQueue(env, pid2), it0 = q0.find((x) => x.k === key);
        if (!it0?.translatedText) return await ans("ترجمه این پست موجود نیست.");
        it0.publishText = it0.translatedText; it0.publishTranslated = 1;
        await putQueue(env, pid2, q0);
        await env.BOT_KV.put(`pqitem:${pid2}:${key}`, JSON.stringify(it0), { expirationTtl: Math.ceil(PENDING_TTL_MS / 1e3) });
        if (it0.isTelegramSource) {
          const view = await sourceRouteSelectionView(env, p, it0);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text, parse_mode: "HTML", ...kbMarkup(view.kb) }, false);
          return await ans("ترجمه فارسی انتخاب شد؛ حالا مقصدها را انتخاب و انتشار را تأیید کنید.");
        }
      }
      if (isApprove) {
        const sourceItem = await loadPendingSourceItem(env, pid2, key);
        if (sourceItem?.isTelegramSource) {
          const view = await sourceRouteSelectionView(env, p, sourceItem);
          await telegram(tok, "sendMessage", { chat_id: chat.id, text: view.text, parse_mode: "HTML", ...kbMarkup(view.kb) }, false);
          return await ans("ابتدا مقصدهای انتشار را انتخاب کنید.");
        }
      }
      const res = isApprove ? await approveQueued(env, p, key) : await rejectQueued(env, p, key);
      if (res.ok || res.gone) {
        const label = res.gone ? "\u0642\u0628\u0644\u0627\u064B \u0628\u0631\u0631\u0633\u06CC \u0634\u062F\u0647" : isApprove ? "\u2705 \u0627\u0646\u062A\u0634\u0627\u0631 \u06A9\u0627\u0645\u0644 \u0634\u062F" : "\u274C \u0631\u062F \u0634\u062F";
        await telegram(tok, "editMessageReplyMarkup", { chat_id: chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [[{ text: label, callback_data: "n" }]] } }, false).catch(() => {
        });
      }
      await ans(String(res.message || "\u0639\u0645\u0644\u06CC\u0627\u062A \u0627\u0646\u062C\u0627\u0645 \u0634\u062F.").slice(0, 190));
      if (isApprove) {
        const report = ["\u{1F4CA} \u06AF\u0632\u0627\u0631\u0634 \u0646\u062A\u06CC\u062C\u0647 \u0627\u0646\u062A\u0634\u0627\u0631", `\u067E\u0631\u0648\u0641\u0627\u06CC\u0644: ${p.name || pid2}`, String(res.message || "")];
        if (res.successful?.length) report.push("\u2705 \u0645\u0648\u0641\u0642: " + res.successful.join("\u060C "));
        if (res.failed?.length) report.push("\u274C \u0646\u0627\u0645\u0648\u0641\u0642: " + res.failed.join("\u060C "));
        if (res.errors?.length) report.push("\u062C\u0632\u0626\u06CC\u0627\u062A \u062E\u0637\u0627: " + res.errors.join(" | "));
        await telegram(tok, "sendMessage", { chat_id: chat.id, text: report.join("\n\n").slice(0, 3900) }, false).catch((e) => console.error("publication report notify:", e?.message || e));
      }
      return;
    }
    if (d.startsWith("m:")) {
      const [, pid2, fid, c] = d.split(":");
      const mode = MODE_CODE[c];
      if (!mode) return await ans();
      const r = await setFeedMode(env, pid2, fid, mode);
      await edit(await ctlFeedsView(env, pid2));
      return await ans(r.changed ? MODE_ACK[mode] : "\u0628\u062F\u0648\u0646 \u062A\u063A\u06CC\u06CC\u0631");
    }
    await ans();
  } catch (e) {
    await ans("\u062E\u0637\u0627: " + String(e.message).slice(0, 150));
  }
}
__name(handleControl, "handleControl");
async function controlSetup(req, env) {
  const b = await readJson(req), pid = String(b.id || "");
  if (!pid) return json({ ok: false, error: "\u0634\u0646\u0627\u0633\u0647 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0631\u0633\u0627\u0644 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, 400);
  const store = await getProfiles(env), p = store.items[pid];
  if (!p) return json({ ok: false, error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
  if (!p.controlBotTokenEnc) return json({ ok: false, error: "\u0627\u0628\u062A\u062F\u0627 \u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0645\u0634\u062A\u0631\u06CC \u0631\u0627 \u062F\u0631 \u0647\u0645\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062B\u0628\u062A \u0648 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646\u06CC\u062F." }, 400);
  try {
    const token = await decryptText(p.controlBotTokenEnc, env);
    if (!TOKEN_RE.test(token)) return json({ ok: false, error: "\u062A\u0648\u06A9\u0646 \u0630\u062E\u06CC\u0631\u0647\u200C\u0634\u062F\u0647 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A." }, 400);
    const me = await telegram(token, "getMe", {}, false);
    if (!p.controlWebhookKey) p.controlWebhookKey = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    if (!p.controlWebhookSecret) p.controlWebhookSecret = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    const owner = await controlOwnerForProfile(env, pid);
    let startLink = "";
    if (!owner) {
      const code = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      p.controlStartHash = await sha256(code);
      startLink = `https://t.me/${me.username}?start=${code}`;
    }
    p.controlBotUsername = String(me.username || "");
    await putProfiles(env, store);
    const webhookUrl = new URL(req.url).origin + "/tg-webhook/" + encodeURIComponent(pid) + "/" + encodeURIComponent(p.controlWebhookKey);
    await telegram(token, "setWebhook", { url: webhookUrl, secret_token: p.controlWebhookSecret, allowed_updates: ["message", "callback_query", "channel_post"], drop_pending_updates: false }, false);
    return json({ ok: true, username: me.username || "", startLink, ownerBound: !!owner, message: `\u0631\u0628\u0627\u062A @${me.username} \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \xAB${p.name}\xBB \u0641\u0639\u0627\u0644 \u0634\u062F.` + (owner ? " \u0645\u0634\u062A\u0631\u06CC \u0642\u0628\u0644\u0627\u064B \u0645\u062A\u0635\u0644 \u0634\u062F\u0647 \u0627\u0633\u062A." : " \u0644\u06CC\u0646\u06A9 \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0645\u0634\u062A\u0631\u06CC \u0631\u0627 \u0628\u0631\u0627\u06CC \u062E\u0648\u062F\u0634 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC\u062F.") });
  } catch (e) {
    return json({ ok: false, error: "\u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0631\u0628\u0627\u062A \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: " + e.message }, 502);
  }
}
__name(controlSetup, "controlSetup");
async function controlStatus(req, env) {
  const b = await readJson(req), pid = String(b.id || "");
  if (!pid) return json({ ok: false, error: "\u0634\u0646\u0627\u0633\u0647 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0631\u0633\u0627\u0644 \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, 400);
  const store = await getProfiles(env), p = store.items[pid];
  if (!p || !p.controlBotTokenEnc) return json({ ok: false, error: "\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." }, 400);
  try {
    const token = await decryptText(p.controlBotTokenEnc, env), me = await telegram(token, "getMe", {}, false), w = await telegram(token, "getWebhookInfo", {}, false);
    const want = new URL(req.url).origin + "/tg-webhook/" + encodeURIComponent(pid) + "/" + encodeURIComponent(p.controlWebhookKey || ""), owner = await controlOwnerForProfile(env, pid);
    const parts = [`\u0631\u0628\u0627\u062A: @${me.username || "\u0646\u0627\u0645\u0634\u062E\u0635"}`, w.url === want ? "\u0648\u0628\u200C\u0647\u0648\u06A9 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u062B\u0628\u062A \u0627\u0633\u062A \u2713" : !w.url ? "\u0648\u0628\u200C\u0647\u0648\u06A9 \u062B\u0628\u062A \u0646\u0634\u062F\u0647 \u0627\u0633\u062A." : "\u0648\u0628\u200C\u0647\u0648\u06A9 \u0631\u0648\u06CC \u0622\u062F\u0631\u0633 \u062F\u06CC\u06AF\u0631\u06CC \u062B\u0628\u062A \u0634\u062F\u0647 \u0627\u0633\u062A.", owner ? "\u0645\u0634\u062A\u0631\u06CC \u0631\u0628\u0627\u062A \u0631\u0627 \u0641\u0639\u0627\u0644 \u06A9\u0631\u062F\u0647 \u0627\u0633\u062A." : "\u0645\u0634\u062A\u0631\u06CC \u0647\u0646\u0648\u0632 \u0631\u0628\u0627\u062A \u0631\u0627 \u0641\u0639\u0627\u0644 \u0646\u06A9\u0631\u062F\u0647 \u0627\u0633\u062A.", `\u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC\u200C\u0647\u0627\u06CC \u0645\u0646\u062A\u0638\u0631: ${w.pending_update_count || 0}`];
    if (w.last_error_message) parts.push("\u0622\u062E\u0631\u06CC\u0646 \u062E\u0637\u0627\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645: " + String(w.last_error_message).slice(0, 300));
    return json({ ok: w.url === want && !w.last_error_message, message: parts.join(" | "), username: me.username || "", ownerBound: !!owner });
  } catch (e) {
    return json({ ok: false, error: "\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: " + e.message }, 502);
  }
}
__name(controlStatus, "controlStatus");
function normFa(s) {
  return String(s || "").toLowerCase().replace(/[يى]/g, "\u06CC").replace(/[كڪ]/g, "\u06A9").replace(/[ۀة]/g, "\u0647").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[۰-۹]/g, (d) => "\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9".indexOf(d)).replace(/[٠-٩]/g, (d) => "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669".indexOf(d)).replace(/[\u200c\u200d\u200e\u200f]/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
__name(normFa, "normFa");
var STOP = /* @__PURE__ */ new Set(["\u0648", "\u062F\u0631", "\u0628\u0647", "\u0627\u0632", "\u06A9\u0647", "\u0631\u0627", "\u0628\u0627", "\u0627\u06CC\u0646", "\u0622\u0646", "\u0628\u0631\u0627\u06CC", "\u062A\u0627", "\u0647\u0645", "\u0628\u0631", "\u06CC\u0627", "\u0627\u0633\u062A", "\u0634\u062F", "\u0634\u0648\u062F", "\u0645\u06CC", "\u0647\u0631", "\u06CC\u06A9", "\u067E\u0633", "\u06A9\u0631\u062F", "\u06A9\u0631\u062F\u0647", "\u0634\u062F\u0647", "\u0646\u06CC\u0632", "\u0628\u0648\u062F", "\u0628\u0627\u0634\u062F", "\u0647\u0627", "\u0647\u0627\u06CC", "\u0627\u06CC"]);
var isNum = /* @__PURE__ */ __name((t) => /^\d+$/.test(t), "isNum");
function titleTokens(title) {
  const out = [];
  for (let w of normFa(title).split(" ")) {
    if (w.length > 4) w = w.replace(/(ها|های)$/, "");
    if (w.length < 2 || STOP.has(w)) continue;
    if (!out.includes(w)) out.push(w);
    if (out.length >= 14) break;
  }
  return out;
}
__name(titleTokens, "titleTokens");
function similarTokens(a, b, thr) {
  const A = new Set(a), B = new Set(b);
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  if (inter < 3) return false;
  const na = a.filter(isNum), nb = b.filter(isNum);
  if (na.length && nb.length && (na.length !== nb.length || na.some((x) => !nb.includes(x)))) return false;
  const uni = A.size + B.size - inter;
  return inter / uni >= thr || inter / Math.min(A.size, B.size) >= Math.min(0.95, thr + 0.3);
}
__name(similarTokens, "similarTokens");
function findSimilar(tokens, tt, thr, now) {
  if (tokens.length < 3) return false;
  for (const e of tt) {
    if (now - e.at > TITLE_WINDOW_MS) continue;
    if (similarTokens(tokens, String(e.t).split(" "), thr)) return true;
  }
  return false;
}
__name(findSimilar, "findSimilar");
async function linkHash(link) {
  let s = String(link || "").toLowerCase();
  try {
    const u = new URL(link);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)) u.searchParams.delete(k);
    s = (u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "") + u.search).toLowerCase();
  } catch {
  }
  return (await sha256(s)).slice(0, 12);
}
__name(linkHash, "linkHash");
async function itemKey(item) {
  const guid = String(item.guid || item.link || "").trim();
  const feed = String(item.fid || "").trim();
  return "h" + (await sha256((feed ? feed + "\n" : "") + guid)).slice(0, 16);
}
__name(itemKey, "itemKey");
async function legacyItemKey(item) {
  const guid = String(item.guid || item.link || "").trim();
  return "h" + (await sha256(guid)).slice(0, 16);
}
__name(legacyItemKey, "legacyItemKey");
async function markSeen(st, item, ids, record) {
  const k = await itemKey(item);
  const rec = st.it[k] || (st.it[k] = { d: [], f: {} });
  for (const id of ids) if (!rec.d.includes(id)) rec.d.push(id);
  if (record) {
    const lh = item._lk || (item._lk = await linkHash(item.link));
    const tk = item._tk || (item._tk = titleTokens(item.title));
    if (!st.lk.includes(lh)) st.lk.push(lh);
    if (tk.length) st.tt.push({ t: tk.slice(0, 12).join(" "), at: Date.now() });
  }
}
__name(markSeen, "markSeen");
function decodeEntities(s) {
  return String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => cp(Number(n))).replace(/&#x([\da-f]+);/gi, (_, n) => cp(parseInt(n, 16))).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}
__name(decodeEntities, "decodeEntities");
function cp(n) {
  try {
    return String.fromCodePoint(n);
  } catch {
    return "";
  }
}
__name(cp, "cp");
function tagValue(block, names) {
  for (const name of names) {
    const e = name.replace(":", "\\:");
    const m = block.match(new RegExp(`<(?:[\\w.-]+:)?${e}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${e}>`, "i"));
    if (m) return decodeEntities(m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "").trim());
  }
  return "";
}
__name(tagValue, "tagValue");
function cleanText(s) {
  return decodeEntities(String(s || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6])\s*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/[\t\r ]+/g, " ").replace(/\n\s+/g, "\n").trim());
}
__name(cleanText, "cleanText");
function cleanBody(s) {
  return decodeEntities(String(s || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<figcaption[\s\S]*?<\/figcaption>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|blockquote)\s*>/gi, "\n\n").replace(/<[^>]+>/g, " ").replace(/[\t\r ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim());
}
__name(cleanBody, "cleanBody");
function absUrl(u, base) {
  u = decodeEntities(String(u || "")).trim();
  if (!u) return "";
  try {
    const a = new URL(u, base);
    return /^https?:$/.test(a.protocol) ? a.href : "";
  } catch {
    return "";
  }
}
__name(absUrl, "absUrl");
function imageCandidateScore(url, width = 0, height = 0, hint = "") {
  const u = String(url || "").toLowerCase();
  const w = Math.max(0, Number(width) || 0), h = Math.max(0, Number(height) || 0);
  let score = Math.min(w * h, 16000000) / 1000;
  if (w && h) score += Math.min(Math.min(w, h), 2400) * 3;
  else if (w) score += Math.min(w, 4000) * 2;
  else if (h) score += Math.min(h, 4000) * 2;
  if (/(original|large|full|high|hd|max|1600|1200|1080)/i.test(u + " " + hint)) score += 1800;
  if (/(thumb|thumbnail|small|medium|low|mini|150x|200x|300x|400x)/i.test(u + " " + hint)) score -= 2200;
  if (/(logo|icon|avatar|sprite|blank|placeholder|pixel|1x1|spacer)/i.test(u)) score -= 100000;
  return score;
}
__name(imageCandidateScore, "imageCandidateScore");
function parseSrcsetCandidates(value, base) {
  const out = [];
  // A srcset candidate is a URL followed by an optional width/density descriptor.
  // Keep the full URL (including query strings) and rank every candidate instead
  // of taking the first, usually-small thumbnail.
  for (const part of String(value || "").split(",")) {
    const bits = part.trim().split(/\s+/);
    if (!bits[0]) continue;
    const url = absUrl(bits[0], base);
    if (!validImg(url)) continue;
    const desc = bits[1] || "";
    const width = Number((desc.match(/(\d+)w$/i) || [])[1] || 0);
    const density = Number((desc.match(/([\d.]+)x$/i) || [])[1] || 0);
    const px = width || density * 1600;
    out.push({ url, score: imageCandidateScore(url, px, 0, desc) + (width ? Math.min(width, 3000) : density * 1200) });
  }
  return out;
}
__name(parseSrcsetCandidates, "parseSrcsetCandidates");
function findImage(block, desc, base) {
  const candidates = [];
  const tags = [...block.matchAll(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*>/gi)].map((m2) => m2[0]);
  for (const t of tags) {
    const u = (t.match(/\burl=["']([^"']+)["']/i) || [])[1];
    const type = (t.match(/\btype=["']([^"']+)["']/i) || [])[1] || "";
    const width = Number((t.match(/\bwidth=["']?(\d+)/i) || [])[1] || 0);
    const height = Number((t.match(/\bheight=["']?(\d+)/i) || [])[1] || 0);
    if (u && (/^image\//i.test(type) || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(u) || !type && /^<media:/i.test(t))) {
      const a = absUrl(u, base);
      if (validImg(a)) candidates.push({ url: a, score: imageCandidateScore(a, width, height, t) + (/^<media:content/i.test(t) ? 300 : 0) });
    }
  }
  const source = String(desc || "") + " " + block;
  // RSS/Atom may expose images as HTML <img>, lazy-load attributes, or
  // link rel=enclosure elements. Collect all of them before ranking.
  for (const m of source.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    for (const attr of ["data-original", "data-original-src", "data-full", "data-large", "data-src", "data-lazy-src", "data-url", "src"]) {
      const v = (tag.match(new RegExp("\\b" + attr + "\\s*=\\s*(?:[\"']([^\"']+)[\"']|([^\\s>]+))", "i")) || []).slice(1).find(Boolean);
      const a = absUrl(v || "", base);
      if (validImg(a)) candidates.push({ url: a, score: imageCandidateScore(a, Number((tag.match(/\bwidth=["']?(\d+)/i)||[])[1]||0), Number((tag.match(/\bheight=["']?(\d+)/i)||[])[1]||0), tag) + (attr === "data-original" || attr === "data-original-src" || attr === "data-full" ? 1100 : attr === "src" ? 0 : 500) });
    }
    for (const attr of ["srcset", "data-srcset", "data-lazy-srcset", "data-original-srcset"]) {
      const ss = tag.match(new RegExp("\\b" + attr + "\\s*=\\s*(?:[\"']([^\"']*)[\"']|([^\\s>]+))", "i"));
      for (const c of parseSrcsetCandidates(ss?.[1] ?? ss?.[2] ?? "", base)) candidates.push({ ...c, score: c.score + 800 });
    }
  }
  for (const m of block.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/rel=["'](?:enclosure|image_src)["']/i.test(tag)) continue;
    const href = (tag.match(/\bhref=["']([^"']+)["']/i) || [])[1] || "";
    const type = (tag.match(/\btype=["']([^"']+)["']/i) || [])[1] || "";
    if (/^image\//i.test(type) || validImg(href)) {
      const a = absUrl(href, base);
      if (validImg(a)) candidates.push({ url: a, score: imageCandidateScore(a, Number((tag.match(/\bwidth=["']?(\d+)/i)||[])[1]||0), Number((tag.match(/\bheight=["']?(\d+)/i)||[])[1]||0), tag) + 350 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url || "";
}
__name(findImage, "findImage");
function parseFeed(xml, baseUrl) {
  const items = [];
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?(item|entry)\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?\1>/gi)) {
    const block = m[2];
    const title = cleanText(tagValue(block, ["title"]));
    let link = tagValue(block, ["link"]);
    if (!link) {
      const linkTags = [...block.matchAll(/<(?:[\w.-]+:)?link\b[^>]*>/gi)].map((x) => x[0]);
      const alternate = linkTags.find((x) => /\brel=["']alternate["']/i.test(x)) || linkTags.find((x) => !/\brel=["'](?:self|enclosure|edit|hub)["']/i.test(x));
      if (alternate) link = (alternate.match(/\bhref=["']([^"']+)["']/i) || [])[1] || "";
    }
    link = absUrl(link, baseUrl);
    const descRaw = tagValue(block, ["description", "summary", "content:encoded", "content"]);
    const contRaw = tagValue(block, ["content:encoded", "content"]);
    const guid = tagValue(block, ["guid", "id"]) || link;
    const date = Date.parse(tagValue(block, ["pubDate", "published", "updated", "dc:date"])) || 0;
    if (title && link) items.push({ title: title.slice(0, 300), link, summary: cleanText(descRaw), image: findImage(block, descRaw, link), guid: String(guid || link).trim(), date, rawFull: contRaw.length > descRaw.length ? contRaw : descRaw });
  }
  return items;
}
__name(parseFeed, "parseFeed");
var BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
var MAX_SCRAPE_ITEMS = 40;
var MAX_HTML_CHARS = 6e5;
var SKIP_PATH = /\/(tag|tags|category|categories|cat|city|province|page|author|authors|user|users|login|register|search|archive|archives|topic|topics|group|groups|rss|feed|sitemap|about|contact|ads|advertise)(\/|$)/i;
var SOCIAL_HOST = /(^|\.)(facebook|twitter|x|instagram|t|telegram|whatsapp|linkedin|youtube|aparat|eitaa|rubika|ble|bale)\.(com|me|ir|ai)$/i;
var MONTHS_FA = ["\u0641\u0631\u0648\u0631\u062F\u06CC\u0646", "\u0627\u0631\u062F\u06CC\u0628\u0647\u0634\u062A", "\u062E\u0631\u062F\u0627\u062F", "\u062A\u06CC\u0631", "\u0645\u0631\u062F\u0627\u062F", "\u0634\u0647\u0631\u06CC\u0648\u0631", "\u0645\u0647\u0631", "\u0622\u0628\u0627\u0646", "\u0622\u0630\u0631", "\u062F\u06CC", "\u0628\u0647\u0645\u0646", "\u0627\u0633\u0641\u0646\u062F"];
var latinDigits = /* @__PURE__ */ __name((s) => String(s || "").replace(/[۰-۹]/g, (d) => "\u06F0\u06F1\u06F2\u06F3\u06F4\u06F5\u06F6\u06F7\u06F8\u06F9".indexOf(d)).replace(/[٠-٩]/g, (d) => "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669".indexOf(d)), "latinDigits");
var getPage = /* @__PURE__ */ __name(async (url, ua, cacheTtl = 120) => {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheUrl = String(url) + (String(url).includes("?") ? "&" : "?") + "__worker_cache_ua=" + encodeURIComponent(String(ua || "default")) + (Number(cacheTtl) === 120 ? "" : "&__worker_cache_ttl=" + encodeURIComponent(String(cacheTtl)));
  const cacheKey = new Request(cacheUrl, { method: "GET" });
  if (cache) { try { const hit = await cache.match(cacheKey); if (hit) return hit; } catch {} }
  const response = await fetch(url, {
    headers: { "user-agent": ua, accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.9, */*;q=0.8", "accept-language": "fa,en;q=0.7", "cache-control": "no-cache", pragma: "no-cache" },
    redirect: "follow", signal: AbortSignal.timeout(2e4)
  });
  if (cache && response.ok && response.status === 200) {
    try {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", `public, max-age=${Math.max(0, Math.min(120, Number(cacheTtl) || 0))}`); headers.delete("Set-Cookie");
      await cache.put(cacheKey, new Response(response.clone().body, { status: response.status, statusText: response.statusText, headers }));
    } catch {}
  }
  return response;
}, "getPage");
async function decodeBody(res) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_FEED_BYTES) throw new Error("\u062D\u062C\u0645 \u0635\u0641\u062D\u0647/RSS \u0628\u06CC\u0634 \u0627\u0632 \u062D\u062F \u0645\u062C\u0627\u0632 \u0627\u0633\u062A");
  let cs = ((res.headers.get("content-type") || "").match(/charset=["']?([\w-]+)/i) || [])[1];
  if (!cs) {
    const head = new TextDecoder("latin1").decode(buf.slice(0, 3e3));
    cs = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || head.match(/<\?xml[^>]+encoding=["']([\w-]+)/i) || [])[1];
  }
  try {
    return new TextDecoder((cs || "utf-8").toLowerCase()).decode(buf);
  } catch {
    return new TextDecoder().decode(buf);
  }
}
__name(decodeBody, "decodeBody");
async function fetchFeed(url) {
  let res;
  let lastError;
  const retryable = new Set([408, 425, 429, 500, 502, 503, 504]);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      res = await getPage(url, attempt === 1 ? BROWSER_UA : UA, 20);
      if (res.status === 403 || res.status === 406) res = await getPage(url, BROWSER_UA, 20);
      if (res.ok) break;
      if (!retryable.has(res.status) || attempt === 2) break;
      const retryAfter = Number(res.headers.get("retry-after"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1e3, 1500) : 350 * (attempt + 1);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    } catch (e) {
      lastError = e;
      if (attempt === 2) throw e;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  if (!res || !res.ok) {
    if (lastError && !res) throw lastError;
    throw new Error(`HTTP ${res ? res.status : "NETWORK"}` + ([403, 429, 503].includes(res?.status) ? " (\u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u0633\u0627\u06CC\u062A \u0645\u0628\u062F\u0623 \u062F\u0631\u062E\u0648\u0627\u0633\u062A \u0631\u0627 \u0645\u0633\u062F\u0648\u062F \u06A9\u0631\u062F\u0647 \u0628\u0627\u0634\u062F)" : ""));
  }
  const raw = await decodeBody(res);
  const head = raw.slice(0, 5e3).replace(/^\uFEFF/, "").replace(/^(?:\s|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)+/i, "");
  const xmlish = /<(?:[\w.-]+:)?(?:rss|feed|RDF)\b/i.test(head) || /^<\?xml/i.test(head) || /application\/(?:rss\+xml|atom\+xml|rdf\+xml)/i.test(res.headers.get("content-type") || "");
  if (xmlish) {
    const items2 = parseFeed(raw, res.url || url);
    if (!items2.length) throw new Error("\u062E\u0628\u0631\u06CC \u062F\u0631 RSS \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F");
    return items2;
  }
  const items = scrapePage(raw, res.url || url);
  if (!items.length) {
    if (/just a moment|cf-chl|cf_chl|captcha|attention required|access denied/i.test(raw.slice(0, 6e3))) throw new Error("\u0633\u0627\u06CC\u062A \u0645\u0628\u062F\u0623 \u062F\u0631\u062E\u0648\u0627\u0633\u062A \u0631\u0627 \u0628\u0627 \u0686\u0627\u0644\u0634 \u0627\u0645\u0646\u06CC\u062A\u06CC \u0645\u0633\u062F\u0648\u062F \u06A9\u0631\u062F\u0647 \u0627\u0633\u062A");
    throw new Error("\u0647\u06CC\u0686 \u062E\u0628\u0631\u06CC \u0627\u0632 \u0627\u06CC\u0646 \u0635\u0641\u062D\u0647 \u0627\u0633\u062A\u062E\u0631\u0627\u062C \u0646\u0634\u062F (\u0633\u0627\u062E\u062A\u0627\u0631 \u0633\u0627\u06CC\u062A \u062A\u063A\u06CC\u06CC\u0631 \u06A9\u0631\u062F\u0647 \u06CC\u0627 \u062E\u0628\u0631\u0647\u0627 \u0628\u0627 \u062C\u0627\u0648\u0627\u0627\u0633\u06A9\u0631\u06CC\u067E\u062A \u0633\u0627\u062E\u062A\u0647 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F)");
  }
  return items;
}
__name(fetchFeed, "fetchFeed");
async function bestArticleImage(item, htmlOverride = null, baseOverride = "") {
  if (!item?.link) return item?.image || "";
  try {
    let html = htmlOverride, base = baseOverride || item.link;
    if (typeof html !== "string") {
      const res = await getPage(item.link, BROWSER_UA, 20);
      if (!res.ok) return item.image || "";
      html = await decodeBody(res);
      base = res.url || item.link;
    }
    html = html.slice(0, MAX_HTML_CHARS);
    const candidates = [];
    const add = (raw, score = 0, hint = "") => {
      const url = absUrl(raw, base);
      if (validImg(url)) candidates.push({ url, score: imageCandidateScore(url, 0, 0, hint) + score });
    };
    for (const m of html.matchAll(/<meta\b[^>]*(?:property|name)=["'](?:og:image(?::url)?|twitter:image(?::src)?|image)["'][^>]*>/gi)) {
      const tag = m[0];
      add((tag.match(/\bcontent=["']([^"']+)["']/i) || [])[1], 5000, tag);
    }
    for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const walk = (v, depth=0) => {
          if (!v || depth > 5) return;
          if (Array.isArray(v)) return v.forEach(x => walk(x, depth+1));
          if (typeof v !== "object") return;
          for (const x of [].concat(v.image || v.thumbnailUrl || [])) add(typeof x === "string" ? x : x?.url, 4200, "jsonld");
          for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement"]) if (v[k]) walk(v[k], depth+1);
        };
        walk(JSON.parse(m[1]));
      } catch {}
    }
    for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
      const url = imgOf(m[0], base);
      if (url) candidates.push({ url, score: imageCandidateScore(url, Number((m[0].match(/\bwidth=["']?(\d+)/i)||[])[1]||0), Number((m[0].match(/\bheight=["']?(\d+)/i)||[])[1]||0), m[0]) + 100 });
    }
    const current = absUrl(item.image || "", base);
    if (validImg(current)) candidates.push({ url: current, score: imageCandidateScore(current) });
    candidates.sort((a,b) => b.score-a.score);
    return candidates[0]?.url || item.image || "";
  } catch (e) {
    console.warn("RSS article image upgrade:", e?.message || e);
    return item.image || "";
  }
}
__name(bestArticleImage, "bestArticleImage");
function isTitleText(t) {
  t = String(t || "").trim();
  return t.length >= 15 && t.length <= 250 && t.split(/\s+/).length >= 3 && !/^[\d\s\p{P}\p{S}]+$/u.test(t) && !/^(ادامه|بیشتر|more|read more)/i.test(t);
}
__name(isTitleText, "isTitleText");
function looksLikeArticle(u, base) {
  if (!u.pathname || u.pathname === "/") return false;
  if (u.origin + u.pathname.replace(/\/+$/, "") === base.origin + base.pathname.replace(/\/+$/, "")) return false;
  if (/\.(jpe?g|png|gif|webp|svg|pdf|zip|rar|mp4|mp3|css|js)$/i.test(u.pathname)) return false;
  if (SOCIAL_HOST.test(u.hostname)) return false;
  if (/\d{5,}/.test(u.pathname + u.search)) return true;
  if (SKIP_PATH.test(u.pathname)) return false;
  const segs = u.pathname.split("/").filter(Boolean), last = segs[segs.length - 1] || "";
  return segs.length >= 2 && last.length >= 20 || last.length >= 30;
}
__name(looksLikeArticle, "looksLikeArticle");
var linkKey = /* @__PURE__ */ __name((u) => {
  try {
    const x = new URL(u);
    return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + x.search).toLowerCase();
  } catch {
    return String(u);
  }
}, "linkKey");
function validImg(u) {
  return u && !/^data:/i.test(u) && !/(logo|icon|avatar|sprite|blank|placeholder|pixel|1x1|spacer)/i.test(u);
}
__name(validImg, "validImg");
function imgOf(tag, base) {
  const candidates = [];
  for (const a of ["data-original", "data-original-src", "data-full", "data-large", "data-src", "data-lazy-src", "data-url", "src"]) {
    const m = tag.match(new RegExp("\\b" + a + "\\s*=\\s*(?:[\"']([^\"']*)[\"']|([^\\s>]+))", "i"));
    const v = m && (m[1] ?? m[2]);
    const x = absUrl(v || "", base);
    if (validImg(x)) candidates.push({ url: x, score: imageCandidateScore(x, Number((tag.match(/\bwidth=["']?(\d+)/i)||[])[1]||0), Number((tag.match(/\bheight=["']?(\d+)/i)||[])[1]||0), tag) + (a === "data-original" || a === "data-original-src" || a === "data-full" ? 1100 : a === "src" ? 0 : 450) });
  }
  for (const a of ["srcset", "data-srcset", "data-lazy-srcset", "data-original-srcset"]) {
    const ss = tag.match(new RegExp("\\b" + a + "\\s*=\\s*(?:[\"']([^\"']*)[\"']|([^\\s>]+))", "i"));
    if (ss) candidates.push(...parseSrcsetCandidates(ss[1] ?? ss[2], base).map(x => ({ ...x, score: x.score + 850 })));
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.url || "";
}
__name(imgOf, "imgOf");
function firstImg(html2, base) {
  for (const m of html2.matchAll(/<img\b[^>]*>/gi)) {
    const x = imgOf(m[0], base);
    if (x) return x;
  }
  return "";
}
__name(firstImg, "firstImg");
function lastImg(html2, base) {
  let r = "";
  for (const m of html2.matchAll(/<img\b[^>]*>/gi)) {
    const x = imgOf(m[0], base);
    if (x) r = x;
  }
  return r;
}
__name(lastImg, "lastImg");
function jalaliToGregorian(jy, jm, jd) {
  jy += 1595;
  let days = -355668 + 365 * jy + ~~(jy / 33) * 8 + ~~((jy % 33 + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * ~~(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * ~~(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * ~~(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += ~~((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const sal = [0, 31, gy % 4 === 0 && gy % 100 !== 0 || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm;
  for (gm = 0; gm < 13 && gd > sal[gm]; gm++) gd -= sal[gm];
  return [gy, gm, gd];
}
__name(jalaliToGregorian, "jalaliToGregorian");
function findDate(html2) {
  let m = html2.match(/<time\b[^>]*\bdatetime=["']([^"']+)["']/i);
  if (m) {
    const t = Date.parse(m[1]);
    if (t) return t;
  }
  const text = latinDigits(cleanText(html2)).replace(/\s+/g, " ");
  let y, mo, d, at;
  let r = text.match(/(1[34]\d\d|20\d\d)[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (r) {
    y = +r[1];
    mo = +r[2];
    d = +r[3];
    at = r.index;
  } else {
    r = text.match(new RegExp("(\\d{1,2})s+(" + MONTHS_FA.join("|") + ")s+(1[34]\\d\\d)"));
    if (!r) return 0;
    d = +r[1];
    mo = MONTHS_FA.indexOf(r[2]) + 1;
    y = +r[3];
    at = r.index;
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
  const near = text.slice(at, at + 45).match(/(\d{1,2}):(\d{2})/) || text.slice(Math.max(0, at - 30), at).match(/(\d{1,2}):(\d{2})/);
  const hh = near ? Math.min(23, +near[1]) : 0, mi = near ? Math.min(59, +near[2]) : 0;
  let gy = y, gm = mo, gd = d;
  if (y < 1700) [gy, gm, gd] = jalaliToGregorian(y, mo, d);
  return Date.UTC(gy, gm - 1, gd, hh, mi) - 210 * 6e4;
}
__name(findDate, "findDate");
function findSource(html2) {
  const cm = html2.match(/<(?:span|a|div|p|small|b|strong)\b[^>]*class=["'][^"']*(?:source|agency|publisher|news-agency|newsagency|site-name|origin)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|a|div|p|small|b|strong)>/i);
  if (cm) {
    const t = cleanText(cm[1]).replace(/\s+/g, " ").replace(/^منبع\s*[:：]?\s*/, "").trim();
    if (t.length >= 2 && t.length <= 40) return t;
  }
  const tm = cleanText(html2).match(/منبع\s*[:：]\s*([^\n]{2,40})/);
  return tm ? tm[1].trim() : "";
}
__name(findSource, "findSource");
function pickSummary(after, title) {
  const cm = after.match(/<(p|div|span)\b[^>]*class=["'][^"']*(?:summary|lead|excerpt|desc|intro|teaser|brief|subtitle|sub-title|abstract)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i);
  if (cm) {
    const t = cleanText(cm[2]).replace(/\s+/g, " ").trim();
    if (t.length >= 20 && t !== title) return t;
  }
  for (let seg of cleanText(after).split("\n")) {
    seg = seg.replace(/\s+/g, " ").trim();
    if (seg.length < 30 || seg.split(" ").length < 5 || seg === title || title.includes(seg) || /^(ادامه|بیشتر|more)/i.test(seg)) continue;
    return seg;
  }
  return "";
}
__name(pickSummary, "pickSummary");
function ldItems(html2, base) {
  const out = [];
  for (const m of html2.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const walk = /* @__PURE__ */ __name((n, depth) => {
      if (!n || depth > 6) return;
      if (Array.isArray(n)) {
        for (const x of n) walk(x, depth + 1);
        return;
      }
      if (typeof n !== "object") return;
      const type = [].concat(n["@type"] || []).join(" ");
      if (/Article|Posting|Report|ListItem/i.test(type)) {
        const title = cleanText(n.headline || n.name || "");
        const raw = n.url || (typeof n.mainEntityOfPage === "string" ? n.mainEntityOfPage : n.mainEntityOfPage?.["@id"]) || n["@id"] || (typeof n.item === "string" ? n.item : n.item?.url) || "";
        const link = absUrl(raw, base);
        let im = Array.isArray(n.image) ? n.image[0] : n.image;
        im = typeof im === "string" ? im : im?.url;
        if (link && title.length >= 10) out.push({
          title,
          link,
          summary: cleanText(n.description || ""),
          image: validImg(absUrl(im || "", base)) ? absUrl(im || "", base) : "",
          date: Date.parse(n.datePublished || "") || 0,
          source: cleanText(n.publisher?.name || n.sourceOrganization?.name || n.provider?.name || "")
        });
      }
      for (const k of ["@graph", "itemListElement", "item", "mainEntity", "hasPart"]) if (n[k]) walk(n[k], depth + 1);
    }, "walk");
    walk(data, 0);
  }
  return out;
}
__name(ldItems, "ldItems");
function scrapePage(rawHtml, pageUrl) {
  const html2 = rawHtml.slice(0, MAX_HTML_CHARS);
  let base;
  try {
    base = new URL(pageUrl);
  } catch {
    return [];
  }
  const ld = /* @__PURE__ */ new Map();
  for (const x of ldItems(html2, pageUrl)) {
    try {
      if (looksLikeArticle(new URL(x.link), base) && !ld.has(linkKey(x.link))) ld.set(linkKey(x.link), x);
    } catch {
    }
  }
  const h = html2.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|nav|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const groups = /* @__PURE__ */ new Map();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while (m = re.exec(h)) {
    const hm = m[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!hm) continue;
    const href = absUrl(hm[1] ?? hm[2] ?? hm[3] ?? "", pageUrl);
    if (!href) continue;
    let u;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) u.searchParams.delete(k);
    if (!looksLikeArticle(u, base)) continue;
    const inner = m[2], end = m.index + m[0].length;
    const hd = inner.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
    const lines = cleanText(hd ? hd[1] : inner).split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
    let text = lines.find(isTitleText) || "";
    if (!text) {
      const ta = m[1].match(/\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i) || [];
      const t2 = cleanText(ta[1] ?? ta[2] ?? "").replace(/\s+/g, " ");
      if (isTitleText(t2)) text = t2;
    }
    let g = groups.get(u.href);
    if (!g) {
      g = { href: u.href, first: m.index, titleEnd: 0, title: "", img: "", sum: "" };
      groups.set(u.href, g);
    }
    if (text && text.length > g.title.length) {
      g.title = text;
      g.titleEnd = end;
      if (!hd && lines.length > 1) g.sum = lines.find((l) => l !== text && l.length >= 30 && l.split(" ").length >= 5) || "";
    }
    if (!g.img) g.img = firstImg(inner, pageUrl);
  }
  const list = [...groups.values()].filter((g) => g.title).slice(0, MAX_SCRAPE_ITEMS);
  const items = [], seen = /* @__PURE__ */ new Set();
  for (let i = 0; i < list.length; i++) {
    const g = list[i], key = linkKey(g.href), L = ld.get(key) || {};
    const prevEnd = i ? list[i - 1].titleEnd : 0;
    const nextStart = i < list.length - 1 ? list[i + 1].first : h.length;
    const before = h.slice(Math.max(prevEnd, g.first - 2500), g.first);
    const after = h.slice(g.titleEnd, Math.max(g.titleEnd, Math.min(nextStart, g.titleEnd + 3e3)));
    seen.add(key);
    items.push({
      title: (g.title || L.title).slice(0, 300),
      link: g.href,
      guid: g.href,
      scraped: true,
      summary: (L.summary || g.sum || pickSummary(after, g.title)).slice(0, 1500),
      image: L.image || g.img || lastImg(before, pageUrl) || firstImg(after, pageUrl),
      date: L.date || findDate(after.slice(0, 1500)) || findDate(before.slice(-300)),
      source: L.source || findSource(after.slice(0, 1500))
    });
  }
  for (const [key, L] of ld) {
    if (items.length >= MAX_SCRAPE_ITEMS) break;
    if (seen.has(key) || !isTitleText(L.title)) continue;
    items.push({ title: L.title.slice(0, 300), link: L.link, guid: L.link, scraped: true, summary: L.summary.slice(0, 1500), image: L.image, date: L.date, source: L.source });
  }
  return items;
}
__name(scrapePage, "scrapePage");
function extractBody(html2) {
  const am = html2.match(/"articleBody"\s*:\s*"((?:[^"\\]|\.)*)"/);
  if (am) {
    try {
      const t = cleanBody(JSON.parse('"' + am[1] + '"'));
      if (t.length >= 200) return t;
    } catch {
    }
  }
  const h = html2.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|nav|footer|aside|form|figcaption)\b[\s\S]*?<\/\1>/gi, " ");
  let region = h, min = 50;
  const art = h.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  if (art && art[1].length > 400) {
    region = art[1];
    min = 40;
  } else {
    const k = h.search(/(articleBody|entry-content|post-content|news-body|article-body|story-body|news-text|content-body|body-text)/i);
    if (k > 0) region = h.slice(k);
  }
  const ps = [];
  for (const m of region.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const t = cleanBody(m[1]).replace(/\s+/g, " ").trim();
    if (/^(مطالب مرتبط|اخبار مرتبط|بیشتر بخوانید|برچسب|نظر شما|کد خبر)/.test(t)) break;
    if (t.length >= min && t !== ps[ps.length - 1]) ps.push(t);
  }
  return ps.join("\n\n");
}
__name(extractBody, "extractBody");
async function fetchArticleMeta(link, wantFull) {
  const out = { image: "", summary: "", date: 0, full: "", html: "", base: link };
  try {
    let r = await getPage(link, UA);
    if (r.status === 403 || r.status === 406) r = await getPage(link, BROWSER_UA);
    if (!r.ok) return out;
    const text = (await decodeBody(r)).slice(0, MAX_HTML_CHARS);
    out.html = text;
    out.base = r.url || link;
    const metas = {};
    for (const m of text.matchAll(/<meta\b[^>]*>/gi)) {
      const k = (m[0].match(/\b(?:property|name)=["']([^"']+)["']/i) || [])[1];
      const c = m[0].match(/\bcontent=(?:"([^"]*)"|'([^']*)')/i);
      if (k && c && !(k.toLowerCase() in metas)) metas[k.toLowerCase()] = decodeEntities(c[1] ?? c[2] ?? "");
    }
    out.image = absUrl(metas["og:image"] || metas["twitter:image"] || "", link);
    out.summary = cleanText(metas["og:description"] || metas["description"] || metas["twitter:description"] || "");
    out.date = Date.parse(metas["article:published_time"] || metas["og:published_time"] || "") || 0;
    if (!out.date) out.date = ldItems(text, link).map((x) => x.date).find(Boolean) || 0;
    if (wantFull) out.full = extractBody(text);
  } catch {
  }
  return out;
}
__name(fetchArticleMeta, "fetchArticleMeta");
async function fillMeta(item, wantFull) {
  const m = await fetchArticleMeta(item.link, wantFull);
  if (wantFull && m.full && m.full.length > String(item.full || "").length) item.full = m.full;
  // Upgrade even an existing RSS image: RSS image fields frequently point to
  // 150-400px thumbnails while the article page exposes the original image.
  const best = m.html ? await bestArticleImage(item, m.html, m.base) : "";
  if (best) item.image = best;
  else if (!item.image && m.image) item.image = m.image;
  if (!item.summary && m.summary) item.summary = m.summary;
  if (!item.date && m.date) item.date = m.date;
  item.imageQualityChecked = true;
  delete m.html;
  delete m.base;
}
__name(fillMeta, "fillMeta");
function esc(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
__name(esc, "esc");
function cut(s, n) {
  s = String(s || "");
  if (s.length <= n) return s;
  if (n <= 0) return "";
  const p = s.slice(0, n), sp = p.lastIndexOf(" ");
  return (sp > n * 0.6 ? p.slice(0, sp) : p).trim() + "\u2026";
}
__name(cut, "cut");
function formatBytes(value) {
  const n = Math.max(0, Number(value) || 0);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
__name(formatBytes, "formatBytes");
function buildText(item, p, limit) {
  const title = cut(item.title, 250);
  const foot = p.foot || "";
  const tail = (item.showLink ? `

<a href="${esc(item.link)}">\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ${esc(item.siteName)}</a>` : "") + (foot ? `

${esc(foot)}` : "");
  const srcLine = item.source ? `

\u0645\u0646\u0628\u0639: ${esc(item.source)}` : "";
  const fixed = title.length + 4 + (item.showLink ? ("\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 " + item.siteName).length + 8 : 0) + foot.length + 4 + srcLine.length;
  const room = Math.min(limit - fixed - 40, item.showLink ? 900 : 1200);
  const summary = room > 40 ? cut(item.summary, room) : "";
  return (title ? `<b>${esc(title)}</b>` : "") + (summary ? `${title ? "\n\n" : ""}${esc(summary)}` : "") + srcLine + tail;
}
__name(buildText, "buildText");
function buildPlain(item, p, limit) {
  const title = cut(item.title, 250);
  const srcLine = item.source ? `

\u0645\u0646\u0628\u0639: ${item.source}` : "";
  const tail = srcLine + (item.showLink ? `

\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ${item.siteName}:
${item.link}` : "") + (p.foot ? `

${p.foot}` : "");
  const room = Math.min(limit - title.length - tail.length - 10, item.showLink ? 900 : 1200);
  const summary = room > 40 ? cut(item.summary, room) : "";
  return (title + (summary ? `

${summary}` : "") + tail).trim();
}
__name(buildPlain, "buildPlain");
function buildFull(item, p, html2) {
  const e = html2 ? esc : ((x) => String(x || ""));
  const title = cut(item.title, 250);
  const link = item.showLink ? html2 ? `

<a href="${esc(item.link)}">\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ${esc(item.siteName)}</a>` : `

\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ${item.siteName}:
${item.link}` : "";
  return {
    title: html2 ? `<b>${esc(title)}</b>` : title,
    body: e(cut(item.full, FULL_MAX)),
    tail: (item.source ? `

\u0645\u0646\u0628\u0639: ${e(item.source)}` : "") + link + (p.foot ? `

${e(p.foot)}` : "")
  };
}
__name(buildFull, "buildFull");
function splitMsg(text, limit) {
  const out = [];
  let rest = String(text || "").trim();
  while (rest.length > limit) {
    let i = rest.lastIndexOf("\n\n", limit);
    if (i < limit * 0.5) i = rest.lastIndexOf("\n", limit);
    if (i < limit * 0.5) i = rest.lastIndexOf(" ", limit);
    if (i < limit * 0.3) i = limit;
    out.push(rest.slice(0, i).trim());
    rest = rest.slice(i).trim();
  }
  if (rest) out.push(rest);
  return out;
}
__name(splitMsg, "splitMsg");
function packFull(head, body, tail, limit) {
  const chunks = splitMsg(head ? `${head}

${body}` : body, limit);
  const last = chunks.length ? chunks.pop() : "";
  if (last.length + tail.length <= limit) chunks.push(last + tail);
  else {
    if (last) chunks.push(last);
    if (tail.trim()) chunks.push(tail.trim());
  }
  return chunks;
}
__name(packFull, "packFull");
function sniffImageType(buf) {
  const b = new Uint8Array(buf.slice(0, 16));
  if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (b.length >= 8 && b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71) return "image/png";
  if (b.length >= 6 && b[0] === 71 && b[1] === 73 && b[2] === 70 && b[3] === 56) return "image/gif";
  if (b.length >= 12 && b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80) return "image/webp";
  return "";
}
__name(sniffImageType, "sniffImageType");
function imageTypeFromUrl(u) {
  const m = String(u || "").split("?")[0].match(/\.(jpe?g|png|webp|gif)$/i);
  if (!m) return "";
  const e = m[1].toLowerCase();
  return e === "png" ? "image/png" : e === "webp" ? "image/webp" : e === "gif" ? "image/gif" : "image/jpeg";
}
__name(imageTypeFromUrl, "imageTypeFromUrl");
function resolveImageType(declared, buf, url) {
  declared = String(declared || "").split(";")[0].trim().toLowerCase();
  if (/^image\//.test(declared)) return declared;
  const sniffed = sniffImageType(buf);
  if (sniffed) return sniffed;
  if (!declared || declared === "application/octet-stream" || declared === "binary/octet-stream") {
    const byExt = imageTypeFromUrl(url);
    if (byExt) return byExt;
  }
  return "";
}
__name(resolveImageType, "resolveImageType");
async function imageBlob(item) {
  if (item._blob) return item._blob;
  const sourcePath = String(item.tgFilePath || "");
  const sourceToken = String(item._sourceBotToken || "");
  let imageUrl = String(item.image || "");
  if (sourcePath && sourceToken) imageUrl = `https://api.telegram.org/file/bot${sourceToken}/${sourcePath}`;
  if (!imageUrl) throw new Error("\u0646\u0634\u0627\u0646\u06CC \u06CC\u0627 \u0645\u0633\u06CC\u0631 \u0641\u0627\u06CC\u0644 \u0639\u06A9\u0633 \u0645\u0648\u062C\u0648\u062F \u0646\u06CC\u0633\u062A");
  let origin = "";
  try {
    origin = new URL(imageUrl).origin;
  } catch {
    throw new Error("\u0646\u0634\u0627\u0646\u06CC \u0639\u06A9\u0633 \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A");
  }
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(imageUrl, {
        headers: { "user-agent": UA, referer: origin + "/", accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
        redirect: "follow",
        signal: AbortSignal.timeout(45e3)
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const declared = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      const length = Number(r.headers.get("content-length") || 0);
      if (length > 30 * 1024 * 1024) throw new Error("حجم عکس بیش از ۳۰ مگابایت است");
      const buf = await r.arrayBuffer();
      if (!buf.byteLength) throw new Error("\u0641\u0627\u06CC\u0644 \u0639\u06A9\u0633 \u062E\u0627\u0644\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A \u0634\u062F");
      if (buf.byteLength > 30 * 1024 * 1024) throw new Error("حجم عکس بیش از ۳۰ مگابایت است");
      const type = resolveImageType(declared, buf, imageUrl);
      if (!type) throw new Error("\u0645\u062D\u062A\u0648\u0627\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A\u06CC \u0639\u06A9\u0633 \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A (Content-Type: " + (declared || "\u0646\u0627\u0645\u0634\u062E\u0635") + ")");
      return item._blob = { buf, type };
    } catch (e) {
      lastError = String(e?.message || e);
      if (attempt < 2) await sleep(350 * (attempt + 1));
    }
  }
  throw new Error("\u062F\u0631\u06CC\u0627\u0641\u062A \u0639\u06A9\u0633 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: " + lastError);
}
__name(imageBlob, "imageBlob");
async function sendSourcePhotoUpload(token, chat, item, caption, keyboard) {
  const path = String(item.tgFilePath || "");
  if (!path) throw new Error("\u0645\u0633\u06CC\u0631 \u0641\u0627\u06CC\u0644 \u0639\u06A9\u0633 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u062F\u0631 \u062F\u0633\u062A\u0631\u0633 \u0646\u06CC\u0633\u062A");
  const sourceToken = String(item._sourceBotToken || token);
  const r = await fetch(`https://api.telegram.org/file/bot${sourceToken}/${path}`, { headers: { accept: "image/*" }, signal: AbortSignal.timeout(3e4) });
  if (!r.ok) throw new Error("\u062F\u0631\u06CC\u0627\u0641\u062A \u0639\u06A9\u0633 \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: HTTP " + r.status);
  const declared = String(r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const length = Number(r.headers.get("content-length") || 0);
  if (length > 10 * 1024 * 1024) throw new Error("\u062D\u062C\u0645 \u0639\u06A9\u0633 \u0628\u06CC\u0634 \u0627\u0632 \u06F1\u06F0 \u0645\u06AF\u0627\u0628\u0627\u06CC\u062A \u0627\u0633\u062A");
  const buf = await r.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > 10 * 1024 * 1024) throw new Error("\u0627\u0646\u062F\u0627\u0632\u0647 \u0639\u06A9\u0633 \u062F\u0631\u06CC\u0627\u0641\u062A\u06CC \u0645\u0639\u062A\u0628\u0631 \u0646\u06CC\u0633\u062A");
  const type = resolveImageType(declared, buf, path);
  if (!type) throw new Error("\u0641\u0627\u06CC\u0644 \u062F\u0631\u06CC\u0627\u0641\u062A\u06CC \u0627\u0632 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0639\u06A9\u0633 \u0646\u06CC\u0633\u062A");
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("parse_mode", "HTML");
  fd.append("caption", String(caption || ""));
  if (keyboard) fd.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
  fd.append("photo", new Blob([buf], { type }), "source-photo." + (type === "image/png" ? "png" : type === "image/webp" ? "webp" : type === "image/gif" ? "gif" : "jpg"));
  const out = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd, signal: AbortSignal.timeout(45e3) });
  const data = await out.json().catch(() => ({}));
  if (!out.ok || !data.ok) throw new Error(data.description || `Telegram sendPhoto error (${out.status})`);
  return data.result;
}
__name(sendSourcePhotoUpload, "sendSourcePhotoUpload");
async function sendSourcePublicPhotoUpload(token, chat, item, caption, keyboard) {
  const { buf, type } = await imageBlob(item);
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("parse_mode", "HTML");
  fd.append("caption", String(caption || ""));
  if (keyboard) fd.append("reply_markup", JSON.stringify({ inline_keyboard: keyboard }));
  fd.append("photo", new Blob([buf], { type }), "source-photo." + (type === "image/png" ? "png" : type === "image/webp" ? "webp" : type === "image/gif" ? "gif" : "jpg"));
  const out = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd, signal: AbortSignal.timeout(45e3) });
  const data = await out.json().catch(() => ({}));
  if (!out.ok || !data.ok) throw new Error(data.description || `Telegram sendPhoto error (${out.status})`);
  return data.result;
}
__name(sendSourcePublicPhotoUpload, "sendSourcePublicPhotoUpload");
async function telegram(token, method, payload, retry = true) {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25e3)
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 429 && retry) {
    await sleep(Math.min(Number(data?.parameters?.retry_after) || 5, 25) * 1e3);
    return telegram(token, method, payload, false);
  }
  if (!r.ok || !data.ok) throw new Error(data.description || `Telegram API error (${r.status})`);
  return data.result;
}
__name(telegram, "telegram");
async function sendPhotoUpload(token, chat, item, caption) {
  const { buf, type } = await imageBlob(item);
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : type === "image/gif" ? "gif" : "jpg";
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("parse_mode", "HTML");
  fd.append("caption", String(caption || ""));
  fd.append("photo", new Blob([buf], { type }), "photo." + ext);
  const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd, signal: AbortSignal.timeout(45e3) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.description || `Telegram API error (${res.status})`);
  return data.result;
}
__name(sendPhotoUpload, "sendPhotoUpload");
async function tgPhoto(token, chat, item, caption) {
  if (item.isTelegramSource && item.image) {
    await sendPhotoUpload(token, chat, item, caption);
    return;
  }
  if (item.tgFilePath && item._sourceBotToken) {
    await sendPhotoUpload(token, chat, item, caption);
    return;
  }
  if (/^https:\/\/api\.telegram\.org\/file\/bot/i.test(String(item.image || ""))) {
    await sendPhotoUpload(token, chat, item, caption);
    return;
  }
  try {
    await telegram(token, "sendPhoto", { chat_id: chat, parse_mode: "HTML", photo: item.image, caption });
  } catch (e1) {
    try {
      await sendPhotoUpload(token, chat, item, caption);
    } catch (e2) {
      throw new Error(`${e1.message} | ${e2.message}`);
    }
  }
}
__name(tgPhoto, "tgPhoto");
var SOURCE_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
var SOURCE_TELEGRAM_FILE_MAX_BYTES = 20 * 1024 * 1024;
function safePublicTelegramMediaUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return "";
    const host = u.hostname.toLowerCase();
    if (!(host === "t.me" || host.endsWith(".telegram.org") || host === "telegram.org" || host.endsWith(".telegram-cdn.org") || host === "telesco.pe" || host.endsWith(".telesco.pe") || host === "eitaa.com" || host.endsWith(".eitaa.com") || host === "ble.ir" || host.endsWith(".ble.ir") || host === "bale.ai" || host.endsWith(".bale.ai"))) return "";
    return u.href;
  } catch {
    return "";
  }
}
__name(safePublicTelegramMediaUrl, "safePublicTelegramMediaUrl");
async function fetchPublicSourceMedia(url, init = {}, maxRedirects = 4) {
  let current = safePublicTelegramMediaUrl(url);
  if (!current) throw new Error("نشانی رسانه عمومی معتبر یا مجاز نیست.");
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(current, { ...init, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) throw new Error("پاسخ انتقال رسانه فاقد نشانی مقصد است.");
    let next;
    try { next = new URL(location, current).href; } catch { throw new Error("نشانی انتقال رسانه معتبر نیست."); }
    if (!safePublicTelegramMediaUrl(next)) throw new Error("انتقال رسانه به دامنه غیرمجاز مسدود شد.");
    current = next;
  }
  throw new Error("تعداد انتقال‌های نشانی رسانه بیش از حد مجاز است.");
}
async function sourceVideoBlob(item) {
  if (item._sourceVideoBlob) return item._sourceVideoBlob;
  let sourceUrl = "";
  const path = item.tgVideoFilePath || item.tgAnimationFilePath;
  if (item.publicVideoUrl) {
    sourceUrl = safePublicTelegramMediaUrl(item.publicVideoUrl);
    if (!sourceUrl) throw new Error("\u0646\u0634\u0627\u0646\u06CC \u0648\u06CC\u062F\u06CC\u0648\u06CC \u0639\u0645\u0648\u0645\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0645\u0639\u062A\u0628\u0631 \u06CC\u0627 \u0627\u0645\u0646 \u0646\u06CC\u0633\u062A.");
  } else if (path && (item._sourceBotToken || item._controlBotToken)) {
    const fileToken = item._sourceBotToken || item._controlBotToken;
    sourceUrl = `https://api.telegram.org/file/bot${fileToken}/${path}`;
  } else {
    throw new Error("\u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC \u0648\u06CC\u062F\u06CC\u0648 \u0627\u0632 \u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 \u0639\u0645\u0648\u0645\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0642\u0627\u0628\u0644 \u0627\u0633\u062A\u062E\u0631\u0627\u062C \u0646\u0628\u0648\u062F\u061B \u0644\u06CC\u0646\u06A9 \u067E\u0633\u062A \u0628\u0631\u0627\u06CC \u0628\u0631\u0631\u0633\u06CC \u0645\u062F\u06CC\u0631 \u062B\u0628\u062A \u0634\u062F.");
  }
  const sourceLimit = item.publicVideoUrl ? SOURCE_VIDEO_MAX_BYTES : SOURCE_TELEGRAM_FILE_MAX_BYTES;
  if (Number(item.sourceVideoSize || 0) > sourceLimit) throw new Error(`حجم ویدیو بیشتر از سقف ${Math.round(sourceLimit / 1024 / 1024)} مگابایت است.`);
  const r = item.publicVideoUrl
    ? await fetchPublicSourceMedia(sourceUrl, { signal: AbortSignal.timeout(6e4) })
    : await fetch(sourceUrl, { signal: AbortSignal.timeout(6e4), redirect: "manual" });
  if (!r.ok) throw new Error("\u062F\u0631\u06CC\u0627\u0641\u062A \u0648\u06CC\u062F\u06CC\u0648 \u0627\u0632 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: HTTP " + r.status);
  const length = Number(r.headers.get("content-length") || 0);
  if (length > sourceLimit) throw new Error(`حجم ویدیو بیشتر از سقف ${Math.round(sourceLimit / 1024 / 1024)} مگابایت است.`);
  const type = r.headers.get("content-type") || "video/mp4";
  if (!/^video\//i.test(type) && !/^application\/octet-stream$/i.test(type) && !/^image\/gif$/i.test(type)) throw new Error("\u0646\u0634\u0627\u0646\u06CC \u0627\u0633\u062A\u062E\u0631\u0627\u062C\u200C\u0634\u062F\u0647 \u0628\u0647 \u0641\u0627\u06CC\u0644 \u0648\u06CC\u062F\u06CC\u0648\u06CC\u06CC \u0645\u0646\u062A\u0647\u06CC \u0646\u0634\u062F.");
  const buf = await r.arrayBuffer();
  if (!buf.byteLength) throw new Error("\u0641\u0627\u06CC\u0644 \u0648\u06CC\u062F\u06CC\u0648\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A\u06CC \u062E\u0627\u0644\u06CC \u0627\u0633\u062A.");
  if (buf.byteLength > sourceLimit) throw new Error(`حجم ویدیو بیشتر از سقف ${Math.round(sourceLimit / 1024 / 1024)} مگابایت است.`);
  return item._sourceVideoBlob = { buf, type };
}
__name(sourceVideoBlob, "sourceVideoBlob");
function safeDocumentName(value) {
  const name = String(value || "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);
  return name || "file";
}
function safePublicSourceFileUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return "";
    const host = u.hostname.toLowerCase();
    return host === "ble.ir" || host.endsWith(".ble.ir") ||
      host === "bale.ai" || host.endsWith(".bale.ai") ||
      host === "eitaa.com" || host.endsWith(".eitaa.com") ? u.href : "";
  } catch { return ""; }
}
async function fetchPublicSourceFile(url, init = {}, maxRedirects = 4) {
  let current = safePublicSourceFileUrl(url);
  if (!current) throw new Error("نشانی فایل عمومی معتبر یا مجاز نیست.");
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(current, { ...init, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) throw new Error("پاسخ انتقال فایل فاقد نشانی مقصد است.");
    let next;
    try { next = new URL(location, current).href; } catch { throw new Error("نشانی انتقال فایل معتبر نیست."); }
    if (!safePublicSourceFileUrl(next)) throw new Error("انتقال فایل به دامنه غیرمجاز مسدود شد.");
    current = next;
  }
  throw new Error("تعداد انتقال‌های نشانی فایل بیش از حد مجاز است.");
}
async function manualDocumentBlob(item) {
  if (item._documentBlob) return item._documentBlob;
  const publicUrl = safePublicSourceFileUrl(item.sourceDocumentUrl || item.publicDocumentUrl || "");
  if (publicUrl) {
    const r = await fetchPublicSourceFile(publicUrl, { headers: { "user-agent": PUBLIC_SOURCE_UA, accept: "application/pdf,application/octet-stream,*/*" }, signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error(`دریافت فایل از کانال مبدأ ناموفق بود: HTTP ${r.status}`);
    const len = Number(r.headers.get("content-length") || 0);
    if (len > 20 * 1024 * 1024) throw new Error("حجم فایل بیشتر از ۲۰ مگابایت است.");
    const buf = await r.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 20 * 1024 * 1024) throw new Error("فایل خالی یا بزرگ‌تر از ۲۰ مگابایت است.");
    const head = new Uint8Array(buf.slice(0, 5));
    const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;
    const declared = String(r.headers.get("content-type") || item.sourceDocumentMime || "application/octet-stream").split(";")[0].trim().toLowerCase();
    if (/pdf/i.test(declared) && !isPdf) throw new Error("فایل با عنوان PDF دریافت شد اما امضای PDF معتبر نیست.");
    const pathName = decodeURIComponent(new URL(publicUrl).pathname.split("/").pop() || "document").replace(/[?#].*$/, "");
    const name = safeDocumentName(item.sourceDocumentName || pathName || "document");
    return item._documentBlob = { buf, type: isPdf ? "application/pdf" : declared, name: /\.[a-z0-9]{2,8}$/i.test(name) ? name : name + (isPdf ? ".pdf" : "") };
  }
  const path = String(item.tgDocumentFilePath || "");
  const token = String(item._sourceBotToken || item._controlBotToken || "");
  if (!path || !token) throw new Error("مسیر فایل برای دریافت وجود ندارد.");
  const r = await fetch(`https://api.telegram.org/file/bot${token}/${path}`, { signal: AbortSignal.timeout(45000), redirect: "follow" });
  if (!r.ok) throw new Error(`دریافت فایل از تلگرام ناموفق بود: HTTP ${r.status}`);
  const len = Number(r.headers.get("content-length") || 0);
  if (len > 20 * 1024 * 1024) throw new Error("حجم فایل بیشتر از ۲۰ مگابایت است.");
  const buf = await r.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > 20 * 1024 * 1024) throw new Error("فایل خالی یا بزرگ‌تر از ۲۰ مگابایت است.");
  const type = String(item.tgDocumentMime || "application/octet-stream").split(";")[0].trim() || "application/octet-stream";
  return item._documentBlob = { buf, type, name: safeDocumentName(item.tgDocumentName) };
}

async function sendTelegramSourceVideo(token, chat, p, item) {
  if (item.isSourceVideo && !item.publicVideoUrl && !(item.tgVideoFilePath || item.tgAnimationFilePath)) throw new Error("\u062A\u0644\u06AF\u0631\u0627\u0645 \u0641\u0642\u0637 \u06A9\u0627\u0648\u0631 \u0648\u06CC\u062F\u06CC\u0648 \u0631\u0627 \u062F\u0631 \u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 \u0639\u0645\u0648\u0645\u06CC \u0646\u0634\u0627\u0646 \u062F\u0627\u062F\u0647 \u0648 \u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC \u0631\u0627 \u0627\u0631\u0627\u0626\u0647 \u0646\u06A9\u0631\u062F\u0647 \u0627\u0633\u062A.");
  const { buf, type } = await sourceVideoBlob(item);
  const isAnimation = !!(item.isSourceAnimation || item.tgAnimationFilePath);
  const fd = new FormData();
  fd.append("chat_id", chat);
  const videoFull = !item.manualMediaCaption && item.fullMode && item.full ? buildFull(item, { ...p, foot: "" }, true) : null;
  const videoCompleteCaption = videoFull ? `${videoFull.title}${videoFull.body ? `

${videoFull.body}` : ""}${videoFull.tail}` : "";
  const videoCaptionFits = !!videoFull && videoCompleteCaption.length <= 1e3;
  const caption = item.manualMediaCaption ? cut(esc(item.manualCaptionText || ""), 1e3) : videoFull ? videoCaptionFits ? videoCompleteCaption : cut(videoFull.title, 900) : cut(buildText(item, { ...p, foot: "" }, 1e3), 1e3);
  fd.append("caption", caption);
  fd.append("parse_mode", "HTML");
  fd.append(isAnimation ? "animation" : "video", new Blob([buf], { type }), isAnimation ? "animation.mp4" : "video.mp4");
  const method = isAnimation ? "sendAnimation" : "sendVideo";
  const out = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: fd, signal: AbortSignal.timeout(6e4) });
  const data = await out.json().catch(() => ({}));
  if (!out.ok || !data.ok) throw new Error(data.description || `Telegram API error (${out.status})`);
  if (videoFull && !videoCaptionFits) {
    const remainder = [videoFull.body, videoFull.tail].filter(Boolean).join("");
    for (const part of packFull("", remainder, "", 3900)) {
      await telegram(token, "sendMessage", { chat_id: chat, parse_mode: "HTML", text: part, link_preview_options: { is_disabled: true } });
    }
  }
  return "";
}
__name(sendTelegramSourceVideo, "sendTelegramSourceVideo");
async function sendTelegramFull(token, chat, p, item) {
  if (item.manualMediaCaption) {
    if (!(item.image || item.tgFilePath || item.tgFileId)) throw new Error("\u0641\u0627\u06CC\u0644 \u0639\u06A9\u0633 \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0633\u062A\u06CC \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
    await tgPhoto(token, chat, item, cut(esc(item.manualCaptionText || ""), 1024));
    return "";
  }
  const f = buildFull(item, p, true);
  const single = `${f.title}

${f.body}${f.tail}`;
  let warn = item.image || item.tgFilePath || item.tgFileId ? "" : "\u0639\u06A9\u0633\u06CC \u0628\u0631\u0627\u06CC \u062E\u0628\u0631 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F", head = f.title;
  if (item.image || item.tgFilePath || item.tgFileId) {
    const caption = single.length <= 1024 ? single : f.title;
    try {
      await tgPhoto(token, chat, item, caption);
      if (caption === single) return "";
      head = "";
    } catch (e) {
      if (item.isTelegramSource) throw new Error(`\u0627\u0646\u062A\u0634\u0627\u0631 \u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${e.message}`);
      warn = `\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F (${e.message})`;
    }
  }
  let first = true;
  for (const text of packFull(head, f.body, f.tail, 4096)) {
    if (!first) await sleep(400);
    first = false;
    await telegram(token, "sendMessage", { chat_id: chat, parse_mode: "HTML", text, link_preview_options: { is_disabled: true } });
  }
  return warn;
}
__name(sendTelegramFull, "sendTelegramFull");
async function sendTelegramManualMedia(token, chat, item) {
  const media = Array.isArray(item.manualMedia) ? item.manualMedia : [];
  if (!media.length) throw new Error("\u0641\u0647\u0631\u0633\u062A \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u062E\u0627\u0644\u06CC \u0627\u0633\u062A.");
  if (media.length > 10) throw new Error("\u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u0631 \u0647\u0631 \u0622\u0644\u0628\u0648\u0645 \u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0641\u0627\u06CC\u0644 \u0645\u06CC\u200C\u067E\u0630\u06CC\u0631\u062F.");
  const caption = String(item.manualCaptionText || "").trim();
  if (!caption) throw new Error("\u06A9\u067E\u0634\u0646 \u062E\u0628\u0631 \u062E\u0627\u0644\u06CC \u0627\u0633\u062A\u061B \u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0633\u0627\u0646\u0647 \u0628\u062F\u0648\u0646 \u0645\u062A\u0646\u060C \u0627\u0631\u0633\u0627\u0644 \u0645\u062A\u0648\u0642\u0641 \u0634\u062F.");
  if (caption.length > 1024) throw new Error("\u06A9\u067E\u0634\u0646 \u0628\u0631\u0627\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0628\u06CC\u0634 \u0627\u0632 \u06F1\u06F0\u06F2\u06F4 \u06A9\u0627\u0631\u0627\u06A9\u062A\u0631 \u0627\u0633\u062A\u061B \u0645\u062A\u0646 \u0631\u0627 \u06A9\u0648\u062A\u0627\u0647\u200C\u062A\u0631 \u06A9\u0646 \u062A\u0627 \u0628\u062F\u0648\u0646 \u062D\u0630\u0641 \u0645\u0646\u062A\u0634\u0631 \u0634\u0648\u062F.");
  const prepared = [];
  for (const entry of media) {
    const f = { ...item, _sourceBotToken: item._controlBotToken || item._sourceBotToken || "" };
    if (entry.type === "photo") {
      f.tgFilePath = entry.filePath;
      f.tgVideoFilePath = "";
      f.tgAnimationFilePath = "";
      f.image = "";
      const blob = await imageBlob(f);
      prepared.push({ mediaType: "photo", ...blob, name: `photo-${prepared.length + 1}.${blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg"}` });
    } else if (entry.type === "video") {
      f.tgFilePath = "";
      f.tgVideoFilePath = entry.filePath;
      f.tgAnimationFilePath = "";
      const blob = await sourceVideoBlob(f);
      prepared.push({ mediaType: "video", ...blob, name: `video-${prepared.length + 1}.mp4` });
    } else if (entry.type === "document") {
      f.tgDocumentFilePath = entry.filePath;
      f.tgDocumentName = entry.fileName;
      f.tgDocumentMime = entry.mimeType;
      const blob = await manualDocumentBlob(f);
      prepared.push({ mediaType: "document", ...blob, name: blob.name });
    } else if (entry.type === "animation") {
      if (media.length > 1) throw new Error("\u0628\u0631\u0627\u06CC \u0622\u0644\u0628\u0648\u0645 \u0686\u0646\u062F\u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC\u060C \u0641\u0627\u06CC\u0644 GIF/Animation \u0631\u0627 \u0628\u0627 \u0648\u06CC\u062F\u06CC\u0648 MP4 \u062C\u0627\u06CC\u06AF\u0632\u06CC\u0646 \u06A9\u0646\u061B \u062A\u0644\u06AF\u0631\u0627\u0645 \u0627\u0646\u06CC\u0645\u06CC\u0634\u0646 \u0631\u0627 \u062F\u0627\u062E\u0644 \u0622\u0644\u0628\u0648\u0645 \u0646\u0645\u06CC\u200C\u067E\u0630\u06CC\u0631\u062F.");
      f.tgFilePath = "";
      f.tgVideoFilePath = "";
      f.tgAnimationFilePath = entry.filePath;
      const { buf, type } = await sourceVideoBlob(f);
      const fd2 = new FormData();
      fd2.append("chat_id", String(chat));
      fd2.append("caption", esc(caption));
      fd2.append("parse_mode", "HTML");
      fd2.append("animation", new Blob([buf], { type }), "animation.mp4");
      const r2 = await fetch(`https://api.telegram.org/bot${token}/sendAnimation`, { method: "POST", body: fd2, signal: AbortSignal.timeout(6e4) });
      const data2 = await r2.json().catch(() => ({}));
      if (!r2.ok || !data2.ok) throw new Error(data2.description || `Telegram sendAnimation error (${r2.status})`);
      return "";
    } else {
      throw new Error("\u0646\u0648\u0639 \u06CC\u06A9\u06CC \u0627\u0632 \u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u062F\u0633\u062A\u06CC \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.");
    }
  }
  if (prepared.some((x) => x.mediaType === "document")) {
    for (let i = 0; i < prepared.length; i++) {
      const one = prepared[i];
      const fd = new FormData();
      fd.append("chat_id", String(chat));
      fd.append("caption", i === 0 ? esc(caption) : "");
      fd.append("parse_mode", "HTML");
      const field = one.mediaType === "photo" ? "photo" : one.mediaType === "video" ? "video" : "document";
      fd.append(field, new Blob([one.buf], { type: one.type }), one.name);
      const r = await fetch(`https://api.telegram.org/bot${token}/send${field[0].toUpperCase()+field.slice(1)}`, { method: "POST", body: fd, signal: AbortSignal.timeout(60000) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.ok) throw new Error(data.description || `Telegram send${field} error (${r.status})`);
      if (i < prepared.length - 1) await sleep(500);
    }
    return "";
  }
  if (prepared.length === 1) {
    const one = prepared[0];
    const fd2 = new FormData();
    fd2.append("chat_id", String(chat));
    fd2.append("caption", esc(caption));
    fd2.append("parse_mode", "HTML");
    if (one.mediaType === "photo") {
      fd2.append("photo", new Blob([one.buf], { type: one.type }), one.name);
      const r2 = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: fd2, signal: AbortSignal.timeout(6e4) });
      const data2 = await r2.json().catch(() => ({}));
      if (!r2.ok || !data2.ok) throw new Error(data2.description || `Telegram sendPhoto error (${r2.status})`);
    } else {
      fd2.append("video", new Blob([one.buf], { type: /^video\//i.test(one.type) ? one.type : "video/mp4" }), one.name);
      const r2 = await fetch(`https://api.telegram.org/bot${token}/sendVideo`, { method: "POST", body: fd2, signal: AbortSignal.timeout(6e4) });
      const data2 = await r2.json().catch(() => ({}));
      if (!r2.ok || !data2.ok) throw new Error(data2.description || `Telegram sendVideo error (${r2.status})`);
    }
    return "";
  }
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  const payload = prepared.map((x, i) => ({
    type: x.mediaType,
    media: `attach://file${i}`,
    ...i === 0 ? { caption: esc(caption), parse_mode: "HTML" } : {}
  }));
  fd.append("media", JSON.stringify(payload));
  prepared.forEach((x, i) => fd.append(`file${i}`, new Blob([x.buf], { type: x.mediaType === "photo" ? x.type : /^video\//i.test(x.type) ? x.type : "video/mp4" }), x.name));
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMediaGroup`, { method: "POST", body: fd, signal: AbortSignal.timeout(9e4) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok || !Array.isArray(data.result) || data.result.length !== prepared.length) {
    throw new Error(data.description || `Telegram sendMediaGroup error (${r.status})`);
  }
  return "";
}
__name(sendTelegramManualMedia, "sendTelegramManualMedia");
async function sendTelegramSourceAlbum(token, chat, p, item) {
  const media = item.sourceMedia || [];
  if (media.length < 2 || media.length > 10) throw new Error("آلبوم تلگرام باید بین ۲ تا ۱۰ رسانه داشته باشد.");
  if (media.some(x => !["photo", "video"].includes(x.type))) throw new Error("آلبوم ترکیبی شامل سند یا فایل غیرقابل‌پیوست است؛ برای جلوگیری از انتشار ناقص، ارسال متوقف شد.");
  // Download and validate every member before sending anything.
  const prepared = [];
  for (let i = 0; i < media.length; i++) {
    const m = media[i];
    const fileItem = { ...item, image: m.type === "photo" ? m.url : "", publicVideoUrl: m.type === "video" ? m.url : "", tgFilePath: "", tgFileId: "", tgVideoFilePath: "", tgVideoFileId: "", tgAnimationFilePath: "", tgAnimationFileId: "", sourceMedia: [] };
    const blob = m.type === "photo" ? await imageBlob(fileItem) : await sourceVideoBlob(fileItem);
    if (!blob?.buf || !blob.buf.byteLength) throw new Error(`دریافت رسانه شماره ${i + 1} آلبوم ناموفق بود؛ هیچ بخشی منتشر نشد.`);
    prepared.push({ type: m.type, buf: blob.buf, mime: blob.type || (m.type === "photo" ? "image/jpeg" : "video/mp4"), name: blob.name || `${m.type}-${i + 1}.${m.type === "photo" ? "jpg" : "mp4"}` });
  }
  const caption = buildText(item, p, 1024);
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("media", JSON.stringify(prepared.map((x, i) => ({ type: x.type, media: `attach://file${i}`, ...(i === 0 && caption ? { caption, parse_mode: "HTML" } : {}) }))));
  prepared.forEach((x, i) => fd.append(`file${i}`, new Blob([x.buf], { type: x.mime }), x.name));
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMediaGroup`, { method: "POST", body: fd, signal: AbortSignal.timeout(120000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok || !Array.isArray(data.result) || data.result.length !== prepared.length) throw new Error(data.description || `Telegram sendMediaGroup error (${r.status}); آلبوم منتشر نشد.`);
  return "";
}
async function sendTelegram(token, chat, p, item) {
  if (item.sourceMediaUnavailable) throw new Error(`رسانه اصلی کامل دریافت نشده است؛ برای جلوگیری از انتشار ناقص، انتشار متوقف شد. ${item.sourceMediaIssue || ""}`.trim());
  if (item.manualMediaCaption && Array.isArray(item.manualMedia) && item.manualMedia.length) return sendTelegramManualMedia(token, chat, item);
  if (item.isTelegramSource && Array.isArray(item.sourceMedia) && item.sourceMedia.length > 1 && item.sourceMedia.every(x => ["photo", "video"].includes(x.type))) return sendTelegramSourceAlbum(token, chat, p, item);
  if (item.tgDocumentFilePath || item.sourceDocumentUrl || (Array.isArray(item.sourceMedia) && item.sourceMedia.some(m => m.type === "document"))) {
    const docMedia = Array.isArray(item.sourceMedia) ? item.sourceMedia.find(m => m.type === "document") : null;
    const docItem = { ...item, sourceDocumentUrl: docMedia?.url || item.sourceDocumentUrl || "", sourceDocumentName: docMedia?.name || item.sourceDocumentName || "", sourceDocumentMime: docMedia?.mimeType || item.sourceDocumentMime || "", _sourceBotToken: item._sourceBotToken || token };
    const caption = buildText(item, p, 1024);
    try {
      const { buf, type, name } = await manualDocumentBlob(docItem);
      const fd = new FormData(); fd.append("chat_id", String(chat));
      if (caption) { fd.append("caption", caption); fd.append("parse_mode", "HTML"); }
      fd.append("document", new Blob([buf], { type }), name);
      const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: fd, signal: AbortSignal.timeout(60000) });
      const data = await r.json().catch(() => ({})); if (!r.ok || !data.ok) throw new Error(data.description || `Telegram sendDocument error (${r.status})`);
    } catch (e) {
      await telegram(token, "sendMessage", { chat_id: chat, parse_mode: "HTML", text: caption || buildText(item, p, 3900) });
      console.error("source document fallback:", e?.message || e);
      return `فایل ضمیمه ارسال نشد؛ متن خبر ارسال شد: ${String(e?.message || e).slice(0,160)}`;
    }
    return "";
  }
  if (item.isSourceVideo || item.publicVideoUrl || item.tgVideoFilePath || item.tgAnimationFilePath) return sendTelegramSourceVideo(token, chat, p, item);
  if (item.fullMode && item.full) return sendTelegramFull(token, chat, p, item);
  const base = { chat_id: chat, parse_mode: "HTML" };
  let warn = "\u0639\u06A9\u0633\u06CC \u0628\u0631\u0627\u06CC \u062E\u0628\u0631 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F";
  if (item.image) {
    const caption = buildText(item, p, 1024);
    try {
      if (item.isTelegramSource) await tgPhoto(token, chat, item, caption);
      else await telegram(token, "sendPhoto", { ...base, photo: item.image, caption });
      return "";
    } catch (e1) {
      try {
        await sendPhotoUpload(token, chat, item, caption);
        return "";
      } catch (e2) {
        if (item.isTelegramSource) throw new Error(`\u0627\u0646\u062A\u0634\u0627\u0631 \u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${e1.message} | ${e2.message}`);
        warn = `\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F (${e1.message} | ${e2.message})`;
      }
    }
  }
  await telegram(token, "sendMessage", { ...base, text: buildText(item, p, 4096), link_preview_options: { is_disabled: true } });
  return warn;
}
__name(sendTelegram, "sendTelegram");
async function sendPlainGeneric(io, p, item) {
  if (item.sourceMediaUnavailable) throw new Error(`رسانه اصلی کامل دریافت نشده است؛ برای جلوگیری از انتشار ناقص، انتشار متوقف شد. ${item.sourceMediaIssue || ""}`.trim());
  if (item.isTelegramSource && Array.isArray(item.sourceMedia) && item.sourceMedia.length > 1) {
    if (item.sourceMedia.length > 10) throw new Error("حداکثر ۱۰ فایل از هر پست پشتیبانی می‌شود.");
    const caption = buildPlain(item, p, io.cap);
    for (let i = 0; i < item.sourceMedia.length; i++) {
      const media = item.sourceMedia[i];
      const fileItem = { ...item, image: media.type === "photo" ? media.url : "", publicVideoUrl: media.type === "video" ? media.url : "", publicImageUrl: media.type === "photo" ? media.url : "", sourceDocumentUrl: media.type === "document" ? media.url : "", sourceDocumentName: media.name || item.sourceDocumentName || "", sourceDocumentMime: media.mimeType || item.sourceDocumentMime || "", tgFilePath: "", tgFileId: "", tgVideoFilePath: "", tgVideoFileId: "", tgAnimationFilePath: "", tgAnimationFileId: "", isSourceVideo: media.type === "video" ? 1 : 0, sourceMedia: [] };
      if (media.type === "video") {
        if (!io.video) throw new Error("ارسال ویدیو در این مقصد پشتیبانی نمی‌شود.");
        await io.video(fileItem, i === 0 ? caption : "");
      } else if (media.type === "document") {
        if (!io.document) {
          if (i === 0 && io.text) await io.text(caption);
          return "ارسال فایل ضمیمه در این مقصد پشتیبانی نمی‌شود؛ متن خبر ارسال شد.";
        }
        try { await io.document(fileItem, i === 0 ? caption : ""); }
        catch (e) {
          if (i === 0 && io.text) await io.text(caption);
          return `دریافت/ارسال فایل ضمیمه ناموفق بود؛ متن خبر ارسال شد: ${String(e?.message || e).slice(0, 180)}`;
        }
      } else {
        if (!io.photo) throw new Error("ارسال تصویر در این مقصد پشتیبانی نمی‌شود.");
        await io.photo(fileItem, i === 0 ? caption : "");
      }
      if (i < item.sourceMedia.length - 1) await sleep(600);
    }
    return "";
  }
  if (item.tgDocumentFilePath || item.sourceDocumentUrl || (Array.isArray(item.sourceMedia) && item.sourceMedia.some(m => m.type === "document"))) {
    if (!io.document) {
      const caption = buildPlain(item, p, io.txt || 3900);
      if (io.text) await io.text(caption);
      return "ارسال فایل ضمیمه در این مقصد پشتیبانی نمی‌شود؛ متن خبر ارسال شد.";
    }
    const mediaDoc = Array.isArray(item.sourceMedia) ? item.sourceMedia.find(m => m.type === "document") : null;
    const caption = buildPlain(item, p, io.cap);
    try {
      await io.document({
        ...item,
        sourceDocumentUrl: mediaDoc?.url || item.sourceDocumentUrl || "",
        sourceDocumentName: mediaDoc?.name || item.sourceDocumentName || "",
        sourceDocumentMime: mediaDoc?.mimeType || item.sourceDocumentMime || "",
        _sourceBotToken: item._sourceBotToken || item._controlBotToken
      }, caption);
      return "";
    } catch (e) {
      if (io.text) await io.text(buildPlain(item, p, io.txt || 3900));
      return `فایل ضمیمه ارسال نشد؛ متن خبر ارسال شد: ${String(e?.message || e).slice(0,180)}`;
    }
  }
  if (item.manualMediaCaption) {
    const caption = String(item.manualCaptionText || "").trim();
    if (!caption) throw new Error("\u06A9\u067E\u0634\u0646 \u062E\u0628\u0631 \u062E\u0627\u0644\u06CC \u0627\u0633\u062A\u061B \u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u0631\u0633\u0627\u0646\u0647 \u0628\u062F\u0648\u0646 \u0645\u062A\u0646\u060C \u0627\u0631\u0633\u0627\u0644 \u0645\u062A\u0648\u0642\u0641 \u0634\u062F.");
    if (caption.length > io.cap) throw new Error(`\u06A9\u067E\u0634\u0646 ${caption.length} \u06A9\u0627\u0631\u0627\u06A9\u062A\u0631 \u0627\u0633\u062A \u0648 \u0627\u0632 \u0633\u0642\u0641 ${io.cap} \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u0628\u06CC\u0634\u062A\u0631 \u0627\u0633\u062A\u061B \u0645\u062A\u0646 \u06A9\u0648\u062A\u0627\u0647\u200C\u062A\u0631 \u0644\u0627\u0632\u0645 \u0627\u0633\u062A. \u0647\u06CC\u0686 \u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC \u0627\u0631\u0633\u0627\u0644 \u0646\u0634\u062F.`);
    const media = Array.isArray(item.manualMedia) && item.manualMedia.length ? item.manualMedia : item.tgVideoFilePath || item.tgAnimationFilePath ? [{ type: item.tgAnimationFilePath ? "animation" : "video", filePath: item.tgAnimationFilePath || item.tgVideoFilePath }] : item.tgFilePath || item.image ? [{ type: "photo", filePath: item.tgFilePath || item.image }] : [];
    if (!media.length) throw new Error("\u0641\u0627\u06CC\u0644 \u0639\u06A9\u0633/\u0648\u06CC\u062F\u06CC\u0648 \u0628\u0631\u0627\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0633\u062A\u06CC \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F.");
    if (media.length > 10) throw new Error("\u062D\u062F\u0627\u06A9\u062B\u0631 \u06F1\u06F0 \u0641\u0627\u06CC\u0644 \u0628\u0631\u0627\u06CC \u0647\u0631 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0645\u06CC\u200C\u0634\u0648\u062F.");
    for (let i = 0; i < media.length; i++) {
      const entry = media[i];
      const fileItem = { ...item, image: "", tgFilePath: "", tgVideoFilePath: "", tgAnimationFilePath: "" };
      if (entry.type === "photo") {
        fileItem.tgFilePath = entry.filePath;
        fileItem._sourceBotToken = item._controlBotToken || item._sourceBotToken || "";
        if (!io.photo) throw new Error("\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u062F\u0631 \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.");
        await io.photo(fileItem, i === 0 ? caption : "");
      } else if (entry.type === "video" || entry.type === "animation") {
        if (!io.video) throw new Error("\u0627\u0631\u0633\u0627\u0644 \u0648\u06CC\u062F\u06CC\u0648 \u062F\u0631 \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u067E\u0634\u062A\u06CC\u0628\u0627\u0646\u06CC \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.");
        if (entry.type === "animation") throw new Error("\u0628\u0631\u0627\u06CC \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F\u060C \u0627\u0646\u06CC\u0645\u06CC\u0634\u0646 \u0631\u0627 \u0628\u0647 \u0648\u06CC\u062F\u06CC\u0648\u06CC MP4 \u062A\u0628\u062F\u06CC\u0644 \u06A9\u0646.");
        fileItem.tgVideoFilePath = entry.filePath;
        await io.video(fileItem, i === 0 ? caption : "");
      } else if (entry.type === "document") {
        fileItem.tgDocumentFilePath = entry.filePath;
        fileItem.tgDocumentName = entry.fileName || "file";
        fileItem.tgDocumentMime = entry.mimeType || "application/octet-stream";
        fileItem._sourceBotToken = item._controlBotToken || item._sourceBotToken || "";
        if (!io.document) throw new Error("ارسال فایل در این مقصد پشتیبانی نمی‌شود.");
        await io.document(fileItem, i === 0 ? caption : "");
      } else {
        throw new Error("نوع یکی از فایل‌های خبر دستی معتبر نیست.");
      }
      if (i < media.length - 1) await sleep(800);
    }
    return "";
  }
  if (item.isSourceVideo && !item.publicVideoUrl && !(item.tgVideoFilePath || item.tgAnimationFilePath)) throw new Error("\u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u06CC \u0648\u06CC\u062F\u06CC\u0648 \u062F\u0631 \u0635\u0641\u062D\u0647 \u0639\u0645\u0648\u0645\u06CC \u062A\u0644\u06AF\u0631\u0627\u0645 \u0642\u0627\u0628\u0644 \u062F\u0633\u062A\u0631\u0633\u06CC \u0646\u0628\u0648\u062F\u061B \u0627\u0646\u062A\u0634\u0627\u0631 \u0648\u06CC\u062F\u06CC\u0648 \u0627\u0646\u062C\u0627\u0645 \u0646\u0634\u062F.");
  if ((item.isSourceVideo || item.publicVideoUrl || item.tgVideoFilePath || item.tgAnimationFilePath) && io.video) {
    const f = buildFull(item, p, false);
    const completeCaption = `${f.title}${f.body ? `

${f.body}` : ""}${f.tail}`;
    if (completeCaption.length <= io.cap) {
      await io.video(item, completeCaption);
    } else {
      await io.video(item, cut(f.title, io.cap));
      const remainder = [f.body, f.tail].filter(Boolean).join("");
      for (const t of packFull("", remainder, "", io.txt)) await io.text(t);
    }
    return "";
  }
  if (item.fullMode && item.full) {
    const f = buildFull(item, p, false);
    const single = `${f.title}

${f.body}${f.tail}`;
    let warn2 = "", head = f.title;
    if (item.image || item.tgFilePath || item.tgFileId) {
      const caption = single.length <= io.cap ? single : f.title;
      try {
        await io.photo(item, caption);
        if (caption === single) return "";
        head = "";
      } catch (e) {
        if (item.isTelegramSource) throw new Error(`\u0627\u0646\u062A\u0634\u0627\u0631 \u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F: ${e.message}`);
        warn2 = `\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F (${e.message})`;
      }
    }
    let first = true;
    for (const t of packFull(head, f.body, f.tail, io.txt)) {
      if (!first) await sleep(400);
      first = false;
      await io.text(t);
    }
    return warn2;
  }
  let warn = "";
  if (item.image || item.tgFilePath || item.tgFileId) {
    try {
      await io.photo(item, buildPlain(item, p, io.cap));
      return "";
    } catch (e) {
      if (item.isTelegramSource) throw new Error(`\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F\u061B \u06A9\u067E\u0634\u0646 \u0628\u0647\u200C\u062A\u0646\u0647\u0627\u06CC\u06CC \u0645\u0646\u062A\u0634\u0631 \u0646\u0634\u062F: ${e.message}`);
      warn = `\u0627\u0631\u0633\u0627\u0644 \u0639\u06A9\u0633 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F (${e.message})`;
    }
  }
  if (item.isTelegramSource && (item.tgFilePath || item.tgFileId)) {
    throw new Error("\u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u0627\u0631\u0633\u0627\u0644 \u0646\u0634\u062F\u061B \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u062A\u0646 \u0628\u0647\u200C\u062A\u0646\u0647\u0627\u06CC\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0634\u062F.");
  }
  await io.text(buildPlain(item, p, io.txt));
  return warn;
}
__name(sendPlainGeneric, "sendPlainGeneric");
async function balePost(token, method, payload) {
  const r = await fetch(`https://tapi.bale.ai/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25e3)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(data.description || `Bale API error (${r.status})`);
  return data.result;
}
__name(balePost, "balePost");
async function baleSendPhoto(token, chat, item, caption) {
  const { buf, type } = await imageBlob(item);
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("caption", String(caption || ""));
  fd.append("photo", new Blob([buf], { type: /^image\//i.test(type) ? type : "image/jpeg" }), "photo.jpg");
  const r = await fetch(`https://tapi.bale.ai/bot${token}/sendPhoto`, { method: "POST", body: fd, signal: AbortSignal.timeout(4e4) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(data.description || data.message || `Bale sendPhoto upload error (${r.status})`);
  return data.result;
}
__name(baleSendPhoto, "baleSendPhoto");
async function baleSendVideo(token, chat, item, caption) {
  const { buf, type } = await sourceVideoBlob(item);
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("caption", String(caption || ""));
  fd.append("video", new Blob([buf], { type: /^video\//i.test(type) ? type : "video/mp4" }), "video.mp4");
  const r = await fetch(`https://tapi.bale.ai/bot${token}/sendVideo`, { method: "POST", body: fd, signal: AbortSignal.timeout(6e4) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok) throw new Error(data.description || data.message || `Bale sendVideo upload error (${r.status})`);
  return data.result;
}
__name(baleSendVideo, "baleSendVideo");
async function sendBaleManualMediaGroup(token, chat, item) {
  const media = Array.isArray(item.manualMedia) ? item.manualMedia : [];
  if (media.length < 2 || media.length > 10) throw new Error("\u0622\u0644\u0628\u0648\u0645 \u0628\u0644\u0647 \u0628\u0627\u06CC\u062F \u0628\u06CC\u0646 \u06F2 \u062A\u0627 \u06F1\u06F0 \u0641\u0627\u06CC\u0644 \u062F\u0627\u0634\u062A\u0647 \u0628\u0627\u0634\u062F.");
  const caption = String(item.manualCaptionText || "").trim();
  if (!caption) throw new Error("\u06A9\u067E\u0634\u0646 \u062E\u0628\u0631 \u062E\u0627\u0644\u06CC \u0627\u0633\u062A\u061B \u0627\u0646\u062A\u0634\u0627\u0631 \u0622\u0644\u0628\u0648\u0645 \u0645\u062A\u0648\u0642\u0641 \u0634\u062F.");
  if (caption.length > 1e3) throw new Error("\u06A9\u067E\u0634\u0646 \u0628\u0631\u0627\u06CC \u0628\u0644\u0647 \u0628\u06CC\u0634 \u0627\u0632 \u06F1\u06F0\u06F0\u06F0 \u06A9\u0627\u0631\u0627\u06A9\u062A\u0631 \u0627\u0633\u062A\u061B \u0647\u06CC\u0686 \u0641\u0627\u06CC\u0644\u06CC \u0627\u0631\u0633\u0627\u0644 \u0646\u0634\u062F.");
  const prepared = [];
  for (const entry of media) {
    const f = { ...item, _sourceBotToken: item._controlBotToken || item._sourceBotToken || "" };
    if (entry.type === "photo") {
      f.tgFilePath = entry.filePath;
      f.tgVideoFilePath = "";
      f.tgAnimationFilePath = "";
      f.image = "";
      const blob = await imageBlob(f);
      prepared.push({ mediaType: "photo", ...blob, name: `photo-${prepared.length + 1}.${blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg"}` });
    } else if (entry.type === "video") {
      f.tgFilePath = "";
      f.tgVideoFilePath = entry.filePath;
      f.tgAnimationFilePath = "";
      const blob = await sourceVideoBlob(f);
      prepared.push({ mediaType: "video", ...blob, name: `video-${prepared.length + 1}.mp4` });
    } else {
      throw new Error("\u0622\u0644\u0628\u0648\u0645 \u0628\u0644\u0647 \u0641\u0642\u0637 \u0639\u06A9\u0633 \u0648 \u0648\u06CC\u062F\u06CC\u0648\u06CC MP4 \u0645\u06CC\u200C\u067E\u0630\u06CC\u0631\u062F\u061B GIF/Animation \u0631\u0627 \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646.");
    }
  }
  const fd = new FormData();
  fd.append("chat_id", String(chat));
  fd.append("media", JSON.stringify(prepared.map((x, i) => ({
    type: x.mediaType,
    media: `attach://file${i}`,
    ...i === 0 ? { caption } : {}
  }))));
  prepared.forEach((x, i) => fd.append(`file${i}`, new Blob([x.buf], { type: x.type }), x.name));
  const r = await fetch(`https://tapi.bale.ai/bot${token}/sendMediaGroup`, {
    method: "POST",
    body: fd,
    signal: AbortSignal.timeout(9e4)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.ok || !Array.isArray(data.result) || data.result.length !== prepared.length) {
    throw new Error(data.description || `Bale sendMediaGroup error (${r.status})`);
  }
  return "";
}
__name(sendBaleManualMediaGroup, "sendBaleManualMediaGroup");
async function sendBale(token, chat, p, item) {
  if (item.manualMediaCaption && Array.isArray(item.manualMedia) && item.manualMedia.length > 1 && !item.manualMedia.some((x) => x.type === "document")) {
    return sendBaleManualMediaGroup(token, chat, item);
  }
  return sendPlainGeneric({
    cap: 1e3,
    txt: 4e3,
    photo: /* @__PURE__ */ __name((it, caption) => baleSendPhoto(token, chat, it, caption), "photo"),
    video: /* @__PURE__ */ __name((it, caption) => baleSendVideo(token, chat, it, caption), "video"),
    document: /* @__PURE__ */ __name(async (it, caption) => {
      const { buf, type, name } = await manualDocumentBlob(it);
      const fd = new FormData(); fd.append("chat_id", String(chat)); fd.append("caption", caption || ""); fd.append("document", new Blob([buf], { type }), name);
      const r = await fetch(`https://tapi.bale.ai/bot${token}/sendDocument`, { method: "POST", body: fd, signal: AbortSignal.timeout(60000) });
      const data = await r.json().catch(() => ({})); if (!r.ok || !data.ok) throw new Error(data.description || `Bale sendDocument error (${r.status})`);
    }, "document"),
    text: /* @__PURE__ */ __name((text) => balePost(token, "sendMessage", { chat_id: chat, text }), "text")
  }, p, item);
}
__name(sendBale, "sendBale");
async function eitaaPost(token, method, form) {
  const r = await fetch(`https://eitaayar.ir/api/${token}/${method}`, { method: "POST", body: form, signal: AbortSignal.timeout(3e4) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.ok === false || data.ok === 0 || data.status === false || data.status === "error" || data.error) throw new Error(data.description || data.message || data.error || `Eitaa API error (${r.status})`);
  return data.result ?? data;
}
__name(eitaaPost, "eitaaPost");
var eitaaChat = /* @__PURE__ */ __name((chat) => String(chat).replace(/^@/, ""), "eitaaChat");
function eitaaForm(obj) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(obj)) fd.append(k, String(v));
  return fd;
}
__name(eitaaForm, "eitaaForm");
var sendEitaa = /* @__PURE__ */ __name((token, chat, p, item) => sendPlainGeneric({
  cap: 1e3,
  txt: 4e3,
  photo: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type } = await imageBlob(it);
    const fd = eitaaForm({ chat_id: eitaaChat(chat), caption, title: cut(it.title, 100) });
    fd.append("file", new Blob([buf], { type }), "photo.jpg");
    await eitaaPost(token, "sendFile", fd);
  }, "photo"),
  document: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type, name } = await manualDocumentBlob(it);
    const fd = eitaaForm({ chat_id: eitaaChat(chat), caption, title: cut(it.title, 100) });
    fd.append("file", new Blob([buf], { type }), name);
    await eitaaPost(token, "sendFile", fd);
  }, "document"),
  video: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type } = await sourceVideoBlob(it);
    const fd = eitaaForm({ chat_id: eitaaChat(chat), caption, title: cut(it.title, 100) });
    fd.append("file", new Blob([buf], { type }), it.tgAnimationFilePath ? "animation.mp4" : "video.mp4");
    await eitaaPost(token, "sendFile", fd);
  }, "video"),
  text: /* @__PURE__ */ __name((text) => eitaaPost(token, "sendMessage", eitaaForm({ chat_id: eitaaChat(chat), text, title: cut(item.title, 100) })), "text")
}, p, item), "sendEitaa");
async function rubikaPost(token, method, payload) {
  const r = await fetch(`https://botapi.rubika.ir/v3/${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25e3)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.status !== "OK") throw new Error(data.status_det || data.dev_message || data.message || data.status || `Rubika API error (${r.status})`);
  return data.data ?? data;
}
__name(rubikaPost, "rubikaPost");
function rubikaLinkMetadata(text, item) {
  const url = String(item?.rubikaSourceLink || "").trim();
  if (!url) return void 0;
  const from = String(text || "").indexOf(url);
  if (from < 0) return void 0;
  return { meta_data_parts: [{ type: "Link", from_index: from, length: url.length, link_url: url }] };
}
__name(rubikaLinkMetadata, "rubikaLinkMetadata");
var sendRubika = /* @__PURE__ */ __name((token, chat, p, item) => sendPlainGeneric({
  cap: 1e3,
  txt: 4e3,
  photo: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type } = await imageBlob(it);
    const rq = await rubikaPost(token, "requestSendFile", { type: "Image" });
    if (!rq.upload_url) throw new Error("\u0622\u062F\u0631\u0633 \u0622\u067E\u0644\u0648\u062F \u0631\u0648\u0628\u06CC\u06A9\u0627 \u062F\u0631\u06CC\u0627\u0641\u062A \u0646\u0634\u062F");
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type }), "photo.jpg");
    const up = await fetch(rq.upload_url, { method: "POST", body: fd, signal: AbortSignal.timeout(3e4) });
    const ud = await up.json().catch(() => ({}));
    const fid = ud.data?.file_id || ud.file_id;
    if (!up.ok || !fid) throw new Error(ud.status_det || ud.status || "\u0622\u067E\u0644\u0648\u062F \u0639\u06A9\u0633 \u062F\u0631 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F");
    const metadata = rubikaLinkMetadata(caption, it);
    await rubikaPost(token, "sendFile", { chat_id: chat, file_id: fid, text: caption, ...(metadata ? { metadata } : {}) });
  }, "photo"),
  video: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type } = await sourceVideoBlob(it);
    const rq = await rubikaPost(token, "requestSendFile", { type: "Video" });
    if (!rq.upload_url) throw new Error("\u0622\u062F\u0631\u0633 \u0622\u067E\u0644\u0648\u062F \u0648\u06CC\u062F\u06CC\u0648 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u062F\u0631\u06CC\u0627\u0641\u062A \u0646\u0634\u062F");
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type }), "video.mp4");
    const up = await fetch(rq.upload_url, { method: "POST", body: fd, signal: AbortSignal.timeout(6e4) });
    const ud = await up.json().catch(() => ({}));
    const fid = ud.data?.file_id || ud.file_id;
    if (!up.ok || !fid) throw new Error(ud.status_det || ud.status || "\u0622\u067E\u0644\u0648\u062F \u0648\u06CC\u062F\u06CC\u0648 \u062F\u0631 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F");
    const metadata = rubikaLinkMetadata(caption, it);
    await rubikaPost(token, "sendFile", { chat_id: chat, file_id: fid, text: caption, ...(metadata ? { metadata } : {}) });
  }, "video"),
  document: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type, name } = await manualDocumentBlob(it);
    const rq = await rubikaPost(token, "requestSendFile", { type: "File" });
    if (!rq.upload_url) throw new Error("آدرس آپلود فایل روبیکا دریافت نشد.");
    const fd = new FormData(); fd.append("file", new Blob([buf], { type }), name);
    const up = await fetch(rq.upload_url, { method: "POST", body: fd, signal: AbortSignal.timeout(60000) });
    const ud = await up.json().catch(() => ({})); const fid = ud.data?.file_id || ud.file_id;
    if (!up.ok || !fid) throw new Error(ud.status_det || ud.status || "آپلود فایل در روبیکا ناموفق بود.");
    await rubikaPost(token, "sendFile", { chat_id: chat, file_id: fid, text: caption || "" });
  }, "document"),
  text: /* @__PURE__ */ __name((text) => {
    const metadata = rubikaLinkMetadata(text, item);
    return rubikaPost(token, "sendMessage", { chat_id: chat, text, ...(metadata ? { metadata } : {}) });
  }, "text")
}, p, item), "sendRubika");
function waParse(tok) {
  const parts = String(tok || "").split("|");
  if (parts.length > 2) throw new Error("قالب توکن Green API معتبر نیست.");
  const cred = parts[0] || "", i = cred.indexOf(":");
  if (i < 1) throw new Error("توکن Green API باید به‌شکل idInstance:apiTokenInstance باشد.");
  const id = cred.slice(0, i).trim(), t = cred.slice(i + 1).trim();
  if (!/^\d{4,}$/.test(id) || !/^[A-Za-z0-9]{10,}$/.test(t)) throw new Error("شناسه یا توکن Green API معتبر نیست.");
  const expectedHost = `${id.slice(0, 4)}.api.greenapi.com`;
  const allowedHosts = new Set([expectedHost, "api.greenapi.com"]);
  let u;
  try { u = new URL((parts[1] || `https://${expectedHost}`).trim()); }
  catch { throw new Error("نشانی سرور Green API معتبر نیست."); }
  if (u.protocol !== "https:" || !allowedHosts.has(u.hostname.toLowerCase()) || (u.port && u.port !== "443") || u.username || u.password || (u.pathname && u.pathname !== "/") || u.search || u.hash) {
    throw new Error("برای امنیت، فقط api.greenapi.com یا دامنه اختصاصی همان Instance با HTTPS مجاز است.");
  }
  return { id, t, base: u.origin };
}
__name(waParse, "waParse");
async function waCall(tok, method, payload) {
  const { id, t, base } = waParse(tok);
  const r = await fetch(`${base}/waInstance${id}/${method}/${t}`, payload === void 0 ? { method: "GET", signal: AbortSignal.timeout(25e3) } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(25e3) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data?.error || (data?.message && !data?.idMessage)) throw new Error(`${data.message || data.error || (typeof data === "string" ? data : "WhatsApp API error")} (HTTP ${r.status})`);
  return data;
}
async function waSendFileUpload(tok, chat, file, fileName, caption = "") {
  const { id, t } = waParse(tok);
  const name = safeDocumentName(fileName || "file.bin");
  const buf = file?.buf;
  if (!buf || !buf.byteLength) throw new Error("فایل برای ارسال واتساپ خالی یا نامعتبر است.");
  if (buf.byteLength > 100 * 1024 * 1024) throw new Error("حجم فایل برای ارسال واتساپ بیشتر از ۱۰۰ مگابایت است.");
  const fd = new FormData();
  fd.append("chatId", String(chat));
  fd.append("fileName", name);
  if (caption) fd.append("caption", String(caption).slice(0, 1024));
  fd.append("file", new Blob([buf], { type: file.type || "application/octet-stream" }), name);
  const r = await fetch(`https://media.green-api.com/waInstance${id}/sendFileByUpload/${t}`, { method: "POST", body: fd, signal: AbortSignal.timeout(9e4) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data?.error || !data?.idMessage) throw new Error(`${data.message || data.error || "WhatsApp file upload error"} (HTTP ${r.status})`);
  return data;
}
__name(waCall, "waCall");
var sendWhatsApp = /* @__PURE__ */ __name((token, chat, p, item0) => {
  const item = { ...item0, title: "*" + cut(String(item0.title || "").replace(/\*/g, ""), 240) + "*" };
  return sendPlainGeneric({
    cap: 1e3,
    txt: 4e3,
    photo: /* @__PURE__ */ __name(async (it, caption) => {
      if (it.tgFilePath) {
        const file = await imageBlob({ ...it, _sourceBotToken: it._sourceBotToken || it._controlBotToken });
        const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : file.type === "image/gif" ? "gif" : "jpg";
        return waSendFileUpload(token, chat, file, `photo.${ext}`, caption);
      }
      const url = String(it.image || it.publicImageUrl || "");
      if (!url) throw new Error("نشانی عکس برای ارسال واتساپ موجود نیست.");
      const ext = (url.split("?")[0].match(/\.(jpe?g|png|webp|gif)$/i) || [".jpg"])[0].toLowerCase();
      return waCall(token, "sendFileByUrl", { chatId: chat, urlFile: url, fileName: "photo" + ext, caption });
    }, "photo"),
    video: /* @__PURE__ */ __name(async (it, caption) => {
      if (it.tgVideoFilePath || it.tgAnimationFilePath || it.publicVideoUrl) {
        const file = await sourceVideoBlob({ ...it, _controlBotToken: it._controlBotToken || it._sourceBotToken });
        return waSendFileUpload(token, chat, file, "telegram-video.mp4", caption);
      }
      const url = String(it.tgSourceVideoUrl || "");
      if (!url) throw new Error("نشانی ویدیوی قابل ارسال به واتساپ موجود نیست.");
      return waCall(token, "sendFileByUrl", { chatId: chat, urlFile: url, fileName: "telegram-video.mp4", caption });
    }, "video"),
    document: /* @__PURE__ */ __name(async (it, caption) => {
      const tokenForFile = it._sourceBotToken || it._controlBotToken;
      if (it.tgDocumentFilePath && tokenForFile) {
        return waCall(token, "sendFileByUrl", { chatId: chat, urlFile: `https://api.telegram.org/file/bot${tokenForFile}/${it.tgDocumentFilePath}`, fileName: safeDocumentName(it.tgDocumentName), caption });
      }
      const file = await manualDocumentBlob(it);
      return waSendFileUpload(token, chat, file, file.name || it.sourceDocumentName || "document.bin", caption);
    }, "document"),
    text: /* @__PURE__ */ __name((text) => waCall(token, "sendMessage", { chatId: chat, message: text }), "text")
  }, p, item);
}, "sendWhatsApp");
async function splusPost(token, method, payload) {
  const isForm = typeof FormData !== "undefined" && payload instanceof FormData;
  const r = await fetch(`https://api.splus.ir/bot${token}/${method}`, {
    method: "POST",
    headers: isForm ? {} : { "content-type": "application/json; charset=utf-8" },
    body: isForm ? payload : JSON.stringify(payload || {}),
    signal: AbortSignal.timeout(/send(Video|Document|Photo|Audio|Animation)/i.test(method) ? 9e4 : 3e4)
  });
  const raw = await r.text().catch(() => "");
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error(`پاسخ نامعتبر از Bot API سروش‌پلاس (${r.status}): ${raw.slice(0, 240) || "بدون پاسخ"}`); }
  // مستندات سروش‌پلاس وجود فیلد boolean با نام ok/OK را در تمام پاسخ‌ها تضمین می‌کند.
  const apiOk = data.ok ?? data.OK;
  const statusText = String(data.status ?? "").toLowerCase();
  const apiError = data.description || data.Description || data.message || data.error_description || data.error;
  if (!r.ok || apiOk === false || data.success === false || data.status === false || ["error", "failed", "failure"].includes(statusText) || Number(data.error_code || 0) !== 0) {
    throw new Error(apiError || `خطای Bot API سروش‌پلاس (${r.status}${data.error_code ? ` / ${data.error_code}` : ""})`);
  }
  if (apiOk === true) return data.result ?? data.Result ?? data;
  // اگر سرور برخلاف قرارداد مستندات فیلد ok را نفرستاد، فقط پاسخ HTTP موفق و بدون نشانهٔ خطا پذیرفته می‌شود.
  return data.result ?? data.Result ?? data.data ?? data;
}
__name(splusPost, "splusPost");
var sendSplus = /* @__PURE__ */ __name((token, chat, p, item) => sendPlainGeneric({
  cap: 1024,
  txt: 4096,
  photo: /* @__PURE__ */ __name(async (it, caption) => {
    const photoUrl = String(it.image || it.publicImageUrl || "").trim();
    // طبق Bot API، عکس می‌تواند با URL یا multipart/form-data ارسال شود؛ URL سریع‌تر است.
    if (photoUrl) {
      try {
        await splusPost(token, "sendPhoto", { chat_id: chat, photo: photoUrl, caption: String(caption || "") });
        return;
      } catch (urlError) {
        // اگر سرور سروش‌پلاس نتوانست URL تصویر RSS را دریافت کند، Worker فایل را مستقیم بارگذاری می‌کند.
        try {
          const { buf, type } = await imageBlob(it);
          const fd = new FormData();
          fd.append("chat_id", String(chat));
          fd.append("caption", String(caption || ""));
          fd.append("photo", new Blob([buf], { type: /^image\//i.test(type) ? type : "image/jpeg" }), "photo.jpg");
          await splusPost(token, "sendPhoto", fd);
          return;
        } catch (uploadError) {
          throw new Error(`ارسال تصویر با URL ناموفق بود (${urlError.message})؛ آپلود مستقیم هم ناموفق بود (${uploadError.message})`);
        }
      }
    }
    const { buf, type } = await imageBlob(it);
    const fd = new FormData();
    fd.append("chat_id", String(chat));
    fd.append("caption", String(caption || ""));
    fd.append("photo", new Blob([buf], { type: /^image\//i.test(type) ? type : "image/jpeg" }), "photo.jpg");
    await splusPost(token, "sendPhoto", fd);
  }, "photo"),
  video: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type } = await sourceVideoBlob(it);
    const fd = new FormData();
    fd.append("chat_id", String(chat));
    fd.append("caption", String(caption || ""));
    fd.append("video", new Blob([buf], { type: /^video\//i.test(type) ? type : "video/mp4" }), "video.mp4");
    await splusPost(token, "sendVideo", fd);
  }, "video"),
  document: /* @__PURE__ */ __name(async (it, caption) => {
    const { buf, type, name } = await manualDocumentBlob(it);
    const fd = new FormData();
    fd.append("chat_id", String(chat));
    fd.append("caption", String(caption || ""));
    fd.append("document", new Blob([buf], { type }), name);
    await splusPost(token, "sendDocument", fd);
  }, "document"),
  text: /* @__PURE__ */ __name((text) => splusPost(token, "sendMessage", { chat_id: chat, text: String(text || "") }), "text")
}, p, item), "sendSplus");

function footerLines(p, id) {
  const c = p[id] || {};
  let sig = String(c.sig !== void 0 ? c.sig : p.sig || "").trim();
  const extra = String(c.footer || "").trim();
  // Accept a public channel/group URL or an @handle. Convert a bare username to @username.
  sig = sig.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u200b\u200c\u200d]/g, "").trim();
  if (sig && !/^https?:\/\//i.test(sig) && !/^@/.test(sig) && /^[A-Za-z0-9_]{3,64}$/.test(sig)) sig = "@" + sig;
  const out = [];
  // The optional custom footer must appear BEFORE the channel/group signature.
  if (extra) out.push(extra);
  if (sig) out.push(id === "bale" ? `\u2066${sig}\u2069` : id === "tg" || id === "eitaa" || id === "wa" ? `\u200E${sig}` : sig);
  return out.join("\n\n");
}
__name(footerLines, "footerLines");
async function buildPlatform(env, p0, id, ignoreOn) {
  const c = p0[id] || {};
  if (!ignoreOn && !c.on || !c.tokenEnc || !c.chat) return null;
  const p = { ...p0, foot: footerLines(p0, id) };
  const token = await decryptText(c.tokenEnc, env);
  const senders = { tg: sendTelegram, bale: sendBale, eitaa: sendEitaa, rubika: sendRubika, wa: sendWhatsApp, splus: sendSplus };
  const fn = senders[id];
  return { id, label: LABELS[id], send: /* @__PURE__ */ __name(async (item) => {
    let sendItem = item;
    let sendProfile = p;
    if (item.manualMediaCaption) {
      sendItem = { ...item, manualCaptionText: manualDestinationCaption(item.manualCaptionText || item.full || item.summary || "", p0, id) };
      sendProfile = { ...p, foot: "" };
    }
    if (item.isTelegramSource) {
      let destinationName = String(c.sig !== void 0 && String(c.sig).trim() ? c.sig : p0.sig || "").trim();
      if (!destinationName && ["tg", "bale", "eitaa"].includes(id)) {
        const h = String(c.chat || "").trim().replace(/^@/, "");
        if (/^[A-Za-z][A-Za-z0-9_]{2,}$/.test(h)) destinationName = "@" + h;
      }
      if (!destinationName) destinationName = String(p0.name || "").trim();
      const sourceChat = { id: item.sourceChannelId, title: item.sourceChatTitle || item.sourceChannel, username: item.sourceChatUsername || "" };
      let sourceRubikaLink = "";
      // Rubika Bot API v3 does not document GetChannelLink. Build a public URL
      // only from the source update's verified public username; never guess from GUID.
      if (id === "rubika" && item.sourcePlatform === "rubika") {
        const username = String(sourceChat.username || "").replace(/^@/, "").trim();
        if (username && /^[A-Za-z0-9_]{3,}$/.test(username)) {
          sourceRubikaLink = `https://rubika.ir/${username}`;
        }
      }
      const raw = String(item.publishText || item.sourceOriginalText || item.full || item.summary || item.title || "");
      // Build the post body first; append custom footer, then the destination channel/group signature.
      const rendered = rewriteTelegramSourceText(raw, sourceChat, "", id);
      const bodyText = rendered || String(item.full || item.summary || item.title || "");
      const configuredSignature = String(c.sig !== void 0 ? c.sig : p0.sig || "").trim();
      const destinationFooter = configuredSignature
        ? footerLines(p0, id)
        : [String(c.footer || "").trim(), destinationName].filter(Boolean).join("\n\n");
      let clean = bodyText + (destinationFooter ? "\n\n" + destinationFooter : "");
      const lines = clean.replace(/\r/g, "").split("\n");
      let sourceTitle = (lines.shift() || item.title || "").trim();
      while (lines.length && !lines[0].trim()) lines.shift();
      const normalizeTitle = /* @__PURE__ */ __name((value) => String(value || "").replace(/[\u200e\u200f\u2066-\u2069]/g, "").replace(/^\s*[*#_]+|[*#_]+\s*$/g, "").replace(/[\s\u00a0]+/g, " ").trim().toLocaleLowerCase(), "normalizeTitle");
      while (lines.length) {
        if (!lines[0].trim()) {
          lines.shift();
          continue;
        }
        if (normalizeTitle(lines[0]) === normalizeTitle(sourceTitle)) {
          lines.shift();
          continue;
        }
        break;
      }
      const body = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
      const controlTok = await controlTokenForProfile(env, p0);
      const sourceTok = await sourceBotTokenForItem(env, item, controlTok);
      let sourcePhotoPath = item.tgFilePath || "";
      if (!sourcePhotoPath && item.tgFileId && sourceTok) {
        try {
          const meta = await telegram(sourceTok, "getFile", { file_id: item.tgFileId }, false);
          sourcePhotoPath = String(meta.file_path || "");
        } catch (e) {
          console.error("source photo getFile retry:", e?.message || e);
        }
      }
      if (item.tgFileId && !sourcePhotoPath) {
        throw new Error("\u0639\u06A9\u0633 \u067E\u0633\u062A \u06A9\u0627\u0646\u0627\u0644 \u0645\u0628\u062F\u0627 \u0634\u0646\u0627\u0633\u0627\u06CC\u06CC \u0634\u062F\u060C \u0627\u0645\u0627 \u0645\u0633\u06CC\u0631 \u0641\u0627\u06CC\u0644 \u0627\u0632 \u062A\u0644\u06AF\u0631\u0627\u0645 \u062F\u0631\u06CC\u0627\u0641\u062A \u0646\u0634\u062F\u061B \u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u06A9\u067E\u0634\u0646\u0650 \u062A\u0646\u0647\u0627\u060C \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u0645\u0646\u062A\u0634\u0631 \u0646\u0634\u062F.");
      }
      sendItem = {
        ...item,
        title: cut(sourceTitle || item.title, 250),
        summary: cut(body || sourceTitle, 1e3),
        full: body || sourceTitle,
        _controlBotToken: sourceTok,
        _sourceBotToken: sourceTok,
        tgFilePath: sourcePhotoPath,
        image: item.image || (sourcePhotoPath && sourceTok ? `https://api.telegram.org/file/bot${sourceTok}/${sourcePhotoPath}` : ""),
        tgSourceVideoUrl: (item.tgVideoFilePath || item.tgAnimationFilePath) && sourceTok ? `https://api.telegram.org/file/bot${sourceTok}/${item.tgVideoFilePath || item.tgAnimationFilePath}` : "",
        rubikaSourceLink: ""
      };
      sendProfile = { ...p, foot: "" };
    }
    return fn(token, c.chat, sendProfile, sendItem);
  }, "send") };
}
__name(buildPlatform, "buildPlatform");
async function activePlatforms(env, p) {
  const list = [], errors = [];
  for (const id of PLATS) {
    try {
      const x = await buildPlatform(env, p, id, false);
      if (x) list.push(x);
    } catch (e) {
      errors.push({ id, label: LABELS[id] || id, error: String(e?.message || e).slice(0, 500) });
      console.error(`platform prepare failed profile=${p.id} platform=${id}:`, e?.stack || e);
    }
  }
  list.errors = errors;
  return list;
}
__name(activePlatforms, "activePlatforms");
async function testPlatform(req, env) {
  const b = await readJson(req);
  const id = String(b.platform || "");
  if (!PLATS.includes(id)) return json({ ok: false, error: "\u067E\u06CC\u0627\u0645\u200C\u0631\u0633\u0627\u0646 \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A." }, 400);
  try {
    const store = await getProfiles(env);
    const p = store.items[String(b.id || "")];
    if (!p) return json({ ok: false, error: "\u0627\u0628\u062A\u062F\u0627 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0631\u0627 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646\u06CC\u062F." }, 400);
    const x = await buildPlatform(env, p, id, true);
    if (!x) return json({ ok: false, error: `\u0627\u0628\u062A\u062F\u0627 \u0634\u0646\u0627\u0633\u0647\u200C\u06CC ${id === "wa" ? "\u06AF\u0631\u0648\u0647" : "\u06A9\u0627\u0646\u0627\u0644"} \u0648 \u062A\u0648\u06A9\u0646 ${LABELS[id]} \u0631\u0627 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646\u06CC\u062F.` }, 400);
    let origin = "https://example.com";
    try {
      origin = new URL(p.feeds[0]).origin;
    } catch {
    }
    const w = await x.send({ title: "\u2705 \u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC", summary: "\u0627\u062A\u0635\u0627\u0644 \u0631\u0628\u0627\u062A \u0628\u0647 \u0627\u06CC\u0646 \u0645\u0642\u0635\u062F \u0628\u0631\u0642\u0631\u0627\u0631 \u0627\u0633\u062A.", link: origin, image: "", guid: "test", showLink: true, siteName: siteLabel(p, p.feeds[0]) });
    return json({ ok: true, message: `\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC \u0628\u0647 ${x.label} \u0641\u0631\u0633\u062A\u0627\u062F\u0647 \u0634\u062F.` + (id === "wa" ? " (\u0648\u0627\u062A\u0633\u0627\u067E \u0627\u0632 \u0635\u0641 Green API \u0627\u0631\u0633\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u0686\u0646\u062F \u062B\u0627\u0646\u06CC\u0647 \u0637\u0648\u0644 \u0628\u06A9\u0634\u062F.)" : "") + (w ? " \u26A0 " + w : "") });
  } catch (e) {
    return json({ ok: false, error: "\u0627\u0631\u0633\u0627\u0644 \u0646\u0627\u0645\u0648\u0641\u0642: " + e.message }, 502);
  }
}
__name(testPlatform, "testPlatform");
async function checkPlatform(req, env) {
  const b = await readJson(req);
  const id = String(b.platform || "");
  if (!PLATS.includes(id)) return json({ ok: false, error: "\u067E\u06CC\u0627\u0645\u200C\u0631\u0633\u0627\u0646 \u0646\u0627\u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A." }, 400);
  try {
    const store = await getProfiles(env);
    const o = (store.items[String(b.id || "")] || {})[id] || {};
    const chat = String(b.chat || "").trim() || o.chat || "";
    let token = String(b.token || "").trim();
    if (!token && o.tokenEnc) token = await decryptText(o.tokenEnc, env);
    if (!token) return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 ${LABELS[id]} \u0631\u0627 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F.` }, 400);
    if (!TOKEN_RULES[id].test(token)) return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 ${LABELS[id]} \u0645\u0639\u062A\u0628\u0631 \u0628\u0647 \u0646\u0638\u0631 \u0646\u0645\u06CC\u200C\u0631\u0633\u062F.` }, 400);
    if (id === "eitaa" || id === "rubika" || id === "wa" || id === "splus") return await checkOther(id, token, chat);
    const call = /* @__PURE__ */ __name((m, pl) => id === "tg" ? telegram(token, m, pl, false) : balePost(token, m, pl), "call");
    let me;
    try {
      me = await call("getMe", {});
    } catch (e) {
      return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 ${LABELS[id]} \u067E\u0630\u06CC\u0631\u0641\u062A\u0647 \u0646\u0634\u062F: ${e.message}` }, 400);
    }
    const parts = [`\u0631\u0628\u0627\u062A: ${me.username ? "@" + me.username : me.first_name || me.id} \u2713`];
    if (!chat) return json({ ok: true, message: parts.join(" | ") + " | \u0628\u0631\u0627\u06CC \u0628\u0631\u0631\u0633\u06CC \u0627\u062F\u0645\u06CC\u0646 \u0628\u0648\u062F\u0646\u060C \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0647\u0645 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F." });
    try {
      const c = await call("getChat", { chat_id: chat });
      parts.push(`\u06A9\u0627\u0646\u0627\u0644: ${c.title || c.username || chat} \u2713`);
    } catch (e) {
      return json({ ok: false, error: `${parts[0]} | \u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F (${e.message}). \u0634\u0646\u0627\u0633\u0647 \u0631\u0627 \u0628\u0631\u0631\u0633\u06CC \u06A9\u0646\u06CC\u062F \u0648 \u0631\u0628\u0627\u062A \u0631\u0627 \u0628\u0647 \u06A9\u0627\u0646\u0627\u0644 \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646\u06CC\u062F.` }, 400);
    }
    try {
      const m = await call("getChatMember", { chat_id: chat, user_id: me.id });
      const admin = m.status === "administrator" || m.status === "creator";
      if (!admin) return json({ ok: false, error: parts.join(" | ") + " | \u0631\u0628\u0627\u062A \u062F\u0631 \u0627\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u0627\u062F\u0645\u06CC\u0646 \u0646\u06CC\u0633\u062A\u061B \u0622\u0646 \u0631\u0627 \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0646\u06CC\u062F." }, 400);
      if (m.status !== "creator" && m.can_post_messages === false) return json({ ok: false, error: parts.join(" | ") + " | \u0631\u0628\u0627\u062A \u0627\u062F\u0645\u06CC\u0646 \u0627\u0633\u062A \u0648\u0644\u06CC \u0627\u062C\u0627\u0632\u0647\u200C\u06CC \xAB\u0627\u0631\u0633\u0627\u0644 \u067E\u06CC\u0627\u0645\xBB \u0646\u062F\u0627\u0631\u062F." }, 400);
      parts.push("\u0631\u0628\u0627\u062A \u0627\u062F\u0645\u06CC\u0646 \u0627\u0633\u062A \u0648 \u0645\u062C\u0627\u0632 \u0628\u0647 \u0627\u0631\u0633\u0627\u0644 \u2713");
    } catch (e) {
      parts.push(`\u26A0 \u0648\u0636\u0639\u06CC\u062A \u0627\u062F\u0645\u06CC\u0646 \u0628\u0631\u0631\u0633\u06CC \u0646\u0634\u062F (${e.message}) \u2014 \u0628\u0627 \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0627\u0645\u062A\u062D\u0627\u0646 \u06A9\u0646\u06CC\u062F`);
    }
    return json({ ok: true, message: parts.join(" | ") });
  } catch (e) {
    return json({ ok: false, error: "\u0628\u0631\u0631\u0633\u06CC \u0646\u0627\u0645\u0648\u0641\u0642: " + e.message }, 502);
  }
}
__name(checkPlatform, "checkPlatform");
async function checkOther(id, token, chat) {
  const parts = [];
  if (id === "splus") {
    let me;
    try {
      me = await splusPost(token, "getMe", {});
      parts.push(`ربات سروش‌پلاس: ${me.username ? "@" + me.username : me.first_name || me.name || me.id || "متصل"} ✓`);
    } catch (e) {
      return json({ ok: false, error: `توکن سروش‌پلاس پذیرفته نشد: ${e.message}` }, 400);
    }
    if (!chat) return json({ ok: true, message: parts.join(" | ") + " | توکن معتبر است؛ شناسه کانال را وارد کنید و سپس پیام آزمایشی بفرستید." });
    parts.push(`شناسه مقصد ثبت شد: ${chat} ✓`);
    parts.push("بررسی عضویت/ادمین بودن از این مسیر انجام نمی‌شود؛ ربات را در کانال ادمین کنید و با «پیام آزمایشی» دسترسی ارسال را تأیید کنید.");
    return json({ ok: true, message: parts.join(" | ") });
  }
  if (id === "eitaa") {
    let me;
    try {
      me = await eitaaPost(token, "getMe", new FormData());
      parts.push(`\u0631\u0628\u0627\u062A \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631: ${me.username || me.title || me.name || "\u0645\u062A\u0635\u0644"} \u2713`);
    } catch (e) {
      return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 \u0627\u06CC\u062A\u0627 \u067E\u0630\u06CC\u0631\u0641\u062A\u0647 \u0646\u0634\u062F: ${e.message}` }, 400);
    }
    if (!chat) {
      parts.push("\u062A\u0648\u06A9\u0646 \u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A\u061B \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F \u062A\u0627 \u0645\u0642\u0635\u062F \u0647\u0645 \u0628\u0631\u0631\u0633\u06CC \u0634\u0648\u062F.");
      return json({ ok: true, message: parts.join(" | ") });
    }
    // طبق راهنمای رسمی ایتایار، فقط getMe / sendMessage / sendDocument مستند شده‌اند؛
    // بنابراین getChat و getChatMember در این سرویس وجود ندارند و نباید برای اعتبارسنجی فراخوانی شوند.
    parts.push(`\u06A9\u0627\u0646\u0627\u0644 \u062B\u0628\u062A \u0634\u062F: ${eitaaChat(chat)} \u2713`);
    parts.push("API \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u0627\u0645\u06A9\u0627\u0646 \u0628\u0631\u0631\u0633\u06CC \u0645\u0633\u062A\u0642\u06CC\u0645 \u0639\u0636\u0648\u06CC\u062A/\u0627\u062F\u0645\u06CC\u0646 \u0628\u0648\u062F\u0646 \u0631\u0628\u0627\u062A \u0631\u0627 \u0646\u062F\u0627\u0631\u062F؛ \u0628\u0631\u0627\u06CC \u062A\u0623\u06CC\u06CC\u062F \u0646\u0647\u0627\u06CC\u06CC \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC \u0627\u0631\u0633\u0627\u0644 \u06A9\u0646\u06CC\u062F.");
    return json({ ok: true, message: parts.join(" | ") });
  }
  if (id === "rubika") {
    let me, bot;
    try {
      me = await rubikaPost(token, "getMe", {});
      bot = me.bot || me;
      parts.push(`\u0631\u0628\u0627\u062A: ${bot.bot_title || bot.username || bot.bot_id || "\u0645\u062A\u0635\u0644"} \u2713`);
    } catch (e) {
      return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u067E\u0630\u06CC\u0631\u0641\u062A\u0647 \u0646\u0634\u062F: ${e.message}` }, 400);
    }
    if (!chat) {
      parts.push("\u062A\u0648\u06A9\u0646 \u0645\u0639\u062A\u0628\u0631 \u0627\u0633\u062A\u061B \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F \u062A\u0627 \u0645\u0642\u0635\u062F \u0647\u0645 \u0628\u0631\u0631\u0633\u06CC \u0634\u0648\u062F.");
      return json({ ok: true, message: parts.join(" | ") });
    }
    try {
      const c = await rubikaPost(token, "getChat", { chat_id: chat });
      const ch = c.chat || c;
      parts.push(`\u06A9\u0627\u0646\u0627\u0644: ${ch.title || ch.username || chat} \u2713`);
      const botId = bot.bot_id || bot.id;
      if (botId) {
        try {
          const m = await rubikaPost(token, "getChatMember", { chat_id: chat, user_id: botId });
          const member = m.chat_member || m.member || m;
          const status = member.status || member.chat_member_status;
          if (status && !["administrator", "creator", "owner"].includes(String(status).toLowerCase())) return json({ ok: false, error: parts.join(" | ") + " | \u0631\u0628\u0627\u062A \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0627\u0646\u0627\u0644 \u0646\u06CC\u0633\u062A\u061B \u0622\u0646 \u0631\u0627 \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0646\u06CC\u062F." }, 400);
          if (status) parts.push("\u0648\u0636\u0639\u06CC\u062A \u0627\u062F\u0645\u06CC\u0646 \u0631\u0628\u0627\u062A \u062A\u0623\u06CC\u06CC\u062F \u0634\u062F \u2713");
          else parts.push("\u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0634\u062F\u061B \u0648\u0636\u0639\u06CC\u062A \u0627\u062F\u0645\u06CC\u0646 \u0627\u0632 \u067E\u0627\u0633\u062E API \u0645\u0634\u062E\u0635 \u0646\u0634\u062F. \u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC \u0628\u0641\u0631\u0633\u062A\u06CC\u062F.");
        } catch {
          parts.push("\u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0634\u062F\u061B \u0628\u0631\u0631\u0633\u06CC \u0645\u0633\u062A\u0642\u06CC\u0645 \u0627\u062F\u0645\u06CC\u0646 \u062F\u0631 \u0627\u06CC\u0646 \u0646\u0633\u062E\u0647\u200C\u06CC API \u0645\u0645\u06A9\u0646 \u0646\u0634\u062F. \u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC \u0628\u0641\u0631\u0633\u062A\u06CC\u062F.");
        }
      } else parts.push("\u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0634\u062F\u061B \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u0631\u0628\u0627\u062A \u0628\u0631\u0627\u06CC \u0628\u0631\u0631\u0633\u06CC \u0627\u062F\u0645\u06CC\u0646 \u0628\u0631\u0646\u06AF\u0634\u062A. \u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC \u0628\u0641\u0631\u0633\u062A\u06CC\u062F.");
    } catch (e) {
      return json({ ok: false, error: `${parts[0]} | \u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F (${e.message}). \u0631\u0628\u0627\u062A \u0628\u0627\u06CC\u062F \u0628\u0647 \u06A9\u0627\u0646\u0627\u0644 \u0627\u0636\u0627\u0641\u0647 \u0634\u062F\u0647 \u0648 \u062F\u0633\u062A\u0631\u0633\u06CC \u0627\u0631\u0633\u0627\u0644 \u062F\u0627\u0634\u062A\u0647 \u0628\u0627\u0634\u062F.` }, 400);
    }
    return json({ ok: true, message: parts.join(" | ") });
  }
  try {
    const s = await waCall(token, "getStateInstance");
    if (s.stateInstance !== "authorized") return json({ ok: false, error: `\u0627\u06CC\u0646\u0633\u062A\u0646\u0633 Green API \u0648\u0635\u0644 \u0646\u06CC\u0633\u062A (\u0648\u0636\u0639\u06CC\u062A: ${s.stateInstance || "\u0646\u0627\u0645\u0634\u062E\u0635"}). \u062F\u0631 \u06A9\u0646\u0633\u0648\u0644 Green API \u0628\u0627 QR \u0648\u0627\u0631\u062F \u0634\u0648\u06CC\u062F.` }, 400);
    parts.push("\u0627\u06CC\u0646\u0633\u062A\u0646\u0633 \u0648\u0627\u062A\u0633\u0627\u067E \u0648\u0635\u0644 \u0627\u0633\u062A \u2713");
  } catch (e) {
    return json({ ok: false, error: `\u062A\u0648\u06A9\u0646 \u0648\u0627\u062A\u0633\u0627\u067E (Green API) \u067E\u0630\u06CC\u0631\u0641\u062A\u0647 \u0646\u0634\u062F: ${e.message}` }, 400);
  }
  if (!chat) {
    parts.push("\u0628\u0631\u0627\u06CC \u0628\u0631\u0631\u0633\u06CC \u06AF\u0631\u0648\u0647\u060C \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06AF\u0631\u0648\u0647 \u0631\u0627 \u0647\u0645 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F.");
    return json({ ok: true, message: parts.join(" | ") });
  }
  if (/@g\.us$/.test(chat)) {
    try {
      const g = await waCall(token, "getGroupData", { groupId: chat });
      parts.push(`\u06AF\u0631\u0648\u0647: ${g.subject || chat} \u2713`);
    } catch (e) {
      parts.push(`\u26A0 \u06AF\u0631\u0648\u0647 \u0628\u0631\u0631\u0633\u06CC \u0646\u0634\u062F (${e.message}) \u2014 \u0628\u0627 \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0627\u0645\u062A\u062D\u0627\u0646 \u06A9\u0646\u06CC\u062F`);
    }
  }
  return json({ ok: true, message: parts.join(" | ") });
}
__name(checkOther, "checkOther");
async function overviewApi(env) {
  const store = await getProfiles(env);
  const today = tehranDay();
  const plans2 = await getPlans(env);
  let activeProfiles = 0, totalFeeds = 0, published = 0, sendErrors = 0, rssErrors = 0;
  let pending = 0, outbox = 0;
  const results = (() => {
    try {
      return JSON.parse(env.__overviewResults || "{}");
    } catch {
      return {};
    }
  })();
  try {
    Object.assign(results, JSON.parse(await env.BOT_KV.get("meta:results")) || {});
  } catch {
  }
  const rows = [];
  for (const id of store.order) {
    const p = store.items[id];
    if (!p) continue;
    const st = await getState(env, id);
    const day = st.sx[today] || {};
    const q = await getQueue(env, id);
    const enabled = p.enabled !== false;
    const sessionActive = await profileSessionActive(env, id);
    const feeds = (p.feeds || []).filter((u) => !(p.off || []).includes(u)).length;
    if (enabled && sessionActive) activeProfiles++;
    totalFeeds += feeds;
    published += Number(day.s) || 0;
    sendErrors += Number(day.e) || 0;
    rssErrors += Number(day.fe) || 0;
    pending += q.length;
    outbox += st.ob.length;
    const r = results[id] || {};
    const lim = subDaily(p, plans2), used = usedToday(st);
    rows.push({
      id,
      name: p.name || "\u0628\u062F\u0648\u0646 \u0646\u0627\u0645",
      enabled,
      sessionActive,
      feeds,
      published: Number(day.s) || 0,
      pending: q.length,
      daily: lim,
      used,
      remainingDays: subRemainingDays(p),
      expired: subExpired(p),
      status: r.message || (enabled ? "\u0647\u0646\u0648\u0632 \u0646\u062A\u06CC\u062C\u0647\u200C\u0627\u06CC \u062B\u0628\u062A \u0646\u0634\u062F\u0647" : "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u063A\u06CC\u0631\u0641\u0639\u0627\u0644"),
      ok: r.ok === true,
      at: r.at || null
    });
  }
  rows.sort((a, b) => b.enabled - a.enabled || b.published - a.published);
  return json({
    ok: true,
    day: today,
    profiles: store.order.length,
    activeProfiles,
    totalFeeds,
    published,
    sendErrors,
    rssErrors,
    pending,
    outbox,
    rows,
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
}
__name(overviewApi, "overviewApi");
async function statsApi(url, env) {
  const id = url.searchParams.get("id") || "";
  const p = (await getProfiles(env)).items[id];
  if (!p) return json({ ok: false, error: "\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u067E\u06CC\u062F\u0627 \u0646\u0634\u062F." }, 404);
  const st = await getState(env, id);
  let sourceLog = [];
  try {
    sourceLog = JSON.parse(await env.BOT_KV.get(`source-publish-log:${id}`)) || [];
  } catch {
  }
  const feeds = {};
  for (const u of p.feeds) feeds[(await sha256(u)).slice(0, 10)] = (p.feedNames || {})[u] || feedLabel(u);
  const days = Object.keys(st.sx).sort().map((d) => ({ day: d, ...st.sx[d] }));
  return json({
    ok: true,
    days,
    feeds,
    plats: LABELS,
    sourceLog: sourceLog.slice(0, 100),
    outbox: st.ob.length,
    queue: st.ob.slice(0, 8).map((x) => ({ title: x.title, at: x.at })),
    pending: (await getQueue(env, id)).length,
    used: usedToday(st),
    limit: subDaily(p, await getPlans(env)),
    remainingDays: subRemainingDays(p),
    dailyUsage: (st.sx[tehranDay()] || {}).u || {}
  });
}
__name(statsApi, "statsApi");
function decodePublicHtml(s) { return String(s||"").replace(/&nbsp;|&#160;/gi," ").replace(/&amp;/gi,"&").replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Math.min(0x10ffff,Number(n)||0))).replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)||0)); }
function publicHtmlText(s) { return decodePublicHtml(String(s||"").replace(/<br\s*\/?\s*>/gi,"\n").replace(/<\/(?:p|div|li|blockquote|h[1-6])\s*>/gi,"\n").replace(/<[^>]+>/g,"")).replace(/[\t\u00a0 ]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").trim(); }
function htmlAttr(block,name) { const re=new RegExp("\\b"+name+"\\s*=\\s*([\\\"'])(.*?)\\1","i"); return decodePublicHtml(block.match(re)?.[2]||""); }
function telegramPublicText(html) {
  // Telegram custom emoji may be rendered as an image/background. Recover a
  // textual fallback when the markup exposes one, but never treat it as media.
  const source = String(html || "").replace(/<(?:img|i|span)\b[^>]*>/gi, (tag) => {
    const fallback = htmlAttr(tag, "data-emoji") || htmlAttr(tag, "alt") || htmlAttr(tag, "aria-label") || htmlAttr(tag, "title");
    return fallback ? ` ${fallback} ` : tag;
  });
  return publicHtmlText(source);
}
__name(telegramPublicText, "telegramPublicText");
function extractTelegramPublicMedia(block) {
  // Only Telegram's explicit attachment wrappers count as post media.
  // OpenGraph images, arbitrary CSS backgrounds and URLs embedded in scripts
  // are intentionally ignored: animated custom emoji in captions can use all
  // of those mechanisms and must never become a standalone photo.
  const source = String(block || ""), out = [];
  const add = (value, type, quality = 0) => {
    let url = decodePublicHtml(String(value || "")).replace(/&amp;/gi, "&").trim();
    if (url.startsWith("//")) url = "https:" + url;
    if (!/^https?:\/\//i.test(url) || /(?:emoji|sticker|avatar)/i.test(url)) return;
    if (!out.some(x => x.type === type && x.url === url)) out.push({ type, url, quality });
  };
  const attrUrl = (tag, name) => htmlAttr(tag, name);
  for (const m of source.matchAll(/<[a-z][^>]*\btgme_widget_message_photo_wrap\b[^>]*>/gi)) {
    const tag = m[0];
    const style = attrUrl(tag, "style");
    const bg = style.match(/background(?:-image)?\s*:\s*url\((?:&quot;|["']?)(.*?)(?:&quot;|["']?)\)/i);
    const srcset = attrUrl(tag, "data-srcset") || attrUrl(tag, "srcset");
    let best = "";
    if (srcset) {
      const options = srcset.split(",").map(x => x.trim().split(/\s+/)).filter(x => x[0]);
      options.sort((a,b) => (parseFloat(b[1]) || 0) - (parseFloat(a[1]) || 0));
      best = options[0]?.[0] || "";
    }
    add(best || bg?.[1] || attrUrl(tag, "data-src") || attrUrl(tag, "href"), "photo", best ? 10 : 5);
  }
  // Video URLs are accepted only from the dedicated video player container.
  const videoWraps = [...source.matchAll(/<([a-z][a-z0-9]*)\b[^>]*\btgme_widget_message_video_player\b[^>]*>[\s\S]*?<\/\1>/gi)];
  for (const m of videoWraps) {
    const wrap = m[0];
    for (const v of wrap.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
      const tag = v[0]; add(attrUrl(tag, "src") || attrUrl(tag, "data-src"), "video", 10);
    }
    if (!out.some(x => x.type === "video")) {
      const tag = m[0].match(/^<[a-z][^>]*>/i)?.[0] || "";
      add(attrUrl(tag, "data-video") || attrUrl(tag, "data-src"), "video", 5);
    }
  }
  // Telegram documents have their own wrapper; links in the caption are not
  // considered because they are outside this selector.
  for (const m of source.matchAll(/<a\b[^>]*\btgme_widget_message_document_wrap\b[^>]*>/gi)) {
    const tag = m[0];
    const url = attrUrl(tag, "href") || attrUrl(tag, "data-href");
    if (url) add(url, "document", 5);
  }
  return out.slice(0, 10);
}
__name(extractTelegramPublicMedia, "extractTelegramPublicMedia");
function parseTelegramPublicPage(html,username) { const blocks=String(html||"").match(/<div\b[^>]*class=["'][^"']*tgme_widget_message_wrap[^"']*["'][\s\S]*?(?=<div\b[^>]*class=["'][^"']*tgme_widget_message_wrap|$)/gi)||[],out=[]; for(const b of blocks){const ref=htmlAttr(b,"data-post"),id=Number((ref.match(/\/(\d+)$/)||[])[1]||0);if(!id)continue;const tm=b.match(/<div\b[^>]*class=["'][^"']*tgme_widget_message_text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i),text=telegramPublicText(tm?.[1]||""),media=extractTelegramPublicMedia(b),v=media.find(x=>x.type==="video"),im=media.find(x=>x.type==="photo");out.push({message_id:id,update_id:id,text,chat:{id:"@"+username,username,title:"@"+username},link:`https://t.me/${username}/${id}`,publicImageUrl:im?.url||"",publicVideoUrl:v?.url||"",publicMedia:media,isSourceVideo:!!v,sourceMediaDetected:media.length>0,sourceVideoDetected:!!v,sourceMediaCount:media.length});}return out.sort((a,b)=>a.message_id-b.message_id); }
var EITAA_BASE = "https://eitaa.com";
function eitaaPublicUrl(value) {
  let url = decodePublicHtml(String(value || ""))
    .replace(/&amp;/gi, "&").replace(/\\u002f/gi, "/").replace(/\\\//g, "/")
    .replace(/&#x2f;|&#47;/gi, "/").trim().replace(/^['"`]|['"`]$/g, "");
  if (!url) return "";
  if (/^(?:data:|blob:|javascript:|mailto:)/i.test(url)) return "";
  if (url.startsWith("//")) url = "https:" + url;
  else if (/^https?:\/\//i.test(url)) { /* already absolute */ }
  else if (url.startsWith("/")) url = EITAA_BASE + url;
  else url = EITAA_BASE + "/" + url;
  return url;
}
__name(eitaaPublicUrl, "eitaaPublicUrl");
function eitaaStyleUrl(tag) {
  const style = htmlAttr(tag, "style");
  const m = style.match(/url\(\s*(['"]?)(.*?)\1\s*\)/i);
  return m ? m[2] : "";
}
__name(eitaaStyleUrl, "eitaaStyleUrl");
// Eitaa renders every channel post with the same widget markup as t.me/s:
//   <div class="etme_widget_message_wrap" id="<post id>">
//     <div class="etme_widget_message" data-post="<channel>/<post id>">
// Photos keep the real file URL in a wrapper's background-image style, while
// videos are only represented by a base64 thumbnail plus a "view in Eitaa"
// link, so their file is not available from the public page at all.
function eitaaPostMedia(block) {
  const source = String(block || "");
  const media = [], seen = new Set();
  const add = (value, type) => {
    const url = eitaaPublicUrl(value);
    if (!url || seen.has(url)) return;
    if (/\/img\/|emoji|e_logo/i.test(url)) return;
    seen.add(url);
    media.push({ type: type === "video" ? "video" : type === "document" ? "document" : "photo", url });
  };
  for (const m of source.matchAll(/<a\b[^>]*class=["'][^"']*etme_widget_message_photo_wrap[^"']*["'][^>]*>/gi)) add(eitaaStyleUrl(m[0]), "photo");
  for (const m of source.matchAll(/<a\b[^>]*class=["'][^"']*etme_widget_message_photo\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi)) {
    const tag = m[0];
    add(eitaaStyleUrl(tag), "photo");
    for (const img of tag.match(/<img\b[^>]*>/gi) || []) add(htmlAttr(img, "src") || htmlAttr(img, "data-src") || htmlAttr(img, "data-original"), "photo");
  }
  for (const m of source.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const before = source.slice(Math.max(0, m.index - 320), m.index);
    if (/widget_message_(?:user|owner)|avatar|profile/i.test(before)) continue;
    // Eitaa video previews are not transferable media; never treat their
    // thumbnail as a real photo attachment.
    if (/etme_widget_message_video|js-message_video_player|video_player|roundvideo/i.test(before)) continue;
    add(htmlAttr(tag, "src") || htmlAttr(tag, "data-src") || htmlAttr(tag, "data-original") || htmlAttr(tag, "data-image"), "photo");
  }
  for (const m of source.matchAll(/<video\b[^>]*>/gi)) add(htmlAttr(m[0], "src") || htmlAttr(m[0], "data-src") || htmlAttr(m[0], "data-video"), "video");
  for (const m of source.matchAll(/<source\b[^>]*>/gi)) add(htmlAttr(m[0], "src") || htmlAttr(m[0], "data-src"), "video");
  for (const m of source.matchAll(/<[^>]+\\b(?:data-video|data-video-url|data-mp4|data-file)\\s*=\\s*["']([^"']+)["'][^>]*>/gi)) {
    const kind = /\.(?:mp4|m4v|webm|mov)(?:[?#]|$)/i.test(m[1]) ? "video" :
      /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt)(?:[?#]|$)/i.test(m[1]) ? "document" : "photo";
    add(m[1], kind);
  }
  // Public Eitaa posts may expose downloadable attachments as ordinary anchors.
  for (const m of source.matchAll(/<a\b[^>]*>/gi)) {
    const tag = m[0];
    const href = htmlAttr(tag, "href") || htmlAttr(tag, "data-href") || htmlAttr(tag, "data-url");
    const hint = [htmlAttr(tag, "class"), htmlAttr(tag, "title"), htmlAttr(tag, "download"), htmlAttr(tag, "type")].join(" ");
    if (!href || /avatar|profile|owner|channel/i.test(hint)) continue;
    if (/\.(?:pdf|docx?|xlsx?|pptx?|rtf|odt|ods|odp|zip|rar|7z|txt)(?:[?#]|$)/i.test(href) || /document|attachment|file-download/i.test(hint)) {
      const url = eitaaPublicUrl(href);
      if (url && !media.some(x => x.url === url)) media.push({ type: "document", url, name: safeDocumentName(htmlAttr(tag, "download") || "") });
    }
  }
  const videoPresent = /etme_widget_message_video|js-message_video_player|video_player|roundvideo|<video\b|<source\b|\.(?:mp4|m4v|webm|mov)(?:[?#"' ]|$)/i.test(source);
  const accepted = media.filter((item) => item.type === "photo" || item.type === "document").slice(0, 10);
  const mediaPresent = accepted.length > 0 || /etme_widget_message_photo|document|attachment/i.test(source);
  return { media: accepted, videoPresent, mediaPresent };
}
__name(eitaaPostMedia, "eitaaPostMedia");
function parseEitaaPublicPage(html, username) {
  const source = String(html || "");
  const uname = String(username || "").replace(/^@/, "").trim();
  const starts = [...source.matchAll(/<div\b[^>]*class=["'][^"']*etme_widget_message_wrap[^"']*["'][^>]*>/gi)];
  let blocks = starts.map((m, i) => source.slice(m.index, i + 1 < starts.length ? starts[i + 1].index : source.length));
  if (!blocks.length) {
    // Alternate layouts keep data-post/data-message-id on the message element.
    const alt = [...source.matchAll(/<div\b[^>]*class=["'][^"']*etme_widget_message\b[^"']*["'][^>]*>/gi)];
    blocks = alt.map((m, i) => source.slice(m.index, i + 1 < alt.length ? alt[i + 1].index : source.length));
  }
  const out = [], seenIds = new Set();
  for (const block of blocks) {
    const head = (block.match(/^<div\b[^>]*>/i) || [""])[0];
    const dataPost = htmlAttr(block, "data-post");
    let id = Number((dataPost.match(/\/(\d+)\s*$/) || [])[1] || htmlAttr(head, "id") || 0);
    if (!id) {
      const m = block.match(/etme_widget_message_date[^>]*href=["'][^"']*?\/(\d+)(?:[/?#"']|$)/i) ||
        block.match(/href=["'][^"']*\/s\/[^"'\/]+\/(\d+)(?:[/?#"']|$)/i);
      id = Number(m ? m[1] : 0);
    }
    if (!Number.isSafeInteger(id) || id <= 0 || seenIds.has(id)) continue;
    const tm = block.match(/<div\b[^>]*class=["'][^"']*(?:etme_widget_message_text|js-message_text)[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*(?=<div\b[^>]*class=["'][^"']*(?:etme_widget_message_footer|etme_widget_message_info)|$)/i) ||
      block.match(/<div\b[^>]*class=["'][^"']*(?:etme_widget_message_text|js-message_text)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const text = publicHtmlText(tm ? tm[1] : "");
    const mediaInfo = eitaaPostMedia(block);
    if (mediaInfo.videoPresent) continue;
    const video = null;
    const photo = mediaInfo.media.find(x => x.type === "photo");
    const titleMatch = block.match(/<a\b[^>]*class=["'][^"']*etme_widget_message_owner_name[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    const chatTitle = publicHtmlText(titleMatch ? titleMatch[1] : "") || "@" + uname;
    const published = htmlAttr((block.match(/<time\b[^>]*>/i) || [""])[0], "datetime") || "";
    if (!text && !mediaInfo.mediaPresent) continue;
    seenIds.add(id);
    out.push({
      message_id: id,
      update_id: id,
      text,
      chat: { id: "@" + uname, username: uname, title: chatTitle },
      link: `${EITAA_BASE}/s/${uname}/${id}`,
      publishedAt: published,
      publicImageUrl: photo ? photo.url : "",
      publicVideoUrl: video ? video.url : "",
      publicMedia: mediaInfo.media,
      isSourceVideo: !!(video || mediaInfo.videoPresent),
      sourceMediaDetected: mediaInfo.mediaPresent,
      sourceVideoDetected: !!(video || mediaInfo.videoPresent),
      sourceMediaCount: mediaInfo.media.length
    });
  }
  return out.sort((a, b) => a.message_id - b.message_id);
}
__name(parseEitaaPublicPage, "parseEitaaPublicPage");
var PUBLIC_SOURCE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
async function fetchPublicSourcePage(url) {
  const response = await fetch(url, {
    headers: { "user-agent": PUBLIC_SOURCE_UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "accept-language": "fa,en;q=0.8" },
    redirect: "follow",
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.text();
}
__name(fetchPublicSourcePage, "fetchPublicSourcePage");
function publicSourcePageUrls(platform, username) {
  const u = String(username || "").replace(/^@/, "").trim();
  if (platform === "tg") return [`https://t.me/s/${u}`];
  if (platform === "eitaa") return [`${EITAA_BASE}/${u}`, `${EITAA_BASE}/s/${u}`];
  return [`https://ble.ir/s/${u}`];
}
__name(publicSourcePageUrls, "publicSourcePageUrls");
function publicSourceOlderPageUrl(platform, username, beforeId) {
  const u = String(username || "").replace(/^@/, "").trim();
  if (!beforeId) return "";
  if (platform === "eitaa") return `${EITAA_BASE}/${u}?before=${beforeId}`;
  if (platform === "bale") return `https://ble.ir/s/${u}?date=${beforeId}`;
  return "";
}
__name(publicSourceOlderPageUrl, "publicSourceOlderPageUrl");
function parsePublicSourcePage(html, platform, username) {
  if (platform === "tg") return parseTelegramPublicPage(html, username);
  if (platform === "eitaa") return parseEitaaPublicPage(html, username);
  return parseBalePublicPage(html, username);
}
__name(parsePublicSourcePage, "parsePublicSourcePage");

async function translateSourceToPersian(env,raw) {
  const text=String(raw||"").trim();
  if(!text||!env.GROQ_API_KEY)return "";
  const systemPrompt="You are a professional Persian news translator and editor. Detect whether the source is Arabic, English, or Hebrew. Translate the ENTIRE source into fluent, idiomatic, publication-ready Persian (Farsi). For Arabic specifically, translate every sentence and clause; do not merely copy Arabic words, do not transliterate ordinary Arabic vocabulary, and do not leave Arabic sentence structure in the Persian output. Render Arabic idioms and official/news terminology in their natural Persian equivalents. Preserve the exact facts, names, titles, numbers, dates, places, quotes, attributions, paragraph order, URLs and uncertainty. Use standard Persian orthography and Persian characters (ی and ک); retain original spelling only for proper names when needed. Do not summarize, omit, explain, editorialize, add facts, or change the tone. Return only the complete Persian translation. If the input is already Persian or is not Arabic, English, or Hebrew, return exactly __NO_TRANSLATION__.";
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request("https://d1-cache.internal/groq-translation/" + await sha256(systemPrompt + "\n" + text.slice(0, 14000)));
  if (cache) { try { const hit = await cache.match(cacheKey); if (hit) return (await hit.text()).slice(0, FULL_MAX); } catch {} }
  const r=await fetch("https://api.groq.com/openai/v1/chat/completions",{
    method:"POST",
    headers:{authorization:`Bearer ${env.GROQ_API_KEY}`,"content-type":"application/json"},
    body:JSON.stringify({model:"openai/gpt-oss-120b",temperature:0,max_tokens:6000,messages:[{role:"system",content:systemPrompt},{role:"user",content:"Translate this news text fully into Persian. Do not summarize it:\n\n"+text.slice(0,14000)}]}),
    signal:AbortSignal.timeout(60000)
  });
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(d.error?.message||`Groq HTTP ${r.status}`);
  const t=String(d.choices?.[0]?.message?.content||"").trim();
  const result = !t||t==="__NO_TRANSLATION__"?"":t.slice(0,FULL_MAX);
  if (cache) { try { await cache.put(cacheKey, new Response(result, { headers: { "Cache-Control": "public, max-age=604800", "Content-Type": "text/plain; charset=utf-8" } })); } catch {} }
  return result;
}

async function refreshPublicSourceMedia(item) {
  const platform = String(item?.sourcePlatform || "tg");
  const username = String(item?.sourceChatUsername || "").replace(/^@/, "").trim();
  const messageId = Number(item?.sourceMessageId || 0);
  if (!username || !messageId || !["tg", "eitaa", "bale"].includes(platform)) return false;
  // Eitaa source channels support text and photos only in this workflow.
  // Never attempt to fetch or probe video files from Eitaa.
  if (platform === "eitaa" && item.isSourceVideo) return false;
  const queue = [...publicSourcePageUrls(platform, username)];
  let balePostUrl = "";
  if (platform === "bale") {
    queue.unshift(publicSourceOlderPageUrl(platform, username, messageId));
    const link = String(item.link || "").match(/^https:\/\/ble\.ir\/([a-z0-9_]+)\/(-?\d+)\/(\d+)$/i);
    if (link && link[1].toLowerCase() === username.toLowerCase() && Number(link[3]) === messageId) {
      balePostUrl = link[0];
      queue.unshift(balePostUrl);
    }
  }
  if (platform === "eitaa") queue.unshift(`${EITAA_BASE}/s/${username}/${messageId}?embed=1&mode=eme`);
  let opened = 0;
  while (queue.length && opened < 4) {
    const url = queue.shift();
    opened++;
    try {
      const html = await fetchPublicSourcePage(url);
      const posts = url === balePostUrl
        ? parseBalePublicPage(html, username, true)
        : parsePublicSourcePage(html, platform, username);
      const found = posts.find((post) => Number(post.message_id) === messageId &&
        (url !== balePostUrl || post.link.toLowerCase() === balePostUrl.toLowerCase()));
      let media = Array.isArray(found?.publicMedia) ? found.publicMedia.filter((m) => m?.url).slice(0, 10) : [];
      if (!media.length) {
        const olderUrl = posts.length && Number(posts[0].message_id) > messageId
          ? publicSourceOlderPageUrl(platform, username, posts[0].message_id) : "";
        if (olderUrl && opened < 4) queue.push(olderUrl);
        continue;
      }
      item.sourceMedia = platform === "bale" ? media : media.map((m) => ({ type: m.type === "video" ? "video" : "photo", url: String(m.url) }));
      if (platform === "bale") {
        const document = media.find((m) => m.type === "document");
        item.sourceDocumentUrl = document?.url || "";
        item.sourceDocumentName = document?.name || "";
        item.sourceDocumentMime = document?.mimeType || "";
      }
      item.publicVideoUrl = item.sourceMedia.find((m) => m.type === "video")?.url || "";
      item.publicImageUrl = item.sourceMedia.find((m) => m.type === "photo")?.url || "";
      item.image = item.publicImageUrl || "";
      item.isSourceVideo = item.sourceMedia.some((m) => m.type === "video") ? 1 : 0;
      item.sourceMediaCount = item.sourceMedia.length;
      return true;
    } catch (e) {
      console.error("source public media refresh:", platform, username, e?.message || e);
    }
  }
  return false;
}

const publicSourceLocks = new Map();
async function withPublicSourceLock(key, task) {
  const k = String(key);
  const previous = publicSourceLocks.get(k) || Promise.resolve();
  let release;
  const current = new Promise(resolve => { release = resolve; });
  const tail = previous.then(() => current);
  publicSourceLocks.set(k, tail);
  await previous;
  try { return await task(); }
  finally {
    release();
    if (publicSourceLocks.get(k) === tail) publicSourceLocks.delete(k);
  }
}
async function savePublicSourceMeta(env, profileId, metaKey, sourceKey, value) {
  return withPublicSourceLock(`profile:${profileId}`, async () => {
    let latest = {};
    try { latest = JSON.parse(await env.BOT_KV.get(metaKey) || "{}"); } catch {}
    if (!latest || typeof latest !== "object" || Array.isArray(latest)) latest = {};
    latest[sourceKey] = value;
    await env.BOT_KV.put(metaKey, JSON.stringify(latest), { expirationTtl: 2592000 });
  });
}
function sourcePauseIdentity(platform, value) {
  const raw = String(value || "").trim();
  let username = "";
  if (platform === "tg") username = publicUsername(raw) || raw.replace(/^@/, "").split(/[/?#]/)[0];
  else if (platform === "eitaa") username = raw.replace(/^https?:\/\/(?:www\.)?eitaa\.com\/(?:s\/)?/i, "").replace(/^@/, "").split(/[/?#]/)[0];
  else if (platform === "bale") username = balePublicUsername(raw) || raw.replace(/^https?:\/\/(?:www\.)?ble\.ir\//i, "").replace(/^@/, "").split(/[/?#]/)[0];
  else username = raw;
  return `${platform}:${String(username).toLowerCase()}`;
}
async function pollPublicSourceChannels(env, onlyProfile = "", assertLock = () => {}, checkpointLock = async () => {}) {
  const result = { checked: 0, received: 0, seeded: 0, errors: [], skipped: [] };
  const store = await getProfiles(env);
  await mapWithConcurrency(store.order, 4, async (pid) => {
    assertLock();
    if (onlyProfile && String(pid) !== String(onlyProfile)) return;
    const p = store.items[pid];
    if (!p) { result.skipped.push(`پروفایل ${pid} پیدا نشد`); return; }
    if (p.enabled === false) { result.skipped.push(`پروفایل ${p.name || pid} خاموش است`); return; }
    if (subExpired(p)) { result.skipped.push(`اشتراک پروفایل ${p.name || pid} منقضی است`); return; }
    if (p.sourceChannelMode === "off") { result.skipped.push(`پایش منابع در پروفایل ${p.name || pid} متوقف است`); return; }
    if (!await profileSessionActive(env, p.id)) { result.skipped.push(`پروفایل ${p.name || pid} فعال تشخیص داده نشد`); return; }
    const srcs = [
      ...(p.sourceChannels || []).slice(0, 5).map(value => ({ platform: "tg", value })),
      ...((p.sourceChannelsByPlatform || {}).eitaa || []).slice(0, 5).map(value => ({ platform: "eitaa", value })),
      ...((p.sourceChannelsByPlatform || {}).bale || []).slice(0, 5).map(value => ({ platform: "bale", value }))
    ];
    if (!srcs.length) { result.skipped.push(`برای پروفایل ${p.name || pid} کانال مبدأ ثبت نشده`); return; }
    const pausedSources = p.sourceChannelPaused && typeof p.sourceChannelPaused === "object" ? p.sourceChannelPaused : {};
    const sourceRuns = await mapWithConcurrency(srcs, 8, async (src) => {
      assertLock();
      const pauseKey = sourcePauseIdentity(src.platform, src.value);
      if (pausedSources[pauseKey] === true) {
        result.skipped.push(`${src.platform} ${src.value}: دریافت این کانال موقتاً متوقف است`);
        return;
      }
      const raw = String(src.value || "").trim();
      const hostPattern = src.platform === "eitaa" ? /^https?:\/\/(?:www\.)?eitaa\.com\//i : /^https?:\/\/(?:www\.)?t\.me\//i;
      const u = src.platform === "bale" ? balePublicUsername(raw) :
        raw.replace(hostPattern, "").replace(/^s\//i, "").replace(/^@/, "").split(/[/?#]/)[0].trim();
      if (!/^[A-Za-z0-9_]{3,64}$/.test(u)) { result.errors.push(`${src.platform} «${raw}»: شناسه کانال نامعتبر است`); return; }
      result.checked++;
      const sk = `srcpoll:v1:${p.id}:${src.platform}:${u.toLowerCase()}`;
      const mk = `public-src-meta:${p.id}`;
      let meta = {};
      try { meta = JSON.parse(await env.BOT_KV.get(mk) || "{}"); } catch {}
      {
        const prev = meta[src.platform + ":" + u.toLowerCase()];
        const oldBaleParserError = src.platform === "bale" && /هیچ پستی از ساختار عمومی/.test(prev?.error || "");
        if (prev && !oldBaleParserError && Number(prev.retryAt) > Date.now()) { result.skipped.push(`${src.platform} ${u}: تا ${new Date(prev.retryAt).toISOString()} در وقفه است`); return; }
      }
      try {
        const lastRaw = await env.BOT_KV.get(sk);
        let posts = [], page = "", lastError = null;
        for (const url of publicSourcePageUrls(src.platform, u)) {
          try {
            const h = await fetchPublicSourcePage(url);
            const parsed = parsePublicSourcePage(h, src.platform, u);
            if (parsed.length) {
              posts = parsed;
              page = url;
              break;
            }
            if (!page) page = url;
          } catch (e) {
            lastError = e;
          }
        }
        if (!posts.length && !page && lastError) throw lastError;
        // A channel page only lists the newest ~12 posts. When every post on the
        // first page is newer than the stored cursor the bot has been idle, so the
        // older pages are read too instead of silently skipping those posts.
        const lastSeen = lastRaw === null ? 0 : Number(lastRaw) || 0;
        if (posts.length && lastRaw !== null && lastSeen && Number(posts[0].message_id) > lastSeen) {
          let oldest = Number(posts[0].message_id);
          for (let i = 0; i < 2; i++) {
            const olderUrl = publicSourceOlderPageUrl(src.platform, u, oldest);
            if (!olderUrl) break;
            let olderHtml = "";
            try {
              olderHtml = await fetchPublicSourcePage(olderUrl);
            } catch (e) {
              if (src.platform === "bale") throw e;
              break;
            }
            const olderPosts = parsePublicSourcePage(olderHtml, src.platform, u)
              .filter(x => !posts.some(y => Number(y.message_id) === Number(x.message_id)));
            if (!olderPosts.length) break;
            posts = olderPosts.concat(posts);
            const newOldest = Number(posts[0].message_id);
            if (newOldest <= lastSeen || newOldest === oldest) break;
            oldest = newOldest;
          }
        }
        if (!posts.length) {
          if (src.platform === "bale") throw new Error("پیش‌نمایش عمومی بله پست قابل دریافت ندارد. عمومی‌بودن کانال و فعال‌بودن پیش‌نمایش آن را بررسی کنید.");
          throw new Error(src.platform === "eitaa"
            ? "صفحه کانال ایتا دریافت شد، اما هیچ پستی در آن پیدا نشد؛ کانال عمومی نیست، هنوز پستی ندارد، یا سرور به محتوای کانال دسترسی ندارد."
            : "صفحه دریافت شد، اما هیچ پستی از ساختار عمومی استخراج نشد؛ ممکن است قالب صفحه تغییر کرده یا دسترسی عمومی محدود باشد.");
        }
        const newest = posts[posts.length - 1].message_id;
        if (lastRaw === null) {
          await env.BOT_KV.put(sk, String(newest));
          await savePublicSourceMeta(env, p.id, mk, src.platform + ":" + u.toLowerCase(), { ok: true, at: Date.now(), seeded: true, received: 0, newest, page, parsed: posts.length });
          result.seeded++;
          return;
        }
        let last = Number(lastRaw) || 0, n = 0;
        for (const post of posts.filter(x => x.message_id > last).sort((a,b)=>a.message_id-b.message_id)) {
          const publicFile = Array.isArray(post.publicMedia) && post.publicMedia.some(m => m && m.url);
          if (post.sourceMediaDetected && !publicFile) {
            const allowTextFallback = src.platform === "bale" && !!String(post.text || "").trim();
            post.sourceMediaUnavailable = !allowTextFallback;
            post.sourceMediaIssue = allowTextFallback
              ? "پیوست کانال بله شناسایی شد اما لینک مستقیم فایل استخراج نشد؛ خبر متنی ارسال می‌شود و خطای پیوست به مدیر گزارش خواهد شد."
              : src.platform === "eitaa"
                ? "ویدیوی ایتا پشتیبانی نمی‌شود و این پست باید نادیده گرفته شود."
                : "فایل رسانه اصلی از صفحه عمومی قابل دریافت نبود.";
          } else if (post.sourceVideoDetected && !post.publicVideoUrl) {
            const allowTextFallback = src.platform === "bale" && !!String(post.text || "").trim();
            post.sourceMediaUnavailable = !allowTextFallback;
            post.sourceMediaIssue = allowTextFallback
              ? "فایل رسانه بله قابل دریافت نیست؛ خبر متنی ارسال می‌شود و خطای پیوست به مدیر گزارش خواهد شد."
              : "فایل رسانه اصلی از صفحه عمومی قابل دریافت نبود.";
          }
          post.sourcePlatform = src.platform;
          await withPublicSourceLock(`profile:${p.id}`, async () => {
            assertLock();
            await receiveSourceChannelPost(env, post, assertLock, src.platform === "bale" ? p.id : "");
            last = Math.max(last, post.message_id);
            await env.BOT_KV.put(sk, String(last));
          });
          n++;
        }
        result.received += n;
        await savePublicSourceMeta(env, p.id, mk, src.platform + ":" + u.toLowerCase(), { ok: true, at: Date.now(), received: n, newest, page, parsed: posts.length });
      } catch (e) {
        const message = String(e?.message || e).slice(0, 240);
        const backoffMs = /HTTP 429/.test(message) ? 5 * 60e3 : /هیچ پستی از ساختار عمومی|پیش‌نمایش عمومی بله پست قابل دریافت ندارد/.test(message) ? 30 * 60e3 : 0;
        await savePublicSourceMeta(env, p.id, mk, src.platform + ":" + u.toLowerCase(), { ok: false, at: Date.now(), error: message, ...(backoffMs ? { retryAt: Date.now() + backoffMs } : {}) });
        result.errors.push(`${src.platform} ${u}: ${message}`);
        console.error("source poll", src.platform, u, message);
      } finally {
        // Share the central heartbeat renewal gate. This checkpoint renews only
        // when the lease is due, not once for every source channel.
        await checkpointLock();
      }
    });
    for (const sourceRun of sourceRuns) {
      if (sourceRun?.__error) result.errors.push(`${p.name || pid}: ${String(sourceRun.__error?.message || sourceRun.__error).slice(0, 240)}`);
    }
  });
  return result;
}

function balePublicUsername(value) {
  const username = String(value || "").trim().replace(/^https?:\/\/(?:www\.)?ble\.ir\//i, "")
    .replace(/^s\//i, "").replace(/^@/, "").split(/[/?#]/)[0];
  return /^[a-z0-9_]{3,64}$/i.test(username) ? username.toLowerCase() : "";
}

function parseBalePublicPage(html, username, singlePost = false) {
  const uname = balePublicUsername(username);
  if (!uname) return [];
  const chunks = [];
  for (const match of String(html || "").matchAll(/<script\b[^>]*>\s*self\.__next_f\.push\(\[\s*1\s*,\s*("(?:[^"\\]|\\.)*")\s*\]\)/g)) {
    chunks.push(JSON.parse(match[1]));
  }
  // The preview streams React data in chunks. A T record is a length-prefixed
  // UTF-8 string and may be followed immediately by the next model record.
  const stream = new TextEncoder().encode(chunks.join(""));
  const decoder = new TextDecoder();
  const strings = new Map();
  let view = null;
  for (let start = 0; start < stream.length;) {
    const colon = stream.indexOf(58, start);
    if (colon < 0) break;
    const rowId = decoder.decode(stream.subarray(start, colon));
    const payload = colon + 1;
    if (stream[payload] === 84) { // T
      const comma = stream.indexOf(44, payload + 1);
      if (comma < 0) break;
      const size = Number.parseInt(decoder.decode(stream.subarray(payload + 1, comma)), 16);
      const end = comma + 1 + size;
      if (!Number.isSafeInteger(end) || end > stream.length) break;
      strings.set(rowId, decoder.decode(stream.subarray(comma + 1, end)));
      start = end;
      continue;
    }
    const newline = stream.indexOf(10, payload);
    const end = newline < 0 ? stream.length : newline;
    start = end + 1;
    if (stream[payload] !== 91) continue; // Only inspect React element rows.
    let element;
    try { element = JSON.parse(decoder.decode(stream.subarray(payload, end))); } catch { continue; }
    while (Array.isArray(element) && element[0] === "$") {
      const props = element[3];
      if (String(props?.group?.nick || "").toLowerCase() === uname &&
          (singlePost ? props.message?.rid : Array.isArray(props.messages))) {
        view = props;
        break;
      }
      element = props?.children;
    }
  }
  if (!view) return [];
  const readString = (value) => {
    if (typeof value !== "string") return "";
    if (value.startsWith("$$")) return value.slice(1);
    return /^\$[a-f0-9]+$/i.test(value) ? strings.get(value.slice(1)) || "" : value;
  };
  const chat = { id: "@" + uname, username: uname, title: readString(view.group.title) || "@" + uname };
  const posts = [];
  for (const record of singlePost ? [view.message] : view.messages) {
    // Bale's rid is a signed 64-bit string. The date is the chronological
    // cursor and matches the message ID stored by previous versions.
    const rid = record?.rid, date = record?.date;
    if (typeof rid !== "string" || !/^-?\d+$/.test(rid) ||
        !Number.isSafeInteger(date) || date <= 0 || record.type === "SERVICE") continue;
    const attachment = record.message?.documentMessage;
    const text = (readString(record.message?.textMessage?.text) || readString(attachment?.caption?.text)).trim();
    const mimeType = readString(attachment?.mimeType);
    const isVideo = record.type === "VIDEO" || !!attachment?.ext?.documentExVideo || /^video\//i.test(mimeType);
    const isPhoto = record.type === "PHOTO" || !!attachment?.ext?.documentExPhoto || /^image\//i.test(mimeType);
    const url = safePublicSourceFileUrl(readString(attachment?.url));
    const publicMedia = url ? [{ type: isVideo ? "video" : isPhoto ? "photo" : "document", url, name: readString(attachment.name), mimeType }] : [];
    if (!text && !publicMedia.length) continue;
    posts.push({
      message_id: date, update_id: date, text, chat,
      link: `https://ble.ir/${uname}/${rid}/${date}`,
      publicImageUrl: !isVideo && isPhoto ? url : "",
      publicVideoUrl: isVideo ? url : "",
      publicMedia,
      document: attachment ? { mime_type: mimeType, file_size: Number(attachment.fileSize) || 0 } : undefined,
      isSourceVideo: isVideo,
      sourceMediaDetected: !!attachment,
      sourceVideoDetected: isVideo,
      sourceMediaCount: publicMedia.length
    });
  }
  return posts.sort((a, b) => a.message_id - b.message_id);
}

async function handleSourceWebhook(req,env,url){const a=url.pathname.split("/").filter(Boolean),platform=a[1],pid=a[2],secret=a[3];if(!PLATS.includes(platform)||!pid||!secret)return json({ok:false},404);const store=await getProfiles(env),p=store.items[pid];if(!p||secret!==p.sourceWebhookKey)return json({ok:false},403);let b={};try{b=await req.json();}catch{return json({ok:false},400);}const post=b.message||b.channel_post||b.edited_channel_post||b;post.sourcePlatform=platform;await receiveSourceChannelPost(env,post);return json({ok:true});}
function publicUsername(value) {
  let x = String(value || "").trim().replace(/^https?:\/\/(?:www\.)?t\.me\//i, "").replace(/^s\//i, "").replace(/[?#].*$/, "").replace(/\/\d+.*$/, "").replace(/\/+$/, "").replace(/^@/, "");
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(x) ? x.toLowerCase() : "";
}
__name(publicUsername, "publicUsername");
async function cleanupExpiredAppKV(env, limit = APP_KV_CLEANUP_BATCH) {
  const now = Math.floor(Date.now() / 1000);
  const bounded = Math.max(1, Math.min(2000, Math.floor(Number(limit) || APP_KV_CLEANUP_BATCH)));
  const result = await env.DB.prepare(
    "DELETE FROM app_kv WHERE key IN (SELECT key FROM app_kv WHERE expires_at IS NOT NULL AND expires_at <= ?1 ORDER BY expires_at LIMIT ?2)"
  ).bind(now, bounded).run();
  return Number(result?.meta?.changes || 0);
}
function startCronLockHeartbeat(env, owner) {
  let timer = null;
  let stopped = false;
  let lost = false;
  let lastSuccess = Date.now();
  let renewalPromise = null;
  const safetyMs = 90 * 1000;

  // All heartbeat and work-loop checkpoints share this single-flight gate.
  // A checkpoint inside the renewal interval performs no D1 write.
  const renewIfDue = async (force = false) => {
    if (stopped || lost) throw new Error("Cron lock is no longer valid");
    if (!force && Date.now() - lastSuccess < CRON_LOCK_RENEW_MS) return true;
    if (renewalPromise) return renewalPromise;

    renewalPromise = (async () => {
      try {
        await renewCronLock(env, owner);
        lastSuccess = Date.now();
        return true;
      } catch (e) {
        // Fail closed: if ownership cannot be confirmed, do not continue work
        // that could publish concurrently with another Cron invocation.
        lost = true;
        console.error("Cron lock renewal failed; stopping protected work:", e?.message || e);
        throw e;
      } finally {
        renewalPromise = null;
      }
    })();
    return renewalPromise;
  };

  const tick = async () => {
    if (stopped || lost) return;
    try {
      await renewIfDue();
    } catch {
      // renewIfDue has marked the lease lost. No further heartbeat is queued.
    } finally {
      if (!stopped && !lost) timer = setTimeout(tick, CRON_LOCK_RENEW_MS);
    }
  };

  const assert = () => {
    if (lost || Date.now() - lastSuccess >= CRON_LOCK_TTL_SECONDS * 1000 - safetyMs) {
      lost = true;
      throw new Error("قفل اجرای زمان‌بندی‌شده قابل اطمینان نیست؛ برای جلوگیری از انتشار هم‌زمان، عملیات متوقف شد.");
    }
  };

  timer = setTimeout(tick, CRON_LOCK_RENEW_MS);
  return {
    assert,
    async checkpoint() {
      assert();
      return renewIfDue();
    },
    async stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      if (renewalPromise) {
        try { await renewalPromise; } catch {}
      }
    }
  };
}
async function acquireCronLock(env) {
  const db = env?.DB;
  if (!db) throw new Error("D1 binding DB is not configured");
  const now = Math.floor(Date.now() / 1000);
  const owner = (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // app_kv already exists in this Worker schema. Atomic conditional UPSERT
  // means only one invocation can own the lease at a time.
  const row = await db.prepare(
    "INSERT INTO app_kv (key, value, expires_at, updated_at) VALUES (?1, ?2, ?3, ?4) " +
    "ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at, updated_at=excluded.updated_at " +
    "WHERE app_kv.expires_at IS NOT NULL AND app_kv.expires_at <= ?4 RETURNING value"
  ).bind("system:cron-lock:v1", owner, now + CRON_LOCK_TTL_SECONDS, now).first();
  return row?.value === owner ? owner : null;
}
__name(acquireCronLock, "acquireCronLock");
async function renewCronLock(env, owner) {
  if (!owner) throw new Error("Cron lock owner is missing");
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    "UPDATE app_kv SET expires_at = ?1, updated_at = ?2 WHERE key = ?3 AND value = ?4 RETURNING value"
  ).bind(now + CRON_LOCK_TTL_SECONDS, now, "system:cron-lock:v1", owner).first();
  if (row?.value !== owner) throw new Error("Cron lock ownership was lost");
  return true;
}
__name(renewCronLock, "renewCronLock");
async function releaseCronLock(env, owner) {
  if (!owner) return;
  try {
    await env.DB.prepare("DELETE FROM app_kv WHERE key = ?1 AND value = ?2")
      .bind("system:cron-lock:v1", owner).run();
  } catch (e) { console.error("Cron lock release:", e?.message || e); }
}
__name(releaseCronLock, "releaseCronLock");
async function mapWithConcurrency(items, concurrency, mapper) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(items.length, Math.max(1, concurrency)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try { out[index] = await mapper(items[index], index); }
      catch (error) { out[index] = { __error: error }; }
    }
  });
  await Promise.all(workers);
  return out;
}
__name(mapWithConcurrency, "mapWithConcurrency");
async function runAll(env, opts = {}) {
  const lockOwner = await acquireCronLock(env);
  if (!lockOwner) {
    console.log("Cron skipped: another run owns the distributed lock");
    return [{ id: "", name: "", ok: false, skipped: true, message: "یک نوبت بررسی دیگر هنوز در حال اجراست؛ برای جلوگیری از اجرای تکراری، این نوبت رد شد." }];
  }
  const heartbeat = startCronLockHeartbeat(env, lockOwner);
  try {
    try {
      const removed = await cleanupExpiredAppKV(env);
      if (removed) console.log(`D1 expired-key cleanup removed ${removed} rows`);
    } catch (cleanupError) { await logError(env, "d1:ttl-cleanup", cleanupError); }
    const store = await getProfiles(env);
    try {
      const sourceResult = await pollPublicSourceChannels(env, opts.only || "", heartbeat.assert, heartbeat.checkpoint);
      heartbeat.assert();
      console.log("public source polling result", JSON.stringify(sourceResult));
    } catch (e) {
      console.error("public source polling:", e?.stack || e);
    }
    let list = store.order.map((id) => store.items[id]).filter(Boolean);
    if (opts.only) list = list.filter((p) => p.id === opts.only);
    else list = list.filter((p) => p.enabled !== false);
    // No round-robin slicing: every enabled profile is considered on every Cron.
    const sessionChecks = await Promise.all(list.map(async (p) => [p.id, await profileSessionActive(env, p.id)]));
    const activeSessions = new Set(sessionChecks.filter((x) => x[1]).map((x) => x[0]));
    list = list.filter((p) => activeSessions.has(p.id));
    let results = {};
    try { results = JSON.parse(await env.BOT_KV.get("meta:results")) || {}; } catch {}
    const plans2 = await getPlans(env);
    // Separate per-profile budgets prevent shared-counter races. RSS URLs inside
    // each profile are already fetched concurrently by runProfile().
    const runs = await mapWithConcurrency(list, 3, async (p) => {
      const bud = { n: 4 };
      heartbeat.assert();
      const r = await runProfile(env, p, bud, plans2, !!opts.force, heartbeat.assert);
      heartbeat.assert();
      await heartbeat.checkpoint();
      return { id: p.id, name: p.name, ...r };
    });
    heartbeat.assert();
    let dirty = false;
    const out = runs.map((r, index) => {
      if (r?.__error) return { id: list[index].id, name: list[index].name, ok: false, message: String(r.__error?.message || r.__error), at: new Date().toISOString() };
      const prev = results[r.id];
      const { act, ...rec } = r;
      if (opts.force || !prev || act || prev.ok !== rec.ok || Date.now() - new Date(prev.at || 0).getTime() > META_REFRESH_MS) {
        results[r.id] = rec;
        dirty = true;
      }
      return r;
    });
    if (dirty) {
      for (const id of Object.keys(results)) if (!store.items[id]) delete results[id];
      try { await env.BOT_KV.put("meta:results", JSON.stringify(results)); } catch (e) { await logError(env, "meta:results", e); }
    }
    return out;
  } finally {
    await heartbeat.stop();
    await releaseCronLock(env, lockOwner);
  }
}
__name(runAll, "runAll");
async function runProfile(env, p, bud, plans2, force, assertLock = () => {}) {
  const at = (/* @__PURE__ */ new Date()).toISOString();
  const done = /* @__PURE__ */ __name((r) => ({ ...r, at }), "done");
  try {
    if (p.adminSuspended === true || p.enabled === false) return done({ ok: true, message: 'این پروفایل توسط مدیریت تعلیق شده است؛ انتشار متوقف است.' });
    const gate = await quotaCheck(env, p);
    if (!gate.ok) return done({ ok: true, skipped: true, message: gate.message });
    const limit = subDaily(p, plans2 || await getPlans(env));
    const allFeeds = (p.feeds || []).slice(0, MAX_FEEDS);
    if (!allFeeds.length) return done({ ok: true, message: "این پروفایل هنوز آدرس RSS ندارد؛ اجرای زمان‌بندی‌شده نادیده گرفته شد." });
    const offSet = new Set(p.off || []);
    const feeds = allFeeds.filter((u) => !offSet.has(u));
    if (!feeds.length) return done({ ok: true, message: "\u0647\u0645\u0647\u200C\u06CC RSS\u0647\u0627\u06CC \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0645\u062A\u0648\u0642\u0641\u200C\u0627\u0646\u062F." });
    const platforms = await activePlatforms(env, p);
    if (!platforms.length) throw new Error("\u0647\u06CC\u0686 \u0645\u0642\u0635\u062F\u06CC (\u062A\u0644\u06AF\u0631\u0627\u0645\u060C \u0628\u0644\u0647\u060C \u0627\u06CC\u062A\u0627\u060C \u0631\u0648\u0628\u06CC\u06A9\u0627\u060C \u0648\u0627\u062A\u0633\u0627\u067E \u06CC\u0627 \u0633\u0631\u0648\u0634 \u067E\u0644\u0627\u0633) \u0641\u0639\u0627\u0644 \u0648 \u06A9\u0627\u0645\u0644 \u0646\u06CC\u0633\u062A.");
    const allIds = platforms.map((x) => x.id);
    const manualSet = new Set(p.manual || []);
    const fullSet = new Set(p.fullFeeds || []);
    const linkSet = new Set(p.linkFeeds || []);
    bud.n += feeds.length;
    const fetched = await Promise.allSettled(feeds.map((u) => fetchFeed(u)));
    const byFeed = [], feedErrs = [];
    for (let i = 0; i < feeds.length; i++) {
      const r = fetched[i];
      if (r.status === "fulfilled") {
        const fid = (await sha256(feeds[i])).slice(0, 10);
        const man = manualSet.has(feeds[i]), fm = fullSet.has(feeds[i]);
        const sl = linkSet.has(feeds[i]), sn = siteLabel(p, feeds[i]);
        for (const it of r.value) {
          it.fid = fid;
          it.man = man;
          it.fullMode = fm;
          it.showLink = sl;
          it.siteName = sn;
          it.sourceUrl = feeds[i];
          it.sourceLabel = sn;
        }
        byFeed.push({ fid, list: r.value });
      } else feedErrs.push(`RSS ${i + 1}: ${r.reason?.message || "\u062E\u0637\u0627"}`);
    }
    const allFailed = !byFeed.length;
    bud.n += 1;
    const st = await getState(env, p.id);
    const day = statDay(st);
    if (feedErrs.length) day.fe += feedErrs.length;
    if (st.fi === null) st.fi = st.ip.length ? await Promise.all(feeds.map(async (u) => (await sha256(u)).slice(0, 10))) : [];
    const need = platforms.filter((x) => !st.ip.includes(x.id));
    const newFeeds = byFeed.filter((f) => !st.fi.includes(f.fid)).map((f) => f.fid);
    let baselined = 0;
    if (need.length || newFeeds.length) {
      const needIds = need.map((x) => x.id);
      for (const f of byFeed) {
        const ids = newFeeds.includes(f.fid) ? allIds : needIds;
        if (!ids.length) continue;
        const baselineList = [...f.list].sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 40);
        for (const it of baselineList) {
          await markSeen(st, it, ids, true);
          baselined++;
        }
      }
      for (const x of need) st.ip.push(x.id);
      for (const fid of newFeeds) st.fi.push(fid);
      bud.n += 1;
      await putState(env, p.id, st);
    }
    const now = Date.now();
    const cands = [];
    for (const f of byFeed) {
      const dated = f.list.filter((it) => it.date > 0 && it.date <= now + 36e5).sort((a, b) => b.date - a.date);
      const undated = f.list.filter((it) => !(it.date > 0 && it.date <= now + 36e5)).slice(0, 10);
      const selected = [...dated.slice(0, FEED_TAKE), ...undated.slice(0, Math.max(0, FEED_TAKE - Math.min(FEED_TAKE, dated.length)))];
      for (const it of selected) {
        const hasDate = it.date > 0 && it.date <= now + 36e5;
        it._ts = hasDate ? it.date : now;
        cands.push(it);
      }
    }
    cands.sort((a, b) => a._ts - b._ts);
    // Do not fetch every article page here: doing so before deduplication can
    // exhaust the Cron execution window. Missing images are upgraded later by
    // fillMeta() only for items that actually need processing.
    const queued = [];
    let queuedTotal = 0;
    const flushQueue = /* @__PURE__ */ __name(async () => {
      if (!queued.length) return;
      queuedTotal += queued.length;
      bud.n += 2;
      const q = await getQueue(env, p.id);
      const have = new Set(q.map((x) => x.k));
      for (const it of queued) if (!have.has(it.k)) q.push(it);
      queued.length = 0;
      await putQueue(env, p.id, q);
    }, "flushQueue");
    const thr = DEDUP[p.dedup] || 0;
    let enq = 0, dups = 0, aged = 0, stale = 0, sent = 0, warn = "", dirty = false, limited = false;
    const errors = [], publishReports = [];
    for (const item of cands) {
      const k = await itemKey(item);
      const legacyKey = await legacyItemKey(item);
      if (st.it[k] || st.it[legacyKey]) continue;
      day.u.parsedNews++;
      day.u.contentBytes += new TextEncoder().encode(String(item.title || "") + "\\n" + String(item.summary || "") + "\\n" + String(item.full || "")).length;
      item._lk = await linkHash(item.link);
      item._tk = titleTokens(item.title);
      if (item._ts < now - AGE_MAX_MS) {
        st.it[k] = { d: allIds.slice(), f: {}, x: 1 };
        aged++;
        day.x++;
        dirty = true;
        continue;
      }
      if (p.dedup !== "off" && (st.lk.includes(item._lk) || (thr > 0 && findSimilar(item._tk, st.tt, thr, now)))) {
        st.it[k] = { d: allIds.slice(), f: {}, x: 1 };
        dups++;
        day.d++;
        dirty = true;
        continue;
      }
      if (!st.lk.includes(item._lk)) st.lk.push(item._lk);
      if (item._tk.length) st.tt.push({ t: item._tk.slice(0, 12).join(" "), at: now });
      const firstParagraphTokens = titleTokens(String(item.summary || item.full || "").split(/\n\s*\n/)[0] || "");
      if (firstParagraphTokens.length) st.tt.push({ t: firstParagraphTokens.slice(0, 12).join(" "), at: now });
      if (item.man) {
        st.it[k] = { d: allIds.slice(), f: {}, q: 1 };
        queued.push({ k, title: item.title, link: item.link, summary: cut(item.summary, 1200), image: item.image || "", source: item.source || "", sourceLabel: item.sourceLabel || item.siteName || "", sourceUrl: item.sourceUrl || "", sourceKind: "\u0633\u0627\u06CC\u062A / RSS", full: item.fullMode ? cleanBody(item.rawFull || item.full || "").slice(0, 6e3) : "", fm: item.fullMode ? 1 : 0, sl: item.showLink ? 1 : 0, sn: item.siteName || "", fid: item.fid || "", ts: Number(item._ts) || 0, at: now });
        day.q++;
      } else {
        st.it[k] = { d: [], f: {}, o: 1 };
        st.ob.push({ k, title: item.title, link: item.link, summary: cut(item.summary, 1200), image: item.image || "", source: item.source || "", full: item.fullMode ? cleanBody(item.rawFull || item.full || "").slice(0, FULL_MAX) : "", fm: item.fullMode ? 1 : 0, sl: item.showLink ? 1 : 0, sn: item.siteName || "", fid: item.fid || "", scraped: item.scraped ? 1 : 0, ts: item._ts, at: now, d: [], f: {} });
        enq++;
      }
      dirty = true;
    }
    const before = st.ob.length;
    const retained = [];
    for (const oldItem of st.ob) {
      if (oldItem && oldItem.k && (oldItem.at || 0) > now - OUTBOX_TTL_MS) retained.push(oldItem);
      else await purgeOutboxRecord(st, oldItem);
    }
    st.ob = retained;
    while (st.ob.length > OUTBOX_MAX) {
      const oldest = st.ob.shift();
      await purgeOutboxRecord(st, oldest);
    }
    if (before !== st.ob.length) {
      const lost = before - st.ob.length;
      aged += lost;
      day.x += lost;
      dirty = true;
    }
    let waiting = false;
    if (st.ob.length) {
      if (!force && Date.now() - st.la < PUBLISH_GAP_MS) waiting = true;
      else {
        let item = null;
        while (st.ob.length) {
          const c = st.ob[0];
          if (limit && Date.now() - c.ts > STALE_MS) {
            st.ob.shift();
            await purgeOutboxRecord(st, c);
            stale++;
            day.x++;
            dirty = true;
            continue;
          }
          item = c;
          break;
        }
        if (item && limit && usedToday(st) >= limit) {
          limited = true;
          item = null;
        }
        if (item) {
          // A persisted "sending" marker means the Worker may have stopped after
          // the remote API accepted the message but before the success write.
          // Do not resend automatically: classify it as uncertain and require review.
          const staleSending = Object.keys(item.s || {}).filter((id) => !item.d.includes(id));
          if (staleSending.length) {
            item.u = [...new Set([...(item.u || []), ...staleSending])];
            item.f = item.f || {};
            for (const id of staleSending) { item.f[id] = MAX_FAILS; delete item.s[id]; }
            dirty = true;
            await putState(env, p.id, st);
          }
          const todo = platforms.filter((x) => !item.d.includes(x.id) && !item.s?.[x.id] && (item.f[x.id] || 0) < MAX_FAILS);
          if (!todo.length) {
            st.ob.shift();
            const failedIds = platforms.filter((x) => !item.d.includes(x.id) && (item.f[x.id] || 0) >= MAX_FAILS).map((x) => x.id);
            if (failedIds.length || (item.u || []).length) {
              await moveOutboxToDeadLetter(env, p, item, failedIds, "تلاش خودکار به سقف مجاز رسید یا نتیجه ارسال نامشخص ماند.", item.u || [], true);
            }
            dirty = true;
          } else {
            item.fullMode = !!item.fm;
            item.showLink = !!item.sl;
            item.siteName = item.sn || siteLabel(p, item.link);
            const needFull = item.fullMode && String(item.full || "").length < FULL_MIN;
            if (!item.isTelegramSource && (!item.imageQualityChecked || !item.image || item.scraped && !item.summary || needFull)) {
              bud.n += 1;
              await fillMeta(item, needFull);
            }
            const okIds = [], itemErrors = [];
            for (const x of todo) {
              assertLock();
              bud.n += x.id === "rubika" ? 5 : 3;
              day.u.sendAttempts++;
              item.s ||= {};
              item.s[x.id] = { at: Date.now(), attempt: (item.f[x.id] || 0) + 1 };
              dirty = true;
              // Persist intent before the external call. If the Worker is interrupted
              // after delivery, the next run will not blindly send the same post again.
              await putState(env, p.id, st);
              try {
                const w = await x.send(item);
                item.d.push(x.id);
                delete item.s[x.id];
                okIds.push(x.id);
                day.u.sendSuccess++;
                if (w && !warn) warn = `${x.label}: ${w}`;
              } catch (e) {
                delete item.s[x.id];
                if (isAmbiguousDeliveryError(e)) {
                  item.u = [...new Set([...(item.u || []), x.id])];
                  item.f[x.id] = MAX_FAILS;
                } else {
                  item.f[x.id] = (item.f[x.id] || 0) + 1;
                }
                day.e++;
                day.u.sendFailures++;
                const detail = `${x.label}: ${e.message}`;
                errors.push(detail);
                itemErrors.push({ id: x.id, label: x.label, error: String(e?.message || e).slice(0, 350) });
              }
              // Persist the result immediately, not only at the end of the profile run.
              await putState(env, p.id, st);
              assertLock();
            }
            publishReports.push({
              title: String(item.title || "\u062E\u0628\u0631 \u0628\u062F\u0648\u0646 \u0639\u0646\u0648\u0627\u0646").slice(0, 120),
              source: String(item.sourceLabel || item.sn || item.source || "\u0645\u0646\u0628\u0639 \u062E\u0628\u0631\u06CC").slice(0, 80),
              successful: [.../* @__PURE__ */ new Set([...(item.d || []).filter((id) => allIds.includes(id)), ...okIds])].map((id) => LABELS[id] || id),
              failed: itemErrors.map((x) => x.label),
              errors: itemErrors.map((x) => `${x.label}: ${x.error}`)
            });
            st.la = Date.now();
            const left = platforms.filter((x) => !item.d.includes(x.id) && !item.s?.[x.id] && (item.f[x.id] || 0) < MAX_FAILS);
            if (!left.length) {
              st.ob.shift();
              const failedIds = platforms.filter((x) => !item.d.includes(x.id) && (item.f[x.id] || 0) >= MAX_FAILS).map((x) => x.id);
              if (failedIds.length || (item.u || []).length) {
                await moveOutboxToDeadLetter(env, p, item, failedIds, "تلاش خودکار به سقف مجاز رسید یا نتیجه ارسال نامشخص ماند.", item.u || [], true);
              }
            } else {
              delete item._blob;
              item.full = String(item.full || "").slice(0, FULL_MAX);
            }
            if (okIds.length) {
              sent++;
              bumpToday(st);
              day.s++;
              day.h[tehranHour()]++;
              if (item.fid) day.f[item.fid] = (day.f[item.fid] || 0) + 1;
              for (const id of okIds) day.p[id] = (day.p[id] || 0) + 1;
            }
            dirty = true;
          }
        }
      }
    }
    await flushQueue();
    if (queuedTotal || st.np) {
      try {
        await notifyPending(env, p, bud);
        const np = p._left ? 1 : 0;
        if (np !== st.np) {
          st.np = np;
          dirty = true;
        }
      } catch (e) {
        console.error("notify pending:", e?.message || e);
      }
    }
    if (dirty) {
      bud.n += 1;
      await putState(env, p.id, st);
    }
    const parts = [];
    if (sent) parts.push(`${sent} \u062E\u0628\u0631 \u0627\u0631\u0633\u0627\u0644 \u0634\u062F.`);
    if (publishReports.length) {
      parts.push("\u06AF\u0632\u0627\u0631\u0634 \u0645\u0642\u0635\u062F\u0647\u0627: " + publishReports.slice(-5).map(
        (r) => `\xAB${r.title}\xBB \u0627\u0632 ${r.source} \u2014 ${r.successful.length ? "\u2705 " + r.successful.join("\u060C ") : "\u0628\u062F\u0648\u0646 \u0627\u0646\u062A\u0634\u0627\u0631 \u0645\u0648\u0641\u0642"}${r.failed.length ? " | \u274C " + r.failed.join("\u060C ") : ""}`
      ).join(" \u061B "));
    }
    if (enq) parts.push(`${enq} \u062E\u0628\u0631 \u062A\u0627\u0632\u0647 \u0648\u0627\u0631\u062F \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631 \u0634\u062F.`);
    if (baselined && !sent && !enq) parts.push(`\u0622\u0645\u0627\u062F\u0647\u200C\u0633\u0627\u0632\u06CC \u0627\u0648\u0644\u06CC\u0647: ${baselined} \u062E\u0628\u0631 \u0645\u0648\u062C\u0648\u062F \u062B\u0628\u062A \u0634\u062F\u061B \u0627\u0632 \u062E\u0628\u0631 \u0628\u0639\u062F\u06CC \u0627\u0631\u0633\u0627\u0644 \u0634\u0631\u0648\u0639 \u0645\u06CC\u200C\u0634\u0648\u062F.`);
    if (queuedTotal) parts.push(`${queuedTotal} \u062E\u0628\u0631 \u062F\u0631 \u0635\u0641 \u062A\u0627\u06CC\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646 \u0642\u0631\u0627\u0631 \u06AF\u0631\u0641\u062A.`);
    if (dups) parts.push(`${dups} \u062E\u0628\u0631 \u062A\u06A9\u0631\u0627\u0631\u06CC \u0631\u062F \u0634\u062F.`);
    if (aged) parts.push(`${aged} \u062E\u0628\u0631 \u0642\u062F\u06CC\u0645\u06CC \u06CC\u0627 \u0645\u0627\u0632\u0627\u062F\u0650 \u0635\u0641 \u0641\u0642\u0637 \u062B\u0628\u062A \u0634\u062F.`);
    if (stale) parts.push(`${stale} \u062E\u0628\u0631 \u0642\u062F\u06CC\u0645\u06CC (\u0628\u06CC\u0634 \u0627\u0632 \u06F6 \u0633\u0627\u0639\u062A) \u0628\u0647\u200C\u062E\u0627\u0637\u0631 \u0633\u0642\u0641 \u0631\u0648\u0632\u0627\u0646\u0647 \u0631\u062F \u0634\u062F.`);
    if (limit && (limited || sent)) parts.push(`[\u0627\u0645\u0631\u0648\u0632 ${usedToday(st)} \u0627\u0632 ${limit} \u062E\u0628\u0631]`);
    if (limited) parts.push("\u26A0 \u0633\u0642\u0641 \u0631\u0648\u0632\u0627\u0646\u0647 \u067E\u0631 \u0634\u062F\u061B \u062E\u0628\u0631\u0647\u0627\u06CC \u0628\u0639\u062F\u06CC \u0627\u0632 \u0641\u0631\u062F\u0627 (\u06F0\u06F0:\u06F0\u06F0 \u062A\u0647\u0631\u0627\u0646) \u0645\u0646\u062A\u0634\u0631 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F.");
    if (st.ob.length) parts.push(`\u062F\u0631 \u0635\u0641 \u0627\u0646\u062A\u0634\u0627\u0631: ${st.ob.length} \u062E\u0628\u0631 (\u0641\u0627\u0635\u0644\u0647\u200C\u06CC \u0627\u0646\u062A\u0634\u0627\u0631 \u2248 \u06F1 \u062F\u0642\u06CC\u0642\u0647).`);
    if (!parts.length) parts.push("\u062E\u0628\u0631 \u062A\u0627\u0632\u0647\u200C\u0627\u06CC \u0646\u0628\u0648\u062F.");
    if (warn) parts.push(`\u26A0 ${warn}`);
    if (feedErrs.length) parts.push(`\u26A0 ${feedErrs.slice(0, 2).join(" | ")}`);
    if (errors.length) parts.push(`\u062E\u0637\u0627: ${errors.slice(0, 3).join(" | ")}`);
    return done({ ok: !errors.length && !allFailed, message: parts.join(" ").trim(), act: !!(sent || enq || queuedTotal) });
  } catch (e) {
    console.error("Profile run failed:", p.id, e?.message || e);
    return done({ ok: false, message: e.message || "\u062E\u0637\u0627\u06CC \u0646\u0627\u0645\u0634\u062E\u0635" });
  }
}
__name(runProfile, "runProfile");
function loginPage() {
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>\u0648\u0631\u0648\u062F</title>${styles()}</head><body><main class="box login"><h1>\u0648\u0631\u0648\u062F \u0628\u0647 \u067E\u0646\u0644</h1><form id="f"><label>\u0631\u0645\u0632 \u0639\u0628\u0648\u0631</label><input id="p" type="password" autocomplete="current-password" required autofocus><button class="btn" type="submit">\u0648\u0631\u0648\u062F</button><div id="m" class="msg"></div></form></main><script>document.getElementById('f').addEventListener('submit',async function(e){e.preventDefault();var b=e.target.querySelector('button');b.disabled=true;var m=document.getElementById('m');m.textContent='\u062F\u0631 \u062D\u0627\u0644 \u0628\u0631\u0631\u0633\u06CC...';try{var r=await fetch('/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:document.getElementById('p').value})});var d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'\u0648\u0631\u0648\u062F \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0648\u062F');location.href='/admin'}catch(x){m.textContent=x.message;b.disabled=false}});<\/script></body></html>`;
}
__name(loginPage, "loginPage");
function guideHtml() {
  const S = /* @__PURE__ */ __name((title, body) => `<details class="gs"><summary>${title}</summary><div class="gb">${body}</div></details>`, "S");
  return `<details class="card guide"><summary><b>\u{1F4D6} \u0631\u0627\u0647\u0646\u0645\u0627\u06CC \u0627\u062A\u0635\u0627\u0644 \u0647\u0631 \u0628\u062E\u0634 (\u0642\u062F\u0645\u200C\u0628\u0647\u200C\u0642\u062F\u0645)</b></summary>
<small>\u0631\u0648\u06CC \u0647\u0631 \u0639\u0646\u0648\u0627\u0646 \u0628\u0632\u0646 \u062A\u0627 \u0628\u0627\u0632 \u0634\u0648\u062F. \u0628\u0639\u062F \u0627\u0632 \u0648\u0627\u0631\u062F \u06A9\u0631\u062F\u0646 \u0627\u0637\u0644\u0627\u0639\u0627\u062A\u060C \u0647\u0645\u06CC\u0634\u0647 \u0627\u0648\u0644 \xAB\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A\xBB \u0648 \u0628\u0639\u062F \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0631\u0627 \u0628\u0632\u0646 \u062A\u0627 \u0645\u0637\u0645\u0626\u0646 \u0634\u0648\u06CC \u0627\u062A\u0635\u0627\u0644 \u062F\u0631\u0633\u062A \u0627\u0633\u062A.</small>

${S("\u06F0) \u0634\u0631\u0648\u0639 \u06A9\u0627\u0631: \u0633\u0627\u062E\u062A \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0648 \u0627\u0631\u0633\u0627\u0644 \u0627\u0648\u0644\u06CC\u0646 \u062E\u0628\u0631", `<ol>
<li>\u0628\u0627\u0644\u0627\u06CC \u0635\u0641\u062D\u0647 \xAB+ \u062C\u062F\u06CC\u062F\xBB \u0631\u0627 \u0628\u0632\u0646 \u0648 \u06CC\u06A9 \u0646\u0627\u0645 \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0628\u0646\u0648\u06CC\u0633 (\u0645\u062B\u0644\u0627\u064B \u0646\u0627\u0645 \u0633\u0627\u06CC\u062A \u06CC\u0627 \u06A9\u0627\u0646\u0627\u0644).</li>
<li>\u062F\u0631 \xAB\u0645\u0646\u0628\u0639\u200C\u0647\u0627\u06CC \u062E\u0628\u0631\xBB \u0622\u062F\u0631\u0633 RSS \u0633\u0627\u06CC\u062A \u0631\u0627 \u0628\u06AF\u0630\u0627\u0631 (\u0645\u062B\u0644 <code>https://site.ir/rss</code>). \u0627\u06AF\u0631 RSS \u0646\u062F\u0627\u0631\u062F\u060C \u0622\u062F\u0631\u0633 \u0635\u0641\u062D\u0647\u200C\u06CC \u0641\u0647\u0631\u0633\u062A \u062E\u0628\u0631\u0647\u0627 \u0631\u0627 \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u067E\u0627\u06CC\u06CC\u0646\u200C\u062A\u0631\u060C \u06A9\u0627\u0631\u062A \u0647\u0631 \u067E\u06CC\u0627\u0645\u200C\u0631\u0633\u0627\u0646 (\u062A\u0644\u06AF\u0631\u0627\u0645\u060C \u0628\u0644\u0647\u060C \u0627\u06CC\u062A\u0627\u060C \u0631\u0648\u0628\u06CC\u06A9\u0627\u060C \u0648\u0627\u062A\u0633\u0627\u067E\u060C \u0633\u0631\u0648\u0634 \u067E\u0644\u0627\u0633) \u0631\u0627 \u067E\u0631 \u06A9\u0646 \u0648 \u062A\u06CC\u06A9 \u0622\u0646 \u0631\u0627 \u0628\u0632\u0646. \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0686\u0646\u062F \u0645\u0642\u0635\u062F \u0631\u0627 \u0647\u0645\u200C\u0632\u0645\u0627\u0646 \u0631\u0648\u0634\u0646 \u06A9\u0646\u06CC.</li>
<li>\xAB\u0630\u062E\u06CC\u0631\u0647\xBB \u0631\u0627 \u0628\u0632\u0646. \u0628\u0627\u0631 \u0627\u0648\u0644\u060C \u062E\u0628\u0631\u0647\u0627\u06CC \u0645\u0648\u062C\u0648\u062F \u0641\u0642\u0637 \u062B\u0628\u062A \u0645\u06CC\u200C\u0634\u0648\u0646\u062F (\u06A9\u0627\u0646\u0627\u0644 \u067E\u0631 \u0627\u0632 \u062E\u0628\u0631 \u0642\u062F\u06CC\u0645\u06CC \u0646\u0645\u06CC\u200C\u0634\u0648\u062F) \u0648 \u0627\u0632 \u062E\u0628\u0631 \u0628\u0639\u062F\u06CC \u0627\u0631\u0633\u0627\u0644 \u0634\u0631\u0648\u0639 \u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\u0628\u0631\u0627\u06CC \u062A\u0633\u062A \u0641\u0648\u0631\u06CC \xAB\u0627\u0631\u0633\u0627\u0644 \u0647\u0645\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0644\u0627\u0646\xBB \u0631\u0627 \u0628\u0632\u0646. \u0631\u0628\u0627\u062A \u0628\u0647\u200C\u0635\u0648\u0631\u062A \u062E\u0648\u062F\u06A9\u0627\u0631 \u0647\u0631 \u06F1 \u062F\u0642\u06CC\u0642\u0647 RSS \u0631\u0627 \u0686\u06A9 \u0645\u06CC\u200C\u06A9\u0646\u062F (Cron).</li>
</ol>`)}

${S("\u06F1) \u062A\u0644\u06AF\u0631\u0627\u0645", `<ol>
<li>\u062F\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0628\u0647 <code>@BotFather</code> \u067E\u06CC\u0627\u0645 \u0628\u062F\u0647\u060C \u062F\u0633\u062A\u0648\u0631 <code>/newbot</code> \u0631\u0627 \u0628\u0641\u0631\u0633\u062A\u060C \u06CC\u06A9 \u0646\u0627\u0645 \u0648 \u06CC\u06A9 \u0646\u0627\u0645 \u06A9\u0627\u0631\u0628\u0631\u06CC (\u0622\u062E\u0631\u0634 <code>bot</code>) \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646.</li>
<li>BotFather \u06CC\u06A9 \u062A\u0648\u06A9\u0646 \u0645\u06CC\u200C\u062F\u0647\u062F (\u0634\u06A9\u0644 <code>123456789:AAH...</code>). \u0622\u0646 \u0631\u0627 \u062F\u0631 \u06A9\u0627\u062F\u0631 \xAB\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u062A\u0644\u06AF\u0631\u0627\u0645\xBB \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u06A9\u0627\u0646\u0627\u0644\u062A \u0631\u0627 \u0628\u0627\u0632 \u06A9\u0646 \u2190 \u0645\u062F\u06CC\u0631\u0627\u0646 (Administrators) \u2190 \u0627\u0641\u0632\u0648\u062F\u0646 \u0627\u062F\u0645\u06CC\u0646 \u2190 \u0631\u0628\u0627\u062A \u062E\u0648\u062F\u062A \u0631\u0627 \u062C\u0633\u062A\u062C\u0648 \u0648 \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646 \u0648 \u0645\u062C\u0648\u0632 \xAB\u0627\u0631\u0633\u0627\u0644 \u067E\u06CC\u0627\u0645\xBB (Post messages) \u0631\u0627 \u0631\u0648\u0634\u0646 \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u062F\u0631 \u06A9\u0627\u062F\u0631 \xAB\u06A9\u0627\u0646\u0627\u0644 \u062A\u0644\u06AF\u0631\u0627\u0645\xBB \u0646\u0627\u0645 \u06A9\u0627\u0631\u0628\u0631\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0628\u0627 @ \u0628\u0646\u0648\u06CC\u0633 (\u0645\u062B\u0644 <code>@mychannel</code>). \u0628\u0631\u0627\u06CC \u06A9\u0627\u0646\u0627\u0644 \u062E\u0635\u0648\u0635\u06CC\u060C \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u0639\u062F\u062F\u06CC \u0634\u06A9\u0644 <code>-100123456789</code> \u0644\u0627\u0632\u0645 \u0627\u0633\u062A (\u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0628\u0627 \u0631\u0628\u0627\u062A\u200C\u0647\u0627\u06CC\u06CC \u0645\u062B\u0644 @userinfobot \u06CC\u0627 @RawDataBot \u0627\u0632 \u0631\u0648\u06CC \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0641\u0648\u0631\u0648\u0627\u0631\u062F\u0634\u062F\u0647 \u0627\u0632 \u06A9\u0627\u0646\u0627\u0644 \u0628\u06AF\u06CC\u0631\u06CC).</li>
<li>\xAB\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A \u0648 \u0645\u0642\u0635\u062F\xBB \u0631\u0627 \u0628\u0632\u0646\u061B \u0628\u0627\u06CC\u062F \xAB\u0631\u0628\u0627\u062A \u0627\u062F\u0645\u06CC\u0646 \u0627\u0633\u062A \u0648 \u0645\u062C\u0627\u0632 \u0628\u0647 \u0627\u0631\u0633\u0627\u0644 \u2713\xBB \u0628\u0628\u06CC\u0646\u06CC. \u0628\u0639\u062F \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB.</li>
</ol>
<small>\u062E\u0637\u0627\u0647\u0627\u06CC \u0631\u0627\u06CC\u062C: \xABchat not found\xBB \u06CC\u0639\u0646\u06CC \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0627\u0634\u062A\u0628\u0627\u0647 \u0627\u0633\u062A \u06CC\u0627 \u0631\u0628\u0627\u062A \u0639\u0636\u0648 \u06A9\u0627\u0646\u0627\u0644 \u0646\u06CC\u0633\u062A. \xABnot enough rights\xBB \u06CC\u0639\u0646\u06CC \u0631\u0628\u0627\u062A \u0627\u062F\u0645\u06CC\u0646 \u0646\u06CC\u0633\u062A \u06CC\u0627 \u0627\u062C\u0627\u0632\u0647\u200C\u06CC \u0627\u0631\u0633\u0627\u0644 \u0646\u062F\u0627\u0631\u062F.</small>`)}

${S("\u06F2) \u0628\u0644\u0647", `<ol>
<li>\u062F\u0631 \u0628\u0644\u0647 \u0628\u0647 \u0631\u0628\u0627\u062A <code>@botfather</code> \u067E\u06CC\u0627\u0645 \u0628\u062F\u0647 \u0648 \u0628\u0627 \u062F\u0633\u062A\u0648\u0631 <code>/newbot</code> (\u06CC\u0627 \u0645\u0646\u0648\u06CC \u0633\u0627\u062E\u062A \u0631\u0628\u0627\u062A) \u06CC\u06A9 \u0631\u0628\u0627\u062A \u0628\u0633\u0627\u0632. \u062A\u0648\u06A9\u0646 \u0631\u0627 \u062F\u0631\u06CC\u0627\u0641\u062A \u06A9\u0646.</li>
<li>\u062A\u0648\u06A9\u0646 \u0631\u0627 \u062F\u0631 \u06A9\u0627\u062F\u0631 \xAB\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0628\u0644\u0647\xBB \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u0631\u0628\u0627\u062A \u0631\u0627 \u0628\u0647 \u06A9\u0627\u0646\u0627\u0644 \u0628\u0644\u0647\u200C\u0627\u062A \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646 \u0648 \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0646 (\u0628\u0627 \u0627\u062C\u0627\u0632\u0647\u200C\u06CC \u0627\u0631\u0633\u0627\u0644 \u067E\u06CC\u0627\u0645).</li>
<li>\u062F\u0631 \xAB\u06A9\u0627\u0646\u0627\u0644 \u0628\u0644\u0647\xBB \u0646\u0627\u0645 \u06A9\u0627\u0631\u0628\u0631\u06CC \u06A9\u0627\u0646\u0627\u0644 (<code>@mychannel</code>) \u06CC\u0627 \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u0639\u062F\u062F\u06CC \u0622\u0646 \u0631\u0627 \u0628\u0646\u0648\u06CC\u0633.</li>
<li>\xAB\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A \u0648 \u0645\u0642\u0635\u062F\xBB \u0648 \u0628\u0639\u062F \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0631\u0627 \u0628\u0632\u0646.</li>
</ol>
<small>\u062F\u0631 \u0628\u0644\u0647 \u0645\u062A\u0646 \u0628\u062F\u0648\u0646 \u0642\u0627\u0644\u0628\u200C\u0628\u0646\u062F\u06CC (\u0628\u062F\u0648\u0646 \u0628\u0648\u0644\u062F) \u0627\u0631\u0633\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F.</small>`)}

${S("\u06F3) \u0627\u06CC\u062A\u0627 (\u0627\u0632 \u0637\u0631\u06CC\u0642 \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631)", `<ol>
<li>\u0628\u0647 \u0633\u0627\u06CC\u062A <code>eitaayar.ir</code> \u0628\u0631\u0648 \u0648 \u0628\u0627 \u062D\u0633\u0627\u0628 \u0627\u06CC\u062A\u0627\u06CC \u062E\u0648\u062F\u062A \u0648\u0627\u0631\u062F \u0634\u0648/\u062B\u0628\u062A\u200C\u0646\u0627\u0645 \u06A9\u0646.</li>
<li>\u062F\u0631 \u067E\u0646\u0644 \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u06CC\u06A9 \xAB\u0631\u0628\u0627\u062A / \u062A\u0648\u06A9\u0646\xBB \u0628\u0633\u0627\u0632 \u0648 \u06A9\u0627\u0646\u0627\u0644\u062A \u0631\u0627 \u0637\u0628\u0642 \u0631\u0627\u0647\u0646\u0645\u0627\u06CC \u062E\u0648\u062F \u0633\u0627\u06CC\u062A \u0645\u062A\u0635\u0644 \u06A9\u0646 (\u0645\u0639\u0645\u0648\u0644\u0627\u064B \u0628\u0627\u06CC\u062F \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u06CC\u0627 \u0631\u0628\u0627\u062A \u0631\u0627 \u062F\u0631 \u06A9\u0627\u0646\u0627\u0644\u062A \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0646\u06CC \u062A\u0627 \u0627\u062C\u0627\u0632\u0647\u200C\u06CC \u0627\u0631\u0633\u0627\u0644 \u062F\u0627\u0634\u062A\u0647 \u0628\u0627\u0634\u062F).</li>
<li>\u062A\u0648\u06A9\u0646 \u0631\u0627 \u06A9\u067E\u06CC \u06A9\u0646 (\u0634\u06A9\u0644\u0634 \u0645\u062B\u0644 <code>bot12345:xxxxxxxx-xxxx-...</code> \u0627\u0633\u062A) \u0648 \u062F\u0631 \u06A9\u0627\u062F\u0631 \xAB\u062A\u0648\u06A9\u0646 \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631\xBB \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u062F\u0631 \xAB\u06A9\u0627\u0646\u0627\u0644 \u0627\u06CC\u062A\u0627\xBB \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0628\u0646\u0648\u06CC\u0633\u061B \u0646\u0627\u0645 \u06A9\u0627\u0631\u0628\u0631\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0628\u062F\u0648\u0646 @ \u0647\u0645 \u0642\u0628\u0648\u0644 \u0627\u0633\u062A (\u0645\u062B\u0644 <code>mychannel</code>).</li>
<li>\u062A\u06CC\u06A9 \u0627\u06CC\u062A\u0627 \u0631\u0627 \u0628\u0632\u0646\u060C \xAB\u0630\u062E\u06CC\u0631\u0647\xBB \u0648 \u0628\u0639\u062F \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0631\u0627 \u0628\u0632\u0646. \u0627\u06AF\u0631 \u062E\u0637\u0627 \u062F\u0627\u062F\u060C \u0645\u062A\u0646 \u062E\u0637\u0627 \u0631\u0627 \u0628\u062E\u0648\u0627\u0646: \u0645\u0639\u0645\u0648\u0644\u0627\u064B \u06CC\u0639\u0646\u06CC \u062A\u0648\u06A9\u0646 \u06CC\u0627 \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0627\u0634\u062A\u0628\u0627\u0647 \u0627\u0633\u062A \u06CC\u0627 \u06A9\u0627\u0646\u0627\u0644 \u0647\u0646\u0648\u0632 \u0628\u0647 \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u0648\u0635\u0644 \u0646\u0634\u062F\u0647.</li>
</ol>
<small>\u062C\u0632\u0626\u06CC\u0627\u062A \u062F\u0642\u06CC\u0642 \u062B\u0628\u062A\u200C\u0646\u0627\u0645 \u0648 \u0627\u062A\u0635\u0627\u0644 \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u062E\u0648\u062F \u0633\u0627\u06CC\u062A \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u0646\u0634\u0627\u0646 \u0645\u06CC\u200C\u062F\u0647\u062F \u0648 \u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u0639\u0648\u0636 \u0634\u0648\u062F\u061B \u0631\u0628\u0627\u062A \u0641\u0642\u0637 \u0628\u0647 API \u0627\u06CC\u062A\u0627\u06CC\u0627\u0631 \u067E\u06CC\u0627\u0645 \u0645\u06CC\u200C\u0641\u0631\u0633\u062A\u062F. \u0639\u06A9\u0633 \u062E\u0628\u0631 \u0647\u0645 \u0647\u0645\u0631\u0627\u0647 \u067E\u06CC\u0627\u0645 \u0622\u067E\u0644\u0648\u062F \u0645\u06CC\u200C\u0634\u0648\u062F.</small>`)}

${S("\u06F4) \u0631\u0648\u0628\u06CC\u06A9\u0627", `<ol>
<li>\u062F\u0631 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u0628\u0647 \u0631\u0628\u0627\u062A <code>@BotFather</code> (\u0631\u0628\u0627\u062A\u200C\u0633\u0627\u0632 \u0631\u0633\u0645\u06CC \u0631\u0648\u0628\u06CC\u06A9\u0627) \u067E\u06CC\u0627\u0645 \u0628\u062F\u0647 \u0648 \u06CC\u06A9 \u0631\u0628\u0627\u062A \u0628\u0633\u0627\u0632\u061B \u062A\u0648\u06A9\u0646 \u0631\u0627 \u0628\u06AF\u06CC\u0631 \u0648 \u062F\u0631 \xAB\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0631\u0648\u0628\u06CC\u06A9\u0627\xBB \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u0631\u0628\u0627\u062A \u0631\u0627 \u0628\u0647 \u06A9\u0627\u0646\u0627\u0644 \u0631\u0648\u0628\u06CC\u06A9\u0627\u06CC\u06CC\u200C\u0627\u062A \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646 \u0648 \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0646 (\u0628\u0627 \u0627\u062C\u0627\u0632\u0647\u200C\u06CC \u0627\u0631\u0633\u0627\u0644 \u067E\u06CC\u0627\u0645).</li>
<li>\u062F\u0631 \xAB\u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06A9\u0627\u0646\u0627\u0644 \u0631\u0648\u0628\u06CC\u06A9\u0627\xBB \u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u0686\u062A \u06A9\u0627\u0646\u0627\u0644 \u0631\u0627 \u0628\u0646\u0648\u06CC\u0633\u061B \u0627\u06CC\u0646 \u0634\u0646\u0627\u0633\u0647 \u0634\u06A9\u0644 <code>c0AbCdEf...</code> \u062F\u0627\u0631\u062F (\u0646\u0647 \u0646\u0627\u0645 \u06A9\u0627\u0631\u0628\u0631\u06CC). \u0627\u06AF\u0631 \u0622\u0646 \u0631\u0627 \u0646\u0645\u06CC\u200C\u062F\u0627\u0646\u06CC\u060C \u0628\u0639\u062F \u0627\u0632 \u0627\u062F\u0645\u06CC\u0646 \u06A9\u0631\u062F\u0646 \u0631\u0628\u0627\u062A\u060C \u062F\u0631 \u06A9\u0627\u0646\u0627\u0644 \u06CC\u06A9 \u067E\u06CC\u0627\u0645 \u0628\u06AF\u0630\u0627\u0631 \u0648 \u0634\u0646\u0627\u0633\u0647 \u0631\u0627 \u0627\u0632 \u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC\u200C\u0647\u0627\u06CC \u0631\u0628\u0627\u062A (\u0645\u062A\u062F getUpdates \u06CC\u0627 \u0648\u0628\u200C\u0647\u0648\u06A9) \u0628\u062E\u0648\u0627\u0646.</li>
<li>\xAB\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A \u0648 \u0645\u0642\u0635\u062F\xBB \u0631\u0627 \u0628\u0632\u0646\u061B \u0627\u06AF\u0631 \u06A9\u0627\u0646\u0627\u0644 \u067E\u06CC\u062F\u0627 \u0634\u062F\u060C \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB \u0631\u0627 \u0628\u0641\u0631\u0633\u062A. \u0639\u06A9\u0633\u200C\u0647\u0627 \u0647\u0645 \u0622\u067E\u0644\u0648\u062F \u0645\u06CC\u200C\u0634\u0648\u0646\u062F.</li>
</ol>`)}

${S("\u06F5) \u06AF\u0631\u0648\u0647\u200C\u0647\u0627\u06CC \u0648\u0627\u062A\u0633\u0627\u067E (Green API)", `<ol>
<li>\u0648\u0627\u062A\u0633\u0627\u067E \u0628\u0631\u0627\u06CC \u06AF\u0631\u0648\u0647\u200C\u0647\u0627 API \u0631\u0633\u0645\u06CC \u0646\u062F\u0627\u0631\u062F\u061B \u0627\u06CC\u0646\u062C\u0627 \u0627\u0632 \u0633\u0631\u0648\u06CC\u0633 <code>green-api.com</code> \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F. \u062A\u0648\u0635\u06CC\u0647\u200C\u06CC \u062C\u062F\u06CC: \u06CC\u06A9 \u0634\u0645\u0627\u0631\u0647\u200C\u06CC \u062C\u062F\u0627 (\u0646\u0647 \u0634\u0645\u0627\u0631\u0647\u200C\u06CC \u0634\u062E\u0635\u06CC\u200C\u0627\u062A) \u0628\u0631\u0627\u06CC \u0631\u0628\u0627\u062A \u0628\u06AF\u06CC\u0631\u060C \u0686\u0648\u0646 \u0631\u0648\u0634 \u063A\u06CC\u0631\u0631\u0633\u0645\u06CC \u0627\u0633\u062A \u0648 \u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u0634\u0645\u0627\u0631\u0647 \u0645\u062D\u062F\u0648\u062F \u0634\u0648\u062F.</li>
<li>\u062F\u0631 green-api.com \u062B\u0628\u062A\u200C\u0646\u0627\u0645 \u06A9\u0646 \u0648 \u06CC\u06A9 \xABInstance\xBB \u0628\u0633\u0627\u0632 (\u067E\u0644\u0646 Developer \u0631\u0627\u06CC\u06AF\u0627\u0646 \u0627\u0633\u062A \u0648\u0644\u06CC \u0645\u062D\u062F\u0648\u062F\u06CC\u062A \u062F\u0627\u0631\u062F\u061B \u0628\u0631\u0627\u06CC \u0627\u0633\u062A\u0641\u0627\u062F\u0647\u200C\u06CC \u062C\u062F\u06CC \u067E\u0644\u0646 \u067E\u0648\u0644\u06CC \u0644\u0627\u0632\u0645 \u0645\u06CC\u200C\u0634\u0648\u062F).</li>
<li>\u062F\u0631 \u06A9\u0646\u0633\u0648\u0644\u060C \u0631\u0648\u06CC \u0627\u06CC\u0646\u0633\u062A\u0646\u0633 \u0628\u0632\u0646 \u0648 QR \u0631\u0627 \u0646\u0634\u0627\u0646 \u0628\u062F\u0647. \u062F\u0631 \u06AF\u0648\u0634\u06CC: \u0648\u0627\u062A\u0633\u0627\u067E \u2190 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u2190 \u062F\u0633\u062A\u06AF\u0627\u0647\u200C\u0647\u0627\u06CC \u0645\u062A\u0635\u0644 \u2190 \u0627\u062A\u0635\u0627\u0644 \u062F\u0633\u062A\u06AF\u0627\u0647\u060C \u0648 QR \u0631\u0627 \u0627\u0633\u06A9\u0646 \u06A9\u0646. \u0648\u0636\u0639\u06CC\u062A \u0628\u0627\u06CC\u062F \xABauthorized\xBB \u0634\u0648\u062F.</li>
<li>\u062F\u0648 \u0645\u0642\u062F\u0627\u0631 \u0631\u0627 \u0627\u0632 \u06A9\u0646\u0633\u0648\u0644 \u0628\u0631\u062F\u0627\u0631: <b>idInstance</b> (\u0645\u062B\u0644 <code>7105123456</code>) \u0648 <b>apiTokenInstance</b> (\u0631\u0634\u062A\u0647\u200C\u06CC \u0628\u0644\u0646\u062F). \u062F\u0631 \u06A9\u0627\u062F\u0631 \u062A\u0648\u06A9\u0646 \u0648\u0627\u062A\u0633\u0627\u067E \u0628\u0647 \u0627\u06CC\u0646 \u0634\u06A9\u0644 \u0628\u0646\u0648\u06CC\u0633: <code>7105123456:apiToken\u0627\u06CC\u0646\u062C\u0627</code></li>
<li>\u0634\u0645\u0627\u0631\u0647\u200C\u06CC \u0631\u0628\u0627\u062A \u0628\u0627\u06CC\u062F \u0639\u0636\u0648 \u06AF\u0631\u0648\u0647 \u0628\u0627\u0634\u062F (\u0627\u06AF\u0631 \u06AF\u0631\u0648\u0647 \u0641\u0642\u0637 \u0645\u062F\u06CC\u0631\u0627\u0646 \u0631\u0627 \u0645\u062C\u0627\u0632 \u0628\u0647 \u0627\u0631\u0633\u0627\u0644 \u06A9\u0631\u062F\u0647\u060C \u0628\u0627\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646 \u0647\u0645 \u0628\u0627\u0634\u062F).</li>
<li>\u0634\u0646\u0627\u0633\u0647\u200C\u06CC \u06AF\u0631\u0648\u0647 \u0631\u0627 \u067E\u06CC\u062F\u0627 \u06A9\u0646: \u0634\u06A9\u0644 <code>120363012345678901@g.us</code> \u0627\u0633\u062A. \u062F\u0631 \u06A9\u0646\u0633\u0648\u0644 Green API \u0645\u062A\u062F <b>getChats</b> \u06CC\u0627 <b>getContacts</b> \u0631\u0627 \u0627\u062C\u0631\u0627 \u06A9\u0646 \u0648 \u06AF\u0631\u0648\u0647 \u0631\u0627 \u0627\u0632 \u0631\u0648\u06CC \u0646\u0627\u0645\u0634 \u067E\u06CC\u062F\u0627 \u06A9\u0646. \u0622\u0646 \u0631\u0627 \u062F\u0631 \xAB\u06AF\u0631\u0648\u0647 \u0648\u0627\u062A\u0633\u0627\u067E\xBB \u0628\u06AF\u0630\u0627\u0631.</li>
<li>\u0627\u06AF\u0631 \u0622\u062F\u0631\u0633 API \u0627\u06CC\u0646\u0633\u062A\u0646\u0633\u200C\u0627\u062A \u0641\u0631\u0642 \u062F\u0627\u0634\u062A (\u06A9\u0646\u0633\u0648\u0644 <b>apiUrl</b> \u0631\u0627 \u0646\u0634\u0627\u0646 \u0645\u06CC\u200C\u062F\u0647\u062F)\u060C \u0622\u062E\u0631 \u062A\u0648\u06A9\u0646 \u0627\u0636\u0627\u0641\u0647 \u06A9\u0646: <code>id:token|https://7105.api.greenapi.com</code></li>
<li>\xAB\u0628\u0631\u0631\u0633\u06CC \u0631\u0628\u0627\u062A \u0648 \u0627\u062F\u0645\u06CC\u0646\xBB \u0631\u0627 \u0628\u0632\u0646 (\u0648\u0636\u0639\u06CC\u062A \u0627\u06CC\u0646\u0633\u062A\u0646\u0633 \u0648 \u06AF\u0631\u0648\u0647 \u0631\u0627 \u0686\u06A9 \u0645\u06CC\u200C\u06A9\u0646\u062F)\u060C \u0628\u0639\u062F \xAB\u067E\u06CC\u0627\u0645 \u0622\u0632\u0645\u0627\u06CC\u0634\u06CC\xBB. \u067E\u06CC\u0627\u0645\u200C\u0647\u0627 \u0648\u0627\u0631\u062F \u0635\u0641 Green API \u0645\u06CC\u200C\u0634\u0648\u0646\u062F \u0648 \u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u0686\u0646\u062F \u062B\u0627\u0646\u06CC\u0647 \u062F\u06CC\u0631 \u0628\u0631\u0633\u0646\u062F.</li>
</ol>
<small>\u0628\u0631\u0627\u06CC \u06A9\u0645\u200C\u0634\u062F\u0646 \u062E\u0637\u0631 \u0645\u0633\u062F\u0648\u062F \u0634\u062F\u0646: \u0633\u0642\u0641 \u0631\u0648\u0632\u0627\u0646\u0647 \u0631\u0627 \u067E\u0627\u06CC\u06CC\u0646 \u0646\u06AF\u0647 \u062F\u0627\u0631 (\u0645\u062B\u0644\u0627\u064B \u067E\u0644\u0646 \u0628\u0631\u0646\u0632\u06CC)\u060C \u0634\u0645\u0627\u0631\u0647\u200C\u06CC \u062A\u0627\u0632\u0647 \u0631\u0627 \u0627\u0648\u0644 \u0686\u0646\u062F \u0631\u0648\u0632 \u0622\u0631\u0627\u0645 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u06A9\u0646 \u0648 \u0641\u0642\u0637 \u0628\u0647 \u06AF\u0631\u0648\u0647\u200C\u0647\u0627\u06CC\u06CC \u0628\u0641\u0631\u0633\u062A \u06A9\u0647 \u0627\u0639\u0636\u0627\u06CC\u0634 \u0645\u0646\u062A\u0638\u0631 \u062E\u0628\u0631 \u0647\u0633\u062A\u0646\u062F.</small>`)}




${S("۶) سروش‌پلاس", `<ol>
<li>در پیام‌رسان سروش‌پلاس به ربات رسمی ساخت ربات (BotFather) مراجعه کنید و یک ربات جدید بسازید.</li>
<li>توکن اختصاصی ربات را دریافت کنید و در کارت «سروش‌پلاس» در پنل سایت، کادر توکن را پر کنید.</li>
<li>ربات را به کانال مقصد اضافه کنید و دسترسی ادمین و ارسال پیام را به آن بدهید.</li>
<li>شناسه یا نام کاربری کانال را در کادر مقصد وارد کنید؛ برای کانال عمومی معمولاً شناسه‌ای مانند <code>@mychannel</code> استفاده می‌شود.</li>
<li>ابتدا «فقط بررسی اتصال» را بزنید تا اعتبار توکن از طریق <code>getMe</code> بررسی شود؛ سپس «پیام آزمایشی» را اجرا کنید تا دسترسی ارسال در کانال هم عملاً بررسی شود.</li>
</ol>
<small>ارسال از Bot API سروش‌پلاس با نشانی <code>https://api.splus.ir/bot&lt;TOKEN&gt;/METHOD</code> انجام می‌شود. بررسی خودکار عضویت/ادمین بودن در این نسخه انجام نمی‌شود؛ موفقیت پیام آزمایشی معیار نهایی دسترسی ارسال است.</small>`)}

${S("\u06F6) \u0627\u0634\u062A\u0631\u0627\u06A9: \u0645\u062F\u062A \u0648 \u0633\u0642\u0641 \u062E\u0628\u0631 \u062F\u0631 \u0631\u0648\u0632", `<ol>
<li>\u062F\u0631 \u0647\u0645\u0627\u0646 \u0635\u0641\u062D\u0647\u200C\u06CC \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u060C \u06A9\u0627\u0631\u062A \xAB\u0627\u0634\u062A\u0631\u0627\u06A9 \u0648 \u0645\u062D\u062F\u0648\u062F\u06CC\u062A\u200C\u0647\u0627\xBB \u0631\u0627 \u0628\u0627\u0632 \u06A9\u0646.</li>
<li><b>\u0633\u0642\u0641 \u062E\u0628\u0631 \u062F\u0631 \u0631\u0648\u0632:</b> \u06CC\u06A9\u06CC \u0627\u0632 \u0646\u0627\u0645\u062D\u062F\u0648\u062F\u060C \u0628\u0631\u0646\u0632\u06CC\u060C \u0646\u0642\u0631\u0647\u200C\u0627\u06CC\u060C \u0637\u0644\u0627\u06CC\u06CC \u0631\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646\u060C \u06CC\u0627 \xAB\u062F\u0644\u062E\u0648\u0627\u0647\xBB \u0648 \u06CC\u06A9 \u0639\u062F\u062F \u0628\u0646\u0648\u06CC\u0633. \u0647\u0631 \u062E\u0628\u0631 \u06CC\u06A9 \u0648\u0627\u062D\u062F \u0627\u0633\u062A (\u062D\u062A\u06CC \u0627\u06AF\u0631 \u062F\u0631 \u0686\u0646\u062F \u067E\u06CC\u0627\u0645\u200C\u0631\u0633\u0627\u0646 \u0628\u0631\u0648\u062F). \u0628\u0639\u062F \u0627\u0632 \u0631\u0633\u06CC\u062F\u0646 \u0628\u0647 \u0633\u0642\u0641\u060C \u062A\u0627 \u0633\u0627\u0639\u062A \u06F0\u06F0:\u06F0\u06F0 \u062A\u0647\u0631\u0627\u0646 \u0686\u06CC\u0632\u06CC \u0645\u0646\u062A\u0634\u0631 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li><b>\u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9:</b> \u06CC\u06A9\u06CC \u0627\u0632 \u06CC\u06A9\u200C\u0645\u0627\u0647\u0647 \u062A\u0627 \u06CC\u06A9\u200C\u0633\u0627\u0644\u0647 \u0631\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646\u061B \u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u062E\u0648\u062F\u06A9\u0627\u0631 \u0627\u0632 \u0627\u0645\u0631\u0648\u0632 \u067E\u0631 \u0645\u06CC\u200C\u0634\u0648\u062F. \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u062A\u0627\u0631\u06CC\u062E \u0631\u0627 \u062F\u0633\u062A\u06CC \u0647\u0645 \u0639\u0648\u0636 \u06A9\u0646\u06CC \u06CC\u0627 \u062E\u0627\u0644\u06CC \u0628\u06AF\u0630\u0627\u0631\u06CC (\u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627). \u062F\u06A9\u0645\u0647\u200C\u06CC \xAB\u0634\u0631\u0648\u0639 \u0645\u062F\u062A \u0627\u0632 \u0627\u0645\u0631\u0648\u0632\xBB \u062A\u0627\u0631\u06CC\u062E \u0631\u0627 \u062F\u0648\u0628\u0627\u0631\u0647 \u0627\u0632 \u0627\u0645\u0631\u0648\u0632 \u062D\u0633\u0627\u0628 \u0645\u06CC\u200C\u06A9\u0646\u062F.</li>
<li>\u0628\u0631\u0627\u06CC \u062A\u0645\u062F\u06CC\u062F\u060C \u0645\u062F\u062A \u0631\u0627 \u062F\u0648\u0628\u0627\u0631\u0647 \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646 (\u06CC\u0627 \u062A\u0627\u0631\u06CC\u062E \u0631\u0627 \u062C\u0644\u0648 \u0628\u0628\u0631) \u0648 \xAB\u0630\u062E\u06CC\u0631\u0647\xBB \u0628\u0632\u0646.</li>
<li>\u0639\u062F\u062F\u0647\u0627\u06CC \u067E\u0644\u0646\u200C\u0647\u0627 (\u06F5\u060C \u06F1\u06F0\u060C \u06F2\u06F0 \u0648 \u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632 \u0647\u0631 \u0645\u062F\u062A) \u0631\u0627 \u0627\u0632 \u06A9\u0627\u0631\u062A \xAB\u062A\u0646\u0638\u06CC\u0645 \u067E\u0644\u0646\u200C\u0647\u0627\xBB \u067E\u0627\u06CC\u06CC\u0646 \u0635\u0641\u062D\u0647 \u0639\u0648\u0636 \u06A9\u0646\u061B \u0641\u0648\u0631\u06CC \u0628\u0631\u0627\u06CC \u0647\u0645\u0647\u200C\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0647\u0645\u200C\u0633\u0637\u062D \u0627\u0639\u0645\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\u0628\u0639\u062F \u0627\u0632 \u067E\u0627\u06CC\u0627\u0646 \u0645\u0647\u0644\u062A\u060C \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0635\u0644\u0627\u064B RSS \u0646\u0645\u06CC\u200C\u062E\u0648\u0627\u0646\u062F \u0648 \u0686\u06CC\u0632\u06CC \u0645\u0646\u062A\u0634\u0631 \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F\u061B \u0646\u062A\u06CC\u062C\u0647\u200C\u06CC \xAB\u0627\u0634\u062A\u0631\u0627\u06A9 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647\xBB \u0631\u0627 \u062F\u0631 \u0628\u062E\u0634 \u0646\u062A\u06CC\u062C\u0647 \u0645\u06CC\u200C\u0628\u06CC\u0646\u06CC.</li>
</ol>`)}

${S("\u06F7) \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0647\u0631 \u0645\u0634\u062A\u0631\u06CC", `<ol>
<li>\u0628\u0631\u0627\u06CC \u0647\u0631 \u0645\u0634\u062A\u0631\u06CC \u06CC\u06A9 \u0631\u0628\u0627\u062A \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 \u0628\u0627 BotFather \u0628\u0633\u0627\u0632 \u0648 \u062A\u0648\u06A9\u0646 \u0622\u0646 \u0631\u0627 \u062F\u0631 \u0641\u06CC\u0644\u062F \xAB\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0627\u06CC\u0646 \u0645\u0634\u062A\u0631\u06CC\xBB \u0647\u0645\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0648\u0627\u0631\u062F \u06A9\u0646. \u0627\u06CC\u0646 \u062A\u0648\u06A9\u0646 \u0628\u0627 \u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0627\u0646\u062A\u0634\u0627\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0645\u062A\u0641\u0627\u0648\u062A \u0627\u0633\u062A.</li>
<li>\u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0631\u0627 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646 \u0648 \xAB\u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0648\u0628\u200C\u0647\u0648\u06A9\xBB \u0631\u0627 \u0628\u0632\u0646.</li>
<li>\u0644\u06CC\u0646\u06A9 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0631\u0627 \u06A9\u0647 \u067E\u0646\u0644 \u0646\u0645\u0627\u06CC\u0634 \u0645\u06CC\u200C\u062F\u0647\u062F \u0641\u0642\u0637 \u0628\u0631\u0627\u06CC \u0647\u0645\u0627\u0646 \u0645\u0634\u062A\u0631\u06CC \u0628\u0641\u0631\u0633\u062A. \u0645\u0634\u062A\u0631\u06CC \u0628\u0627 \u0628\u0627\u0632\u06A9\u0631\u062F\u0646 \u0644\u06CC\u0646\u06A9\u060C \u0631\u0628\u0627\u062A \u062E\u0648\u062F\u0634 \u0631\u0627 \u0641\u0639\u0627\u0644 \u0645\u06CC\u200C\u06A9\u0646\u062F.</li>
<li>\u0627\u0648\u0644\u06CC\u0646 \u062D\u0633\u0627\u0628\u06CC \u06A9\u0647 \u0644\u06CC\u0646\u06A9 \u0645\u0639\u062A\u0628\u0631 \u0631\u0627 \u0628\u0627\u0632 \u06A9\u0646\u062F \u0628\u0647 \u0631\u0628\u0627\u062A \u0645\u062A\u0635\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u0628\u0639\u062F \u0627\u0632 \u0622\u0646 \u0641\u0642\u0637 \u0647\u0645\u0627\u0646 \u062D\u0633\u0627\u0628 \u0628\u0647 \u0627\u0645\u06A9\u0627\u0646\u0627\u062A \u0647\u0645\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u0633\u062A\u0631\u0633\u06CC \u062F\u0627\u0631\u062F. \u0645\u062F\u06CC\u0631 \u06A9\u0644 \u0627\u0632 \u067E\u0646\u0644 \u0645\u0631\u06A9\u0632\u06CC \u0645\u062F\u06CC\u0631\u06CC\u062A \u0645\u06CC\u200C\u06A9\u0646\u062F \u0648 \u0644\u0627\u0632\u0645 \u0646\u06CC\u0633\u062A \u0631\u0628\u0627\u062A \u0645\u0634\u062A\u0631\u06CC \u0631\u0627 \u0627\u0633\u062A\u0627\u0631\u062A \u06A9\u0646\u062F.</li>
</ol>`)}
${S("\u06F1\u06F0) \u0645\u0635\u0631\u0641 \u0645\u0646\u0627\u0628\u0639 \u0648 \u0639\u0645\u0644\u06A9\u0631\u062F \u0633\u0627\u0645\u0627\u0646\u0647 (\u0627\u062E\u062A\u06CC\u0627\u0631\u06CC)", `<ol>
<li>\u06CC\u06A9 API Token \u0628\u0627 \u0645\u062C\u0648\u0632 <b>Account Analytics: Read</b> \u0628\u0633\u0627\u0632\u061B \u0633\u067E\u0633 \u0634\u0646\u0627\u0633\u0647 \u062D\u0633\u0627\u0628 \u0631\u0627 \u062F\u0631 <code>CF_ACCOUNT_ID</code> \u0648 \u062A\u0648\u06A9\u0646 \u0631\u0627 \u0628\u0647\u200C\u0635\u0648\u0631\u062A Secret \u062F\u0631 <code>CF_API_TOKEN</code> \u062F\u0631 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A Worker \u062B\u0628\u062A \u06A9\u0646.</li>
<li>\u06A9\u0627\u0631\u062A \xAB\u0645\u0635\u0631\u0641 \u06A9\u0644 Cloudflare \u0627\u0645\u0631\u0648\u0632\xBB \u062A\u0639\u062F\u0627\u062F \u0648\u0627\u0642\u0639\u06CC \u0639\u0645\u0644\u06CC\u0627\u062A KV \u062E\u0648\u0627\u0646\u062F\u0646\u060C \u0646\u0648\u0634\u062A\u0646\u060C \u062D\u0630\u0641 \u0648 \u0641\u0647\u0631\u0633\u062A\u200C\u06A9\u0631\u062F\u0646 \u0631\u0627 \u0627\u0632 Analytics \u0631\u0633\u0645\u06CC Cloudflare \u0646\u0645\u0627\u06CC\u0634 \u0645\u06CC\u200C\u062F\u0647\u062F\u061B \u0647\u0645\u0686\u0646\u06CC\u0646 \u0641\u0636\u0627\u06CC \u0630\u062E\u06CC\u0631\u0647\u200C\u0634\u062F\u0647 \u0648 \u062A\u0639\u062F\u0627\u062F \u06A9\u0644\u06CC\u062F\u0647\u0627 \u0631\u0627 \u0646\u0634\u0627\u0646 \u0645\u06CC\u200C\u062F\u0647\u062F. \u0622\u0645\u0627\u0631 KV \u062F\u0631 \u0633\u0637\u062D \u06A9\u0644 \u062D\u0633\u0627\u0628 \u0627\u0633\u062A \u0648 \u0645\u0645\u06A9\u0646 \u0627\u0633\u062A \u06A9\u0645\u06CC \u062A\u0623\u062E\u06CC\u0631 \u062F\u0627\u0634\u062A\u0647 \u0628\u0627\u0634\u062F.</li>
</ol>`)}

${S("\u06F9) \u067E\u0627\u06A9\u200C\u0633\u0627\u0632\u06CC \u062E\u0648\u062F\u06A9\u0627\u0631 \u0648 \u0622\u0645\u0627\u0631 \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644", `<ol>
<li>\u0645\u062A\u0646 \u062E\u0628\u0631 \u0648 \u0627\u0637\u0644\u0627\u0639\u0627\u062A \u0631\u0633\u0627\u0646\u0647 \u0641\u0642\u0637 \u062A\u0627 \u0632\u0645\u0627\u0646 \u062A\u06A9\u0645\u06CC\u0644 \u0627\u0646\u062A\u0634\u0627\u0631 \u062F\u0631 \u0635\u0641 \u0645\u0648\u0642\u062A KV \u0646\u06AF\u0647\u062F\u0627\u0631\u06CC \u0645\u06CC\u200C\u0634\u0648\u062F. \u067E\u0633 \u0627\u0632 \u0645\u0648\u0641\u0642\u06CC\u062A \u0647\u0645\u0647 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647\u060C \u0645\u062D\u062A\u0648\u0627\u06CC \u0635\u0641 \u0648 \u0646\u0633\u062E\u0647 \u067E\u0634\u062A\u06CC\u0628\u0627\u0646 \u0622\u0646 \u062D\u0630\u0641 \u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\u0627\u06AF\u0631 \u06CC\u06A9\u06CC \u0627\u0632 \u0645\u0642\u0635\u062F\u0647\u0627 \u062E\u0637\u0627 \u0628\u062F\u0647\u062F\u060C \u0641\u0642\u0637 \u062E\u0628\u0631 \u0648 \u0645\u0642\u0635\u062F\u0647\u0627\u06CC \u0646\u0627\u0645\u0648\u0641\u0642 \u0628\u0631\u0627\u06CC \u062A\u0644\u0627\u0634 \u0645\u062C\u062F\u062F \u0628\u0627\u0642\u06CC \u0645\u06CC\u200C\u0645\u0627\u0646\u0646\u062F\u061B \u062E\u0628\u0631\u0647\u0627\u06CC \u062A\u0627\u06CC\u06CC\u062F\u0646\u0634\u062F\u0647 \u062D\u062F\u0627\u06A9\u062B\u0631 \u067E\u0633 \u0627\u0632 \u06F2\u06F4 \u0633\u0627\u0639\u062A \u067E\u0627\u06A9 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F. \u067E\u06CC\u0634\u200C\u0646\u0648\u06CC\u0633 \u062E\u0628\u0631 \u062F\u0633\u062A\u06CC \u0646\u06CC\u0632 \u067E\u0633 \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u062D\u0630\u0641 \u0648 \u062F\u0631 \u0635\u0648\u0631\u062A \u0631\u0647\u0627 \u0634\u062F\u0646 \u067E\u0633 \u0627\u0632 \u06F2 \u0633\u0627\u0639\u062A \u0645\u0646\u0642\u0636\u06CC \u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\u0628\u0631\u0627\u06CC \u062C\u0644\u0648\u06AF\u06CC\u0631\u06CC \u0627\u0632 \u0627\u0646\u062A\u0634\u0627\u0631 \u062A\u06A9\u0631\u0627\u0631\u06CC\u060C \u0641\u0642\u0637 \u0634\u0646\u0627\u0633\u0647/\u0627\u062B\u0631 \u0627\u0646\u06AF\u0634\u062A \u0648 \u06AF\u0632\u0627\u0631\u0634 \u06A9\u0648\u062A\u0627\u0647 \u0627\u0646\u062A\u0634\u0627\u0631 \u0628\u0627\u0642\u06CC \u0645\u06CC\u200C\u0645\u0627\u0646\u062F\u061B \u0641\u0627\u06CC\u0644 \u0631\u0633\u0627\u0646\u0647\u200C\u0627\u06CC \u062F\u0627\u0626\u0645\u06CC \u062F\u0631 R2 \u0630\u062E\u06CC\u0631\u0647 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\u0622\u0645\u0627\u0631 \u0639\u0645\u0644\u06CC\u0627\u062A\u06CC \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u0631 \u06A9\u0627\u0631\u062A \xAB\u0622\u0645\u0627\u0631 \u0648 \u06AF\u0632\u0627\u0631\u0634 \u0627\u0646\u062A\u0634\u0627\u0631\xBB \u0647\u0645\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u06CC\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F. \u0645\u0635\u0631\u0641 \u0631\u0633\u0645\u06CC CPU \u0648 \u062F\u0631\u062E\u0648\u0627\u0633\u062A Worker \u0647\u0645\u0686\u0646\u0627\u0646 \u062F\u0631 \u0633\u0637\u062D \u06A9\u0644 Worker \u0627\u0633\u062A \u0648 Cloudflare \u0622\u0646 \u0631\u0627 \u0628\u0647 \u062A\u0641\u06A9\u06CC\u06A9 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0631\u0627\u0626\u0647 \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F.</li>
</ol>`)}
${S("\u0639\u06CC\u0628\u200C\u06CC\u0627\u0628\u06CC \u0633\u0631\u06CC\u0639", `<ul>
<li>\u062F\u0631 \u0628\u062E\u0634 \xAB\u0646\u062A\u06CC\u062C\u0647\xBB \u0632\u06CC\u0631 \u062F\u06A9\u0645\u0647\u200C\u0647\u0627 \u0622\u062E\u0631\u06CC\u0646 \u0648\u0636\u0639\u06CC\u062A \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u0648\u0634\u062A\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u062E\u0637\u0627 \u0647\u0645\u0627\u0646\u200C\u062C\u0627 \u062F\u06CC\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F.</li>
<li>\xAB\u062E\u0628\u0631 \u062A\u0627\u0632\u0647\u200C\u0627\u06CC \u0646\u0628\u0648\u062F\xBB \u06CC\u0639\u0646\u06CC \u0647\u0645\u0647\u200C\u06CC \u062E\u0628\u0631\u0647\u0627 \u0642\u0628\u0644\u0627\u064B \u062F\u06CC\u062F\u0647 \u06CC\u0627 \u062A\u06A9\u0631\u0627\u0631\u06CC \u0628\u0648\u062F\u0647\u200C\u0627\u0646\u062F.</li>
<li>\xAB\u0633\u0642\u0641 \u0631\u0648\u0632\u0627\u0646\u0647 \u067E\u0631 \u0634\u062F\xBB \u06CC\u0627 \xAB\u0627\u0634\u062A\u0631\u0627\u06A9 \u0645\u0646\u0642\u0636\u06CC \u0634\u062F\u0647\xBB \u06CC\u0639\u0646\u06CC \u0645\u062D\u062F\u0648\u062F\u06CC\u062A \u0627\u0634\u062A\u0631\u0627\u06A9 \u0641\u0639\u0627\u0644 \u0634\u062F\u0647\u061B \u0627\u0632 \u06A9\u0627\u0631\u062A \u0627\u0634\u062A\u0631\u0627\u06A9 \u062A\u063A\u06CC\u06CC\u0631\u0634 \u0628\u062F\u0647.</li>
<li>\u0622\u062F\u0631\u0633 <code>/health</code> \u0648\u0636\u0639\u06CC\u062A \u06A9\u0644\u06CC \u0633\u0627\u0645\u0627\u0646\u0647 \u0631\u0627 \u0646\u0634\u0627\u0646 \u0645\u06CC\u200C\u062F\u0647\u062F.</li>
</ul>`)}
</details>`;
}
__name(guideHtml, "guideHtml");
function adminPage() {
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>\u067E\u0646\u0644 \u0631\u0628\u0627\u062A \u062E\u0628\u0631</title>${styles()}</head><body><main class="box"><header class="topbar"><a href="/admin/users" class="sec sm">مدیریت کاربران</a><div class="topbar-title"><h1>ربات انتشار خبر چندپلتفرمی</h1><small>مدیریت منابع، کانال‌ها و گزارش‌ها</small></div><button id="out" class="ghost">خروج از پنل</button></header><section class="overview-card" id="overview"><div class="overview-head"><div><b>\u0646\u0645\u0627\u06CC \u06A9\u0644\u06CC \u0639\u0645\u0644\u06A9\u0631\u062F \u0631\u0628\u0627\u062A</b><small id="overview-updated">\u0622\u0645\u0627\u0631 \u0627\u0645\u0631\u0648\u0632 \u0628\u0647 \u0648\u0642\u062A \u062A\u0647\u0631\u0627\u0646</small></div><button type="button" id="overview-refresh" class="sec sm">\u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC</button></div><div id="overview-body" class="overview-body"><div class="overview-loading">\u062F\u0631 \u062D\u0627\u0644 \u062C\u0645\u0639\u200C\u0622\u0648\u0631\u06CC \u0622\u0645\u0627\u0631\u2026</div></div></section>
<div class="admin-layout"><div class="admin-content">
${guideHtml()}
<label id="group-profile-start">\u067E\u0631\u0648\u0641\u0627\u06CC\u0644</label>
<div class="row" style="margin-top:0"><select id="pick"></select><button id="new" type="button" class="sec">+ \u062C\u062F\u06CC\u062F</button><button id="del" type="button" class="ghost">\u062D\u0630\u0641</button></div>
<div class="identity-grid"><div class="compact-field"><label for="pname">\u0646\u0627\u0645 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644</label><input id="pname" placeholder="\u0645\u062B\u0644\u0627\u064B \u0627\u06CC\u0633\u0646\u0627 \u062E\u0648\u0632\u0633\u062A\u0627\u0646"></div>
<div class="compact-field"><label for="owner">\u0635\u0627\u062D\u0628 / \u0627\u062F\u0645\u06CC\u0646 (\u0627\u062E\u062A\u06CC\u0627\u0631\u06CC)</label><input id="owner" placeholder="\u0646\u0627\u0645 \u0635\u0627\u062D\u0628 \u0631\u0628\u0627\u062A \u06CC\u0627 \u06A9\u0627\u0646\u0627\u0644"><small>\u0641\u0642\u0637 \u0628\u0631\u0627\u06CC \u0634\u0646\u0627\u0633\u0627\u06CC\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0633\u062A.</small></div>
<div class="compact-field" style="grid-column:1/-1"><label for="controlBotToken">\u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0627\u06CC\u0646 \u0645\u0634\u062A\u0631\u06CC</label><input id="controlBotToken" type="password" dir="ltr" autocomplete="off" placeholder="\u062A\u0648\u06A9\u0646 \u062C\u062F\u0627\u06AF\u0627\u0646\u0647 BotFather \u0628\u0631\u0627\u06CC \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644"><small>\u0627\u06CC\u0646 \u062A\u0648\u06A9\u0646 \u0628\u0627 \u062A\u0648\u06A9\u0646 \u0631\u0628\u0627\u062A \u0645\u0642\u0635\u062F \u0627\u0646\u062A\u0634\u0627\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0641\u0631\u0642 \u062F\u0627\u0631\u062F. \u0645\u0634\u062A\u0631\u06CC \u062E\u0648\u062F\u0634 \u0631\u0628\u0627\u062A \u0631\u0627 \u0641\u0639\u0627\u0644 \u0645\u06CC\u200C\u06A9\u0646\u062F\u061B \u062A\u0648\u06A9\u0646 \u0628\u0647\u200C\u0635\u0648\u0631\u062A \u0631\u0645\u0632\u0646\u06AF\u0627\u0631\u06CC\u200C\u0634\u062F\u0647 \u0630\u062E\u06CC\u0631\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u062F\u0648\u0628\u0627\u0631\u0647 \u0646\u0645\u0627\u06CC\u0634 \u062F\u0627\u062F\u0647 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.</small></div><div class="compact-field" style="grid-column:1/-1"><label for="controlUsers">شناسه عددی مدیران همکار تلگرام (حداکثر ۲ نفر)</label><textarea id="controlUsers" rows="2" dir="ltr" placeholder="123456789\n987654321"></textarea><small>شناسه عددی هر مدیر را در یک خط وارد کن. مالک اصلی به‌صورت جداگانه دسترسی دارد؛ این مدیران فقط به همین پروفایل دسترسی خواهند داشت. برای پیدا کردن شناسه می‌توانند به ربات @userinfobot پیام بدهند.</small></div></div>
<label class="tg" style="margin-top:12px"><input type="checkbox" id="penabled"> \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0641\u0639\u0627\u0644 \u0628\u0627\u0634\u062F</label>
<div class="card" id="subcard"><div class="ch"><b>\u0627\u0634\u062A\u0631\u0627\u06A9 \u0648 \u0645\u062D\u062F\u0648\u062F\u06CC\u062A\u200C\u0647\u0627</b><button type="button" id="s_renew" class="sec sm">\u0634\u0631\u0648\u0639 \u0645\u062F\u062A \u0627\u0632 \u0627\u0645\u0631\u0648\u0632</button></div>
<label>\u0633\u0642\u0641 \u062E\u0628\u0631 \u0645\u062C\u0627\u0632 \u062F\u0631 \u0631\u0648\u0632 (\u0647\u0631 \u062E\u0628\u0631\u060C \u062D\u062A\u06CC \u062F\u0631 \u0686\u0646\u062F \u067E\u0644\u062A\u0641\u0631\u0645\u060C \u06CC\u06A9 \u0648\u0627\u062D\u062F)</label>
<select id="s_tier"><option value="none">\u0646\u0627\u0645\u062D\u062F\u0648\u062F</option><option value="bronze">\u0628\u0631\u0646\u0632\u06CC</option><option value="silver">\u0646\u0642\u0631\u0647\u200C\u0627\u06CC</option><option value="gold">\u0637\u0644\u0627\u06CC\u06CC</option><option value="custom">\u062F\u0644\u062E\u0648\u0627\u0647 (\u0639\u062F\u062F \u062F\u0633\u062A\u06CC)</option></select>
<input id="s_daily" type="number" min="1" placeholder="\u062A\u0639\u062F\u0627\u062F \u062E\u0628\u0631 \u062F\u0631 \u0631\u0648\u0632" style="display:none;margin-top:6px">
<small id="s_tierhint"></small>
<label>\u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9 (\u0645\u062D\u062F\u0648\u062F\u06CC\u062A \u0632\u0645\u0627\u0646 \u0627\u0633\u062A\u0641\u0627\u062F\u0647 \u0627\u0632 \u0631\u0628\u0627\u062A)</label>
<select id="s_dur"><option value="none">\u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627</option><option value="m1">\u06CC\u06A9\u200C\u0645\u0627\u0647\u0647</option><option value="m3">\u0633\u0647\u200C\u0645\u0627\u0647\u0647</option><option value="m6">\u0634\u0634\u200C\u0645\u0627\u0647\u0647</option><option value="y1">\u06CC\u06A9\u200C\u0633\u0627\u0644\u0647</option><option value="custom">\u062F\u0644\u062E\u0648\u0627\u0647 (\u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632)</option></select>
<input id="s_days" type="number" min="1" placeholder="\u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632" style="display:none;margin-top:6px">
<label>\u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u0627\u0634\u062A\u0631\u0627\u06A9 (\u0634\u0645\u0633\u06CC\u061B \u0628\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u0645\u062F\u062A \u062E\u0648\u062F\u06A9\u0627\u0631 \u067E\u0631 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u062E\u0627\u0644\u06CC = \u0628\u062F\u0648\u0646 \u0627\u0646\u0642\u0636\u0627)</label>
<input id="s_exp" type="text" inputmode="numeric" dir="ltr" placeholder="\u06F1\u06F4\u06F0\u06F5/\u06F0\u06F8/\u06F1\u06F3" autocomplete="off">
<small>\u067E\u0627\u06CC\u0627\u0646 \u0627\u0634\u062A\u0631\u0627\u06A9 \u0633\u0627\u0639\u062A \u06F2\u06F3:\u06F5\u06F9 \u0628\u0647 \u0648\u0642\u062A \u062A\u0647\u0631\u0627\u0646 \u0647\u0645\u0627\u0646 \u0631\u0648\u0632 \u0627\u0633\u062A. \u0628\u0639\u062F \u0627\u0632 \u0622\u0646\u060C \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u06CC\u06AF\u0631 \u0647\u06CC\u0686 \u062E\u0628\u0631\u06CC \u0631\u0627 \u0686\u06A9 \u06CC\u0627 \u0645\u0646\u062A\u0634\u0631 \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F. \u0628\u0627 \u062A\u0645\u062F\u06CC\u062F\u060C \u062E\u0628\u0631\u0647\u0627\u06CC \u0632\u0645\u0627\u0646 \u0627\u0646\u0642\u0636\u0627 \u0627\u0631\u0633\u0627\u0644 \u0646\u0645\u06CC\u200C\u0634\u0648\u0646\u062F.</small>
<div class="info" style="margin-top:8px">\u0648\u0636\u0639\u06CC\u062A: <b id="s_status">\u2014</b></div></div>
<label id="group-sources-start">\u0645\u0646\u0628\u0639\u200C\u0647\u0627\u06CC \u062E\u0628\u0631: \u0622\u062F\u0631\u0633 RSS \u06CC\u0627 \u0622\u062F\u0631\u0633 \u0635\u0641\u062D\u0647\u200C\u06CC \u062E\u0628\u0631\u06CC\u060C \u0648 \u0631\u0648\u0634 \u0627\u0646\u062A\u0634\u0627\u0631 \u0647\u0631 \u06A9\u062F\u0627\u0645 (\u062D\u062F\u0627\u06A9\u062B\u0631 ${MAX_FEEDS} \u0645\u0646\u0628\u0639)</label>
<div id="feedlist"></div>
<button id="addfeed" type="button" class="sec sm" style="margin-top:8px">+ \u0627\u0641\u0632\u0648\u062F\u0646 RSS</button>
<small>\u0627\u06AF\u0631 \u0633\u0627\u06CC\u062A RSS \u0646\u062F\u0627\u0631\u062F\u060C \u0622\u062F\u0631\u0633 \u0635\u0641\u062D\u0647\u200C\u06CC \u0641\u0647\u0631\u0633\u062A \u062E\u0628\u0631\u0647\u0627 (\u0645\u062B\u0644 \u0635\u0641\u062D\u0647\u200C\u06CC \u06CC\u06A9 \u0634\u0647\u0631 \u06CC\u0627 \u06CC\u06A9 \u062F\u0633\u062A\u0647) \u0631\u0627 \u0628\u06AF\u0630\u0627\u0631\u061B \u0646\u0648\u0639 \u0645\u0646\u0628\u0639 \u062E\u0648\u062F\u06A9\u0627\u0631 \u062A\u0634\u062E\u06CC\u0635 \u062F\u0627\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u062E\u0628\u0631\u0647\u0627 \u0627\u0632 \u062E\u0648\u062F \u0635\u0641\u062D\u0647 \u0627\u0633\u062A\u062E\u0631\u0627\u062C \u0645\u06CC\u200C\u0634\u0648\u0646\u062F. \u0628\u0631\u0627\u06CC \u0647\u0631 \u0645\u0646\u0628\u0639 \u062C\u062F\u0627 \u062A\u0639\u06CC\u06CC\u0646 \u06A9\u0646 \u0644\u06CC\u0646\u06A9 \xAB\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ...\xBB \u0632\u06CC\u0631 \u067E\u0633\u062A \u0628\u0627\u0634\u062F \u06CC\u0627 \u0646\u0647 (\u0648 \u0646\u0627\u0645 \u0633\u0627\u06CC\u062A\u0634)\u060C \u0648 \xAB\u062E\u0644\u0627\u0635\u0647\xBB \u0645\u0646\u062A\u0634\u0631 \u0634\u0648\u062F \u06CC\u0627 \xAB\u06A9\u0627\u0645\u0644\xBB (\u0645\u062A\u0646 \u06A9\u0627\u0645\u0644 \u062E\u0628\u0631 \u062A\u0627 ${FULL_MAX} \u0646\u0648\u06CC\u0633\u0647\u061B \u0627\u06AF\u0631 \u067E\u06CC\u062F\u0627 \u0646\u0634\u0648\u062F \u0647\u0645\u0627\u0646 \u062E\u0644\u0627\u0635\u0647 \u0641\u0631\u0633\u062A\u0627\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F). \u0628\u0631\u0627\u06CC \u0647\u0631 \u0633\u0627\u06CC\u062A \u062C\u062F\u0627 \u062A\u0639\u06CC\u06CC\u0646 \u06A9\u0646 \xAB\u062E\u0648\u062F\u06A9\u0627\u0631\xBB \u0645\u0646\u062A\u0634\u0631 \u0634\u0648\u062F\u060C \xAB\u0628\u0627 \u062A\u0627\u06CC\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646\xBB \u06CC\u0627 \xAB\u0645\u062A\u0648\u0642\u0641\xBB (\u0627\u0635\u0644\u0627\u064B \u062E\u0648\u0627\u0646\u062F\u0647 \u0646\u0634\u0648\u062F). \u062E\u0628\u0631\u0647\u0627\u06CC \u0633\u0627\u06CC\u062A\u200C\u0647\u0627\u06CC \u062A\u0627\u06CC\u06CC\u062F\u06CC \u0641\u0642\u0637 \u062F\u0627\u062E\u0644 \xAB\u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u062F\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645\xBB (\u0628\u0627 \u062F\u06A9\u0645\u0647\u200C\u06CC \u0627\u0646\u062A\u0634\u0627\u0631/\u0631\u062F) \u0645\u06CC\u200C\u0622\u06CC\u0646\u062F \u0648 \u062E\u0628\u0631 \u062A\u0627\u06CC\u06CC\u062F\u0646\u0634\u062F\u0647 \u0628\u0639\u062F \u0627\u0632 \u06F2\u06F4 \u0633\u0627\u0639\u062A \u062D\u0630\u0641 \u0645\u06CC\u200C\u0634\u0648\u062F. \u0647\u0645\u06CC\u0646 \u0633\u0647 \u062D\u0627\u0644\u062A \u0631\u0627 \u0627\u0632 \xAB\u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u062F\u0631 \u062A\u0644\u06AF\u0631\u0627\u0645\xBB (\u06A9\u0627\u0631\u062A \u067E\u0627\u06CC\u06CC\u0646 \u0635\u0641\u062D\u0647) \u0647\u0645 \u0645\u06CC\u200C\u0634\u0648\u062F \u0639\u0648\u0636 \u06A9\u0631\u062F.</small>
<div class="card source-manager" style="display:block"><div class="ch"><b>\u{1F4E1} \u0645\u062F\u06CC\u0631\u06CC\u062A \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627 \u0648 \u06AF\u0631\u0648\u0647\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627</b><span class="pill">\u06F5 \u067E\u0644\u062A\u0641\u0631\u0645</span></div>
<label>\u062A\u0644\u06AF\u0631\u0627\u0645 \u2014 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0639\u0645\u0648\u0645\u06CC (\u0647\u0631 \u062E\u0637 \u06CC\u06A9 @username \u06CC\u0627 \u0644\u06CC\u0646\u06A9 t.me)</label><textarea id="sourceChannels" rows="3" dir="ltr" placeholder="@source_channel
https://t.me/s/another_channel"></textarea><small>\u06A9\u0627\u0646\u0627\u0644 \u0639\u0645\u0648\u0645\u06CC \u0628\u062F\u0648\u0646 \u0646\u06CC\u0627\u0632 \u0628\u0647 \u0627\u062F\u0645\u06CC\u0646\u200C\u06A9\u0631\u062F\u0646 \u0631\u0628\u0627\u062A \u0627\u0632 \u067E\u06CC\u0634\u200C\u0646\u0645\u0627\u06CC\u0634 t.me/s \u0628\u0631\u0631\u0633\u06CC \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u0628\u0631\u0627\u06CC \u06A9\u0627\u0646\u0627\u0644 \u062E\u0635\u0648\u0635\u06CC\u060C \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0628\u0627\u06CC\u062F \u0627\u062F\u0645\u06CC\u0646 \u0628\u0627\u0634\u062F \u0648 \u0648\u0628\u200C\u0647\u0648\u06A9 \u0622\u0646 \u0628\u0627 \u062F\u06A9\u0645\u0647 \xAB\u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC\xBB \u0631\u0627\u0647\u200C\u0627\u0646\u062F\u0627\u0632\u06CC \u0634\u062F\u0647 \u0628\u0627\u0634\u062F.</small>
<div class="source-grid">
<div><label>\u0628\u0644\u0647 \u2014 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627</label><textarea id="sourceBale" rows="2" dir="ltr" placeholder="@channel_bale \u06CC\u0627 \u0634\u0646\u0627\u0633\u0647 \u06A9\u0627\u0646\u0627\u0644"></textarea></div>
<div><label>\u0627\u06CC\u062A\u0627 \u2014 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627</label><textarea id="sourceEitaa" rows="3" dir="ltr" placeholder="channel_eitaa \u06CC\u0627 \u0634\u0646\u0627\u0633\u0647 \u06A9\u0627\u0646\u0627\u0644"></textarea></div>
<div><label>\u0631\u0648\u0628\u06CC\u06A9\u0627 \u2014 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627</label><textarea id="sourceRubika" rows="2" dir="ltr" placeholder="\u0634\u0646\u0627\u0633\u0647 \u06A9\u0627\u0646\u0627\u0644 c0..."></textarea></div>
<div><label>\u0648\u0627\u062A\u0633\u0627\u067E \u2014 \u06AF\u0631\u0648\u0647\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627 (Green API)</label><textarea id="sourceWa" rows="2" dir="ltr" placeholder="1203630xxxxxxxx@g.us"></textarea></div>

</div>
<label>\u062D\u0627\u0644\u062A \u062F\u0631\u06CC\u0627\u0641\u062A \u0648 \u0627\u0646\u062A\u0634\u0627\u0631 \u0647\u0645\u0647 \u0645\u0646\u0627\u0628\u0639</label><select id="sourceChannelMode"><option value="auto" selected>انتشار خودکار پست‌های کانال‌های مبدا</option><option value="manual">ارسال برای تأیید ادمین</option><option value="off">\u062A\u0648\u0642\u0641 \u062F\u0631\u06CC\u0627\u0641\u062A \u0647\u0645\u0647 \u0645\u0646\u0627\u0628\u0639</option></select><small>برای ترجمه انگلیسی، عربی و عبری به فارسی، Secret با نام GROQ_API_KEY را در Cloudflare Worker تنظیم کنید. در حالت انتشار خودکار، پست‌های دریافتی مستقیماً به مقصدهای انتخاب‌شده ارسال می‌شوند؛ در حالت تأیید دستی ابتدا برای مدیر فرستاده می‌شوند.</small>
<div class="source-route-manager"><label>\u{1F3AF} \u0645\u0642\u0635\u062F \u0627\u0646\u062A\u0634\u0627\u0631 \u0647\u0631 \u0645\u0646\u0628\u0639</label><small>\u0628\u0631\u0627\u06CC \u0647\u0631 \u06A9\u0627\u0646\u0627\u0644 \u06CC\u0627 \u06AF\u0631\u0648\u0647\u060C \u062A\u06CC\u06A9 \u0628\u0632\u0646 \u062E\u0628\u0631\u0647\u0627\u06CC\u0634 \u062F\u0631 \u06A9\u062F\u0627\u0645 \u0645\u0642\u0635\u062F\u0647\u0627 \u0645\u0646\u062A\u0634\u0631 \u0634\u0648\u062F. \u0628\u0647\u200C\u0635\u0648\u0631\u062A \u067E\u06CC\u0634\u200C\u0641\u0631\u0636 \u0647\u0645\u0647 \u0645\u0642\u0635\u062F\u0647\u0627 \u0627\u0646\u062A\u062E\u0627\u0628 \u0634\u062F\u0647\u200C\u0627\u0646\u062F. \u0627\u06AF\u0631 \u0645\u0642\u0635\u062F\u06CC \u0631\u0627 \u062E\u0627\u0645\u0648\u0634 \u06A9\u0646\u06CC\u060C \u062E\u0628\u0631\u0647\u0627\u06CC \u0647\u0645\u0627\u0646 \u0645\u0646\u0628\u0639 \u0628\u0647 \u0622\u0646 \u0645\u0642\u0635\u062F \u0646\u0645\u06CC\u200C\u0631\u0648\u0646\u062F.</small><div id="sourceRouteOptions" class="source-route-options"><div class="empty-pending">\u0627\u0628\u062A\u062F\u0627 \u06A9\u0627\u0646\u0627\u0644\u200C\u0647\u0627\u06CC \u0645\u0628\u062F\u0627 \u0631\u0627 \u0648\u0627\u0631\u062F \u06A9\u0646\u06CC\u062F.</div></div></div>
<div class="source-hook-box"><b>\u0622\u062F\u0631\u0633\u200C\u0647\u0627\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A \u0648\u0628\u200C\u0647\u0648\u06A9 \u0627\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644</b><small>\u067E\u0633 \u0627\u0632 \u0630\u062E\u06CC\u0631\u0647 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u060C \u062F\u06A9\u0645\u0647 \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC\u060C \u0648\u0628\u200C\u0647\u0648\u06A9 \u0628\u0644\u0647\u060C \u0627\u06CC\u062A\u0627 \u0648 \u0631\u0648\u0628\u06CC\u06A9\u0627 \u0631\u0627 \u0628\u0627 \u062A\u0648\u06A9\u0646\u200C\u0647\u0627\u06CC \u062B\u0628\u062A\u200C\u0634\u062F\u0647 \u062A\u0646\u0638\u06CC\u0645 \u0645\u06CC\u200C\u06A9\u0646\u062F. \u0628\u0631\u0627\u06CC \u0648\u0627\u062A\u0633\u0627\u067E\u060C \u0622\u062F\u0631\u0633 \u0645\u0631\u0628\u0648\u0637 \u0631\u0627 \u062F\u0631 \u062A\u0646\u0638\u06CC\u0645\u0627\u062A \u0648\u0628\u200C\u0647\u0648\u06A9 \u0648\u0631\u0648\u062F\u06CC Green API \u0642\u0631\u0627\u0631 \u0628\u062F\u0647\u061B \u062A\u0644\u06AF\u0631\u0627\u0645 \u0639\u0645\u0648\u0645\u06CC \u0628\u0627 Cron \u0648 \u062A\u0644\u06AF\u0631\u0627\u0645 \u062E\u0635\u0648\u0635\u06CC \u0628\u0627 \u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u062F\u0631\u06CC\u0627\u0641\u062A \u0645\u06CC\u200C\u0634\u0648\u062F.</small><div id="sourceHookUrls" dir="ltr" class="hook-urls">\u0627\u0628\u062A\u062F\u0627 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0631\u0627 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646.</div></div></div>
<label id="group-publish-start">\u062A\u0634\u062E\u06CC\u0635 \u062E\u0628\u0631 \u062A\u06A9\u0631\u0627\u0631\u06CC \u0628\u06CC\u0646 \u0645\u0646\u0628\u0639\u200C\u0647\u0627</label>
<select id="dedup"><option value="normal">\u0645\u0639\u0645\u0648\u0644\u06CC (\u067E\u06CC\u0634\u0646\u0647\u0627\u062F\u06CC)</option><option value="high">\u062D\u0633\u0627\u0633\u200C\u062A\u0631 (\u062A\u06CC\u062A\u0631\u0647\u0627\u06CC \u06A9\u0645\u062A\u0631 \u0634\u0628\u06CC\u0647 \u0647\u0645 \u0647\u0645 \u062A\u06A9\u0631\u0627\u0631\u06CC \u062D\u0633\u0627\u0628 \u0645\u06CC\u200C\u0634\u0648\u0646\u062F)</option><option value="off">\u062E\u0627\u0645\u0648\u0634 (\u0641\u0642\u0637 \u0644\u06CC\u0646\u06A9 \u062A\u06A9\u0631\u0627\u0631\u06CC \u0631\u062F \u0645\u06CC\u200C\u0634\u0648\u062F)</option></select>
<small>\u062E\u0628\u0631\u06CC \u06A9\u0647 \u062F\u0631 \u0686\u0646\u062F \u0645\u0646\u0628\u0639 \u0622\u0645\u062F\u0647 \u0641\u0642\u0637 \u06CC\u06A9\u200C\u0628\u0627\u0631 \u0627\u0631\u0633\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u0646\u0633\u062E\u0647\u200C\u06CC \u0632\u0648\u062F\u062A\u0631 \u0645\u0646\u062A\u0634\u0631\u0634\u062F\u0647 \u0627\u0631\u0633\u0627\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F. \u062A\u06CC\u062A\u0631 \u0628\u0627 \u0639\u062F\u062F \u0645\u062A\u0641\u0627\u0648\u062A (\u0645\u062B\u0644\u0627\u064B \u062A\u0627\u0631\u06CC\u062E \u06CC\u0627 \u0642\u06CC\u0645\u062A) \u062A\u06A9\u0631\u0627\u0631\u06CC \u062D\u0633\u0627\u0628 \u0646\u0645\u06CC\u200C\u0634\u0648\u062F.</small>
<label>\u0646\u0627\u0645 \u067E\u06CC\u0634\u200C\u0641\u0631\u0636 \u0633\u0627\u06CC\u062A (\u0628\u0631\u0627\u06CC \xAB\u0627\u062F\u0627\u0645\u0647 \u062E\u0628\u0631 \u062F\u0631 ...\xBB)</label><input id="site" placeholder="\u0646\u0627\u0645 \u0633\u0627\u06CC\u062A"><small>\u0628\u0631\u0627\u06CC \u0647\u0631 \u0645\u0646\u0628\u0639 \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \u0646\u0627\u0645 \u062C\u062F\u0627 \u0628\u0646\u0648\u06CC\u0633\u06CC\u061B \u0627\u06AF\u0631 \u0646\u0646\u0648\u0634\u062A\u06CC \u0647\u0645\u06CC\u0646 \u0646\u0627\u0645 \u0648 \u0627\u06AF\u0631 \u0627\u06CC\u0646 \u0647\u0645 \u062E\u0627\u0644\u06CC \u0628\u0648\u062F \u0622\u062F\u0631\u0633 \u0633\u0627\u06CC\u062A \u0645\u06CC\u200C\u0622\u06CC\u062F.</small>
<div id="plats"></div>
<div class="row"><button id="save" class="btn">\u0630\u062E\u06CC\u0631\u0647</button><button id="run" class="sec">\u0627\u0631\u0633\u0627\u0644 \u0647\u0645\u06CC\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0644\u0627\u0646</button><button id="runall" class="sec">\u0627\u062C\u0631\u0627\u06CC \u0647\u0645\u0647</button></div>
<div id="m" class="msg"></div>
<div class="info">\u0622\u062E\u0631\u06CC\u0646 \u0646\u062A\u06CC\u062C\u0647\u200C\u06CC \u062B\u0628\u062A\u200C\u0634\u062F\u0647: <b id="lr">\u2014</b> <small>(RSS \u0647\u0631 \u06F1 \u062F\u0642\u06CC\u0642\u0647 \u0686\u06A9 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u0628\u0631\u0627\u06CC \u0635\u0631\u0641\u0647\u200C\u062C\u0648\u06CC\u06CC \u062F\u0631 \u0646\u0648\u0634\u062A\u0646 KV\u060C \u0627\u06CC\u0646 \u0632\u0645\u0627\u0646 \u0641\u0642\u0637 \u0648\u0642\u062A\u06CC \u0646\u062A\u06CC\u062C\u0647 \u0639\u0648\u0636 \u0634\u0648\u062F \u06CC\u0627 \u062D\u062F\u0627\u06A9\u062B\u0631 \u0647\u0631 \u06CC\u06A9 \u0633\u0627\u0639\u062A \u062A\u0627\u0632\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F)</small></div><div class="info">\u0646\u062A\u06CC\u062C\u0647: <b id="res">\u2014</b></div>

<div class="bottom-grid" id="bottom-grid">
<div class="card" id="stats"><div class="ch"><b>\u0622\u0645\u0627\u0631 \u0648 \u06AF\u0632\u0627\u0631\u0634 \u0627\u0646\u062A\u0634\u0627\u0631</b><span><select id="srange" style="width:auto;padding:4px 8px"><option value="7">\u06F7 \u0631\u0648\u0632 \u0627\u062E\u06CC\u0631</option><option value="30">\u06F3\u06F0 \u0631\u0648\u0632 \u0627\u062E\u06CC\u0631</option></select> <button type="button" id="sref" class="sec sm">\u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC</button></span></div><div id="sbody"><small>\u062F\u0631 \u062D\u0627\u0644 \u062F\u0631\u06CC\u0627\u0641\u062A...</small></div><small>\u0622\u0645\u0627\u0631 \u0628\u0631\u0627\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0627\u0646\u062A\u062E\u0627\u0628\u200C\u0634\u062F\u0647 \u0627\u0633\u062A \u0648 \u0627\u0632 \u0647\u0645\u06CC\u0646 \u0646\u0633\u062E\u0647 \u0628\u0647 \u0628\u0639\u062F \u062C\u0645\u0639 \u0645\u06CC\u200C\u0634\u0648\u062F. \xAB\u062E\u0637\u0627\u06CC \u062F\u0631\u06CC\u0627\u0641\u062A RSS\xBB \u0647\u0631 \u062F\u0642\u06CC\u0642\u0647 \u06CC\u06A9\u200C\u0628\u0627\u0631 \u0634\u0645\u0631\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u0641\u0642\u0637 \u0648\u0642\u062A\u06CC \u0630\u062E\u06CC\u0631\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F \u06A9\u0647 \u0647\u0645\u0627\u0646 \u0627\u062C\u0631\u0627 \u0686\u06CC\u0632 \u062F\u06CC\u06AF\u0631\u06CC \u0647\u0645 \u0646\u0648\u0634\u062A\u0647 \u0634\u0648\u062F.</small></div>
<div class="card" id="plans"><div class="ch"><b>\u062A\u0646\u0638\u06CC\u0645 \u067E\u0644\u0646\u200C\u0647\u0627 (\u0628\u0631\u0627\u06CC \u0647\u0645\u0647\u200C\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627)</b><button type="button" id="plsave" class="sec sm">\u0630\u062E\u06CC\u0631\u0647\u200C\u06CC \u067E\u0644\u0646\u200C\u0647\u0627</button></div>
<label>\u062A\u0639\u062F\u0627\u062F \u062E\u0628\u0631 \u062F\u0631 \u0631\u0648\u0632 \u0628\u0631\u0627\u06CC \u0647\u0631 \u0633\u0637\u062D</label>
<div class="g"><div><small>\u0628\u0631\u0646\u0632\u06CC</small><input id="pl_bronze" type="number" min="1"></div><div><small>\u0646\u0642\u0631\u0647\u200C\u0627\u06CC</small><input id="pl_silver" type="number" min="1"></div><div><small>\u0637\u0644\u0627\u06CC\u06CC</small><input id="pl_gold" type="number" min="1"></div></div>
<label>\u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632 \u0647\u0631 \u0645\u062F\u062A \u0627\u0634\u062A\u0631\u0627\u06A9</label>
<div class="g"><div><small>\u06CC\u06A9\u200C\u0645\u0627\u0647\u0647</small><input id="pl_m1" type="number" min="1"></div><div><small>\u0633\u0647\u200C\u0645\u0627\u0647\u0647</small><input id="pl_m3" type="number" min="1"></div><div><small>\u0634\u0634\u200C\u0645\u0627\u0647\u0647</small><input id="pl_m6" type="number" min="1"></div><div><small>\u06CC\u06A9\u200C\u0633\u0627\u0644\u0647</small><input id="pl_y1" type="number" min="1"></div></div>
<small>\u0628\u0627 \u062A\u063A\u06CC\u06CC\u0631 \u0639\u062F\u062F \u0647\u0631 \u0633\u0637\u062D\u060C \u0633\u0642\u0641 \u0647\u0645\u0647\u200C\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0647\u0645\u200C\u0633\u0637\u062D \u0641\u0648\u0631\u06CC \u0639\u0648\u0636 \u0645\u06CC\u200C\u0634\u0648\u062F. \u062A\u063A\u06CC\u06CC\u0631 \u062A\u0639\u062F\u0627\u062F \u0631\u0648\u0632 \u0641\u0642\u0637 \u0631\u0648\u06CC \u062A\u0645\u062F\u06CC\u062F\u0647\u0627\u06CC \u0628\u0639\u062F\u06CC \u0627\u062B\u0631 \u062F\u0627\u0631\u062F \u0648 \u062A\u0627\u0631\u06CC\u062E \u067E\u0627\u06CC\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644\u200C\u0647\u0627\u06CC \u0641\u0639\u0644\u06CC \u0631\u0627 \u0639\u0648\u0636 \u0646\u0645\u06CC\u200C\u06A9\u0646\u062F. \u0628\u0631\u0627\u06CC \u06CC\u06A9 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062E\u0627\u0635 \u0645\u06CC\u200C\u062A\u0648\u0627\u0646\u06CC \xAB\u062F\u0644\u062E\u0648\u0627\u0647\xBB \u0627\u0646\u062A\u062E\u0627\u0628 \u06A9\u0646\u06CC.</small></div>
<div class="card" id="ctl"><div class="ch"><b>\u0631\u0628\u0627\u062A \u0645\u062F\u06CC\u0631\u06CC\u062A \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u067E\u0631\u0648\u0641\u0627\u06CC\u0644</b><span><button type="button" id="ctlstatus" class="sec sm">\u0628\u0631\u0631\u0633\u06CC \u0648\u0636\u0639\u06CC\u062A</button> <button type="button" id="ctlsetup" class="sec sm">\u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0648\u0628\u200C\u0647\u0648\u06A9</button></span></div><small class="muted">\u062A\u0648\u06A9\u0646 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0631\u0627 \u062F\u0631 \u0641\u06CC\u0644\u062F \u0628\u0627\u0644\u0627 \u062B\u0628\u062A \u06A9\u0646 \u0648 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0631\u0627 \u0630\u062E\u06CC\u0631\u0647 \u06A9\u0646. \u0633\u067E\u0633 \u0648\u0628\u200C\u0647\u0648\u06A9 \u0631\u0627 \u0641\u0639\u0627\u0644 \u06A9\u0646 \u0648 \u0644\u06CC\u0646\u06A9 \u0641\u0639\u0627\u0644\u200C\u0633\u0627\u0632\u06CC \u0645\u0634\u062A\u0631\u06CC \u0631\u0627 \u0628\u0631\u0627\u06CC \u062E\u0648\u062F\u0634 \u0628\u0641\u0631\u0633\u062A. \u0627\u0648\u0644\u06CC\u0646 \u062D\u0633\u0627\u0628\u06CC \u06A9\u0647 \u0644\u06CC\u0646\u06A9 \u0627\u062E\u062A\u0635\u0627\u0635\u06CC \u0631\u0627 \u0628\u0627\u0632 \u06A9\u0646\u062F\u060C \u0628\u0647 \u0647\u0645\u06CC\u0646 \u0631\u0628\u0627\u062A \u0645\u062A\u0635\u0644 \u0645\u06CC\u200C\u0634\u0648\u062F\u061B \u0634\u0645\u0627 \u0627\u0632 \u0637\u0631\u06CC\u0642 \u062A\u0644\u06AF\u0631\u0627\u0645 \u0628\u0647 \u0627\u06CC\u0646 \u0631\u0628\u0627\u062A \u062F\u0633\u062A\u0631\u0633\u06CC \u0646\u062F\u0627\u0631\u06CC\u062F.</small><div id="ctlresult" class="msg"></div><button type="button" id="ctlcopy" class="sec sm" style="display:none;margin-top:8px">کپی لینک فعال‌سازی مشتری</button></div>
<div class="card" id="usage"><div class="ch"><b>\u0645\u0635\u0631\u0641 \u06A9\u0644 Cloudflare \u0627\u0645\u0631\u0648\u0632</b><button type="button" id="urefresh" class="sec sm">\u0628\u0647\u200C\u0631\u0648\u0632\u0631\u0633\u0627\u0646\u06CC</button></div><small>\u0627\u06CC\u0646 \u0622\u0645\u0627\u0631 \u0645\u0631\u0628\u0648\u0637 \u0628\u0647 \u06A9\u0644 \u062D\u0633\u0627\u0628 Cloudflare \u0627\u0633\u062A\u061B \u0645\u0635\u0631\u0641 KV \u0628\u0647 \u062A\u0641\u06A9\u06CC\u06A9 \u0647\u0645\u0647 Namespace\u0647\u0627\u06CC \u062D\u0633\u0627\u0628 \u06AF\u0632\u0627\u0631\u0634 \u0645\u06CC\u200C\u0634\u0648\u062F \u0648 \u0645\u0635\u0631\u0641 \u0639\u0645\u0644\u06CC\u0627\u062A\u06CC \u0647\u0631 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u062F\u0631 \u06A9\u0627\u0631\u062A \xAB\u0622\u0645\u0627\u0631 \u0648 \u06AF\u0632\u0627\u0631\u0634 \u0627\u0646\u062A\u0634\u0627\u0631\xBB \u0647\u0645\u0627\u0646 \u067E\u0631\u0648\u0641\u0627\u06CC\u0644 \u0646\u0645\u0627\u06CC\u0634 \u062F\u0627\u062F\u0647 \u0645\u06CC\u200C\u0634\u0648\u062F.</small><div id="ubody"><small>\u062F\u0631 \u062D\u0627\u0644 \u062F\u0631\u06CC\u0627\u0641\u062A...</small></div></div>
</div>
</div></div>

</main><script>${CLIENT_JS}<\/script></body></html>`;
}
__name(adminPage, "adminPage");
var CLIENT_JS = String.raw`
(function(){
var controlActivationLink='';
var $=function(i){return document.getElementById(i)};
function organizeAdminSections(){
 var host=document.querySelector('.admin-content');if(!host||host.getAttribute('data-organized')==='1')return;
 host.setAttribute('data-organized','1');
 function makeSection(title,open,cls){var d=document.createElement('details');d.className='admin-section '+(cls||'');if(open)d.open=true;var sum=document.createElement('summary');sum.innerHTML='<span>'+title+'</span><i>⌄</i>';var body=document.createElement('div');body.className='admin-section-body';d.appendChild(sum);d.appendChild(body);return {root:d,body:body};}
 function moveRange(startId,endId,title,open){var start=$(startId),end=$(endId);if(!start||!end||start.parentNode!==host||end.parentNode!==host)return null;var section=makeSection(title,open);host.insertBefore(section.root,start);var node=start;while(node&&node!==end){var next=node.nextElementSibling;section.body.appendChild(node);node=next;}return section;}
 moveRange('group-profile-start','group-sources-start','۱. پروفایل و اشتراک',true);
 moveRange('group-sources-start','group-publish-start','۲. منابع خبری و کانال‌های مبدا',true);
 moveRange('group-publish-start','bottom-grid','۳. تنظیمات انتشار و صف خبرها',false);
 var bottom=document.querySelector('.bottom-grid'),sections=[];
 if(bottom){
  var stats=$('stats'),plans=$('plans'),ctl=$('ctl'),usage=$('usage');
  var report=makeSection('۴. آمار و گزارش‌ها',false,'admin-section-wide');var reportGrid=document.createElement('div');reportGrid.className='admin-section-grid';report.body.appendChild(reportGrid);[stats,usage].forEach(function(el){if(el)reportGrid.appendChild(el)});
  var settings=makeSection('۵. پلن‌ها و تنظیمات مدیریتی',false,'admin-section-wide');var settingsGrid=document.createElement('div');settingsGrid.className='admin-section-grid';settings.body.appendChild(settingsGrid);[plans,ctl].forEach(function(el){if(el)settingsGrid.appendChild(el)});
  host.insertBefore(report.root,bottom);host.insertBefore(settings.root,bottom);bottom.remove();
 }
 sections=Array.prototype.slice.call(host.querySelectorAll(':scope > details.admin-section'));
 /* دسترسی صریح و پایدار به مدیریت پروفایل‌ها در منوی سایت */
 if(sections.length){sections[0].id='profiles-section';var profileSummary=sections[0].querySelector('summary span');if(profileSummary)profileSummary.textContent='مدیریت پروفایل‌ها و اشتراک';}
 var oldNodes=Array.prototype.slice.call(host.children);
 var shell=document.createElement('div');shell.className='dashboard-shell';
 var nav=document.createElement('aside');nav.className='dashboard-sidebar';nav.innerHTML='<div class="sidebar-brand"><div class="brand-avatar" aria-label="تصویر کاربر"><svg viewBox="0 0 64 64" role="img" aria-hidden="true"><circle cx="32" cy="22" r="13" fill="#f0c7a5"/><path d="M19 22c0-11 6-17 14-17 9 0 14 7 14 17-4-4-8-7-14-7-5 0-9 2-14 7Z" fill="#263746"/><path d="M10 61c1-15 9-23 22-23s21 8 22 23" fill="#238ca0"/><path d="M24 40l8 9 8-9" fill="#fff"/></svg></div><b>پنل مدیریت</b><small>سامانه هوشمند انتشار خبر</small><button type="button" class="theme-toggle" id="theme-toggle" aria-pressed="false"><span class="theme-symbol">☾</span><span class="theme-label">حالت تاریک</span></button></div><nav class="sidebar-nav" aria-label="منوی مدیریت"></nav><div class="sidebar-foot"><span class="live-dot"></span> سامانه فعال</div>';
 var view=document.createElement('div');view.className='dashboard-view';
 var home=document.createElement('section');home.className='dashboard-home';home.innerHTML='<div class="dash-hero"><div><h2>داشبورد مدیریتی</h2><p>وضعیت لحظه‌ای ربات و دسترسی سریع به بخش‌ها</p></div><span class="dash-date" id="dash-date"></span></div>'
 var overview=document.getElementById('overview');if(overview)home.appendChild(overview);
 var sc=document.createElement('div');sc.className='shortcut-row';
 sc.innerHTML='<button type="button" class="shortcut" data-goto="profiles"><span class="sc-ic blue">▣</span><span><b>مدیریت پروفایل‌ها</b><small>ساخت، ویرایش و اشتراک مشتری‌ها</small></span></button>'
 +'<button type="button" class="shortcut" data-goto="section-1"><span class="sc-ic teal">▤</span><span><b>منابع و کانال‌های مبدا</b><small>RSS، تلگرام، ایتا و بله</small></span></button>'
 +'<button type="button" class="shortcut" data-goto="section-2"><span class="sc-ic orange">↗</span><span><b>تنظیمات انتشار</b><small>مقصدها، تکراری‌ها و صف</small></span></button>'
 +'<button type="button" class="shortcut" data-goto="section-3"><span class="sc-ic green">✓</span><span><b>آمار و گزارش‌ها</b><small>عملکرد روزانه و گزارش منابع</small></span></button>';
 home.appendChild(sc);
 var dd=$('dash-date');if(dd)dd.textContent=new Date().toLocaleDateString('fa-IR',{weekday:'long',year:'numeric',month:'long',day:'numeric'});
 home.addEventListener('click',function(e){var t=e.target.closest&&e.target.closest('[data-goto]');if(t)show(t.getAttribute('data-goto'),true)});
 var guide=host.querySelector('.guide');
 if(guide){var guideWrap=document.createElement('div');guideWrap.className='guide-wrap';guideWrap.appendChild(guide);home.appendChild(guideWrap);}
 view.appendChild(home);
 oldNodes.forEach(function(el){if(el!==guide&&el.parentNode===host)view.appendChild(el)});
 shell.appendChild(view);shell.appendChild(nav);host.appendChild(shell);
 var items=[{id:'home',label:'داشبورد کاربری',icon:'▦',el:home}];
 sections.forEach(function(sec,i){var label=(sec.querySelector('summary span')||{}).textContent||('بخش '+(i+1));items.push({id:i===0?'profiles':'section-'+i,label:i===0?'مدیریت پروفایل‌ها':label.replace(/^\d+\.\s*/,''),icon:['▣','▤','⇧','▥','⚙'][i]||'▣',el:sec});});
 var navList=nav.querySelector('.sidebar-nav');
 function show(id,scroll){items.forEach(function(it){var active=it.id===id;it.el.hidden=!active;if(it.el.classList&&it.el.classList.contains('admin-section'))it.el.open=active;var b=navList.querySelector('[data-page="'+it.id+'"]');if(b){b.classList.toggle('active',active);b.setAttribute('aria-current',active?'page':'false');}});try{sessionStorage.setItem('news-admin-page',id)}catch(e){};if(scroll){var pick=items.filter(function(it){return it.id===id})[0],node=pick&&pick.el;if(node)requestAnimationFrame(function(){var rm=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;var y=node.getBoundingClientRect().top+(window.pageYOffset||document.documentElement.scrollTop||0)-8;window.scrollTo({top:y>0?y:0,behavior:rm?'auto':'smooth'})})}}
 items.forEach(function(it){var b=document.createElement('button');b.type='button';b.className='sidebar-link';b.dataset.page=it.id;b.innerHTML='<span class="sidebar-icon">'+it.icon+'</span><span>'+it.label+'</span><i>‹</i>'; b.addEventListener('click',function(){show(it.id,true);});navList.appendChild(b);});
 /* ورود مستقیم به مدیریت پروفایل‌ها تا این بخش از ابتدا جلوی چشم باشد. */
 window.__showPage=function(id){show(id,true)};
 var initial='home';show(initial);
 var themeButton=$('theme-toggle');function applyTheme(theme){document.body.setAttribute('data-theme',theme);if(themeButton){var dark=theme==='dark';themeButton.setAttribute('aria-pressed',String(dark));themeButton.querySelector('.theme-symbol').textContent=dark?'☀':'☾';themeButton.querySelector('.theme-label').textContent=dark?'حالت روشن':'حالت تاریک';}try{localStorage.setItem('news-admin-theme',theme)}catch(e){}}
 var savedTheme='light';try{savedTheme=localStorage.getItem('news-admin-theme')||'light'}catch(e){}applyTheme(savedTheme);if(themeButton)themeButton.addEventListener('click',function(){applyTheme(document.body.getAttribute('data-theme')==='dark'?'light':'dark')});
 sections.forEach(function(sec){sec.addEventListener('toggle',function(){if(sec.open)sections.forEach(function(other){if(other!==sec)other.open=false;});});});
}

organizeAdminSections();
var P=[
{id:'tg',t:'تلگرام',k:'کانال',chatL:'کانال تلگرام',chatPh:'@mychannel',tokL:'توکن ربات تلگرام (BotFather)',help:'ربات باید در کانال ادمین باشد.'},
{id:'bale',t:'بله',k:'کانال',chatL:'کانال بله',chatPh:'@mychannel',tokL:'توکن ربات بله',help:'ربات را با BotFather بله بساز و ادمین کانال کن. متن بدون قالب‌بندی ارسال می‌شود.'},
{id:'eitaa',t:'ایتا',k:'کانال',chatL:'کانال ایتا',chatPh:'شناسه‌ی کانال (مثلاً mychannel)',tokL:'توکن ایتایار (از eitaayar.ir)',help:'در سایت eitaayar.ir ثبت‌نام کن، کانالت را وصل کن و توکن را اینجا بگذار. شناسه‌ی کانال بدون @ هم قبول است. متن بدون قالب‌بندی ارسال می‌شود.'},
{id:'rubika',t:'روبیکا',k:'کانال',chatL:'کانال روبیکا (شناسه‌ی کانال)',chatPh:'c0AbCdEf...',tokL:'توکن ربات روبیکا',help:'ربات را با @BotFather روبیکا بساز و آن را ادمین کانال کن. شناسه‌ی کانال شکل c0... دارد. متن بدون قالب‌بندی ارسال می‌شود.'},
{id:'wa',t:'واتساپ',k:'گروه',chatL:'گروه واتساپ (شناسه‌ی گروه)',chatPh:'120363012345678901@g.us',tokL:'توکن Green API به شکل idInstance:apiTokenInstance',help:'واتساپ برای گروه API رسمی ندارد؛ از سرویس green-api.com استفاده می‌شود: یک اینستنس بساز، با QR شماره‌ی واتساپ را وصل کن و idInstance و apiTokenInstance را به شکل id:token اینجا بگذار. شماره باید عضو گروه باشد. شناسه‌ی گروه (…@g.us) را از کنسول Green API یا متد getChats می‌گیری. اگر آدرس API اینستنس فرق داشت، آخر توکن بنویس: |https://7105.api.greenapi.com . هشدار: این روش غیررسمی است و ممکن است شماره محدود شود؛ از شماره‌ی جدا و سقف روزانه‌ی کم استفاده کن.'},
{id:'splus',t:'سروش‌پلاس',k:'کانال',chatL:'کانال سروش‌پلاس (شناسه یا نام کاربری)',chatPh:'@mychannel',tokL:'توکن ربات سروش‌پلاس',help:'تنظیمات سروش‌پلاس مانند سایر مقصدها از همین بخش انجام می‌شود.'},
];
var D=[],cur='';
var PL={tiers:{bronze:5,silver:10,gold:20},days:{m1:30,m3:90,m6:180,y1:365}};
var TN={bronze:'برنزی',silver:'نقره‌ای',gold:'طلایی'},DN={m1:'یک‌ماهه',m3:'سه‌ماهه',m6:'شش‌ماهه',y1:'یک‌ساله'};
var sourceRouteMap={};
function sourceRouteEntries(){
 var specs=[['tg','تلگرام','sourceChannels'],['bale','بله','sourceBale'],['eitaa','ایتا','sourceEitaa'],['rubika','روبیکا','sourceRubika'],['wa','واتساپ (گروه)','sourceWa']],out=[];
 specs.forEach(function(sp){var vals=($(sp[2])&&$(sp[2]).value||'').split(/[\s,،]+/).map(function(x){return x.trim()}).filter(Boolean);
  vals.forEach(function(raw){var v=raw;if(sp[0]==='tg'){v=v.replace(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?/i,'').replace(/[?#].*$/,'').replace(/\/\d+.*$/,'').replace(/\/+$/,'');if(!v.startsWith('-100')&&!v.startsWith('@'))v='@'+v;v=v.toLowerCase();}
   else {if(sp[0]==='eitaa')v=v.replace(/^https?:\/\/(?:www\.)?eitaa\.com\/(?:s\/)?/i,'').replace(/[?#].*$/,'').replace(/\/.*$/,'');else v=v.replace(/^https?:\/\//i,'').replace(/\/$/,'');if(sp[0]!=='wa'&&!/^\d/.test(v)&&!v.startsWith('@'))v='@'+v;v=v.toLowerCase();}
   var key=sp[0]+':'+v;if(!out.some(function(z){return z.key===key}))out.push({platform:sp[0],platformLabel:sp[1],raw:raw,key:key});
  });
 });return out;
}
function sourceRouteRender(){var box=$('sourceRouteOptions');if(!box)return;var entries=sourceRouteEntries();if(!entries.length){box.innerHTML='<div class="empty-pending">ابتدا کانال‌ها و گروه‌های مبدا را وارد کنید.</div>';return;}
 var h='<div class="muted" style="margin:0 0 10px">در حالت پیش‌فرض، همه مقصدهای فعال انتخاب می‌شوند. برای محدودکردن انتشار یک کانال، فقط مقصدهای دلخواه را تیک بزن. اگر هیچ گزینه‌ای انتخاب نشود نیز همه مقصدهای فعال استفاده می‌شوند.</div>';entries.forEach(function(e,i){var legacy=e.platform==='tg'?(e.raw.toLowerCase()):'';var saved=Object.prototype.hasOwnProperty.call(sourceRouteMap,e.key)?sourceRouteMap[e.key]:(legacy&&Object.prototype.hasOwnProperty.call(sourceRouteMap,legacy)?sourceRouteMap[legacy]:null);var all=!Array.isArray(saved)||saved.length===0;h+='<section class="source-route-card" data-route-key="'+eh(e.key)+'"><div class="source-route-title"><b>'+eh(e.platformLabel)+'</b><code>'+eh(e.raw)+'</code></div><div class="source-route-checks">';
 P.forEach(function(dest){var checked=all||saved.indexOf(dest.id)>=0;h+='<label><input type="checkbox" data-route-index="'+i+'" data-route-dest="'+eh(dest.id)+'" '+(checked?'checked':'')+'> '+eh(dest.t)+'</label>';});
 h+='</div></section>';});box.innerHTML=h;
}
function captureSourceRoutes(){[].slice.call(document.querySelectorAll('.source-route-card[data-route-key]')).forEach(function(card){var key=card.getAttribute('data-route-key'),ids=[].slice.call(card.querySelectorAll('input[data-route-dest]:checked')).map(function(x){return x.getAttribute('data-route-dest')});sourceRouteMap[key]=ids;});}
function collectSourceRoutes(){var entries=sourceRouteEntries(),lines=[];entries.forEach(function(e,i){var checks=[].slice.call(document.querySelectorAll('[data-route-index="'+i+'"]:checked'));var ids=checks.map(function(x){return x.getAttribute('data-route-dest')});lines.push(e.key+' = '+(ids.length?ids.join(','):'none'));});return lines.join('\n');}
function build(){var h='';P.forEach(function(p){
h+='<div class="card"><div class="ch"><label class="tg"><input type="checkbox" id="on_'+p.id+'"><b>'+p.t+'</b></label><span><button type="button" class="sec sm" data-activate="'+p.id+'">فعال‌سازی و بررسی اتصال</button> <button type="button" class="sec sm" data-check="'+p.id+'">فقط بررسی اتصال</button> <button type="button" class="sec sm" data-test="'+p.id+'">پیام آزمایشی</button></span></div><small id="status_'+p.id+'" class="muted">وضعیت اتصال هنوز بررسی نشده است.</small>';
h+='<label>'+p.chatL+'</label><input id="chat_'+p.id+'" dir="ltr" placeholder="'+p.chatPh+'">';
h+='<label>'+(p.id==='wa'?'لینک گروه واتساپ یا نام گروه با @':'لینک کانال یا نام کانال با @')+' (پایین پست، زیر عنوان «'+p.k+' '+p.t+'»)</label><input id="sig_'+p.id+'" dir="ltr" placeholder="'+(p.id==='wa'?'https://chat.whatsapp.com/... یا @groupname':'https://'+(p.id==='tg'?'t.me':p.id==='bale'?'ble.ir':p.id==='eitaa'?'eitaa.com':'rubika.ir')+'/channel یا @channel')+'"><small>لینک عمومی یا شناسه همراه با @ وارد کنید؛ این مورد در انتهای پیام و در آخرین خط نمایش داده می‌شود. اگر خالی بماند، نمایش داده نمی‌شود.</small>';
h+='<label>متن دلخواه برای آخر پیام‌های '+p.t+' (اختیاری)</label><textarea id="foot_'+p.id+'" rows="3" placeholder="مثلاً: عضو شوید، آدرس سایت، تبلیغ..."></textarea><small>این متن قبل از لینک یا نام کانال/گروه نمایش داده می‌شود؛ لینک یا نام کانال/گروه همیشه خط آخر پیام خواهد بود (حداکثر ۵۰۰ نویسه).</small>';
h+='<label>'+p.tokL+'</label><input id="tok_'+p.id+'" type="password" dir="ltr" autocomplete="new-password"><small id="th_'+p.id+'"></small><small>'+p.help+'</small></div>'});
$('plats').innerHTML=h}
async function api(p,b){var r=await fetch(p,{method:b?'POST':'GET',headers:b?{'content-type':'application/json'}:{},body:b?JSON.stringify(b):undefined});var d=await r.json();if(r.status===401){location.href='/admin';throw Error('نشست منقضی شده است.')}if(!r.ok||!d.ok)throw Error(d.error||d.message||'خطا');return d}
function fa(v){if(!v)return '—';try{return new Date(v).toLocaleString('fa-IR')}catch(e){return v}}
function fd(v){if(!v)return '—';try{return new Date(v).toLocaleDateString('fa-IR')}catch(e){return v}}
function nf(n){try{return Number(n).toLocaleString('fa-IR')}catch(e){return n}}
function eh(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function feedRow(u,m,t,l,n){var d=document.createElement('div');d.className='fr';
d.innerHTML='<input class="fu" dir="ltr" placeholder="https://example.com/rss یا https://example.com/news"><select class="fm"><option value="auto">خودکار</option><option value="manual">با تایید ادمین</option><option value="off">متوقف</option></select><select class="ft"><option value="summary">خلاصه</option><option value="full">کامل</option></select><select class="fl"><option value="1">با لینک ادامه خبر</option><option value="0">بدون لینک</option></select><input class="fn" placeholder="نام سایت (اختیاری)"><button type="button" class="ghost sm fx">✕</button>';
d.querySelector('.fu').value=u||'';d.querySelector('.fm').value=m||'auto';d.querySelector('.ft').value=t||'summary';d.querySelector('.fl').value=(l===undefined||l)?'1':'0';d.querySelector('.fn').value=n||'';d.querySelector('.fn').style.display=d.querySelector('.fl').value==='1'?'':'none';if(u){d.setAttribute('data-ou',u);d.setAttribute('data-om',m||'auto')}$('feedlist').appendChild(d)}
function setFeeds(feeds,manual,off,full,link,names){$('feedlist').innerHTML='';var f=(feeds&&feeds.length)?feeds:[''];f.forEach(function(u){feedRow(u,(off||[]).indexOf(u)>=0?'off':((manual||[]).indexOf(u)>=0?'manual':'auto'),(full||[]).indexOf(u)>=0?'full':'summary',(link||[]).indexOf(u)>=0,(names||{})[u]||'')})}
function g(id){return D.filter(function(x){return x.id===id})[0]}
function show(ok,t){$('m').className='msg '+(ok?'ok':'err');$('m').textContent=t}
function fillSelect(){var s=$('pick');s.innerHTML='';D.forEach(function(p){var o=document.createElement('option');o.value=p.id;o.textContent=(p.expired?'⛔ ':(p.sessionActive?'🟢 ':'⏸ '))+p.name+(p.owner?' — '+p.owner:'');s.appendChild(o)});var n=document.createElement('option');n.value='';n.textContent='— پروفایل جدید —';s.appendChild(n);s.value=cur}

/* اشتراک: نمایش و ورود تاریخ شمسی؛ ذخیره‌سازی داخلی همچنان میلادی است */
function gregorianToJalali(gy,gm,gd){
var gdm=[0,31,59,90,120,151,181,212,243,273,304,334];
var gy2=gm>2?gy+1:gy;
var days=355666+365*gy+Math.floor((gy2+3)/4)-Math.floor((gy2+99)/100)+Math.floor((gy2+399)/400)+gd+gdm[gm-1];
var jy=-1595+33*Math.floor(days/12053);days%=12053;
jy+=4*Math.floor(days/1461);days%=1461;
if(days>365){jy+=Math.floor((days-1)/365);days=(days-1)%365}
var jm=days<186?1+Math.floor(days/31):7+Math.floor((days-186)/30);
var jd=1+(days<186?days%31:(days-186)%30);
return [jy,jm,jd]
}
function jalaliToGregorianClient(jy,jm,jd){
jy+=1595;
var days=-355668+365*jy+Math.floor(jy/33)*8+Math.floor(((jy%33)+3)/4)+jd+(jm<7?(jm-1)*31:((jm-7)*30)+186);
var gy=400*Math.floor(days/146097);days%=146097;
if(days>36524){gy+=100*Math.floor(--days/36524);days%=36524;if(days>=365)days++}
gy+=4*Math.floor(days/1461);days%=1461;
if(days>365){gy+=Math.floor((days-1)/365);days=(days-1)%365}
var gd=days+1, sal=[0,31,((gy%4===0&&gy%100!==0)||gy%400===0)?29:28,31,30,31,30,31,31,30,31,30,31],gm;
for(gm=0;gm<13&&gd>sal[gm];gm++)gd-=sal[gm];
return [gy,gm,gd]
}
function faDigits(s){return String(s).replace(/[۰-۹]/g,function(c){return '۰۱۲۳۴۵۶۷۸۹'.indexOf(c)}).replace(/[٠-٩]/g,function(c){return '٠١٢٣٤٥٦٧٨٩'.indexOf(c)})}
function pad2(n){return String(n).padStart(2,'0')}
function gDateToJalali(iso){
if(!iso)return '';
var m=String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);if(!m)return '';
var j=gregorianToJalali(+m[1],+m[2],+m[3]);return j[0]+'/'+pad2(j[1])+'/'+pad2(j[2])
}
function jalaliInputToGregorian(value){
var v=faDigits(value).trim().replace(/[.\-]/g,'/'),m=v.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
if(!v)return '';
if(!m)throw Error('تاریخ را به شکل ۱۴۰۵/۰۸/۱۳ وارد کن.');
var jy=+m[1],jm=+m[2],jd=+m[3];
if(jy<1300||jy>1500||jm<1||jm>12||jd<1||jd>(jm<=6?31:(jm<=11?30:30)))throw Error('تاریخ شمسی معتبر نیست.');
var g=jalaliToGregorianClient(jy,jm,jd),back=gregorianToJalali(g[0],g[1],g[2]);
if(back[0]!==jy||back[1]!==jm||back[2]!==jd)throw Error('این روز در تقویم شمسی معتبر نیست.');
return g[0]+'-'+pad2(g[1])+'-'+pad2(g[2])
}
function addDays(n){
var d=new Date(Date.now()+n*864e5),j=gregorianToJalali(d.getUTCFullYear(),d.getUTCMonth()+1,d.getUTCDate());
return j[0]+'/'+pad2(j[1])+'/'+pad2(j[2])
}
function durDays(){var d=$('s_dur').value;if(d==='none')return 0;if(d==='custom')return Math.max(0,parseInt($('s_days').value,10)||0);return PL.days[d]||0}
function tierSync(){var t=$('s_tier').value;$('s_daily').style.display=t==='custom'?'':'none';
$('s_tierhint').textContent=t==='none'?'بدون سقف روزانه؛ هر چه خبر بیاید منتشر می‌شود.':(t==='custom'?'عدد دلخواه برای همین پروفایل.':nf(PL.tiers[t])+' خبر در روز (از کارت «تنظیم پلن‌ها»). هر خبر یک واحد است، حتی اگر در چند پیام‌رسان برود.')}
function durSync(){$('s_days').style.display=$('s_dur').value==='custom'?'':'none'}
function renew(){var n=durDays();$('s_exp').value=n?addDays(n):''}
function plFill(){['bronze','silver','gold'].forEach(function(k){$('pl_'+k).value=PL.tiers[k]});['m1','m3','m6','y1'].forEach(function(k){$('pl_'+k).value=PL.days[k]});
var t=$('s_tier').options;for(var i=0;i<t.length;i++){var v=t[i].value;if(TN[v])t[i].textContent=TN[v]+' ('+nf(PL.tiers[v])+' خبر در روز)'}
var d=$('s_dur').options;for(var j=0;j<d.length;j++){var w=d[j].value;if(DN[w])d[j].textContent=DN[w]+' ('+nf(PL.days[w])+' روز)'}}
function subStatus(p){if(!p)return 'پروفایل جدید';var a=[],s=p.sub||{};
if(s.expiresAt){var left=Math.ceil((s.expiresAt-Date.now())/864e5);a.push(left>0?('تا '+fd(s.expiresAt)+' ('+nf(left)+' روز مانده)'):'⛔ منقضی شده؛ بررسی و انتشار متوقف است')}else a.push('بدون انقضا');
a.push(p.daily?('امروز '+nf(p.used||0)+' از '+nf(p.daily)+' خبر'):'بدون سقف روزانه');return a.join(' | ')}
function fill(){
controlActivationLink='';if($('ctlcopy'))$('ctlcopy').style.display='none';
var p=g(cur)||{name:'',enabled:true,feeds:[],dedup:'normal',manual:[],pending:0,site:'',sig:'',showLink:true,sub:{tier:'none',daily:0,dur:'none',days:0,expiresAt:0},plats:{tg:{on:true},bale:{on:true},eitaa:{on:true},rubika:{on:true},wa:{on:true},splus:{on:true}},result:null};
var s=p.sub||{tier:'none',daily:0,dur:'none',days:0,expiresAt:0};
$('pname').value=p.name;$('owner').value=p.owner||'';$('controlBotToken').value='';$('controlUsers').value=(p.controlUsers||[]).join('\n');$('controlBotToken').placeholder=p.controlBotConfigured?'توکن ذخیره شده است؛ برای حفظ آن خالی بگذار':'توکن جداگانه BotFather برای ربات مدیریت این پروفایل';$('penabled').checked=!!p.enabled&&!p.adminSuspended;$('sourceChannels').value=(p.sourceChannels||[]).join('\n');var sc=p.sourceChannelsByPlatform||{};$('sourceBale').value=(sc.bale||[]).join('\n');$('sourceEitaa').value=(sc.eitaa||[]).join('\n');$('sourceRubika').value=(sc.rubika||[]).join('\n');$('sourceWa').value=(sc.wa||[]).join('\n');$('sourceChannelMode').value=p.sourceChannelMode||'auto';sourceRouteMap=p.sourceChannelRoutes||{};sourceRouteRender();$('sourceHookUrls').innerHTML='<div>پایش کانال‌های عمومی تلگرام، ایتا و بله از طریق Cron انجام می‌شود و نیازی به وب‌هوک یا مدیرکردن ربات در کانال مبدا نیست.</div>';setFeeds(p.feeds,p.manual,p.off,p.fullFeeds,p.linkFeeds,p.feedNames);$('dedup').value=p.dedup||'normal';$('site').value=p.site;
$('s_tier').value=s.tier;$('s_daily').value=s.tier==='custom'?s.daily:'';$('s_dur').value=s.dur;$('s_days').value=s.dur==='custom'?s.days:'';
$('s_exp').value=s.expiresAt?gDateToJalali(new Date(s.expiresAt).toISOString().slice(0,10)):'';tierSync();durSync();$('s_status').textContent=subStatus(g(cur));
P.forEach(function(x){var c=(p.plats||{})[x.id]||{};$('on_'+x.id).checked=(c.on===undefined?true:!!c.on);$('chat_'+x.id).value=c.chat||'';$('sig_'+x.id).value=c.sig||'';$('foot_'+x.id).value=c.footer||'';$('tok_'+x.id).value='';
$('th_'+x.id).textContent=c.tokenConfigured?'توکن ثبت شده است؛ برای تغییر، مقدار جدید وارد کنید.':'هنوز توکنی ثبت نشده است.'});
$('lr').textContent=p.result?fa(p.result.at):'—';$('res').textContent=p.result?p.result.message:'—';
$('del').style.display=cur?'inline-block':'none'}
async function load(keep){var d=await api('/api/profiles');D=d.profiles;if(d.plans){PL=d.plans;plFill()}
if(!keep||(cur&&!g(cur)))cur=D.length?D[0].id:'';
fillSelect();fill();loadOverview()}
['sourceChannels','sourceBale','sourceEitaa','sourceRubika','sourceWa'].forEach(function(id){$(id).addEventListener('input',function(){captureSourceRoutes();sourceRouteRender()})});

function collect(){var p={};P.forEach(function(x){p[x.id]={on:$('on_'+x.id).checked,chat:$('chat_'+x.id).value,sig:$('sig_'+x.id).value,footer:$('foot_'+x.id).value,token:$('tok_'+x.id).value}});
var feeds=[].slice.call(document.querySelectorAll('#feedlist .fr')).map(function(r){var u=r.querySelector('.fu').value.trim(),m=r.querySelector('.fm').value;return{url:u,mode:(r.getAttribute('data-ou')===u&&r.getAttribute('data-om')===m)?'keep':m,text:r.querySelector('.ft').value,link:r.querySelector('.fl').value==='1',name:r.querySelector('.fn').value.trim()}}).filter(function(f){return f.url});
var sub={tier:$('s_tier').value,daily:$('s_daily').value,dur:$('s_dur').value,days:durDays(),expires:jalaliInputToGregorian($('s_exp').value)};
return{id:cur,name:$('pname').value,owner:$('owner').value,controlBotToken:$('controlBotToken').value,controlUsers:$('controlUsers').value.split(/[\s,;،]+/).filter(Boolean),enabled:$('penabled').checked,enabledTouched:(function(){var o=g(cur);return !o||$('penabled').checked!==(!!o.enabled&&!o.adminSuspended)})(),feeds:feeds,sourceChannels:$('sourceChannels').value.split(/\s+/).filter(Boolean),sourceChannelsByPlatform:{bale:$('sourceBale').value.split(/\s+/).filter(Boolean),eitaa:$('sourceEitaa').value.split(/\s+/).filter(Boolean),rubika:$('sourceRubika').value.split(/\s+/).filter(Boolean),wa:$('sourceWa').value.split(/\s+/).filter(Boolean)},sourceChannelMode:$('sourceChannelMode').value,sourceChannelRoutesText:collectSourceRoutes(),dedup:$('dedup').value,site:$('site').value,sub:sub,p:p}}
function act(id,text,fn){$(id).onclick=async function(){var b=$(id);b.disabled=true;show(true,text);try{var d=await fn();show(true,d.message)}catch(e){show(false,e.message)}b.disabled=false}}
act('save','در حال ذخیره...',async function(){var d=await api('/api/profile/save',collect());cur=d.id;await load(true);return d});
act('run','در حال بررسی و ارسال...',async function(){if(!cur)throw Error('اول پروفایل را ذخیره کنید.');var d=await api('/api/run',{id:cur});await load(true);loadUsage();return d});
act('ctlstatus','در حال بررسی وضعیت ربات...',async function(){if(!cur)throw Error('ابتدا پروفایل را ذخیره و انتخاب کنید.');var d=await api('/api/control/status',{id:cur});$('ctlresult').textContent=d.message||'';return d});
act('ctlsetup','در حال فعال‌سازی ربات...',async function(){if(!cur)throw Error('ابتدا پروفایل را ذخیره و انتخاب کنید.');var d=await api('/api/control/setup',{id:cur});controlActivationLink=d.startLink||'';$('ctlcopy').style.display=controlActivationLink?'inline-block':'none';$('ctlresult').textContent=(d.message||'')+(d.startLink?'\n\nلینک اختصاصی مشتری (این لینک را فقط برای همان مشتری بفرست): '+d.startLink:'');return d});
$('ctlcopy').onclick=async function(){if(!controlActivationLink)return;var b=this;try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(controlActivationLink)}else{var t=document.createElement('textarea');t.value=controlActivationLink;t.setAttribute('readonly','');t.style.position='fixed';t.style.opacity='0';document.body.appendChild(t);t.select();var ok=document.execCommand('copy');t.remove();if(!ok)throw new Error('کپی خودکار در این مرورگر در دسترس نیست.');}var old=b.textContent;b.textContent='کپی شد ✓';setTimeout(function(){b.textContent=old},1800)}catch(e){show(false,e.message||'کپی لینک انجام نشد.')}};
act('runall','در حال اجرای همه‌ی پروفایل‌ها...',async function(){var d=await api('/api/run',{});await load(true);loadUsage();return d});
act('plsave','در حال ذخیره‌ی پلن‌ها...',async function(){var pl={tiers:{},days:{}};['bronze','silver','gold'].forEach(function(k){pl.tiers[k]=$('pl_'+k).value});['m1','m3','m6','y1'].forEach(function(k){pl.days[k]=$('pl_'+k).value});
var d=await api('/api/plans/save',{plans:pl});PL=d.plans;plFill();await load(true);return d});
$('pick').onchange=function(){cur=$('pick').value;fill();if(typeof loadStats==='function')loadStats();show(true,'')};
$('new').onclick=function(){cur='';fillSelect();fill();show(true,'پروفایل جدید: اطلاعات را پر کن و ذخیره بزن.')};
$('del').onclick=async function(){if(!cur||!confirm('این پروفایل حذف شود؟'))return;try{var d=await api('/api/profile/delete',{id:cur});cur='';await load(false);show(true,d.message)}catch(e){show(false,e.message)}};
$('s_tier').onchange=tierSync;
$('s_dur').onchange=function(){durSync();renew()};
$('s_days').oninput=renew;
$('s_renew').onclick=function(){if(durDays()){renew();show(true,'تاریخ پایان از امروز محاسبه شد؛ برای اعمال، «ذخیره» را بزن.')}else show(false,'اول یک مدت اشتراک (مثلاً یک‌ماهه) انتخاب کن.')};
$('feedlist').onchange=function(e){if(e.target.classList&&e.target.classList.contains('fl')){var n=e.target.parentNode.querySelector('.fn');n.style.display=e.target.value==='1'?'':'none'}};
$('addfeed').onclick=function(){feedRow('',false)};
$('feedlist').onclick=function(e){if(e.target.classList&&e.target.classList.contains('fx')){var r=e.target.parentNode;r.parentNode.removeChild(r)}};
$('plats').onclick=async function(e){var t=e.target,act=t.getAttribute&&t.getAttribute('data-activate'),ck=t.getAttribute&&t.getAttribute('data-check'),ts=t.getAttribute&&t.getAttribute('data-test'),id=act||ck||ts;if(!id)return;
if(!cur){show(false,'اول پروفایل را ذخیره کنید.');return}
t.disabled=true;var st=$('status_'+id);if(st)st.textContent=act?'در حال بررسی و فعال‌سازی...':(ck?'در حال بررسی اتصال و دسترسی...':'در حال ارسال پیام آزمایشی...');
try{if(ts){var td=await api('/api/test',{id:cur,platform:id});show(true,td.message);if(st)st.textContent='پیام آزمایشی با موفقیت ارسال شد ✓';}
else {var d=await api('/api/check',{id:cur,platform:id,chat:$('chat_'+id).value,token:$('tok_'+id).value});if(act){$('on_'+id).checked=true;var saved=await api('/api/profile/save',collect());cur=saved.id;await load(true);if(typeof loadStats==='function')loadStats();show(true,d.message+' | پیام‌رسان فعال و تنظیمات ذخیره شد ✓');}else show(true,d.message);if(st)st.textContent=d.message;}
}catch(x){show(false,x.message);if(st)st.textContent='اتصال تأیید نشد: '+x.message;}
t.disabled=false};
$('out').onclick=async function(){await fetch('/logout',{method:'POST'});location.href='/admin'};


function overviewNum(v){return nf(Number(v)||0)}
async function loadOverview(){
 var b=$('overview-body');if(!b)return;
 b.innerHTML='<div class="overview-loading">در حال جمع‌آوری آمار…</div>';
 try{
  var d=await api('/api/overview');
  var rows=Array.isArray(d.rows)?d.rows:[];
  var kp=[
   ['خبر منتشرشده امروز',overviewNum(d.published),'blue','✎'],
   ['منتظر تأیید',overviewNum(d.pending),'amber','⏳'],
   ['در صف انتشار',overviewNum(d.outbox),'violet','☰'],
   ['خطای ارسال',overviewNum(d.sendErrors),'red','!'],
   ['خطای دریافت منبع',overviewNum(d.rssErrors),'red','⚠'],
   ['پروفایل فعال',overviewNum(d.activeProfiles)+' از '+overviewNum(d.profiles),'green','✓'],
   ['منابع فعال',overviewNum(d.totalFeeds),'teal','⇆']
  ];
  var h='<div class="kpi-grid">'+kp.map(function(x){
   return '<div class="kpi '+x[2]+'"><span class="kpi-ic">'+x[3]+'</span><div><b>'+x[1]+'</b><small>'+x[0]+'</small></div></div>';
  }).join('')+'</div>';
  h+='<div class="overview-subhead">وضعیت پروفایل‌ها</div>';
  if(!rows.length)h+='<div class="overview-empty">هنوز پروفایلی ساخته نشده است.</div>';
  h+='<div class="profile-grid">';
  rows.forEach(function(x){
   var status=x.expired?'منقضی':(!x.sessionActive?'خاموش در ربات':(x.enabled?(x.ok?'سالم':'فعال'):'غیرفعال'));
   var cls=x.expired?'off':(!x.sessionActive||!x.enabled?'off':(x.ok?'ok':'idle'));
   var daily=Number(x.daily)||0,used=Number(x.used)||0;
   var pct=daily?Math.max(0,Math.min(100,Math.round(used/daily*100))):0;
   var quota=daily?(overviewNum(used)+' از '+overviewNum(daily)+' خبر امروز'):'سهمیه نامحدود';
   var days=x.expired?'منقضی شده':(x.remainingDays===null||x.remainingDays===undefined?'بدون انقضا':overviewNum(x.remainingDays)+' روز مانده');
   h+='<div class="pcard"><div class="pcard-top"><i class="status-dot '+cls+'"></i><b>'+eh(x.name||'بدون نام')+'</b><span class="badge '+cls+'">'+status+'</span></div>'
    +'<div class="pcard-bar"><i class="'+(pct>=90?'d':(pct>=70?'w':''))+'" style="width:'+pct+'%"></i></div>'
    +'<div class="pcard-meta"><span>'+quota+'</span><span>'+days+'</span></div>'
    +'<div class="pcard-stats"><div><b>'+overviewNum(x.published)+'</b><small>انتشار</small></div><div><b>'+overviewNum(x.pending)+'</b><small>منتظر تأیید</small></div><div><b>'+overviewNum(x.feeds)+'</b><small>منبع</small></div></div>'
    +'<button type="button" class="sec sm pcard-open" data-open-profile="'+eh(x.id)+'">مدیریت این پروفایل</button></div>';
  });
  h+='</div>';
  b.innerHTML=h;
  var updated=$('overview-updated');if(updated)updated.textContent='آمار امروز · '+fa(d.updatedAt);
 }catch(e){
  b.innerHTML='<div class="overview-error">دریافت آمار ناموفق بود: '+eh(e.message)+' <button type="button" class="sec sm" id="overview-retry">تلاش دوباره</button></div>';
  var retry=$('overview-retry');if(retry)retry.onclick=loadOverview;
 }
}
$('overview-body').addEventListener('click',function(e){
 var t=e.target.closest&&e.target.closest('[data-open-profile]');if(!t)return;
 cur=t.getAttribute('data-open-profile');
 fillSelect();
 var pick=$('pick');if(pick)pick.value=cur;
 fill();
 if(typeof loadStats==='function')loadStats();
 if(window.__showPage)window.__showPage('profiles');
});

$('overview-refresh').onclick=loadOverview;
setInterval(function(){if(!document.hidden)loadOverview()},300000);

function cpuChart(series,cfOk,err){
var head='<div class="cf-chart-card" style="margin:12px 0"><div class="cf-chart-head"><b>فشار CPU در ۲۴ ساعت گذشته</b></div>';
if(!cfOk)return head+'<small>برای نمایش نمودار، متغیرهای CF_ACCOUNT_ID و CF_API_TOKEN را در Worker تنظیم کنید.</small></div>';
if(err)return head+'<small>دریافت نمودار ناموفق بود: '+eh(err)+'</small></div>';
if(!series||!series.length)return head+'<small>هنوز داده‌ای برای نمودار ثبت نشده است.</small></div>';
var W=640,H=230,L=44,R=12,T=14,B=30,LIM=10;
var mx=0,sum50=0;series.forEach(function(x){if(x.p99>mx)mx=x.p99;sum50+=x.p50});
var top=Math.max(12,Math.ceil(mx*1.15));
function X(i){return L+(series.length<2?0:i*(W-L-R)/(series.length-1))}
function Y(v){return T+(H-T-B)*(1-Math.min(v,top)/top)}
function pts(k){return series.map(function(x,i){return X(i).toFixed(1)+','+Y(x[k]).toFixed(1)}).join(' ')}
function hm(t){try{return new Date(t).toLocaleTimeString('fa-IR',{hour:'2-digit',minute:'2-digit'})}catch(e){return ''}}
var g='';
for(var k=0;k<=4;k++){var v=top*k/4;g+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+Y(v).toFixed(1)+'" y2="'+Y(v).toFixed(1)+'" stroke="currentColor" stroke-opacity=".12"/><text x="'+(L-6)+'" y="'+(Y(v)+4).toFixed(1)+'" text-anchor="end" font-size="10" fill="currentColor" fill-opacity=".7">'+nf(Math.round(v))+'</text>'}
var xs=[0,Math.floor((series.length-1)/2),series.length-1];
xs.forEach(function(i){g+='<text x="'+X(i).toFixed(1)+'" y="'+(H-10)+'" text-anchor="middle" font-size="10" fill="currentColor" fill-opacity=".7">'+hm(series[i].t)+'</text>'});
g+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+Y(LIM).toFixed(1)+'" y2="'+Y(LIM).toFixed(1)+'" stroke="#e08a00" stroke-width="1.5" stroke-dasharray="6 4"/>';
g+='<text x="'+(W-R)+'" y="'+(Y(LIM)-4).toFixed(1)+'" text-anchor="end" font-size="10" fill="#e08a00">سقف پلن رایگان: ۱۰ms</text>';
g+='<polyline fill="none" stroke="#2f6fed" stroke-width="2" points="'+pts('p50')+'"/><polyline fill="none" stroke="#d64545" stroke-width="2" points="'+pts('p99')+'"/>';
var over=series.filter(function(x){return x.p99>LIM}).length;
var note='<div style="font-size:12px;margin-top:6px"><span style="color:#2f6fed">━ میانه (P50)</span> &nbsp; <span style="color:#d64545">━ P99</span> &nbsp; <span style="color:#e08a00">╌ سقف ۱۰ms</span></div>'+
'<small class="cf-chart-note">بیشینهٔ P99: '+nf(Math.round(mx*10)/10)+' ms | میانگین P50: '+nf(Math.round(sum50/series.length*10)/10)+' ms | بازه‌های بالاتر از ۱۰ms: '+nf(over)+' از '+nf(series.length)+(over?' ⚠ احتمال خطای «Exceeded CPU» در پلن رایگان':'')+'. هر نقطه یک بازهٔ ۱۵ دقیقه‌ای است و آمار برای کل حساب کلودفلر (همهٔ Workerهای آن) است.</small>';
return head+'<svg viewBox="0 0 '+W+' '+H+'" width="100%" role="img" aria-label="نمودار CPU" style="max-width:100%;color:inherit">'+g+'</svg>'+note+'</div>'}
async function loadUsage(){var b=$('ubody');b.textContent='در حال دریافت...';
try{var d=await api('/api/usage');
if(!d.configured){b.innerHTML='<small>اطلاعات مصرف منابع هنوز به سامانه گزارش‌گیری متصل نشده است. پس از تکمیل تنظیمات مدیریتی، آمار واقعی در همین بخش نمایش داده می‌شود.</small>';return}
var w=d.workers||{},st=d.storage||{},d1Used=Number(st.byteCount)||0,d1Limit=500*1024*1024,reqUsed=Number(w.requests)||0,reqLimit=100000;
function usageChart(title,value,limit,unit){var pct=limit?Math.min(100,value/limit*100):0;var usedLabel=unit==='MB'?(value/1048576).toFixed(2):nf(value);var remainingLabel=unit==='MB'?(Math.max(0,limit-value)/1048576).toFixed(2):nf(Math.max(0,limit-value));var limitLabel=unit==='MB'?(limit/1048576).toFixed(2):nf(limit);return '<div class="cf-chart-card"><div class="cf-chart-head"><b>'+title+'</b><strong>'+usedLabel+' '+unit+'</strong></div><div class="cf-chart-track"><i style="width:'+Math.max(value>0?0.6:0,pct)+'%"></i></div><div class="cf-chart-foot"><span>مصرف‌شده: '+pct.toFixed(2)+'٪</span><span>باقی‌مانده: '+remainingLabel+' '+unit+'</span></div><small>سقف پلن رایگان: '+limitLabel+' '+unit+'</small></div>'}
b.innerHTML='<div class="cf-chart-grid">'+usageChart('فضای ذخیره‌سازی D1',d1Used,d1Limit,'MB')+usageChart('درخواست‌های Worker امروز',reqUsed,reqLimit,'درخواست')+'</div>'+cpuChart(d.series,d.cfConfigured,d.seriesError)
+'<div class="cf-mini-metrics"><div><small>تعداد رکوردهای D1</small><b>'+nf(st.keyCount||0)+'</b></div><div><small>خطاهای Worker</small><b>'+nf(w.errors||0)+'</b></div><div><small>زیردرخواست‌ها</small><b>'+nf(w.subrequests||0)+'</b></div><div><small>CPU میانه</small><b>'+nf(w.cpuP50||0)+' ms</b></div><div><small>CPU مقدار P99</small><b>'+nf(w.cpuP99||0)+' ms</b></div></div>'
+'<small class="cf-chart-note">نمودارها مصرف ثبت‌شده را با سقف روزانه/فضایی پلن رایگان مقایسه می‌کنند. اندازه D1 تخمینی و بر اساس مجموع طول کلیدها و مقادیر ذخیره‌شده است. آمار درخواست و CPU فقط در صورت تنظیم Cloudflare Analytics در دسترس است. آمار ردیف‌های خوانده‌شده و نوشته‌شده D1 در این نسخه از API دریافت نمی‌شود و برای آن عددی حدس زده نشده است.</small>'}
catch(e){b.textContent=e.message}}
$('urefresh').onclick=loadUsage;
async function loadErrors(){var host=$('ubody');if(!host)return;var e=$('errbox');if(!e){e=document.createElement('div');e.id='errbox';e.style.marginTop='14px';host.parentNode.appendChild(e)}
try{var d=await api('/api/errors');var l=d.errors||[];e.textContent='';var h=document.createElement('b');h.textContent='گزارش خطاهای اخیر';e.appendChild(h);
if(!l.length){var z=document.createElement('div');z.innerHTML='<small>خطایی ثبت نشده است.</small>';e.appendChild(z);return}
l.slice(0,15).forEach(function(x){var r=document.createElement('div');r.style.cssText='font-size:12px;margin-top:6px;word-break:break-word';r.textContent=new Date(x.at).toLocaleString('fa-IR')+' | '+x.scope+(x.n>1?' ('+x.n+' بار)':'')+' | '+x.msg;e.appendChild(r)});
var c=document.createElement('button');c.type='button';c.textContent='پاک کردن گزارش';c.style.marginTop='8px';c.onclick=async function(){try{await api('/api/errors/clear',{});loadErrors()}catch(x){e.textContent=x.message}};e.appendChild(c)}catch(x){e.textContent=x.message}}
$('urefresh').onclick=function(){loadUsage();loadErrors()};loadErrors();

var SR=7;
function fdd(v){try{return new Date(v+'T12:00:00').toLocaleDateString('fa-IR')}catch(e){return v}}
function sbox(t,v){return '<div class="sb"><b>'+nf(v)+'</b><small>'+t+'</small></div>'}
function sbar(t,v,m){var p=m?Math.min(100,v/m*100):0;return '<div class="ur"><span>'+t+'</span><span>'+nf(v)+'</span></div><div class="bar"><i style="width:'+p+'%"></i></div>'}
async function loadStats(){
var b=$('sbody');
if(!cur){b.innerHTML='<small>اول پروفایل را ذخیره کنید.</small>';return}
b.textContent='در حال دریافت...';
try{
var d=await api('/api/stats?id='+encodeURIComponent(cur));
var days=d.days.slice(-SR),T={s:0,m:0,d:0,e:0,fe:0,x:0,q:0},U={received:0,parsedNews:0,sendAttempts:0,sendSuccess:0,sendFailures:0,contentBytes:0,mediaBytes:0},byF={},byP={},hr=[],i;
for(i=0;i<24;i++)hr.push(0);
days.forEach(function(x){
Object.keys(T).forEach(function(k){T[k]+=x[k]||0});
Object.keys(x.f||{}).forEach(function(f){byF[f]=(byF[f]||0)+x.f[f]});
Object.keys(x.p||{}).forEach(function(q){byP[q]=(byP[q]||0)+x.p[q]});
Object.keys(U).forEach(function(k){U[k]+=(x.u&&x.u[k])||0});
(x.h||[]).forEach(function(v,j){hr[j]+=v||0})});
var h='<div class="g">'+sbox('منتشرشده',T.s)+sbox('با تایید دستی',T.m)+sbox('تکراری ردشده',T.d)+sbox('خطای ارسال',T.e)+sbox('خطای دریافت RSS',T.fe)+sbox('قدیمی/ردشده',T.x)+sbox('رفته به صف تایید',T.q)+'</div>';
 h+='<label>مصرف عملیاتی همین پروفایل (در بازه انتخاب‌شده)</label><div class="g">'+sbox('دریافت محتوا',U.received)+sbox('خبرهای تازه پردازش‌شده',U.parsedNews)+sbox('تلاش ارسال',U.sendAttempts)+sbox('ارسال موفق به مقصدها',U.sendSuccess)+sbox('ارسال ناموفق',U.sendFailures)+sbox('حجم متن پردازش‌شده (تقریبی)',nf(Math.round(U.contentBytes/1024))+' KB')+sbox('حجم رسانه ورودی تلگرام',nf((U.mediaBytes/1048576).toFixed(2))+' MB')+'</div><small>این‌ها آمار عملیاتی قابل انتساب به پروفایل هستند؛ حجم متن تقریبی است و حجم رسانه فقط برای فایل‌هایی است که تلگرام اندازه‌شان را اعلام کرده. این اعداد تفکیک رسمی صورتحساب Cloudflare نیستند. Cloudflare مصرف CPU و درخواست Worker را فقط در سطح حساب/Worker گزارش می‌کند.</small>';
h+='<div class="info">صف انتشار: <b>'+nf(d.outbox)+'</b> خبر | در انتظار تایید: <b>'+nf(d.pending)+'</b> خبر'+(d.limit?' | امروز <b>'+nf(d.used)+'</b> از <b>'+nf(d.limit)+'</b>':' | سهمیه روزانه نامحدود')+(d.remainingDays===null?' | بدون انقضا':' | '+nf(d.remainingDays)+' روز باقی‌مانده')+'</div>';
if(d.queue&&d.queue.length){h+='<small>نوبت انتشار:</small>';d.queue.forEach(function(x){h+='<small>• '+eh(x.title)+'</small>'})}
if(!days.length){h+='<small>هنوز آمار روزانه‌ای ثبت نشده است.</small>'}else{
var mx=1;days.forEach(function(x){mx=Math.max(mx,x.s||0)});
h+='<label>تعداد خبر منتشرشده در هر روز</label>';
days.slice().reverse().forEach(function(x){h+=sbar(fdd(x.day),x.s||0,mx)});
var mh=1;hr.forEach(function(v){mh=Math.max(mh,v)});
h+='<label>ساعت‌های انتشار (به وقت تهران، ۰ تا ۲۳)</label><div class="hr">'+hr.map(function(v,j){return '<i title="'+j+':00 — '+v+'" style="height:'+Math.max(2,v/mh*100)+'%"></i>'}).join('')+'</div>';
var fk=Object.keys(byF).sort(function(a,c){return byF[c]-byF[a]});
if(fk.length){h+='<label>به تفکیک RSS</label>';fk.forEach(function(f){h+=sbar(eh(d.feeds[f]||'RSS حذف‌شده'),byF[f],byF[fk[0]])})}
var pk=Object.keys(byP).sort(function(a,c){return byP[c]-byP[a]});
if(pk.length){h+='<label>به تفکیک پیام‌رسان</label>';pk.forEach(function(q){h+=sbar(eh(d.plats[q]||q),byP[q],byP[pk[0]])})}
}
if(d.sourceLog&&d.sourceLog.length){h+='<label>سلامت انتشار خودکار کانال‌های تلگرام (۱۰۰ مورد اخیر)</label><div class=\"source-log\">';d.sourceLog.slice(0,50).forEach(function(x){var dt=new Date(x.at).toLocaleString('fa-IR');var st=x.status==='success'?'موفق':(x.status==='partial'?'ناقص؛ بعضی مقصدها خطا داشتند':'ناموفق');h+='<div class=\"source-log-row\"><b>'+eh(x.title||'پست کانال')+'</b><small>'+eh(x.source||'')+' · '+eh(dt)+' · '+eh(st)+'</small>';(x.results||[]).forEach(function(r){h+='<small>'+eh(r.label||r.id)+': '+(r.ok?'✅ موفق':'❌ '+eh(r.error||'خطا'))+'</small>'});(x.errors||[]).filter(Boolean).forEach(function(e){h+='<small class=\"source-log-error\">'+eh(e)+'</small>'});h+='</div>'});h+='</div>'}else{h+='<small>هنوز گزارشی از انتشار خودکار کانال‌های مبدا ثبت نشده است.</small>'}b.innerHTML=h}
catch(e){b.textContent=e.message}}
$('sref').onclick=loadStats;
$('srange').onchange=function(){SR=parseInt($('srange').value,10)||7;loadStats()};
  build();
load(false).catch(function(e){show(false,e.message)});
loadUsage();
})();
`;
function styles() {
  return `<style>
:root{color-scheme:light;
--bg:#edf1f6;
--tint:radial-gradient(ellipse at 85% -12%,#d6ebf2 0,transparent 55%),radial-gradient(ellipse at 5% -8%,#e3f2ea 0,transparent 42%);
--panel:#fff;
--panel-2:#f7fafc;
--panel-3:#eff4f8;
--line:#e3eaf0;
--line-2:#cfdbe4;
--txt:#132430;
--txt-2:#3b5361;
--muted:#728796;
--accent:#0c8b86;
--accent-2:#14669f;
--accent-soft:#e4f5f3;
--accent-line:#c8e8e4;
--ok:#12855f;
--warn:#b16b00;
--danger:#c23b32;
--r:14px;
--shadow:0 1px 2px #16303f08,0 10px 26px #16303f0d;
--shadow-2:0 18px 46px #16303f1a;
--field:#fbfdfe;
--ring:0 0 0 3px #0c8b8626}
body[data-theme=dark]{color-scheme:dark;
--bg:#0a1420;
--tint:radial-gradient(ellipse at 85% -12%,#12374a 0,transparent 55%),radial-gradient(ellipse at 5% -8%,#0f2f2b 0,transparent 42%);
--panel:#121f2e;
--panel-2:#17293a;
--panel-3:#0e1a28;
--line:#23374b;
--line-2:#2f4a63;
--txt:#e8f0f8;
--txt-2:#c3d3e1;
--muted:#93a8bb;
--accent:#3ad8ca;
--accent-2:#6cabf2;
--accent-soft:#123a3c;
--accent-line:#1d5150;
--ok:#4fd1a5;
--warn:#f0b357;
--danger:#ff9c94;
--shadow:0 1px 2px #0005,0 12px 30px #0006;
--shadow-2:0 20px 54px #0007;
--field:#0d1a28;
--ring:0 0 0 3px #3ad8ca2e}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;min-height:100vh;background:var(--tint),var(--bg);color:var(--txt);
 font-family:"Vazirmatn","IRANSans",Tahoma,"Segoe UI",Arial,sans-serif;font-size:13px;line-height:1.85;
 -webkit-font-smoothing:antialiased;transition:background .25s,color .25s}
h1{font-size:20px;margin:0 0 12px;color:var(--txt)}
a{color:var(--accent-2)}
a:hover{color:var(--accent)}
.muted{color:var(--muted)}
.box{width:min(calc(100% - 24px),1560px);max-width:1560px;margin:12px auto;padding:16px;
 background:var(--panel);border:1px solid var(--line);border-radius:20px;box-shadow:var(--shadow-2)}
.box.login{width:min(calc(100% - 32px),430px);max-width:430px;margin:max(9vh,40px) auto;padding:26px 24px}
.login h1{text-align:center;font-size:19px;margin-bottom:6px}
.login form{margin-top:14px}
.login .btn{width:100%;margin-top:14px;padding:12px}

/* ---------- top bar ---------- */
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
 padding:12px 16px;margin:0 0 12px;background:var(--panel-2);border:1px solid var(--line);border-radius:16px}
.topbar-title{flex:1;min-width:0}
.topbar-title h1{font-size:16px;margin:0;line-height:1.7}
.topbar-title small{display:block;margin:0;font-size:11px;color:var(--muted)}
.topbar #out{flex:none}
.head,.welcome-strip{display:none!important}

/* ---------- form controls ---------- */
label{display:block;font-size:12px;margin:12px 0 5px;color:var(--txt-2);font-weight:600}
input,select,textarea{width:100%;min-width:0;background:var(--field);border:1px solid var(--line-2);
 border-radius:10px;color:var(--txt);padding:9px 11px;font:inherit;font-size:12.5px;outline:none;
 transition:border-color .15s,box-shadow .15s,background .15s}
textarea{resize:vertical;line-height:1.9}
input:focus,select:focus,textarea:focus{border-color:var(--accent);box-shadow:var(--ring);background:var(--panel)}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:.85}
select{appearance:none;padding-left:30px;
 background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);
 background-position:calc(0% + 13px) calc(50% + 1px),calc(0% + 18px) calc(50% + 1px);
 background-size:5px 5px,5px 5px;background-repeat:no-repeat}
small{display:block;color:var(--muted);font-size:10.5px;line-height:1.8;margin-top:4px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:12px}
.row select{flex:1;min-width:150px}

/* ---------- buttons ---------- */
button{border:0;border-radius:10px;padding:9px 14px;font:inherit;font-size:12.5px;font-weight:600;
 cursor:pointer;background:var(--panel-3);color:var(--txt);white-space:nowrap;
 transition:transform .14s,box-shadow .14s,background .14s,color .14s,border-color .14s}
button:hover{transform:translateY(-1px);box-shadow:0 6px 14px #16303f1f}
button:active{transform:translateY(0);box-shadow:none}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.55;cursor:progress;transform:none;box-shadow:none}
.btn{background:linear-gradient(135deg,#0c9a94,#0b6f8a);color:#fff;box-shadow:0 6px 16px #0c8b8633}
.btn:hover{background:linear-gradient(135deg,#0aa8a1,#0b6f8a)}
.sec{background:var(--accent-soft);color:var(--accent);border:1px solid var(--accent-line)}
.sec:hover{color:var(--accent);border-color:var(--accent);box-shadow:0 6px 14px #0c8b861f}
.ghost{background:transparent;color:var(--txt-2);border:1px solid var(--line-2)}
.ghost:hover{color:var(--danger);border-color:var(--danger);box-shadow:none}
.sm{padding:5px 10px;font-size:11px;border-radius:8px}
form .btn{width:100%;margin-top:16px}
.msg{font-size:12px;margin:10px 0;min-height:18px;overflow-wrap:anywhere;color:var(--ok)}
.msg.err{color:var(--danger)}
.msg.ok{color:var(--ok)}
.info{font-size:11.5px;color:var(--muted);border-top:1px dashed var(--line);padding:8px 0}
.info b{color:var(--txt);font-weight:600}

/* ---------- cards ---------- */
.card{border:1px solid var(--line);border-radius:var(--r);padding:13px 15px;margin-top:12px;
 background:var(--panel);min-width:0;box-shadow:var(--shadow)}
.ch{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;
 margin:0 0 9px;padding-bottom:8px;border-bottom:1px solid var(--line)}
.ch>b{font-size:13.5px;color:var(--txt);font-weight:700}
.ch>span{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.ch select{width:auto;padding:4px 26px 4px 8px;font-size:11.5px}
.tg{display:flex;gap:8px;align-items:center;margin:0;font-size:13px;font-weight:600}
input[type=checkbox]{appearance:auto;-webkit-appearance:checkbox;width:16px;height:16px;min-width:16px;margin:0;padding:0;border:0;background:none;accent-color:var(--accent);cursor:pointer}

/* ---------- guide ---------- */
.guide{background:var(--panel-2);border:1px solid var(--line);border-radius:var(--r);padding:2px 14px;margin:0}
.guide summary{cursor:pointer;padding:10px 0;font-size:12.5px;color:var(--txt)}
.gs{border-top:1px solid var(--line);margin-top:2px}
.gs summary{cursor:pointer;padding:9px 0;font-size:12.5px;color:var(--txt-2)}
.gb{font-size:12px;color:var(--txt-2);padding:0 2px 10px}
.gb ol,.gb ul{margin:6px 0;padding-right:20px}
.gb li{margin:5px 0}
.gb code{background:var(--panel-3);border:1px solid var(--line);border-radius:5px;padding:1px 5px;
 direction:ltr;unicode-bidi:embed;font-size:11px;color:var(--txt)}

/* ---------- destinations ---------- */
#plats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px;margin-top:10px}
#plats>.card{margin:0;padding:13px 14px;background:var(--panel-2)}
#plats .ch{align-items:flex-start;padding-bottom:7px}
#plats .ch>span{gap:6px;justify-content:flex-end}
#plats .ch .tg{padding-top:2px}
#plats .ch .tg b{font-size:14px}
#plats .ch button{font-size:10.5px;padding:4px 8px}
#plats small{line-height:1.7}
#plats .muted{padding:7px 9px;border-radius:8px;background:var(--panel-3);border:1px dashed var(--line-2);
 margin:8px 0 10px;min-height:32px;font-size:11px}

/* ---------- pending queue ---------- */
.pending-source{border:1px solid var(--line);border-radius:11px;margin-top:10px;overflow:hidden;background:var(--panel-2)}
.pending-source-head{display:flex;justify-content:space-between;gap:8px;padding:8px 11px;
 background:var(--accent-soft);color:var(--txt);font-size:12px;font-weight:600}
.pending-source-head span{color:var(--muted);font-size:10px;font-weight:400}
.pending-item{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;padding:11px;border-top:1px solid var(--line)}
.pending-item-main{min-width:0;flex:1}
.pending-item-main>b{font-size:12px;display:block;color:var(--txt)}
.pending-item-main small{overflow-wrap:anywhere}
.pending-item-main p{font-size:11.5px;color:var(--txt-2);margin:6px 0 0;white-space:pre-wrap}
.pending-actions{display:flex;gap:6px;flex-wrap:wrap;flex:none}
.pending-success{color:var(--ok)!important}
.pending-fail{color:var(--danger)!important}
.empty-pending{padding:16px;text-align:center;color:var(--muted);font-size:11.5px;
 border:1px dashed var(--line-2);border-radius:10px}

/* ---------- sources ---------- */
.source-manager{margin-top:0;padding:13px 14px}
.source-route-manager{margin-top:12px;padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--panel-2)}
.source-route-options{display:grid;gap:9px;margin-top:10px}
.source-route-card{padding:10px 11px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.source-route-title{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px;font-size:12px}
.source-route-title code{direction:ltr;overflow-wrap:anywhere;background:var(--panel-3);border:1px solid var(--line);
 border-radius:5px;padding:1px 6px;font-size:11px}
.source-route-checks{display:flex;flex-wrap:wrap;gap:8px 16px}
.source-route-checks label{display:flex;align-items:center;gap:6px;margin:0;font-weight:500;font-size:11.5px;color:var(--txt-2)}
.source-route-checks input{width:15px;height:15px;min-width:15px;padding:0}
.source-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.source-grid>div{min-width:0}
.source-hook-box{margin-top:12px;padding:11px 12px;border:1px dashed var(--line-2);border-radius:12px;background:var(--panel-2)}
.hook-urls{display:grid;gap:7px;overflow-wrap:anywhere;font-size:12px}
.hook-urls code{display:block;padding:8px 10px;background:var(--panel-3);border:1px solid var(--line);
 border-radius:8px;user-select:all;direction:ltr;text-align:left;color:var(--txt-2)}
.pill,.source-manager .pill{font-size:10.5px;padding:3px 9px;border-radius:20px;font-weight:600;
 background:var(--accent-soft);color:var(--accent);border:1px solid var(--accent-line)}

/* ---------- feed rows ---------- */
#feedlist{display:grid;gap:8px}
.fr{display:flex;gap:6px;align-items:center;flex-wrap:wrap;background:var(--panel-2);
 border:1px solid var(--line);border-radius:11px;padding:8px 9px}
.fr .fu{flex:1 1 100%;min-width:0}
.fr .fl{width:130px;flex:none}
.fr .fn{flex:1;min-width:110px;width:auto}
.fr .fm{width:122px;flex:none}
.fr .ft{width:74px;flex:none}
.fr select,.fr input{font-size:11.5px;padding:7px 9px}
.fr select{padding-left:26px}
.fr .fx{flex:none;background:transparent;border:1px solid var(--line-2);color:var(--danger);padding:6px 9px;font-size:11px}
.fr .fx:hover{border-color:var(--danger);color:var(--danger)}

/* ---------- stats ---------- */
.bottom-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px;align-items:start}
.bottom-grid>.card{margin:0}
.bar{height:8px;background:var(--panel-3);border:1px solid var(--line);border-radius:6px;overflow:hidden;margin:4px 0}
.bar i{display:block;height:100%;background:linear-gradient(90deg,var(--accent),var(--accent-2))}
.bar i.w{background:linear-gradient(90deg,#f0b357,#e08a00)}
.bar i.d{background:linear-gradient(90deg,#f07a72,#d34b42)}
.ur{display:flex;justify-content:space-between;gap:10px;font-size:11.5px;color:var(--txt-2);margin-top:9px}
.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px;margin-top:4px}
.sb{background:var(--panel-2);border:1px solid var(--line);border-radius:10px;padding:8px;text-align:center}
.sb b{display:block;font-size:16px;color:var(--txt);font-variant-numeric:tabular-nums}
.hr{display:flex;gap:2px;align-items:flex-end;height:56px;direction:ltr;margin-top:6px}
.hr i{flex:1;background:linear-gradient(180deg,var(--accent),var(--accent-2));min-height:2px;border-radius:3px 3px 0 0}
.pi{border-top:1px solid var(--line);padding:9px 0}
.pt{font-size:12.5px;font-weight:700;color:var(--txt)}
.pi a{color:var(--accent-2)}

/* ---------- admin layout ---------- */
.admin-layout{display:block;min-width:0}
.admin-content{display:block;min-width:0}
.identity-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:8px}
.compact-field{min-width:0}
.compact-field label{margin:6px 0 4px}
.compact-field input{height:40px;padding:8px 11px;font-size:12.5px}
.compact-field small{margin-top:3px}
#pname,#owner{max-width:100%}
#s_daily,#s_days{max-width:240px}
#s_exp{max-width:260px}

/* ---------- overview ---------- */
.overview-card{background:var(--panel);border:1px solid var(--line);border-radius:16px;
 padding:14px 16px;margin:0;box-shadow:var(--shadow)}
.overview-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.overview-head>div{display:grid;gap:1px}
.overview-head b{font-size:14px;color:var(--txt)}
.overview-head small{font-size:10.5px;color:var(--muted);margin:0}
.overview-body{display:grid;gap:12px}
.overview-subhead{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:var(--txt);margin:2px 0}
.overview-subhead:after{content:"";flex:1;height:1px;background:var(--line)}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px}
.kpi{display:flex;align-items:center;gap:10px;padding:10px 11px;border-radius:13px;
 background:var(--panel-2);border:1px solid var(--line);min-width:0;
 transition:border-color .15s,transform .15s,box-shadow .15s}
.kpi:hover{border-color:var(--accent-line);box-shadow:var(--shadow);transform:translateY(-1px)}
.kpi-ic{flex:none;width:36px;height:36px;border-radius:11px;display:grid;place-items:center;
 font-size:16px;color:#fff;background:linear-gradient(135deg,#2f8fe6,#1c6fc4);box-shadow:0 4px 10px #2f8fe62e}
.kpi.amber .kpi-ic{background:linear-gradient(135deg,#f2b64c,#e08a00)}
.kpi.violet .kpi-ic{background:linear-gradient(135deg,#a58bf5,#7a5fe0)}
.kpi.red .kpi-ic{background:linear-gradient(135deg,#ef8079,#d34b42)}
.kpi.green .kpi-ic{background:linear-gradient(135deg,#28c393,#0f9a6c)}
.kpi.teal .kpi-ic{background:linear-gradient(135deg,#22a8bd,#0f7f95)}
.kpi b{display:block;font-size:21px;line-height:1.25;color:var(--txt);font-weight:800;font-variant-numeric:tabular-nums}
.kpi small{display:block;margin:0;font-size:10.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.profile-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(270px,100%),1fr));gap:10px}
.pcard{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:13px;
 background:var(--panel-2);border:1px solid var(--line);min-width:0;transition:border-color .15s,box-shadow .15s}
.pcard:hover{border-color:var(--accent-line);box-shadow:var(--shadow)}
.pcard-top{display:flex;align-items:center;gap:8px;min-width:0}
.pcard-top b{flex:1;min-width:0;font-size:12.5px;color:var(--txt);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badge{padding:2px 9px;border-radius:20px;font-size:10px;font-weight:600;white-space:nowrap;
 background:var(--accent-soft);color:var(--accent);border:1px solid var(--accent-line)}
.badge.off{background:var(--panel-3);color:var(--muted);border-color:var(--line-2)}
.badge.idle{background:#fdf3dd;color:#a8690a;border-color:#f2ddb0}
body[data-theme=dark] .badge.idle{background:#3a2f14;color:#f0c574;border-color:#4d3f1c}
.pcard-bar{height:6px;border-radius:6px;background:var(--panel-3);overflow:hidden}
.pcard-bar i{display:block;height:100%;border-radius:6px;background:linear-gradient(90deg,var(--accent),#0bba91)}
.pcard-bar i.w{background:linear-gradient(90deg,#f0b357,#e08a00)}
.pcard-bar i.d{background:linear-gradient(90deg,#f07a72,#d34b42)}
.pcard-meta{display:flex;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--muted)}
.pcard-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.pcard-stats>div{text-align:center;padding:6px 4px;border-radius:9px;background:var(--panel);border:1px solid var(--line)}
.pcard-stats b{display:block;font-size:16px;color:var(--txt);font-variant-numeric:tabular-nums}
.pcard-stats small{margin:0;font-size:9.5px;color:var(--muted)}
.pcard-open{width:100%;align-self:stretch}
.status-dot{width:8px;height:8px;border-radius:50%;background:var(--ok);flex:none;box-shadow:0 0 0 3px #4fd1a526}
.status-dot.off{background:#8b9aa8;box-shadow:0 0 0 3px #8b9aa822}
.status-dot.idle{background:#e6ad4a;box-shadow:0 0 0 3px #e6ad4a26}
.status-dot.ok{background:var(--ok);box-shadow:0 0 0 3px #4fd1a526}
.overview-loading,.overview-empty,.overview-error{padding:14px;border:1px dashed var(--line-2);
 border-radius:11px;color:var(--muted);font-size:11.5px;text-align:center}
.overview-error{color:var(--danger)}
.overview-error button{margin-right:8px}
.source-log{max-height:360px;overflow:auto;border:1px solid var(--line);border-radius:9px;padding:7px;background:var(--panel-2)}
.source-log-row{padding:8px 4px;border-bottom:1px solid var(--line);font-size:11.5px}
.source-log-row:last-child{border-bottom:0}
.source-log-row b,.source-log-row small{display:block}
.source-log-row small{margin-top:3px;color:var(--muted)}
.source-log-row .source-log-error{color:var(--danger)}
.overview-profiles{margin-top:12px;border-top:1px solid var(--line);padding-top:9px}
.overview-profile{display:flex;justify-content:space-between;align-items:center;gap:12px;
 padding:7px 2px;border-bottom:1px solid var(--line)}
.overview-profile:last-child{border-bottom:0}
.overview-profile-name{display:flex;align-items:center;gap:7px;min-width:0}
.overview-profile-name b{font-size:11px;color:var(--txt);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.overview-profile-name small{margin:0;font-size:9.5px;color:var(--muted)}
.overview-profile-stats{display:flex;gap:12px;flex:none;color:var(--muted);font-size:10px}
.overview-metrics{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px}
.metric{min-width:0;padding:10px;border:1px solid var(--line);border-radius:11px;
 background:var(--panel-2);position:relative;overflow:hidden}
.metric:before{content:"";position:absolute;inset:0 auto 0 0;width:3px;background:var(--accent)}
.metric.amber:before{background:#e6ad4a}
.metric.violet:before{background:#9c83f5}
.metric.red:before{background:#e36b73}
.metric.green:before{background:#48c99b}
.metric small{display:block;font-size:10px;color:var(--muted);white-space:nowrap;overflow:hidden;
 text-overflow:ellipsis;margin:0}
.metric b{display:block;font-size:20px;line-height:1.4;margin-top:2px;color:var(--txt);font-variant-numeric:tabular-nums}

/* ---------- usage charts ---------- */
.cf-chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin:12px 0}
.cf-chart-card{border:1px solid var(--line);border-radius:14px;padding:14px;background:var(--panel-2);min-width:0}
.cf-chart-head{display:flex;justify-content:space-between;gap:10px;align-items:center;margin-bottom:12px}
.cf-chart-head b{font-size:13px;color:var(--txt)}
.cf-chart-head strong{font-size:12.5px;direction:ltr;white-space:nowrap;color:var(--txt)}
.cf-chart-track{height:12px;border-radius:99px;background:var(--panel-3);border:1px solid var(--line);overflow:hidden}
.cf-chart-track i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#3b82f6,#14b8a6)}
.cf-chart-foot{display:flex;justify-content:space-between;gap:8px;margin-top:8px;font-size:11.5px;color:var(--muted)}
.cf-chart-card>small,.cf-chart-note{display:block;margin-top:8px;color:var(--muted);font-size:11px;line-height:1.8}
.cf-mini-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:9px;margin:12px 0}
.cf-mini-metrics>div{padding:10px 11px;border-radius:12px;background:var(--panel-3);border:1px solid var(--line);
 display:flex;flex-direction:column;gap:4px}
.cf-mini-metrics small{font-size:10.5px;color:var(--muted)}
.cf-mini-metrics b{font-size:16px;color:var(--txt);font-variant-numeric:tabular-nums}

/* ---------- dashboard shell ---------- */
.dashboard-shell{display:grid;grid-template-columns:252px minmax(0,1fr);grid-template-areas:"nav view";
 gap:14px;align-items:start;width:100%;min-width:0;direction:rtl}
.dashboard-sidebar{grid-area:nav;position:sticky;top:12px;align-self:start;display:flex;flex-direction:column;
 gap:12px;min-width:0;padding:14px;background:var(--panel-2);border:1px solid var(--line);
 border-radius:16px;box-shadow:var(--shadow);z-index:5}
.dashboard-view{grid-area:view;min-width:0;width:100%}
.dashboard-home{display:grid;gap:12px}
.sidebar-brand{display:grid;justify-items:center;gap:4px;text-align:center;padding:2px 2px 12px;border-bottom:1px solid var(--line)}
.brand-avatar{display:grid;place-items:center;width:60px;height:60px;border-radius:50%;overflow:hidden;
 background:var(--accent-soft);border:2px solid var(--panel);box-shadow:0 4px 12px #16303f1f}
.brand-avatar svg{display:block;width:100%;height:100%}
.sidebar-brand>b{font-size:13.5px;color:var(--txt)}
.sidebar-brand>small{margin:0;font-size:10px;color:var(--muted)}
.theme-toggle{display:flex;align-items:center;justify-content:center;gap:7px;margin-top:6px;
 padding:6px 11px;border:1px solid var(--line-2);border-radius:9px;background:var(--panel);
 color:var(--txt-2);font-size:11px;font-weight:600;box-shadow:none}
.theme-toggle:hover{color:var(--accent);border-color:var(--accent);box-shadow:none;transform:none}
.sidebar-nav{display:grid;gap:5px;width:100%;min-width:0}
.sidebar-link{display:flex;align-items:center;gap:9px;width:100%;min-width:0;padding:9px 10px;
 border:1px solid transparent;border-radius:11px;background:transparent;color:var(--txt-2);
 text-align:right;font-size:11.5px;font-weight:600;line-height:1.6;white-space:normal;box-shadow:none}
.sidebar-link>span:nth-child(2){flex:1;min-width:0}
.sidebar-icon{display:grid;place-items:center;flex:0 0 26px;width:26px;height:26px;border-radius:8px;
 background:var(--panel);border:1px solid var(--line);color:var(--accent);font-size:13px}
.sidebar-link>i{font-style:normal;color:var(--muted);opacity:.7}
.sidebar-link:hover{background:var(--panel);border-color:var(--line);color:var(--txt);transform:none;box-shadow:none}
.sidebar-link.active{background:var(--accent-soft);border-color:var(--accent-line);color:var(--accent)}
.sidebar-link.active .sidebar-icon{background:var(--accent);border-color:transparent;color:#fff}
.sidebar-foot{display:flex;align-items:center;gap:7px;padding-top:9px;border-top:1px solid var(--line);
 color:var(--muted);font-size:10px}
.live-dot{width:7px;height:7px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 3px #16b88726}

/* ---------- hero + shortcuts ---------- */
.dash-hero{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:space-between;
 gap:14px;padding:18px 20px;border-radius:16px;color:#fff;
 background:linear-gradient(120deg,#0a8b85 0%,#0f6f8f 55%,#155a86 100%);box-shadow:0 12px 28px #0a6f7526}
.dash-hero:after{content:"";position:absolute;inset:auto -40px -80px auto;width:220px;height:220px;
 border-radius:50%;background:#ffffff1a}
.dash-hero h2{margin:0;font-size:18px;color:#fff;letter-spacing:-.2px}
.dash-hero p{margin:3px 0 0;font-size:11.5px;color:#dff4f4}
.dash-hero .dash-date{position:relative;z-index:1;background:#ffffff26;border:1px solid #ffffff3d;color:#fff;
 padding:6px 12px;border-radius:20px;font-size:11px;white-space:nowrap}
.shortcut-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:9px}
.shortcut{display:flex;align-items:center;gap:10px;text-align:right;padding:11px 12px;border-radius:13px;
 background:var(--panel-2);border:1px solid var(--line);color:var(--txt);box-shadow:var(--shadow);min-width:0}
.shortcut:hover{border-color:var(--accent-line);box-shadow:var(--shadow-2);transform:translateY(-1px)}
.shortcut b{display:block;font-size:12px;color:var(--txt)}
.shortcut small{display:block;margin:1px 0 0;font-size:10px;color:var(--muted);line-height:1.6}
.sc-ic{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;color:#fff;font-size:15px}
.sc-ic.blue{background:linear-gradient(135deg,#3a95ea,#1f6fc0)}
.sc-ic.teal{background:linear-gradient(135deg,#22a8bd,#0f7f95)}
.sc-ic.orange{background:linear-gradient(135deg,#f4ab2f,#dd8400)}
.sc-ic.green{background:linear-gradient(135deg,#22c08e,#0f9a6c)}

/* ---------- accordion sections ---------- */
.admin-section{border:1px solid var(--line);border-radius:16px;margin:0 0 10px;background:var(--panel);
 overflow:hidden;box-shadow:var(--shadow)}
.admin-section[hidden],.dashboard-home[hidden]{display:none!important}
.admin-section>summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;
 gap:12px;padding:13px 16px;font-size:13.5px;font-weight:700;color:var(--txt);background:var(--panel);
 user-select:none;transition:background .15s}
.admin-section>summary:hover{background:var(--panel-2)}
.admin-section>summary::-webkit-details-marker{display:none}
.admin-section>summary span{display:flex;align-items:center;gap:9px}
.admin-section>summary i{font-style:normal;color:var(--muted);font-size:16px;transition:transform .18s}
.admin-section[open]>summary i{transform:rotate(180deg)}
.admin-section-body{padding:12px 15px 14px;border-top:1px solid var(--line);animation:sectionIn .18s ease-out}
.admin-section-body>.card{margin-top:10px}
.admin-section-body>label:first-child{margin-top:2px}
.admin-section-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}
.admin-section-grid>.card{margin:0}
@keyframes sectionIn{from{opacity:.6;transform:translateY(-3px)}to{opacity:1;transform:none}}

/* ---------- responsive ---------- */
@media(max-width:1100px){
 .dashboard-shell{grid-template-columns:215px minmax(0,1fr);gap:12px}
 .kpi-grid{grid-template-columns:repeat(auto-fit,minmax(135px,1fr))}
 .overview-metrics{grid-template-columns:repeat(4,minmax(0,1fr))}
}
@media(max-width:860px){
 .dashboard-shell{grid-template-columns:190px minmax(0,1fr);gap:10px}
 .dashboard-sidebar{padding:11px}
 .sidebar-link{padding:8px;font-size:10.5px}
 .admin-section-grid,.bottom-grid,#plats,.identity-grid,.source-grid{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:760px){
 html,body{max-width:100%;overflow-x:hidden;-webkit-text-size-adjust:100%}
 .box{width:calc(100% - 12px);margin:6px auto;padding:10px;border-radius:14px}
 .topbar{padding:10px 12px;border-radius:13px}
 .topbar-title h1{font-size:14px}
 .dashboard-shell{display:flex;flex-direction:column;gap:9px}
 .dashboard-sidebar{position:relative;top:auto;order:-1;width:100%;padding:10px 12px;gap:8px;box-shadow:none}
 .sidebar-brand{display:flex;flex-direction:row;justify-content:flex-start;align-items:center;gap:9px;
  text-align:right;padding:0 0 8px}
 .brand-avatar{width:38px;height:38px;flex:0 0 38px;border-width:1px}
 .sidebar-brand>b{font-size:12px}
 .sidebar-brand>small{display:none}
 .theme-toggle{margin:0 auto 0 0;padding:5px 8px;font-size:10px}
 .sidebar-nav{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
 .sidebar-link{min-height:42px;padding:7px 8px;font-size:11px}
 .sidebar-icon{width:23px;height:23px;flex-basis:23px}
 .sidebar-link>i{display:none}
 .dash-hero{flex-direction:column;align-items:flex-start;padding:15px 16px}
 .shortcut-row{grid-template-columns:repeat(2,minmax(0,1fr))}
 .kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 .kpi{padding:9px;gap:7px}
 .kpi-ic{width:32px;height:32px;font-size:14px}
 .kpi b{font-size:19px}
 .profile-grid{grid-template-columns:minmax(0,1fr)}
 .overview-profile{align-items:flex-start;flex-direction:column;gap:4px}
 .overview-profile-stats{padding-right:15px;flex-wrap:wrap;gap:7px 12px}
 .admin-section>summary{padding:12px 13px;font-size:13px}
 .admin-section-body{padding:10px 11px}
 .card,.overview-card,.admin-section{border-radius:12px}
 .card{padding:11px 12px}
 .ch{align-items:flex-start}
 input,select,textarea{font-size:16px;min-height:44px}
 textarea{min-height:96px}
 button,.btn,.sec,.ghost{min-height:42px;max-width:100%;touch-action:manipulation}
 .row>*{min-width:0;flex:1 1 auto}
 .fr .fl,.fr .fm,.fr .ft{width:auto;flex:1 1 90px}
 .pending-item{flex-direction:column;gap:9px}
 .pending-actions{width:100%}
 .pending-actions button{flex:1 1 100px}
 .source-route-checks{gap:10px}
 .hook-urls,.hook-urls code,.source-route-title code{overflow-wrap:anywhere;word-break:break-word}
 .source-log{max-width:100%;overflow-x:auto}
 .cf-chart-grid{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:420px){
 .box{padding:9px}
 .shortcut-row{grid-template-columns:minmax(0,1fr)}
 .sidebar-link{padding:7px 6px;font-size:10px}
 .sidebar-icon{width:21px;height:21px;flex-basis:21px}
 .overview-metrics{gap:6px}
 .metric b{font-size:17px}
}
@media(prefers-reduced-motion:reduce){
 *{transition:none!important;animation:none!important;scroll-behavior:auto!important}
}
</style>`;
}
__name(styles, "styles");
export {
  worker_default as default
};