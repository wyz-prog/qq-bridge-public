// 每日摘要落盘单测（2026-11-17）
// 守三条：日期校验（只认 YYYY-MM-DD）、超长截断、同一天重复写以最新一条为准。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendDigest, readDigestDays, dayOf, normalizeDay, DIGEST_MAX_CHARS } from '../src/daily-digest.js';

let pass = 0; let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`); }
  catch (e) { fail++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-test-'));
const file = path.join(dir, 'memory-digest.jsonl');

console.log('\n[1] 日期与长度');
check('normalizeDay 只认 YYYY-MM-DD', () => {
  if (normalizeDay('2026-11-17') !== '2026-11-17') throw new Error('合法日期被拒');
  for (const bad of ['2026/11/17', '11-17', '', 'day:2026-11-17']) {
    if (normalizeDay(bad) !== '') throw new Error(`脏日期被放行：${bad}`);
  }
});
check('dayOf 返回本地日期', () => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayOf())) throw new Error(`格式不对：${dayOf()}`);
});
check('空内容 / 非法日期抛错', () => {
  let n = 0;
  for (const bad of [{ text: '   ', day: '2026-11-17' }, { text: '有内容', day: '2026-13-01' }]) {
    try { appendDigest({ ...bad, file }); } catch { n++; }
  }
  if (n !== 2) throw new Error(`应抛 2 次，实际 ${n}`);
});
check('超长截断到上限', () => {
  const r = appendDigest({ text: '啊'.repeat(DIGEST_MAX_CHARS + 500), day: '2026-11-16', file });
  if (r.chars !== DIGEST_MAX_CHARS) throw new Error(`截断后 ${r.chars}`);
});

console.log('\n[2] 落盘与去重');
check('写入后能读出该天', () => {
  appendDigest({ text: '· 今天修了摘要断更', day: '2026-11-17', file });
  const days = readDigestDays(file);
  if (!days.has('2026-11-17') || !days.has('2026-11-16')) throw new Error(`读到 ${[...days].join(',')}`);
});
check('同一天重复写不报错，且以最新一条为准', () => {
  appendDigest({ text: '· 旧版本', day: '2026-11-17', file });
  appendDigest({ text: '· 新版本', day: '2026-11-17', file });
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    .filter((r) => r.turnId === 'day:2026-11-17');
  const latest = rows.sort((a, b) => b.at - a.at)[0];
  if (latest.text !== '· 新版本') throw new Error(`最新一条是 ${latest.text}`);
});
check('写前留当天备份', () => {
  if (!fs.existsSync(`${file}.bak-2026-11-17`)) throw new Error('没找到当天备份');
});
check('原文件保留历史行（只追加不删）', () => {
  const n = fs.readFileSync(file, 'utf8').trim().split('\n').length;
  if (n < 4) throw new Error(`行数只有 ${n}`);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
