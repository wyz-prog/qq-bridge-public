// 离场自主生活 MVP · 闭环编排 CLI
// 默认在临时目录建"游乐场"，绝不碰真实工作目录；不外发。
// 用法：
//   node scripts/autonomous-mvp.mjs --once            # 走一次完整闭环（AWAY）
//   node scripts/autonomous-mvp.mjs --demo            # 演示：在场/空闲/冷却/冻结四场景
//   node scripts/autonomous-mvp.mjs --frozen          # 冻结态下执行，应被拒
//   node scripts/autonomous-mvp.mjs --presence        # 真实只读 presence 判定（不触发动作）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MvpRunner } from '../src/autonomous/autonomous-exec-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';
import { readAudit, auditFilePath } from '../src/autonomous/autonomous-audit-lib.js';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mvp-live-'));
const cfg = {
  autonomous: {
    whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
    egress: { send_message: false, upload: false, delete_file: false }
  }
};
const away = { state: 'AWAY', idleMs: 30 * 60000 };
const present = { state: 'PRESENT', idleMs: 0 };
const at = Date.now();

function line(s = '') { process.stdout.write(`${s}\n`); }

if (has('presence')) {
  // 真实只读判定：复用现成探针逻辑，不触发任何自主动作
  const { busySnapshot } = await import('./lib-busy.mjs');
  const snap = await busySnapshot();
  line(`真实只读探针：桥日志空闲 ${snap?.gapMin ?? '?'}min（不触发任何自主动作）`);
} else if (has('demo')) {
  const scenarios = [
    ['在场 → 不触发', present, null],
    ['AWAY 空闲足够 → 执行', away, null],
    ['AWAY 但冷却中 → 不触发', away, at - 5 * 60000],
    ['冷却结束 → 再执行', away, at - 20 * 60000]
  ];
  for (const [name, presence, lastDecisionAt] of scenarios) {
    const rRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mvp-demo-'));
    const rCfg = { autonomous: { ...cfg.autonomous, whitelist: { roots: [path.join(rRoot, 'playground')], apps: ['notepad.exe'] } } };
    const runner = new MvpRunner({ root: rRoot, cfg: rCfg });
    const result = runner.runOnce({ presence, at, forceRest: false, lastDecisionAt });
    line(`【${name}】tick=${result.decision.tick}｜reason=${result.decision.reason}｜执行=${result.execution.outcome}`);
    line(`  审计: ${result.events.join(' → ')}｜链完整=${result.audit.ok}`);
  }
} else {
  const frozen = has('frozen');
  const kill = createKillSwitch(cfg);
  if (frozen) kill.freeze({ stateDir: path.join(root, 'state'), at });
  const runner = new MvpRunner({ root, cfg, kill });
  const result = runner.runOnce({ presence: away, at });
  line(`游乐场: ${path.join(root, 'playground')}`);
  line(`审计文件: ${auditFilePath(path.join(root, 'state'))}`);
  line(`① 判定: ${result.decision.tick ? 'TICK' : 'SKIP'}｜${result.decision.reason}`);
  line(`② 执行: ${result.execution.outcome}${result.execution.target ? `｜${result.execution.target}` : ''}`);
  line(`③ 归位: ${result.homecoming?.state ?? '未触发'}`);
  line(`④ 审计链: ${result.audit.ok ? '完整' : 'BREACH'}｜条数=${result.audit.lines}`);
  line(`事件序列: ${result.events.join(' → ')}`);
  line(`冻结态: ${kill.isFrozen()}`);
}
