import { addDays, allSites, today, weekday, zoneOf } from './rules.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DOW = '일월화수목금토';
const day = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}(${DOW[weekday(d)]})`;
const STATUS = { pending: '입금 대기', confirmed: '확정', cancelled: '취소', blocked: '막음' };
const cfg = await fetch('/config.json').then((r) => r.json());
let rows = [], start = today();

async function call(path, body) {
  const r = await fetch(`/api/admin/${path}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
function show(on) { $('desk').hidden = $('logout').hidden = !on; $('login').hidden = on; }

async function load() {
  rows = (await call('bookings')).bookings;
  show(true); drawGrid(); drawList();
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
  const list = rows.filter((r) => f === 'all' || (f === 'pending' ? r.status === 'pending' : r.status !== 'cancelled' && r.date_to >= today()));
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

$('b-site').innerHTML = allSites(cfg).map((s) => `<option>${esc(s)}</option>`).join('');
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
$('login').addEventListener('submit', run(async () => { await call('login', { password: $('pw').value }); $('pw').value = ''; await load(); }));
$('logout').addEventListener('click', run(async () => { await call('logout', {}); show(false); }));

load().catch((e) => { if ($('login').hidden) $('error').textContent = e.message; });
