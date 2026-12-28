/**
 * 控制台数据新鲜度判据（2026-12-07）
 * 社区依据：缓存要标 fetchedAt / live-vs-cached，过期标 stale，别把旧数据装成实时；
 *           分级刷新 + 按需加载，只读页轮询、编辑页不轮询避免覆盖输入。
 * 判据是静态文本断言（console.html 9000+ 行，前端无 node 测试框架）。
 */
import fs from 'node:fs';

const FILE = 'D:/qq-bridge/public/console.html';
const s = fs.readFileSync(FILE, 'utf8');
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✅ ' + msg); } else { fail++; console.log('  ❌ ' + msg); } };

console.log('=== 新鲜度标注 ===');
ok(/id="pageFreshness"/.test(s), '页面头部有 pageFreshness 标注元素');
ok(/LIVE_PAGES\s*=\s*new Set/.test(s), '有实时页集合（区分轮询页与静态页）');
ok(/function stampFresh/.test(s), '有 stampFresh 写标注函数');
ok(/stampFresh\(page,\s*LIVE_PAGES\.has\(page\)\)/.test(s), '切换页面时按集合标注实时/静态');

console.log('=== 诚实性：编辑页不冒充实时 ===');
const liveSet = (s.match(/var LIVE_PAGES = new Set\(\[([^\]]*)\]\)/) || [])[1] || '';
for (const p of ['access', 'operations', 'reference', 'persona']) {
  ok(!liveSet.includes("'" + p + "'"), `静态页 ${p} 不标成实时轮询`);
}

console.log('=== 只读页按需轮询 ===');
const polled = (page, fn) => {
  let from = 0;
  while (true) {
    const start = s.indexOf('setInterval', from);
    if (start < 0) return false;
    const block = s.slice(start, start + 800);
    if (block.includes("'" + page + "'") && block.includes(fn + '(')) return true;
    from = start + 1;
  }
};
ok(polled('redundancy', 'loadRedundancy'), 'redundancy 进页后 15s 轮询');
ok(polled('social-v2', 'refreshV2Activity'), 'social-v2 进页后 15s 轮询');
ok(polled('library', 'loadLibrary'), 'library 已有轮询（存量，不被破坏）');

console.log('=== 切回标签页补刷新 ===');
ok(/visibilitychange[\s\S]{0,900}loadWatchlist\(\)/.test(s), 'visibilitychange 仍补当前页基础数据（存量）');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
