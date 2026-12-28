#!/usr/bin/env node
// 管理员通道：唯一能改宪法 / 下达管理员命令 / 管她经验的入口。
//
// 为什么单独做一个 CLI，而不是给她一个工具：
//   QQ 会话里的 agent 只有 qq_* 工具（见 plugins/qq-agent-presets/qq-tool-restrict.mjs
//   的 tools.restrict + tools.guard 双重守卫），**没有 bash / write / edit**。
//   所以"她不能改宪法"不是靠一句提示词，而是靠两件事：
//     ① 工具面根本不提供写宪法的能力；
//     ② 唯一写入口是这个 CLI，要跑它得有本机 shell。
//   这两条叠起来，宪法才是"最底层锁定"。
//
// 诚实说明边界：审计链是 tamper-**evident**（改了能发现），不是 tamper-proof
//   （有本机 shell 权、又肯重算整条链的人能绕过）。它防的是误操作和"悄悄改了一行"，
//   不防"有人拿到你电脑的管理员权限"。
//
// 用法：
//   node scripts/admin.js show                     看宪法全文
//   node scripts/admin.js path                     打印所有相关文件路径
//   node scripts/admin.js set --file <path> [--note "为什么改"]
//   node scripts/admin.js command add "别在群里提我工资" [--days 7]
//   node scripts/admin.js command list
//   node scripts/admin.js command revoke <id>
//   node scripts/admin.js log [n]                  看审计链（默认 10 条）
//   node scripts/admin.js verify                   校验审计链完整性
//   node scripts/admin.js experience list [n]      看她自己总结的策略经验
//   node scripts/admin.js experience drop <id>     删掉一条（记错了/不适用了）

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  constitutionPath, auditPath, adminCommandsPath,
  loadAdminCommands, saveAdminCommands,
  appendAudit, verifyAuditChain, readAudit, loadConstitution
} from '../src/constitution-lib.js';
import { loadExperiences, removeExperience, EXPERIENCE_DEFAULTS } from '../src/experience/experience-lib.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATE_DIR = path.join(ROOT, 'state');

function flag(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function needConstitution() {
  const f = constitutionPath(ROOT);
  if (!fs.existsSync(f)) die(`宪法文件不存在：${f}\n先建一个再改。`);
  return f;
}

// ── show ──
function cmdShow() {
  const t = loadConstitution(ROOT);
  if (!t) die('宪法不存在或为空。');
  console.log(t);
  console.log(`\n（路径：${constitutionPath(ROOT)}｜${t.length} 字）`);
}

// ── path ──
function cmdPath() {
  console.log('宪法：      ', constitutionPath(ROOT));
  console.log('命令表：    ', adminCommandsPath(ROOT));
  console.log('审计链：    ', auditPath(ROOT));
  console.log('策略经验：  ', path.join(STATE_DIR, 'experience', 'policy.json'));
  console.log('经验历史：  ', path.join(STATE_DIR, 'experience', 'history.jsonl'));
  console.log('角色卡：    ', path.join(ROOT, 'roles', '小鲸鱼.md'));
  console.log('配置：      ', path.join(ROOT, 'config.json'));
}

// ── set：用文件内容替换宪法 ──
function cmdSet() {
  const src = flag('file');
  const note = flag('note', '');
  if (!src) die('用法：admin.js set --file <新宪法路径> [--note "为什么改"]');
  if (!fs.existsSync(src)) die(`找不到文件：${src}`);
  const target = needConstitution();
  const before = fs.readFileSync(target, 'utf8');
  const after = fs.readFileSync(src, 'utf8');
  if (!after.trim()) die('新宪法是空的，拒绝写入（空宪法等于没有底线）。');

  // 备份到带时间戳的文件，回滚有据可查。
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const bak = `${target}.bak-${ts}`;
  fs.copyFileSync(target, bak);

  fs.writeFileSync(target, after, 'utf8');
  const audit = appendAudit(ROOT, {
    action: 'set-constitution',
    actor: 'admin',
    target: 'constitution.md',
    before: before.slice(0, 4000),
    after: after.slice(0, 4000),
    note: note || `从 ${path.basename(src)} 覆盖`
  });
  console.log(`✓ 宪法已更新（${before.length} → ${after.length} 字）`);
  console.log(`  备份：${bak}`);
  console.log(audit.ok ? `  审计：seq ${audit.record.seq}，hash ${audit.record.hash.slice(0, 16)}…` : `  ⚠ 审计写入失败：${audit.error}`);
  console.log('  下一轮唤醒即生效（不需要重启桥接）。');
}

// ── command ──
function cmdCommand(sub) {
  const file = adminCommandsPath(ROOT);
  // argv 形如 [node, admin.js, command, add, "命令内容", --days, 7]
  // 所以第 3 个位置参数（命令正文 / id）是 argv[4]，不是 argv[3]——argv[3] 是子命令本身。
  const posArg = process.argv[4] && !String(process.argv[4]).startsWith('--') ? String(process.argv[4]) : '';
  const readAll = () => {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(d?.commands) ? d.commands : [];
    } catch {
      return [];
    }
  };

  if (sub === 'list' || sub === undefined) {
    const all = readAll();
    if (!all.length) {
      console.log('当前没有管理员命令。');
      return;
    }
    const now = Date.now();
    for (const c of all) {
      const expired = c.expiresAt && Number(c.expiresAt) <= now;
      const state = c.active === false ? '已撤销' : expired ? '已过期' : '生效中';
      const exp = c.expiresAt ? new Date(Number(c.expiresAt)).toLocaleString('zh-CN', { hour12: false }) : '直到撤销';
      console.log(`[${c.id}] ${state}（${exp}）\n    ${c.text}`);
    }
    return;
  }

  if (sub === 'add') {
    const text = posArg;
    if (!text) die('用法：admin.js command add "命令内容" [--days 7]');
    const days = Number(flag('days', '0'));
    const all = readAll();
    const item = {
      id: crypto.randomBytes(4).toString('hex'),
      text: String(text).slice(0, 500),
      at: Date.now(),
      expiresAt: days > 0 ? Date.now() + days * 86400000 : null,
      active: true
    };
    all.push(item);
    const r = saveAdminCommands(ROOT, all);
    if (!r.ok) die(r.error);
    appendAudit(ROOT, {
      action: 'admin-command-add',
      actor: 'admin',
      target: 'admin-commands.json',
      after: item.text,
      note: days > 0 ? `${days} 天后自动失效` : '直到手动撤销'
    });
    console.log(`✓ 已下达命令 [${item.id}]：${item.text}`);
    console.log(`  ${item.expiresAt ? `有效期至 ${new Date(item.expiresAt).toLocaleString('zh-CN', { hour12: false })}` : '直到手动撤销'}`);
    console.log('  下一轮唤醒会带给她（不需要重启桥接）。');
    return;
  }

  if (sub === 'revoke') {
    const id = posArg;
    if (!id) die('用法：admin.js command revoke <id>');
    const all = readAll();
    const hit = all.find((c) => c.id === id);
    if (!hit) die(`没找到命令 ${id}`);
    hit.active = false;
    hit.revokedAt = Date.now();
    const r = saveAdminCommands(ROOT, all);
    if (!r.ok) die(r.error);
    appendAudit(ROOT, {
      action: 'admin-command-revoke',
      actor: 'admin',
      target: 'admin-commands.json',
      before: hit.text,
      note: `撤销 ${id}`
    });
    console.log(`✓ 已撤销 [${id}]：${hit.text}`);
    console.log('  下一轮唤醒起不再生效。');
    return;
  }

  die(`未知子命令：command ${sub}（可用：add / list / revoke）`);
}

// ── log ──
function cmdLog() {
  const n = Number(process.argv[2]) || 10;
  const recs = readAudit(ROOT);
  if (!recs.length) {
    console.log('审计链还是空的。');
    return;
  }
  for (const r of recs.slice(-n)) {
    const at = new Date(Number(r.at)).toLocaleString('zh-CN', { hour12: false });
    console.log(`#${r.seq} ${at} [${r.action}] ${r.note || ''}`);
    if (r.after) console.log(`    after: ${String(r.after).replace(/\s+/g, ' ').slice(0, 120)}`);
    console.log(`    hash: ${String(r.hash || '').slice(0, 16)}… prev: ${String(r.prevHash || '').slice(0, 16)}…`);
  }
  console.log(`\n共 ${recs.length} 条；完整校验：node scripts/admin.js verify`);
}

// ── verify ──
function cmdVerify() {
  const v = verifyAuditChain(ROOT);
  if (v.ok) {
    console.log(`✓ 审计链完整（${v.total} 条${v.total ? `，链头 ${v.head}…` : ''}）`);
    return;
  }
  console.error(`✗ 审计链断了：第 ${v.brokenAt} 条（seq ${v.seq}）—— ${v.reason}`);
  console.error('  有人改过或删过审计记录。宪法本身可能也被改过，建议核对 git diff 或备份。');
  process.exit(2);
}

// ── experience ──
function cmdExperience(sub) {
  // 同 command：argv[2]=experience, argv[3]=子命令, argv[4]=实际参数
  const posArg = process.argv[4] && !String(process.argv[4]).startsWith('--') ? String(process.argv[4]) : '';
  if (sub === 'list' || sub === undefined) {
    const n = Number(posArg) || 20;
    const { items } = loadExperiences(STATE_DIR, EXPERIENCE_DEFAULTS);
    if (!items.length) {
      console.log('她还没记过策略经验。');
      return;
    }
    const sorted = items.slice().sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0)).slice(0, n);
    console.log(`共 ${items.length} 条（按权重列前 ${sorted.length} 条）：\n`);
    for (const it of sorted) {
      const o = it.outcome === 'good' ? '有效' : it.outcome === 'bad' ? '搞砸了' : '一般';
      console.log(`[${it.id}] 权重 ${Number(it.weight || 0).toFixed(2)} 用过 ${it.hitCount || 0} 次｜${o}`);
      console.log(`   场景：${it.scene}`);
      console.log(`   做法：${it.action}`);
      if (it.evidence) console.log(`   证据：${it.evidence}`);
      console.log();
    }
    return;
  }

  if (sub === 'drop') {
    const id = posArg;
    if (!id) die('用法：admin.js experience drop <id>');
    const r = removeExperience(STATE_DIR, { id, ecfg: EXPERIENCE_DEFAULTS });
    if (!r.ok) die(r.error);
    appendAudit(ROOT, { action: 'experience-drop', actor: 'admin', target: 'policy.json', note: `删掉 ${id}`, after: '' });
    console.log(`✓ 已删掉 ${id}，还剩 ${r.total} 条。`);
    return;
  }

  die(`未知子命令：experience ${sub}（可用：list / drop）`);
}

// ── main ──
const [cmd, sub] = process.argv.slice(2);
switch (cmd) {
  case 'show': cmdShow(); break;
  case 'path': cmdPath(); break;
  case 'set': cmdSet(); break;
  case 'command': cmdCommand(sub); break;
  case 'log': cmdLog(); break;
  case 'verify': cmdVerify(); break;
  case 'experience': cmdExperience(sub); break;
  case undefined:
  case '--help':
  case '-h':
    console.log(`管理员通道（唯一能改宪法的地方）

  show                              看宪法全文
  path                              打印所有相关文件路径
  set --file <path> [--note "..."]  用文件内容替换宪法（自动备份 + 审计）
  command add "内容" [--days 7]     下达管理员命令（不给 --days 就一直有效）
  command list                      看当前命令
  command revoke <id>               撤销一条命令
  log [n]                           看最近 n 条审计
  verify                            校验审计链完整性
  experience list [n]               看她自己总结的策略经验
  experience drop <id>              删掉一条经验

她（QQ 会话里的 agent）没有任何工具能写宪法——只能读（qq_constitution）。
`);
    break;
  default: die(`未知命令：${cmd}（试试 --help）`);
}
