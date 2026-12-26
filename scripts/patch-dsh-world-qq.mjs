#!/usr/bin/env node
// patch-dsh-world-qq.mjs — 给 dsh-world 打「QQ 私聊进家」补丁，可重复执行。
//
// 为什么需要它：~/.dsh/profiles/<profile>/node_modules/dsh-world 是装出来的包，
// DSH 升级/重装会整份覆盖，运行时改动（archiveSelection.js / history.js）就没了 ——
// 表现是「家又不知道 QQ 上说了啥」，而且不报错，属于最难查的一类静默失败。所以把补丁
// 写成幂等脚本：已打过（文件里有 [qq-home-patch] 标记）就什么都不做；没打过才按锚点插入；
// 锚点找不到（上游改版）就退出码 1 并说明，绝不半截写入。
//
// 被谁调用：scripts/restart-dsh-when-idle.mjs 在拉起 DSH 之前跑一次（与 cookie / profile 守卫并列）。
// 手动：node scripts/patch-dsh-world-qq.mjs [--dry-run] [--profile-dir <profile 目录>]
//
// 补丁内容：
//   1. archiveSelection.js：在归档选择器最前面插一段「额外放行」——
//      archiveScope=home 时，QQ **私聊**（bridge state/sessions.json 里 private:* 指向的会话）也算家的一部分。
//      只加一段前置判断、不改上游任何分支，所以上游重排/换写法时不容易把补丁碰坏。
//      【踩过的坑】别改 runtime.js 的 `world?.archiveSession ?? ...` —— index.js 总会传
//      archiveSession=createArchiveSelection(...)，那段兜底函数永远不执行（2026-11-17 试过，
//      重启后归档 0 条）。真正的闸门在 createArchiveSelection。
//   2. archive.js：跳过 QQ 桥接种进会话的系统提示（「【当前时间】…【宪法…】」那条），
//      它是以 user 消息形式存的，不排掉就会被当成她的记忆、被家里当成老大的话。
//   3. history.js：家的记忆块现在混了 QQ 私聊的轮次，开头那句别再一律说成「在家里」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MARK = '[qq-home-patch]';
const DRY = process.argv.includes('--dry-run');
const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : '';
};

// ── archiveSelection.js ────────────────────────────────────────────────────
const ARCH_IMPORT_ANCHOR = "import { existsSync, realpathSync } from 'node:fs';";
const ARCH_IMPORT = "import fs from 'node:fs';";
const ARCH_HELPER_ANCHOR = 'export const validArchiveScope';
const ARCH_HELPER = `// [qq-home-patch] 本地补丁 2026-11-17：QQ **私聊**也归档进家（她只有一个，家和 QQ 共用一份记忆）。
// 为什么补在这里而不是 runtime.js：index.js 总会传 archiveSession=createArchiveSelection(...)，
// runtime.js 里那段 \`world?.archiveSession ?? ...\` 的兜底函数根本轮不到执行（踩过）。
// DSH 的会话 header 里没有聊天键（私聊/群聊 cwd 一样），只能回桥接 state/sessions.json 查表；
// 只认 sessions（聊天键 → 当前会话 id）这份，退役的上百个旧会话不往回倒。
// 被 dsh-world 升级覆盖后用 scripts/patch-dsh-world-qq.mjs 重打（别手改）。
const QQ_STATE_FILE = '/srv/\\\qq-bridge\\\\state\\\\sessions.json';
let qqKindCache = { at: 0, map: new Map() };
let qqWarned = false;
function qqChatKey(sessionId) {
    let stat;
    try { stat = fs.statSync(QQ_STATE_FILE); } catch { return ''; }
    if (stat.mtimeMs !== qqKindCache.at) {
        const map = new Map();
        try {
            const raw = JSON.parse(fs.readFileSync(QQ_STATE_FILE, 'utf8'));
            for (const [key, id] of Object.entries(raw?.sessions ?? {})) map.set(String(id), String(key));
        }
        catch { /* 读不到就当不知道 */ }
        qqKindCache = { at: stat.mtimeMs, map };
    }
    return qqKindCache.map.get(sessionId) || '';
}
/** 会话表读不到时只在日志里说一次；静默失败比报错更难查。 */
function qqWarnIfMissing() {
    if (qqWarned) return;
    try { fs.statSync(QQ_STATE_FILE); return; } catch { /* 真的没有 */ }
    qqWarned = true;
    try { console.warn(\`dsh-world: 读不到 \${QQ_STATE_FILE}，QQ 私聊这阵子不进家（桥接没起？起来后自动恢复）\`); } catch { /* 没日志口就算了 */ }
}
/** 该 session 是不是 QQ 私聊。只认当前映射（sessions.json），退役旧会话不往回倒。 */
function isQqPrivate(id) {
    qqWarnIfMissing();
    return qqChatKey(id).startsWith('private:');
}`;

const ARCH_FUNC_ANCHOR = '    return id => {';
const ARCH_GUARD = `        // [qq-home-patch] QQ **私聊**也算家的一部分：同一份记忆的另一个入口。
        // 这段只「额外放行」，不改上游任何判断，上游改写法也不容易把补丁碰坏。
        if (scope === 'home' && !isHome(id) && isQqPrivate(id)) return true;`;

// 新版上游（dsh-world 2026-11 之后）把选择器收成了单行箭头表达式，没有块体、也没有 ctx。
// 这时不能插语句，只能就地改那一行的返回条件（仍然只「额外放行」，原有判断一字不动）。
const ARCH_LINE_OLD = "    return id => (scope !== 'home' || isHome(id)) && inWorkspace(id, true);";
const ARCH_LINE_NEW = `    // [qq-home-patch] QQ **私聊**也算家的一部分：同一条命的另一个入口（只额外放行，原有判断不动）。
    return id => (scope !== 'home' || isHome(id) || isQqPrivate(id)) && inWorkspace(id, true);`;

// ── archive.js ────────────────────────────────────────────────────────────
const AR_CONST_ANCHOR = "export const conversationRecordId = (worldId, sessionId, messageId) => createHash('sha256').update(JSON.stringify([worldId, sessionId, messageId])).digest('hex');";
const AR_CONST = `// [qq-home-patch] QQ 桥接建会话时会把系统提示种成一条 user 消息（「【当前时间】…【宪法…】…」），
// 不排掉就会当成她的记忆存进归档；家里读记忆块时会把这段规则文本当成老大说的话。
// 只认这一句特征串，命中即丢，不按会话判断（archive.js 拿不到会话表）。
const QQ_SEED_MARK = '【宪法 · 最高优先级 · 你改不了】';`;
const AR_OLD = '    const visible = visibleText(message.content);';
const AR_NEW = `    const visible = visibleText(message.content);
    // [qq-home-patch] 种进会话的系统提示不算对话，别当她的记忆。
    // 只在 QQ 会话（preset=qq-chat-v2）里判，别把别的会话里恰好出现这句话的真发言也吞掉。
    if (header.agentPreset === 'qq-chat-v2' && event.type === 'user/message' && !outgoing && visible.includes(QQ_SEED_MARK))
        return [];`;

// ── history.js ────────────────────────────────────────────────────────────
// 2026-12-16：上游给这句加了「从 ${earliest} 到 ${latest}」和 ${others}，老锚点失配 → 补丁静默跳过。
// 锚点与注入串都按上游现文重写；语义不变：不再一律说成「在家里」。
const HISTORY_OLD = '        ? `这是我最近的聊天记录：我在家里（「${homeTitle(names)}」）最近 ${lines.length} 轮，从 ${earliest} 到 ${latest}，有我和${names.partner}说的话${others}，也有我自己过日子时说的。`';
const HISTORY_NEW = `        // [qq-home-patch] 家的记忆现在混了 QQ 私聊的轮次，别再一律说成「在家里」。
        ? \`这是我最近的聊天记录：最近 \${lines.length} 轮，从 \${earliest} 到 \${latest}，有在家里（「\${homeTitle(names)}」）说的，也有我在 QQ 上私聊时说的（session 标记不同，都是我自己）\${others}，还有我自己过日子时说的话。\``;

function readIf(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function writeChecked(file, text) {
  if (DRY) return;
  // 临时文件必须保留 .js 后缀：node --check 按最近一份 package.json 的 type 判 ESM，
  // 用 .tmp 后缀会被当成 CommonJS，import 语句直接报错（假失败）。
  const tmp = `${file}.qqpatch.tmp.js`;
  fs.writeFileSync(tmp, text);
  try {
    execFileSync(process.execPath, ['--check', tmp], { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: 'pipe' });
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`改完的语法没通过 node --check，不落盘：${String(error?.stderr ?? error?.message ?? error).slice(0, 300)}`);
  }
  fs.renameSync(tmp, file);
}

/** @returns {{state:'patched'|'already'|'skip'|'fail', note:string}} */
function patchSelection(file) {
  const text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 archiveSelection.js（版本太旧/未安装？）' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过' };
  if (!text.includes('createArchiveSelection')) {
    return { state: 'fail', note: '锚点没找到（上游可能改版）：文件里没有 createArchiveSelection' };
  }
  let out;
  let how;
  if (text.includes(ARCH_LINE_OLD)) {
    out = text.replace(ARCH_LINE_OLD, ARCH_LINE_NEW);
    how = '单行表达式版';
  } else if (text.includes(ARCH_FUNC_ANCHOR)) {
    out = text.replace(ARCH_FUNC_ANCHOR, `${ARCH_FUNC_ANCHOR}\n${ARCH_GUARD}`);
    how = '块体版';
  } else {
    return {
      state: 'fail',
      note: `锚点没找到（上游又改版）：单行版缺「${ARCH_LINE_OLD.trim()}」，块体版缺「${ARCH_FUNC_ANCHOR.trim()}」`,
    };
  }
  out = out.replace(ARCH_HELPER_ANCHOR, `${ARCH_HELPER}\n${ARCH_HELPER_ANCHOR}`);
  if (!out.includes(ARCH_IMPORT)) out = out.replace(ARCH_IMPORT_ANCHOR, `${ARCH_IMPORT_ANCHOR}\n${ARCH_IMPORT}`);
  writeChecked(file, out);
  return { state: 'patched', note: `archiveSelection.js 已打补丁（QQ 私聊进家，${how}）` };
}

function patchArchive(file) {
  const text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 archive.js（未安装？）' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过' };
  if (!text.includes(AR_OLD)) {
    return { state: 'fail', note: '锚点没找到（上游可能改版）：缺「const visible = visibleText(message.content);」' };
  }
  let out = text.replace(AR_OLD, AR_NEW);
  out = out.replace(AR_CONST_ANCHOR, `${AR_CONST_ANCHOR}\n${AR_CONST}`);
  writeChecked(file, out);
  return { state: 'patched', note: 'archive.js 已打补丁（种子提示不进归档）' };
}

function patchHistory(file) {
  const text = readIf(file);
  if (text == null) return { state: 'skip', note: '没有 history.js（未安装？）' };
  if (text.includes(MARK)) return { state: 'already', note: '已打过' };
  if (!text.includes(HISTORY_OLD)) {
    // 只是记忆块开头那句话的措辞，对不上就跳过 —— 不能因为它把「QQ 进家」这个功能性补丁也算失败。
    return { state: 'cosmetic', note: '文案那句对不上（上游改写了）→ 跳过，不影响记忆归档' };
  }
  writeChecked(file, text.replace(HISTORY_OLD, HISTORY_NEW));
  return { state: 'patched', note: 'history.js 文案已改' };
}

/** 旧版补丁打在 runtime.js 里，属于死代码（见文件头）。发现了只提示，不去动它。 */
function checkStaleRuntime(file) {
  const text = readIf(file);
  return text != null && text.includes(MARK);
}

// 默认扫所有 profile；--profile-dir 可指定单个（测试用）。
const explicit = argOf('--profile-dir');
let profiles = [];
if (explicit) {
  profiles = [path.resolve(explicit)];
} else {
  const root = path.join(os.homedir(), '.dsh', 'profiles');
  try {
    profiles = fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== 'node_modules')
      .map((e) => path.join(root, e.name))
      .filter((dir) => fs.existsSync(path.join(dir, 'node_modules', 'dsh-world', 'lib', 'archiveSelection.js')));
  } catch { profiles = []; }
}

if (!profiles.length) {
  console.log('[world-patch] 没找到装 dsh-world 的 profile，跳过');
  process.exit(0);
}

let failed = 0;
for (const profile of profiles) {
  const lib = path.join(profile, 'node_modules', 'dsh-world', 'lib');
  const name = path.basename(profile);
  if (checkStaleRuntime(path.join(lib, 'runtime.js'))) {
    console.log(`[world-patch] ⚠ ${name}/runtime.js 里还留着旧补丁（无害但不生效，建议从 .bak 还原）`);
  }
  for (const [file, fn] of [['archiveSelection.js', patchSelection], ['archive.js', patchArchive], ['history.js', patchHistory]]) {
    try {
      const r = fn(path.join(lib, file));
      if (r.state === 'fail') { failed += 1; console.log(`[world-patch] ✗ ${name}/${file}：${r.note}`); }
      else if (r.state === 'cosmetic') console.log(`[world-patch] ⚠ ${name}/${file}：${r.note}`);
      else console.log(`[world-patch] ${r.state === 'patched' ? '✓' : '·'} ${name}/${file}：${r.note}${DRY && r.state === 'patched' ? '（dry-run 未写入）' : ''}`);
    } catch (error) {
      failed += 1;
      console.log(`[world-patch] ✗ ${name}/${file}：${String(error?.message ?? error).slice(0, 300)}`);
    }
  }
}
process.exit(failed ? 1 : 0);
