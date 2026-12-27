import { daysBetween, weekday, zoneOf } from '../public/js/rules.js';

const day = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[weekday(d)]})`;

/** 알림 문구. 손님 이름, 연락처, 요청 사항은 해외 서비스로 보내지 않습니다. */
export function bookingText(cfg, b, title) {
  return [
    title,
    `자리: ${zoneOf(cfg, b.site)?.name ?? ''} ${b.site}`.replace('  ', ' '),
    `날짜: ${day(b.date_from)}~${day(b.date_to)}, ${daysBetween(b.date_from, b.date_to)}박`,
    `인원: ${b.people}명`,
    `금액: ${b.total.toLocaleString('ko-KR')}원`,
    `예약 번호: ${b.code}`,
    ...(b.status === 'cancelled' ? [`환불률: ${b.refund_rate}%`] : []),
  ].join('\n');
}

/** 토큰이나 대화방 번호가 없으면 null을 돌려주고 알림을 끕니다. */
export function createTelegram({ token, chatId, base = 'https://api.telegram.org', retryMs = 3000 }) {
  if (!token || !chatId) return null;

  async function attempt(text) {
    let res;
    try {
      res = await fetch(`${base}/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }), signal: AbortSignal.timeout(10_000),
      });
    } catch { // 원래 오류에는 토큰이 든 주소가 섞일 수 있어 그대로 넘기지 않습니다.
      throw Object.assign(new Error('텔레그램 서버에 연결하지 못했습니다.'), { retry: true });
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return;
    const hint = { 401: '토큰이 맞지 않습니다. TELEGRAM_BOT_TOKEN을 확인해 주세요.', 404: '토큰이 맞지 않습니다. TELEGRAM_BOT_TOKEN을 확인해 주세요.',
      400: '대화방을 찾지 못했습니다. TELEGRAM_CHAT_ID를 확인하고 봇에게 먼저 말을 걸어 주세요.', 403: '봇이 차단됐거나 대화방에 없습니다. 봇을 다시 시작하거나 초대해 주세요.' }[res.status];
    throw Object.assign(new Error(hint ?? `텔레그램이 요청을 거절했습니다(${res.status}).`), {
      retry: res.status === 429 || res.status >= 500, after: data.parameters?.retry_after * 1000,
    });
  }

  return {
    send: attempt,
    /** 예약 처리를 기다리게 하지 않고 뒤에서 보냅니다. 실패하면 두 번 더 시도하고 기록만 남깁니다. */
    async notify(text) {
      for (let i = 0; ; i++) {
        try { return await attempt(text); } catch (e) {
          if (!e.retry || i === 2) return console.error(`텔레그램 알림 실패: ${e.message}`);
          await new Promise((r) => setTimeout(r, Math.min(e.after || retryMs * (i + 1), 60_000)));
        }
      }
    },
  };
}
