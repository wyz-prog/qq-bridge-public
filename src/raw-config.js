// 原始 config.json 单一读取点（2026-12-10）
// 用途：给「被 verify / CLI / MCP 进程单独 import、拿不到 bridge 的 loadConfig 上下文」的模块，
// 提供统一的文件读取——BOM 处理、失败降级、可选 mtime 缓存，全部收口到这一处。
// 边界：这里读的是**原始 JSON 对象**（unprocessed），不是 bridge.js 加工后的 cfg。
//   需要规范化默认值/白名单的，仍走 bridge.js 的 loadConfig()。两者读同一份文件同一节点，不打架。
// 为什么做：改之前 6 个模块各自 readFileSync + 各自的 BOM 处理/失败降级，口径不一致——
//   mcp-host/mcp-snowluma 有 BOM 处理、self-test 没有（BOM 会 JSON.parse 失败）、
//   voice-asr 有自己的 mtime 缓存、其余没有。收口后统一行为，config 读取点 6 → 1。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(new URL('.', import.meta.url)));
export const CONFIG_PATH = path.join(ROOT, 'config.json');

// mtime 缓存：仅 cache:true 的调用点使用（voice-asr 这类热读场景）。
// key 用文件路径，支持多个文件各自缓存。
const _cache = new Map();

/**
 * 读原始 config.json（或指定文件）。
 * @param {string} file 文件路径，默认 config.json
 * @param {{cache?: boolean}} options cache=true 时按 mtime 复用
 * @returns {object|null} 解析后的对象；文件不存在/损坏返回 null（不抛）
 */
export function readRawConfig(file = CONFIG_PATH, options = {}) {
  try {
    const stat = fs.statSync(file);
    if (options.cache) {
      const hit = _cache.get(file);
      if (hit && hit.mtimeMs === stat.mtimeMs) return hit.value;
    }
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    const value = JSON.parse(text);
    if (options.cache) _cache.set(file, { mtimeMs: stat.mtimeMs, value });
    return value;
  } catch {
    // 解析失败时，缓存调用点保留上次好值；无缓存调用点降级 null
    if (options.cache && _cache.has(file)) return _cache.get(file).value;
    return null;
  }
}

/** 清空缓存（测试/配置重载用）。 */
export function clearRawConfigCache() { _cache.clear(); }
