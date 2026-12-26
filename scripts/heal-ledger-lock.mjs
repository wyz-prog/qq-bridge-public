#!/usr/bin/env node
/**
 * 账本锁自愈：只清理「可证明失效」的 ledger.json.lock owner。
 *
 * 判定直接 import dsh-cost-meter 自己的 lib/ledger-lock-owner.js，
 * 与插件启动时用同一套规则（官方 issue #237 / PR #238 的语义），
 * 因此不会比插件更激进：
 *   - PID 已退出（ESRCH）           → stale，可清
 *   - PID 被复用（原生创建时间不符） → stale，可清
 *   - 老版本空 owner 且文件早于进程出生 → stale，可清
 *   - 其余一切（活着 / 身份不明 / 读不到）→ 保留，退出码 2
 *
 * 用法：
 *   node heal-ledger-lock.mjs            # 只检查，报告
 *   node heal-ledger-lock.mjs --apply    # 清理可证明失效的 owner
 *
 * 退出码：0 = 本来就干净或已清理；2 = 存在活 owner（真实写入中，未动）
 */
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, rmdirSync, mkdirSync, writeFileSync, appendFileSync, renameSync } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

// 每次自愈前先确保账本锁补丁在位：DSH 升级会覆盖 node_modules，补丁脚本幂等。
try {
  execFileSync(process.execPath, ['D:/qq-bridge/scripts/patch-cost-meter-lock.mjs'], { stdio: 'ignore', timeout: 20000, windowsHide: true })
} catch { /* 补丁失败不阻塞本次自愈 */ }

const LEDGER = process.env.LEDGER_PATH
  || '/home/user/.dsh/storages/cost-meter/ledger.json'
const LOCK = `${LEDGER}.lock`
const LOG = process.env.HEAL_LOG || 'D:/agent-data/.dsh/logs/ledger-lock-heal.log'
const APPLY = process.argv.includes('--apply')
const PLUGIN_OWNER_MODULE = process.env.COST_METER_OWNER_MODULE
  || 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/ledger-lock-owner.js'

function log(line) {
  const stamp = new Date().toISOString()
  process.stdout.write(`${line}\n`)
  try {
    mkdirSync(join(LOG, '..'), { recursive: true })
    appendFileSync(LOG, `${stamp} ${line}\n`)
  } catch { /* 日志写不进去不影响主流程 */ }
}

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

if (!existsSync(LOCK)) {
  out({ ok: true, state: 'clean', lockDir: LOCK, removed: 0 })
  process.exit(0)
}

let staleCheck
try {
  ;({ staleLedgerLockOwner: staleCheck } = await import(pathToFileURL(PLUGIN_OWNER_MODULE).href))
} catch (error) {
  // 插件被换路径/卸载时退回最保守判定：PID 不存在才清
  log(`[fallback] 无法加载官方判定模块（${error.message}），退化为 PID 不存在才清`)
  staleCheck = (path, pid) => {
    try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
  }
}

const names = readdirSync(LOCK)
const owners = []
const others = []
for (const name of names) {
  const m = /^(\d+)-[a-f0-9-]+$/.exec(name)
  if (m) owners.push({ name, pid: Number(m[1]) })
  else others.push(name)
}

const verdicts = owners.map(owner => {
  const full = join(LOCK, owner.name)
  let stale = false
  try { stale = staleCheck(full, owner.pid) } catch { stale = false }
  let ageMin = null
  try { ageMin = Math.round((Date.now() - statSync(full).mtimeMs) / 60000) } catch {}
  // 超龄活锁（2026-12-15 加）：withLedgerLock 是 5 秒超时的短租约，正常锁活不过几秒。
  // 进程活着、锁龄却超过 STALE_AGE_MIN、且账本文件在锁建立之后没有任何写入 → 判定写入路径卡死泄漏。
  // 现场：DSH 主进程 51272 从 02:10 持锁到 10:40（511 分钟），ledger.json 停在 02:03，
  // 期间每个回合收尾写账本都报 Ledger is busy，回合被判失败（界面「本轮运行失败」）。
  // 旧规则只看 PID 活没活，这种锁永远判 live，自愈等于没开。
  //
  // 2026-12-15 12:5x 阈值 30 → 2 分钟：
  // 探针实证 DSH 每次启动必留一把释放失败的锁（release-failed ENOTEMPTY），
  // 之后每次 flush 都 EBUSY，账本一整天写不进去。2 分钟足够超过任何正常写入，
  // 又能在同一次启动内自愈，不用等半小时。要放宽用 LEDGER_STALE_AGE_MIN 覆盖。
  // 2026-12-16 根修后阈值 2 → 30 分钟：
  // 进程内已经能认出「自己 pid 的 owner 是泄漏」并当场回收，不再需要外部 2 分钟一刀切。
  // 而 Windows 上 unlink 只是「标记删除」，目录项要等句柄关闭才消失（现场：删完 2 分钟仍在），
  // 若继续按 2 分钟判死，自愈会把还活着的 DSH 正在用的锁目录整个改名，反而制造 139 个垃圾目录。
  // 现在只兜两类：pid 已死/被复用（直接判 stale），或活进程的锁超龄 30 分钟。
  const STALE_AGE_MIN = Number(process.env.LEDGER_STALE_AGE_MIN) || 30
  // 2026-12-15 12:5x 收紧判据：原来还要求「ledger 比 owner 旧」才算泄漏。
  // 但释放失败发生在写入成功之后，ledger 反而比 owner 新 → 那条判据永远为假，
  // 自愈实际上一直没生效（现场实证：锁龄 4 分钟仍判 live，账本一整天写不进去）。
  // withLedgerLock 是毫秒级租约，同步写账本不可能占住锁 2 分钟，
  // 因此「锁龄 ≥ STALE_AGE_MIN」本身就足以判定泄漏。
  let leak = false
  if (!stale && ageMin !== null && ageMin >= STALE_AGE_MIN) leak = true
  return { ...owner, stale: stale || leak, leak, ageMin }
})

const staleList = verdicts.filter(v => v.stale)
const liveList = verdicts.filter(v => !v.stale)

log(`[scan] lock=${LOCK} owners=${owners.length} stale=${staleList.length} live=${liveList.length} others=${others.length}`)
for (const v of verdicts) log(`  owner pid=${v.pid} stale=${v.stale} age=${v.ageMin}min ${v.name}`)
if (others.length) log(`  other files: ${others.join(', ')}`)

if (!APPLY) {
  out({ ok: true, state: staleList.length ? 'stale-found' : (liveList.length ? 'live' : 'others-only'),
    lockDir: LOCK, owners: verdicts, others, applied: false })
  process.exit(liveList.length && !staleList.length ? 2 : 0)
}

// 备份后删除。备份目录放在 storages 同级，避免在锁目录里造文件。
const backupDir = `${LOCK}.heal-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
let removed = 0

// 2026-12-15 12:5x：优先整目录 rename，而不是逐个 unlink。
// 原因：DSH 自己释放锁时 unlink/rmdir 会撞上几秒的短暂占用（探针 release-failed ENOTEMPTY），
// 但同一时刻外部进程 rename 整个目录是能成功的（现场实测）。rename 是原子的，
// 失败也不会留下「删了一半」的锁目录。
const allStale = staleList.length > 0 && liveList.length === 0 && others.length === 0
if (allStale) {
  try {
    const deadDir = `${LOCK}.dead-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`
    renameSync(LOCK, deadDir)
    removed = staleList.length
    log(`[renamed] 整个锁目录判为泄漏 → ${basename(deadDir)}（含 ${staleList.length} 个 owner）`)
    out({ ok: true, state: 'healed', lockDir: LOCK, removed,
      renamedTo: deadDir, owners: verdicts, others, applied: true })
    process.exit(0)
  } catch (error) {
    log(`[warn] 整目录 rename 失败（${error.code || error.message}），退回逐个删除`)
  }
}

for (const v of staleList) {
  try {
    mkdirSync(backupDir, { recursive: true })
    writeFileSync(join(backupDir, v.name), readFileSync(join(LOCK, v.name)))
    unlinkSync(join(LOCK, v.name))
    removed++
    log(`[removed] pid=${v.pid} ${v.name} → ${basename(backupDir)}`)
  } catch (error) {
    log(`[error] 删除 ${v.name} 失败：${error.code || error.message}`)
  }
}

let dirRemoved = false
try {
  if (readdirSync(LOCK).length === 0) { rmdirSync(LOCK); dirRemoved = true; log('[rmdir] 锁目录已清空') }
} catch (error) {
  log(`[warn] rmdir 失败：${error.code || error.message}`)
}

const healed = dirRemoved || !existsSync(LOCK)
const state = healed ? 'healed'
  : removed ? 'partially-healed'
  : liveList.length ? 'live-lock'
  : 'others-only'
out({ ok: true, state, lockDir: LOCK, removed,
  backedUpTo: removed ? backupDir : null, owners: verdicts, others, applied: true })
process.exit(liveList.length && !removed ? 2 : 0)