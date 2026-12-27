import { daysBetween, weekday, zoneOf } from '../public/js/rules.js';

const day = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[weekday(d)]})`;

/** 알림 문구. 이름은 동의 문구에 적어 두었습니다. 연락처와 요청 사항은 해외 서비스로 보내지 않습니다. */
export function bookingText(cfg, b, title) {
  return [
    title,
    `예약자: ${b.name}`,
    `자리: ${zoneOf(cfg, b.site)?.name ?? ''} ${b.site}`.replace('  ', ' '),
    `날짜: ${day(b.date_from)}~${day(b.date_to)}, ${daysBetween(b.date_from, b.date_to)}박`,
    `인원: ${b.people}명`,
    `금액: ${b.total.toLocaleString('ko-KR')}원`,
    `예약 번호: ${b.code}`,
    ...(b.status === 'cancelled' ? [`환불률: ${b.refund_rate}%`] : []),
  ].join('\n');
}

const HINTS = {
  400: '대화방을 찾지 못했습니다. TELEGRAM_CHAT_ID를 확인하고 봇에게 먼저 말을 걸어 주세요.',
  401: '토큰이 맞지 않습니다. TELEGRAM_BOT_TOKEN을 확인해 주세요.',
  403: '봇이 차단됐거나 대화방에 없습니다. 봇을 다시 시작하거나 초대해 주세요.',
  404: '토큰이 맞지 않습니다. TELEGRAM_BOT_TOKEN을 확인해 주세요.',
  409: '봇이 다른 서비스에 연결되어 있어 대화방 목록을 읽을 수 없습니다.',
};
// 복사하면서 함께 들어오기 쉬운 따옴표와 공백을 걷어 냅니다.
const clean = (s) => String(s ?? '').trim().replace(/^["'<]+|["'>]+$/g, '').trim();
const chatName = (c) => c.title ?? ([c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '이름 없음');

/** 토큰이나 대화방 번호가 없으면 on이 false이고 알림을 보내지 않습니다. */
export function createTelegram({ token, chatId, base = 'https://api.telegram.org', retryMs = 3000 } = {}) {
  token = clean(token).replace(/^bot(?=\d+:)/i, '');
  chatId = clean(chatId);
  const on = Boolean(token && chatId);
  let last = null; // 마지막 자동 알림 결과

  async function api(method, body = {}) {
    let res;
    try {
      res = await fetch(`${base}/bot${encodeURIComponent(token).replaceAll('%3A', ':')}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
      });
    } catch (e) { // 원래 오류에는 토큰이 든 주소가 섞일 수 있어 코드만 옮깁니다.
      const code = e.name === 'TimeoutError' ? '시간 초과' : e.cause?.code;
      throw Object.assign(new Error(`텔레그램 서버에 연결하지 못했습니다${code ? ` (${code})` : ''}.`), { retry: true });
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return data.result;
    const moved = data.parameters?.migrate_to_chat_id;
    const message = moved ? `단체방 번호가 바뀌었습니다. TELEGRAM_CHAT_ID를 ${moved}로 바꿔 주세요.`
      : `${HINTS[res.status] ?? '텔레그램이 요청을 거절했습니다.'} (${res.status}${data.description ? ` ${data.description}` : ''})`;
    throw Object.assign(new Error(message), { retry: res.status === 429 || res.status >= 500, after: data.parameters?.retry_after * 1000 });
  }
  const send = (text) => api('sendMessage', { chat_id: chatId, text });

  return {
    on, send,

    /** 관리자 화면에 보여 줄 연결 상태. 토큰은 내보내지 않습니다. */
    async status() {
      const out = { token: Boolean(token), chatId, bot: null, chat: null, error: null, rooms: [], last };
      if (!token) return out;
      try { out.bot = (await api('getMe')).username; } catch (e) { out.error = e.message; return out; }
      if (chatId === token.split(':')[0]) out.error = 'TELEGRAM_CHAT_ID에 봇 자신의 번호가 들어 있습니다. 아래 목록에서 대화방 번호를 골라 넣어 주세요.';
      else if (chatId) try { out.chat = chatName(await api('getChat', { chat_id: chatId })); } catch (e) { out.error = e.message; }
      if (!out.chat) {
        try {
          const chats = (await api('getUpdates')).map((u) => (u.message ?? u.my_chat_member ?? u.channel_post)?.chat).filter(Boolean);
          out.rooms = [...new Map(chats.map((c) => [String(c.id), { id: String(c.id), name: chatName(c) }])).values()];
        } catch (e) { out.error ??= e.message; }
      }
      return out;
    },

    /** 예약 처리를 기다리게 하지 않고 뒤에서 보냅니다. 실패하면 두 번 더 시도하고 결과를 남깁니다. */
    async notify(text) {
      if (!on) return;
      for (let i = 0; ; i++) {
        try { await send(text); last = { at: new Date().toISOString(), error: null }; return; } catch (e) {
          last = { at: new Date().toISOString(), error: e.message };
          if (!e.retry || i === 2) return console.error(`텔레그램 알림 실패: ${e.message}`);
          await new Promise((r) => setTimeout(r, Math.min(e.after || retryMs * (i + 1), 60_000)));
        }
      }
    },
  };
}
