// 서버 없이 화면을 확인하기 위한 가짜 예약 저장소. 운영 사이트에는 들어가지 않습니다.
import { addDays, allSites, applySettings, cleanPhone, nightsOf, quote, refundRate, today, weekday } from './rules.js';

const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장소를 못 쓰면 메모리만 */ } };
const base = await fetch('config.json').then((r) => r.json());
let config = base;
try { const s = read('camp-demo-config'); if (s) config = applySettings(base, s); } catch { /* 예전 형식이면 기본값 */ }
const fail = (m, status) => { throw Object.assign(new Error(m), { status }); };
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[x % 31]).join('');

function samples() {
  const out = [];
  allSites(base).forEach((site, i) => {
    for (let d = 0; d < 35; d++) {
      const from = addDays(today(), d), w = weekday(from);
      if ((w !== 5 && w !== 6 && w !== 2) || (d * 7 + i * 5) % 8 > (w === 2 ? 0 : 3)) continue;
      const b = { site, from, to: addDays(from, w === 5 ? 2 : 1), people: 2 + (i % 3) };
      out.push({ ...b, id: out.length + 1, code: newCode(), name: `손님${out.length + 1}`, phone: '01000000000', car: '', memo: i % 5 ? '' : '늦게 도착합니다', refundRate: null,
        status: (d + i) % 4 ? 'confirmed' : 'pending', total: quote(base, b).total, created: new Date(Date.now() - (i % 3) * 14 * 3600000).toISOString() });
      d += 2;
    }
  });
  return out;
}
let mine = read('camp-demo-2');
if (!mine) write('camp-demo-2', mine = samples());
const save = () => write('camp-demo-2', mine);
const nextId = () => Math.max(0, ...mine.map((b) => b.id)) + 1;

function booked(from, to) {
  const out = {};
  for (const b of mine) if (b.status !== 'cancelled') (out[b.site] ??= []).push(...nightsOf(b.from, b.to).filter((n) => n >= from && n < to));
  return out;
}
const insert = (b) => {
  if (booked(b.from, b.to)[b.site]?.length) fail('이미 예약이 있는 날짜입니다.', 409);
  mine.push(b = { id: nextId(), code: newCode(), people: 0, total: 0, name: '', phone: '', car: '', memo: '', refundRate: null, created: new Date().toISOString(), ...b });
  save();
  return { ...b };
};
const find = (q) => mine.find((b) => b.code === q.code && b.phone === cleanPhone(q.phone)) ?? fail('예약 번호와 연락처가 맞는 예약이 없습니다.', 404);

window.DEMO_API = {
  config: async () => ({ ...config, smsVerify: true }),
  verifySend: async (phone) => (/^01[016789]\d{7,8}$/.test(cleanPhone(phone)) ? { seconds: 300, demo: '123456' } : fail('휴대폰 번호를 정확히 적어 주세요.', 400)),
  verifyCheck: async (phone, code) => (code.trim() === '123456' ? { token: 'demo' } : fail('인증번호가 맞지 않습니다.', 400)),
  availability: async (from, to) => ({ booked: booked(from, to) }),
  book: async (b) => insert({ ...b, phone: cleanPhone(b.phone), status: 'pending', total: quote(config, b).total }),
  find: async (q) => ({ ...find(q) }),
  async cancel(q) {
    const b = find(q);
    b.refundRate = refundRate(config, b.from); b.status = 'cancelled'; save();
    return { ...b };
  },
};

window.DEMO_ADMIN = async (path, body) => {
  const one = () => mine.find((b) => b.id === body.id);
  if (path === 'bookings') return { bookings: mine.map((b) => ({ ...b, date_from: b.from, date_to: b.to, refund_rate: b.refundRate, created_at: b.created })).sort((a, b) => a.from.localeCompare(b.from) || a.site.localeCompare(b.site)) };
  if (path === 'sms') return { on: true, provider: '예시', missing: [], last: null, sentToday: 0, dailyMax: 100 };
  if (path === 'sms-test') fail('미리보기에서는 문자를 보내지 않습니다.');
  if (path === 'telegram') return { token: true, chatId: '-1001234567890', bot: 'example_bot', chat: '캠핑장 예약 (예시)', error: null, rooms: [], last: null };
  if (path === 'notify-test') fail('미리보기에서는 알림을 보내지 않습니다.');
  if (path === 'confirm') { one().status = 'confirmed'; save(); }
  if (path === 'cancel') { one().status = 'cancelled'; save(); }
  if (path === 'block') { if (!(body.from < body.to)) fail('날짜 범위가 올바르지 않습니다.', 400); insert({ ...body, status: 'blocked' }); }
  if (path === 'config') {
    const next = applySettings(base, body), kept = allSites(next);
    const busy = Object.keys(booked(today(), '9999-12-31')).filter((s) => !kept.includes(s));
    if (busy.length) fail(`${busy.join(', ')} 자리에 남은 예약이 있어 줄일 수 없습니다. 예약을 먼저 정리해 주세요.`, 409);
    write('camp-demo-config', body);
    return (config = next);
  }
  return { ok: true };
};

// 미리보기에는 /admin 주소가 없어서 #admin으로 열면 관리자 화면을 홈페이지 위에 띄웁니다.
const home = document.getElementById('home');
if (!home) {
  let frame = null;
  const route = () => {
    if (location.hash === '#admin' && !frame) {
      frame = Object.assign(document.createElement('iframe'), { src: 'admin.html', title: '캠핑장 관리' });
      frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;z-index:20;background:#fff';
      document.body.append(frame); document.body.style.overflow = 'hidden';
    } else if (location.hash !== '#admin' && frame) location.reload(); // 바꾼 설정을 다시 읽음
  };
  addEventListener('hashchange', route);
  addEventListener('message', (e) => { if (frame && e.source === frame.contentWindow && e.data === 'home') location.hash = '#top'; });
  route();
} else {
  home.addEventListener('click', (e) => { e.preventDefault(); parent.postMessage('home', '*'); });
}
