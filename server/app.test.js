import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { openStore } from './store.js';
import { addDays, applySettings, checkRange, quote, refundRate, today } from '../public/js/rules.js';

const publicDir = resolve(import.meta.dirname, '../public');
const config = JSON.parse(readFileSync(resolve(publicDir, 'config.json'), 'utf8'));
const from = addDays(today(), 10);
const guest = { site: 'A1', from, to: addDays(from, 2), people: 5, name: '홍길동', phone: '010-0000-0000', consent: true };

async function start(t, options) {
  const store = openStore(':memory:');
  const app = createApp({ store, config, publicDir, adminPassword: 'secret', ...options });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { app.close(); app.closeAllConnections(); store.close(); });
  const base = `http://localhost:${app.address().port}`;
  return async (path, body, headers = {}) => {
    const r = await fetch(base + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
}

test('요금: 평일, 주말, 공휴일 전날, 추가 인원', () => {
  // 2027-01-07 목, 08 금, 09 토
  const q = quote(config, { site: 'A1', from: '2027-01-07', to: '2027-01-10', people: 5 });
  assert.deepEqual([q.plain, q.peak, q.extra, q.total], [1, 2, 30000, 60000 + 160000 + 30000]);
  assert.equal(quote(config, { site: 'B1', from: '2027-05-04', to: '2027-05-05', people: 2 }).total, 70000);
});

test('기간 검증과 환불률', () => {
  const now = '2027-01-01';
  assert.equal(checkRange(config, '2027-01-02', '2027-01-03', now), null);
  for (const [a, b] of [['2026-12-31', '2027-01-02'], ['2027-01-03', '2027-01-03'], ['2027-01-02', '2027-01-09'], ['2027-06-01', '2027-06-02'], ['2027-02-30', '2027-03-01']])
    assert.ok(checkRange(config, a, b, now), `${a}~${b}`);
  assert.deepEqual(['2027-01-08', '2027-01-07', '2027-01-02', '2027-01-01'].map((d) => refundRate(config, d, now)), [100, 50, 20, 0]);
});

test('겹치는 예약은 막고, 퇴실일 입실은 허용', async (t) => {
  const call = await start(t);
  const made = await call('/api/bookings', { ...guest, total: 1 });
  assert.equal(made.status, 200);
  assert.equal(made.body.total, quote(config, guest).total, '손님이 보낸 금액은 무시');
  assert.equal((await call('/api/bookings', { ...guest, from: addDays(from, 1), to: addDays(from, 3) })).status, 409);
  assert.equal((await call('/api/bookings', { ...guest, from: guest.to, to: addDays(guest.to, 1) })).status, 200);
});

test('동시에 들어온 예약은 하나만 성공', async (t) => {
  const call = await start(t);
  const all = await Promise.all(Array.from({ length: 8 }, () => call('/api/bookings', guest)));
  assert.equal(all.filter((r) => r.status === 200).length, 1);
});

test('조회와 취소는 번호와 연락처가 모두 맞아야 하고, 취소하면 자리가 풀린다', async (t) => {
  const call = await start(t);
  const { body: { code } } = await call('/api/bookings', guest);
  assert.equal((await call('/api/bookings/find', { code, phone: '01099999999' })).status, 404);
  assert.equal((await call('/api/bookings/find', { code: code.toLowerCase(), phone: '01000000000' })).body.site, 'A1');
  const c = await call('/api/bookings/cancel', { code, phone: '01000000000' });
  assert.deepEqual([c.body.status, c.body.refundRate], ['cancelled', 100]);
  assert.equal((await call('/api/bookings/cancel', { code, phone: '01000000000' })).status, 409);
  assert.equal((await call('/api/bookings', guest)).status, 200);
});

test('관리자: 로그인, 입금 확인, 막기', async (t) => {
  const call = await start(t);
  assert.equal((await call('/api/admin/bookings')).status, 401);
  assert.equal((await call('/api/admin/block', { site: 'B1', from, to: addDays(from, 1) })).status, 401);
  assert.equal((await call('/api/admin/login', { password: 'no' })).status, 401);
  const { cookie } = await call('/api/admin/login', { password: 'secret' });
  const { body: made } = await call('/api/bookings', guest);
  assert.equal((await call('/api/admin/confirm', { id: 1 }, { cookie })).status, 200);
  assert.equal((await call('/api/bookings/find', { code: made.code, phone: guest.phone })).body.status, 'confirmed');
  assert.equal((await call('/api/admin/block', { site: 'B1', from, to: addDays(from, 1) }, { cookie })).status, 200);
  assert.equal((await call('/api/bookings', { ...guest, site: 'B1' })).status, 409);
});

test('잘못된 요청은 거절', async (t) => {
  const call = await start(t);
  for (const bad of [{ consent: false }, { site: 'Z9' }, { people: 99 }, { people: '5' }, { name: ' ' }, { phone: '12' }, { from: 'x' }])
    assert.equal((await call('/api/bookings', { ...guest, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await call('/api/bookings', guest, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await call('/..%2fpackage.json')).status, 404);
});

const settings = () => ({ ...structuredClone(config), zones: config.zones.map((z) => ({ ...z, count: z.sites.length })) });

test('설정: 로그인해야 바꿀 수 있고, 바꾼 요금과 상호가 바로 쓰인다', async (t) => {
  const call = await start(t);
  const s = settings();
  s.name = '바다 <캠핑>'; s.bankAccount = '은행 000'; s.zones[0].weekday = s.zones[0].weekend = 90000; s.zones[1].count = 7;
  assert.equal((await call('/api/admin/config', s)).status, 401);
  const { cookie } = await call('/api/admin/login', { password: 'secret' });
  assert.equal((await call('/api/admin/config', s, { cookie })).status, 200);
  const now = (await call('/config.json')).body;
  assert.deepEqual([now.name, now.zones[1].sites.at(-1), now.zones[0].photo], ['바다 <캠핑>', 'B7', config.zones[0].photo]);
  assert.equal((await call('/api/bookings', { ...guest, people: 2 })).body.total, 180000);
});

test('설정: 예약이 남은 자리는 없앨 수 없고, 잘못된 값은 거절', async (t) => {
  const call = await start(t);
  const { cookie } = await call('/api/admin/login', { password: 'secret' });
  await call('/api/bookings', { ...guest, site: 'A4' });
  const s = settings(); s.zones[0].count = 3;
  assert.equal((await call('/api/admin/config', s, { cookie })).status, 409);
  for (const bad of [{ name: '' }, { extraPerson: -1 }, { checkIn: '25:00' }, { peakDates: ['2027-02-30'] }, { zones: [] }, { refund: [{ days: 1, rate: 200 }] }])
    assert.equal((await call('/api/admin/config', { ...settings(), ...bad }, { cookie })).status, 400, JSON.stringify(bad));
  assert.deepEqual(applySettings(config, settings()).zones.map((z) => z.sites), config.zones.map((z) => z.sites));
});

test('프록시가 알려 준 손님 IP별로 요청 횟수를 센다', async (t) => {
  const call = await start(t, { trustProxy: true, ipHeader: 'x-real-ip' });
  const login = (ip) => call('/api/admin/login', { password: 'no' }, { 'x-real-ip': ip });
  for (let i = 0; i < 8; i++) assert.equal((await login('1.1.1.1')).status, 401);
  assert.equal((await login('1.1.1.1')).status, 429);
  assert.equal((await login('2.2.2.2')).status, 401);
});

test('관리자 화면은 /admin으로만 열리고 홈페이지에는 링크가 없다', async (t) => {
  const app = createApp({ store: openStore(':memory:'), config, publicDir });
  await new Promise((r) => app.listen(0, r));
  t.after(() => { app.close(); app.closeAllConnections(); });
  const get = (p) => fetch(`http://localhost:${app.address().port}${p}`);
  assert.equal((await get('/admin')).status, 200);
  assert.equal((await get('/admin.html')).status, 404);
  assert.doesNotMatch(await (await get('/')).text(), /admin/i);
  const login = await fetch(`http://localhost:${app.address().port}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":""}' });
  assert.equal(login.status, 503, '비밀번호가 없으면 로그인 자체가 꺼짐');
});
