// 서버 없이 화면을 확인하기 위한 가짜 예약 저장소. 운영 사이트에는 들어가지 않습니다.
import { allSites, cleanPhone, nightsOf, quote, refundRate, today, weekday } from './rules.js';

const KEY = 'camp-demo';
let mine = [];
try { mine = JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { /* 저장소를 못 쓰면 메모리만 */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(mine)); } catch { /* 무시 */ } };
const config = fetch('config.json').then((r) => r.json());
const fail = (m, status) => { throw Object.assign(new Error(m), { status }); };

async function booked(from, to) {
  const out = {};
  allSites(await config).forEach((s, i) => nightsOf(from, to).forEach((n) => {
    const seed = (Date.parse(n) / 86400000 * 7 + i * 13) % 10;
    if (seed < (weekday(n) === 6 ? 7 : weekday(n) === 5 ? 5 : 2)) (out[s] ??= []).push(n);
  }));
  for (const b of mine) if (b.status !== 'cancelled') (out[b.site] ??= []).push(...nightsOf(b.from, b.to));
  return out;
}
const find = (q) => mine.find((b) => b.code === q.code && b.phone === cleanPhone(q.phone)) ?? fail('예약 번호와 연락처가 맞는 예약이 없습니다.', 404);

window.DEMO_API = {
  availability: async (from, to) => ({ booked: await booked(from, to) }),
  async book(b) {
    const taken = (await booked(b.from, b.to))[b.site];
    if (taken?.some((n) => n >= b.from && n < b.to)) fail('이미 찬 날짜입니다.', 409);
    const row = { ...b, phone: cleanPhone(b.phone), status: 'pending', refundRate: null, total: quote(await config, b).total,
      code: Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[x % 31]).join('') };
    mine.push(row); save();
    return { ...row };
  },
  find: async (q) => ({ ...find(q) }),
  async cancel(q) {
    const b = find(q);
    b.refundRate = refundRate(await config, b.from, today()); b.status = 'cancelled'; save();
    return { ...b };
  },
};
