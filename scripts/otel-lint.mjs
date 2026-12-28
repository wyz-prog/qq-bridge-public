#!/usr/bin/env node
/**
 * otel-lint.mjs — 迷你 Weaver：检查事件流里的 `[otel]` span 能不能算"标准 span"（2026-12-12，N21）
 *
 * 社区里校验语义约定的是 OTel Weaver（按 semconv 模型生成校验器）；我们没接后端，
 * 所以只做 Weaver 最要紧的三件事，判据全在 otel-span.mjs 的 lintSpans：
 *   ① 必填属性：trace_id/span_id 形状、gen_ai.operation.name、按类型要的 gen_ai.tool.name / agent.name / request.model
 *   ② 命名规范：小写 + 点/下划线，kind / status 必须在枚举内
 *   ③ 父子闭合：parent_span_id 必须能落到同一 trace 的 span 上，不许自指、不许成环、不许重复
 *
 * 用法：
 *   node scripts/otel-lint.mjs                 # 读 COORD_EVENTS / ~/.workbuddy/coord/events.log
 *   node scripts/otel-lint.mjs --file x.log    # 读指定文件（测试用）
 *   node scripts/otel-lint.mjs --json
 * 退出码：0 无违规（或还没有 span）／1 有违规
 */
import os from 'node:os';
import path from 'node:path';
import { collectSpans, lintSpans } from './otel-span.mjs';

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const file = argOf('--file', process.env.COORD_EVENTS || path.join(os.homedir(), '.workbuddy', 'coord', 'events.log'));
const { spans, bad } = collectSpans(file);
const violations = [...bad.map((l) => `无法解析的 span 行：${l}`), ...lintSpans(spans)];
const traces = new Set(spans.map((s) => s.traceId)).size;
const out = { file, spans: spans.length, traces, violations };

if (argv.includes('--json')) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(violations.length ? 1 : 0);
}

console.log(`otel-lint — ${file}`);
if (!spans.length) {
  console.log('  还没有 span（guard / release / trace handoff 会产出；或 --file 指向测试数据）');
  process.exit(0);
}
console.log(`  ${spans.length} 个 span / ${traces} 条 trace / ${violations.length} 处违规`);
for (const v of violations.slice(0, 20)) console.log(`    ✗ ${v}`);
if (violations.length > 20) console.log(`    …还有 ${violations.length - 20} 处`);
process.exit(violations.length ? 1 : 0);
