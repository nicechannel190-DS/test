import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createSms } from './sms.js';
import { openStore } from './store.js';
import { createTelegram } from './telegram.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(root, 'public');
const dbPath = resolve(process.env.DB_PATH ?? resolve(root, 'data/bookings.db'));
mkdirSync(dirname(dbPath), { recursive: true });

const port = Number(process.env.PORT ?? 3000);
const adminPassword = process.env.ADMIN_PASSWORD ?? '';
// 해외 서버 연결이 느리면 Node의 기본 대기(0.25초)로는 접속을 포기할 수 있어 늘립니다.
setDefaultAutoSelectFamilyAttemptTimeout(2000);
const telegram = createTelegram({ token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID });
const sms = createSms({ env: process.env });
createApp({
  sms,
  telegram,
  store: openStore(dbPath),
  config: JSON.parse(readFileSync(resolve(publicDir, 'config.json'), 'utf8')),
  publicDir, adminPassword,
  trustProxy: process.env.TRUST_PROXY === '1',
  ipHeader: (process.env.CLIENT_IP_HEADER || 'x-forwarded-for').toLowerCase(),
}).listen(port, () => {
  console.log(`홈페이지  http://localhost:${port}`);
  console.log(adminPassword ? `관리자    http://localhost:${port}/admin` : '관리자 페이지를 쓰려면 ADMIN_PASSWORD를 설정하세요.');
  console.log(telegram.on ? '텔레그램 알림이 켜져 있습니다.' : '텔레그램 알림이 꺼져 있습니다.');
  console.log(sms.on ? `문자 인증이 켜져 있습니다 (${sms.status().provider}).` : '문자 인증이 꺼져 있습니다.');
});
