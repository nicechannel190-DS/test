// public/을 preview/dist/로 복사하고 서버 대신 demo.js를 연결합니다.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'preview/dist');
rmSync(dist, { recursive: true, force: true });
cpSync(resolve(root, 'public'), dist, { recursive: true });
for (const f of ['admin.html', 'css/admin.css', 'js/admin.js']) rmSync(resolve(dist, f));
cpSync(resolve(root, 'preview/demo.js'), resolve(dist, 'js/demo.js'));
const html = resolve(dist, 'index.html');
writeFileSync(html, readFileSync(html, 'utf8')
  .replace('</title>', '</title>\n<meta name="claude:search" content="바다가 보이는 산 정상 캠핑장 홈페이지의 미리보기. 시간대별 풍경 사진, 자리 소개, 달력으로 하는 예약과 조회, 이용 안내, 오시는 길이 있습니다. 짙은 바다색과 황토색 화면의 campground website, booking page.">')
  .replace('<script type="module" src="js/site.js">', '<script type="module" src="js/demo.js"></script>\n<script type="module" src="js/site.js">'));
console.log(`미리보기: ${dist}`);
