// 判据：把 state/loomy-balances.json（真实积分写盘）映射成控制台账号总览的 Loomy 行。
// 现场 2026-12-06：账号总览里 Loomy 只显示「每日自动赠送」，credits 恒 -1 读不到真实余额；
// loomy-credits-fetch.mjs 能实时拉到三个 key 的余额，但控制台看不到。本次把两处接起来。
//
// 判据（先红后绿）：
//   ① 三个 key 的 uid 与 loomy-balances.json 的 key-1/2/3 对上 → 每行带真实可用积分；
//   ② detail 里 permanent/daily 拆开显示；
//   ③ 缺文件/坏 JSON/过期（非今天）→ 不编造数字，显示「未采集」；
//   ④ 余额为 0 正常显示，不当成缺数据；
//   ⑤ 不打印完整 key，只留掩码。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.env.BRIDGE_ROOT || 'D:/qq-bridge';
let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};

// 被测模块（新增）：src/loomy-console-credit.mjs
const modPath = path.join(ROOT, 'src', 'loomy-console-credit.mjs');
if (!fs.existsSync(modPath)) {
  console.error('✗ 模块不存在：src/loomy-console-credit.mjs（红：还没实现）');
  process.exit(1);
}
const { loomyCreditRows, todayLocal } = await import('file://' + modPath.replace(/\\/g, '/'));

const today = todayLocal();
const doc = {
  date: today,
  at: new Date().toISOString(),
  source: 'loomyad.xunfei.cn/api/v1/points/records',
  balances: { 'key-1': 4647, 'key-2': 4556, 'key-3': 4792 },
  detail: {
    'key-1': { ok: true, permanent: 4, daily: 4643, available: 4647, total: 4647, records: 1331, key: 'd1656e…b5fc' },
    'key-2': { ok: true, permanent: 0, daily: 4556, available: 4556, total: 4556, records: 2495, key: 'ed507b…93bb' },
    'key-3': { ok: true, permanent: 0, daily: 4792, available: 4792, total: 4792, records: 2972, key: '186d24…a4c1' },
  },
};

// ① 三 key 对上，带真实余额
const rows = loomyCreditRows(['key-1', 'key-2', 'key-3'], doc, today);
check('① 三 key 都映射出真实可用积分',
  rows.length === 3 && rows[0].available === 4647 && rows[1].available === 4556 && rows[2].available === 4792,
  JSON.stringify(rows));
// ② permanent/daily 拆分
check('② 永久/每日拆分显示',
  /永久\s*4/.test(rows[0].detail) && /每日\s*4643/.test(rows[0].detail),
  rows[0].detail);
// ③ 过期不编造数字
const stale = loomyCreditRows(['key-1'], { ...doc, date: '2026-12-03' }, today);
check('③ 非今日数据标未采集、不编造',
  stale[0].available === null && /未采集/.test(stale[0].detail),
  JSON.stringify(stale));
// ③b 坏输入
const bad = loomyCreditRows(['key-1'], null, today);
check('③b 缺数据不抛错', bad.length === 1 && bad[0].available === null, JSON.stringify(bad));
// ④ 余额 0 正常显示
const zero = loomyCreditRows(['key-x'], { date: today, balances: { 'key-x': 0 }, detail: { 'key-x': { ok: true, permanent: 0, daily: 0 } } }, today);
check('④ 余额 0 当成真实值不当缺数据', zero[0].available === 0, JSON.stringify(zero));
// ⑤ 不泄漏完整 key（detail 里只允许出现掩码样式）
check('⑤ 不下发完整凭据 key',
  rows.every((r) => !/d1656e[0-9a-f]{20}/.test(JSON.stringify(r))), JSON.stringify(rows));

console.log(`\n${pass}/${pass + fail} PASS`);
process.exit(fail ? 1 : 0);
