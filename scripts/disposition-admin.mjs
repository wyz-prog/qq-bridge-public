// 性情沉淀层管理员工具（只读观测 + 幂等重置）。她侧无写入工具，这是唯一的人工干预口。
//
// 用法：
//   node scripts/disposition-admin.mjs show                 # 看四维当前值/偏离/证据/是否显形 + 注入句
//   node scripts/disposition-admin.mjs reset tenderness     # 重置某维到基线（可多个，空格分隔）
//   node scripts/disposition-admin.mjs reset                # 全部重置
//   node scripts/disposition-admin.mjs explain              # 看每一维的含义和事件映射

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveDispositionConfig, describeDisposition, resetDisposition, AXES
} from '../src/disposition-lib.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const STATE_DIR = path.join(ROOT, 'state');
const EXPLAIN = {
  tenderness: '撒娇服软意愿：comfort(被哄)↑；attack(被骂)↓',
  guard: '竖刺/嘴硬防御：attack/attack_dirty↑；comfort↓',
  trust: '肯信肯等：comfort↑；abandon_*(离别/不要你了)↓',
  playfulness: '贫嘴斗嘴兴致：comfort↑；attack↓（随人设底色慢移）'
};

const cmd = process.argv[2] || 'show';
// top-level await 需要 ESM；本仓库 type:module，直接用。
const fs = await import('node:fs');
let cfg;
try {
  cfg = resolveDispositionConfig(JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')));
} catch {
  cfg = resolveDispositionConfig({});
}

if (cmd === 'explain') {
  console.log('\n性情沉淀层 · 四维含义');
  for (const [k, v] of Object.entries(EXPLAIN)) console.log(`  ${k.padEnd(12)} ${v}`);
  console.log('\n机制：小步(0.03/次) + 重复递减 + 攒够 3 次证据才注入 + 封顶[0.08,0.92] + 60 天半衰期回归基线。');
  console.log('关停：config.json 顶层 "disposition.enabled": false，重启桥接生效。\n');
} else if (cmd === 'show') {
  const d = describeDisposition(STATE_DIR, cfg);
  console.log(`\n性情沉淀层（开关 ${cfg.enabled ? '开' : '关'}，证据门槛 ${cfg.minEvidence}，步长 ${cfg.step}）`);
  console.log(`更新于 ${d.updatedAt ? new Date(d.updatedAt).toISOString() : '从未'}`);
  console.table(Object.entries(d.axes).map(([k, a]) => ({
    维度: k,
    当前值: a.value,
    偏离基线: a.deviation > 0 ? `+${a.deviation}` : String(a.deviation),
    证据次数: a.evidence,
    显形: a.visible ? '是' : '否',
    含义高: AXES[k].high,
    含义低: AXES[k].low
  })));
  console.log('\n本轮注入句：');
  console.log(d.line ? d.line.trim() : '（空——证据没攒够，一个字都不占）');
  console.log('');
} else if (cmd === 'reset') {
  const keys = process.argv.slice(3);
  const r = resetDisposition(STATE_DIR, keys, { dcfg: cfg, note: `admin reset ${keys.join(',') || 'all'}` });
  if (!r.ok) { console.error('重置失败：' + r.error); process.exit(1); }
  console.log(`已重置：${r.reset.join(', ')}（回基线 0.5，留痕在 state/disposition-history.jsonl）`);
} else {
  console.error('未知命令。用 show / reset / explain。');
  process.exit(1);
}
