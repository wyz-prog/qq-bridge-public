// default-workspace-tool-restrict.mjs
//
// 仅对「默认工作区（DSH 内置 standard preset）」隐藏重型 / 无用的 MCP 工具，
// 不影响 小吉（qq-chat-v2 / qq-chat）的 QQ 收发。
//
// 动机：默认工作区用的 standard preset 继承了 profile 全局注册的多个 MCP server，
// 其中 snowluma（QQ 桥接）、snowluma-host、computer-use（桌面控制）、stardew（星露谷）
// 在「自己写代码 / 做分析」的默认工作区里完全用不到，却占了 40K+ 的工具 schema 基线，
// 导致随便发两句话上下文就爆。这些工具只在 小吉 的 QQ 聊天角色里有用，所以只从这里
// 摘掉，QQ 侧完全不受影响。
//
// 机制（仿 dsh-ops-hide-official）：
//   - 监听 agent/created、tools/change、system-prompt/assemble；
//   - 在 system-prompt/assemble（此时 agentPreset 一定已就位）对「目标 preset 且非子智能体」
//     的 agent 取它当前 schema 里命中前缀的名字，用 agent.ctx.tools.restrict({deny}) 隐藏
//     （注册期隐藏，直接省 token）；再用 agent.ctx.tools.guard 兜底拒绝执行；
//   - MCP 工具是运行期懒注册的，所以每次只针对「当前 schema 里实际存在」的命中名去 restrict
//     （避免 unknown global tool 报错），tools/change 时再补藏新注册的。
//
// 注册：本插件作为顶层 insert 直接写在 profile 的 cordis.patch.yml（与 mcp-snowluma 同机制），
// 保证 DSH 每次启动必加载；不再依赖 bundle patch 的顶层 insert（实测加载不稳定）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'default-workspace-tool-restrict'

// 2026-11-21 修：这里原来写 ['tools','logger']，而本版 cordis 的 `logger` 只是内置
// 可调用属性，**没有注册成服务**（`ctx.get('logger') === undefined`，实测见
// state/default-workspace-tool-restrict.log 自 17:52 起每个启动只有 MODULE-IMPORTED、
// 再无 PLUGIN-LOADED）。inject 等一个永不出现的服务 ⇒ apply 的回调永远不执行 ⇒
// 整份隐藏逻辑（含 qq-home 的 mnemon_）静默失效。日志改用 ctx.logger?.info?.()，
// 依赖只留确实存在的 tools。
export const inject = ['tools']

// 默认工作区里隐藏的工具命名空间（前缀）。
const HIDE_PREFIXES = [
  'mcp__snowluma__',        // QQ 桥接：小吉专用
  'mcp__snowluma-host__',   // QQ 宿主服务：小吉专用
  'mcp__stardew__',         // 星露谷：纯浪费 token
]

// 2026-11-21 老大拍板「只砍从不用的」：QQ 私聊/群聊角色保留 snowluma 收发与 vision/windows，
// 只摘掉 desktop 截图与星露谷这两类纯浪费。
const HIDE_PREFIXES_CHAT = ['mcp__stardew__']

// 小吉的 QQ 聊天角色：从「整组保留」改为「按聊天前缀集收窄」。
const CHAT_PRESETS = new Set(['qq-chat-v2', 'qq-chat'])

// 只对「默认工作区」的 standard preset 动手；其余 preset（minimal 等）不动。
// 2026-11-21 老大拍板：家会话（qq-home）也收窄——209 个工具里这四类约 90 个在家聊天用不上，
// 每次请求白背约 2 万 tokens；QQ 侧是 qq-chat-v2，不在名单里，收发不受影响。
const TARGET_PRESETS = new Set(['standard', 'qq-home'])

// 2026-11-21：家会话（qq-home）在 standard 的基础前缀之外，再挡掉 DSH 原生记忆工具
// `mnemon_*`（14 个，名字不带 mcp__ 前缀）——长期记忆以小吉记忆库为唯一准绳。
// 这里只走 tools.restrict 的 schema 隐藏 + 同前缀执行兜底，**不套 qq-tool-restrict 的
// 执行期白名单**：给 qq-home 新建那份插件会连带把 read/write/bash 一起拒掉（见其头部注释）。
const HIDE_PREFIXES_HOME = [...HIDE_PREFIXES, 'mnemon_']

function presetFrom(value) {
  if (!value) return undefined
  if (typeof value === 'string') return value
  return value.val ?? value.value ?? value.current ?? undefined
}

function readPreset(agent) {
  const header = agent?.session?.header
  if (header) {
    const p = presetFrom(header.agentPreset)
      || presetFrom(header.preset)
      || presetFrom(header.presetId)
      || presetFrom(header.agentPresetId)
    if (p) return p
  }
  // 2026-11-21：常驻家会话取不到 header.agentPreset 时（老会话字段名不同），再从 agent 本体兜底。
  return presetFrom(agent?.preset)
    || presetFrom(agent?.agentPreset)
    || presetFrom(agent?.ctx?.agentPreset)
    || presetFrom(agent?.session?.meta?.agentPreset)
}

function verdictFor(agent) {
  const header = agent?.session?.header
  if (!header) return { ok: false, reason: 'no-header' }
  // 子智能体（被派生的）不要动，避免误伤其工具面或让 restrict 在错误作用域生效。
  if (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) return { ok: false, reason: 'subagent' }
  const preset = readPreset(agent)
  if (!preset) return { ok: false, reason: 'preset-unknown' }
  if (CHAT_PRESETS.has(preset)) return { ok: true, preset, prefixes: HIDE_PREFIXES_CHAT, reason: 'chat' }
  // qq-home 单独一条：基础前缀 + mnemon_，避免把 mnemon_ 也带进 standard。
  if (preset === 'qq-home') return { ok: true, preset, prefixes: HIDE_PREFIXES_HOME, reason: 'home' }
  if (TARGET_PRESETS.has(preset)) return { ok: true, preset, prefixes: HIDE_PREFIXES, reason: 'target' }
  return { ok: false, reason: `other:${preset}` }
}

// ── 诊断落盘 ──────────────────────────────────────────────────────────────────
const DIAG_FILE = (() => {
  if (process.env.DWTR_LOG) return process.env.DWTR_LOG
  try {
    return fileURLToPath(new URL('../../state/default-workspace-tool-restrict.log', import.meta.url))
  } catch { return '' }
})()

// 2026-11-21：模块一被 import 就落一行，用来区分「模块根本没加载」和「加载了但没命中目标 agent」。
// 之前只看 PLUGIN-LOADED，无法判断是加载失败还是 inject 没触发。
try {
  fs.appendFileSync(DIAG_FILE, `${new Date().toISOString()} MODULE-IMPORTED\n`)
} catch {}

function writeDiagnostics(lines) {
  if (!DIAG_FILE || !lines.length) return
  const trim = (line) => (line.length > 240 ? `${line.slice(0, 240)}…` : line)
  try {
    const previous = (() => {
      try { return fs.readFileSync(DIAG_FILE, 'utf8').split('\n').filter(Boolean) } catch { return [] }
    })()
    const next = [...previous, ...lines.map(trim)].slice(-50)
    fs.mkdirSync(path.dirname(DIAG_FILE), { recursive: true })
    fs.writeFileSync(DIAG_FILE, next.join('\n') + '\n', 'utf8')
  } catch {}
}

export function apply(root) {
  // 只等 tools：logger 不是服务，写进 inject 会让回调永不执行（见文件头 L29 注释）。
  root.inject(['tools'], (ctx) => {
    const stamp = () => new Date().toISOString()
    const log = (msg) => {
      try { ctx.logger?.info?.(`[default-workspace-tool-restrict] ${msg}`) } catch {}
      // 2026-12-14：这里打印的是"已加载/已隐藏 N 个工具"这类**正常信息**，用 console.error 会把
      // 启动日志刷成红色报错（用户看到的"库库报错"来源之一）。降为 console.log。
      console.log(`[default-workspace-tool-restrict] ${msg}`)
    }

    // 每个 agent 已藏过的名字（用于增量 restrict，避免重复叠加限制层）。
    const deniedByAgent = new Map()
    // 已加过兜底 guard 的 agent。
    const guardedAgents = new Set()
    // 取不到 preset 的 agent（每家会话只记一次，附带 header 字段名，便于定位真实字段）。
    const unknownPresetLogged = new Set()
    // 跳过诊断也只记一次：assemble 每轮都会来，不去重会把有界日志刷成噪声，
    // 反而盖掉真正要紧的「隐藏了几个」证据。
    const skipLogged = new Set()
    // 「当前 schema 无命中」同样只记一次（每轮装配都会走到这里）。
    const noopLogged = new Set()

    const applyToAgent = (agent) => {
      if (!agent) return
      const v = verdictFor(agent)
      // preset-unknown：created 时刻还没填，留到 assemble/change 再判，不要永久丢弃。
      if (!v.ok) {
        if (v.reason === 'preset-unknown') {
          if (!unknownPresetLogged.has(agent.id)) {
            unknownPresetLogged.add(agent.id)
            const h = agent?.session?.header ?? {}
            let sample = ''
            try {
              sample = JSON.stringify({ agentPreset: h.agentPreset, preset: h.preset, origin: h.origin }).slice(0, 200)
            } catch { sample = '(unserializable)' }
            writeDiagnostics([`${stamp()} PRESET-UNKNOWN ${agent.id} headerKeys=${Object.keys(h).join(',')} sample=${sample}`])
          }
        } else {
          const key = `${agent?.id ?? 'anonymous'}|${v.reason}`
          if (!skipLogged.has(key)) {
            skipLogged.add(key)
            writeDiagnostics([`${stamp()} SKIP ${agent.id} (${v.reason})`])
          }
        }
        return
      }
      const tools = agent.ctx?.tools
      if (!tools || typeof tools.restrict !== 'function') return

      let schemaNames = []
      try {
        schemaNames = (typeof tools.schemas === 'function' ? tools.schemas(agent) : []).map((s) => s.name)
      } catch {
        return
      }
      const already = deniedByAgent.get(agent.id) ?? new Set()
      const prefixes = v.prefixes ?? HIDE_PREFIXES
      const deny = schemaNames.filter(
        (name) => prefixes.some((p) => name.startsWith(p)) && !already.has(name),
      )
      // 即便 deny 为空也记一笔（确认该 agent 已被处理），但每轮装配都会走到这里，只记一次。
      if (!deny.length) {
        if (!noopLogged.has(agent.id)) {
          noopLogged.add(agent.id)
          writeDiagnostics([`${stamp()} ${agent.id} preset=${v.preset} 无需隐藏（当前 schema 无命中）`])
        }
        return
      }
      noopLogged.delete(agent.id)

      try {
        tools.restrict({ deny })
        for (const n of deny) already.add(n)
        deniedByAgent.set(agent.id, already)
        log(`已对 ${agent.id}（preset=${v.preset}）隐藏 ${deny.length} 个工具：${deny.slice(0, 8).join(', ')}${deny.length > 8 ? '…' : ''}`)
        writeDiagnostics([`${stamp()} ${agent.id} preset=${v.preset} 隐藏 ${deny.length} 个：${deny.join(', ')}`])
      } catch (error) {
        log(`restrict 部分失败（${deny.length} 个）：${String(error?.message ?? error)}`)
      }

      // 兜底守卫：万一 schema 里还漏了，执行期也拒。只加一次。
      if (!guardedAgents.has(agent.id)) {
        try {
          if (typeof tools.guard === 'function') {
            tools.guard((exec) => {
              const n = exec?.name
              if (typeof n === 'string' && prefixes.some((p) => n.startsWith(p)))
                return `工具 "${n}" 在默认工作区被禁用（仅 小吉 的 QQ 角色可用）`
              return undefined
            })
            guardedAgents.add(agent.id)
          }
        } catch { /* guard 在该作用域不可用则跳过，restrict 已足够 */ }
      }
    }

    // 各时机挂载：
    //   agent/created —— 创建即处理（preset 可能尚未就位，preset-unknown 时留待后续）；
    //   tools/change —— MCP 工具运行期懒注册完会触发，借此补藏；
    //   system-prompt/assemble —— 每次组装提示词前（preset 一定已就位），确保不漏判。
    ctx.on('agent/created', ({ agent }) => { applyToAgent(agent); return undefined })
    ctx.on('tools/change', () => {
      for (const agent of ctx.get('agents')?.list?.() ?? []) applyToAgent(agent)
    })
    ctx.on('system-prompt/assemble', (assembly, context, next) => {
      // 2026-11-21：不同版本里 agent 的挂载位置不同（context.scope / context.agent / assembly.agent），
      // 常驻家会话只在 assemble 这一层能被反复处理，所以三处都试。
      try {
        const agent = context?.scope ?? context?.agent ?? assembly?.agent ?? assembly?.scope
        if (agent) applyToAgent(agent)
      } catch {}
      return next()
    })
    // 插件加载时已经存在的 agent 也处理一遍。
    for (const agent of ctx.get('agents')?.list?.() ?? []) applyToAgent(agent)

    log(`已加载：standard/qq-home 隐藏 ${HIDE_PREFIXES.join(' / ')}；聊天角色只隐藏 ${HIDE_PREFIXES_CHAT.join(' / ')}`)
    writeDiagnostics([`${stamp()} PLUGIN-LOADED target=${[...TARGET_PRESETS].join(',')} chat=${[...CHAT_PRESETS].join(',')} chatHide=${HIDE_PREFIXES_CHAT.join('|')}`])
  })
}
