import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { openStore } from './store.js';
import { createTelegram } from './telegram.js';
import { addDays, today } from '../public/js/rules.js';

const publicDir = resolve(import.meta.dirname, '../public');
const config = JSON.parse(readFileSync(resolve(publicDir, 'config.json'), 'utf8'));
const from = addDays(today(), 10);
const guest = { site: 'A1', from, to: addDays(from, 2), people: 2, name: '홍길동', phone: '01012345678', memo: '비밀 메모', consent: true };
const listen = (s) => new Promise((r) => s.listen(0, () => r(`http://localhost:${s.address().port}`)));
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ok()); };

async function setup(t, reply) {
  const got = [];
  const fake = http.createServer(async (req, res) => {
    let s = ''; for await (const p of req) s += p;
    got.push({ url: req.url, ...JSON.parse(s) });
    const [status, body] = reply?.(got.length, req.url) ?? [200, { ok: true }];
    if (!status) return; // 응답하지 않는 서버
    res.writeHead(status); res.end(JSON.stringify(body));
  });
  const telegram = createTelegram({ token: 'TOKEN', chatId: '-100', base: await listen(fake), retryMs: 5 });
  const app = createApp({ store: openStore(':memory:'), config, publicDir, adminPassword: 'pw', telegram });
  const base = await listen(app);
  t.after(() => { for (const s of [app, fake]) { s.close(); s.closeAllConnections(); } });
  const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });
  return { got, post, base };
}

test('예약과 손님 취소를 이름과 함께 알리고, 연락처와 요청 사항은 보내지 않는다', async (t) => {
  const { got, post } = await setup(t);
  const { code } = await (await post('/api/bookings', guest)).json();
  await until(() => got.length === 1);
  assert.deepEqual([got[0].url, got[0].chat_id], ['/botTOKEN/sendMessage', '-100']);
  assert.match(got[0].text, /새 예약[^]*A1[^]*2박[^]*2명/);
  assert.ok(got[0].text.includes(code));
  assert.equal((await post('/api/bookings', guest)).status, 409);
  await post('/api/bookings/cancel', { code, phone: guest.phone });
  await until(() => got.length === 2);
  assert.match(got[1].text, /취소[^]*환불률: 100%/);
  for (const m of got) assert.doesNotMatch(m.text, /1234|비밀/);
  for (const m of got) assert.match(m.text, /예약자: 홍길동/);
});

test('텔레그램이 응답하지 않아도 예약은 바로 접수된다', async (t) => {
  const { post } = await setup(t, () => [0]);
  const start = Date.now();
  assert.equal((await post('/api/bookings', guest)).status, 200);
  assert.ok(Date.now() - start < 1000);
});

test('일시 오류는 다시 보내고, 설정 오류는 다시 보내지 않는다', async (t) => {
  const a = await setup(t, (n) => (n < 3 ? [500, {}] : null));
  await a.post('/api/bookings', guest);
  await until(() => a.got.length === 3);
  const b = await setup(t, () => [401, { ok: false }]);
  await b.post('/api/bookings', guest);
  await until(() => b.got.length === 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(b.got.length, 1);
});

test('시험 알림은 관리자만 보내고, 실패 이유를 알려 준다', async (t) => {
  const { got, post } = await setup(t, (n) => (n === 2 ? [400, { ok: false }] : null));
  assert.equal((await post('/api/admin/notify-test', {})).status, 401);
  const cookie = (await post('/api/admin/login', { password: 'pw' })).headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/admin/notify-test', {}, cookie)).status, 200);
  const bad = await post('/api/admin/notify-test', {}, cookie);
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error, /TELEGRAM_CHAT_ID/);
  assert.equal(got.length, 2);
  assert.equal(createTelegram({ token: '', chatId: '1' }).on, false);
});

test('연결 상태: 대화방 번호가 틀리면 봇이 찾은 방을 보여 주고 토큰은 숨긴다', async (t) => {
  const { post, base } = await setup(t, (n, url) => url.endsWith('getMe') ? [200, { ok: true, result: { username: 'camp_bot' } }]
    : url.endsWith('getChat') ? [400, { ok: false, description: 'Bad Request: chat not found' }]
    : [200, { ok: true, result: [{ message: { chat: { id: -55, title: '예약방' } } }, { message: { chat: { id: -55, title: '예약방' } } }] }]);
  assert.equal((await fetch(base + '/api/admin/telegram')).status, 401);
  const cookie = (await post('/api/admin/login', { password: 'pw' })).headers.get('set-cookie').split(';')[0];
  const s = await (await fetch(base + '/api/admin/telegram', { headers: { cookie } })).json();
  assert.deepEqual([s.bot, s.chat, s.rooms], ['camp_bot', null, [{ id: '-55', name: '예약방' }]]);
  assert.match(s.error, /chat not found/);
  assert.doesNotMatch(JSON.stringify(s), /TOKEN"|TOKEN\//);
});

test('값에 따옴표, 공백, bot이 섞여도 바르게 보낸다', async (t) => {
  const urls = [];
  const fake = http.createServer((req, res) => { urls.push(req.url); res.end('{"ok":true}'); });
  const base = await listen(fake);
  t.after(() => { fake.close(); fake.closeAllConnections(); });
  await createTelegram({ token: ' "bot12:AB_c-d" ', chatId: "'5'", base }).send('x');
  assert.deepEqual(urls, ['/bot12:AB_c-d/sendMessage']);
});
