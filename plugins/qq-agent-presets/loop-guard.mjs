// 死循环硬熔断：同一工具连续报同一个错就掐掉这个工具，不再让模型原地打转。
//
// 为什么需要它（2026-11-04 事故）：
//   「小吉的家」问了一句「12点59不是才正午嘛，怎么天快黑了」，她不回答，转去设闹钟，
//   撞上校验 `Error: 闹钟至少要定在 1 分钟之后`，然后**不认输**，改用 plan_next 反复
//   重规划，单轮跑到 step 122、会话文件 13 秒涨 4KB、累计 6.76MB，最后只能重启 DSH 掐掉。
//
// 为什么官方的 @deepseek-ai/dsh-repeat-tool-reminder 没拦住（它其实默认开着）：
//   它只认「同一工具 + **完全相同的参数**」（深度键排序后 JSON.stringify 全等）。
//   而 she 每次 plan_next 的目标都不一样，参数天然不同 → 链一直是 1 → 阈值 [3,5,8] 永不触发。
//   而且它**只提醒、不阻止**（README「已知限制」明写：尚未实现高阈值时升级为阻止形式）。
//   所以这里换判据：**按「工具名 + 归一化后的错误文本」计数**，参数变了照样算同一个坑。
//
// 两条约束，都挂在 DSH 的官方扩展点上：
//   1) tools/post-execute —— 官方把它定义为「可以替换内容或值、通过反馈阻止、或附加有序上下文」。
//      一次调用返回 {kind:'block', feedback} 就把它变成 isError，模型看到的就是 feedback。
//      计数放在 post-execute 而不是 pre-execute，是因为**被拒绝的调用同样会流过这里**
//      （repeat-reminder 的注释也这么说），模型对着一个被拒的调用反复锤，正是要打断的循环。
//   2) agent/pre-step —— 每步开始前的 waterfall，返回 {kind:'reject'} 会让本回合直接 blocked。
//      这是步数兜底：防「每步参数都不同、错误也不同，但一样没进展」的那种空转。
//      正常任务很少超过 100 步；那次事故是 122 步。
//
// 阈值为什么是 4 不是 3：
//   同一个工具同一类错误连着 4 次，几乎不可能是正常重试（正常的第二三次就该换参数或换路）。
//   设 3 会误伤「等一下再试一次」这类合理重试；设 5 又太仁慈，等于让模型多烧两轮。
//
// 为什么挂在 profile 级而不是 qq-home preset：
//   已有会话的 preset 写死在会话头里，改 preset 声明**只影响之后新建的 Agent**
//   （qq-home.patch.yml 顶部注释已经踩过这个坑：家会话 session-0bec137e 不会自动切换）。
//   profile 级插件对所有 agent 生效，重启即覆盖现有会话，不用去破 zstd 改会话头。
//
// 为什么不用 createUserMessage 往上下文里塞提醒：
//   那需要 @deepseek-ai/dsh-session 的导出，而外部插件从 profile 目录解析不到 asar 里的
//   @deepseek-ai 包（profile node_modules 里只有 cosmokit / schemastery）。
//   post-execute 的 block 决策自带 feedback 通道，效果一样而且不依赖任何内部包。
import fs from 'node:fs'

export const name = 'loop-guard'

/**
 * 默认值；patch 行可以用 config 覆盖。
 *
 * `logFile` 默认为空 = 不落盘。这不是洁癖：
 *   只读插件一旦往固定路径写文件，跑单元测试（假 ctx 反复 apply）就会把自己写进真实日志，
 *   那种「测试污染生产数据」的坑比不记日志更麻烦。
 *   所以由 DSH 的 patch 行显式给路径，测试不给 → 测试天然不落盘。
 *   给了路径时记两类事：装载（证明它真的被 loader 拉起）和熔断（事后可查拦了什么）。
 */
export const DEFAULTS = {
  maxSameError: 4, // 同一工具同一类错误连续几次就熔断
  maxSteps: 100, // 单回合步数上限（兜底，防「参数不同但一样空转」）
  signatureChars: 160, // 错误签名取前多少字（太长会把同一错误切成不同签名）
  logFile: '',
}

/** 往事件日志追加一行；失败静默（日志不能反过来弄坏插件）。 */
function appendEvent(logFile, event) {
  if (!logFile) return
  try {
    fs.appendFileSync(logFile, `${JSON.stringify(event)}\n`, 'utf8')
  } catch {}
}

/**
 * 把错误文本归一化成「同一类错误」的签名。
 *
 * 抹掉的三类噪声，每一类都有具体来由：
 *   - 数字 / 小数：`闹钟至少要定在 1 分钟之后` 和 `… 2 分钟之后` 是同一个坑，
 *     不能让「改个数字重试」逃出计数。同理还有 `after 37ms`、`line 128`、`port 49444`。
 *   - 十六进制 / UUID / 长数字串：会话 id、请求 id、时间戳每次都不一样，
 *     不抹掉就永远凑不满阈值——这正是 repeat-reminder 那套「精确匹配」失效的原因之一。
 *   - 空白：多行堆栈压成一行，避免缩进差异造成签名不同。
 *
 * 保留中文和字母：真正区分错误的语义都在这里（`闹钟` vs `权限` vs `超时`）。
 */
export function errorSignature(text, limit = DEFAULTS.signatureChars) {
  const raw = String(text ?? '')
  if (!raw) return ''
  const squeezed = raw
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#') // UUID
    .replace(/0x[0-9a-f]+/gi, '#') // 十六进制
    .replace(/\d+(?:\.\d+)?/g, '#') // 所有数字（含小数、端口、行号、毫秒）
    .replace(/\s+/g, ' ')
    .trim()
  return squeezed.slice(0, limit)
}

/**
 * 从工具结果里抠出「给模型看的错误正文」。
 *
 * post-execute 拿到的 result 有两种形状：
 *   - 失败：{ isError: true, error: { message }, content: ... }
 *   - 被上游 block 过：content 是 feedback 原文，isError 可能还没翻成 true
 * content 可能是字符串，也可能是 [{type:'text', text}] 这种分片数组（DSH 的消息内容约定），
 * 所以两种都要能读。读不到就退回 error.message，再退回空串。
 */
export function errorTextOf(result) {
  const content = result?.content
  if (typeof content === 'string' && content.trim()) return content
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : ''))
      .filter(Boolean)
      .join('\n')
    if (joined.trim()) return joined
  }
  const message = result?.error?.message
  return typeof message === 'string' ? message : ''
}

/**
 * 熔断时写给模型的反馈。
 *
 * 写成「命令式 + 明确出口」，因为它替代的是原来那条错误结果——模型只会看到这一段。
 * 必须包含三样，否则模型要么看不懂为什么被拦，要么换个姿势继续死磕：
 *   1. 原始错误（否则它不知道发生了什么，可能以为是工具坏了）
 *   2. 已经重复了几次（让它意识到这是循环，不是偶发）
 *   3. 明确的三条出路（换方法 / 如实说失败 / 直接结束），并且**禁止**再调这个工具
 */
export function buildFeedback({ toolName, count, original, maxSameError }) {
  return [
    original,
    '',
    `[loop-guard 熔断] 你已经用「${toolName}」连续 ${count} 次撞上同一个错误（阈值 ${maxSameError}），本次调用被强制中断。`,
    '这不是偶发失败，是这个方法走不通。现在必须做下面三件事之一，不要再用同样的方式调这个工具：',
    '1. 换一个完全不同的方法或工具；',
    '2. 如果确认做不到，直接如实说明卡在哪一步、缺什么条件（不要掩饰，也不要假装成功）；',
    '3. 如果这件事本来就不该做（例如对方的问题根本不需要这个动作），直接回答原本的问题。',
    '继续重试同一个动作只会被继续拦下，浪费的是你自己的回合。',
  ].join('\n')
}

/**
 * 安装熔断器。
 *
 * 状态按 agent 分桶（WeakMap<Agent, {...}>）：
 *   - 一个 agent 的循环不会污染另一个（私聊、群聊、家会话是三个独立 agent）；
 *   - WeakMap 不阻止 GC，agent 被回收后条目自动消失，不需要 dispose 监听。
 *
 * 计数在三种情况下清零：
 *   - 同一次调用成功了（说明方法对了，之前的坑不重要了）；
 *   - 换成了另一个工具的另一个错误（签名变了 → 重新从 1 数）；
 *   - 收到新的人类消息（agent/pre-step 里 source.kind === 'user'）——新指令是新任务，
 *     不能让上一轮的债算到这一轮头上（这条和 repeat-reminder 的语义保持一致）。
 */
export function apply(ctx, config = {}) {
  const maxSameError = Number.isInteger(config.maxSameError) && config.maxSameError >= 2
    ? config.maxSameError
    : DEFAULTS.maxSameError
  const maxSteps = Number.isInteger(config.maxSteps) && config.maxSteps >= 10
    ? config.maxSteps
    : DEFAULTS.maxSteps
  const signatureChars = Number.isInteger(config.signatureChars) && config.signatureChars >= 32
    ? config.signatureChars
    : DEFAULTS.signatureChars
  const logFile = typeof config.logFile === 'string' ? config.logFile : DEFAULTS.logFile

  /** agent -> { sig, count, steps } */
  const states = new WeakMap()

  const bucket = (agent) => {
    let st = states.get(agent)
    if (!st) {
      st = { sig: '', count: 0, steps: 0 }
      states.set(agent, st)
    }
    return st
  }

  // ---------- 1) 同工具同错熔断 ----------
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const downstream = await next()
    // 没有 agent 的调用（ctx.tools.execute 直调、脚本内部调用）没有模型在等，不需要提醒谁。
    if (!exec?.agent) return downstream
    if (typeof exec.name !== 'string' || !exec.name) return downstream

    // 成功：这条路上的债一笔勾销。注意用 result 而不是 downstream 判成败——
    // downstream 可能被别的插件 block 成 isError，那是策略结论，不代表工具本身成功了。
    if (!result?.isError) {
      const st = bucket(exec.agent)
      st.sig = ''
      st.count = 0
      return downstream
    }

    const sig = `${exec.name}|${errorSignature(errorTextOf(result), signatureChars)}`
    const st = bucket(exec.agent)
    if (st.sig === sig) st.count += 1
    else {
      st.sig = sig
      st.count = 1
    }

    if (st.count < maxSameError) return downstream

    // 熔断。已经处于 block 态时（上游插件先拦了），要把它的 feedback 放在前面，
    // 否则会丢掉上游给的更具体的理由。
    const ours = buildFeedback({
      toolName: exec.name,
      count: st.count,
      original: errorTextOf(result),
      maxSameError,
    })
    appendEvent(logFile, {
      at: new Date().toISOString(),
      type: 'trip',
      tool: exec.name,
      count: st.count,
      signature: st.sig,
    })
    if (downstream.kind === 'block') {
      return {
        kind: 'block',
        feedback: `${downstream.feedback}\n\n${ours}`,
        additionalContexts: downstream.additionalContexts,
      }
    }
    return {
      kind: 'block',
      feedback: ours,
      ...(downstream.additionalContexts ? { additionalContexts: downstream.additionalContexts } : {}),
    }
  })

  // ---------- 2) 回合步数兜底 + 新消息清零 ----------
  ctx.on('agent/pre-step', ({ agent, messages, step }, next) => {
    if (!agent) return next()
    const st = bucket(agent)

    // 新的人类指令 = 新任务：把上一轮计数清掉，避免「上一轮的循环」误伤这一轮的第一步。
    // 只认 source.kind === 'user'，因为压缩摘要、工具结果回灌、系统通知也是 user 角色，
    // 但它们不是「新指令」——把它们当重置点，等于每步都清零，熔断永远触发不了。
    if (Array.isArray(messages) && messages.some((m) => m?.source?.kind === 'user')) {
      st.sig = ''
      st.count = 0
      st.steps = 0
    }

    if (Number.isInteger(step) && step > maxSteps) {
      // reject 会让 agent-loop 把本回合标记成 blocked 并直接结束（turn/end reason.kind='blocked'）。
      // 这是最后一道闸：到这里说明模型已经跑了 maxSteps 步还没收敛，再放它跑只是烧钱。
      appendEvent(logFile, { at: new Date().toISOString(), type: 'step-cap', step, maxSteps })
      console.error(`[loop-guard] 回合步数超限 ${step} > ${maxSteps}，已中断本回合`)
      return { kind: 'reject' }
    }
    return next()
  })

  appendEvent(logFile, {
    at: new Date().toISOString(),
    type: 'loaded',
    pid: process.pid,
    maxSameError,
    maxSteps,
  })
  console.error(`[loop-guard] 已装载：同错 ${maxSameError} 次熔断，单回合 ${maxSteps} 步上限`)
}
