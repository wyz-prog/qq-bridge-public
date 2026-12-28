#!/usr/bin/env node
// reapply-health-patches.mjs — dsh-plugin-health 升级后重放 3 处本地定制（幂等）。
//
// 三处定制（原 patch: patches/dsh-plugin-health@3.1.1.patch，3.3.0 锚点一致）：
//   ① inspect.js: !!js 标签静默（cordis.patch.yml 用 !!js，yaml 默认 schema 不认 → 刷屏告警）
//   ② inspect.js: .bak-* 备份不误报为残留（备份是唯一回退副本，不该给"隔离"按钮一键删）
//   ③ client.js: 设置面板打开从单次 250ms 改成轮询+补按（懒挂载时 250ms 太短，误报打不开）
//
// 锚点不符则报错退出，不盲改。3.1.1 与 3.3.0 实测锚点一致；后续版本若变，报错后人工核对。

import fs from 'node:fs';
import path from 'node:path';

const BASE = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-plugin-health';
const INSPECT = path.join(BASE, 'src', 'repair', 'inspect.js');
const CLIENT = path.join(BASE, 'src', 'ui', 'client.js');
const checkOnly = process.argv.includes('--check');
const MARK1 = 'parseYamlRaw';
const MARK2 = 'backup-files';
const MARK3 = 'SETTINGS_OPEN_TIMEOUT';
/* 2026-12-19 补的第二批：同一插件里另外几个 yaml 入口，同样会把 !!js 刷成告警 */
const EXTRA_FILES = ['src/rescue/boot.js', 'src/runtime/evidence.js', 'src/reliability/report.js'];

if (!fs.existsSync(INSPECT) || !fs.existsSync(CLIENT)) {
  if (checkOnly) { console.log('MISSING'); process.exit(0); }
  console.error('health 插件文件结构变了，未找到 inspect.js/client.js');
  process.exit(2);
}
let ins = fs.readFileSync(INSPECT, 'utf8');
let cli = fs.readFileSync(CLIENT, 'utf8');
const APPLY = path.join(BASE, 'src', 'repair', 'apply.js');
let app = fs.existsSync(APPLY) ? fs.readFileSync(APPLY, 'utf8') : '';
const present = ins.includes(MARK1) && ins.includes(MARK2) && cli.includes(MARK3) && (app === '' || app.includes(MARK1))
  && EXTRA_FILES.every((rel) => {
    const p = path.join(BASE, rel);
    return !fs.existsSync(p) || fs.readFileSync(p, 'utf8').includes("logLevel: 'silent'");
  });
if (checkOnly) { console.log(present ? 'PRESENT' : 'MISSING'); process.exit(0); }
if (present) { console.log('3 处补丁已在位，无需重放（幂等）'); process.exit(0); }

let changed = 0;
// ① !!js 静默
const Y_OLD = `import { parse as parseYaml } from 'yaml'`;
const Y_NEW = `import { parse as parseYamlRaw } from 'yaml'
// 2026-11-26 本地补丁（魏衍喆）：cordis.patch.yml 含 !!js 行内表达式，yaml 默认 schema 不认 →
// 每次 inspect 刷 TAG_RESOLVE_FAILED（面板 60s 轮询=每分钟 6 条），disabled 值退化成字符串。
// 本模块只用 parse 做结构检查，静默告警不影响判定。上游修复前勿删，升级后用本脚本重放。
const parseYaml = (text, opts) => parseYamlRaw(text, { logLevel: 'silent', ...opts })`;
if (!ins.includes(MARK1)) {
  if (!ins.includes(Y_OLD)) { console.error('锚点①未匹配：yaml import 变了'); process.exit(3); }
  ins = ins.replace(Y_OLD, Y_NEW); changed++;
}
// ①b 同一处也要贴到 apply.js（2026-12-19：hygiene 报「缺失或已被覆盖：apply.js」，
// 它按 `parse as parseYaml` 判红；apply.js 解析的是同一份含 !!js 的 patch 文本，同样会刷告警）
if (app !== '' && !app.includes(MARK1)) {
  if (!app.includes(Y_OLD)) { console.error('锚点①b 未匹配：apply.js 的 yaml import 变了'); process.exit(3); }
  app = app.replace(Y_OLD, Y_NEW); changed++;
}
// ①c 同插件里另外三个 yaml 入口（2026-12-19 第二轮：打了 inspect/apply 后仍新增 72 条/90 分钟，
//     说明调用方不止一个）。逐个按同一口径静默，锚点不符就报错退出，不盲改。
const EXTRA = [
  { file: 'src/rescue/boot.js', old: `import { parse as parseYaml, parseDocument, stringify as stringifyYaml } from 'yaml'`,
    neu: `import { parse as parseYamlRaw, parseDocument, stringify as stringifyYaml } from 'yaml'
// 2026-12-19 本地补丁（魏衍喆）：同 inspect.js，!!js 未知标签刷 TAG_RESOLVE_FAILED，只做结构检查不需要告警。
const parseYaml = (text, opts) => parseYamlRaw(text, { logLevel: 'silent', ...opts })` },
  { file: 'src/runtime/evidence.js', old: `import { parse as parseYaml } from 'yaml'`, neu: null },
  { file: 'src/reliability/report.js', old: `import { parseDocument } from 'yaml'`,
    neu: `import { parseDocument as parseDocumentRaw } from 'yaml'
// 2026-12-19 本地补丁（魏衍喆）：同上，parseDocument 也要静默。
const parseDocument = (text, opts) => parseDocumentRaw(text, { logLevel: 'silent', ...opts })` },
];
for (const t of EXTRA) {
  const p = path.join(BASE, t.file);
  if (!fs.existsSync(p)) { console.log('跳过（文件不在）：' + t.file); continue; }
  let src = fs.readFileSync(p, 'utf8');
  if (src.includes('logLevel: \'silent\'')) continue;
  const neu = t.neu ?? Y_NEW;
  if (!src.includes(t.old)) { console.error('锚点未匹配：' + t.file + ' 的 yaml import 变了'); process.exit(4); }
  src = src.replace(t.old, neu);
  fs.writeFileSync(p, src, 'utf8');
  changed++;
  console.log('已静默：' + t.file);
}
// ② .bak-* 不误报残留
const R_OLD = `  const patterns = [/\\.bak-/u, /\\.lock$/u, /\\.lock\\.takeover-/u]
  // This tool's own backups look like residue to a pattern that only knows \`.bak-\`. Flagging the file
  // we just wrote, and offering to quarantine it, would destroy the only copy of what replaced the
  // user's \`cordis.patch.yml\` — the recovery path for the write that needed the backup.
  const ours = new Set(['cordis.patch.yml.bak-plugin-health', \`\${EXEMPTION_FILE}.bak-plugin-health\`])
  for (const root of roots) {
    if (!existsSync(root)) continue
    let entries = []
    try { entries = readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (ours.has(entry.name)) continue
      if (patterns.some((pattern) => pattern.test(entry.name))) {
        findings.push(finding('residue', 'warn', \`Stale residue file: \${entry.name}\`, join(root, entry.name),
          { fix: { kind: 'quarantine', auto: true, target: join(root, entry.name), description: 'Move the residue file to quarantine; it can be restored from there.' } }))
      }
    }
  }`;
const R_NEW = `  // 2026-11-27 本地补丁（魏衍喆）：.bak-* 不是残留，是写入前的唯一回退副本。
  // 原来记成 warn + "隔离"按钮 = 一键删掉 cordis.patch.yml 的恢复路径。
  // 现在：备份合并成一条 info（面板不计数、无修复按钮），只有真会挡下次安装的锁才算 warn。
  const backupPattern = /\\.bak-/u
  const stalePatterns = [/\\.lock$/u, /\\.lock\\.takeover-/u]
  const ours = new Set(['cordis.patch.yml.bak-plugin-health', \`\${EXEMPTION_FILE}.bak-plugin-health\`])
  const backups = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    let entries = []
    try { entries = readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (ours.has(entry.name)) continue
      if (stalePatterns.some((pattern) => pattern.test(entry.name))) {
        findings.push(finding('residue', 'warn', \`Stale lock file: \${entry.name}\`, join(root, entry.name),
          { fix: { kind: 'quarantine', auto: true, target: join(root, entry.name), description: 'Move the leftover lock file to quarantine. Nothing reads it; it only blocks the next install.' } }))
        continue
      }
      if (backupPattern.test(entry.name)) backups.push(join(root, entry.name))
    }
  }
  if (backups.length > 0) {
    const shown = backups.slice(0, 8)
    const rest = backups.length - shown.length
    findings.push(finding('backup-files', 'info',
      \`\${backups.length} backup file\${backups.length === 1 ? '' : 's'} kept in this profile\`,
      \`Written before a change to package.json, the lockfile or cordis.patch.yml. They are not faults and nothing here reads them, but they are the only copy of the state before that change, so they are left alone on purpose.\`
      + \`\\n\${shown.join('\\n')}\${rest > 0 ? \`\\n… and \${rest} more\` : ''}\`,
      { fix: { kind: 'manual', description: 'Keep them, or delete the ones whose rollback copy you no longer need — by hand, when DSH is stopped.' } }))
  }`;
if (!ins.includes(MARK2)) {
  if (!ins.includes(R_OLD)) { console.error('锚点②未匹配：residue 逻辑变了'); process.exit(4); }
  ins = ins.replace(R_OLD, R_NEW); changed++;
}
// ③ 设置面板轮询+补按
const S_OLD = `        const openSettingsSurface = (done) => {
          if (settingsVisible()) { done(true); return }
          if (!clickShellTrigger()) { done(false); return }
          setTimeout(() => done(settingsVisible()), 250)
        }`;
const S_NEW = `        // 2026-11-13 本地补丁（魏衍喆）：单次 250ms 太短，设置面板懒挂载时 31 个 bundle
        // 构建分区经常超时才可见 → 侧栏误报"没能打开设置页"。改轮询+有限次补按（trigger 幂等）。
        const SETTINGS_OPEN_TIMEOUT = 3000
        const SETTINGS_POLL_INTERVAL = 100
        const SETTINGS_REPRESS_AFTER = 1000
        const openSettingsSurface = (done) => {
          const started = Date.now()
          let pressed = 0
          const poll = () => {
            if (settingsVisible()) { done(true); return }
            const elapsed = Date.now() - started
            if (elapsed >= SETTINGS_OPEN_TIMEOUT) { done(false); return }
            if (pressed === 0 || (pressed < 2 && elapsed >= SETTINGS_REPRESS_AFTER * pressed)) {
              if (clickShellTrigger()) pressed += 1
            }
            setTimeout(poll, SETTINGS_POLL_INTERVAL)
          }
          poll()
        }`;
if (!cli.includes(MARK3)) {
  if (!cli.includes(S_OLD)) { console.error('锚点③未匹配：openSettingsSurface 变了'); process.exit(5); }
  cli = cli.replace(S_OLD, S_NEW); changed++;
}
if (changed === 0) { console.log('部分标记在位但主标记缺失，退出以免重复注入'); process.exit(6); }
fs.writeFileSync(INSPECT, ins, 'utf8');
fs.writeFileSync(CLIENT, cli, 'utf8');
if (app !== '') fs.writeFileSync(APPLY, app, 'utf8');
console.log(`health 补丁已重放（${changed} 处）`);
