#!/usr/bin/env node
// 给 dsh-cost-meter 的账本锁装「已修好的 ledger-persistence.js」。
//
// 为什么改成整文件覆盖（2026-12-15 12:5x）：
//   旧做法是按锚点做字符串补丁。问题是 DSH 升级会覆盖 node_modules，旧补丁只装了
//   「3 次重试 / 共 60ms」的释放逻辑，实测不够——锁照样残留，账本永远写不进去。
//   现在权威版本是 scripts/patches/dsh-cost-meter-ledger-persistence.fixed.js，
//   重跑本脚本 = 整文件覆盖，升级后不会回退到坏版本。
//
// 幂等判据：目标文件含 LOCK_PROBE_MARK 且含 RETRY_MARK 就跳过；否则备份后覆盖。
// 任何一步失败都不写文件，退出码区分原因。
import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'

const TARGET = process.env.COST_METER_PERSIST_FILE
  || 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/ledger-persistence.js'
const SOURCE = process.env.COST_METER_FIXED_FILE
  || 'D:/qq-bridge/scripts/patches/dsh-cost-meter-ledger-persistence.fixed.js'
// 2026-12-17 追加：真正的后台写盘在 worker 里，它自带一份**内联**的旧锁实现
// （不 import ledger-persistence.js），所以只补主线程那份等于没补。worker 每次写都新起，
// 改文件即时生效、不用重启。命中判据：还能不能搜到那句 EBUSY 文案。
const WORKER_TARGET = process.env.COST_METER_WORKER_FILE
  || 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/ledger-writer-worker.js'
const WORKER_OLD = 'if(o===0||Date.now()>=c)throw Object.assign(new Error("Ledger is busy; preserving pending changes for retry"),{code:"EBUSY"});'
const WORKER_NEW = 'if(o===0||Date.now()>=c)return t();'

// 2026-12-17 再追加：两处「重试壳」把 5 秒窗口拉到 20 秒并留一行日志。
// 它们不是锁本身，但启动抖动时会在锁已修好的情况下误抛 EBUSY，红「!」就来自这里。
const BOOTSTRAP_TARGET = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/bootstrap.js'
const BOOTSTRAP_OLD = 'let a=Date.now()+5e3;do{await Ke(50);let f=h(!0);if(f)return f}while(Date.now()<a);throw Object.assign(new Error("Ledger is busy; retry the request"),{code:"EBUSY"})'
const BOOTSTRAP_NEW = 'let a=Date.now()+2e4;do{await Ke(50);let f=h(!0);if(f)return f}while(Date.now()<a);console.warn("[dsh-cost-meter] 成本运行时 20s 内未就绪，本次调用失败(EBUSY)");throw Object.assign(new Error("Ledger is busy; retry the request"),{code:"EBUSY"})'
const GUI_TARGET = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/gui-startup.js'
const GUI_OLD = 'const deadline = Date.now() + 5000'
const GUI_NEW = 'const deadline = Date.now() + 20000'

// 2026-12-17 第四处：侧栏红「!」的真正来源。宿主 settings 服务偶发读不到时，
// queryBalance 会直接抛「无法读取模型余额设置,请重试」（balanceSettingsUnavailable），
// 而 Key 其实拿得到、端点也是官方 —— 没必要因为设置读失败就把余额判死。
const BALANCE_TARGET = 'D:/agent-data/.dsh/profiles/desktop/node_modules/dsh-cost-meter/lib/index.js'
const BALANCE_OWNER_ANCHOR = 'async function queryBalance(ctx, locale, signal, config, { modelRoute, onSource }) {'
const BALANCE_OWNER_NEW = 'let balanceSettingsFallbackWarned = false\n\nasync function queryBalance(ctx, locale, signal, config, { modelRoute, onSource }) {'
const BALANCE_OLD = "if (!modelRoute.available) { const error = new Error(tmsg(locale, 'balanceSettingsUnavailable')); error.soft = true; throw error }"
const BALANCE_NEW = [
  'if (!modelRoute.available) {',
  '      // 2026-12-17 现场：宿主 settings 服务偶发读不到（presentation 冲突 / 凭据锁打架）时，',
  '      // 旧代码在这里直接抛「无法读取模型余额设置,请重试」——侧栏那个消不掉的红「!」就是它。',
  '      // 只要 Key 已经拿到、端点仍能判定为官方，就照常查一次；不要把「设置读失败」当成「余额不可用」。',
  '      if (!balanceSettingsFallbackWarned) {',
  '        balanceSettingsFallbackWarned = true',
  "        console.warn('[dsh-cost-meter] 模型余额设置暂不可读，回退到官方端点合并查询余额')",
  '      }',
  '    }',
].join('\n')

function patchOne(file, from, to, label) {
  try {
    if (!existsSync(file)) return `${label}: 缺文件，跳过`
    const text = readFileSync(file, 'utf8')
    if (!text.includes(from)) return `${label}: 已是目标状态`
    const stamp3 = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    copyFileSync(file, `${file}.bak-shell-${stamp3}`)
    // 只替换第一处：锚点文本可能同时出现在别处，全量 join 会插出重复声明（12-17 踩过一次）。
    const at = text.indexOf(from)
    writeFileSync(file, text.slice(0, at) + to + text.slice(at + from.length))
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
    return `${label}: 已打`
  } catch (error) { return `${label}: 失败 ${error.message}` }
}

// 余额设置回退：声明和主体两段要按顺序打，且声明必须只在缺的时候插一次。
function patchBalanceFallback() {
  try {
    if (!existsSync(BALANCE_TARGET)) return '余额设置回退: 缺文件，跳过'
    let text = readFileSync(BALANCE_TARGET, 'utf8')
    let changed = false
    if (!text.includes('balanceSettingsFallbackWarned = false')) {
      const at = text.indexOf(BALANCE_OWNER_ANCHOR)
      if (at < 0) return '余额设置回退: 找不到 queryBalance 锚点，跳过'
      text = text.slice(0, at) + BALANCE_OWNER_NEW + text.slice(at + BALANCE_OWNER_ANCHOR.length)
      changed = true
    }
    if (text.includes(BALANCE_OLD)) {
      const at = text.indexOf(BALANCE_OLD)
      text = text.slice(0, at) + BALANCE_NEW + text.slice(at + BALANCE_OLD.length)
      changed = true
    }
    if (!changed) return '余额设置回退: 已是目标状态'
    const stamp4 = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    copyFileSync(BALANCE_TARGET, `${BALANCE_TARGET}.bak-balance-${stamp4}`)
    writeFileSync(BALANCE_TARGET, text)
    execFileSync(process.execPath, ['--check', BALANCE_TARGET], { stdio: 'inherit' })
    return '余额设置回退: 已打'
  } catch (error) { return '余额设置回退: 失败 ' + error.message }
}

// 两处标记必须同时存在，才算「装的是修好版」：
//   LOCK_PROBE_MARK → 12-15 加的定位探针（同时带来 continue 前的 deadline 检查）
//   RETRY_MARK      → 释放改成 10 次指数退避（约 3 秒），而不是旧的 3 次 / 60ms
const LOCK_PROBE_MARK = 'function lockProbe(tag, msg)'
const RETRY_MARK = 'for (let attempt = 0; attempt < 10; attempt++)'
// 2026-12-16 根修标记：本进程 pid 的 owner 一律判泄漏并回收 + 释放失败改名兜底。
// 少了它，进程被自己的死锁锁死后只能等外部 10 分钟自愈。
const OWN_LEAK_MARK = 'const ownLeak = owners.length > 0 && owners.every((n) => n.startsWith(`${process.pid}-`))'
// 2026-12-16 追加标记：unlink 成功但目录项仍在（Windows 删除待完成）时改名收尾。
// 少了它，残留 owner 每写一次攒一个（实测重启后 3 个），heal 要等 30 分钟才收。
const RETIRE_MARK = 'function retireOwner(lock, name)'
// 2026-12-17 追加标记：宿主内拿不到锁改为「无锁放行」，不再抛 EBUSY 打死整轮对话。
// 少了它，异常退出留下一个 owner 就够让下次启动 5 秒超时、插件 fiber 全失败。
const FAIL_OPEN_MARK = 'function acquireLedgerLock(lock, owner, record, path, identities, deadline)'
// 2026-12-17 追加标记：锁目录被 Windows 卡成「删除待处理」后 5 分钟熔断，不再每次白等。
const LOCK_BREAKER_MARK = 'let lockBrokenUntil = 0'

if (!existsSync(SOURCE)) { console.error('找不到修复版源文件: ' + SOURCE); process.exit(4) }
if (!existsSync(TARGET)) { console.error('找不到目标文件: ' + TARGET); process.exit(1) }

const fixed = readFileSync(SOURCE, 'utf8')
if (!fixed.includes(LOCK_PROBE_MARK) || !fixed.includes(RETRY_MARK) || !fixed.includes(OWN_LEAK_MARK) || !fixed.includes(RETIRE_MARK) || !fixed.includes(FAIL_OPEN_MARK) || !fixed.includes(LOCK_BREAKER_MARK)) {
  console.error('修复版源文件自身缺标记，拒绝写入（防止把坏版本铺出去）')
  process.exit(4)
}

const current = readFileSync(TARGET, 'utf8')
const persistOk = current.includes(LOCK_PROBE_MARK) && current.includes(RETRY_MARK) && current.includes(OWN_LEAK_MARK) && current.includes(RETIRE_MARK) && current.includes(FAIL_OPEN_MARK) && current.includes(LOCK_BREAKER_MARK)
if (persistOk) console.log('主线程版已在位，只补 worker: ' + WORKER_TARGET)
if (persistOk && !workerNeedsPatch()) console.log('已是修好版（主线程 + worker），跳过: ' + TARGET)

function workerNeedsPatch() {
  try {
    if (!existsSync(WORKER_TARGET)) return false
    return readFileSync(WORKER_TARGET, 'utf8').includes(WORKER_OLD)
  } catch { return false }
}

function patchWorker() {
  if (!workerNeedsPatch()) return 'worker 无需改动'
  const stamp2 = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const bak = `${WORKER_TARGET}.bak-lockfix-${stamp2}`
  const text = readFileSync(WORKER_TARGET, 'utf8')
  copyFileSync(WORKER_TARGET, bak)
  writeFileSync(WORKER_TARGET, text.split(WORKER_OLD).join(WORKER_NEW))
  execFileSync(process.execPath, ['--check', WORKER_TARGET], { stdio: 'inherit' })
  return 'worker 已补: ' + bak
}

if (persistOk) {
  try {
    console.log(patchWorker())
    console.log(patchOne(BOOTSTRAP_TARGET, BOOTSTRAP_OLD, BOOTSTRAP_NEW, 'bootstrap 重试壳'))
    console.log(patchOne(GUI_TARGET, GUI_OLD, GUI_NEW, 'gui 重试壳'))
    console.log(patchBalanceFallback())
    process.exit(0)
  }
  catch (error) { console.error('worker 补丁失败: ' + error.message); process.exit(3) }
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const backup = `${TARGET}.bak-lockfix-${stamp}`
try {
  mkdirSync(dirname(TARGET), { recursive: true })
  copyFileSync(TARGET, backup)
} catch (error) {
  console.error('备份失败，未写入: ' + error.message)
  process.exit(5)
}

try {
  writeFileSync(TARGET, fixed)
  execFileSync(process.execPath, ['--check', TARGET], { stdio: 'inherit' })
} catch (error) {
  console.error('写入或语法检查失败，已回滚: ' + error.message)
  try { copyFileSync(backup, TARGET) } catch {}
  process.exit(3)
}

console.log('已装入修复版，备份: ' + backup)
try { console.log(patchWorker()) } catch (error) { console.error('worker 补丁失败: ' + error.message); process.exit(3) }
console.log(patchOne(BOOTSTRAP_TARGET, BOOTSTRAP_OLD, BOOTSTRAP_NEW, 'bootstrap 重试壳'))
console.log(patchOne(GUI_TARGET, GUI_OLD, GUI_NEW, 'gui 重试壳'))
console.log(patchBalanceFallback())
process.exit(0)

