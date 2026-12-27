import { createHmac, randomBytes, randomInt } from 'node:crypto';

const CODE_MS = 5 * 60_000;    // 인증번호 유효 시간
const AGAIN_MS = 60_000;       // 다시 받기까지 기다리는 시간
const TOKEN_MS = 30 * 60_000;  // 인증을 마친 뒤 예약까지 남은 시간
const MAX_TRIES = 5;

export class SmsError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function post(url, headers, body) {
  let res;
  try { res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) }); }
  catch (e) { throw new Error(`연결 실패 (${e.name === 'TimeoutError' ? '시간 초과' : e.cause?.code ?? '원인 모름'})`); }
  return { status: res.status, ok: res.ok, data: await res.json().catch(() => ({})) };
}

/** 솔라피: 인증번호를 직접 만들어 보냅니다. 국내 고정 IP 서버에서만 됩니다. */
const solapi = (env, base = 'https://api.solapi.com') => ({
  name: '솔라피',
  async send(phone, brand) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const date = new Date().toISOString(), salt = randomBytes(16).toString('hex');
    const signature = createHmac('sha256', env.SOLAPI_API_SECRET).update(date + salt).digest('hex');
    const { ok, status, data } = await post(`${base}/messages/v4/send-many/detail`, {
      'Content-Type': 'application/json',
      Authorization: `HMAC-SHA256 apiKey=${env.SOLAPI_API_KEY}, date=${date}, salt=${salt}, signature=${signature}`,
    }, JSON.stringify({ messages: [{ to: phone, from: env.SOLAPI_SENDER.replace(/\D/g, ''), text: `[${brand.slice(0, 15)}] 인증번호 ${code}` }] }));
    const failed = data.failedMessageList?.[0];
    if (!ok || failed) throw new Error(`${status} ${failed?.statusMessage ?? data.errorMessage ?? ''}`.trim());
    return (input) => input === code;
  },
});

/** Twilio Verify: 인증번호를 Twilio가 만들고 확인합니다. */
const twilio = (env, base = 'https://verify.twilio.com') => {
  const call = (path, form) => post(`${base}/v2/Services/${encodeURIComponent(env.TWILIO_VERIFY_SERVICE_SID)}/${path}`, {
    'Content-Type': 'application/x-www-form-urlencoded',
    Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
  }, new URLSearchParams(form).toString());
  return {
    name: 'Twilio Verify',
    async send(phone) {
      const To = `+82${phone.slice(1)}`;
      const { ok, status, data } = await call('Verifications', { To, Channel: 'sms', Locale: 'ko' });
      if (!ok) throw new Error(`${status} ${data.message ?? ''}`.trim());
      return async (Code) => {
        const r = await call('VerificationCheck', { To, Code });
        if (r.status === 404) return false; // 만료됐거나 이미 쓴 번호
        if (!r.ok) throw new Error(`${r.status} ${r.data.message ?? ''}`.trim());
        return r.data.status === 'approved';
      };
    },
  };
};

const PROVIDERS = [
  { make: twilio, keys: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID'] },
  { make: solapi, keys: ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_SENDER'] },
];

/** 환경변수가 모두 있는 업체를 고릅니다. 없으면 on이 false이고 인증 없이 예약을 받습니다. */
export function createSms({ env = {}, base, now = Date.now } = {}) {
  const val = Object.fromEntries(PROVIDERS.flatMap((p) => p.keys).map((k) => [k, String(env[k] ?? '').trim().replace(/^["']|["']$/g, '')]));
  const ready = PROVIDERS.find((p) => p.keys.every((k) => val[k]));
  const partial = PROVIDERS.find((p) => p.keys.some((k) => val[k]));
  const provider = ready?.make(val, base);
  const dailyMax = Number(env.SMS_DAILY_LIMIT) || 100;
  const pending = new Map(); // 연락처 → 진행 중인 인증
  const tokens = new Map();  // 인증 완료 표 → 연락처
  let day = '', sent = 0, last = null;

  const sweep = () => {
    for (const m of [pending, tokens]) for (const [k, v] of m) if (v.until < now()) m.delete(k);
  };

  return {
    on: Boolean(ready),
    status: () => ({ on: Boolean(ready), provider: provider?.name ?? null, missing: ready || !partial ? [] : partial.keys.filter((k) => !val[k]), last, sentToday: sent, dailyMax }),

    async start(phone, brand) {
      sweep();
      if (!/^01[016789]\d{7,8}$/.test(phone)) throw new SmsError(400, '휴대폰 번호를 정확히 적어 주세요.');
      const old = pending.get(phone);
      if (old && now() - old.at < AGAIN_MS) throw new SmsError(429, `${Math.ceil((AGAIN_MS - now() + old.at) / 1000)}초 뒤에 다시 받을 수 있습니다.`);
      const d = new Date(now()).toISOString().slice(0, 10);
      if (d !== day) { day = d; sent = 0; }
      if (sent >= dailyMax) { // 누군가 문자를 마구 보내 요금이 불어나는 것을 막습니다.
        last = { at: new Date(now()).toISOString(), error: `하루 발송 한도 ${dailyMax}건을 넘었습니다.` };
        throw new SmsError(429, '오늘은 인증 문자를 더 보낼 수 없습니다. 캠핑장으로 문의해 주세요.');
      }
      sent++;
      const p = { at: now(), until: now() + CODE_MS, tries: 0, check: null };
      pending.set(phone, p);
      try { p.check = await provider.send(phone, brand); } catch (e) {
        if (pending.get(phone) === p) pending.delete(phone);
        last = { at: new Date(now()).toISOString(), error: e.message };
        console.error(`인증 문자 발송 실패: ${e.message}`);
        throw new SmsError(502, '인증 문자를 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
      }
      last = { at: new Date(now()).toISOString(), error: null };
      return { seconds: CODE_MS / 1000 };
    },

    async check(phone, code) {
      sweep();
      const p = pending.get(phone);
      if (!p?.check) throw new SmsError(400, '인증번호가 만료됐습니다. 다시 받아 주세요.');
      if (!/^\d{4,10}$/.test(code)) throw new SmsError(400, '인증번호를 숫자로 적어 주세요.');
      if (++p.tries > MAX_TRIES) { pending.delete(phone); throw new SmsError(429, '여러 번 틀렸습니다. 인증번호를 다시 받아 주세요.'); }
      let right;
      try { right = await p.check(code); } catch (e) {
        console.error(`인증번호 확인 실패: ${e.message}`);
        throw new SmsError(502, '인증번호를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
      }
      if (!right) throw new SmsError(400, '인증번호가 맞지 않습니다.');
      if (pending.get(phone) !== p) throw new SmsError(400, '이미 확인한 인증번호입니다.');
      pending.delete(phone);
      const token = randomBytes(24).toString('hex');
      tokens.set(token, { phone, until: now() + TOKEN_MS });
      return { token };
    },

    /** 이 연락처로 받은 표가 맞는지. 예약이 저장된 뒤 use로 없앱니다. */
    verified: (token, phone) => { const t = tokens.get(token); return Boolean(t && t.phone === phone && t.until >= now()); },
    use: (token) => tokens.delete(token),
  };
}
