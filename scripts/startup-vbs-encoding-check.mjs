#!/usr/bin/env node
/**
 * startup-vbs-encoding-check.mjs — 启动文件夹 VBS 编码巡检
 *
 * 根因（2026-12-16 / 2026-12-17 两次实证）：
 *   WSH/VBScript 把无 BOM 的 UTF-8 源文件按系统 ANSI(GBK) 解码。中文注释是多字节
 *   UTF-8 序列，错位后字节数对不齐，换行可能被吞，`Set sh = CreateObject(...)`
 *   整句失效，运行到 `sh.Run` 才抛 800A01A8「缺少对象: 'sh'」。
 *
 * 允许态：
 *   1. 纯 ASCII（7-bit）：任何代码页都一致，最稳；
 *   2. GBK(936) 可解码且不含非法 UTF-8 序列：本机中文 ANSI 码页，配 CRLF。
 *
 * 判红：
 *   - UTF-8 BOM；
 *   - 无 BOM 但严格 UTF-8 可解码且含非 ASCII 字符；
 *   - 非法 UTF-8 但 GBK 解码后仍含替换字符；
 *   - LF-only 换行（VBS 传统入口按 CRLF 最稳，避免注释吞换行）。
 *
 * 用法：
 *   node scripts/startup-vbs-encoding-check.mjs            # 只巡检
 *   node scripts/startup-vbs-encoding-check.mjs --fix      # 备份后把风险项归一为 ASCII/GBK+CRLF
 *   node scripts/startup-vbs-encoding-check.mjs --dry-run  # 配合 --fix 只报告不改盘
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STARTUP = process.env.STARTUP_DIR || path.join(
  os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows',
  'Start Menu', 'Programs', 'Startup'
);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TMP_ROOT = path.join(ROOT, 'state', 'startup-vbs-encoding-backup');

const argv = process.argv.slice(2);
const FIX = argv.includes('--fix');
const DRY = argv.includes('--dry-run');

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const gbk = new TextDecoder('gb18030');

function analyze(file) {
  const bytes = fs.readFileSync(file);
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const nonAscii = [...bytes].some((b) => b > 127);
  let validUtf8 = true;
  try { utf8Strict.decode(bytes); } catch { validUtf8 = false; }
  const gbkText = gbk.decode(bytes);
  const utf8Text = validUtf8 ? utf8Strict.decode(bytes) : '';
  const sourceText = validUtf8 && !bom ? utf8Text : gbkText;
  const gbkReplacement = gbkText.includes('\uFFFD');
  const hasCRLF = gbkText.includes('\r\n');
  const hasLFonly = /(?<!\r)\n/.test(gbkText);

  const problems = [];
  if (bom) problems.push('UTF-8 BOM');
  if (nonAscii && validUtf8 && !bom) problems.push('UTF-8 无 BOM + 非 ASCII（会被按 GBK 误读）');
  if (nonAscii && !validUtf8 && gbkReplacement) problems.push('GBK 解码出现替换字符');
  if (nonAscii && hasLFonly) problems.push('LF-only 换行');

  return { bytes, bom, nonAscii, validUtf8, gbkText, utf8Text, sourceText, gbkReplacement, hasCRLF, hasLFonly, problems };
}

function backup(file, base) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dest = path.join(TMP_ROOT, `${base}.bak-${stamp}`);
  fs.copyFileSync(file, dest);
  return dest;
}

/** 把非 ASCII 注释翻成英文等价说明；代码行、路径、字符串原样保留。 */
function normalizeText(text) {
  let next = text;
  next = next
    .replace(/' 开机自启入口：把 DSH \+ SnowLuma \+ qq-bridge 全部拉起，全程无可见窗口。/,
      "' Logon entry: starts DSH + SnowLuma + qq-bridge with no visible window.")
    .replace(/' 为什么改成 VBS（2026-10-28 00:37）：/,
      "' Why VBS (2026-10-28 00:37): ")
    .replace(/'   原来的 qq-dsh-bridge-autostart\.bat 有一句 `node "/srv/\qq-bridge\\scripts\\spawn-hidden\.mjs" bootall`，/,
      "'   The old bat called spawn-hidden.mjs bootall, but node was not in the early logon PATH. ")
    .replace(/'   但 node 装在 WorkBuddy 的私有目录里，\*\*开机时并不在系统 PATH\*\* —— 实测在仅含/,
      "'   Node lives in a private WorkBuddy dir; at logon the system PATH alone cannot find it. ")
    .replace(/'   System32 的 PATH 下找不到 node。那句调用必然失败，所以自启一直没生效，/,
      "'   The bare node call failed, so autostart did not work until this VBS. ")
    .replace(/'   每次都得手动拉。（boot-all\.bat 内部倒是补了 PATH，但外层调用发生在修正之前。）/,
      "'   boot-all.bat fixes PATH internally, but too late for the outer call.")
    .replace(/'   换成 VBS 顺带解决第二个问题：原来那个 bat 会在桌面闪一个 cmd 窗口，/,
      "'   The VBS also avoids the old bat's visible cmd window. ")
    .replace(/'   用户明确反馈过这类窗口干扰。Run 的第二个参数传 0 = SW_HIDE，完全隐藏。/,
      "'   The user explicitly rejected flashing windows; arg 0 = SW_HIDE.")
    .replace(/' 为什么不直接在这里拉 bridge：/,
      "' Why not start bridge here: ")
    .replace(/'   bridge 依赖 DSH 与 SnowLuma 就绪，依赖顺序由 boot-all\.bat 负责/,
      "'   bridge depends on DSH/SnowLuma readiness; boot-all.bat owns the order.")
    .replace(/'   （DSH → SnowLuma:3001 就绪 → 探测 DSH 端口写 config → bridge daemon）。/,
      "'   DSH -> SnowLuma:3001 -> detect DSH port/config -> bridge daemon.")
    .replace(/'   它内部每一步都有 skip-if-already-running，重复运行是安全的。/,
      "'   Each step skips if already running, so reruns are safe.")
    .replace(/' 排障：本脚本每跑一次都会往 /srv/\qq-bridge\\state\\autostart\.log 追加记录。/,
      "' Troubleshooting: each run appends to /srv/\qq-bridge\\state\\autostart.log.")
    .replace(/'   开机后若桥接没起来，先看这个文件 —— 没有记录说明自启项本身没被触发。/,
      "' If bridge is down after logon, this file first proves whether the entry itself fired.")
    .replace(/' 写法说明：过程定义统一放在主流程之前，不用前向引用，降低语法风险。/,
      "' Style: define procedures before main flow to reduce forward-reference risk.")
    .replace(/' 追加一行到 autostart\.log。日志写失败绝不能影响主流程，所以整体 On Error。/,
      "' Append one autostart.log line; logging failure must not break the main flow.")
    .replace(/' 1\) 先拉起 QQ 主程序 —— SnowLuma 需要 QQ 进程在线才能 hook。/,
      "' 1) Launch QQ first; SnowLuma needs the QQ process online to hook.")
    .replace(/'    路径失效或 QQ 已在跑都不该中断后续引导，所以包 On Error。/,
      "' Missing path or already-running QQ must not stop the chain; wrap On Error.")
    .replace(/' 2\) 给 QQ 15 秒完成启动与自动登录。不用 ping\/timeout 等外部命令 ——/,
      "' 2) Wait 15 s for QQ sign-in. Use native Sleep, not ping/timeout.")
    .replace(/'    VBS 原生 Sleep 更可靠，也不存在 Git Bash 抢 PATH 的坑。/,
      "'   Native VBS Sleep is reliable and avoids PATH-side shell quirks.")
    .replace(/' 3\) 总控引导。第二个参数 0 = 隐藏窗口；第三个参数 False = 不等待返回。/,
      "' 3) Launch boot-all. Arg 0 = hidden; False = do not wait.")
    .replace(/' 小吉的日常杂活循环：每 5 分钟采一条桌面用量、每天 23:50 落用量摘要、20:30 跑小修小补扫描。/,
      "' 2026-12-14: xiaoji daily maintenance loop: desktop samples every 5 min, summary at 23:50, handy scan at 20:30.")
    .replace(/' 计划任务在这台机器上跑不起来（实测一律卡 running），沿用仓库既有做法：开机静默起常驻 node。/,
      "' Task Scheduler is blocked here; use the proven Startup VBS + hidden resident node chain.")
    .replace(/' WB-TaskFollow — 换账号自动同步定时任务（事件驱动，隐藏窗口常驻）/,
      "' WB-TaskFollow: sync scheduled tasks after account switch (event-driven, hidden resident watcher).")
    .replace(/' 监听 ~\/\.workbuddy\/logs\/AppStartup\.log 的 accountUid 变化，变化即把有效 automations 迁到新账号/,
      "' Watch accountUid changes in AppStartup.log, then move valid automations to the new account.")
    .replace(/' 排障：watcher 没起来先看 task-follow\\watcher-live\.log \/ watcher-live\.err；pythonw 无控制台窗口/,
      "' If the watcher is down, inspect task-follow watcher-live.log/watch-er; pythonw has no console.")
    .replace(/' 本机日常维护：开机 180 秒后静默运行 /srv/\tools\\pc-maintenance\\maintain\.cjs/,
      "' Local maintenance: run /srv/\tools\\pc-maintenance\\maintain.cjs hidden, 180 s after logon.")
    .replace(/' 覆盖：DSH 快照 \/ Trae 日志 \/ Trae 缓存\(仅Trae未运行\) \/ 崩溃转储/,
      "' Covers DSH snapshot, Trae logs, Trae cache only when Trae is closed, crash dumps.")
    .replace(/' 默认不做：回收站、Edge 缓存、DSH 旧会话归档（在脚本 CONFIG 里手动开启）/,
      "' Off by default: Recycle Bin, Edge cache, old DSH session archiving; enable in script CONFIG.")
    .replace(/' 优先用 WorkBuddy 自带的 node，取版本号最大的一个/,
      "' Prefer the newest WorkBuddy bundled node.exe.")
    .replace(/' 回退到 D 盘 node/, "' Fall back to D-drive node.")
    .replace(/' 最后回退到 PATH/, "' Last fallback: PATH node.")
    .replace(/' 隐藏窗口，延迟 180 秒，后台运行/, "' Hidden window; delay 180 s, run in background.")
    .replace(/' 开机自启：静默拉起 Ollama 服务（给 DSH 记忆的语义检索用嵌入）。/,
      "' Silent Ollama autostart for the embedding service used by DSH memory semantic search.")
    .replace(/' 为什么需要它（2026-10-31）：/, "' Why this exists (2026-10-31): ")
    .replace(/'   DSH 的记忆（mnemon）要语义检索就必须有 embedding。已把 cordis\.patch\.yml 的/,
      "'   mnemon needs embeddings for semantic retrieval; cordis.patch.yml enables ")
    .replace(/'   embedding\.enabled 打开并指向本机 Ollama，但 Ollama 服务不在线时，/,
      "'   embedding.enabled and points at local Ollama. If Ollama is offline, ")
    .replace(/'   写入会退化成「无向量」（mnemon 自己保证关键词检索仍可用，不会报错），/,
      "'   writes degrade to no-vector rows; keyword search still works and no error is raised. ")
    .replace(/'   却也拿不到语义召回 —— 等于白装。所以必须保证 11434 常年可答。/,
      "'   Without embeddings semantic recall is absent, so keep port 11434 alive.")
    .replace(/' 为什么不用 Ollama 自带的托盘自启：/, "' Why not Ollama tray autostart: ")
    .replace(/'   它装出来的 Startup\\Ollama\.lnk 会拉起带 GUI 的托盘程序（背着一整套 CUDA 库），/,
      "'   its Startup Ollama.lnk launches the GUI tray with the full CUDA stack, ")
    .replace(/'   对一个只做 CPU 文本嵌入的场景纯属浪费。这里改成直接 serve，无窗口、无托盘。/,
      "'   which is wasteful for CPU-only text embedding. This file starts serve directly, no tray/window.")
    .replace(/'   原链接已改名为 Ollama\.lnk\.disabled-by-bridge 保留，需要恢复随时可改回。/,
      "'   The original link was renamed Ollama.lnk.disabled-by-bridge for rollback.")
    .replace(/' 为什么环境变量要在 VBS 里设：/, "' Why set env vars in this VBS: ")
    .replace(/'   模型必须落 D 盘（用户明确要求不放 C）。OLLAMA_MODELS 虽已 setx 到用户级，/,
      "'   models must live on D: (not C:). OLLAMA_MODELS is already setx at user level, ")
    .replace(/'   但自启时机早于部分用户环境刷新，这里在进程级再钉一次，双保险。/,
      "'   but logon may precede env refresh, so pin them at process level as a second guard.")
    .replace(/'   注意：ws\.Environment\("PROCESS"\) 只影响由本脚本 Run 出来的子进程。/,
      "'   PROCESS env only affects children launched by this script.")
    .replace(/' 为什么不起 SnowLuma\/bridge：那条链由 qq-bridge-autostart\.vbs 负责，职责分开。/,
      "' SnowLuma/bridge are owned by qq-bridge-autostart.vbs; keep responsibilities separate.")
    .replace(/'   本脚本只管 embed 服务，重复运行是安全的（端口已被占时新实例自行退出）。/,
      "' This VBS only owns the embed service; reruns are safe because a bound port exits by itself.")
    .replace(/' 排障：日志写 /srv/\Ollama\\autostart\.log；没记录 = 自启项本身没被触发。/,
      "' Troubleshooting: /srv/\Ollama\\autostart.log; no record means the startup entry did not run.")
    .replace(/' 进程级环境变量：确保模型目录指向 D/, "' Process env: keep model directory on D:")
    .replace(/' 第二个参数 0 = SW_HIDE（完全无窗口）；第三个参数 False = 不等待返回/,
      "' Arg 0 = SW_HIDE; False = do not wait for exit.")
    .replace(/rem 2026-12-11 修正：bat :loop \+ explorer 会弹可见 cmd 黑窗口。/,
      "' 2026-12-11 fix: bat :loop + explorer used to flash a visible cmd window.")
    .replace(/rem 改用 node launcher（detached \+ windowsHide），守护与自愈都在 node 层，全程无窗口。/,
      "' Use a detached windowsHide node launcher; guard/self-heal live in node with no window.")
    .replace(/' 与 BuddySwitchGuard-autostart\.vbs 同模式：启动文件夹 -> hidden node launcher -> detached 保活。/,
      "' Same chain as BuddySwitchGuard: Startup folder -> hidden node launcher -> detached keepalive.")
    .replace(/' 只拉起 wb-auth-sync-launcher\.mjs（负责 buddy-switch 切换后把明文 info 搬到 5\.13 新目录）。/,
      "' Launches wb-auth-sync-launcher.mjs: after buddy-switch changes plaintext info, copy it to the 5.13 dir.")
    .replace(/' Window state 0 = SW_HIDE，第三参 False = 不等待。/,
      "' Window state 0 = SW_HIDE; third arg False = do not wait.");
  // 兜底：没有专门映射的非 ASCII 内容先拦下来，避免把乱码写回 VBS。
  if (/[^\x00-\x7F]/.test(next)) return text;
  return next;
}

function normalizeBytes(text) {
  const crlf = text.replace(/\r?\n/g, '\r\n');
  return Buffer.from(crlf, 'latin1');
}

function main() {
  if (!fs.existsSync(STARTUP)) {
    console.log(`SKIP Startup 不存在: ${STARTUP}`);
    process.exit(0);
  }

  const vbs = fs.readdirSync(STARTUP, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.vbs$/i.test(e.name))
    .map((e) => path.join(STARTUP, e.name));

  const risky = [];
  for (const file of vbs) {
    const a = analyze(file);
    if (a.problems.length) risky.push({ file, ...a });
  }

  if (!risky.length) {
    console.log(`✓ Startup 中 ${vbs.length} 个 VBS 编码合规（ASCII 或 GBK/CRLF）`);
    process.exit(0);
  }

  console.log(`✗ ${risky.length} 个 VBS 有编码风险：`);
  for (const item of risky) {
    console.log(`  · ${path.basename(item.file)}：${item.problems.join('；')}`);
  }

  if (!FIX) {
    console.log('\n修法：node scripts/startup-vbs-encoding-check.mjs --fix（先备份再归一；--dry-run 只报告）');
    process.exit(1);
  }

  const unresolved = [];
  for (const item of risky) {
    const text = normalizeText(item.sourceText);
    if (/[^\x00-\x7F]/.test(text)) {
      unresolved.push(item);
      console.log(`✗ 未归一化，仍含非 ASCII：${path.basename(item.file)}`);
      continue;
    }
    const next = normalizeBytes(text);
    if (!DRY) {
      const backupPath = backup(item.file, path.basename(item.file));
  fs.writeFileSync(item.file, next);
      console.log(`FIXED ${path.basename(item.file)}（备份 ${path.relative(ROOT, backupPath)}）`);
    } else {
      console.log(`DRY   ${path.basename(item.file)}`);
    }
  }

  if (DRY) process.exit(1);
  const fixed = risky.filter((r) => !unresolved.includes(r));
  const after = fixed.map((r) => analyze(r.file));
  const remain = after.filter((a) => a.problems.length);
  if (unresolved.length || remain.length) {
    for (const r of unresolved) console.log(`✗ 未归一：${path.basename(r.file)}`);
    for (const r of remain) console.log(`✗ 仍有风险：${path.basename(r.file)} ${r.problems.join('；')}`);
    process.exit(1);
  }
  console.log('✓ 已归一完成');
}

main();
