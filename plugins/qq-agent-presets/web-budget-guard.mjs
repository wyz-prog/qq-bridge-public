// web-budget-guard.mjs
//
// 2026-11-27：把「一轮最多查一次」从提示词里的软约束变成硬闸。
// 2026-12-07：文件此前丢失（未进 git），按 cordis.patch.yml 里的注释与现行 0.2.2 插件 API 重建。
//
// 行为：
//   - tools/pre-execute 拦截联网工具（web_search / web_fetch），超过本轮上限直接
//     返回 { kind: 'deny', reason }，不执行、不消耗额度；
//   - agent/inbox/claimed 收到 source.kind === 'user' 的新人类消息时清零该 agent 的计数；
//   - 只读守卫，不改配置、不弹窗；每次放行/拒绝都追加到 config.logFile。
//
// 注册：profile 的 cordis.patch.yml 里以顶层 insert 引入，config 给上限与日志路径。

import fs from 'node:fs'

export const name = 'web-budget-guard'

export const inject = ['tools']

// web-search-safe MCP 暴露的两个只读工具；同时兼容裸名，防止以后换挂载方式。
const SEARCH_TOOLS = new Set(['web_search', 'mcp__web-search-safe__web_search'])
const FETCH_TOOLS = new Set(['web_fetch', 'mcp__web-search-safe__web_fetch'])

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

export function apply(ctx, config = {}) {
  const maxSearch = positiveInt(config.maxSearchPerTurn, 1)
  const maxFetch = positiveInt(config.maxFetchPerTurn, 2)
  const maxTotal = positiveInt(config.maxTotalPerTurn, 3)
  const logFile = typeof config.logFile === 'string' && config.logFile.trim() ? config.logFile.trim() : ''

  // agent -> { search, fetch, total }；WeakMap 跟随 agent 生命周期，不泄漏。
  const spent = new WeakMap()

  const log = (line) => {
    if (!logFile) return
    try {
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${line}\n`)
    } catch {
      // 日志失败不影响拦截
    }
  }

  const stateOf = (agent) => {
    let state = spent.get(agent)
    if (state === undefined) {
      state = { search: 0, fetch: 0, total: 0 }
      spent.set(agent, state)
    }
    return state
  }

  ctx.on('agent/inbox/claimed', ({ agent, message } = {}) => {
    if (agent !== undefined && message?.source?.kind === 'user') spent.delete(agent)
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    const tool = exec?.name
    const agent = exec?.agent
    if (agent === undefined || typeof tool !== 'string') return next()

    const isSearch = SEARCH_TOOLS.has(tool)
    const isFetch = FETCH_TOOLS.has(tool)
    if (!isSearch && !isFetch) return next()

    const state = stateOf(agent)
    const overKind = isSearch ? state.search >= maxSearch : state.fetch >= maxFetch
    const overTotal = state.total >= maxTotal
    if (overKind || overTotal) {
      const reason = overKind
        ? (isSearch
            ? `本轮联网搜索已用 ${maxSearch} 次，够了；先用已有结果回答，确实缺再问用户。`
            : `本轮网页抓取已用 ${maxFetch} 次，够了；先用已有内容回答，别反复抓。`)
        : `本轮联网工具合计已用 ${maxTotal} 次，到顶了；先停下整理已有信息。`
      log(`DENY ${tool} search=${state.search}/${maxSearch} fetch=${state.fetch}/${maxFetch} total=${state.total}/${maxTotal}`)
      return { kind: 'deny', reason }
    }

    if (isSearch) state.search += 1
    if (isFetch) state.fetch += 1
    state.total += 1
    log(`ALLOW ${tool} search=${state.search}/${maxSearch} fetch=${state.fetch}/${maxFetch} total=${state.total}/${maxTotal}`)
    return next()
  })
}
