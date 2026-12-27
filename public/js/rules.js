// 날짜·요금·검증 규칙. 브라우저와 서버가 같은 파일을 씁니다.
const DAY = 86400000;

export const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());

export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

export const addDays = (iso, n) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const weekday = (iso) => new Date(iso).getUTCDay();

/** 숙박하는 밤의 목록. 퇴실일은 포함하지 않습니다. */
export const nightsOf = (from, to) =>
  Array.from({ length: Math.max(0, daysBetween(from, to)) }, (_, i) => addDays(from, i));

export const isPeak = (cfg, night) =>
  weekday(night) === 5 || weekday(night) === 6 || cfg.peakDates.includes(night);

export const zoneOf = (cfg, site) => cfg.zones.find((z) => z.sites.includes(site));
export const allSites = (cfg) => cfg.zones.flatMap((z) => z.sites);

export function quote(cfg, { site, from, to, people }) {
  const zone = zoneOf(cfg, site);
  const nights = nightsOf(from, to);
  const peak = nights.filter((n) => isPeak(cfg, n)).length;
  const plain = nights.length - peak;
  const extraPeople = Math.max(0, people - zone.basePeople);
  const extra = extraPeople * cfg.extraPerson * nights.length;
  return {
    nights: nights.length, peak, plain, extraPeople, extra,
    total: plain * zone.weekday + peak * zone.weekend + extra,
  };
}

/** 기간이 예약 가능한지 확인합니다. 문제가 있으면 안내 문구, 없으면 null. */
export function checkRange(cfg, from, to, now = today()) {
  if (!isDate(from) || !isDate(to)) return '입실일과 퇴실일을 골라 주세요.';
  const n = daysBetween(from, to);
  if (n < 1) return '퇴실일은 입실일보다 뒤여야 합니다.';
  if (n > cfg.maxNights) return `한 번에 ${cfg.maxNights}박까지 예약할 수 있습니다.`;
  if (from < now) return '지난 날짜는 예약할 수 없습니다.';
  if (addDays(to, -1) > addDays(now, cfg.openDays)) return `예약은 ${cfg.openDays}일 뒤까지만 받습니다.`;
  return null;
}

export const cleanPhone = (s) => String(s ?? '').replace(/\D/g, '');

export function checkBooking(cfg, b, now = today()) {
  const range = checkRange(cfg, b.from, b.to, now);
  if (range) return range;
  const zone = zoneOf(cfg, b.site);
  if (!zone) return '자리를 골라 주세요.';
  if (!Number.isInteger(b.people) || b.people < 1) return '인원을 골라 주세요.';
  if (b.people > zone.maxPeople) return `${zone.name} 구역은 최대 ${zone.maxPeople}명입니다.`;
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 30) return '예약자 이름을 적어 주세요.';
  if (!/^0\d{8,10}$/.test(cleanPhone(b.phone))) return '연락처를 숫자로 정확히 적어 주세요.';
  if (String(b.car ?? '').length > 20) return '차량 번호는 20자까지 적을 수 있습니다.';
  if (String(b.memo ?? '').length > 300) return '요청 사항은 300자까지 적을 수 있습니다.';
  if (b.consent !== true) return '개인정보 수집에 동의해 주세요.';
  return null;
}

export function refundRate(cfg, checkIn, now = today()) {
  const left = daysBetween(now, checkIn);
  return [...cfg.refund].sort((a, b) => b.days - a.days).find((r) => left >= r.days)?.rate ?? 0;
}

/**
 * 관리자가 저장한 설정을 기본 설정에 덮어씁니다. 값이 이상하면 Error를 던집니다.
 * 구역의 id와 사진은 기본 설정을 따르고, 자리 번호는 개수(count)로 다시 만듭니다.
 */
export function applySettings(base, s) {
  const bad = (label, why) => { throw new Error(`${label}: ${why}`); };
  const text = (v, label, max, need = false) => {
    const t = typeof v === 'string' ? v.trim() : bad(label, '글자로 적어 주세요.');
    if (need && !t) bad(label, '비워 둘 수 없습니다.');
    return t.length > max ? bad(label, `${max}자까지 적을 수 있습니다.`) : t;
  };
  const int = (v, label, min, max) =>
    Number.isInteger(v) && v >= min && v <= max ? v : bad(label, `${min}부터 ${max.toLocaleString('ko-KR')} 사이의 숫자로 적어 주세요.`);
  const time = (v, label) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : bad(label, '시각을 골라 주세요.'));

  if (!Array.isArray(s?.zones) || s.zones.length !== base.zones.length) bad('구역', '구역 정보가 맞지 않습니다.');
  if (!Array.isArray(s.refund) || !s.refund.length || s.refund.length > 10) bad('환불 기준', '한 줄 이상 적어 주세요.');
  if (!Array.isArray(s.peakDates) || s.peakDates.length > 200 || !s.peakDates.every(isDate)) bad('주말 요금을 받을 날', '2027-05-04처럼 한 줄에 하나씩 적어 주세요.');

  const refund = s.refund.map((r) => ({ days: int(r?.days, '환불 기준 날짜', 0, 90), rate: int(r?.rate, '환불률', 0, 100) }))
    .sort((a, b) => b.days - a.days);
  if (new Set(refund.map((r) => r.days)).size !== refund.length) bad('환불 기준', '같은 날짜가 두 번 있습니다.');

  return {
    ...base,
    name: text(s.name, '상호', 40, true),
    sampleNotice: text(s.sampleNotice, '안내 문구', 200),
    phone: text(s.phone, '전화번호', 20),
    bankAccount: text(s.bankAccount, '입금 계좌', 80),
    address: text(s.address, '주소', 100, true),
    business: text(s.business, '사업자 정보', 200),
    checkIn: time(s.checkIn, '입실 시각'), checkOut: time(s.checkOut, '퇴실 시각'),
    quietFrom: time(s.quietFrom, '조용한 시간 시작'), quietTo: time(s.quietTo, '조용한 시간 끝'),
    depositHours: int(s.depositHours, '입금 기한', 1, 168),
    maxNights: int(s.maxNights, '최대 숙박', 1, 30),
    openDays: int(s.openDays, '예약 받는 기간', 1, 365),
    extraPerson: int(s.extraPerson, '추가 인원 요금', 0, 1000000),
    refund,
    peakDates: [...new Set(s.peakDates)].sort(),
    zones: base.zones.map((z) => {
      const n = s.zones.find((x) => x?.id === z.id) ?? bad(z.name, '구역 정보가 없습니다.');
      const name = text(n.name, '구역 이름', 20, true);
      const basePeople = int(n.basePeople, `${name} 기준 인원`, 1, 30);
      return {
        ...z, name, basePeople,
        maxPeople: int(n.maxPeople, `${name} 최대 인원`, basePeople, 30),
        sites: Array.from({ length: int(n.count, `${name} 자리 수`, 1, 50) }, (_, i) => `${z.id}${i + 1}`),
        weekday: int(n.weekday, `${name} 평일 요금`, 0, 10000000),
        weekend: int(n.weekend, `${name} 주말 요금`, 0, 10000000),
        ground: text(n.ground, `${name} 바닥`, 30), text: text(n.text, `${name} 소개`, 300), tip: text(n.tip, `${name} 준비물 안내`, 150),
      };
    }),
  };
}
