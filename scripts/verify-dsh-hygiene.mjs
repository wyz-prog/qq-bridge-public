#!/usr/bin/env node
/**
 * DSH 运行时卫生检查（只读，零依赖）
 *
 * 覆盖两条 2026-11-26 修过的隐患的「复发防线」：
 *   A. dsh-plugin-health 用原生 yaml 解析 cordis.patch.yml → 每分钟 6 条 YAMLWarning 刷日志
 *      防护：检查本地静默补丁还在（npm/DSH 升级会覆盖 node_modules），且最近日志无该告警
 *   B. proactive 定时任务 target 缺 workspaceId → 会话落 _no-cwd → Mnemon 组装抛错 → 整轮 failed
 *      防护：检查未过期、启用中的 mode:new 定时任务都绑了真实存在的 workspaceId
 *
 * 用法：node /d/qq-bridge/scripts/verify-dsh-hygiene.mjs [--json]
 * 退出码：0 全部通过 / 1 有问题
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DSH_HOME = process.env.DSH_HOME || 'D:/agent-data/.dsh'
const PH_DIR = join(DSH_HOME, 'profiles/desktop/node_modules/dsh-plugin-health/src/repair')
const LOG_DIR = join(DSH_HOME, 'logs')
const ALARMS = join(DSH_HOME, 'proactive/alarms.json')
const WORKSPACES = join(DSH_HOME, 'storages/workspace.json')
const RECENT_LOG_MINUTES = 90

const results = []
const add = (name, ok, detail, fix) => results.push({ name, ok, detail, fix })

/* 2026-12-17：dsh-world 已经从 node_modules 换成本地 fork（cordis.patch.yml 里
 * `- id: dsh-world` + `name: file:///…/local-plugins/her-world/lib/index.js`）。
 * 旧版死盯 node_modules/dsh-world/lib/promptSection.js，而那份是**升级后的原版**、
 * 永远不会带补丁 —— 于是补丁明明活着，检查却天天报红（假红），selftest 也跟着红。
 * 判据改成「读 patch.yml 里该插件的真实入口，顺着找到 promptSection.js」，
 * 找不到入口再退回 node_modules。 */
function resolvePluginFile(pluginId, relFile) {
  const yml = join(DSH_HOME, 'profiles/desktop/cordis.patch.yml')
  let txt = null
  try { txt = readFileSync(yml, 'utf8') } catch { txt = null }
  if (txt) {
    const lines = txt.split(/\r?\n/)
    const idIx = lines.findIndex((l) => new RegExp(`^\\s*-?\\s*id:\\s*${pluginId}\\s*$`).test(l))
    if (idIx >= 0) {
      for (let i = idIx + 1; i < Math.min(idIx + 12, lines.length); i++) {
        const m = lines[i].match(/name:\s*file:\/\/\/(.+?)(\s|$)/)
        if (m) {
          const entry = m[1].replace(/\//g, '\\')
          const libDir = entry.replace(/\\[^\\]+$/, '')
          const cand = join(libDir, relFile)
          if (existsSync(cand)) return cand
        }
      }
    }
  }
  const fallback = join(DSH_HOME, 'profiles/desktop/node_modules', pluginId, relFile)
  return existsSync(fallback) ? fallback : null
}

function readText(p) {
  try { return readFileSync(p, 'utf8') } catch { return null }
}

// ── A1. 静默补丁是否还在 ──────────────────────────────────────────────
const patchTargets = ['inspect.js', 'apply.js']
const missing = []
for (const f of patchTargets) {
  const p = join(PH_DIR, f)
  const txt = readText(p)
  if (txt === null) { missing.push(`${f}(文件不存在)`); continue }
  if (!/logLevel:\s*'silent'/.test(txt)) missing.push(f)
}
add(
  'plugin-health 静默补丁',
  missing.length === 0,
  missing.length === 0 ? 'inspect.js / apply.js 均已加 logLevel silent' : `缺失或已被覆盖：${missing.join(', ')}`,
  '把 `import { parse as parseYaml } from \'yaml\'` 换成 raw import + `const parseYaml = (t,o)=>parseYamlRaw(t,{logLevel:\'silent\',...o})`，见案例 20261126-plugin-health-yaml-warn-spam'
)

// ── A1b. dsh-world 身份锚点补丁是否还在（2026-12-15 新增）────────────────
// 同一个坑的第二次：补丁贴在 node_modules 里，上游升级直接覆盖。第一次是 plugin-health 的
// YAML silent，第二次是 dsh-world 的 __identityAnchorBlock（升级到新版后锚点整段消失，
// 表现为「每轮重注身份」失效，人看不出来）。所以把它纳入同一个存活检查。
{
  // 2026-12-17：走真实加载的那份（现在是 local-plugins/her-world），不再死盯 node_modules
  const p = resolvePluginFile('dsh-world', 'promptSection.js') || join(DSH_HOME, 'profiles/desktop/node_modules/dsh-world/lib/promptSection.js')
  const txt = readText(p)
  const hasImport = txt !== null && txt.includes('__idAnchorFromFile')
  const hasBlock = txt !== null && /function __identityAnchorBlock\(/.test(txt)
  const inRender = txt !== null && /const __anchor = __identityAnchorBlock\(/.test(txt)
  const inReturn = txt !== null && /return \[__anchor,/.test(txt)
  add(
    'dsh-world 身份锚点补丁',
    hasImport && hasBlock && inRender && inReturn,
    txt === null ? 'promptSection.js 不存在' : `${p.replace(DSH_HOME, '<DSH>')} import=${hasImport} 函数=${hasBlock} render注入=${inRender} return带锚点=${inReturn}`,
    '在 lib/promptSection.js 顶部补 import + __identityAnchorBlock，在 render() 里 return 前插 const __anchor = ... 并把 __anchor 放进 return 数组首位；备份见 .trash/backups-20261215/promptSection.js.bak-12091655-now'
  )
}

// ── A2. 最近日志里还有没有该告警 ──────────────────────────────────────
// 2026-12-15 改：原判据「90 分钟内被写过的日志里命中数 == 0」在本机永远不可能转绿——
// boot-console.log 是追加型长文件，补丁失效那一天堆进去的几千条历史命中会一直留在文件里，
// 只要文件还在被写就全都算数。结果是补丁修好了、告警早停了，检查还是红的（假红）。
// 改成增量判据：本次命中数 vs 上次记录的基线，只有「补丁在 且 命中数没涨」才算过。
// 基线只在补丁在的时候更新（补丁丢了不更新基线，否则基线会把新增告警吃掉）。
// 代价：脚本不再是纯只读，会在 DSH_HOME/state 下写一份计数基线（仅这个文件）。
const BASELINE_FILE = join(DSH_HOME, 'state', 'hygiene-yaml-warn.json')
let warnCount = 0
let scanned = []
let scannedFiles = 0
let prevCounts = {}
try { prevCounts = JSON.parse(readText(BASELINE_FILE) || '{}').counts || {} } catch { prevCounts = {} }
const curCounts = {}
let freshCount = 0
const freshDetail = []
if (existsSync(LOG_DIR)) {
  const cutoff = Date.now() - RECENT_LOG_MINUTES * 60 * 1000
  for (const f of readdirSync(LOG_DIR)) {
    if (!f.endsWith('.log')) continue
    const p = join(LOG_DIR, f)
    try { if (statSync(p).mtimeMs < cutoff) continue } catch { continue }
    scannedFiles += 1
    const txt = readText(p) || ''
    const n = (txt.match(/Unresolved tag: tag:yaml\.org,2002:js/g) || []).length
    curCounts[f] = n
    if (n > 0) scanned.push(`${f}=${n}`)
    warnCount += n
    // 文件被截断/轮转（本次 < 上次）按 0 算，不当新增
    const fresh = n - (Number(prevCounts[f]) || 0)
    if (fresh > 0) { freshCount += fresh; freshDetail.push(`${f}+${fresh}`) }
  }
}
const patchOk = missing.length === 0
if (patchOk && existsSync(LOG_DIR)) {
  try {
    mkdirSync(join(DSH_HOME, 'state'), { recursive: true })
    writeFileSync(BASELINE_FILE, JSON.stringify({
      at: new Date().toISOString(),
      counts: curCounts,
      note: '仅当 A1 静默补丁在时才更新；记录每个日志文件累计命中数，A2 用增量判断是否又冒出告警',
    }, null, 2))
  } catch { /* 写不进去不影响判定：下次仍按旧基线算增量 */ }
}
add(
  '最近日志无 YAML 未知标签告警',
  freshCount === 0,
  freshCount === 0
    ? (scannedFiles === 0
      ? `近 ${RECENT_LOG_MINUTES} 分钟无日志更新（DSH 未运行或刚启动），未取到样本`
      : `扫描 ${scannedFiles} 个日志，无新增告警${warnCount ? `（文件内历史命中 ${warnCount} 条，补丁恢复前的存量，不算复发）` : ''}`)
    : `近 ${RECENT_LOG_MINUTES} 分钟新增 ${freshCount} 条：${freshDetail.join(' ')}（文件内累计 ${warnCount} 条）`,
  '先确认上面 A1 补丁在；补丁在却仍新增说明另有调用方（可用 tracer 抓栈），别去改 cordis.patch.yml'
)

// ── B. 定时任务 target 是否绑了真实工作区 ─────────────────────────────
let alarms = []
try { alarms = JSON.parse(readText(ALARMS) || '{}').alarms || [] } catch { /* 下面统一报 */ }
let knownWorkspaces = new Set()
try {
  const w = JSON.parse(readText(WORKSPACES) || '{}')
  knownWorkspaces = new Set(Object.keys(w?.tables?.workspaces || {}))
} catch { /* 忽略 */ }

const badAlarms = []
const expiredProbes = []
const now = Date.now()
for (const a of alarms) {
  const t = a.target || {}
  if (t.mode !== 'new') continue
  if (a.enabled === false) continue
  const at = a.trigger?.at ? Date.parse(a.trigger.at) : NaN
  const expired = Number.isFinite(at) && at < now - 24 * 3600 * 1000
  if (expired && !t.workspaceId) { expiredProbes.push(a.id); continue } // 一次性过期探针，不会再触发
  if (!t.workspaceId) badAlarms.push(`${a.id}(无 workspaceId)`)
  else if (knownWorkspaces.size > 0 && !knownWorkspaces.has(t.workspaceId)) badAlarms.push(`${a.id}(workspaceId 不在注册表)`)
}
add(
  'mode:new 定时任务已绑工作区',
  alarms.length > 0 && badAlarms.length === 0,
  alarms.length === 0 ? 'alarms.json 读不到或为空'
    : badAlarms.length === 0
      ? `检查 ${alarms.filter((a) => (a.target || {}).mode === 'new' && a.enabled !== false).length} 条；过期探针已跳过 ${expiredProbes.length} 条`
      : badAlarms.join(', '),
  '给 target 补 `workspaceId`（取 storages/workspace.json 里的真实 id），否则会话落 sessions/_no-cwd 并在 assemble 阶段抛 "no workspace for Mnemon"，见案例 20261126-proactive-alarm-no-workspace'
)

// ── 输出 ─────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok)
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ ok: failed.length === 0, results }, null, 2))
} else {
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  —  ${r.detail}`)
    if (!r.ok && r.fix) console.log(`      ↳ ${r.fix}`)
  }
  console.log(failed.length === 0 ? '\n全部通过（2 类隐患未复发）' : `\n${failed.length} 项需处理`)
}
process.exit(failed.length === 0 ? 0 : 1)
