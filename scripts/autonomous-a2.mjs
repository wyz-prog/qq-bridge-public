// M4 真实账户执行器 CLI · 离场自主生活闭环
// 默认 dry-run（只读推演，零写盘）；--once 才真实写游乐场。
// 用法：
//   node scripts/autonomous-a2.mjs --dry            # 默认：只读推演
//   node scripts/autonomous-a2.mjs --once           # 真实执行一次（AWAY）
//   node scripts/autonomous-a2.mjs --frozen         # 冻结态，应被拒
//   node scripts/autonomous-a2.mjs --account-check  # 只读核验 DSH-Away 账户状态
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { A2_DEFAULTS, resolveA2Config, A2Runner } from '../src/autonomous/autonomous-a2-exec-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { auditFilePath } from '../src/autonomous/autonomous-audit-lib.js';

const argv = process.argv.slice(2);
const has = (f) => argv.includes(`--${f}`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-a2-live-'));
const cfg = {
  autonomous: {
    sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
    whitelist: { roots: [path.join(root, 'playground')], apps: ['notepad.exe'] },
    egress: { send_message: false, upload: false, delete_file: false },
    enabled: true
  }
};
const away = { state: 'AWAY', idleMs: 30 * 60000 };
const present = { state: 'PRESENT', idleMs: 0 };
const at = Date.now();

function line(s = '') { process.stdout.write(`${s}\n`); }

if (has('account-check')) {
  // 只读核验账户状态（当前非管理员上下文即可读）
  // net user 中文输出为 GBK，Node 按 latin1 读字节再匹配 ASCII 模式最稳。
  const { execFileSync } = await import('node:child_process');
  try {
    const buf = execFileSync('net', ['user', 'DSH-Away']);
    const raw = buf.toString('latin1');
    const enabled = /\bYes\b/.test(raw);
    const globalNone = /\*None/.test(raw);
    line(`DSH-Away 账户：${enabled ? '启用' : '未启用/不存在'}`);
    line(`全局组：${globalNone ? '*None（非管理员）' : '有成员（需复查）'}`);
  } catch (e) {
    line(`账户查询失败：${e.message}`);
  }
} else {
  const frozen = has('frozen');
  const dry = has('dry') || !has('once');
  const kill = createKillSwitch(cfg);
  if (frozen) kill.freeze({ stateDir: path.join(root, 'state'), at });
  const runner = new A2Runner({ root, cfg, kill });
  const result = runner.runOnce({ presence: dry ? present : away, at });
  line(`模式: ${dry ? 'DRY-RUN（只读，当前在场不触发）' : has('once') ? 'LIVE（真实 AWAY）' : 'DRY-RUN'}`);
  line(`账户: ${runner.a2.account}｜沙箱模式: ${runner.a2.mode}`);
  line(`① 判定: ${result.decision.tick ? 'TICK' : 'SKIP'}｜${result.decision.reason}`);
  line(`② 执行: ${result.execution.outcome}${result.execution.target ? `｜${result.execution.target}` : ''}`);
  line(`③ 归位: ${result.homecoming?.state ?? '未触发'}`);
  line(`④ 审计链: ${result.audit.ok ? '完整' : 'BREACH'}｜条数=${result.audit.lines}`);
  line(`⑤ 冻结态: ${kill.isFrozen()}`);
  line(`事件序列: ${result.events.join(' → ')}`);
  if (!dry) line(`审计文件: ${auditFilePath(path.join(root, 'state'))}`);
}
