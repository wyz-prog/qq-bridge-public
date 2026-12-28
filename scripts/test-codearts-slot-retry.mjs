// 码道并发槽自动重试（2026-11-15）的回归用例
//
// 现场：DSH 桌面对话框换模型后发消息，直接报
//   {"error_code":"TM.00001041","error_msg":"并发会话数已达上限(3个)，请关闭部分会话后重试。"}
// 感觉像「某些模型不能用」。实因是码道账号硬限 3 个并发会话，停止生成也不减免、约 60s 才释放。
// 旧代码认不出这条报文 → 落进「其它错误→静默吞掉」分支：既不重试也不换档，用户那头就是一轮白丢。
//
// 钉住三件事：
//   ① 这条报文必须被 isCapacityErrorMsg 认成容量类（否则走不到自动重试通道）；
//   ② 第一次撞墙：不换档、不冷却、不隔离，只要求等 65s 重试同一档；
//   ③ 同一 key 5 分钟内连续两次撞墙：才按限流处理（短冷却 + 换档），不能无限原地等。
// 负向对照：普通 429 不带 waitMs，退避节奏维持原样（15s 起）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`) } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`) }
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'))
// 2026-12-01：线上私聊链已不含码道（现为 officeace/glm-5.3 > our-free-model > router >
// qoder > raccoon > teleagent > dumate），前提检查于是恒红。但这条用例断的是
// 「撞并发槽 → 等 65s → 连续两次才换档 → 短冷却」这套**机制**，跟「今天链上排第几」无关。
// 所以拿真实 config 做底，只在内存副本里把码道档补回链尾（不落盘、不动线上配置）；
// 「链上该有哪些档」归 verify-model-onboard 管，别让机制回归替配置口径背锅。
const priv = Array.isArray(cfg?.dsh?.privateChain) ? cfg.dsh.privateChain : []
if (!priv.some((t) => t && t.provider === 'codearts')) {
  cfg.dsh.privateChain = [...priv, { provider: 'codearts', model: 'openpangu-2.0-pro' }]
}
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href)
const h = await bridgeHarness({ config: cfg })

const KEY = 'private:10001'
const CONC = '{"error_code":"TM.00001041","error_msg":"并发会话数已达上限(3个)，请关闭部分会话后重试。"}'
const CODEARTS_TIER = 'codearts/openpangu-2.0-pro'

const chain = h.resolveModelChain(KEY).map((t) => `${t.provider}/${t.model}`)
check('前提：码道档仍在私聊链上（链头已是 router/loomy-glm）', chain.includes(CODEARTS_TIER), chain.join(' > '))

// 2026-11-18：私聊链头已经不是码道档（11-16 21:35 起链头是 router/loomy-glm，
// 码道退到链中）。这条用例验的是「撞并发槽 → 等 65s → 换档 → 短冷却」这套机制，
// 跟链头是谁无关；把码道写死成链头只是当时的快照。失败按当前光标所在档归因，
// 所以断言对象取链头，码道档另作「仍在链上」的前置检查。
const TIER = chain[0];
const before = h.modelChainCursor.get(KEY) ?? 0
const r1 = h.handleModelFailure(KEY, CONC, null)
check('① 首次撞并发上限 → 不换档（同档重试）', r1.switched === null, JSON.stringify(r1))
check('② 首次撞并发上限 → 明确要求等 65s', r1.waitMs === 65_000, JSON.stringify(r1))
check('③ 首次不冷却该档（它没坏、额度也没耗尽）', !(Number(h.modelTierCooldown.get(TIER) || 0) > Date.now()), String(h.modelTierCooldown.get(TIER)))
check('④ 首次不隔离该档', !(Number(h.modelTierQuarantine.get(TIER) || 0) > Date.now()), String(h.modelTierQuarantine.get(TIER)))
check('⑤ 链光标没有前进', (h.modelChainCursor.get(KEY) ?? 0) === before, String(h.modelChainCursor.get(KEY)))

const r2 = h.handleModelFailure(KEY, CONC, null)
check('⑥ 连续两次撞墙 → 换档，不再原地等', Boolean(r2.switched), JSON.stringify(r2))
check('⑦ 第二次才给该档短冷却', Number(h.modelTierCooldown.get(TIER) || 0) > Date.now(), String(h.modelTierCooldown.get(TIER)))
check('⑧ 仍未把它按天隔离', !(Number(h.modelTierQuarantine.get(TIER) || 0) > Date.now()))

const other = h.handleModelFailure('private:10002', '429 too many requests', null)
check('⑨ 负向对照：普通 429 不带 waitMs（退避节奏不变）', other.waitMs === undefined, JSON.stringify(other))

// ⑩–⑬ 识别层 + 调度层：光有「决定等 65s」不够，得确认调度器真的把等待抬到 65s。
check('⑩ isCapacityErrorMsg 认这条报文（否则走不到重试通道）', h.isCapacityErrorMsg(CONC) === true)
check('⑪ isCapacityErrorMsg 不误伤普通文案', h.isCapacityErrorMsg('模型返回了空内容') === false, '误判会把正常错误当并发槽')
const secWithFloor = h.scheduleCapacityRetry('selftest:slot', 65_000)
check('⑫ 传入 waitMs=65000 → 实际等待 65s', secWithFloor === 65, String(secWithFloor))
const secPlain = h.scheduleCapacityRetry('selftest:plain', 0)
// 2026-12-14 起首退避从 15s 改成 3s（±15% 抖动），后续才 15s→30s 指数；这里断言的是
// 「不传下限时仍走普通首退避、没被 minDelayMs 抬走」，所以按带抖动的区间判，不锁死 15。
check('⑬ 不传下限 → 仍是原有首退避（3s±抖动，没被改坏）', secPlain >= 2 && secPlain <= 4, String(secPlain))

console.log(`\n码道并发槽重试用例：${pass} 通过 / ${fail} 失败`)
await h.close()
process.exit(fail === 0 ? 0 : 1)
