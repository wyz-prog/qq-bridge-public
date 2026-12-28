// 被测模块在本仓库内（plugins/qq-agent-presets/loop-guard.mjs）。
// 旧版写死 file:////home/user/.dsh/...，DSH 数据迁到 D 盘后该绝对路径失效，
// 判据变成「找不到文件」的红——与 loop-guard 本身无关。改成仓库相对解析，换机器也不飘。
import {
  apply,
  errorSignature,
  errorTextOf,
  buildFeedback,
  DEFAULTS,
} from '../plugins/qq-agent-presets/loop-guard.mjs'

let pass = 0
let fail = 0
const ok = (cond, msg) => {
  if (cond) { pass += 1; console.log('  ok   ' + msg) }
  else { fail += 1; console.log('  FAIL ' + msg) }
}
const eq = (a, b, msg) => ok(a === b, `${msg}${a === b ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`)

// ---------- 假 ctx：按 cordis 的 waterfall 语义串监听器 ----------
function makeCtx(config) {
  const handlers = {}
  const ctx = {
    on(name, fn) { (handlers[name] ||= []).push(fn) },
    handlers,
  }
  apply(ctx, config)
  return ctx
}
/** 顺序执行 waterfall 监听器；某个返回非 undefined 就短路（和 cordis 一致）。 */
function runWaterfall(list, args, fallback) {
  let i = 0
  const next = async () => {
    if (i < list.length) return list[i++](...args, next)
    return fallback()
  }
  return next()
}
const postExec = (ctx, exec, result) =>
  runWaterfall(ctx.handlers['tools/post-execute'] || [], [exec, result], () => ({ kind: 'accept' }))
const preStep = (ctx, payload) =>
  runWaterfall(ctx.handlers['agent/pre-step'] || [], [payload], () => ({ kind: 'enter', messages: [] }))

const agent = { id: 'a1' }
const agent2 = { id: 'a2' }
const errResult = (msg) => ({ isError: true, content: msg, error: { message: msg } })
const okResult = () => ({ isError: false, content: 'done' })

// 静音插件自己的 console.error（装载/熔断日志）
const realError = console.error
const quiet = (fn) => { console.error = () => {}; try { return fn() } finally { console.error = realError } }

console.log('\n== 1. 错误签名归一化 ==')
quiet(() => {
  eq(errorSignature('Error: 闹钟至少要定在 1 分钟之后'),
     errorSignature('Error: 闹钟至少要定在 2 分钟之后'),
     '同类错误仅数字不同 → 同签名')
  ok(errorSignature('Error: 闹钟至少要定在 5 分钟之后') !== errorSignature('Error: 权限不足'),
     '不同语义 → 不同签名')
  eq(errorSignature('失败 0x1f3a 请求'), errorSignature('失败 0x99bb 请求'), '十六进制被抹平')
  eq(errorSignature('id 3f2504e0-4f89-11d3-9a0c-0305e82c3301 超时'),
     errorSignature('id aaaabbbb-cccc-dddd-eeee-ffff00001111 超时'), 'UUID 被抹平')
  eq(errorSignature('超时\nafter 37ms'), errorSignature('超时 after 88ms'), '换行与数字归一')
  eq(errorSignature(''), '', '空串 → 空签名')
  eq(errorSignature(null), '', 'null → 空签名')
  ok(errorSignature('x'.repeat(500)).length === DEFAULTS.signatureChars, '超长被截到 signatureChars')
})

console.log('\n== 2. 错误正文提取 ==')
quiet(() => {
  eq(errorTextOf({ content: 'boom', isError: true }), 'boom', '字符串 content')
  eq(errorTextOf({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb', '分片数组 content')
  eq(errorTextOf({ content: [{ type: 'image', url: 'x' }], error: { message: 'm' } }), 'm', '无文本时退回 error.message')
  eq(errorTextOf({}), '', '什么都没有 → 空串')
  eq(errorTextOf(null), '', 'null → 空串')
})

console.log('\n== 3. 熔断在第四次才触发 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 4 })
  const exec = { agent, name: 'plan_next' }
  const r = () => errResult('Error: 闹钟至少要定在 1 分钟之后')
  ;(async () => {
    eq((await postExec(ctx, exec, r())).kind, 'accept', '第 1 次不拦')
    eq((await postExec(ctx, exec, r())).kind, 'accept', '第 2 次不拦')
    eq((await postExec(ctx, exec, r())).kind, 'accept', '第 3 次不拦')
    const fourth = await postExec(ctx, exec, errResult('Error: 闹钟至少要定在 9 分钟之后'))
    eq(fourth.kind, 'block', '第 4 次（数字变了）照样拦')
    ok(/loop-guard 熔断/.test(fourth.feedback), '反馈里有熔断标记')
    ok(/连续 4 次/.test(fourth.feedback), '反馈里有重复次数')
    ok(/闹钟至少要定在 9 分钟之后/.test(fourth.feedback), '反馈保留原始错误正文')
    eq((await postExec(ctx, exec, errResult('Error: 闹钟至少要定在 9 分钟之后'))).kind, 'block', '第 5 次继续拦')
  })()
})

console.log('\n== 4. 成功一次就清零 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 4 })
  const exec = { agent, name: 'plan_next' }
  ;(async () => {
    await postExec(ctx, exec, errResult('E 1'))
    await postExec(ctx, exec, errResult('E 2'))
    await postExec(ctx, exec, okResult())
    eq((await postExec(ctx, exec, errResult('E 3'))).kind, 'accept', '成功后计数归零，重新数第 1 次')
  })()
})

console.log('\n== 5. 换工具 / 换错误各自重新计数 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 3 })
  ;(async () => {
    const a = { agent, name: 'plan_next' }
    const b = { agent, name: 'alarm_set' }
    await postExec(ctx, a, errResult('X'))
    await postExec(ctx, a, errResult('X'))
    eq((await postExec(ctx, b, errResult('Y'))).kind, 'accept', '换工具 → 重新数')
    eq((await postExec(ctx, a, errResult('完全不同的错'))).kind, 'accept', '原工具但换错误 → 重新数')
  })()
})

console.log('\n== 6. 不同 agent 互不影响 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 3 })
  ;(async () => {
    const e1 = { agent, name: 'plan_next' }
    const e2 = { agent: agent2, name: 'plan_next' }
    await postExec(ctx, e1, errResult('X'))
    await postExec(ctx, e1, errResult('X'))
    eq((await postExec(ctx, e2, errResult('X'))).kind, 'accept', '另一个 agent 从 1 数起')
    eq((await postExec(ctx, e1, errResult('X'))).kind, 'block', '原 agent 第 3 次被拦')
  })()
})

console.log('\n== 7. 新用户消息清零（超时重试不会被上一轮的债误伤）==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 3 })
  ;(async () => {
    const exec = { agent, name: 'plan_next' }
    await postExec(ctx, exec, errResult('X'))
    await postExec(ctx, exec, errResult('X'))
    const d = await preStep(ctx, { agent, step: 5, messages: [{ source: { kind: 'user' } }] })
    eq(d.kind, 'enter', '新用户消息不触发 reject')
    eq((await postExec(ctx, exec, errResult('X'))).kind, 'accept', '清零后重新数')
  })()
})

console.log('\n== 8. 压缩摘要等非用户消息不重置计数 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 3 })
  ;(async () => {
    const exec = { agent, name: 'plan_next' }
    await postExec(ctx, exec, errResult('X'))
    await postExec(ctx, exec, errResult('X'))
    await preStep(ctx, { agent, step: 9, messages: [{ source: { kind: 'compaction' } }] })
    eq((await postExec(ctx, exec, errResult('X'))).kind, 'block', '只有 source.kind=user 才算新指令')
  })()
})

console.log('\n== 9. 步数上限 reject ==')
quiet(() => {
  const ctx = makeCtx({ maxSteps: 100 })
  ;(async () => {
    eq((await preStep(ctx, { agent, step: 99, messages: [] })).kind, 'enter', '99 步放行')
    eq((await preStep(ctx, { agent, step: 100, messages: [] })).kind, 'enter', '100 步放行（边界含等号）')
    eq((await preStep(ctx, { agent, step: 101, messages: [] })).kind, 'reject', '101 步中断回合')
    const other = await preStep(ctx, { agent: agent2, step: 101, messages: [] })
    eq(other.kind, 'reject', '步数是按 agent 各算各的（agent2 也是首次 101）')
    eq((await preStep(ctx, { agent: {}, step: 101, messages: [] })).kind, 'reject', '新 agent 一上来就 101 也拦')
  })()
})

console.log('\n== 10. 内层已 block 时拼接而不是覆盖 ==')
// waterfall 的语义：先注册的在**外层**（它先跑，拿到内层结论后再包装）。
// 所以要测「我的熔断叠加到别人已有的 block 上」，必须让我在外层——
// 即先 apply，再注册那个会 block 的内层监听器。
quiet(() => {
  const ctx = makeCtx({ maxSameError: 2 })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    await next()
    return { kind: 'block', feedback: '内层理由：参数不合法', additionalContexts: [{ x: 1 }] }
  })
  ;(async () => {
    const exec = { agent, name: 'plan_next' }
    await postExec(ctx, exec, errResult('E'))
    const d = await postExec(ctx, exec, errResult('E'))
    eq(d.kind, 'block', '仍然是 block')
    ok(/内层理由/.test(d.feedback) && /loop-guard 熔断/.test(d.feedback), '两段理由都在')
    ok(Array.isArray(d.additionalContexts) && d.additionalContexts.length === 1, '内层上下文没丢')
  })()
})

console.log('\n== 11. 无 agent 的调用直接放过 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 1 })
  ;(async () => {
    for (let i = 0; i < 5; i += 1) {
      const d = await postExec(ctx, { name: 'x' }, errResult('E'))
      eq(d.kind, 'accept', `第 ${i + 1} 次裸调用不拦`)
    }
  })()
})

console.log('\n== 12. 非法配置回落到默认值 ==')
quiet(() => {
  const ctx = makeCtx({ maxSameError: 0, maxSteps: 1, signatureChars: 3 })
  ;(async () => {
    const exec = { agent: {}, name: 'plan_next' }
    let blocked = false
    for (let i = 0; i < DEFAULTS.maxSameError; i += 1) {
      const d = await postExec(ctx, exec, errResult('E'))
      if (d.kind === 'block') { blocked = true; break }
    }
    ok(blocked, `配置非法 → 用默认 ${DEFAULTS.maxSameError} 次熔断`)
  })()
})

setTimeout(() => {
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  if (fail > 0) process.exitCode = 1
}, 300)
