import { api } from './api.js';
import { addDays, allSites, checkBooking, checkRange, isPeak, nightsOf, quote, refundRate, today, weekday, zoneOf } from './rules.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const won = (n) => `${n.toLocaleString('ko-KR')}원`;
const DOW = '일월화수목금토';
const day = (iso) => `${+iso.slice(5, 7)}월 ${+iso.slice(8)}일(${DOW[weekday(iso)]})`;
const STATUS = { pending: '입금 대기', confirmed: '예약 확정', cancelled: '취소됨' };

// ── 첫 화면: 시간대별 풍경
const views = [...$('views').children];
const hours = [...$('hours').children];
hours.forEach((b, i) => b.addEventListener('click', () => {
  views.forEach((v, j) => v.classList.toggle('on', i === j));
  hours.forEach((h, j) => h.setAttribute('aria-pressed', i === j));
}));

// ── 사진 크게 보기
const photos = [...$('mosaic').children];
let shown = 0;
const showPhoto = (i) => {
  shown = (i + photos.length) % photos.length;
  const src = photos[shown].querySelector('img'), img = $('photo').querySelector('img');
  img.src = src.src; img.alt = src.alt;
  $('photo').querySelector('p').textContent = photos[shown].textContent;
};
photos.forEach((p, i) => p.addEventListener('click', () => { showPhoto(i); $('photo').showModal(); }));
$('photo').addEventListener('click', (e) => { if (e.target.dataset.go) showPhoto(shown + Number(e.target.dataset.go)); });
$('photo').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') showPhoto(shown - 1);
  if (e.key === 'ArrowRight') showPhoto(shown + 1);
});
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => {
  if (e.target === d || 'close' in e.target.dataset) d.close();
}));

const cfg = await api.config();

// ── 설정 파일로 채우는 내용
document.title = cfg.name;
document.querySelectorAll('[data-cfg]').forEach((el) => { el.textContent = cfg[el.dataset.cfg] ?? ''; });
$('kakao').href = `https://map.kakao.com/link/search/${encodeURIComponent(cfg.mapQuery)}`;
$('naver').href = `https://map.naver.com/p/search/${encodeURIComponent(cfg.mapQuery)}`;
if (cfg.phone) {
  $('phoneLine').hidden = false;
  $('phone').href = `tel:${cfg.phone}`;
  $('phone').textContent = cfg.phone;
}
$('zones').innerHTML = cfg.zones.map((z) => `
  <article class="zone"><img src="${esc(z.photo)}" alt="${esc(z.alt)}" loading="lazy">
    <div><h3>${esc(z.name)}</h3><p>${esc(z.text)}</p>
      <dl><dt>자리</dt><dd>${esc(z.sites[0])}~${esc(z.sites.at(-1))}, ${z.sites.length}곳</dd><dt>바닥</dt><dd>${esc(z.ground)}</dd>
      <dt>인원</dt><dd>기준 ${z.basePeople}명, 최대 ${z.maxPeople}명</dd>
      <dt>평일</dt><dd class="price">${won(z.weekday)}</dd><dt>주말</dt><dd class="price">${won(z.weekend)}</dd></dl>
      <p class="fine">${esc(z.tip)}</p>
      <a class="btn" href="#book" data-zone="${esc(z.id)}">이 구역 예약</a></div></article>`).join('');
$('times').innerHTML = [[cfg.checkIn, '입실'], [cfg.checkOut, '퇴실'], [`${cfg.quietFrom}~${cfg.quietTo}`, '조용한 시간'], [won(cfg.extraPerson), '기준 초과 1인, 1박']]
  .map(([a, b]) => `<div><strong>${esc(a)}</strong><span>${esc(b)}</span></div>`).join('');
$('quiet').textContent = `${cfg.quietFrom}부터 ${cfg.quietTo}까지는 조용히 해 주세요. 음악과 영상 소리도 줄여 주세요.`;
$('refund').innerHTML = cfg.refund.map((r) =>
  `<div><p><span>${r.days ? `입실 ${r.days}일 전까지` : '입실 당일'}</span><strong>${r.rate}%</strong></p><i><b></b></i></div>`).join('');
[...$('refund').querySelectorAll('b')].forEach((b, i) => { b.style.width = `${cfg.refund[i].rate}%`; });
$('demoNote').hidden = !window.DEMO_API;

// ── 예약
const now = today();
const lastNight = addDays(now, cfg.openDays);
const total = allSites(cfg).length;
const pick = { month: now.slice(0, 7), from: null, to: null, site: null, open: false };
let booked = {};      // { A1: Set(밤) }
let ready = false;

const monthAdd = (m, n) => {
  const d = new Date(`${m}-01`); d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const isFree = (site, from, to) => !nightsOf(from, to).some((n) => booked[site]?.has(n));
const freeCount = (night) => allSites(cfg).filter((s) => !booked[s]?.has(night)).length;

async function load() {
  try {
    const data = await api.availability(now, addDays(lastNight, 1));
    booked = Object.fromEntries(Object.entries(data.booked).map(([k, v]) => [k, new Set(v)]));
    ready = true;
    $('bookError').textContent = '';
  } catch (e) { ready = false; $('bookError').textContent = `남은 자리를 불러오지 못했습니다. ${e.message}`; }
  draw();
}

function drawCalendar() {
  const first = `${pick.month}-01`;
  const count = new Date(Date.UTC(+pick.month.slice(0, 4), +pick.month.slice(5), 0)).getUTCDate();
  $('month').textContent = `${pick.month.slice(0, 4)}년 ${+pick.month.slice(5)}월`;
  $('prev').disabled = pick.month <= now.slice(0, 7);
  $('next').disabled = pick.month >= lastNight.slice(0, 7);
  $('days').innerHTML = Array.from({ length: count }, (_, i) => {
    const d = addDays(first, i);
    const out = d < now || d > lastNight;
    const free = ready && !out ? freeCount(d) : 0;
    const asCheckout = pick.open && d > pick.from; // 마감된 날도 퇴실일로는 고를 수 있음
    const cls = [
      !out && ready && !free ? 'full' : '',
      d === pick.from ? 'edge start' : d === pick.to ? 'edge end' : pick.from && d > pick.from && d < pick.to ? 'in' : '',
    ].join(' ');
    const label = out ? '' : !ready ? '' : free ? `${free}곳` : '마감';
    return `<button type="button" data-d="${d}" class="${cls}" ${out || !ready || (!free && !asCheckout) ? 'disabled' : ''}
      aria-label="${day(d)} ${label ? (free ? `${total}곳 중 ${free}곳 남음` : '마감') : '예약 불가'}">${i + 1}<small>${label || '&nbsp;'}</small></button>`;
  }).join('');
  $('days').firstElementChild.style.gridColumnStart = weekday(first) + 1;
}

function drawPicker() {
  $('picker').innerHTML = cfg.zones.map((z) => `<div class="pz" id="pz-${esc(z.id)}"><p><strong>${esc(z.name)}</strong><span>${won(z.weekday)}~${won(z.weekend)}</span></p>
    <div class="chips">${z.sites.map((s) => {
      const free = !pick.from || isFree(s, pick.from, pick.to);
      return `<button type="button" data-s="${esc(s)}" aria-pressed="${pick.site === s}" ${free && ready ? '' : 'disabled'} aria-label="${esc(z.name)} ${esc(s)}${free ? '' : ' 마감'}">${esc(s)}</button>`;
    }).join('')}</div></div>`).join('');
}

function drawPeople() {
  const max = zoneOf(cfg, pick.site)?.maxPeople ?? Math.max(...cfg.zones.map((z) => z.maxPeople));
  const sel = $('f-people'), value = Math.min(Number(sel.value) || 2, max);
  sel.innerHTML = Array.from({ length: max }, (_, i) => `<option value="${i + 1}">${i + 1}명</option>`).join('');
  sel.value = value;
}

function drawSummary() {
  const rows = [
    ['입실', pick.from ? `${day(pick.from)} ${cfg.checkIn}` : '날짜를 골라 주세요'],
    ['퇴실', pick.to ? `${day(pick.to)} ${cfg.checkOut}` : ''],
    ['자리', pick.site ? `${zoneOf(cfg, pick.site).name} ${pick.site}` : '자리를 골라 주세요'],
  ].filter((r) => r[1]);
  let sum = '';
  if (pick.from && pick.site) {
    const z = zoneOf(cfg, pick.site), q = quote(cfg, { ...pick, people: Number($('f-people').value) });
    if (q.plain) rows.push([`평일 ${q.plain}박`, won(q.plain * z.weekday)]);
    if (q.peak) rows.push([`주말 ${q.peak}박`, won(q.peak * z.weekend)]);
    if (q.extra) rows.push([`추가 ${q.extraPeople}명`, won(q.extra)]);
    sum = `<dt class="total">합계</dt><dd class="total">${won(q.total)}</dd>`;
  }
  $('summary').innerHTML = rows.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('') + sum;
}

function draw() {
  if (pick.site && pick.from && !isFree(pick.site, pick.from, pick.to)) pick.site = null;
  // 다시 그려도 키보드 초점이 사라지지 않게 합니다.
  const f = document.activeElement?.dataset ?? {};
  drawCalendar(); drawPicker(); drawPeople(); drawSummary();
  const back = f.d ? `[data-d="${f.d}"]` : f.s ? `[data-s="${f.s}"]` : null;
  if (back) document.querySelector(back)?.focus({ preventScroll: true });
}

$('prev').addEventListener('click', () => { pick.month = monthAdd(pick.month, -1); drawCalendar(); });
$('next').addEventListener('click', () => { pick.month = monthAdd(pick.month, 1); drawCalendar(); });

$('days').addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset.d;
  if (!d) return;
  if (pick.open && d > pick.from) {
    const error = checkRange(cfg, pick.from, d, now);
    if (error) { $('rangeText').textContent = error; return; }
    pick.to = d; pick.open = false;
  } else if (freeCount(d)) {
    pick.from = d; pick.to = addDays(d, 1); pick.open = true;
  } else return;
  const n = nightsOf(pick.from, pick.to);
  const none = !allSites(cfg).some((s) => isFree(s, pick.from, pick.to));
  $('rangeText').textContent = `${day(pick.from)}부터 ${n.length}박${n.some((x) => isPeak(cfg, x)) ? ', 주말 요금 포함' : ''}. ` +
    (none ? '이 기간 내내 비어 있는 자리가 없습니다. 날짜를 줄여 보세요.' : pick.open ? '더 묵으려면 퇴실일을 눌러 주세요.' : '');
  $('bookError').textContent = '';
  draw();
});

$('picker').addEventListener('click', (e) => {
  const s = e.target.dataset.s;
  if (!s) return;
  pick.site = pick.site === s ? null : s;
  $('bookError').textContent = '';
  draw();
});
$('f-people').addEventListener('change', drawSummary);
$('zones').addEventListener('click', (e) => {
  const z = cfg.zones.find((x) => x.id === e.target.dataset.zone);
  if (!z) return;
  pick.site = z.sites.find((s) => !pick.from || isFree(s, pick.from, pick.to)) ?? null;
  draw();
});

// ── 휴대폰 문자 인증 (서버에 문자 업체가 연결됐을 때만 켜짐)
const verify = { token: null, until: 0, again: 0, timer: 0 };
const say = (text, kind = '') => { $('verifyText').hidden = !text; $('verifyText').textContent = text; $('verifyText').className = `full verify-text ${kind}`; };
function resetVerify() {
  clearInterval(verify.timer);
  Object.assign(verify, { token: null, until: 0 });
  $('verify').hidden = true; $('f-code').value = ''; $('f-phone').readOnly = false;
  $('sendCode').textContent = '인증번호 받기'; $('sendCode').disabled = false;
  say('');
}
function tick() {
  const left = Math.ceil((verify.until - Date.now()) / 1000), wait = Math.ceil((verify.again - Date.now()) / 1000);
  $('sendCode').disabled = wait > 0;
  $('sendCode').textContent = wait > 0 ? `다시 받기 (${wait}초)` : '다시 받기';
  if (left <= 0) { clearInterval(verify.timer); $('verify').hidden = true; say('인증번호가 만료됐습니다. 다시 받아 주세요.', 'bad'); }
}
if (cfg.smsVerify) { $('bookForm').classList.add('sms'); $('sendCode').hidden = $('smsConsent').hidden = false; }
$('sendCode').addEventListener('click', async () => {
  if (verify.token) { resetVerify(); $('f-phone').value = ''; $('f-phone').focus(); return; }
  $('sendCode').disabled = true; say('문자를 보내는 중입니다.');
  try {
    const r = await api.verifySend($('f-phone').value);
    verify.until = Date.now() + r.seconds * 1000; verify.again = Date.now() + 60_000;
    $('verify').hidden = false; $('f-code').value = ''; $('f-code').focus();
    say(r.demo ? `미리보기라 문자는 가지 않습니다. ${r.demo}을 넣어 주세요.` : `문자로 받은 번호를 ${r.seconds / 60}분 안에 적어 주세요.`);
    clearInterval(verify.timer); verify.timer = setInterval(tick, 1000); tick();
  } catch (e) { say(e.message, 'bad'); $('sendCode').disabled = false; }
});
async function checkCode() {
  $('checkCode').disabled = true;
  try {
    verify.token = (await api.verifyCheck($('f-phone').value, $('f-code').value)).token;
    clearInterval(verify.timer);
    $('f-phone').readOnly = true; $('verify').hidden = true; $('sendCode').disabled = false; $('sendCode').textContent = '번호 바꾸기';
    say('인증되었습니다.', 'good'); $('bookError').textContent = '';
  } catch (e) { say(e.message, 'bad'); $('f-code').select(); }
  $('checkCode').disabled = false;
}
$('checkCode').addEventListener('click', checkCode);
$('f-phone').addEventListener('input', () => { if (cfg.smsVerify && !verify.token) resetVerify(); }); // 번호를 고치면 처음부터
$('f-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkCode(); } });

const details = (b) => `<dl><dt>자리</dt><dd>${esc(zoneOf(cfg, b.site)?.name)} ${esc(b.site)}</dd>
  <dt>입실</dt><dd>${day(b.from)} ${esc(cfg.checkIn)}</dd><dt>퇴실</dt><dd>${day(b.to)} ${esc(cfg.checkOut)}</dd>
  <dt>인원</dt><dd>${b.people}명</dd><dt>금액</dt><dd class="price">${won(b.total)}</dd><dt>상태</dt><dd>${STATUS[b.status]}</dd></dl>`;
const payText = () => cfg.bankAccount
  ? `${esc(cfg.bankAccount)}로 ${cfg.depositHours}시간 안에 예약자 이름으로 입금해 주세요. 입금이 확인되면 예약이 확정됩니다.`
  : '입금 계좌는 캠핑장에서 연락처로 안내해 드립니다. 입금이 확인되면 예약이 확정됩니다.';

$('bookForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = {
    site: pick.site, from: pick.from, to: pick.to, people: Number($('f-people').value),
    name: $('f-name').value.trim(), phone: $('f-phone').value, car: $('f-car').value.trim(),
    memo: $('f-memo').value.trim(), consent: $('f-consent').checked, verifyToken: verify.token,
  };
  const error = checkBooking(cfg, b) ?? (cfg.smsVerify && !verify.token ? '휴대폰 인증을 해 주세요.' : null);
  $('bookError').textContent = error ?? '';
  if (error) return;
  $('submit').disabled = true;
  try {
    const made = await api.book(b);
    $('done').innerHTML = `<h3>예약 신청을 받았습니다</h3><p>예약 번호</p><p class="code">${esc(made.code)}</p>${details(made)}
      <p>${payText()}</p><p>조회와 취소에 예약 번호가 필요합니다. 이 화면을 저장해 두세요.</p>
      <button type="button" class="btn" id="again">다른 예약 하기</button>`;
    $('bookForm').hidden = true; $('done').hidden = false;
    $('done').focus({ preventScroll: true });
    $('book').scrollIntoView();
    $('bookForm').reset(); resetVerify();
    Object.assign(pick, { from: null, to: null, site: null, open: false });
    $('rangeText').textContent = '입실일을 누르고, 이어서 퇴실일을 눌러 주세요.';
    $('again').addEventListener('click', () => { $('done').hidden = true; $('bookForm').hidden = false; });
    await load();
  } catch (err) {
    if (err.status === 409) await load(); // 그사이 찬 자리를 반영
    if (err.status === 403) resetVerify(); // 인증 시간이 지남
    $('bookError').textContent = err.message;
  } finally { $('submit').disabled = false; }
});

// ── 예약 조회와 취소
$('openFind').addEventListener('click', () => { $('found').innerHTML = ''; $('findError').textContent = ''; $('find').showModal(); });

function showFound(b, q) {
  const can = b.status !== 'cancelled' && b.from >= today();
  const rate = b.status === 'cancelled' ? b.refundRate : refundRate(cfg, b.from);
  $('found').innerHTML = details(b) +
    (b.status === 'cancelled' && rate !== null ? `<p>입금하셨다면 ${rate}%를 돌려드립니다.</p>` : '') +
    (b.status === 'pending' ? `<p>${payText()}</p>` : '') +
    (can ? '<button type="button" class="btn line" id="cancel">예약 취소</button>' : '');
  if (!can) return;
  $('cancel').addEventListener('click', () => {
    $('cancel').outerHTML = `<p>지금 취소하면 입금액의 ${rate}%를 돌려드립니다. 되돌릴 수 없습니다.</p><button type="button" class="btn" id="cancelYes">취소합니다</button>`;
    $('cancelYes').focus();
    $('cancelYes').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { showFound(await api.cancel(q), q); load(); }
      catch (err) { $('findError').textContent = err.message; e.target.disabled = false; }
    });
  });
}
$('findForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = { code: $('q-code').value.trim().toUpperCase(), phone: $('q-phone').value };
  $('findError').textContent = ''; $('found').innerHTML = '';
  try { showFound(await api.find(q), q); } catch (err) { $('findError').textContent = err.message; }
});

load();
