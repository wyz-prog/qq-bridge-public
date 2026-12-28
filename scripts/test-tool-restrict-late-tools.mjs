// 回归测试（2026-12-24 重写对齐现役视图驱动契约）：工具隐藏必须扛得住「晚注册」。
//
// 事故现场（2026-11-02 / 11-21）：preset apply 时部分工具还没注册（dsh-mnemon 等 loader
// 就绪后才挂、MCP 要等客户端握手），DSH 的 restrict 对未知名整批抛 unknown global tool，
// 旧实现只在 26 秒内重试几轮，之后不再回头看，于是永久漏藏。
//
// 现役实现（plugins/qq-agent-presets/qq-tool-restrict.mjs）契约：
//   - 有 registry view 时：遍历 `ctx.tools.view().restrictableNames`，白名单内的跳过，
//     其余逐个 restrict；订阅 `tools/change` 反复收敛之后才注册的全局工具。
//   - 无 view（旧宿主）：退回固定危险名单逐个 restrict，单名不存在抛错被 catch 跳过。
//   - 末尾装执行期 guard：不在白名单内的工具调用当场拒绝。
// 旧版的 `pendingHideNames` 纯函数、`agent/created` 作用域补藏、显式 `config.hide` 名单
// 已整批退役，本测试不再覆盖。
import { apply } from '../plugins/qq-agent-presets/qq-tool-restrict.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m) } else { fail++; console.log('  ✗', m) } }

// 危险名（会被 restrict）；白名单名（必须原样保留、不能被藏）。
const DANGEROUS = ['pwsh', 'dev_build_plugin', 'bash']
const SAFE = ['mcp__snowluma__qq_say', 'qq_say']

/**
 * 复刻 DSH 0.2.1 带 registry view 的 tools 服务：
 *   view().restrictableNames 返回当前可被收敛的全局名；
 *   register() 晚注册后触发 tools/change，由 apply 的订阅反复收敛。
 */
function makeViewHarness(initialNames) {
  const known = new Set(initialNames)
  const denied = new Set()
  const handlers = new Map()
  let guardFn = null
  const tools = {
    view: () => ({ restrictableNames: [...known] }),
    schemas: () => [...known].filter((n) => !denied.has(n)).map((name) => ({ name })),
    restrict: ({ deny }) => {
      const unknown = deny.filter((n) => !known.has(n))
      if (unknown.length > 0) throw new Error(`unknown global tool "${unknown[0]}"`)
      for (const n of deny) denied.add(n)
    },
    guard(fn) { guardFn = fn },
  }
  const ctx = {
    tools,
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, [])
      handlers.get(event).push(handler)
    },
  }
  return {
    ctx, tools, known, denied,
    guard: () => guardFn,
    register(names) {
      for (const n of names) known.add(n)
      for (const h of handlers.get('tools/change') ?? []) h()
    },
    namesVisible: () => tools.schemas().map((s) => s.name),
  }
}

// ── 场景 1：危险名晚于 apply 注册，tools/change 后必须全部收敛掉 ──────────────
console.log('\n[场景1] view 晚注册收敛：apply 时不在视图 → 注册后反复收敛')
{
  const h = makeViewHarness([...SAFE])
  apply(h.ctx)

  ok(h.denied.size === 0, `apply 时危险名尚未进视图，一个都没藏（实际 ${h.denied.size}）`)

  h.register([DANGEROUS[0], DANGEROUS[1]])
  await new Promise((r) => setImmediate(r))

  const missed = DANGEROUS.slice(0, 2).filter((n) => !h.denied.has(n))
  ok(missed.length === 0, `tools/change 后晚注册危险名全部藏掉（漏 ${missed.length}）`)
  for (const s of SAFE) {
    ok(!h.denied.has(s), `白名单名 ${s} 原样保留，没被藏`)
  }
  const stillVisible = h.namesVisible().filter((n) => DANGEROUS.includes(n))
  ok(stillVisible.length === 0, `schema 里不再出现危险名（仍见 ${stillVisible.join(',')}）`)
}

// ── 场景 2：注册之后又来一个新危险名，反复收敛不能只跑一轮 ───────────────────
console.log('\n[场景2] 二次晚注册：tools/change 再次触发收敛')
{
  const h = makeViewHarness([...SAFE, DANGEROUS[0]])
  apply(h.ctx)
  ok(h.denied.has(DANGEROUS[0]), 'apply 时已在视图的危险名当轮藏掉')

  h.register([DANGEROUS[1], DANGEROUS[2]])
  await new Promise((r) => setImmediate(r))

  for (const n of DANGEROUS) {
    ok(h.denied.has(n), `后注册的 ${n} 也被收敛掉`)
  }
}

// ── 场景 3：无 view 的旧宿主，固定名单逐个 catch 不把整批带崩 ───────────────
console.log('\n[场景3] 旧宿主无 view：未知名逐个跳过，apply 不崩，guard 装上')
{
  const batches = []
  const tools = {
    restrict({ deny }) {
      batches.push([...deny])
      // 模拟「宿主里没这个名字」抛 unknown，现役按名单逐个 catch 吞掉
      throw new Error('unknown global tool')
    },
    guard(fn) { this._guard = fn },
  }
  apply({ tools })
  const calls = batches.flat()
  ok(typeof tools._guard === 'function', '执行期 guard 仍然装上')
  // 断言口径（2026-12-24，审查建议 db7959f:110）：不能只看「试过几个」——一次批量调用
  // 也能让 length>0 成立，却漏掉名单里的名字（restrict 对未知名单是整批原子性的）。
  // 这里同时钉住两件事：名单里每个名字都真被试过；每笔只带一个名字（逐个 catch 才有意义）。
  const missed = DANGEROUS.filter((n) => !calls.includes(n))
  ok(missed.length === 0, `固定危险名单逐个都被尝试过（覆盖 ${new Set(calls).size} 个，漏 ${missed.join(',') || '无'}）`)
  const worst = batches.reduce((m, b) => Math.max(m, b.length), 0)
  ok(batches.length >= DANGEROUS.length && worst === 1, `每笔只 restrict 一个名字，没被批量调用掩盖（最大单次 ${worst}）`)
}

// ── 场景 4：执行期白名单兜底——危险名拒、白名单名放 ──────────────────────────
console.log('\n[场景4] guard 执行期白名单')
{
  const h = makeViewHarness([...SAFE, ...DANGEROUS])
  apply(h.ctx)
  const guard = h.guard()
  ok(typeof guard === 'function', 'guard 已注册')
  if (guard) {
    for (const n of DANGEROUS) {
      const verdict = guard({ name: n })
      ok(typeof verdict === 'string' && verdict.length > 0, `危险名 ${n} 执行期被拒绝`)
    }
    for (const n of SAFE) {
      ok(guard({ name: n }) === undefined, `白名单名 ${n} 执行期放行`)
    }
  }
}

// ── 场景 5：config.hide 点名的名字首次 sweep 时还没注册（preset 树先起、bundle 工具后挂）──
// 现场（2026-12-28 审查 3edcfd57）：candidateNames() 会把 hide 名单无条件塞进候选（那时宿主
// 还没注册），sweep() 先 restricted.add(name) 再 hideOne(name)。首次 restrict 抛 unknown →
// 只记 skipped，但名字已进 restricted，此后 tools/change 与四个定时重扫都在 restricted.has()
// 处 continue，该名字永不再试 → 高危工具永久留在 schema 里，只剩执行期 guard 兜底。
console.log('\n[场景5] hide 名单首次收不动：晚注册后必须重试')
{
  const LATE = 'cua_run_code'
  const h = makeViewHarness([...SAFE])
  apply(h.ctx, { hide: [LATE] })
  ok(!h.denied.has(LATE), 'apply 时该名还没注册，当轮收不动（预期）')

  h.register([LATE])
  await new Promise((r) => setImmediate(r))

  ok(h.denied.has(LATE), `晚注册后重试并藏掉（实际 ${h.denied.has(LATE) ? '已藏' : '仍漏'}）`)
}

console.log(`\n结果：pass=${pass} fail=${fail}`)
process.exit(fail ? 1 : 0)
