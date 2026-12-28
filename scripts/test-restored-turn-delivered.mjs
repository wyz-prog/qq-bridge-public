// 重连恢复的在途回合「已开口」回归测试（2026-12-08）
//
// 现场：turn 还在跑时事件流断开（00:22–00:41 同一 session 被恢复 6 次）。
// 重连后 collector 由快照重建，但 sendToolSucceededSessions 只活在内存里、已经空了，
// 回合真正结束时被判「零工具、一条没发」→ 纠偏重投又生成一轮 → 对方收到同一句两次
// （state/ai-sent.json 12-05 23:31 同文两条，12-08 00:35/00:44 同文两条）。
//
// 修法三条：
//   ① 只给当前映射 / 后台工作者会话恢复在途回合；
//   ② 断线前这一轮已经发过消息（aiSent 有 > turnStart 的发送）→ 记「已开口」；
//   ③ 回合结束时按 deliveredTurn 收尾，不再纠偏重投。
//
// 本测试两层：ai-sent 账本真实行为 + bridge.js 接线静态核对（不需要跑桥接）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed += 1;
};

// ── 1. aiSent.lastSentAt 的真实行为 ─────────────────────────────────────
const { createAiSentLedger } = await import(pathToFileURL(path.join(ROOT, 'src/ai-sent.js')).href);
const tmpFile = path.join(os.tmpdir(), `ai-sent-test-${process.pid}.json`);
try { fs.unlinkSync(tmpFile); } catch { /* 首次没有 */ }
const ledger = createAiSentLedger(tmpFile);
check('空账本 lastSentAt 返回 0', ledger.lastSentAt('private:1') === 0);
ledger.record('private:1', '第一句', 1000);
ledger.record('private:1', '第二句', 5000);
ledger.record('private:2', '别人的话', 9000);
check('lastSentAt 取同一会话的最后一次', ledger.lastSentAt('private:1') === 5000);
check('lastSentAt 不串会话', ledger.lastSentAt('private:2') === 9000);
check('未知会话 lastSentAt 返回 0', ledger.lastSentAt('private:3') === 0);
// 判据：lastSent >= turnStart 才算「这一轮开过口」
const spoke = (turnStart, lastSent) => turnStart > 0 && lastSent >= turnStart;
check('开过口：最后发送晚于回合开始', spoke(1000, 5000) === true);
check('没开过口：最后发送早于回合开始', spoke(8000, 5000) === false);
check('时间缺失不猜（turnStart=0）', spoke(0, 5000) === false);
try { fs.unlinkSync(tmpFile); } catch { /* 清理失败不影响结论 */ }

// ── 2. bridge.js 接线静态核对 ───────────────────────────────────────────
const src = ['bridge-rebuild-in-flight-collector.js', 'bridge-session-retire.js', 'bridge-islands-peel-1.js', 'mux/mux-handle-turn-end.js', 'bridge.js'].map((f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')).join(String.fromCharCode(10));
const needle = (label, pattern) => check(label, pattern.test(src));

needle('只恢复当前映射 / 工作者会话的在途回合',
  /const liveIds = Object\.values\((?:(?:getState\(\))|state)\.sessions \|\| \{\}\);/);
needle('非当前映射直接跳过恢复',
  /if \(!liveIds\.includes\(sessionId\) && !isWorker\) return;/);
needle('保留后台工作者会话白名单',
  /sessionId === visionWorkerSessionId \|\| sessionId === (?:getSlangLearnerSessionId\(\)|slangLearnerSessionId)/);
needle('记录在途回合的起始时间',
  /openStartAt\.set\(event\.data\?\.turn, eventAt\(entry, event\)\)/);
needle('用 aiSent 最后发送时间判断断线前是否已开口',
  /aiSent\.lastSentAt\(keyOfSession\)/);
needle('已开口的回合登记到 restoredDeliveredTurns',
  /restoredDeliveredTurns\.add\(`\$\{sessionId\}:\$\{turn\}`\)/);
needle('回合结束消费「已开口」标记',
  /restoredDeliveredTurns\.delete\(`\$\{frame\.sessionId\}:\$\{ended\?\.turn \?\? ''\}`\)/);
needle('「已开口」按 deliveredTurn 参与出站决策',
  /sendToolSucceededSessions\.has\(frame\.sessionId\) \|\| restoredSpoke \|\| aiSpokeThisTurn/);
needle('回执兜底：turn-end 用 aiSent 最后发送时间判本轮已开口',
  /aiSpokeThisTurn = turnStartAt > 0 && Number\(aiSent.*lastSentAt.*\(key\)/);
needle('退役时清掉本会话的「已开口」标记',
  /if \(t\.startsWith\(`\$\{sessionId\}:`\)\) restoredDeliveredTurns\.delete\(t\);/);

// 反向：确认没有退回「无条件给所有快照恢复 collector」的旧写法
check('没有丢弃当前映射判据（旧写法）',
  !/function rebuildInFlightCollector\(sessionId, records\) \{\s*if \(!Array\.isArray\(records\) \|\| !records\.length\) return;\s*const eventOf/.test(src));

console.log(failed === 0 ? '\n✅ 重连恢复回合「已开口」测试通过' : `\n❌ ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
