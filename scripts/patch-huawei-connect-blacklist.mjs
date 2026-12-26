#!/usr/bin/env node
// dsh-huawei-connect 模型黑名单补丁（幂等）
//
// 为什么有这个脚本：
//   ① 上游 bug（1.3.4，npm 最新版仍是）：loadModelBlacklist() 里 `readJson(...)` 是 async
//      却没 await，拿到的是 Promise，落盘的 model-blacklist.json **永远读不回来**，
//      只有代码里写死的 MODEL_BLACKLIST_SEED 生效。
//   ② 码道（CodeArts）2026-11-27 起不可用（积分用尽、账号已删），但插件仍会把 8 个
//      seed 模型注册进桌面模型选择器 —— 黑名单是唯一能过滤它们的机制（勾选清单空=全放）。
//   两个问题都落在 node_modules 里的插件包上，而 DSH/插件升级会整份覆盖它，
//   所以收成脚本：每次 DSH 重启前跑一遍（同 patch-dsh-world-qq.mjs 的做法）。
//
// 用法：
//   node scripts/patch-huawei-connect-blacklist.mjs          # 应用（就地改，改前备份）
//   node scripts/patch-huawei-connect-blacklist.mjs --dry    # 预演，不写
//
// 幂等：读取已改成同步 → 跳过；黑名单已覆盖 → 跳过；锚点对不上（上游改版）退出码 1。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const DSH_HOME = (process.env.DSH_HOME ?? '').trim() || path.join(os.homedir(), '.dsh')
const LIB = path.join(DSH_HOME, 'profiles', 'desktop', 'node_modules', 'dsh-huawei-connect', 'lib')
const INDEX = path.join(LIB, 'index.mjs')
const CODEARTS = path.join(LIB, 'codearts.mjs')
const BLACKLIST = path.join(DSH_HOME, '.huawei-connect', 'model-blacklist.json')
const dry = process.argv.includes('--dry')

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
let failed = 0
const ok = (message) => console.log('  ✓ ' + message)
const skip = (message) => console.log('  - ' + message)
const bad = (message) => {
  failed += 1
  console.log('  ✗ ' + message)
}

// ---------------------------------------------------------------- ① 读取 bug
const ANCHOR = 'const raw = readJson(modelBlacklistPath())'
const REPLACEMENT = [
  '// 2026-11-27 补丁：readJson 是 async，这里原本漏了 await → 落盘黑名单永远读不回来。',
  '  let raw',
  "  try { raw = JSON.parse(readFileSync(modelBlacklistPath(), 'utf8')) } catch { raw = undefined }",
].join('\n')

if (!fs.existsSync(INDEX)) {
  console.error('找不到插件入口：' + INDEX + '\n（dsh-huawei-connect 未安装？本次跳过）')
  process.exit(1)
}

let code = fs.readFileSync(INDEX, 'utf8')
if (code.includes('readFileSync(modelBlacklistPath()')) {
  skip('黑名单读取：已是同步读')
} else if (code.includes(ANCHOR)) {
  code = code.replace(ANCHOR, () => REPLACEMENT)
  if (!/import\s*\{[^}]*readFileSync[^}]*\}\s*from\s*'node:fs'/.test(code)) {
    code = "import { readFileSync } from 'node:fs'\n" + code
  }
  if (dry) {
    skip('黑名单读取：待修（dry-run 未写）')
  } else {
    fs.writeFileSync(INDEX + '.bak-' + stamp, fs.readFileSync(INDEX), 'utf8')
    fs.writeFileSync(INDEX, code, 'utf8')
    ok('黑名单读取：已改成同步读（原文件已备份 .bak-' + stamp + '）')
  }
} else {
  bad('黑名单读取：锚点对不上（上游改版），需人工看 ' + INDEX)
}

// ------------------------------------------------- ② 码道模型全量进黑名单
let seedIds = []
try {
  const source = fs.readFileSync(CODEARTS, 'utf8')
  const block = source.match(/CODEARTS_SEED_MODELS\s*=\s*\[([\s\S]*?)\n\]/)
  if (block !== null) {
    for (const match of block[1].matchAll(/id:\s*'([^']+)'/g)) seedIds.push(match[1])
  }
} catch {
  /* 下面统一报 */
}
if (seedIds.length === 0) {
  bad('码道 seed 清单：没读到（' + CODEARTS + '）')
} else {
  let document = { version: 1 }
  if (fs.existsSync(BLACKLIST)) {
    try {
      document = JSON.parse(fs.readFileSync(BLACKLIST, 'utf8'))
    } catch {
      bad('黑名单文件坏了，跳过：' + BLACKLIST)
      document = null
    }
  }
  if (document !== null) {
    // 只有显式声明了「码道停用」策略才自动补齐：否则脚本会在码道恢复后
    // 每次重启把用户删掉的黑名单条目又加回去（那就是新的负面副作用）。
    // 恢复码道：删 policy.codeartsOffSince 和 codearts 里那几个 id，再去插件卡片里重新登录。
    const policyOn = typeof document.policy?.codeartsOffSince === 'string' && document.policy.codeartsOffSince !== ''
    if (!policyOn) {
      skip('码道策略未声明（policy.codeartsOffSince 缺省）→ 不自动补齐，保留现有黑名单')
    } else {
      if (!Array.isArray(document.codearts)) document.codearts = []
      if (!Array.isArray(document.officeace)) document.officeace = []
      document.version = 1
      const before = document.codearts.length
      document.codearts = [...new Set([...document.codearts, ...seedIds])]
      if (document.codearts.length === before && fs.existsSync(BLACKLIST)) {
        skip('码道黑名单：已覆盖 ' + seedIds.length + ' 个 seed 模型')
      } else if (dry) {
        skip('码道黑名单：待写入 ' + seedIds.length + ' 个（dry-run 未写）')
      } else {
        fs.mkdirSync(path.dirname(BLACKLIST), { recursive: true })
        fs.writeFileSync(BLACKLIST, JSON.stringify(document, null, 2) + '\n', 'utf8')
        ok('码道黑名单：已覆盖 ' + seedIds.length + ' 个 seed 模型（' + BLACKLIST + '）')
      }
    }
  }
}

process.exit(failed === 0 ? 0 : 1)
