'use strict';

const crypto = require('crypto');
const cloudbase = require('@cloudbase/node-sdk');

const ALLOWED = new Set([
  'https://qinkaibao.github.io',
  'https://menghui1995-xiaocun.r8ctsft66b.chatgpt.site'
]);
const TTL = 90000;
const SEAT = 45000;
const ROOMS = 'mh95_rooms';
const LIMITS = 'mh95_room_limits';

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const token = () => crypto.randomBytes(24).toString('hex');
const goodCode = (v) => typeof v === 'string' && /^\d{6,12}$/.test(v);
const goodToken = (v) => typeof v === 'string' && /^[a-f0-9]{48}$/.test(v);

function safeState(s) {
  if (!s || typeof s.scene !== 'string' || !/^[a-zA-Z]{1,32}$/.test(s.scene) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return null;
  const a = s.avatar || {};
  const clean = (v) => (typeof v === 'string' && /^[a-zA-Z0-9-]{1,25}$/.test(v) ? v : '');
  return {
    scene: s.scene,
    x: Math.max(0.09, Math.min(0.91, s.x)),
    y: Math.max(0.57, Math.min(0.94, s.y)),
    dir: ['up', 'down', 'left', 'right'].includes(s.dir) ? s.dir : 'down',
    frame: [0, 1, 2].includes(s.frame) ? s.frame : 0,
    avatar: {
      gender: clean(a.gender),
      outfit: clean(a.outfit),
      hair: clean(a.hair),
      hairColor: clean(a.hairColor),
      shoes: clean(a.shoes)
    },
    umbrella: !!s.umbrella,
    wet: Math.max(0, Math.min(1, Number(s.wet) || 0)),
    playing: s.playing === true,
    day: Math.min(50000, Math.max(1, Number(s.day) || 1)),
    time: Math.min(1440, Math.max(0, Number(s.time) || 0))
  };
}

function normalizeHeaders(event) {
  const raw = event && (event.headers || event.headerParameters) || {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k == null) continue;
    out[String(k).toLowerCase()] = Array.isArray(v) ? String(v[0] || '') : String(v == null ? '' : v);
  }
  return out;
}

function getMethod(event) {
  const method = (
    event && (
      event.httpMethod ||
      event.method ||
      (event.requestContext && (event.requestContext.httpMethod || (event.requestContext.http && event.requestContext.http.method)))
    )
  ) || 'POST';
  return String(method).toUpperCase();
}

function clientIp(event, headers) {
  const forwarded = headers['x-forwarded-for'] || headers['x-real-ip'] || '';
  const first = forwarded.split(',')[0].trim();
  if (first) return first;
  const ctx = event && event.requestContext || {};
  return ctx.sourceIp || (ctx.identity && ctx.identity.sourceIp) || ctx.http && ctx.http.sourceIp || 'unknown';
}

function readBody(event) {
  if (event == null) return '';
  let body = event.body;
  if (body == null) return '';
  if (typeof body === 'object') return body;
  if (event.isBase64Encoded || event.isBase64Encoded === 'true') {
    body = Buffer.from(String(body), 'base64').toString('utf8');
  }
  return body;
}

function docData(res) {
  if (!res) return null;
  const data = res.data;
  if (Array.isArray(data)) return data[0] || null;
  if (data && typeof data === 'object' && Object.keys(data).length) return data;
  return null;
}

function getApp() {
  return cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });
}

function respond(origin, data, status = 200) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-methods': 'POST,GET,OPTIONS',
    'access-control-allow-headers': 'content-type',
    'cache-control': 'no-store',
    'vary': 'Origin'
  };
  if (ALLOWED.has(origin)) headers['access-control-allow-origin'] = origin;
  return {
    isBase64Encoded: false,
    statusCode: status,
    headers,
    body: JSON.stringify(data)
  };
}

async function getDoc(col, id, tx) {
  const res = await tx.collection(col).doc(id).get();
  return docData(res);
}

function roomDoc(row, patch) {
  const next = Object.assign({}, row || {}, patch);
  delete next._id;
  return next;
}

async function saveRoom(tx, id, row, patch) {
  await tx.collection(ROOMS).doc(id).set(roomDoc(row, patch));
}

async function withTransaction(db, fn) {
  let lastErr;
  for (let i = 0; i < 3; i++) {
    const tx = await db.startTransaction();
    try {
      const out = await fn(tx);
      await tx.commit();
      return out;
    } catch (err) {
      try { await tx.rollback(); } catch (_) {}
      lastErr = err;
      const msg = String((err && (err.message || err.code)) || err);
      if (/conflict|TRANSACTION|duplicate|CONFLICT|concurrent/i.test(msg) && i < 2) continue;
      throw err;
    }
  }
  throw lastErr;
}

async function checkLimit(db, ip, now) {
  const key = hash('mh95-limit:' + String(ip || 'unknown') + ':' + Math.floor(now / 60000));
  const attempts = await withTransaction(db, async (tx) => {
    const row = await getDoc(LIMITS, key, tx);
    const next = row && typeof row.attempts === 'number' ? row.attempts + 1 : 1;
    await tx.collection(LIMITS).doc(key).set({
      attempts: next,
      expires: now + 120000
    });
    return next;
  });
  return attempts;
}

async function maybeCleanup(db, now) {
  if (Math.random() >= 0.01) return;
  const _ = db.command;
  try {
    await db.collection(ROOMS).where({ host_seen: _.lt(now - TTL * 3) }).remove();
  } catch (_) {}
  try {
    await db.collection(LIMITS).where({ expires: _.lt(now) }).remove();
  } catch (_) {}
}

async function handlePost(event, headers, result) {
  let app, db;
  try {
    app = getApp();
    db = app.database();
  } catch (_) {
    return result({ error: '房间数据库尚未连接' }, 503);
  }

  const raw = readBody(event);
  let text;
  if (typeof raw === 'string') text = raw;
  else {
    try { text = JSON.stringify(raw); } catch { return result({ error: 'invalid' }, 400); }
  }
  if (text.length > 5000) return result({ error: 'invalid' }, 400);

  let b;
  try {
    b = typeof raw === 'object' && raw && typeof raw !== 'string' ? raw : JSON.parse(text);
  } catch {
    return result({ error: 'invalid' }, 400);
  }
  if (!goodCode(b.code)) return result({ error: '请输入有效密码' }, 400);

  const id = hash('mh95:' + b.code);
  const now = Date.now();
  const state = safeState(b.state);

  try {
    if (b.action === 'create' || b.action === 'join') {
      if (!state) return result({ error: '无效角色状态' }, 400);
      const attempts = await checkLimit(db, clientIp(event, headers), now);
      if (attempts > 20) return result({ error: '尝试次数过多，请稍后再试' }, 429);
      const t = token();
      const th = hash(t);

      if (b.action === 'create') {
        const created = await withTransaction(db, async (tx) => {
          const row = await getDoc(ROOMS, id, tx);
          if (row && row.host_seen >= now - TTL) return false;
          await saveRoom(tx, id, null, {
            host_token: th,
            host_state: state,
            host_seen: now,
            guest_token: null,
            guest_state: null,
            guest_seen: null,
            host_claps: 0,
            guest_claps: 0
          });
          return true;
        });
        if (!created) return result({ error: '此密码已经有人创建房间，请换一个密码' }, 409);
        return result({ token: t, role: 'host', remote: null });
      }

      const joined = await withTransaction(db, async (tx) => {
        const row = await getDoc(ROOMS, id, tx);
        if (!row || row.host_seen <= now - TTL || (row.guest_token && row.guest_seen >= now - SEAT)) return null;
        await saveRoom(tx, id, row, {
          guest_token: th,
          guest_state: state,
          guest_seen: now,
          guest_claps: 0
        });
        return { host_state: row.host_state, host_claps: row.host_claps || 0 };
      });
      if (!joined) return result({ error: '房间不存在、密码错误或房间已满' }, 404);
      return result({ token: t, role: 'guest', remote: joined.host_state, claps: joined.host_claps });
    }

    if (!goodToken(b.token) || !['host', 'guest'].includes(b.role)) return result({ error: '连接已失效' }, 401);
    const th = hash(b.token);
    const host = b.role === 'host';
    const own = host ? 'host' : 'guest';
    const other = host ? 'guest' : 'host';

    if (b.action === 'leave') {
      await withTransaction(db, async (tx) => {
        const row = await getDoc(ROOMS, id, tx);
        if (!row) return;
        if (host) {
          if (row.host_token === th) await tx.collection(ROOMS).doc(id).remove();
        } else if (row.guest_token === th) {
          await saveRoom(tx, id, row, {
            guest_token: null,
            guest_state: null,
            guest_seen: null
          });
        }
      });
      return result({ ok: true });
    }

    if (b.action !== 'sync' || !state) return result({ error: 'invalid' }, 400);

    const row = await withTransaction(db, async (tx) => {
      const cur = await getDoc(ROOMS, id, tx);
      if (!cur || cur[own + '_token'] !== th || cur.host_seen <= now - TTL) return null;
      const clapsField = own + '_claps';
      const patch = {};
      patch[own + '_state'] = state;
      patch[own + '_seen'] = now;
      patch[clapsField] = (cur[clapsField] || 0) + (b.clap === true ? 1 : 0);
      await saveRoom(tx, id, cur, patch);
      return {
        remote_state: cur[other + '_state'] || null,
        remote_seen: cur[other + '_seen'] || 0,
        claps: cur[other + '_claps'] || 0
      };
    });
    if (!row) return result({ error: '房间已关闭或你已离开，请重新加入' }, 410);
    const remote = row.remote_state && row.remote_seen > now - SEAT ? row.remote_state : null;
    maybeCleanup(db, now).catch(() => {});
    return result({ remote, claps: row.claps || 0 });
  } catch (err) {
    console.error('room-relay-error', err && err.message ? err.message : err);
    return result({ error: '房间服务暂时不可用' }, 503);
  }
}

exports.main = async (event = {}, context) => {
  const headers = normalizeHeaders(event);
  const origin = headers.origin || '';
  const result = (data, status = 200) => respond(origin, data, status);
  const method = getMethod(event);

  if (method === 'OPTIONS') return result({ ok: ALLOWED.has(origin) }, ALLOWED.has(origin) ? 200 : 403);
  if (method === 'GET') {
    let database = false;
    try {
      getApp().database();
      database = true;
    } catch (_) {}
    return result({ ok: true, service: '梦回1995 双人房间', version: 1, database });
  }
  if (method !== 'POST') return result({ error: 'not found' }, 404);
  if (!ALLOWED.has(origin)) return result({ error: 'origin' }, 403);
  return handlePost(event, headers, result);
};
