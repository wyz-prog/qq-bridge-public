#!/usr/bin/env node
/**
 * credentials 锁自愈（2026-12-16）
 *
 * 现场：
 *   `.credentials.yaml.lock` 是 dsh-atomic-write 的跨进程写锁（wx 创建、内容是 pid），
 *   它的默认等待只有 2 秒。DSH 启动早期某个写入者建了锁却没释放（Windows 上 rm 撞占用
 *   会失败），紧接着 `connection` 插件（required）也要写同一份凭据 → 等 2 秒超时 →
 *   `Failed plugins (1): connection (required)` → 整个启动失败、主窗口黑掉。
 *   boot-console 里这类 `startup failed: 1 required plugin did not activate`
 *   累计 21 次，最近几次的 cause 全是这句 `timed out waiting for the writer lock`。
 *
 * 判定（与 dsh-atomic-write 的 reclaimVerdict 同一套语义，不比它更激进）：
 *   - 内容读不出 pid        → 锁龄 > 10s 可清（LOCK_UNREADABLE_GRACE_MS）
 *   - 记录的 pid 已不存在    → 立即可清
 *   - pid 活着且进程比锁新   → pid 复用，可清
 *   - pid 活着、锁龄 > 20s   → **默认不动**；只有连续 3 次扫描（≈6 分钟）都这样才清
 *                              （2026-12-17 改：见下面 STARTUP / CONFIRM 的来由）
 *   - --startup 模式        → pid 活着且锁龄 > 20s 立刻清（DSH 拉起前专用）
 *
 * 用法：
 *   node heal-credentials-lock.mjs            # 只检查（保守）
 *   node heal-credentials-lock.mjs --apply    # 清理可证明失效的锁（保守）
 *   node heal-credentials-lock.mjs --apply --startup   # DSH 拉起前：连活锁超龄也清
 *
 * 退出码：0 = 干净/已清理；2 = 活锁（真实写入中，未动）
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, renameSync, unlinkSync, appendFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { EXE } from '../src/lib-exe.mjs';

const HOME = process.env.USERPROFILE || process.env.HOME || '/home/user';
const LOCK = process.env.CREDENTIALS_LOCK || `${HOME}/.dsh/.credentials.yaml.lock`;
const LOCK_DIR = path.dirname(LOCK);
const LOG = process.env.HEAL_LOG || 'D:/agent-data/.dsh/logs/credentials-lock-heal.log';
const APPLY = process.argv.includes('--apply');
// 2026-12-17：--serve 常驻轮询（原 supervisor 每 8s 起一次子进程；过渡期迁入 host 托管）。
// 单次路径（不带 --serve）行为与退出码完全不变；serve 模式每轮只判据+处置，不进程退出。
//
// 2026-12-28 第三证人：端点说不行，就说明这笔持锁已经卡住服务了。
// 现场（一天内三次）：lock 与 yaml 是**同一时刻**写的（持锁者写完凭据后没释放锁），
// 此后 `authentication-token` 每次要读锁都阻塞，DSH 按 fail-closed 把 /api/* 全回
// `503 {"error":"authentication unavailable"}`。上面「wroteAfterLock ⇒ 真活写入者」那条
// 只看「yaml 比锁新」就放行 6 分钟，而服务这时已经瘫了 —— 判据缺一个「服务还行不行」的证人。
// 现在补上：锁龄 > ENDPOINT_STUCK_MS 且探针拿到 503 authentication unavailable ⇒ 立刻回收，
// 不看冷却、不看 6 分钟。端点能用时一律维持原判（原判本来就更保守，不必动）。
const ENDPOINT_STUCK_MS = parsePositiveInt(process.env.HEAL_ENDPOINT_STUCK_MS, 30_000);
const API_READY_PROBE = process.env.HEAL_API_PROBE || path.join(import.meta.dirname, 'dsh-api-ready.mjs');

/**
 * DSH 的 RPC 网关是否正处于「鉴权钩子没注册」的 fail-closed 状态。
 * 只在 --apply 时真探测（只检查模式保持纯只读、不起子进程）。
 * 探针自己负责找端口与铸 Cookie；这里只认它输出里那句 503 指纹，
 * 其它失败（没起、超时、端口漂移中）都不算证据，宁可不动。
 */
function endpointSaysAuthDown() {
  if (!APPLY) return false;
  try {
    // 用 process.execPath：heal 自己就是 node 跑的，这个路径一定可用；
    // EXE() 只会去 System32 里找，找 node.exe 找不到（node 装在 D 盘）。
    execFileSync(process.execPath, [API_READY_PROBE], { stdio: 'pipe', timeout: 20_000 });
    return false; // exit 0 = 端点能用
  } catch (error) {
    const out = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    return /503 authentication unavailable/.test(out);
  }
}
// 解析环境变量里的正整数：Number('abc') 是 NaN，比较会恒 false、setInterval 间隔会归零，
// 所以非有限数 / 非正数一律回默认值。抽纯函数便于核对，不改变合法数字环境变量的行为。
function parsePositiveInt(raw, def) {
  const n = Number(raw);
  // 必须是正整数：小数（0.5）floor 后会变 0，等同未拦，interval 归零忙轮询 / scans=0 误回收。
  return Number.isInteger(n) && n > 0 ? n : def;
}
const SERVE = process.argv.includes('--serve');
const SERVE_INTERVAL_MS = parsePositiveInt(process.env.HEAL_SERVE_INTERVAL, 8_000);

// 2026-12-17 根修: 历史上 rename 出来的 .dead-* 只留证不回收, 一天攒了 197 个。
// 每次扫描顺手清掉同目录下的死锁残留后缀(dead / stale / bak-stale), 只删锁文件本身,
// 绝不动正在使用的 .lock; 清历史残留只做存在性匹配, 不判 pid。
function reapStaleLocks() {
  let names = [];
  try { names = readdirSync(LOCK_DIR); } catch { return; }
  const prefix = path.basename(LOCK) + '.';
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const tail = name.slice(prefix.length);
    if (!/^(dead|stale|bak-stale|dead-manual|dead-hold|hold)/.test(tail)) continue;
    try { unlinkSync(path.join(LOCK_DIR, name)); } catch { /* 占用中则下次再清 */ }
  }
}
const UNREADABLE_GRACE_MS = 10_000;
// 2026-12-17 01:15 改：120_000 → 20_000。原来那句「该包自己没有写者会持锁超 2 分钟」
// 方向是对的，但阈值跟受害者的耐心对不上 —— DSH 启动时 remote-connection 只等
// **32139ms** 就判 FileLockError（boot-timeline 实测），而锁要熬到 120s 才被判可清。
// 于是只要锁滞留在 32s~120s 这个区间里拉起 DSH，那个 entry 必 FAILED →
// /api/remote.mux 返 503 → 桥接 0 帧 → 看起来像「她哑了」。本次 pid 42648 握锁 191s
// 才被清掉，就是这个窗口吃掉的。
// 20s 的依据：atomic-write 写这份 yaml 是毫秒级事务，正常持锁不会超过 1 秒；
// 20s 已经比正常持锁宽 20 倍，同时稳稳早于 DSH 那 32s 的等待。
// 只在「pid 活着且锁龄未超 20s」这条路径上保留锁，其余一律按残留处理。
const HARD_STALE_MS = 20_000;
// 2026-12-17 16:35 补：活进程持锁、yaml 却一直没被写，是「卡死写入者」而不是活写入者。
// 现场：pid 8088 活着，锁龄 114s，credentials.yaml 仍停在 15:49:52（启动前），锁 mtime 建后
// 不再刷新。健康写入者拿到锁后毫秒级写完 yaml 并释放；yaml mtime 早于锁 mtime、且锁静置
// 超 STALE_CANDIDATE_MS 不刷新，说明持锁者已经不做任何写盘动作。拿 yaml mtime 当第二证人，
// 把这类卡死锁的确认门槛从 3 次扫描（≈6 分钟）压到 STALE_CONFIRM_SCANS 次，早于 DSH 那
// 32s 等待之后的长期滞留；真写入中 yaml mtime 会跟在锁 mtime 附近，不会被这条命中。
const CREDENTIALS = process.env.CREDENTIALS_FILE || `${HOME}/.dsh/.credentials.yaml`;
// 2026-12-28 删：原来的 STALE_CANDIDATE_MS(15s) / STALE_CONFIRM_SCANS(2) 挂在
// 「LIVE_MIN_AGE_MS 之后」那条路径上，而 12-24 加的 6 分钟闸在前面就 return 了，
// 这两条阈值从来没被走过，是死代码。卡死写入者现在由「锁龄 > 20s 且 yaml 没被写过」
// 直接判定（见 verdict），不需要额外的静置门槛和扫描次数。
const NO_WRITE_GRACE_MS = 5_000;

// 2026-12-24 改回保守档：12-17 就查清过「运行期 rename 活进程的锁 → 凭据读失败」，
// 12-23 为了让 DSH 那次 32s 等待早点了结又加了一条「15s 静置 + 2 次确认 ≈ 23s」的快道，
// 结果快道把 12-17 的坑又挖了一遍：现场 `.dsh/logs/credentials-lock-heal.log` 里
// pid 41988（活着的 DSH）反复被抓——`owner-live-stale age=42s reclaimable=true` → `[renamed]`，
// 近 4000 行日志 241 次；每次抢完 DSH 再抓一次，`.credentials.yaml` 的 mtime 反而停住不动
// （01:52:45 之后没再被写过），凭据写不进去、余额/侧栏跟着红。
// 判据改成按「锁龄」而不是「扫了几次」：8 秒一扫时 3 次确认只有 24 秒，跟 12-17 那条
// 「≈6 分钟」的设计意图差着两个数量级。默认 6 分钟，可用 HEAL_LIVE_MIN_AGE_MS 收紧。
const LIVE_MIN_AGE_MS = parsePositiveInt(process.env.HEAL_LIVE_MIN_AGE_MS, 6 * 60_000);

// 2026-12-17 改：HARD_STALE_MS 只在「启动期」有意义，运行期拿它当回收条件会误伤活写入者。
// 现场证据：12-17 12:48~13:18 这段，本脚本每 2 分钟扫一次，把 pid 14424（活着的 DSH）握了
// 68s / 136s 的锁连着 rename 掉 5 次（日志全是 `state=owner-live … reclaimable=true` →
// `[renamed]`）。锁被 rename 掉的那一刻，正在写凭据的那个进程写的就是一个已经不存在的
// 锁目录项 —— 凭据读失败 → cost-meter 余额查询失败 → 侧栏红「!」，用户看到的是
// 「无法读取模型余额设置 / 去设置里确认登录状态后重试」。
// 所以：默认模式对「活进程持锁」一律不动；只有同一把锁、同一个 pid 连续 CONFIRM_SCANS 次
// （默认 3 次 × 2 分钟扫描 ≈ 6 分钟）都是超龄活锁，才认定它是卡死写入者并回收。
// 启动期另有专道：restart-dsh-when-idle.mjs 拉起 DSH 前会带 --startup 调一次，
// 那时为了不让 DSH 的 32s 等待吃满，age > 20s 就清（原来的行为）。
const STARTUP = process.argv.includes('--startup');
const CONFIRM_SCANS = parsePositiveInt(process.env.HEAL_CONFIRM_SCANS, 3);
const STATE = process.env.HEAL_STATE || 'D:/agent-data/.dsh/logs/credentials-lock-heal-state.json';

// 2026-12-28 根修（第 N 次「她不理人」的真根因）：
//
// 现象链：DSH 启动后约 19 秒，某个写入者建出 .credentials.yaml.lock 后不释放；
// `authentication-token` 抢不到锁，等 62 秒判 FAILED；它一挂，host 鉴权钩子没注册，
// 所有 /api/* 按 DSH 的 fail-closed 口径回 503 `authentication unavailable`；
// 桥接 dshReady=False，消息只入队不投递 —— 用户看到的就是「发消息没反应」。
//
// 为什么以前治不住：本文件 L73 的设计意图是「锁龄超过 20s 就按残留处理」，
// 但 2026-12-24 为防误伤活写入者加了一道 `LIVE_MIN_AGE_MS`（6 分钟）闸，
// 它排在 20s 判据**之后**，把 12-17 用血换来的 20s 窗口整个作废了 ——
// `STALE_CANDIDATE_MS` 那段快道因此变成不可达的死代码。
// 两套判据叠加时取的是最保守的那个，启动窗口于是永远漏。
//
// 现在按「第二证人优先」重排，判据只看锁与凭据文件本身、不看是谁拉起的 DSH，
// 所以 dsh-guard / dsh-liveness-guard / restart-when-idle / 用户手点图标
// 这四条入口一律覆盖，不需要在每个启动脚本里各塞一份清锁逻辑：
//   锁龄 ≤ 20s                        → 正常持锁（atomic-write 写这份 yaml 是毫秒级事务）
//   锁龄 > 20s 且凭据文件没被它写过   → 卡死写入者，清
//   锁龄 > 20s 且凭据文件在锁之后被写过 → 真活写入者，走原保守档（6 分钟 + 多轮确认）
//
// 12-24 那次事故（pid 41988 的活锁被连续 rename 241 次、凭据反而写不进去）用冷却解决：
// 同一个 pid 的锁清过一次后 HEAL_COOLDOWN_MS 内不再清第二次，写入者有一次机会
// 重建目录项并写完。两害相权：DSH 整个 503 比侧栏余额红严重得多，所以这里偏向清。
const HEAL_COOLDOWN_MS = parsePositiveInt(process.env.HEAL_COOLDOWN_MS, 10 * 60_000);

// 2026-12-28 00:40 补（上面那个冷却自己捅的坑）：
// 冷却对「跑了很久的卡死写入者」是对的 —— 12-24 那次 pid 41988 被连续 rename 241 次，
// 每清一次它就重写一次、yaml 永远没被写完，冷却给了它重建的机会。
// 但对「刚开始启动的 DSH」就完全相反：它的 authentication-token 只等 62 秒，
// 冷却期一挡，锁就一直留着，entry 虽然最后仍标 ACTIVE（所以 boot-timeline 显示
// 286/286 未就绪 0），但 host 鉴权钩子压根没注册成功，所有 /api/* 恒返
// 503 authentication unavailable —— 实测 00:40:15~00:40:52 锁龄 36s→76s 一路
// `owner-live / owner-live-cooldown` 交替，端点三个全 503。
// 所以按「持有者自己是不是刚启动」分档：持锁者启动未满 STARTUP_WINDOW_MS 时
// 冷却一律失效、清到底；跑了很久的才走冷却。判据用 verdict 里已经算好的 pidStart，
// 不额外 spawn 进程，状态零成本。
const STARTUP_WINDOW_MS = parsePositiveInt(process.env.HEAL_STARTUP_WINDOW_MS, 180_000);

/** 上一次「清掉某个 pid 的锁」的时刻（毫秒）。用于冷却，防 12-24 那种连续 rename。 */
function lastHealedAt(pid) {
  try {
    const st = JSON.parse(readFileSync(STATE, 'utf8'));
    return st && Number(st.healedPid) === Number(pid) && Number(st.healedAt) ? Number(st.healedAt) : null;
  } catch { return null; }
}

/** 记下这次清的是谁的锁，供下一轮冷却判据用。不覆盖 confirmStuck 的 sig/count 字段。 */
function rememberHealed(pid) {
  let prev = {};
  try { prev = JSON.parse(readFileSync(STATE, 'utf8')) || {} } catch { prev = {} }
  try {
    mkdirSync(path.dirname(STATE), { recursive: true });
    writeFileSync(STATE, JSON.stringify({ ...prev, healedPid: pid, healedAt: Date.now(), healedIso: new Date().toISOString() }));
  } catch { /* 状态写不了就退化成无冷却，宁可多清一次也不要让 DSH 起不来 */ }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e?.code !== 'ESRCH'; } // EPERM = 活着；ESRCH = 已退出
}

/**
 * 进程启动时刻（毫秒）。拿不到返回 null。
 * 为什么非要有它：Windows 的 pid 复用极快，上一个 DSH 进程刚死，新进程可能拿到同一个 pid。
 * 锁里记的 pid 于是「活着」，atomic-write 会走 `pid === process.pid` 分支等满 120 秒，
 * 而它只等 2 秒 → connection 插件等锁超时 → startup failed / 黑窗口。
 * 判据：**进程启动时间晚于锁文件 mtime** ⇒ 锁不是它建的 ⇒ 是死进程留下的，可清。
 * 只在「pid 活着且锁龄未超 120s」这条罕见路径上才 spawn PowerShell，不拖慢常态扫描。
 */
function processStartMs(pid) {
  try {
    const out = execFileSync(EXE('powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      `[int64](((Get-Process -Id ${Number(pid)} -ErrorAction Stop).StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds)`
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const n = Number(String(out).trim());
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

function verdict() {
  if (!existsSync(LOCK)) return { state: 'clean', reclaimable: false };
  let st;
  try { st = statSync(LOCK); } catch { return { state: 'unreadable-stat', reclaimable: false }; }
  const ageMs = Date.now() - st.mtimeMs;
  let raw = '';
  try { raw = readFileSync(LOCK, 'utf8').trim(); } catch { raw = ''; }
  const pid = /^\d+$/.test(raw) ? Number(raw) : undefined;
  if (pid === undefined) {
    return { state: 'unparsable', pid: null, ageMs, reclaimable: ageMs > UNREADABLE_GRACE_MS };
  }
  if (!pidAlive(pid)) return { state: 'owner-dead', pid, ageMs, reclaimable: true };
  // pid 活着：先看是不是复用（进程比锁新），再看锁龄。
  const started = processStartMs(pid);
  if (started && st.mtimeMs && started > st.mtimeMs + 1000) {
    return { state: 'pid-recycled', pid, ageMs, pidStart: started, lockMtime: st.mtimeMs, reclaimable: true };
  }
  if (STARTUP) return { state: 'owner-live', pid, ageMs, pidStart: started, reclaimable: ageMs > HARD_STALE_MS };
  // 运行期：锁龄 ≤ 20s 是正常持锁（atomic-write 写这份 yaml 是毫秒级事务），不动。
  if (ageMs <= HARD_STALE_MS) return { state: 'owner-live', pid, ageMs, pidStart: started, reclaimable: false };

  // 第二证人（2026-12-28 根修：从「熬过 6 分钟才看」提前到「20 秒之后就看」，理由见上方常量注释）。
  let yamlMtimeMs = null;
  try { yamlMtimeMs = statSync(CREDENTIALS).mtimeMs; } catch { /* 读不到 yaml 就退回保守档，不在无证据时动手 */ }
  const wroteAfterLock = yamlMtimeMs !== null && yamlMtimeMs >= st.mtimeMs - NO_WRITE_GRACE_MS;

  // 第三证人（2026-12-28）：端点说「鉴权钩子没注册」，就是这笔持锁已经卡住服务了。
  // 必须排在下面两条分支**之前**，因为它比它们都更有资格说话：
  //   - `!wroteAfterLock` 只答「yaml 比锁旧」；实测（14:23）持锁者会**反复重建锁却不释放**，
  //     锁 mtime 一路刷新、yaml 停在 147 秒前，于是这条分支永远判「卡死写入者」，
  //     但又被 10 分钟冷却拦住不动，DSH 就一直 503。
  //   - `wroteAfterLock` 只答「yaml 比锁新」；写完不释放锁时它判「真活写入者」，放行 6 分钟。
  // 端点探针是唯一直接回答「服务现在还能不能用」的证人，所以它先判、且不受冷却约束
  // （冷却防的是「清得太频繁把凭据写坏」，而端点已经瘫了等于没有可保护的东西）。
  if (ageMs > ENDPOINT_STUCK_MS && endpointSaysAuthDown()) {
    return { state: 'owner-live-endpoint-down', pid, ageMs, pidStart: started, yamlMtimeMs, wroteAfterLock, reclaimable: true };
  }

  if (!wroteAfterLock) {
    // 锁龄已超 20s（比正常持锁宽 20 倍）且凭据文件没被这个持有者写过 ⇒ 卡死写入者。
    // 这一步就是启动窗口的解：authentication-token 只等 62s，必须在这之前让锁消失。
    // 判据只看锁与 yaml，不看是谁拉起的 DSH，所以四条启动入口一律覆盖。
    // 持锁者自己刚启动（未满 STARTUP_WINDOW_MS）时冷却失效：那时候它正卡在鉴权初始化上，
    // 清到底才有机会注册 host 鉴权钩子；冷却只留给「已经跑很久的卡死写入者」。
    const holderFresh = started && Date.now() - started < STARTUP_WINDOW_MS;
    const lastAt = lastHealedAt(pid);
    if (!holderFresh && lastAt && Date.now() - lastAt < HEAL_COOLDOWN_MS) {
      return { state: 'owner-live-cooldown', pid, ageMs, pidStart: started, yamlMtimeMs, healedAgoMs: Date.now() - lastAt, reclaimable: false };
    }
    return { state: 'owner-live-stale', pid, ageMs, pidStart: started, yamlMtimeMs, wroteAfterLock, holderFresh, reclaimable: true };
  }

  // 凭据文件在锁之后被写过 ⇒ 真活写入者（或写完后忘释放的 bug），按 12-24 的保守档处理：
  // 6 分钟内不动，之后连续 CONFIRM_SCANS 次扫描都超龄才回收。
  // （端点已瘫的那种由上面第三证人提前接走，走不到这里。）
  if (ageMs <= LIVE_MIN_AGE_MS) return { state: 'owner-live', pid, ageMs, pidStart: started, yamlMtimeMs, reclaimable: false };
  const confirm = confirmStuck(pid, st.mtimeMs);
  return { state: 'owner-live-stale', pid, ageMs, pidStart: started, yamlMtimeMs, confirm: confirm.count, reclaimable: confirm.count >= CONFIRM_SCANS };
}

/** 连续超龄计数：同一 (锁, pid, 锁 mtime) 每扫一次 +1；换了 pid 或换了锁就重新计。 */
function confirmStuck(pid, mtimeMs) {
  let prev = null;
  try { prev = JSON.parse(readFileSync(STATE, 'utf8')) } catch { prev = null }
  const sig = `${pid}@${mtimeMs}`;
  const count = prev && prev.sig === sig ? Number(prev.count || 0) + 1 : 1;
  try {
    mkdirSync(path.dirname(STATE), { recursive: true });
    // 2026-12-28 修：原来这里直接写 { sig, pid, lockMtime, count, at }，把 rememberHealed
    // 存的 healedPid/healedAt 一起冲掉，于是冷却判据隔一轮就失效一次（实测 00:40:31 cooldown
    // 与 00:40:36 owner-live 交替出现）。用 prev 打底保留其它字段，只覆盖本函数的四个键。
    writeFileSync(STATE, JSON.stringify({ ...(prev || {}), sig, pid, lockMtime: mtimeMs, count, at: new Date().toISOString() }));
  } catch { /* 状态写不了就按首次算，宁可不动手 */ }
  return { count };
}

function report(line) {
  process.stdout.write(`${line}\n`);
  try { appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`); } catch { /* 日志失败不影响主流程 */ }
}

function runOnce() {
  const v = verdict();
  reapStaleLocks();
  report(`[scan] lock=${LOCK} state=${v.state} pid=${v.pid ?? '-'} age=${v.ageMs === undefined ? '-' : Math.round(v.ageMs / 1000) + 's'} reclaimable=${v.reclaimable}`);

  if (!v.reclaimable) {
    process.stdout.write(`${JSON.stringify({ ok: true, applied: false, ...v, lock: LOCK })}\n`);
    return { v, healed: false, exitCode: String(v.state).startsWith('owner-live') ? 2 : 0 };
  }

  if (!APPLY) {
    process.stdout.write(`${JSON.stringify({ ok: true, applied: false, wouldHeal: true, ...v, lock: LOCK })}\n`);
    return { v, healed: false, exitCode: 0 };
  }

  // 先 rename 再删：Windows 上直接 unlink 撞占用会失败，rename 成功才说明没人真正握着目录项。
  // 2026-12-17 根修：rename 成功后立即把这份 dead 文件一并 unlink，不再留残留（旧版只留证不回收，
  // 一天攒 197 个 .dead-*）。留证信息已写进 [renamed] 日志行，死锁内容仅一个 pid，无需保留文件。
  const dead = `${LOCK}.dead-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  let healed = false;
  try {
    renameSync(LOCK, dead);
    healed = true;
    if (v.pid !== undefined) rememberHealed(v.pid);
    report(`[renamed] ${v.state} → ${dead}`);
    try { unlinkSync(dead); } catch { /* dead 文件被占用则留给下一轮 reapStaleLocks */ }
  } catch (error) {
    report(`[warn] rename 失败（${error?.code || error?.message}），退回直接删`);
    try { unlinkSync(LOCK); healed = true; report('[unlinked] 直接删除成功'); }
    catch (e2) { report(`[error] 删除失败：${e2?.code || e2?.message}`); }
  }

  process.stdout.write(`${JSON.stringify({ ok: healed, applied: true, healed, ...v, lock: LOCK, renamedTo: healed ? dead : null })}\n`);
  return { v, healed, exitCode: healed ? 0 : 1 };
}

if (SERVE) {
  runOnce();
  setInterval(runOnce, SERVE_INTERVAL_MS);
} else {
  const { exitCode } = runOnce();
  process.exit(exitCode);
}
