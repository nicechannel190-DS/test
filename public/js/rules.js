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
