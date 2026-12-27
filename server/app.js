import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { extname, join, normalize, sep } from 'node:path';
import { createSms } from './sms.js';
import { TakenError } from './store.js';
import { bookingText, createTelegram } from './telegram.js';
import { addDays, allSites, applySettings, checkBooking, cleanPhone, daysBetween, isDate, quote, refundRate, today, zoneOf } from '../public/js/rules.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
};
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const SESSION_MS = 12 * 3600_000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** 손님에게 돌려줄 항목만 추립니다. */
const publicView = (b) => ({
  code: b.code, status: b.status, site: b.site, from: b.date_from, to: b.date_to,
  people: b.people, total: b.total, name: b.name, refundRate: b.refund_rate,
});

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function limiter() {
  const hits = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.until < t) hits.delete(k); }, 60_000).unref();
  return (key, max, ms) => {
    const t = Date.now();
    let h = hits.get(key);
    if (!h || h.until < t) hits.set(key, h = { n: 0, until: t + ms });
    if (++h.n > max) throw new HttpError(429, '요청이 너무 많습니다. 잠시 뒤 다시 시도해 주세요.');
  };
}

async function readJson(req, max = 10_000) {
  // JSON만 받아서 다른 사이트의 폼 전송(CSRF)을 막습니다.
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'JSON 요청만 받습니다.');
  let size = 0; const parts = [];
  for await (const p of req) {
    size += p.length;
    if (size > max) throw new HttpError(413, '요청이 너무 큽니다.');
    parts.push(p);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(parts).toString()); } catch { /* 아래에서 처리 */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '요청 형식이 올바르지 않습니다.');
  return body;
}

export function createApp({ store, config: base, publicDir, adminPassword = '', telegram = createTelegram(), sms = createSms(), trustProxy = false, ipHeader = 'x-forwarded-for' }) {
  const limit = limiter();
  // 관리자가 저장한 설정은 DB에 있고, config.json은 처음 값과 사진 정보를 맡습니다.
  const saved = store.settings();
  let config = saved ? applySettings(base, saved) : base;
  const sessions = new Map();
  const hash = (s) => createHash('sha256').update(String(s)).digest();

  const session = (req) => {
    const id = /(?:^|;\s*)admin=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    if (!id || !(sessions.get(id) > Date.now())) throw new HttpError(401, '로그인이 필요합니다.');
    return id;
  };
  const range = (from, to, max) => {
    if (!isDate(from) || !isDate(to) || from >= to || daysBetween(from, to) > max)
      throw new HttpError(400, '날짜 범위가 올바르지 않습니다.');
  };
  const findBooking = (body, ip) => {
    limit(`find:${ip}`, 20, 600_000);
    const b = store.find(String(body.code ?? '').trim().toUpperCase(), cleanPhone(body.phone));
    if (!b) throw new HttpError(404, '예약 번호와 연락처가 맞는 예약이 없습니다.');
    return b;
  };

  const routes = {
    'GET /config.json': () => ({ ...config, smsVerify: sms.on }),

    'POST /api/verify/send': async ({ req, ip }) => {
      if (!sms.on) throw new HttpError(404, '문자 인증을 쓰지 않습니다.');
      const phone = cleanPhone((await readJson(req)).phone);
      limit(`sms-ip:${ip}`, 10, 3600_000);
      limit(`sms-phone:${phone}`, 6, 3600_000);
      return sms.start(phone, config.name);
    },

    'POST /api/verify/check': async ({ req, ip }) => {
      if (!sms.on) throw new HttpError(404, '문자 인증을 쓰지 않습니다.');
      const { phone, code } = await readJson(req);
      limit(`sms-check:${ip}`, 40, 600_000);
      return sms.check(cleanPhone(phone), String(code ?? '').trim());
    },

    'GET /api/availability': ({ url }) => {
      const [from, to] = [url.searchParams.get('from'), url.searchParams.get('to')];
      range(from, to, 400);
      return { booked: store.booked(from, to) };
    },

    'POST /api/bookings': async ({ req, ip }) => {
      const body = await readJson(req);
      const error = checkBooking(config, body);
      if (error) throw new HttpError(400, error);
      if (sms.on && !sms.verified(body.verifyToken, cleanPhone(body.phone))) throw new HttpError(403, '휴대폰 인증을 해 주세요.');
      limit(`book:${ip}`, 10, 600_000);
      const row = store.create({
        site: body.site, from: body.from, to: body.to, people: body.people,
        total: quote(config, body).total, // 금액은 항상 서버가 계산합니다.
        name: body.name.trim(), phone: cleanPhone(body.phone),
        car: String(body.car ?? '').trim(), memo: String(body.memo ?? '').trim(),
      });
      sms.use(body.verifyToken);
      telegram.notify(bookingText(config, row, '새 예약이 들어왔습니다'));
      return publicView(row);
    },

    'POST /api/bookings/find': async ({ req, ip }) => publicView(findBooking(await readJson(req), ip)),

    'POST /api/bookings/cancel': async ({ req, ip }) => {
      const b = findBooking(await readJson(req), ip);
      if (b.status === 'cancelled') throw new HttpError(409, '이미 취소된 예약입니다.');
      if (b.date_from < today()) throw new HttpError(409, '입실일이 지난 예약은 전화로 문의해 주세요.');
      store.cancel(b.id, refundRate(config, b.date_from));
      const row = store.get(b.id);
      telegram.notify(bookingText(config, row, '손님이 예약을 취소했습니다'));
      return publicView(row);
    },

    'POST /api/admin/login': async ({ req, res, ip }) => {
      if (!adminPassword) throw new HttpError(503, 'ADMIN_PASSWORD가 설정되지 않아 관리자 기능이 꺼져 있습니다.');
      limit(`login:${ip}`, 8, 600_000);
      const { password } = await readJson(req);
      if (!timingSafeEqual(hash(password), hash(adminPassword))) throw new HttpError(401, '비밀번호가 맞지 않습니다.');
      const id = randomBytes(32).toString('hex');
      for (const [k, until] of sessions) if (until < Date.now()) sessions.delete(k);
      sessions.set(id, Date.now() + SESSION_MS);
      const secure = trustProxy && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `admin=${id}; HttpOnly; SameSite=Strict; Path=/api/admin; Max-Age=${SESSION_MS / 1000}${secure}`);
      return { ok: true };
    },

    'POST /api/admin/logout': ({ req }) => { sessions.delete(session(req)); return { ok: true }; },

    'GET /api/admin/bookings': ({ req }) => { session(req); return { bookings: store.list(addDays(today(), -30)) }; },

    'POST /api/admin/confirm': async ({ req }) => {
      session(req);
      if (!store.confirm(Number((await readJson(req)).id))) throw new HttpError(409, '입금 대기 상태인 예약이 아닙니다.');
      return { ok: true };
    },

    'POST /api/admin/cancel': async ({ req }) => {
      session(req);
      if (!store.cancel(Number((await readJson(req)).id), null)) throw new HttpError(409, '이미 취소된 예약입니다.');
      return { ok: true };
    },

    'GET /api/admin/telegram': ({ req }) => { session(req); return telegram.status(); },

    'GET /api/admin/sms': ({ req }) => { session(req); return sms.status(); },

    'POST /api/admin/sms-test': async ({ req }) => {
      session(req);
      if (!sms.on) throw new HttpError(409, '문자 발송 업체의 환경변수를 넣고 서버를 다시 켜 주세요.');
      try { await sms.start(cleanPhone((await readJson(req)).phone), config.name); }
      catch (e) { throw new HttpError(e.status ?? 500, e.status === 502 ? `발송 실패: ${sms.status().last.error}` : e.message); }
      return { ok: true };
    },

    'POST /api/admin/notify-test': async ({ req }) => {
      session(req);
      if (!telegram.on) throw new HttpError(409, 'TELEGRAM_BOT_TOKEN과 TELEGRAM_CHAT_ID를 환경변수에 넣고 서버를 다시 켜 주세요.');
      limit('notify-test', 20, 600_000);
      const text = String((await readJson(req)).text ?? '').trim().slice(0, 500);
      try { await telegram.send(text || `${config.name} 예약 알림이 연결되었습니다.`); } catch (e) { throw new HttpError(502, e.message); }
      return { ok: true };
    },

    'POST /api/admin/config': async ({ req }) => {
      session(req);
      const body = await readJson(req, 60_000);
      let next;
      try { next = applySettings(base, body); } catch (e) { throw new HttpError(400, e.message); }
      const kept = allSites(next);
      const busy = allSites(config).filter((s) => !kept.includes(s) && store.hasNights(s, today()));
      if (busy.length) throw new HttpError(409, `${busy.join(', ')} 자리에 남은 예약이 있어 줄일 수 없습니다. 예약을 먼저 정리해 주세요.`);
      store.saveSettings(body);
      config = next;
      return config;
    },

    'POST /api/admin/block': async ({ req }) => {
      session(req);
      const { site, from, to, memo } = await readJson(req);
      if (!zoneOf(config, site)) throw new HttpError(400, '없는 자리입니다.');
      range(from, to, 365);
      store.create({ site, from, to, memo: String(memo ?? '').slice(0, 300) }, 'blocked');
      return { ok: true };
    },
  };

  async function serveFile(pathname, res) {
    let path;
    try { path = normalize(decodeURIComponent(pathname)); } catch { throw new HttpError(400, '잘못된 주소입니다.'); }
    if (path === '/') path = '/index.html';
    if (path === '/admin.html') throw new HttpError(404, '페이지를 찾을 수 없습니다.'); // 관리자 주소는 /admin 하나만
    if (path === '/admin') path = '/admin.html';
    const file = join(publicDir, path);
    const type = TYPES[extname(file)];
    if (!type || path.includes('\0') || !file.startsWith(publicDir + sep)) throw new HttpError(404, '페이지를 찾을 수 없습니다.');
    let data = await readFile(file).catch(() => { throw new HttpError(404, '페이지를 찾을 수 없습니다.'); });
    // 검색 엔진과 공유 화면에도 바꾼 상호가 보이게 합니다.
    if (path === '/index.html') data = data.toString().replaceAll(base.name, () => escapeHtml(config.name));
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': type === 'image/jpeg' ? 'public, max-age=604800' : 'no-cache' });
    res.end(data);
  }

  return http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    try {
      const url = new URL(req.url, 'http://localhost');
      const ip = (trustProxy && req.headers[ipHeader]?.split(',').at(-1).trim()) || req.socket.remoteAddress;
      const route = routes[`${req.method} ${url.pathname}`];
      if (route) {
        const data = await route({ req, res, url, ip });
        res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(data));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(404, '없는 주소입니다.');
      await serveFile(url.pathname, res);
    } catch (e) {
      const status = e instanceof TakenError ? 409 : e.status ?? 500;
      const error = e instanceof TakenError ? '방금 다른 예약이 들어온 날짜입니다. 다른 자리나 날짜를 골라 주세요.'
        : status === 500 ? '서버에 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.' : e.message;
      if (status === 500) console.error(e);
      res.writeHead(status, { 'Content-Type': TYPES['.json'] });
      res.end(JSON.stringify({ error }));
    }
  });
}
