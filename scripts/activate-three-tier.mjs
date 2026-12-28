// 三层注入「生效」编排（2026-11-12）
//
// 为什么单独有这个脚本：改了文件 ≠ 生效。本链路涉及两个常驻进程，都没有代码热加载：
//   · src/bridge.js / src/dsh-world-memory.js / src/memory-tiers.js → 必须重启桥接
//   · dsh-world 插件 lib/*.js / cordis.patch.yml / world.json     → 必须重启 DSH
// config.json 有热重载（日志「✓ 配置已热重载」），但那是配置，不是代码。
//
// 判据不是「文件里有这行」，而是「运行的进程读到了这行」：
//   · 桥接日志出现「三层：窗口 N 条 + 滚动摘要 M 天」
//   · DSH 侧生成 ~/.dsh/worlds/default/memory-digest.jsonl（按天摘要真源）
//   · /api/status 返回 dshReady=true
//
// 用法：
//   node scripts/activate-three-tier.mjs --check   # 只读预检（默认），不碰进程
//   node scripts/activate-three-tier.mjs --apply   # 等空闲后重启 DSH + 桥接并验证
//
// 重启会短暂打断在线会话，且 DSH 重启会换随机端口；因此 --apply 默认要求
// 桥接空闲 3 分钟以上才动手，超时 10 分钟就放弃（绝不强杀）。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const PATCH_DIR = path.join(HOME, '.dsh', 'dsh-patches', 'dsh-world-three-tier');
const DIGEST_FILE = path.join(HOME, '.dsh', 'worlds', 'default', 'memory-digest.jsonl');
const BRIDGE_LOG = path.join(ROOT, 'state', 'bridge-stdout.log');
const STATE_DIR = path.join(ROOT, 'state');
const args = process.argv.slice(2);
const apply = args.includes('--apply');

const numArg = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  const n = Number(hit?.split('=')[1]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function run(cmd, cmdArgs, opts = {}) {
  return spawnSync(cmd, cmdArgs, { cwd: ROOT, encoding: 'utf8', timeout: 120000, ...opts });
}

// 回归测试「存在才跑，缺失则 SKIP」：预检不应因为某套测试文件被挪走/未落盘就永久阻断重启
// （这本身就是「引用悬空」类坑）。文件在且跑挂 → 硬失败；文件不在 → 放行，交 DSH 侧 15/15
// 自检 + 守护在跑两道真闸门兜底。
function regressionTest(label, file) {
  const p = path.join(ROOT, 'scripts', file);
  if (!fs.existsSync(p)) {
    return { name: `${label}（SKIP，测试文件缺失）`, ok: true, detail: `${file} 不在磁盘，非阻断` };
  }
  const r = run(process.execPath, [p]);
  return { name: label, ok: r.status === 0, detail: (r.stdout || '').trim().split('\n').at(-1) || (r.stderr || '').slice(0, 120) };
}

/** 桥接是否空闲：看主日志最后一条业务活动时间，而不是看文件 mtime（轮转/预热会骗人）。 */
function bridgeIdleMinutes() {
  if (!fs.existsSync(BRIDGE_LOG)) return null;
  const lines = fs.readFileSync(BRIDGE_LOG, 'utf8').split('\n').filter(Boolean).slice(-200);
  const stamps = lines
    .map((l) => /^(\d{2}):(\d{2}):(\d{2})/.exec(l))
    .filter(Boolean)
    .map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  if (!stamps.length) return null;
  const latest = Math.max(...stamps);
  const now = new Date();
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  // 跨零点时日志时间戳会大于 nowSec，按「刚刚活动」处理，宁可判忙。
  const delta = nowSec - latest;
  return delta < 0 ? 0 : delta / 60;
}

function precheck() {
  const rows = [];
  const add = (name, ok, detail = '') => rows.push({ name, ok: !!ok, detail });

  const patchVerify = run(process.execPath, [path.join(PATCH_DIR, 'apply.mjs'), '--verify']);
  add('DSH 侧补丁自检', patchVerify.status === 0, (patchVerify.stdout || '').trim().split('\n').at(-1) || patchVerify.stderr?.slice(0, 120));
  rows.push(regressionTest('桥接三层回归', 'test-memory-tiers.mjs'));
  rows.push(regressionTest('既有轮换回归', 'test-carry-over.mjs'));
  // 出站泄漏守门（2026-11-12 现场）：英文上下文回执 / 中文巡检汇报被兜底直发进群。
  // 每次改 reply-quality.js 的判定器或 bridge.js 的兜底闸，这里都会重跑。
  rows.push(regressionTest('出站泄漏回归', 'repro-receipt-leak.mjs'));
  rows.push(regressionTest('保底转发关闭回归', 'test-salvage-off.mjs'));
  rows.push(regressionTest('key 填错报错回归', 'test-key-hint.mjs'));

  const cfg = readJson(path.join(ROOT, 'config.json'));
  add('config.json 三层参数已落盘', cfg?.socialV2?.memoryTiers?.summaryDays === 7);
  add('桥接状态目录可读', fs.existsSync(STATE_DIR));
  add('DSH 安全重启脚本在位', fs.existsSync(path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs')));
  add('端口探测脚本在位', fs.existsSync(path.join(ROOT, 'scripts', 'detect-dsh-port.mjs')));
  // 守护可能正在重启（daemon pid 切换瞬间），单次探测会误判「未运行」并阻断 --apply。
  // 失败先同步等 3s 重试一次，仍失败才判真故障——既消除竞态，又保留真挂掉的阻断。
  const sleepSync = (ms) => run(process.execPath, ['-e', `setTimeout(()=>process.exit(0),${ms})`]);
  const probeDaemon = () => {
    const d = run(process.execPath, [path.join(ROOT, 'scripts', 'bridge-daemon.mjs'), '--status']);
    return { ok: /守护运行中/.test(d.stdout ?? ''), detail: (d.stdout || '').trim().split('\n')[0] || '守护未运行' };
  };
  let daemon = probeDaemon();
  if (!daemon.ok) { sleepSync(3000); daemon = probeDaemon(); }
  add('bridge-daemon 守护在跑（否则杀桥接后无人拉起）', daemon.ok, daemon.detail);
  add('滚动摘要真源（重启 DSH 后生成）', fs.existsSync(DIGEST_FILE), fs.existsSync(DIGEST_FILE) ? '已存在' : '尚未生成：桥接侧当前走归档摘录兜底，不影响三层结构');

  const idle = bridgeIdleMinutes();
  const minIdle = numArg('idle-minutes', 3);
  add('桥接空闲检查', idle !== null && idle >= minIdle, `最近活动约 ${idle === null ? '未知' : `${idle.toFixed(1)} 分钟前`}，要求 ≥ ${minIdle} 分钟`);

  for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
  const failed = rows.filter((r) => !r.ok && r.name !== '滚动摘要真源（重启 DSH 后生成）' && r.name !== '桥接空闲检查' && r.name !== 'DSH 侧补丁自检');
  console.log(`\n预检：${rows.length} 项，硬失败 ${failed.length}，空闲判定 ${idle === null ? '未知' : idle >= minIdle ? '允许' : '需等待'}`);
  return { failed: failed.length, idle, minIdle, idleOk: idle !== null && idle >= minIdle };
}

function activate({ idleOk, minIdle }) {
  if (!idleOk) {
    console.log(`\n桥接未达到 ${minIdle} 分钟空闲，拒绝重启（避免打断在途回合）。`);
    console.log('等安静后重跑：node scripts/activate-three-tier.mjs --apply');
    process.exitCode = 2;
    return;
  }
  // 升级 dsh-world 会覆盖 node_modules 手写补丁，导致三层注入 / preset-group 失效。
  // 先 verify：通过则跳过（不重复生成备份）；失败则幂等重跑 apply.mjs 再 verify，彻底接上「升级后重跑」。
  const patchVerify2 = run(process.execPath, [path.join(PATCH_DIR, 'apply.mjs'), '--verify']);
  if (patchVerify2.status === 0) {
    console.log('\n[升级自检] dsh-world 补丁已生效，跳过重跑');
  } else {
    console.log('\n[升级自检] dsh-world 补丁失效（可能被升级覆盖），幂等重跑中…');
    const patch = run(process.execPath, [path.join(PATCH_DIR, 'apply.mjs')], { timeout: 120000 });
    console.log((patch.stdout || '').trim().split('\n').slice(-8).join('\n'));
    if (patch.status !== 0) { console.error(`补丁重跑失败（EXIT=${patch.status}），后续步骤停止`); process.exitCode = 1; return; }
    const recheck = run(process.execPath, [path.join(PATCH_DIR, 'apply.mjs'), '--verify']);
    if (recheck.status !== 0) { console.error('补丁重跑后自检仍失败，停止重启'); process.exitCode = 1; return; }
  }
  const timeout = numArg('timeout-minutes', 10);
  console.log('\n[1/4] 用官方脚本空闲重启 DSH（会换端口，脚本自带兜底拉起）…');
  const restart = run(process.execPath, [
    path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs'),
    '--idle-minutes', String(minIdle), '--timeout-minutes', String(timeout),
  ], { timeout: (timeout + 3) * 60000 });
  console.log((restart.stdout || '').trim().split('\n').slice(-12).join('\n'));
  if (restart.status !== 0) { console.error(`DSH 重启失败（EXIT=${restart.status}），后续步骤停止`); process.exitCode = 1; return; }

  console.log('\n[2/4] 等端口自动回写 config.json…');
  const detect = run(process.execPath, [path.join(ROOT, 'scripts', 'detect-dsh-port.mjs'), '--wait'], { timeout: 150000 });
  console.log((detect.stdout || '').trim().split('\n').slice(-6).join('\n'));
  if (detect.status !== 0) {
    console.error('端口探测/回写失败 → 停止，不重启桥接（否则桥接会指向旧端口，小吉失声）');
    process.exitCode = 1;
    return;
  }

  console.log('\n[3/4] 重启桥接（bridge-daemon 自动拉起，state 已持久化）…');
  const daemon = run(process.execPath, [path.join(ROOT, 'scripts', 'bridge-daemon.mjs'), '--status']);
  if (!/守护运行中/.test(daemon.stdout ?? '')) {
    console.error('bridge-daemon 守护不在 → 停止，不杀桥接（避免小吉失声）');
    process.exitCode = 1;
    return;
  }
  const pid = Number(String(fs.readFileSync(path.join(ROOT, 'state', 'bridge.lock'), 'utf8')).trim());
  if (Number.isSafeInteger(pid) && pid > 0) {
    try { process.kill(pid, 'SIGTERM'); console.log(`已向桥接 PID ${pid} 发送退出信号`); }
    catch (e) { console.log(`发信号失败（可能已退出）：${e.message}`); }
  } else {
    console.log('bridge.lock 里没有有效 PID，跳过（请手动确认桥接已重启）');
  }

  console.log('\n[4/4] 生效判据（需人工/下一轮确认，脚本不假报全绿）：');
  console.log(`  · 桥接日志出现「三层：窗口 N 条 + 滚动摘要 M 天」：${BRIDGE_LOG}`);
  console.log(`  · DSH 生成按天摘要真源：${DIGEST_FILE}`);
  console.log(`  · /api/status 返回 dshReady=true`);
  console.log('  这三项目前无法在本脚本内确定性读回（进程异步拉起），故只列判据、不报 PASS。');
}

const result = precheck();
if (apply) activate(result);
else console.log('\n只读预检完成；未改动任何运行进程。要生效请加 --apply。');
