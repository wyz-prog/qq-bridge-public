#!/usr/bin/env node
/**
 * 体量闸每日巡逻 —— pre-commit 第 ⑨ 道拦不住 `git commit --no-verify`，
 * 这道巡逻是兜底层：每天量一次「已经进了 HEAD 的东西」有没有越线。
 *
 * 为什么判红只量 --committed 而不是工作区：工作区里有并行线没提交的改动，
 * 量工作区会把别人的账算到今天头上，天天假红，最后没人看。
 *
 * 但这留了个洞：文件是在**写的过程中**长大的，等它进 HEAD 已经是既成事实。
 * 所以 2026-12-18 加了第二段——工作区「生长监控」：
 *   量工作区，但只报「HEAD 还没超线、工作区已超线」的文件（= 正在长出来的新巨石），
 *   这些写进 state/CAP-GROWING.md，只提醒不判红（不改退出码）。
 *   已经在 HEAD 里超线的历史欠账不算「生长」，不会天天刷屏。
 *
 * 用法：node scripts/file-cap-patrol.mjs
 * 计划任务：schtasks /TN "qq-bridge-file-cap-patrol"
 *   （每天 11:20；已设 StartWhenAvailable，漏跑会在下次唤醒时补跑）
 *
 * 结果去哪看：
 *   state/file-cap-patrol.log   每次都追加一行（OK / WARN / RED + 尾部输出），只追加不改
 *   state/CAP-ALERT.md          红了才写，绿了自动删除 —— 看到这个文件就说明有人绕闸了
 *   state/CAP-GROWING.md        有文件正在长过线才写，没有了自动删除
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCapFailures, renderPlanSection } from './factory-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const LOG = path.join(STATE, 'file-cap-patrol.log');
const ALERT = path.join(STATE, 'CAP-ALERT.md');
const GROWING = path.join(STATE, 'CAP-GROWING.md');

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
  + `${pad(now.getHours())}:${pad(now.getMinutes())}`;

fs.mkdirSync(STATE, { recursive: true });

const gate = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'file-cap-gate.mjs'), ...args], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  windowsHide: true, // 计划任务经 hidden-run.vbs 起，父进程无控制台；不带的子进程会弹出黑窗
});

const r = gate(['--committed']);

// exit 2 是「量不到就不报绿」（git/tar 挂了、路径不对）。这种必须当红报，
// 否则闸坏了还天天显示 OK，比没闸更糟。
const ok = r.status === 0;
const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
const tail = out.split(/\r?\n/).filter(Boolean).slice(-14).join('\n');

// ── 生长监控（不判红）────────────────────────────────────
const wt = gate([]);
const wtOut = `${wt.stdout || ''}${wt.stderr || ''}`.trim();
const wtFail = parseCapFailures(wtOut);
const committedFail = parseCapFailures(out);
const growing = wtFail.filter((f) => !committedFail.some((c) => c.file === f.file));

if (growing.length) {
  // 谁在写（2026-12-18）：生长中的文件顺手标一下租约档位——`leased` 是真有会话在改，
  // `recent` 是无主但刚被写，`orphan` 是早就在那没人认领。量不到就不标，不挡巡逻。
  const WHO_LABEL = { leased: '有活跃租约', recent: '刚被写过·无租约', orphan: '无主残留', clean: '干净' };
  const whoOf = (file) => {
    const w = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'who-writes.mjs'), '--json', file], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    try { const v = JSON.parse(w.stdout).items[0].verdict; return WHO_LABEL[v] || v; } catch { return ''; }
  };
  const rows = growing.map((x) => ({ ...x, who: whoOf(x.file) }));
  const plans = growing.slice(0, 5).map((f) => {
    const sc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'factory-scan.mjs'), f.file], {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    });
    const report = (sc.stdout || '').trim();
    const sug = report.match(/→ 建议先切：(\S+?)（/);
    return { ...f, report: report || '(扫描无输出)', suggest: sug ? sug[1] : null };
  });
  fs.writeFileSync(GROWING, [
    '# 生长监控：有文件正在长过线（还没进 HEAD）',
    '',
    `- 时间：${stamp}`,
    '- 判据：HEAD 未超线、工作区已超线 —— 说明它是在**这次会话里**长出来的新巨石',
    '- 不判红的原因：并行线未提交的改动不该算成今天的红；但也不能不报，等它进 HEAD 就晚了',
    '- 处置：趁还在写的时候按下面的切点切开，别等提交时被闸拦下来再回头拆',
    '',
    '## 正在生长（' + growing.length + ' 个）',
    '',
    ...rows.map((x) => `- \`${x.file}\` ${x.lines}/${x.cap}，已超 ${x.over} 行${x.who ? `｜谁在写：${x.who}` : ''}`),
    '',
    ...renderPlanSection(plans),
    '',
  ].join('\n'), 'utf8');
} else {
  fs.rmSync(GROWING, { force: true });
}
const growNote = growing.length ? `生长中 ${growing.map((x) => `${path.basename(x.file)}+${x.over}`).join(' ')}` : '';

if (ok) {
  fs.appendFileSync(LOG, `${stamp}  ${growing.length ? 'WARN' : 'OK '}${growNote ? '  ' + growNote : ''}\n`, 'utf8');
  fs.rmSync(ALERT, { force: true });
  console.log(`[patrol] ${stamp} OK —— HEAD 没有文件越过体量天花板${growNote ? `；但工作区有正在长的：${growNote}` : ''}`);
  process.exit(0);
}

const reason = r.status === 2 ? '闸自己跑不动（量不到就不报绿）' : 'HEAD 里有文件越过体量天花板';
fs.appendFileSync(LOG, `${stamp}  RED  exit=${r.status}${growNote ? '  ' + growNote : ''}\n${tail}\n`, 'utf8');

// 2026-12-18：报警要直接带「从哪切」。过去这里只说"超线了"，人还得再扫一遍才知道怎么拆，
// 每天多花二十分钟——这正是「防巨石要人维护」的成本来源。现在顺手把切点方案扫出来贴进报警。
const failures = committedFail;
const plans = [];
for (const f of failures.slice(0, 5)) {
  const sc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'factory-scan.mjs'), f.file], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
  });
  const report = (sc.stdout || '').trim();
  const sug = report.match(/→ 建议先切：(\S+?)（/);
  plans.push({ ...f, report: report || '(扫描无输出)', suggest: sug ? sug[1] : null });
}
if (failures.length) fs.appendFileSync(LOG, `  超线文件：${failures.map((x) => `${x.file}(+${x.over})`).join(' ')}\n`, 'utf8');

fs.writeFileSync(ALERT, [
  '# 体量闸巡逻报警',
  '',
  `- 时间：${stamp}`,
  `- 结论：${reason}（exit ${r.status}）`,
  '- 含义：pre-commit 第 ⑨ 道没拦住，最可能是提交时用了 `git commit --no-verify`',
  '- 处置：看下面清单，要么把文件拆小，要么确实是历史欠账就走',
  '  `node scripts/file-cap-gate.mjs --update --adopt --reason "<为什么先欠着>"`',
  '- 恢复：处理完手动跑一次 `node scripts/file-cap-patrol.mjs`，绿了这个文件会自动删掉',
  '',
  ...(failures.length
    ? [`## 超线清单（${failures.length} 个）`, '', ...failures.map((x) => `- \`${x.file}\` ${x.lines}/${x.cap}，超 ${x.over} 行`), '']
    // 判红了却抠不出文件，必须明说，不许显示成「一切正常」——这种多半是闸的输出格式变了
    : ['## 超线清单（0 个）', '', '_闸判红了，但按现有格式一个文件都没抠出来：多半是 file-cap-gate 输出格式变了，去修 parseCapFailures。_', '']),
  ...renderPlanSection(plans),
  '## 原始输出（尾部 14 行）',
  '',
  '```',
  tail || '(没有任何输出)',
  '```',
  '',
].join('\n'), 'utf8');

console.error(`[patrol] ${stamp} RED exit=${r.status} —— ${reason}`);
console.error(tail);
process.exit(1);