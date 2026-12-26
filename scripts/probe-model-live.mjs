#!/usr/bin/env node
/**
 * 新 provider / 新模型「能不能真出话」的端到端自检（2026-11-15）。
 *
 * 为什么需要：接 qoder 这晚，DSH 目录里能看到模型、selectModel 也成功、prompt 也被接收，
 * 但那一轮其实没打到上游（qoder 积分一分没扣），组合路由还报 all models unavailable。
 * 光看「能选中」会误判成「能用」，必须跑一轮真请求并读到回话才算通。
 *
 * 判定只认三件事：
 *   1. selectModel 成功（provider/model 在 DSH 里注册了）
 *   2. prompt 被接受（入口没拒）
 *   3. 轮询 session/projections 直到出现助手正文（PASS）或错误（FAIL）
 *
 * 用法：
 *   node scripts/probe-model-live.mjs qoder qfmodel
 *   node scripts/probe-model-live.mjs codearts openpangu-2.0-pro     # 对照组，验证脚本本身可用
 *   node scripts/probe-model-live.mjs --timeout 120 <provider> <model>
 *
 * 退出码：0=PASS，2=FAIL（有明确错误），3=TIMEOUT（没回话也没报错），1=脚本自身异常。
 * 注意：这是**真调用**，会消耗该模型的少量额度（几十 token）。
 */
import fs from 'node:fs'
import { NodeApiClient, unwrap, createTurnCollector } from 'file:///D:/qq-bridge/src/dsh/dsh-client.js'

const argv = process.argv.slice(2)
// 2026-12-24 修：不带 --timeout 时 flagIdx 是 -1，flagIdx+1 正好是 0 —— 会把第一个位置参数（provider）当成
// flag 的值滤掉，于是永远只剩 model、永远打「用法」退出码 1。只在真的出现 --timeout 时才滤它后面那个值。
const flagIdx = argv.indexOf('--timeout')
const timeoutSec = flagIdx >= 0 ? Number(argv[flagIdx + 1]) || 90 : 90
const skipIdx = flagIdx >= 0 ? flagIdx + 1 : -1
const positional = argv.filter((a, i) => !a.startsWith('--') && i !== skipIdx)
const [provider, model] = positional

if (!provider || !model) {
  console.error('用法：node scripts/probe-model-live.mjs <provider> <model> [--timeout 90]')
  process.exit(1)
}

const cfgPath = 'D:/qq-bridge/config.json'
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
const api = new NodeApiClient(cfg.dsh.baseUrl, undefined, {
  token: '', tokenExplicit: false, header: cfg.dsh.authHeader, prefix: cfg.dsh.authPrefix, allowRemote: false,
})

const PROBE_DIR = '/home/user/AppData/Local/Temp/dsh-model-probe'
const FAIL_RE = /unauthorized|invalid.?api.?key|no_healthy_supplier|all models unavailable|not.?found|unavailable|insufficient|quota|rate.?limit|401|403/i

function projectionsText(values) {
  try { return JSON.stringify(values) } catch { return '' }
}

// 从投影里捞「最近的助手正文」：不同 DSH 版本键名不一，统一按常见键深挖一层。
function assistantText(values) {
  const out = []
  const walk = (node, depth) => {
    if (!node || depth > 5) return
    if (Array.isArray(node)) { for (const it of node) walk(it, depth + 1); return }
    if (typeof node !== 'object') return
    const role = node.role || node.author || node.actor
    const text = node.text || node.content || node.body
    if ((role === 'assistant' || node.type === 'assistant/message') && typeof text === 'string') out.push(text)
    else if ((role === 'assistant' || node.type === 'assistant/message') && Array.isArray(text)) {
      for (const part of text) if (typeof part?.text === 'string') out.push(part.text)
    }
    for (const v of Object.values(node)) walk(v, depth + 1)
  }
  walk(values, 0)
  return out.join('\n')
}

const main = async () => {
  console.log(`[probe] ${provider}/${model} @ ${cfg.dsh.baseUrl}`)
  fs.mkdirSync(PROBE_DIR, { recursive: true })
  const ws = unwrap(await api.workspace.create({ path: PROBE_DIR }), 'workspace.create')
  // 不传 preset 会落到 DSH 默认 standard，本机该 preset 的 skill 依赖未就绪（skill-filesystem
  // waiting for skills），连会话都建不出来；桥接实际用的是 cfg.agentPreset（qq-chat）。
  const preset = cfg.agentPreset || ''
  const createParams = { workspaceId: ws.workspace.workspaceId }
  if (preset) createParams.agentPreset = preset
  const sid = unwrap(await api.sessions.create(createParams), 'session.create').sessionId
  console.log(`[probe] session=${sid}`)

  try {
    const sel = unwrap(await api.sessions.selectModel({ sessionId: sid, provider, model }), 'selectModel')
    console.log(`[probe] ① selectModel OK → ${JSON.stringify(sel).slice(0, 160)}`)
  } catch (e) {
    console.log(`[probe] ① selectModel FAIL → ${String(e?.message || e).slice(0, 300)}`)
    console.log('[probe] 结论：FAIL —— provider/model 在 DSH 里选不上，先查注册/启用状态')
    process.exit(2)
  }

  try {
    await api.sessions.prompt({ sessionId: sid, mode: 'queue', content: [{ type: 'text', text: '只回复两个字：收到' }] })
    console.log('[probe] ② prompt accepted')
  } catch (e) {
    console.log(`[probe] ② prompt FAIL → ${String(e?.message || e).slice(0, 300)}`)
    process.exit(2)
  }

  // ③ 监听事件流等结果。不能用 session/projections —— 它只含会话元数据与投影，
  //    没有助手正文，实测对照组（正常能出话的码道档）也会被判超时。
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutSec * 1000)
  const collector = createTurnCollector()
  let verdict = null
  try {
    const stream = api.events.mux(null, ac.signal)
    api.events.follow(sid)
    for await (const item of stream) {
      // mux 是全宿主事件流：不过滤会把别的会话的回复当成自己的（实测踩过，见 bridge.js 注释）
      if (!String(JSON.stringify(item) ?? '').includes(sid)) continue
      for (const event of eventsIn(item)) {
        if (event.type === 'turn/end') {
          const reason = event.data?.reason
          if (reason && /error|fail|cancel/i.test(JSON.stringify(reason))) {
            verdict = { ok: false, why: `turn 结束原因=${JSON.stringify(reason).slice(0, 200)}` }
          }
        }
        const done = collector.push(event)
        if (done) {
          verdict = { ok: Boolean(done.text && done.text.trim()), why: done.text?.slice(0, 120) || '回合结束但正文为空', reason: done.reason }
        }
      }
      if (verdict) break
    }
  } catch (e) {
    if (!ac.signal.aborted) verdict = { ok: false, why: `事件流异常：${String(e?.message || e).slice(0, 200)}` }
  } finally {
    clearTimeout(timer)
    ac.abort()
  }

  if (!verdict) {
    console.log(`[probe] ③ ${timeoutSec}s 内既没回话也没报错`)
    console.log('[probe] 结论：TIMEOUT —— 请求被接住但没结果，通常是上游挂住或模型未真正落地')
    process.exit(3)
  }
  if (verdict.ok) {
    console.log(`[probe] ③ 收到回话：「${verdict.why}」`)
    console.log('[probe] 结论：PASS —— 这一档能真出话')
    process.exit(0)
  }
  console.log(`[probe] ③ 没出话：${verdict.why}`)
  console.log('[probe] 结论：FAIL —— 模型没出正文，原因见上一行')
  process.exit(2)
}

// 事件流里每帧的包装层数随 DSH 版本变，这里统一深挖出带 type/data 的事件对象。
function* eventsIn(node, depth = 0) {
  if (!node || depth > 6) return
  if (Array.isArray(node)) { for (const it of node) yield* eventsIn(it, depth + 1); return }
  if (typeof node !== 'object') return
  if (typeof node.type === 'string' && node.data && typeof node.data === 'object') { yield node; return }
  for (const v of Object.values(node)) yield* eventsIn(v, depth + 1)
}

main().catch((e) => {
  console.error('[probe] 异常：', e?.message || e)
  process.exit(1)
})
