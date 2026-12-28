// plan 去重戳：plan-nudge 与 plan-recent 共用。
// 为什么抽出来：两份 stampPath/readStamp/writeStamp 除了文件名与时间键名完全一样（jscpd 17 行克隆），
// 只改一处忘了另一处就是「同一个动作被提醒两次」，没有判据能看出来。
import fs from 'node:fs';
import path from 'node:path';

export function planStampPath(stateDir, file) {
  return path.join(stateDir, 'autonomous', file);
}

export function readPlanStamp(stateDir, file) {
  try {
    const raw = JSON.parse(fs.readFileSync(planStampPath(stateDir, file), 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function writePlanStamp(stateDir, file, focus, atKey, now) {
  try {
    const p = planStampPath(stateDir, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify({ startedAt: Number(focus.startedAt) || 0, title: String(focus.title || '').slice(0, 40), [atKey]: now }) + '\n', 'utf8');
  } catch { /* 戳写失败不影响注入，最多下次再提醒一次 */ }
}
