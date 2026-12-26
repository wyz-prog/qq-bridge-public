#!/usr/bin/env node
/**
 * 华为两档（果办 / 码道）reasoning 复读熔断器（2026-11-21）
 *
 * 为什么需要：
 *   officeace/openpangu-2.1-pro 在家会话里思考退化成「好。发。写。」的自我排练，
 *   单轮 24685 字符 / 1759 行、77% 行是重复、「好。」出现 559 次，正文 0 字，
 *   只能人手中断。根因是该档膨胀分 50（loomy 91）、长上下文下收不住。
 *   参数层关不掉思考（thinkingLevelMap.off=null、supportsReasoningEffort=false），
 *   所以只能在输出侧掐断。
 *
 * 放在 shim 里的原因：两个平台的 SSE 出差都统一成 OpenAI 的
 *   choices[0].delta.reasoning_content，shim 的 pipeStream 是必经之路，
 *   且只影响华为两档，不碰其它 provider。
 *
 * 判据（保守，只数 reasoning 通道里的短句，正文不参与）：
 *   A. 最近 30 个短句里，同一短句（≤8 字符）出现 ≥10 次，且累计思考 ≥1500 字符 → 熔断
 *      （用"局部密度"而不是"全程累计"：正常思考里"对。"分散出现十几次很常见，
 *        但 30 句里挤进 10 次只有复读才会发生；今天真实复读里"好。"占 32%）
 *   B. 累计思考 ≥30000 字符，且重复占比 ≥60% → 兜底熔断（防长句复读）
 * 正常详细推理里同一个短句重复 8 次很罕见；真触发也只在 reasoning，不影响正文输出。
 *
 * 自测：node huawei-repeat-breaker.mjs --selftest
 */

const SEP = /\r?\n\r?\n/
const SEG = /[。！？!?\n]+/u

export class RepeatBreaker {
  constructor(options = {}) {
    this.maxRepeat = options.maxRepeat ?? 10
    this.window = options.window ?? 30
    this.minChars = options.minChars ?? 1500
    this.maxChars = options.maxChars ?? 30000
    this.maxDupRatio = options.maxDupRatio ?? 0.6
    this.maxSegment = options.maxSegment ?? 8
    this.sse = ''
    this.buffer = ''
    this.chars = 0
    this.total = 0
    this.recent = []
    this.counts = new Map()
    this.tripped = false
    this.reason = ''
  }

  /** 喂一个 SSE 文本块；返回 true 表示已触发熔断。 */
  push(chunk) {
    if (this.tripped) return true
    this.sse += String(chunk)
    for (;;) {
      const match = SEP.exec(this.sse)
      if (match === null) return false
      const event = this.sse.slice(0, match.index)
      this.sse = this.sse.slice(match.index + match[0].length)
      this.feed(event)
      if (this.tripped) return true
    }
  }

  feed(event) {
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '' || payload === '[DONE]') continue
      let obj
      try {
        obj = JSON.parse(payload)
      } catch {
        continue
      }
      const delta = obj?.choices?.[0]?.delta
      const text = typeof delta?.reasoning_content === 'string' ? delta.reasoning_content : ''
      if (text !== '' && this.consume(text)) return
    }
  }

  consume(text) {
    this.chars += text.length
    if (this.chars >= this.maxChars) {
      const duplicate = this.total > 0 ? (this.total - this.counts.size) / this.total : 0
      if (duplicate >= this.maxDupRatio) return this.trip('long-duplicate:' + duplicate.toFixed(2))
    }
    this.buffer += text
    const parts = this.buffer.split(SEG)
    this.buffer = parts.pop() ?? ''
    for (const part of parts) {
      const segment = part.trim()
      if (segment === '' || segment.length > this.maxSegment) continue
      this.total += 1
      this.counts.set(segment, (this.counts.get(segment) ?? 0) + 1)
      this.recent.push(segment)
      if (this.recent.length > this.window) this.recent.shift()
      let local = 0
      for (const item of this.recent) if (item === segment) local += 1
      if (local >= this.maxRepeat && this.chars >= this.minChars) return this.trip('local-repeat:' + segment)
    }
    return false
  }

  trip(reason) {
    this.tripped = true
    this.reason = reason
    return true
  }

  snapshot() {
    let top = ''
    let topN = 0
    for (const [key, value] of this.counts) {
      if (value > topN) {
        top = key
        topN = value
      }
    }
    return { reason: this.reason, chars: this.chars, segments: this.total, top, topN }
  }
}

/** 熔断后写给 DSH 的收尾帧：一条正文提示 + stop + [DONE]，让本轮正常结束。 */
export function repeatBreakerFallback(model) {
  const created = Math.floor(Date.now() / 1000)
  const id = 'breaker-' + created.toString(36)
  const frame = (delta, finish) =>
    'data: ' +
    JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model: model || 'unknown',
      choices: [{ index: 0, delta, finish_reason: finish }],
    }) +
    '\n\n'
  return (
    frame(
      { content: '\n\n⚠️ 思考陷入重复循环，已自动中断这一轮（复读熔断）。可以重发一次，或换个说法。' },
      null,
    ) +
    frame({}, 'stop') +
    'data: [DONE]\n\n'
  )
}

/** 把一段纯文本包装成 OpenAI SSE 块，便于回放/自测。 */
export function toSseChunks(text, size = 40) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) {
    const slice = text.slice(i, i + size)
    chunks.push(
      'data: ' +
        JSON.stringify({
          id: 'x',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { reasoning_content: slice }, finish_reason: null }],
        }) +
        '\n\n',
    )
  }
  return chunks
}

function selftest() {
  const cases = []
  // A. 今天的真实形态：反复「写好。我发。好。最终。好。发。我写回复。好。」
  let echo = ''
  for (let i = 0; i < 200; i++) echo += '写好。我发。好。最终。好。发。我写回复。好。'
  const a = new RepeatBreaker()
  let aAt = -1
  for (const chunk of toSseChunks(echo)) {
    if (a.push(chunk)) {
      aAt = a.chars
      break
    }
  }
  cases.push(['复读样本应在 1500~4000 字符内触发', aAt > 0 && aAt <= 4000, `触发于 ${aAt} 字符`])

  // B. 正常英文长分析（不应触发）
  const english =
    'Let me check the snapshot first. The screenshot tool returns an error because this model does not accept images. ' +
    'I should fall back to the DOM snapshot and read the button labels from the accessibility tree instead. ' +
    'Then I will click the button and verify the dialog closes. '.repeat(12)
  const b = new RepeatBreaker()
  let bHit = false
  for (const chunk of toSseChunks(english)) if (b.push(chunk)) bHit = true
  cases.push(['正常英文推理不应触发', bHit === false, `${b.chars} 字符未触发`])

  // C. 正常中文长思考（句子各不相同，偶尔出现「对。」口头语，不应触发）
  let chinese = ''
  for (let i = 0; i < 80; i++) {
    chinese += `第${i}步要先看压缩策略再决定改哪里。这一步的结论是继续观察上下文长度。`
    if (i % 12 === 0) chinese += '对。'
  }
  const c = new RepeatBreaker()
  let cHit = false
  for (const chunk of toSseChunks(chinese)) if (c.push(chunk)) cHit = true
  cases.push(['正常中文长思考不应触发', cHit === false, `${c.chars} 字符，${cHit ? '误触发' : '未触发'}`])

  let failed = 0
  for (const [name, ok, detail] of cases) {
    if (!ok) failed += 1
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}｜${detail}`)
  }
  if (failed > 0) process.exitCode = 1
}

if (process.argv.includes('--selftest')) selftest()
