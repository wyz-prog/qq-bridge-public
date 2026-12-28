import { readLedgerConfigBackup } from './ledger-config-backup.js'
/** Cross-process ledger transactions. Runtime secrets never enter these snapshots. */
import { withoutRequestUserInfo } from './balance-request-url.js'
import { recordQuote } from './dynamic-pricing.js'
import { FX_FIELDS } from './exchange-rates.js'
import { totalUsageTokens } from './usage-totals.js'
import { mkdirSync, readdirSync, writeFileSync, readFileSync, renameSync, unlinkSync, rmdirSync, statSync, copyFileSync, openSync, fsyncSync, closeSync, constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { repairDailySessionTotals } from './ledger-totals.js'
import { isDeepStrictEqual as equal } from 'node:util'
import { appendHourBucket, pruneHourBuckets, planUsageFingerprint, PLAN_SAMPLE_CAP, PLAN_SAMPLE_MAX_AGE_MS } from './plan-billing.js'
import { ledgerLockOwner, staleLedgerLockOwner } from './ledger-lock-owner.js'
import { mergePricingHistory, copyPricingHistory, encodePricingHistory } from './billing-history.js'

const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'calls', 'cost', 'apiCost', ...FX_FIELDS]
const safe = key => !['__proto__', 'constructor', 'prototype'].includes(key)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const clone = value => value === undefined ? undefined : structuredClone(value)

/**
 * Legacy ledger rows only carry USD amounts until `freezeLegacyAmounts()` backfills
 * the frozen FX fields in memory at load time (v1.8.29+, issue #300). A baseline
 * cloned after that freeze claims those fields were already persisted, so a
 * three-way merge that trusts the baseline would first drop them while adopting the
 * on-disk copy and then re-derive them (or read 0) on every flush. Compare the
 * baseline against the rows actually on disk and remove any frozen amount the file
 * never stored, so the merge keeps the in-memory backfill as a local value.
 */
function alignFrozenRow(base, disk) {
  if (!object(base)) return
  if (!object(disk)) { for (const key of FX_FIELDS) delete base[key]; return }
  for (const key of FX_FIELDS) if (!Number.isFinite(disk[key])) delete base[key]
  for (const [key, bucket] of Object.entries(base.byProviderModel ?? {})) alignFrozenRow(bucket, disk.byProviderModel?.[key])
  if (Array.isArray(base.sessions)) {
    const diskSessions = new Map((Array.isArray(disk.sessions) ? disk.sessions : [])
      .filter(row => object(row) && typeof row.id === 'string').map(row => [row.id, row]))
    for (const session of base.sessions) if (object(session) && diskSessions.has(session.id)) alignFrozenRow(session, diskSessions.get(session.id))
  }
}

function alignFrozenBaseline(rows, diskRows) {
  if (!object(rows) || !object(diskRows)) return rows
  for (const [date, base] of Object.entries(rows)) if (object(base)) alignFrozenRow(base, diskRows[date])
  return rows
}

/** True when two rows differ only by frozen FX amounts (derived, not persisted). */
function equalWithoutFrozen(left, right) {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => equalWithoutFrozen(value, right[index]))
  }
  if (!object(left) || !object(right)) return false
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    if (FX_FIELDS.includes(key)) continue
    if (!equalWithoutFrozen(left[key], right[key])) return false
  }
  return true
}

/**
 * Adopt the disk copy of an otherwise-unchanged row while three-way merging the
 * derived frozen FX amounts: the on-disk copy may predate the load-time backfill,
 * yet adopting it verbatim is what keeps the file's session order intact.
 */
function mergeFrozenRow(target, base, local) {
  if (!object(target)) return target
  for (const key of FX_FIELDS) {
    const value = merge(base?.[key], local?.[key], target[key], true)
    if (value === undefined) delete target[key]
    else target[key] = value
  }
  for (const [key, bucket] of Object.entries(target.byProviderModel ?? {})) {
    mergeFrozenRow(bucket, base?.byProviderModel?.[key], local?.byProviderModel?.[key])
  }
  if (Array.isArray(target.sessions)) {
    const byId = rows => new Map((Array.isArray(rows) ? rows : [])
      .filter(row => object(row) && typeof row.id === 'string').map(row => [row.id, row]))
    const baseSessions = byId(base?.sessions), localSessions = byId(local?.sessions)
    for (const session of target.sessions) if (object(session) && typeof session.id === 'string') {
      mergeFrozenRow(session, baseSessions.get(session.id), localSessions.get(session.id))
    }
  }
  return target
}
export function cloneLedgerSnapshot(value) {
  const { pricingHistory, ...rest } = value
  return { ...structuredClone(rest), ...(pricingHistory ? { pricingHistory: copyPricingHistory(pricingHistory) } : {}) }
}
const pause = new Int32Array(new SharedArrayBuffer(4))
const meterSource = key => typeof key === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}:[a-f\d]{64}$/i.test(key)
export const cleanUsageCursors = values => Object.fromEntries(Object.entries(object(values) ? values : {}).filter(([key, value]) => meterSource(key) && Number.isSafeInteger(value) && value >= 0))
export const cleanWriteReceipts = values => [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)))].slice(-128)

/** mkdir is exclusive on Windows and POSIX. A matching live owner is never expired. */
// 2026-12-15 补丁：进程活着但锁卡死的回收判据。
// 原实现只看 PID 死活，同进程持锁卡住时永远判 live，等于自愈功能关闭。
// 现场：主进程 51272 从 02:10 持锁到 10:40（511 分钟），ledger.json 停在 02:03，
// 期间每个回合收尾写账本都 EBUSY，界面显示"本轮运行失败"。
// 判据对齐 proper-lockfile 的 stale 思路，但换成同步场景可用的双重证据：
// 锁龄 ≥ staleMs（正常写账本毫秒级），且账本文件在锁建立后没有任何写入。
export function expiredLockOwner(ownerPath, ledgerPath, staleMs = Number(process.env.DSH_LEDGER_LOCK_STALE_MS) || 120000) {
  try {
    const ownerStat = statSync(ownerPath)
    if (Date.now() - ownerStat.mtimeMs < staleMs) return false
    let ledgerMtime = 0
    try { ledgerMtime = statSync(ledgerPath).mtimeMs } catch { ledgerMtime = 0 }
    return !ledgerMtime || ledgerMtime < ownerStat.mtimeMs
  } catch { return false }
}

// 2026-12-15 补丁：释放必须 best-effort，绝不抛错。
// 原实现 finally 里裸写 unlinkSync/rmdirSync：Windows 上杀软或索引短暂占用会抛 EPERM，
// 结果是锁目录连 owner 文件永久残留，且业务异常被 EPERM 覆盖。这里是死锁的直接来源。
// 2026-12-16 补（社区核对后）：Windows 上 unlink 成功只代表「标记删除」，只要还有句柄
// （杀软扫描、索引服务、我们自己的读句柄）目录项就会留着；它们名字仍匹配 `<pid>-<uuid>`，
// 于是每次 acquire 都被当成「本进程泄漏」再回收一遍，越攒越多（实测一次重启攒 3 个）。
// 社区同类做法一致：删不掉就改名（NFS 的 .nfs*、proper-lockfile 的 stale 改名），
// 名字一改就退出独占判据，文件由系统自己收尾。这里在「unlink 返回成功但目录项仍在」时补一刀。
function retireOwner(lock, name) {
  const path = join(lock, name)
  try { unlinkSync(path) } catch (error) {
    if (error.code === 'ENOENT') return
    try { renameSync(path, `${path}.stale-${Date.now()}`); lockProbe('retire-renamed', name) } catch {}
    return
  }
  // unlink 没抛错，但删除可能还在 pending：能 stat 到就说明目录项还在，改名让它失效
  try {
    statSync(path)
  } catch { return }
  try { renameSync(path, `${path}.tomb-${Date.now()}`); lockProbe('retire-tomb', name) } catch {}
}

export function releaseLedgerLock(lock, owner) {
  // 2026-12-15 修（现场两次：12:04、12:31 重启后必现）：
  // 释放只需删掉自己的 owner 文件——锁的唯一性由 writeFileSync(flag:'wx') 保证，
  // 目录本身留着无害。原实现还在后面 rmdir 目录，Windows 上因为删除延迟会
  // ENOTEMPTY（探针：unlink=ok rmdir=ENOTEMPTY），于是每次释放都判失败、锁永远残留。
  // 现在先重试 unlink 到约 3 秒（防杀软/索引短暂占用），成功即算释放。
  let unlinkError
  for (let attempt = 0; attempt < 10; attempt++) {
    unlinkError = undefined
    try { unlinkSync(join(lock, owner)) } catch (error) { unlinkError = error }
    if (!unlinkError) {
      // unlink 成功也要确认目录项真的消失，否则改名收尾（2026-12-16）
      retireOwner(lock, owner)
      return true
    }
    if (unlinkError.code === 'ENOENT') return true
    Atomics.wait(pause, 0, 0, Math.min(1000, 5 * 2 ** attempt))
  }
  lockProbe('release-failed', `${owner} unlink=${unlinkError?.code ?? 'unknown'}`)
  // 2026-12-16 兜底：unlink 长期被占用时把 owner 改名成非锁名，锁立刻失效
  // （acquire 的独占判据只认 `<pid>-<uuid>`）。改名成功后就不再需要等外部自愈。
  try {
    renameSync(join(lock, owner), join(lock, `${owner}.stale-${Date.now()}`))
    lockProbe('release-renamed', owner)
    return true
  } catch {}
  try { console.warn(`[dsh-cost-meter] 账本锁释放失败(unlink=${unlinkError?.code ?? 'unknown'})，锁目录保留待自愈: ${lock}`) } catch {}
  return false
}

// 2026-12-15 定位探针：每次获取/释放都留一行，用来抓「谁拿了锁不放」。
// 只在 DSH_LEDGER_LOCK_PROBE=1 时输出，默认静默，不影响正式运行。
const LOCK_PROBE = process.env.DSH_LEDGER_LOCK_PROBE === '1'
function lockProbe(tag, msg) {
  if (!LOCK_PROBE) return
  try { console.error(`[lockprobe ${new Date().toISOString()}] ${tag} ${msg}`) } catch {}
}
function probeStack() {
  if (!LOCK_PROBE) return ''
  try {
    return (new Error().stack || '').split('\n').slice(3, 8).map((s) => s.trim()).join(' <- ')
  } catch { return '' }
}

// 2026-12-17 补（社区对账后）：拿不到锁不许再把整轮对话打死。
// 宿主里写账本是单写者的短临界区，文件锁只用来防「另一个进程同时读改写」；
// 而官方 stale 判据对「活 pid（含 pid 复用）」永远判 live，异常退出的一个 owner 就够
// 让下一次启动在 LOADING 阶段 5 秒超时抛 EBUSY —— 插件整根 fiber 失败，每轮都跟着报错。
// 现在：宿主内预算压到 800ms，超时即「无锁放行」并限频告警；CLI（node 直跑）仍严格。
// 要复现严格语义（排障用）：DSH_LEDGER_LOCK_MODE=strict。
const HOST_FAIL_OPEN = process.env.DSH_LEDGER_LOCK_MODE
  ? process.env.DSH_LEDGER_LOCK_MODE !== 'strict'
  : Boolean(process.versions.electron)
const HOST_WAIT_MS = Number(process.env.DSH_LEDGER_LOCK_WAIT_MS) || 400
let failOpenWarnedAt = 0
// 2026-12-17 追加：锁目录一旦被 Windows 卡成「删除待处理」（目录还在、却拒绝新建任何
// 文件，EPERM），后面每次写都要白等 400ms 才发现——干脆熔断 5 分钟，期间直接无锁写。
let lockBrokenUntil = 0

function acquireLedgerLock(lock, owner, record, path, identities, deadline) {
  for (;;) {
    // 拿到锁的唯一条件是「在锁目录里独占创建自己的 owner 文件」（flag:'wx'）。
    // 目录只当容器，绝不能用「mkdir 成功」当拿锁判据：Windows 上 unlink 成功只表示
    // 标记删除，目录项要等所有句柄关闭才消失，rmdir 会一直 ENOTEMPTY。
    // 2026-12-15 现场：unlink=ok rmdir=ENOTEMPTY → 锁永远放不掉 → 每次 flush 都 EBUSY
    // → 账本整天写不进去，主线程被同步等待链拖到 HTTP 全超时。
    try { mkdirSync(lock, { recursive: true }) } catch (error) {
      if (!['EEXIST', 'EPERM', 'ENOENT'].includes(error.code)) throw error
    }
    try {
      writeFileSync(join(lock, owner), record, { flag: 'wx' })
      return true
    } catch (error) {
      // EPERM/ENOENT：目录本身收不了新条目（僵尸目录），再等也没意义，立刻交回上层熔断。
      if (error.code === 'EPERM' || error.code === 'ENOENT') return false
      if (error.code !== 'EEXIST') throw error
    }
    try {
      const names = readdirSync(lock)
      const owners = names.filter((n) => /^(\d+)-[a-f0-9-]+$/.test(n))
      // 2026-12-16 根修：自己 pid 的 owner 文件必然是上次释放失败留下的泄漏。
      // withLedgerLock 是同步的（Atomics.wait 忙等），同一进程不可能同时持有两把锁；
      // 而官方 staleLedgerLockOwner 对「本进程 pid + 启动时间一致」永远判 live，
      // expiredLockOwner 又要求 ledger 比 owner 旧（写入成功后正好反过来）——
      // 两条都不成立 → 进程被自己的死锁永久锁死，只能等外部 10 分钟自愈才解开。
      // 现场：12-13 17:46 起每回合收尾都报 Ledger is busy，她三天没能说话。
      const ownLeak = owners.length > 0 && owners.every((n) => n.startsWith(`${process.pid}-`))
      const allStale = owners.length > 0 && owners.every((n) => {
        const pid = Number(/^(\d+)-/.exec(n)[1])
        return staleLedgerLockOwner(join(lock, n), pid, identities) || expiredLockOwner(join(lock, n), path)
      })
      if (ownLeak || allStale) {
        lockProbe('reclaim', `${owners.join(',')} ${ownLeak ? '本进程泄漏' : '判为陈旧'}，尝试回收`)
        for (const n of owners) {
          // 回收即「删或改名」，并把删除待完成的残留也清掉（2026-12-16 retireOwner）
          retireOwner(lock, n)
        }
        // 原来这里直接 continue，绕过 deadline 检查：一旦「判陈旧但删不掉」，
        // 就是 100% CPU 的无限忙等，主线程彻底不响应 HTTP（12-15 12:04 现场）。
        if (Date.now() >= deadline) return false
        continue
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code)) throw error
    }
    if (Date.now() >= deadline) return false
    Atomics.wait(pause, 0, 0, 10)
  }
}

export function withLedgerLock(path, action, timeoutMs = 5000, ownerId = randomUUID()) {
  mkdirSync(dirname(path), { recursive: true })
  const lock = `${path}.lock`
  const owner = `${process.pid}-${ownerId}`
  const record = ledgerLockOwner()
  lockProbe('enter', `${owner} timeout=${timeoutMs} ${probeStack()}`)
  const identities = new Map()
  // 前台写入传的是 waitMs=0（原意是绝不阻塞界面）。宿主里直接 0 会每次都撞上后台
  // writer 的临界区然后立刻 EBUSY —— 那正是「每轮都被锁拦住」的直接来源。
  // 改成给一个很短的等待（默认 400ms，够后台 worker 把 577KB 账本刷完），仍拿不到才 fail-open。
  const budget = HOST_FAIL_OPEN ? Math.max(timeoutMs, HOST_WAIT_MS) : timeoutMs
  const deadline = Date.now() + budget
  if (HOST_FAIL_OPEN && Date.now() < lockBrokenUntil) {
    lockProbe('skip-broken', `${owner} ${path}`)
    return action()
  }
  if (!acquireLedgerLock(lock, owner, record, path, identities, deadline)) {
    if (!HOST_FAIL_OPEN) throw Object.assign(new Error('Ledger is busy; preserving pending changes for retry'), { code: 'EBUSY' })
    lockBrokenUntil = Date.now() + 300000
    // 宿主 fail-open：不建/不占锁，直接做。代价是「极端情况下与另一进程的同窗口写入
    // 互相覆盖一次」（写盘本身仍是 tmp+fsync+rename 原子替换，不会留半截账本）。
    lockProbe('fail-open', `${owner} ${path}`)
    if (Date.now() - failOpenWarnedAt > 300000) {
      failOpenWarnedAt = Date.now()
      try { console.warn(`[dsh-cost-meter] 账本锁 ${budget}ms 内没拿到，本轮改为无锁写入（宿主 fail-open）: ${lock}`) } catch {}
    }
    return action()
  }
  try {
    lockProbe('acquired', owner)
    const result = action()
    lockProbe('action-done', owner)
    return result
  } finally {
    const ok = releaseLedgerLock(lock, owner)
    lockProbe('released', `${owner} ok=${ok}`)
  }
}

export function readLedger(path) {
  let text
  try { text = readFileSync(path, 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const value = JSON.parse(text)
  if (!object(value) || value.version !== 1) throw new Error('Unsupported ledger format')
  return value
}

/** Flush the new file before replacement; never truncate the live copy. */
export function writeDurableJson(path, value) {
  const temp = `${path}.${process.pid}-${randomUUID()}.tmp`
  try {
    const fd = openSync(temp, 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify(value), 'utf8'); fsyncSync(fd) }
    finally { closeSync(fd) }
    renameSync(temp, path)
    // POSIX also requires the directory entry to be flushed after rename.
    // Windows does not support opening directories this way; the file was flushed above.
    if (process.platform !== 'win32') {
      const dir = openSync(dirname(path), 'r')
      try { fsyncSync(dir) }
      finally { closeSync(dir) }
    }
  } finally {
    try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

export { readLedgerConfigBackup }

// Only source definitions from the secret-free config are retained. Restoring a
// gateway's original id also reconnects it to its existing credential-store key.
function removedQuotaSources(previous, config) {
  const gateway = cfg => Array.isArray(cfg?.gatewayQuotas?.sources) ? cfg.gatewayQuotas.sources.filter(object) : []
  const custom = cfg => Array.isArray(cfg?.customBalances) ? cfg.customBalances.filter(object) : []
  const identity = row => JSON.stringify([row.adapter ?? '', row.label ?? '', row.request?.url ?? '', row.request?.method ?? 'GET'])
  const collect = (list, key, includeEdits) => {
    const current = list(config), old = list(previous?.config), saved = list(previous?.quotaRecovery)
    const active = new Set(current.map(key)), unique = new Map()
    const removed = includeEdits || current.length < old.length ? old : []
    for (const source of [...removed, ...saved]) {
      const id = key(source)
      if (!active.has(id) && !unique.has(id)) unique.set(id, source)
    }
    return [...unique.values()].slice(0, 12)
  }
  const sources = collect(gateway, row => row.id, true), customBalances = collect(custom, identity, false)
  return sources.length || customBalances.length ? { gatewayQuotas: { sources }, customBalances } : null
}

/** Call under the ledger lock, using the same secret-free config as the ledger. */
export function writeLedgerConfigBackup(path, state) {
  const value = { version: 1, config: state.config, migrations: state.migrations ?? [] }
  let previous
  try { previous = readLedgerConfigBackup(path) }
  catch (error) { if (error.code) throw error } // A malformed backup can be replaced from a healthy ledger.
  const saved = previous?.quotaRecovery?.customBalances
  const cleanRecovery = Array.isArray(saved) ? saved.map(withoutRequestUserInfo) : []
  const recoveryChanged = cleanRecovery.some((row, index) => row !== saved[index])
  if (recoveryChanged) previous.quotaRecovery = { ...previous.quotaRecovery, customBalances: cleanRecovery }
  if (previous && !recoveryChanged && equal(previous.config, value.config) && equal(previous.migrations, value.migrations)) return
  const recovery = removedQuotaSources(previous, state.config)
  if (recovery) recovery.customBalances = recovery.customBalances.map(withoutRequestUserInfo)
  if (recovery) value.quotaRecovery = recovery
  if (recoveryChanged || !equal(previous, value)) writeDurableJson(`${path}.config-bak`, value)
}

export function writeLedger(path, state, backupHistory = false) {
  if (backupHistory) {
    try { copyFileSync(path, `${path}.pricing-history-v1.bak`, constants.COPYFILE_EXCL) }
    catch (error) { if (!['EEXIST', 'ENOENT'].includes(error.code)) throw error }
  }
  // Settings are recoverable even if power is lost during the following ledger write.
  writeLedgerConfigBackup(path, state)
  writeDurableJson(path, { ...state, pricingHistory: encodePricingHistory(state.pricingHistory) })
}

const empty = () => Object.fromEntries(fields.map(key => [key, 0]))
function add(target, values) {
  for (const key of fields) target[key] = (Number(target[key]) || 0) + (values[key] ?? 0)
}

/** Replay a priced call, not a snapshot: two equal calls are still two calls. */
export function applyAccount(state, entry) {
  if (entry.meter) {
    const { source, seq } = entry.meter
    if (!meterSource(source) || !Number.isSafeInteger(seq) || seq < 1) throw Error('Invalid metered call identity')
    if ((state.usageCursors?.[source] ?? 0) >= seq) return false
    state.usageCursors ??= {}
    state.usageCursors[source] = seq
    if (entry.skip) return true
  }
  const { date, sessionId, atMs, providerKey, values, planId } = entry
  if (!object(state.days[date])) state.days[date] = { date, ...empty(), byProviderModel: {}, sessions: [] }
  const day = state.days[date]
  recordQuote(day, entry)
  if (!Array.isArray(day.sessions)) day.sessions = []
  const containers = [day]
  if (typeof sessionId === 'string' && sessionId.length > 0) {
    let session = day.sessions.find(s => s.id === sessionId)
    if (!session) {
      session = { id: sessionId, at: atMs, ...empty(), byProviderModel: {} }
      day.sessions.push(session)
    }
    containers.push(session)
  }
  for (const container of containers) {
    add(container, values)
    container.byProviderModel ??= {}
    const bucket = container.byProviderModel[providerKey] ??= empty()
    add(bucket, values)
  }
  if (planId !== null) state.planHourBuckets = appendHourBucket(state.planHourBuckets, planId, atMs,
    totalUsageTokens(values), values.cost)
  return true
}

/** Three-way merge for settings and maintenance; unchanged local fields retain disk values. */
function merge(base, local, disk, numeric = false) {
  if (equal(local, base)) return clone(disk)
  if (equal(disk, base) || equal(local, disk)) return clone(local)
  if (object(local) && object(disk)) {
    const out = {}
    for (const key of new Set([...Object.keys(base ?? {}), ...Object.keys(local), ...Object.keys(disk)])) {
      if (!safe(key)) continue
      const value = merge(base?.[key], local[key], disk[key], numeric && (object(local[key]) || fields.includes(key) || key === 'tokens'))
      if (value !== undefined) out[key] = value
    }
    return out
  }
  if (numeric && typeof local === 'number' && typeof disk === 'number') {
    return Math.max(0, disk + local - (Number(base) || 0))
  }
  return clone(local)
}

const sessionMap = day => Object.fromEntries((day?.sessions ?? []).filter(s => safe(s.id)).map(s => [s.id, s]))
function rowDelta(current, previous) {
  return Object.fromEntries(fields.map(field => [field, Math.max(0, (current[field] ?? 0) - (previous?.[field] ?? 0))]))
}

function mergeDays(base, local, disk) {
  const out = {}
  for (const date of new Set([...Object.keys(local), ...Object.keys(disk)])) {
    if (!safe(date)) continue
    const b = base[date], l = local[date], d = disk[date]
    // A local row untouched since the baseline may still carry frozen FX amounts
    // backfilled in memory only; adopt the disk row but merge that backfill in.
    if (equalWithoutFrozen(b, l)) { if (d !== undefined) out[date] = mergeFrozenRow(clone(d), b, l); continue }
    if (!l || !d) { if (l) out[date] = clone(l); continue }
    if (equal(l, d)) { out[date] = clone(d); continue }
    const merged = merge(b, l, d, true)
    const bs = sessionMap(b), ls = sessionMap(l), ds = sessionMap(d)
    const sessions = merge(bs, ls, ds, true)
    // Rebase aggregate deltas instead of rebuilding totals from the retained
    // sessions. Identical numbers can describe different imported sessions.
    const totals = (base, local, disk) => Object.fromEntries(fields.map(key => [key,
      (disk?.[key] ?? 0) + (local?.[key] ?? 0) - (base?.[key] ?? 0)]))
    Object.assign(merged, totals(b, l, d))
    merged.byProviderModel = {}
    for (const key of new Set([...Object.keys(b?.byProviderModel ?? {}), ...Object.keys(l.byProviderModel ?? {}), ...Object.keys(d.byProviderModel ?? {})])) {
      if (safe(key)) merged.byProviderModel[key] = totals(b?.byProviderModel?.[key], l.byProviderModel?.[key], d.byProviderModel?.[key])
    }
    // A date repair may remove a session while another host adds calls to
    // it. Keep those new calls on the original date, with their model rows.
    // Otherwise the day keeps the numeric delta but loses its session owner.
    for (const id of new Set([...Object.keys(bs), ...Object.keys(ls)])) {
      const before = bs[id], left = ls[id], right = ds[id]
      if (equal(before, left) || equal(before, right)) continue
      if (before && Boolean(left) !== Boolean(right)) {
        const surviving = left ?? right
        const added = rowDelta(surviving, before)
        if (added.calls > 0) {
          const models = {}
          for (const [key, bucket] of Object.entries(surviving.byProviderModel ?? {})) {
            const delta = rowDelta(bucket, before.byProviderModel?.[key])
            if (delta.calls > 0) models[key] = delta
          }
          sessions[id] = { ...surviving, ...added, byProviderModel: models }
        } else delete sessions[id]
      }
      // Replace both branches' session deltas with the single merged delta.
      // Aggregate-only usage outside those sessions remains in the totals.
      const retained = sessions[id]
      const reconcile = (target, baseRow, localRow, diskRow, mergedRow) => {
        for (const field of fields) target[field] += (mergedRow?.[field] ?? 0) + (baseRow?.[field] ?? 0)
          - (localRow?.[field] ?? 0) - (diskRow?.[field] ?? 0)
      }
      reconcile(merged, before, left, right, retained)
      const keys = new Set([before, left, right].flatMap(row => Object.keys(row?.byProviderModel ?? {})))
      for (const key of keys) {
        if (safe(key) && merged.byProviderModel[key]) reconcile(merged.byProviderModel[key],
          before?.byProviderModel?.[key], left?.byProviderModel?.[key], right?.byProviderModel?.[key], retained?.byProviderModel?.[key])
      }
    }
    for (const container of [merged, ...Object.values(merged.byProviderModel)]) {
      for (const key of fields) container[key] = Math.max(0, container[key])
    }
    merged.sessions = Object.values(sessions).sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    out[date] = merged
  }
  return out
}

function mergeSamples(base, local, disk, now) {
  const out = {}
  for (const provider of new Set([...Object.keys(local), ...Object.keys(disk)])) {
    if (!safe(provider)) continue
    out[provider] = {}
    for (const window of new Set([...Object.keys(local[provider] ?? {}), ...Object.keys(disk[provider] ?? {})])) {
      if (!safe(window)) continue
      const byTime = list => Object.fromEntries((Array.isArray(list) ? list : []).filter(s => s && Number.isFinite(s.t)).map(s => [s.t, s]))
      const samples = merge(byTime(base[provider]?.[window]), byTime(local[provider]?.[window]), byTime(disk[provider]?.[window]))
      out[provider][window] = Object.values(samples).filter(s => s.t >= now - PLAN_SAMPLE_MAX_AGE_MS)
        .sort((a, b) => a.t - b.t).slice(-PLAN_SAMPLE_CAP)
    }
  }
  return out
}

// Replay pending calls into both the baseline and current disk snapshot. The
// remaining local-versus-baseline diff contains only edits/imports/repairs, so
// repeated flushes cannot add an already committed call or hourly bucket twice.
export function mergeLedger(base, local, disk, pending, now = Date.now(), hourRepairs = [], options = {}) {
  // 快路径:调用方持有的 local 若是自建快照(snapshot()),可把所有权移交给合并结果,
  // 省掉一次全账本 structuredClone;本进程缓存与磁盘同版本时 disk === base,
  // 两条基线初始值一致,共享同一份克隆(pending 只重放一次)。
  const ownLocal = options.ownLocal === true
  const sameDisk = disk !== undefined && disk === base
  const b = cloneLedgerSnapshot(base)
  const d = sameDisk ? b : cloneLedgerSnapshot(disk ?? base)
  const l = ownLocal ? local : cloneLedgerSnapshot(local)
  // The baseline is our last known persisted state, but frozen FX fields can have
  // been backfilled in memory only; never let that backfill look like stale data.
  alignFrozenBaseline(b.days, d.days)
  const localReset = !equal(l.historyReset, b.historyReset)
  const remoteReset = !equal(d.historyReset, b.historyReset)
  const reset = localReset ? l.historyReset : d.historyReset
  if (localReset || remoteReset) {
    for (const state of [b, ...(localReset ? [d] : [l])]) {
      state.days = {}; state.planSamples = {}; state.planHourBuckets = {}; state.balanceRef = null
    }
  }
  for (const entry of pending) {
    if (remoteReset && !localReset && entry.recordedAt <= (reset?.at ?? 0)) continue
    applyAccount(b, entry)
    if (d !== b) applyAccount(d, entry)
    if (remoteReset && !localReset) applyAccount(l, entry)
  }
  const out = {
    version: 1,
    writeReceipts: cleanWriteReceipts([...(d.writeReceipts ?? []), ...(l.writeReceipts ?? [])]),
    config: merge(b.config, l.config, d.config),
    days: mergeDays(b.days, l.days, d.days),
    balanceRef: equal(b.balanceRef, l.balanceRef) ? d.balanceRef
      : equal(b.balanceRef, d.balanceRef) ? l.balanceRef
        // Explicit account/credential resets must not resurrect an older disk baseline.
        // Concurrent reset versus new sample is also incomparable; establish a fresh baseline.
        : l.balanceRef == null || d.balanceRef == null ? null
          : (d.balanceRef?.at ?? 0) > (l.balanceRef?.at ?? 0) ? d.balanceRef : l.balanceRef,
    migrations: [...new Set([...(d.migrations ?? []), ...(l.migrations ?? [])])],
    planSamples: mergeSamples(b.planSamples, l.planSamples, d.planSamples, now),
    planHourBuckets: pruneHourBuckets(merge(b.planHourBuckets, l.planHourBuckets, d.planHourBuckets, true), now),
    openrouterPriceHashes: merge(b.openrouterPriceHashes, l.openrouterPriceHashes, d.openrouterPriceHashes),
    pricingHistory: mergePricingHistory(l.pricingHistory, d.pricingHistory),
    historyReset: reset ?? null,
  }
  const cursors = cleanUsageCursors(l.usageCursors)
  for (const [key, value] of Object.entries(cleanUsageCursors(d.usageCursors))) cursors[key] = Math.max(cursors[key] ?? 0, value)
  if (Object.keys(cursors).length) out.usageCursors = cursors
  const providerHashes = merge(b.providerPriceHashes, l.providerPriceHashes, d.providerPriceHashes)
  if (providerHashes && Object.keys(providerHashes).length) out.providerPriceHashes = providerHashes
  const dates = Object.keys(out.days).sort()
  const keep = Math.max(7, Math.min(3650, Number(out.config.historyDays) || 180))
  while (dates.length > keep) delete out.days[dates.shift()]
  if (repairDailySessionTotals(out.days).includes(out.balanceRef?.date)) out.balanceRef = null
  applyPlanHourRepairs(out, hourRepairs)
  return out
}

/** A complete replay must still match the merged ledger under the write lock. */
export function applyPlanHourRepairs(state, repairs) {
  const sameUsage = (left, right) => fields.filter(key => key !== 'apiCost').every(key =>
    Math.abs((Number(left?.[key]) || 0) - (Number(right?.[key]) || 0)) < 1e-9)
  for (const repair of repairs) {
    if (planUsageFingerprint(state.config) !== repair.fingerprint || !equal(state.historyReset ?? null, repair.historyReset)) continue
    const actual = state.days?.[repair.date], expected = repair.expected
    if (!actual || !sameUsage(actual, expected)) continue
    const keys = new Set([...Object.keys(actual.byProviderModel ?? {}), ...Object.keys(expected.byProviderModel ?? {})])
    if ([...keys].some(key => !sameUsage(actual.byProviderModel?.[key], expected.byProviderModel?.[key]))) continue
    for (const id of new Set([...Object.keys(state.planHourBuckets ?? {}), ...Object.keys(repair.buckets)])) {
      if (!safe(id)) continue
      const current = state.planHourBuckets?.[id] ?? {}
      const before = Object.fromEntries(Object.entries(current).filter(([hour]) => +hour >= repair.start && +hour < repair.end))
      const after = repair.buckets[id] ?? {}
      if (equal(before, after)) continue
      state.planHourBuckets[id] = { ...Object.fromEntries(Object.entries(current).filter(([hour]) => +hour < repair.start || +hour >= repair.end)), ...after }
      // A changed local baseline must not turn old usage into a new per-1% sample.
      if (state.planSamples) delete state.planSamples[id]
    }
  }
}

export function mergeRuntimeConfig(base, local, persisted) {
  return merge(base, local, persisted)
}
