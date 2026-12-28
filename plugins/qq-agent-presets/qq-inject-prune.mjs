// 注入裁剪：同一类「每轮都会重新注入、且新副本自称取代旧副本」的消息，窗口里只留最新一份。
//
// 为什么必须做（2026-12-28 实测，家会话窗口 50,943 token）：
//   · `<system-reminder> The following information describes your current session…`
//     自身正文就写着「It replaces earlier versions of this context」——一句话把旧副本作废了，
//     但窗口里同时挂着 8 份，约 3,456 token；
//   · `<system-reminder> This session has a fresh persistent PTC environment…`（7 份，952 token）；
//   · `【我的时间】…`（3 份，3,572 token）；
//   · `MNEMON RUNTIME MEMORY SNAPSHOT`（QQ 面 3 份 19,227 token，家 6 份 9,456）。
//   合计每轮白付 1 万多 token，而这些副本在语义上早已被最新一份取代。
//
// 为什么「只留最新」不掉功能：每类注入都是「当前状态」的投影（会话信息、PTC 环境、现在几点、
// 记忆快照），不是发生过的事件流水；旧副本描述的是当时的状态，最新一份覆盖它。mnemon 自己
// 在超预算时也是这么退旧的（`lib/snapshot-compaction-drM87hh1.js:1341` retained 退化成单份）。
//
// 不碰的注入：`外面有动静…`（那是「有人在叫你」的实时线索，旧条可能还没处理，留着）、
// 用户/助手/工具的真实对话——一条都不动。
//
// 做法：不动第三方包，用会话自己的 surface 替换语义——给每条旧副本追加一条空的
// developer/message，把该条从模型可见面里换掉（`surfaceOp: {op:'replace'}`）。
// 原始事件仍在日志里，可追溯。
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'qq-inject-prune'

// 同一个会话可能被加载进来的多个实例各挂一次，pre-step 只许挂一遍。
const attachedSessions = new WeakSet()

// 每类注入：前缀命中即归为一族，族内只留最新 keep 份。
// 前缀比较走「空白折叠」：真实注入是 `<system-reminder>\nThe following…`，跟写在
// 代码里的一行 `<system-reminder> The following…` 差一个换行，硬比前缀会一条都匹配不上
// （2026-12-28 实测：家会话 9 份会话信息、8 份 PTC 环境一条没剪）。
export const DEFAULT_RULES = Object.freeze([
  { id: 'mnemon-snapshot', keep: 1, prefix: 'MNEMON RUNTIME MEMORY SNAPSHOT' },
  { id: 'session-info', keep: 1, prefix: '<system-reminder> The following information describes your current session.' },
  { id: 'ptc-env', keep: 1, prefix: '<system-reminder> This session has a fresh persistent PTC environment' },
  { id: 'time-reminder', keep: 1, prefix: '【我的时间】' },
  // 「现在是 2026-…（Asia/Shanghai）… 这是当前时间，不是记忆里的旧事」也会每轮重发。
  // 用 test 而不是 prefix：用户真说的话里也可能以「现在是」开头，必须三条特征同时命中才算。
  { id: 'now-time', keep: 1, test: /^现在是 \d{4}-\d{2}-\d{2}T.*（Asia\/Shanghai）.*这是当前时间/ },
])

/** 空白折叠：换行/多空格统一成单个空格，用于前缀比较与 test 匹配。 */
export function normalizeText (text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

function ruleMatches (rule, normalized) {
  if (rule.test instanceof RegExp) return rule.test.test(normalized)
  if (typeof rule.prefix === 'string' && rule.prefix) return normalized.startsWith(normalizeText(rule.prefix))
  return false
}

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TRACE_FILE = join(REPO_ROOT, 'state', 'qq-inject-prune.log')

function trace (msg) {
  try {
    mkdirSync(dirname(TRACE_FILE), { recursive: true })
    appendFileSync(TRACE_FILE, `${new Date().toISOString()} ${msg}\n`)
  } catch { /* 写不了日志不影响剪枝 */ }
}

export function messageText (message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block) => (typeof block === 'string' ? block : block?.text ?? '')).join('')
}

/** 按族收集当前模型可见面里的 seq（保持出现顺序）。 */
export function collectByRule (session, rules = DEFAULT_RULES) {
  const nodes = session?.surface?.nodes ?? []
  const buckets = new Map(rules.map((rule) => [rule.id, []]))
  for (const seq of nodes) {
    const data = session.eventAt?.(seq)?.data
    // user/message 的 data 就是消息本体；developer/message 的 data 是 {turn, step, message}
    const text = normalizeText(messageText(data?.message ?? data))
    if (!text) continue
    for (const rule of rules) {
      if (ruleMatches(rule, text)) { buckets.get(rule.id).push(seq); break }
    }
  }
  return buckets
}

/**
 * 族内只留最新 `keep` 份，其余用空 developer 消息替换掉。
 * @returns {{seen: number, retired: number, perRule: Record<string, number>}}
 */
export function pruneInjections (session, { turn = 0, step = 0, rules = DEFAULT_RULES } = {}) {
  if (typeof session?.append !== 'function' || !session?.surface) return { seen: 0, retired: 0, perRule: {} }
  const buckets = collectByRule(session, rules)
  let retired = 0
  let seen = 0
  const perRule = {}
  for (const rule of rules) {
    const seqs = buckets.get(rule.id) ?? []
    seen += seqs.length
    const keep = Math.max(1, Number(rule.keep) || 1)
    if (seqs.length <= keep) continue
    const stale = seqs.slice(0, seqs.length - keep)
    for (const seq of stale) {
      session.append(
        'developer/message',
        {
          turn,
          step,
          message: {
            id: randomUUID(),
            role: 'developer',
            content: [],
            source: { kind: 'qq-inject-prune', form: 'injection-retired' },
          },
        },
        { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] },
      )
      retired += 1
      perRule[rule.id] = (perRule[rule.id] ?? 0) + 1
    }
  }
  return { seen, retired, perRule }
}

/** config.rules 覆盖默认规则：给同 id 就替换 keep/prefix，没给的族沿用默认。 */
export function resolveRules (config = {}) {
  const overrides = Array.isArray(config.rules) ? config.rules : []
  return DEFAULT_RULES.map((rule) => {
    const hit = overrides.find((item) => item?.id === rule.id)
    return hit ? { ...rule, ...hit, id: rule.id } : rule
  })
}

/**
 * 只在 `step/start` 之后才动面。宿主对 `developer/message` 有一条硬约束：
 * 声明的 turn/step 必须是「当前正在开着的那个 step」，否则整份会话日志会被判
 * corrupt（2026-12-28 实测：挂在 pre-step 上、在 step/start 之前追加 3 条，
 * 会话直接 `developer/message does not match an open turn and step` 起不来）。
 * mnemon 自己的退休也走这条路（`dsh-mnemon/lib/index.js:15340` 收到 step/start
 * 之后才 `queueSnapshotRetirement`，内部再 queueMicrotask 出事件外）。
 */
export function handleSessionEvent (session, event, { rules = DEFAULT_RULES, onResult } = {}) {
  if (event?.type !== 'step/start') return null
  const turn = event.data?.turn ?? 0
  const step = event.data?.step ?? 0
  queueMicrotask(() => {
    try {
      const result = pruneInjections(session, { turn, step, rules })
      if (typeof onResult === 'function') onResult({ turn, step, result })
    } catch (err) {
      trace(`剪枝失败（已吞掉）：${err?.message ?? err}`)
    }
  })
  return { turn, step }
}

export function apply (ctx, config = {}) {
  const rules = resolveRules(config)
  const stops = []
  let steps = 0

  const attach = (agent) => {
    const session = agent?.session
    if (!session || attachedSessions.has(session)) return
    if (typeof agent.ctx?.on !== 'function') {
      trace(`挂不上：agent.ctx.on 不可用（session=${session?.id ?? '?'}）`)
      return
    }
    attachedSessions.add(session)
    trace(`挂上：session=${session?.id ?? '?'} 规则=${rules.map((r) => `${r.id}:${r.keep}`).join(',')}`)
    const stop = agent.ctx.on('session/event', (evtSession, event) => {
      const target = evtSession ?? session
      handleSessionEvent(target, event, {
        rules,
        onResult: ({ turn, step, result }) => {
          steps += 1
          if (steps <= 5 || result.retired > 0) {
            trace(`step#${steps} turn=${turn} step=${step} 面里注入=${result.seen} 退休=${result.retired} ${JSON.stringify(result.perRule)}`)
          }
        },
      })
    })
    if (typeof stop === 'function') stops.push(stop)
  }

  const listed = ctx.agents?.list?.() ?? []
  trace(`apply：已有 agent ${listed.length} 个，on=${typeof ctx.on}`)
  for (const agent of listed) attach(agent)
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }) => attach(agent), { global: true })
  }
  return () => {
    for (const stop of stops.splice(0)) { try { stop() } catch { /* 卸载失败不影响会话 */ } }
  }
}
