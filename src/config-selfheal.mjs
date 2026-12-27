// config.json 自愈模块 —— 单一来源
// ------------------------------------------------------------------
// 桥接运行时（src/bridge.js）与 CLI 工具（scripts/repair-config.mjs）共用本模块，
// 避免修复逻辑漂移。
//
// 背景（2026-11-03 实测）：config.json 曾被人工/文本级改坏（sessionTitles 块末尾
// 多一个尾随逗号 `},`），导致 JSON.parse 失败、热重载持续刷「配置热重载失败」、进而
// 所有会话 RPC 间歇性 Connection error。桥接代码侧写入路径（atomicWriteJson /
// JSON.stringify）是安全的、绝不会产出非法 JSON，但无法杜绝人工改坏——只能事后自愈。
//
// 修复策略（安全、可逆、优先最小改动）：
//   1. 合法 → 直接返回（no-op，开销仅为一次读 + parse）；
//   2. 非法 → 先备份损坏文件到 <file>.broken-<时间戳>；
//   3. 尝试「尾随逗号剥离」（最常见手工编辑错误，安全可逆）；
//   4. 仍失败 → 从最近的合法备份（<dir>/config.json.bak-* 或 config.json.bak）恢复；
//   5. 恢复/修复后再次解析校验，确认合法才写回；
//   6. 全部失败 → 返回 error（保留损坏备份，让上层 fail-fast / 热重载报错，绝不静默覆盖）。
//
// 仅动传入的 file 一个文件；写前必备份、写后必重校验、原样保留 BOM。

import fs from 'node:fs';
import path from 'node:path';

export const SELFHEAL_VERSION = '1.0.0';

function readRaw(f) {
  const buf = fs.readFileSync(f);
  // 记录是否带 BOM，写回时原样保留（避免静默改字节 / git 整文件重写）。
  const hadBom = buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
  return { text: hadBom ? buf.toString('utf8').slice(1) : buf.toString('utf8'), hadBom };
}

export function tryParse(t) {
  try { JSON.parse(t); return true; } catch { return false; }
}

export function stripTrailingCommas(t) {
  // 仅剥离 "}" / "]" 前的尾随逗号（可能夹跨行空白）；不动字符串内容。
  // 尾随逗号只可能出现在结构位置，安全。
  return t.replace(/,(\s*[\r\n])*\s*([}\]])/g, '$1$2');
}

function findLatestValidBackup(dir) {
  let best = null;
  let bestTime = -1;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (/^config\.json\.bak-/.test(name) || name === 'config.json.bak') {
        const fp = path.join(dir, name);
        try {
          if (tryParse(readRaw(fp).text)) {
            const m = fs.statSync(fp).mtimeMs;
            if (m > bestTime) { bestTime = m; best = fp; }
          }
        } catch {}
      }
    }
  } catch {}
  return best;
}

/**
 * 就地自愈 config.json。
 * @param {string} file 目标配置文件路径
 * @param {{ logger?: { log: (...a: any[]) => void }, dryRun?: boolean }} [opts]
 * @returns {{ healed: boolean, source: string, error?: string }}
 *   healed=false 且 error 存在 ⇒ 修复失败（已保留损坏备份，需人工介入）。
 */
export function selfHealConfig(file, opts = {}) {
  const logger = opts.logger ?? console;
  const log = (...a) => logger.log(...a);
  const dryRun = !!opts.dryRun;

  let raw;
  try {
    raw = readRaw(file);
  } catch (e) {
    return { healed: false, source: '', error: `读取失败：${e?.message ?? e}` };
  }

  if (tryParse(raw.text)) {
    return { healed: false, source: '合法' };
  }

  log('⚠️ config.json 解析失败，尝试自愈…');
  const dir = path.dirname(file);
  const brokenBak = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  if (!dryRun) {
    fs.writeFileSync(brokenBak, (raw.hadBom ? '﻿' : '') + raw.text, 'utf8');
    log('📦 已备份损坏文件:', path.basename(brokenBak));
  }

  let fixed = raw.text;
  let source = '';

  if (tryParse(stripTrailingCommas(raw.text))) {
    fixed = stripTrailingCommas(raw.text);
    source = '尾随逗号剥离';
  } else {
    // 从最近合法备份恢复
    const bak = findLatestValidBackup(dir);
    if (bak) {
      fixed = readRaw(bak).text;
      source = `备份恢复（${path.basename(bak)}）`;
    }
  }

  if (!tryParse(fixed)) {
    const msg = '修复后仍为非法 JSON，已保留损坏备份，请人工介入';
    if (!dryRun) log('❌ ' + msg);
    return { healed: false, source, error: msg };
  }

  if (dryRun) {
    log('🛑 --dry-run：仅诊断，不写文件');
    return { healed: true, source };
  }

  // 原子写回：先写唯一临时文件再 rename（避免并发 / 中断写坏，也避免固定临时名被占用）。
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    fs.writeFileSync(tmp, (raw.hadBom ? '﻿' : '') + fixed, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    return { healed: false, source, error: `写回失败：${e?.message ?? e}` };
  }

  log(`✨ config.json 自愈成功（来源：${source}）`);
  return { healed: true, source };
}

export default selfHealConfig;
