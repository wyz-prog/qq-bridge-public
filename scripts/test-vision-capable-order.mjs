// 直读白名单顺序判据（2026-12-11 22:1x）：
// 锁住「精读档排在色块档前面」——pickVisionTier 白名单分支返回首个可用档，
// 把色块档(kilo-auto/free)放首位会让带图轮次的小吉只拿到色块 → 认不清是谁/看不清。
// 纯配置断言，不联网、不烧额度。
import assert from 'node:assert/strict';
import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const cap = cfg.socialV2?.media?.imageDescribe?.visionCapable ?? [];

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

console.log('=== 直读白名单：精读优先于色块档 ===');
check('kilo 色块档不在首位', () => {
  assert.ok(cap.length > 0, '白名单不应为空');
  assert.ok(!/kilo-auto/i.test(cap[0]), `首位不该是色块档 kilo：${cap[0]}`);
});
check('首位是精读档（Intern-S2 / nemotron / InternVL 类）', () => {
  assert.match(cap[0], /Intern-S2|nemotron|InternVL|Doubao-Seed|qwen.*vl|gemma/i, `首位应为精读档：${cap[0]}`);
});
check('kilo 色块档仍在名单内（保留兜底，不硬删）', () => {
  assert.ok(cap.some((t) => /kilo-auto/i.test(t)), 'kilo 应保留在名单末位作兜底');
});
check('kilo 若在名单，必须排在精读档之后', () => {
  const ki = cap.findIndex((t) => /kilo-auto/i.test(t));
  if (ki < 0) return; // 允许彻底移除
  const first = cap.findIndex((t) => /Intern-S2|nemotron|Doubao-Seed/i.test(t));
  assert.ok(first >= 0 && first < ki, `精读档(index ${first}) 应排在 kilo(index ${ki}) 之前`);
});

console.log(`\n=== 直读白名单顺序：${pass}/${pass + fail} PASS ===`);
process.exit(fail ? 1 : 0);
