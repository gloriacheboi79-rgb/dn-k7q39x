// DAY ONE notification server (Cloudflare Worker)
// Paste this whole file into your Worker. It needs:
//   - a KV namespace bound with the variable name DB
//   - a Cron Trigger set to: * * * * *   (every minute)
// It makes its own push keys the first time it runs. No secrets to set.

const ALLOWED_ORIGINS = ["https://gloriacheboi79-rgb.github.io"];
const SUBJECT = "https://gloriacheboi79-rgb.github.io/dn-k7q39x/";
const MAX_ITEMS = 200;
const MAX_DEVICES = 10;

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const okOrigin = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
    if (!env.DB) return json({ error: "KV namespace not connected. Bind it with the variable name DB." }, 500);

    if (req.method === "GET" && path === "/") return json({ ok: true, app: "DAY ONE notifications" });
    if (req.method === "GET" && path === "/key") {
      const v = await vapid(env);
      return json({ key: v.pub });
    }
    if (req.method !== "POST") return json({ error: "Not found" }, 404);
    if (!okOrigin) return json({ error: "Not allowed from this address" }, 403);

    let b;
    try { b = await req.json(); } catch (e) { return json({ error: "Bad request" }, 400); }
    if (!b || typeof b.id !== "string" || !/^[a-z0-9]{8,40}$/i.test(b.id) || typeof b.sec !== "string" || b.sec.length < 16 || b.sec.length > 100)
      return json({ error: "Bad device" }, 400);
    const k = "dev:" + b.id;
    const cur = await env.DB.get(k, "json");
    if (cur && cur.sec !== b.sec) return json({ error: "Wrong device key" }, 403);

    if (path === "/off") {
      await env.DB.delete(k);
      await setIdx(env, (await getIdx(env)).filter((x) => x !== b.id));
      return json({ ok: true });
    }
    if (path === "/sync") {
      const sub = cleanSub(b.sub);
      if (!sub) return json({ error: "Bad subscription" }, 400);
      const items = cleanItems(b.items);
      await env.DB.put(k, JSON.stringify({ sec: b.sec, sub, items, upd: Date.now() }));
      const idx = await getIdx(env);
      if (!idx.includes(b.id)) {
        idx.push(b.id);
        await setIdx(env, idx.slice(-MAX_DEVICES));
      }
      return json({ ok: true, count: items.length });
    }
    if (path === "/test") {
      if (!cur) return json({ error: "Not set up yet" }, 404);
      const r = await sendPush(env, cur.sub, { title: "DAY ONE 🔔", body: "Notifications are working. You’ll hear from me at the right times.", url: "./#today", tag: "test" });
      if (r === 404 || r === 410) {
        await env.DB.delete(k);
        return json({ error: "This phone’s notification permission has expired. Turn notifications on again." }, 410);
      }
      return json({ ok: r >= 200 && r < 300, status: r });
    }
    return json({ error: "Not found" }, 404);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env, event.scheduledTime || Date.now()));
  },
};

// Sends everything due in this minute. No writes needed, so nothing is sent twice.
async function tick(env, when) {
  const minute = Math.floor(when / 60000);
  const idx = await getIdx(env);
  for (const id of idx) {
    const d = await env.DB.get("dev:" + id, "json");
    if (!d || !Array.isArray(d.items)) continue;
    const due = d.items.filter((i) => Math.floor(i.at / 60000) === minute);
    for (const it of due) {
      const r = await sendPush(env, d.sub, it);
      if (r === 404 || r === 410) {
        await env.DB.delete("dev:" + id);
        await setIdx(env, (await getIdx(env)).filter((x) => x !== id));
        break;
      }
    }
  }
}

async function getIdx(env) {
  const v = await env.DB.get("idx", "json");
  return Array.isArray(v) ? v : [];
}
async function setIdx(env, a) {
  await env.DB.put("idx", JSON.stringify(a));
}

function str(x, n) {
  return typeof x === "string" ? x.slice(0, n) : "";
}
function cleanSub(s) {
  if (!s || typeof s.endpoint !== "string" || !/^https:\/\//.test(s.endpoint) || !s.keys) return null;
  const p = str(s.keys.p256dh, 200), a = str(s.keys.auth, 100);
  if (!p || !a) return null;
  return { endpoint: s.endpoint.slice(0, 1000), keys: { p256dh: p, auth: a } };
}
function cleanItems(a) {
  if (!Array.isArray(a)) return [];
  const now = Date.now();
  return a
    .filter((i) => i && typeof i.at === "number" && isFinite(i.at) && i.at > now - 120000 && i.at < now + 15 * 864e5)
    .slice(0, MAX_ITEMS)
    .map((i) => ({
      at: Math.round(i.at),
      title: str(i.title, 120) || "DAY ONE",
      body: str(i.body, 300),
      url: /^\.\/#[a-z]{0,12}$/.test(i.url || "") ? i.url : "./",
      tag: str(i.tag, 60),
      badge: typeof i.badge === "number" && i.badge >= 0 && i.badge < 1000 ? Math.floor(i.badge) : undefined,
    }));
}

// ---------- Web Push (VAPID + aes128gcm, RFC 8291 / 8292) ----------
let VAPID_CACHE = null;
async function vapid(env) {
  if (VAPID_CACHE) return VAPID_CACHE;
  let v = await env.DB.get("vapid", "json");
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    v = { jwk, pub: b64u(raw) };
    await env.DB.put("vapid", JSON.stringify(v));
  }
  VAPID_CACHE = v;
  return v;
}

async function sendPush(env, sub, msg) {
  try {
    const v = await vapid(env);
    const ep = new URL(sub.endpoint);
    const aud = ep.protocol + "//" + ep.host;
    const jwt = await vapidJwt(v.jwk, aud);
    const payload = new TextEncoder().encode(JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.tag, badge: msg.badge }));
    const body = await encrypt(payload, unb64u(sub.keys.p256dh), unb64u(sub.keys.auth));
    const r = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        "Authorization": "vapid t=" + jwt + ", k=" + v.pub,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "TTL": "1800",
        "Urgency": "high",
      },
      body,
    });
    return r.status;
  } catch (e) {
    return 0;
  }
}

async function vapidJwt(jwk, aud) {
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ typ: "JWT", alg: "ES256" });
  const claims = enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT });
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(head + "." + claims)));
  return head + "." + claims + "." + b64u(sig);
}

async function hkdf(salt, ikm, info, bits) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bits));
}

async function encrypt(plain, uaPub, authSecret) {
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const te = new TextEncoder();
  const keyInfo = cat(te.encode("WebPush: info\0"), uaPub, asPub);
  const ikm = await hkdf(authSecret, shared, keyInfo, 256);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 128);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 96);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, cat(plain, new Uint8Array([2]))));
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPub.length;
  return cat(header, asPub, ct);
}

function cat(...a) {
  const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n);
  let p = 0;
  for (const x of a) { o.set(x, p); p += x.length; }
  return o;
}
function b64u(u8) {
  let s = "";
  for (const c of u8) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const b = atob(s), o = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i);
  return o;
}

export const _test = { encrypt, vapidJwt, vapid, b64u, unb64u, tick };
