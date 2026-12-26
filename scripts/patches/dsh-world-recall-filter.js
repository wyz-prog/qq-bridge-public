// [recall-filter-patch 2026-12-16] 家会话里混进来的「注入块」和「测试消息」不再进入回忆。
//
// 事由：家会话 transcript 里 1995 条用户消息中有 1560 条是插件注入块（心情值 / MNEMON /
// system-reminder / 「这是我最近的聊天记录」/ 压缩摘要 …），另有 6 条是人工测试（能力测试、
// 边界测试、中转站测试、桥接自检）。它们被 history 的 loadRecentTurns 当成「老大说的话」
// 反复搬进「最近 N 轮」，于是同一批注入内容越滚越多。这个模块只做一件事：
// 判断一条用户消息该不该进回忆。
//
// 判定只看开头几个字，命中即跳过；真正的对话（包括测试之后老大说的别的话）照旧保留。
// 未来要临时屏蔽某类消息，不用改代码：在 worlds/default/recall-skip.json 里写一个字符串数组，
// 元素按「开头匹配」处理，文件不存在或解析失败都不影响主流程。

import { readFileSync } from 'node:fs'

const SYNTHETIC_PREFIXES = [
  '这是我们最近的聊天记录',
  '这是我最近的聊天记录',
  '以下是此前交流的摘要',
  '【我的心情值】',
  '【我的时间】',
  '【我写过的认识】',
  '【压缩前用过的工具】',
  '[MNEMON',
  'MNEMON',
  '<system-reminder',
  '[model changed',
  'Current runtime',
  'Time sampled',
  'Vision Router',
  'This is an automatically generated checkpoint',
  'CC Safety Net',
  'background job ',
]

// 唤醒/重试类的控制台词：运行时替她按的「继续」，不是老大说的话。
const CONTROL_EXACT = ['continue', '继续', '再试一下', '重试', '再试试', 'go on']

// 时间上下文注入会写成「现在是 2026-12-13 18:55 星期六」，年份往后会变，用正则兜。
const SYNTHETIC_PATTERNS = [/^现在是 20\d\d-/, /^【我的时间】/]

const TEST_PREFIXES = [
  '小吉，能力测试',
  '小吉，做四个边界测试',
  '测试一下',
  '（桥接系统消息',
]

const SKIP_FILE = process.env.DSH_RECALL_SKIP_FILE
  || 'D:/agent-data/.dsh/worlds/default/recall-skip.json'

let extraPrefixes
function extra() {
  if (extraPrefixes !== undefined) return extraPrefixes
  extraPrefixes = []
  try {
    const parsed = JSON.parse(readFileSync(SKIP_FILE, 'utf8'))
    if (Array.isArray(parsed)) extraPrefixes = parsed.filter((item) => typeof item === 'string' && item.length > 0)
  } catch { /* 没有配置文件就是没有额外规则 */ }
  return extraPrefixes
}

function head(text, limit = 40) {
  if (typeof text !== 'string') return ''
  return text.trimStart().slice(0, limit)
}

export function isSyntheticText(text) {
  if (typeof text !== 'string') return false
  const t = text.trimStart()
  if (!t) return true // 空白消息（工具回执/占位）没什么可回忆
  if (SYNTHETIC_PREFIXES.some((prefix) => t.startsWith(prefix))) return true
  if (SYNTHETIC_PATTERNS.some((pattern) => pattern.test(t))) return true
  return CONTROL_EXACT.includes(t.trim().toLowerCase())
}

export function isTestText(text) {
  const t = head(text)
  if (!t) return false
  return TEST_PREFIXES.some((prefix) => t.startsWith(prefix)) || extra().some((prefix) => t.startsWith(prefix))
}

/** true = 这条用户消息不参与回忆（注入块或测试消息）。 */
export function shouldSkipUserText(text) {
  return isSyntheticText(text) || isTestText(text)
}
