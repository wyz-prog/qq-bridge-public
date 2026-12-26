#!/usr/bin/env node
/**
 * config.json 自愈/修复工具（CLI 入口）
 * ------------------------------------------------------------------
 * 核心修复逻辑见 src/config-selfheal.mjs（单一来源：桥接运行时 loadConfig /
 * readConfigObject 也复用同一份），避免策略漂移。
 *
 * 背景（2026-11-03 实测踩坑）：config.json 曾被人工/文本级改动写坏成非法 JSON
 * （sessionTitles 块末尾多了一个尾随逗号 `},`），导致桥接热重载报
 * 「配置热重载失败」、进而所有会话 RPC 间歇性 Connection error。
 * 桥接代码写入路径（atomicWriteJson / JSON.stringify）是安全的，绝不会产出
 * 非法 JSON——只能事后自愈。
 *
 * 本工具做的事（只读 + 仅在确实损坏时才写，且写前必备份）：
 *   1. 读取 config.json，尝试 JSON.parse；
 *   2. 合法 → 报告「无需修复」，不改文件；
 *   3. 非法 → selfHealConfig 自动：备份损坏文件 → 尾随逗号剥离 → 从最近合法
 *      备份恢复 → 原子写回且重校验（详见 src/config-selfheal.mjs）；
 *   4. 全部失败 → 退出码 2，保留损坏备份供人工介入。
 *
 * 用法：node scripts/repair-config.mjs [--dry-run] [--force]
 *   REPAIR_TARGET 环境变量可指向临时副本，避免碰运行中的配置。
 *   --dry-run  只诊断，不写任何文件
 *   --force    即使当前合法也规范化重写（统一空白/缩进），一般不必要
 *
 * 退出码：0=健康或已修复；2=修复失败（需人工介入）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selfHealConfig } from '../src/config-selfheal.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 默认修真实 config.json；测试时可经 REPAIR_TARGET 指向临时副本，避免碰运行中的配置。
const CONFIG = process.env.REPAIR_TARGET
  ? path.resolve(process.env.REPAIR_TARGET)
  : path.join(ROOT, 'config.json');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const FORCE = args.has('--force');

function log(...a) { console.log(...a); }

try {
  if (!fs.existsSync(CONFIG)) {
    log('❌ config.json 不存在，无法处理');
    process.exit(2);
  }

  log('🔧 config.json 自检/修复（单一来源：src/config-selfheal.mjs）');
  log('   目标:', CONFIG);

  // 核心修复委托给单一来源模块（自带备份 + 尾随逗号剥离 + 备份恢复 + 原子写回 + 重校验）。
  const res = selfHealConfig(CONFIG, { logger: { log }, dryRun: DRY_RUN });

  if (res.error) {
    log('❌ 修复失败：' + res.error);
    process.exit(2);
  }

  if (res.healed) {
    log(`🎉 config.json 已修复（来源：${res.source}），桥接热重载会自动生效`);
    process.exit(0);
  }

  // 合法且未修复：仅 --force 时做等价规范化重写（统一空白/缩进，不改动语义）。
  if (FORCE) {
    const text = fs.readFileSync(CONFIG, 'utf8');
    const hadBom = text.charCodeAt(0) === 0xFEFF;
    const obj = JSON.parse(hadBom ? text.slice(1) : text);
    const out = JSON.stringify(obj, null, 2) + '\n';
    if (!DRY_RUN) fs.writeFileSync(CONFIG, (hadBom ? '﻿' : '') + out, 'utf8');
    log('ℹ️ --force：已规范化重写（内容等价，仅空白/缩进统一）');
  } else {
    log('✅ config.json 合法，无需修复（未改动文件）');
  }
  process.exit(0);
} catch (e) {
  log('❌ 工具异常:', e?.message ?? e);
  process.exit(2);
}
