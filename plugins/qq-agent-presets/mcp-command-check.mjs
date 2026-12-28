// mcp-command-check.mjs
//
// 2026-11-29：node 升级删掉旧版本目录后，四个 MCP 静默掉线三天没人发现。
// 2026-12-07：文件此前丢失（未进 git），按 cordis.patch.yml 里的注释重建。
//
// 启动后扫一遍 desktop profile 的 cordis.patch.yml：
//   - command: 的绝对路径；
//   - args: 列表里以盘符/UNC 开头的绝对路径。
// 只读检查，缺失就追加到 ~/.dsh/state/mcp-command-check.log；不弹窗、不改配置、不拉起进程。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'mcp-command-check'

const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const PATCH = path.join(HOME, 'profiles', 'desktop', 'cordis.patch.yml')
const LOG = path.join(HOME, 'state', 'mcp-command-check.log')
const MAX_LOG_BYTES = 512 * 1024

function stripValue(raw) {
  let value = String(raw).trim()
  if ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"'))) {
    value = value.slice(1, -1)
  }
  return value.trim()
}

function isAbsolutePath(value) {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value)
}

function hasPlaceholder(value) {
  return value.includes('{{') || value.includes('${') || value.includes('%') || value.startsWith('<')
}

function trimLog() {
  try {
    const size = fs.statSync(LOG).size
    if (size <= MAX_LOG_BYTES) return
    const text = fs.readFileSync(LOG, 'utf8')
    fs.writeFileSync(LOG, text.slice(-Math.floor(MAX_LOG_BYTES / 2)))
  } catch {
    // 首次运行没有日志，忽略
  }
}

export function apply() {
  try {
    const text = fs.readFileSync(PATCH, 'utf8')
    const missing = []
    let checked = 0

    const check = (value) => {
      if (!value || !isAbsolutePath(value) || hasPlaceholder(value)) return
      checked += 1
      if (!fs.existsSync(value)) missing.push(value)
    }

    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || line.startsWith('#')) continue

      const command = /^command:\s*(.+)$/.exec(line)
      if (command) {
        check(stripValue(command[1]))
        continue
      }

      // args 列表项：只认绝对路径，普通参数（--foo、stdio 等）跳过
      const item = /^-\s+(.+)$/.exec(line)
      if (item) check(stripValue(item[1]))
    }

    trimLog()
    fs.mkdirSync(path.dirname(LOG), { recursive: true })
    const stamp = new Date().toISOString()
    if (missing.length === 0) {
      fs.appendFileSync(LOG, `[${stamp}] OK 检查 ${checked} 个绝对路径，全部存在\n`)
    } else {
      fs.appendFileSync(LOG, `[${stamp}] 缺失 ${missing.length} 个（共检查 ${checked} 个）：\n`)
      for (const value of missing) fs.appendFileSync(LOG, `  - ${value}\n`)
    }
  } catch {
    // 检查本身失败不阻断 DSH 启动
  }
}
