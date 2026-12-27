// 서버 호출. 미리보기 빌드에서는 preview/demo.js가 window.DEMO_API를 채웁니다.
async function call(path, body) {
  let res;
  try {
    res = await fetch(path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? '요청을 처리하지 못했습니다.'), { status: res.status });
  return data;
}

export const server = {
  config: () => call('config.json'),
  availability: (from, to) => call(`/api/availability?from=${from}&to=${to}`),
  book: (b) => call('/api/bookings', b),
  verifySend: (phone) => call('/api/verify/send', { phone }),
  verifyCheck: (phone, code) => call('/api/verify/check', { phone, code }),
  find: (q) => call('/api/bookings/find', q),
  cancel: (q) => call('/api/bookings/cancel', q),
};
export const api = window.DEMO_API ?? server;
