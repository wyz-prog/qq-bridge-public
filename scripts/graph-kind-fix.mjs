#!/usr/bin/env node
// 修图里的"句子碎片当文件名"（2026-12-13，ADR-0052）
//
// 真库现状：955 个 file 实体里 311 个不是路径（"跨工作区租约""写入""pid 瞬时失效"）。
// 它们参与 1 跳扩展，等于给任何两篇案例都留了一条共享桥——查"改这个文件出过什么事"
// 时会串进无关案例。这里把它们降成 concept（不删信息、只是不再当桥）。
//
// 默认 dry-run；--apply 才写盘。graph-extract 收尾会自动跑，平时不用手动。
import fs from 'node:fs';
import path from 'node:path';
import { openGraph, isPathLikeName, demoteBadFileKinds } from '../src/experience/experience-graph.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DB = path.join(ROOT, 'state', 'graph.db');
const apply = process.argv.includes('--apply');

if (!fs.existsSync(DB)) { console.log('[graph-kind-fix] 没有 state/graph.db——SKIP'); process.exit(0); }
const db = openGraph(DB);

if (!apply) {
  const files = db.prepare("SELECT name FROM entity WHERE kind='file'").all();
  const bad = files.filter((r) => !isPathLikeName(r.name));
  console.log(`[graph-kind-fix] 扫描 file 类 ${files.length} 个 · 不像路径 ${bad.length} 个（dry-run，加 --apply 才降级）`);
  bad.slice(0, 8).forEach((r) => console.log(`  ✗ ${r.name.slice(0, 40)}`));
  process.exit(0);
}

const backup = `${DB}.bak-kindfix-${new Date().toISOString().slice(0, 10)}`;
fs.copyFileSync(DB, backup);
const r = demoteBadFileKinds(db);
console.log(`[graph-kind-fix] file 类 ${r.scanned} 个 · 降级 concept ${r.demoted} 个 · 备份 ${path.basename(backup)}`);
