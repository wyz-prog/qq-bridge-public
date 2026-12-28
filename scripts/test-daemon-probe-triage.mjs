// #68 回归：守护判活三态与看护阈值决策
//
// 现场（2026-12-22）：detached 长跑守护里 tasklist/CIM 间歇失灵，旧 pidAlive
// 把探测失败当"死"，活的 guard/sup 被误判死 → 重复拉起、实例膨胀。
// 本测试锁三态口径：探测失败 ≠ 不存在；连续确证 dead 才拉起，unknown 绝不动作。
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  ALIVE, DEAD, UNKNOWN,
  triageKill0, triageTasklist, watchDecision, cleanExitPlan,
} = await import(pathToFileURL(path.join(ROOT, 'scripts', 'lib-daemon-probe.mjs')).href);

let failed = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed += 1;
};

// ── triageKill0 ──────────────────────────────────────────────────────
check('EPERM 算活着（存在但无权访问）', triageKill0({ code: 'EPERM' }) === ALIVE);
check('ESRCH 确证已死', triageKill0({ code: 'ESRCH' }) === DEAD);
check('EACCES 归存疑（不判死）', triageKill0({ code: 'EACCES' }) === UNKNOWN);
check('无 code 错误归存疑', triageKill0({}) === UNKNOWN);
check('空错误归存疑', triageKill0(null) === UNKNOWN);

// ── triageTasklist ────────────────────────────────────────────────────
check('tasklist 命中 PID 行 = 活', triageTasklist('node.exe  33612 Console 1  40,120 K', 33612) === ALIVE);
check('tasklist 空输出 = 死', triageTasklist('', 33612) === DEAD);
check('tasklist 不含该 PID = 死', triageTasklist('node.exe  7196 Console 1  30,000 K', 33612) === DEAD);
check('PID 边界不串号（3361 不命中 33612）', triageTasklist('node.exe  3361 Console', 33612) === DEAD);

// ── watchDecision ─────────────────────────────────────────────────────
const empty = { dead: 0, unknown: 0 };

// alive 清零
{
  const d = watchDecision(ALIVE, { dead: 2, unknown: 3 }, 3, 6);
  check('alive 清零 dead/unknown 计数', d.streak.dead === 0 && d.streak.unknown === 0);
  check('alive 动作 hold', d.action === 'hold');
}

// dead 连续达阈值才 spawn
{
  let s = empty;
  const d1 = watchDecision(DEAD, s, 3, 6);
  check('dead 第 1 轮 hold（不拉起）', d1.action === 'hold' && d1.streak.dead === 1);
  const d2 = watchDecision(DEAD, d1.streak, 3, 6);
  check('dead 第 2 轮 hold', d2.action === 'hold' && d2.streak.dead === 2);
  const d3 = watchDecision(DEAD, d2.streak, 3, 6);
  check('dead 第 3 轮 spawn', d3.action === 'spawn' && d3.streak.dead === 3);
}

// unknown 全程不 spawn，达上限只 warn
{
  let s = empty;
  let spawned = false;
  for (let i = 1; i <= 6; i += 1) {
    const d = watchDecision(UNKNOWN, s, 3, 6);
    if (d.action === 'spawn') spawned = true;
    s = d.streak;
    if (i === 6) check('unknown 第 6 轮 warn（不拉起）', d.action === 'warn' && d.streak.unknown === 6);
  }
  check('unknown 全程未 spawn', !spawned);
}

// dead 后转 alive，计数清零
{
  const d1 = watchDecision(DEAD, empty, 3, 6);
  const d2 = watchDecision(ALIVE, d1.streak, 3, 6);
  check('dead 一轮后转 alive 清零', d2.streak.dead === 0 && d2.action === 'hold');
}

// unknown 后转 alive，计数清零
{
  const d1 = watchDecision(UNKNOWN, empty, 3, 6);
  const d2 = watchDecision(ALIVE, d1.streak, 3, 6);
  check('unknown 一轮后转 alive 清零', d2.streak.unknown === 0);
}

// ── cleanExitPlan（2026-12-23：code=0 自退被当主动重启无限重拉）──────────
{
  const dup = cleanExitPlan({ consoleAlive: true, ageMs: 6000 });
  check('控制台还通 → 不拉（重复实例自退）', dup.relaunch === false && dup.reason === 'console-alive');
  check('不拉也排复核，不是躺平', dup.delayMs > 0);
}
{
  const fresh = cleanExitPlan({ consoleAlive: false, ageMs: 60_000 });
  check('真退了且活够久 → 立即拉起', fresh.relaunch === true && fresh.delayMs === 0);
}
{
  const young = cleanExitPlan({ consoleAlive: false, ageMs: 5_000 });
  check('活太短 → 补足防抖再拉', young.relaunch === true && young.delayMs === 15_000);
}
{
  const unknownAge = cleanExitPlan({ consoleAlive: false });
  check('拿不到存活时长 → 当老实例立即拉', unknownAge.relaunch === true && unknownAge.delayMs === 0);
}

console.log(failed === 0 ? '\n✅ 判活三态与看护阈值测试通过' : `\n❌ ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
