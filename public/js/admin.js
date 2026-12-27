import { api } from './api.js';
import { addDays, allSites, today, weekday, zoneOf } from './rules.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DOW = '일월화수목금토';
const day = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}(${DOW[weekday(d)]})`;
const STATUS = { pending: '입금 대기', confirmed: '확정', cancelled: '취소', blocked: '막음' };
let cfg = await api.config();
let rows = [], start = today();

async function call(path, body) {
  if (window.DEMO_ADMIN) return window.DEMO_ADMIN(path, body);
  const r = await fetch(`api/admin/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (r.status === 401) show(false);
  if (!r.ok) throw new Error(data.error);
  return data;
}
const run = (fn) => async (e) => {
  e?.preventDefault();
  $('error').textContent = '';
  try { await fn(e); } catch (err) { $('error').textContent = err.message; $('error').scrollIntoView({ block: 'center' }); }
};
function show(on) { $('desk').hidden = $('logout').hidden = !on; $('login').hidden = on; $('logout').hidden ||= !!window.DEMO_ADMIN; }

async function load() {
  rows = (await call('bookings')).bookings;
  show(true); drawToday(); drawGrid(); drawList();
}

function drawToday() {
  const t = today(), live = rows.filter((r) => r.status === 'pending' || r.status === 'confirmed');
  $('today').innerHTML = [
    ['오늘 입실', live.filter((r) => r.date_from === t).length], ['오늘 퇴실', live.filter((r) => r.date_to === t).length],
    ['오늘 밤 이용', live.filter((r) => r.date_from <= t && t < r.date_to).length], ['입금 대기', live.filter((r) => r.status === 'pending').length],
  ].map(([a, n]) => `<div><strong>${n}</strong><span>${a}</span></div>`).join('');
}

function drawGrid() {
  const days = Array.from({ length: 14 }, (_, i) => addDays(start, i));
  const live = rows.filter((r) => r.status !== 'cancelled');
  $('grid').innerHTML = `<thead><tr><th>자리</th>${days.map((d) => `<th class="${weekday(d) % 6 ? '' : 'we'}">${day(d)}</th>`).join('')}</tr></thead><tbody>` +
    allSites(cfg).map((s) => `<tr><th>${esc(s)}</th>${days.map((d) => {
      const b = live.find((r) => r.site === s && r.date_from <= d && d < r.date_to);
      return b ? `<td class="${b.status}">${esc(b.name || STATUS[b.status])}</td>` : '<td></td>';
    }).join('')}</tr>`).join('') + '</tbody>';
}

function drawList() {
  const f = $('filter').value;
  const q = $('q').value.trim().toUpperCase().replace(/(\d)-(?=\d)/g, '$1');
  const list = rows.filter((r) => f === 'all' || (f === 'pending' ? r.status === 'pending' : r.status !== 'cancelled' && r.date_to >= today()))
    .filter((r) => !q || [r.name, r.phone, r.code, r.site, r.memo].some((v) => v.toUpperCase().includes(q)));
  $('list').innerHTML = list.map((r) => {
    const hours = (Date.now() - Date.parse(r.created_at)) / 3600_000;
    const late = r.status === 'pending' && hours > cfg.depositHours;
    return `<div class="item"><span class="tag ${r.status}">${STATUS[r.status]}</span><div>
      <p><strong>${esc(zoneOf(cfg, r.site)?.name)} ${esc(r.site)}</strong> ${day(r.date_from)}~${day(r.date_to)}</p>
      ${r.status === 'blocked' ? '' : `<p>${esc(r.name)} <a href="tel:${esc(r.phone)}">${esc(r.phone)}</a>, ${r.people}명, <strong>${r.total.toLocaleString('ko-KR')}원</strong>, ${esc(r.code)}</p>`}
      ${r.car ? `<p>차량 ${esc(r.car)}</p>` : ''}${r.memo ? `<p>${esc(r.memo)}</p>` : ''}
      ${r.refund_rate !== null ? `<p>손님이 취소, 환불 ${r.refund_rate}%</p>` : ''}
      ${late ? `<p class="late">입금 기한 ${cfg.depositHours}시간이 지났습니다</p>` : ''}</div>
      <div class="act">${r.status === 'pending' ? `<button type="button" class="btn small" data-act="confirm" data-id="${r.id}">입금 확인</button>` : ''}
      ${r.status !== 'cancelled' ? `<button type="button" class="btn small line" data-act="cancel" data-id="${r.id}">${r.status === 'blocked' ? '막기 해제' : '예약 취소'}</button>` : ''}</div></div>`;
  }).join('') || '<p>해당하는 예약이 없습니다.</p>';
}

// ── 요금과 정보
const TEXT = ['name', 'phone', 'bankAccount', 'address', 'business', 'sampleNotice', 'checkIn', 'checkOut', 'quietFrom', 'quietTo'];
const NUM = ['extraPerson', 'depositHours', 'maxNights', 'openDays'];
const ZONE = [['name', '이름', 'text'], ['count', '자리 수', 'number'], ['weekday', '평일 (원)', 'number'], ['weekend', '주말 (원)', 'number'],
  ['ground', '바닥', 'text'], ['basePeople', '기준 인원', 'number'], ['maxPeople', '최대 인원', 'number']];
const num = (el) => (el.value.trim() === '' ? NaN : Number(el.value));

function refundRow(r = { days: '', rate: '' }) {
  const div = document.createElement('div');
  div.className = 'rf';
  div.innerHTML = `<label>입실 며칠 전까지<input type="number" min="0" data-k="days" value="${r.days}"></label>
    <label>환불률 (%)<input type="number" min="0" max="100" data-k="rate" value="${r.rate}"></label><button type="button" class="btn line">삭제</button>`;
  div.querySelector('button').addEventListener('click', () => { div.remove(); $('saved').textContent = '저장하지 않은 변경이 있습니다.'; });
  $('s-refund').append(div);
}

function fillSettings() {
  $('b-site').innerHTML = allSites(cfg).map((s) => `<option>${esc(s)}</option>`).join('');
  for (const k of [...TEXT, ...NUM]) $(`s-${k}`).value = cfg[k];
  $('s-peakDates').value = cfg.peakDates.join('\n');
  $('s-refund').innerHTML = ''; cfg.refund.forEach(refundRow);
  $('s-zones').innerHTML = cfg.zones.map((z) => `<fieldset class="zone-set" data-zone="${esc(z.id)}"><legend>${esc(z.id)} 구역</legend><div class="grid">
    ${ZONE.map(([k, label, type]) => `<label>${label}<input type="${type}" data-k="${k}" value="${esc(k === 'count' ? z.sites.length : z[k])}" ${type === 'number' ? 'min="0"' : 'maxlength="30"'}></label>`).join('')}
    <label class="all">소개<textarea data-k="text" rows="2" maxlength="300">${esc(z.text)}</textarea></label>
    <label class="all">준비물 안내<input data-k="tip" maxlength="150" value="${esc(z.tip)}"></label></div></fieldset>`).join('');
}

function readSettings() {
  const read = (box) => Object.fromEntries([...box.querySelectorAll('[data-k]')].map((el) => [el.dataset.k, el.type === 'number' ? num(el) : el.value]));
  return {
    ...Object.fromEntries(TEXT.map((k) => [k, $(`s-${k}`).value])), ...Object.fromEntries(NUM.map((k) => [k, num($(`s-${k}`))])),
    refund: [...$('s-refund').children].map(read),
    peakDates: $('s-peakDates').value.split(/[\s,]+/).filter(Boolean),
    zones: [...$('s-zones').children].map((f) => ({ id: f.dataset.zone, ...read(f) })),
  };
}
fillSettings();
$('addRefund').addEventListener('click', () => refundRow());
$('settings').addEventListener('input', () => { $('saved').textContent = '저장하지 않은 변경이 있습니다.'; });
$('settings').addEventListener('submit', run(async () => {
  $('saved').textContent = '';
  cfg = await call('config', readSettings());
  fillSettings(); drawGrid(); drawList();
  $('saved').textContent = '저장했습니다. 홈페이지에 바로 반영됩니다.';
}));
document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-tab]').forEach((x) => {
    x.setAttribute('aria-pressed', x === b);
    $(x.dataset.tab).hidden = x !== b;
  });
}));
$('q').addEventListener('input', () => drawList());
$('demoNote').hidden = !window.DEMO_ADMIN;
$('filter').addEventListener('change', drawList);
$('back').addEventListener('click', () => { start = addDays(start, -14); drawGrid(); });
$('fwd').addEventListener('click', () => { start = addDays(start, 14); drawGrid(); });
$('list').addEventListener('click', run(async (e) => {
  const { act, id } = e.target.dataset;
  if (!act) { if (e.target.href) location.href = e.target.href; return; }
  if (act === 'cancel' && !e.target.dataset.sure) { e.target.dataset.sure = 1; e.target.textContent = '한 번 더 누르면 처리됩니다'; return; }
  await call(act, { id: Number(id) }); await load();
}));
$('block').addEventListener('submit', run(async () => {
  await call('block', { site: $('b-site').value, from: $('b-from').value, to: $('b-to').value, memo: $('b-memo').value });
  $('block').reset(); await load();
}));
$('notifyTest').addEventListener('click', async (e) => {
  e.target.disabled = true; $('notifyResult').textContent = '보내는 중입니다.';
  try { await call('notify-test', {}); $('notifyResult').textContent = '보냈습니다. 텔레그램을 확인해 주세요.'; }
  catch (err) { $('notifyResult').textContent = err.message; }
  e.target.disabled = false;
});
$('login').addEventListener('submit', run(async () => { await call('login', { password: $('pw').value }); $('pw').value = ''; await load(); }));
$('logout').addEventListener('click', run(async () => { await call('logout', {}); show(false); }));

load().catch((e) => { if ($('login').hidden) $('error').textContent = e.message; });
