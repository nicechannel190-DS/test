import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.js';
import { createSms } from './sms.js';
import { openStore } from './store.js';
import { addDays, today } from '../public/js/rules.js';

const publicDir = resolve(import.meta.dirname, '../public');
const config = JSON.parse(readFileSync(resolve(publicDir, 'config.json'), 'utf8'));
const from = addDays(today(), 10), phone = '01012345678';
const guest = { site: 'A1', from, to: addDays(from, 1), people: 2, name: '홍길동', phone, consent: true };
const SOLAPI = { SOLAPI_API_KEY: 'key', SOLAPI_API_SECRET: 'secret', SOLAPI_SENDER: '041-000-0000' };
const TWILIO = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_VERIFY_SERVICE_SID: 'VA1' };
const listen = (s) => new Promise((r) => s.listen(0, () => r(`http://localhost:${s.address().port}`)));

async function fakeServer(t, reply = () => [200, {}]) {
  const got = [];
  const s = http.createServer(async (req, res) => {
    let body = ''; for await (const p of req) body += p;
    got.push({ url: req.url, auth: req.headers.authorization, body });
    const [status, data] = reply(req.url, body);
    res.writeHead(status); res.end(JSON.stringify(data));
  });
  const base = await listen(s);
  t.after(() => { s.close(); s.closeAllConnections(); });
  return { got, base };
}
async function site(t, sms) {
  const app = createApp({ store: openStore(':memory:'), config, publicDir, adminPassword: 'pw', sms });
  const base = await listen(app);
  t.after(() => { app.close(); app.closeAllConnections(); });
  return async (path, body) => {
    const r = await fetch(base + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
}
const codeOf = (got) => /인증번호 (\d{6})/.exec(JSON.parse(got.at(-1).body).messages[0].text)[1];

test('솔라피: 인증해야 예약되고, 인증은 그 번호로 한 번만 쓸 수 있다', async (t) => {
  const { got, base } = await fakeServer(t);
  const call = await site(t, createSms({ env: SOLAPI, base }));
  assert.equal((await call('/config.json')).body.smsVerify, true);
  assert.equal((await call('/api/bookings', guest)).status, 403);
  assert.equal((await call('/api/verify/send', { phone: '0411234567' })).status, 400);
  assert.equal((await call('/api/verify/send', { phone: '010-1234-5678' })).status, 200);
  const [, date, salt, sig] = /apiKey=key, date=(.+), salt=(.+), signature=(.+)$/.exec(got[0].auth);
  assert.equal(sig, createHmac('sha256', 'secret').update(date + salt).digest('hex'));
  assert.deepEqual([JSON.parse(got[0].body).messages[0].to, JSON.parse(got[0].body).messages[0].from], [phone, '0410000000']);
  assert.equal((await call('/api/verify/send', { phone })).status, 429, '1분 안에 다시 받기');
  const code = codeOf(got), wrong = code === '000000' ? '111111' : '000000';
  assert.equal((await call('/api/verify/check', { phone, code: wrong })).status, 400);
  const { body: { token: verifyToken } } = await call('/api/verify/check', { phone, code });
  assert.equal((await call('/api/verify/check', { phone, code })).status, 400, '번호 재사용');
  assert.equal((await call('/api/bookings', { ...guest, phone: '01099999999', verifyToken })).status, 403, '다른 번호');
  assert.equal((await call('/api/bookings', { ...guest, verifyToken })).status, 200);
  assert.equal((await call('/api/bookings', { ...guest, site: 'A2', verifyToken })).status, 403, '표 재사용');
});

test('자리가 겹쳐 실패하면 인증을 다시 하지 않아도 된다', async (t) => {
  const { got, base } = await fakeServer(t);
  const store = openStore(':memory:');
  store.create({ site: 'A1', from: guest.from, to: guest.to }, 'blocked');
  const app = createApp({ store, config, publicDir, sms: createSms({ env: SOLAPI, base }) });
  const url = await listen(app); t.after(() => { app.close(); app.closeAllConnections(); });
  const call = async (p, b) => { const r = await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  await call('/api/verify/send', { phone });
  const { body: { token: verifyToken } } = await call('/api/verify/check', { phone, code: codeOf(got) });
  assert.equal((await call('/api/bookings', { ...guest, verifyToken })).status, 409);
  assert.equal((await call('/api/bookings', { ...guest, site: 'A2', verifyToken })).status, 200);
});

test('만료, 다섯 번 실패, 하루 한도', async (t) => {
  const { got, base } = await fakeServer(t);
  let time = Date.parse('2027-01-01T00:00:00Z');
  const sms = createSms({ env: { ...SOLAPI, SMS_DAILY_LIMIT: '3' }, base, now: () => time });
  await sms.start(phone, '캠핑장');
  time += 5 * 60_000 + 1;
  await assert.rejects(sms.check(phone, codeOf(got)), /만료/);
  await sms.start(phone, '캠핑장');
  const code = codeOf(got), wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await assert.rejects(sms.check(phone, wrong), /맞지 않/);
  await assert.rejects(sms.check(phone, code), /여러 번/);
  await sms.start(phone, '캠핑장');
  const { token } = await sms.check(phone, codeOf(got));
  time += 30 * 60_000 + 1;
  assert.equal(sms.verified(token, phone), false);
  await assert.rejects(sms.start(phone, '캠핑장'), /더 보낼 수 없/);
});

test('Twilio: 국제 번호로 보내고 approved일 때만 통과한다', async (t) => {
  const { got, base } = await fakeServer(t, (url, body) => url.endsWith('VerificationCheck')
    ? [200, { status: new URLSearchParams(body).get('Code') === '123456' ? 'approved' : 'pending' }] : [201, { status: 'pending' }]);
  const sms = createSms({ env: { ...SOLAPI, ...TWILIO }, base });
  await sms.start(phone, '캠핑장');
  assert.equal(got[0].url, '/v2/Services/VA1/Verifications');
  assert.equal(got[0].auth, `Basic ${Buffer.from('AC1:tok').toString('base64')}`);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(got[0].body)), { To: '+821012345678', Channel: 'sms', Locale: 'ko' });
  await assert.rejects(sms.check(phone, '000000'), /맞지 않/);
  assert.ok(sms.verified((await sms.check(phone, '123456')).token, phone));
});

test('발송 실패는 바로 다시 시도할 수 있고, 업체가 없으면 인증 없이 예약된다', async (t) => {
  const { base } = await fakeServer(t, () => [403, { errorMessage: '허용되지 않은 IP' }]);
  const sms = createSms({ env: SOLAPI, base });
  for (let i = 0; i < 2; i++) await assert.rejects(sms.start(phone, '캠핑장'), /보내지 못했/);
  assert.match(sms.status().last.error, /403 허용되지 않은 IP/);
  const off = createSms({ env: { TWILIO_AUTH_TOKEN: 'x' } });
  assert.deepEqual([off.on, off.status().missing], [false, ['TWILIO_ACCOUNT_SID', 'TWILIO_VERIFY_SERVICE_SID']]);
  const call = await site(t, off);
  assert.equal((await call('/api/bookings', guest)).status, 200);
  assert.equal((await call('/api/verify/send', { phone })).status, 404);
});
