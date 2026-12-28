#!/usr/bin/env node
// OTel span 判据测试（2026-12-12，N21）
// 为什么要有：span 的"标准"不能靠肉眼看着像——必须能机械判红。测六件事：
//   ① emitSpan 产出 32 位 trace_id / 16 位 span_id，且 trace_id 能从 legacy id 复算
//   ② 合法父子 span 通过 otel-lint（exit 0）
//   ③ 缺必填属性（execute_tool 少了 gen_ai.tool.name）判红
//   ④ 命名不合规（大写）判红
//   ⑤ 父 span 不存在判红
//   ⑥ 父子成环判红；trace_id 长度不对判红
// 环境无关：COORD_EVENTS 指向临时文件，不写仓库、不污染真实事件流。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'otel-span-'));
const EV = path.join(tmp, 'events.log');
const LINT = path.join(ROOT, 'scripts', 'otel-lint.mjs');
let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

// otel-span 在模块加载时读取 COORD_EVENTS，所以先设环境变量再动态 import。
process.env.COORD_EVENTS = EV;
process.env.TRACE_ID = 't-20261212-otel01';
const mod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'otel-span.mjs')).href);

function lint(file) {
  const r = spawnSync(process.execPath, [LINT, '--file', file, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, COORD_EVENTS: file },
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** 手写一行 span（构造违规样本用），字段与 otel-span 的序列化格式一致。 */
function spanLine(o = {}) {
  const attrs = Object.entries(o.attrs || {}).map(([k, v]) => `${k}=${v}`).join(';') || '-';
  return `2026-12-12 21:00 | test | [otel] trace_id=${o.traceId || 'a'.repeat(32)} span_id=${o.spanId || 'b'.repeat(16)} parent_span_id=${o.parent || '-'} name=${o.name} kind=${o.kind || 'INTERNAL'} status=${o.status || 'ok'} attrs=${attrs}`;
}
const TOOL_ATTRS = { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'task-lease' };

console.log('\n【OTel span 判据】');

// ① 产出形状 + trace_id 可复算
fs.writeFileSync(EV, '');
const parent = mod.parseSpanLine(mod.emitSpan({
  name: 'invoke_agent:main', kind: 'INTERNAL',
  attrs: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'main' },
}));
ok('emitSpan 写出 32 位 trace_id / 16 位 span_id', /^[0-9a-f]{32}$/.test(parent.traceId) && /^[0-9a-f]{16}$/.test(parent.spanId), JSON.stringify(parent));
ok('trace_id 可从 legacy id 复算', parent.traceId === mod.otelTraceId('t-20261212-otel01'), parent.traceId);
const child = mod.parseSpanLine(mod.emitSpan({
  name: 'execute_tool:task-lease', kind: 'INTERNAL', parentSpanId: parent.spanId, attrs: TOOL_ATTRS,
}));
ok('子 span 带上 parent_span_id', child.parentSpanId === parent.spanId, child.parentSpanId);

// ② 合法样本 exit 0
const r2 = lint(EV);
ok('合法父子 span 通过（exit 0）', r2.code === 0 && /"spans": 2/.test(r2.out), r2.out.slice(0, 300));

// ②b CRLF 行尾：Windows 上别的工具写出的文件常带 \r，带 \r 时曾整行解析失败（本轮修掉）
const crlf = path.join(tmp, 'crlf.log');
fs.writeFileSync(crlf, `${spanLine({ name: 'execute_tool:crlf', attrs: TOOL_ATTRS })}\r\n`, 'utf8');
const r2b = lint(crlf);
ok('CRLF 行尾也能解析（exit 0）', r2b.code === 0 && /"spans": 1/.test(r2b.out), r2b.out.slice(0, 300));

// ③ 缺必填属性
const miss = path.join(tmp, 'missing-attr.log');
fs.writeFileSync(miss, `${spanLine({ name: 'execute_tool:task-lease', attrs: { 'gen_ai.operation.name': 'execute_tool' } })}\n`);
const r3 = lint(miss);
ok('缺 gen_ai.tool.name 判红（exit 1）', r3.code === 1 && /gen_ai\.tool\.name/.test(r3.out), r3.out.slice(0, 300));

// ④ 命名不合规
const badName = path.join(tmp, 'bad-name.log');
fs.writeFileSync(badName, `${spanLine({ name: 'Execute_Tool', attrs: TOOL_ATTRS })}\n`);
const r4 = lint(badName);
ok('大写命名判红（exit 1）', r4.code === 1 && /命名不合规/.test(r4.out), r4.out.slice(0, 300));

// ⑤ 父 span 不存在
const orphan = path.join(tmp, 'orphan.log');
fs.writeFileSync(orphan, `${spanLine({ name: 'execute_tool:task-lease', parent: 'c'.repeat(16), attrs: TOOL_ATTRS })}\n`);
const r5 = lint(orphan);
ok('父 span 不存在判红（exit 1）', r5.code === 1 && /父 span/.test(r5.out), r5.out.slice(0, 300));

// ⑥ 父子成环 + trace_id 形状
const cycle = path.join(tmp, 'cycle.log');
fs.writeFileSync(cycle, [
  spanLine({ spanId: '1'.repeat(16), parent: '2'.repeat(16), name: 'execute_tool:a', attrs: TOOL_ATTRS }),
  spanLine({ spanId: '2'.repeat(16), parent: '1'.repeat(16), name: 'execute_tool:b', attrs: TOOL_ATTRS }),
].join('\n') + '\n');
const r6 = lint(cycle);
ok('父子成环判红（exit 1）', r6.code === 1 && /成环/.test(r6.out), r6.out.slice(0, 300));
const shortTrace = path.join(tmp, 'short-trace.log');
fs.writeFileSync(shortTrace, `${spanLine({ traceId: 'a'.repeat(31), name: 'execute_tool:x', attrs: TOOL_ATTRS })}\n`);
const r7 = lint(shortTrace);
ok('trace_id 不是 32 位判红（exit 1）', r7.code === 1 && /trace_id/.test(r7.out), r7.out.slice(0, 300));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} OTel span ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
