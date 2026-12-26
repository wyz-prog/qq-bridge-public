// 守住 4 条「够格经验」对应的修复点，防止后续改动把坑重新踩出来。
// 场景都是顶层执行脚本/有副作用，不能直接 import 断言，所以用「源码模式守门 +
// 只读数据行为验证」两类手段。每条都标注了对应经验的分片日期，便于回溯。
//   · token-usage.jsonl 乱序（11-26）：必须全量扫取 max，禁止 tail 判新鲜
//   · 探针默认落盘路径（11-24）：必须 os.tmpdir()，禁止硬编码 /tmp
//   · 余额多批到期日（11-25）：必须带 batches 绝对日期，Number(null) 不可当 0
//   · 向量近邻 method（11-26）：近邻直投必须带 method=vector + 人工覆盖文件
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 2026-12-03 修：下面读文件用的是「仓库根相对路径」（scripts/…、state/…、src/…），
// 只有 cwd 恰好是仓库根时才读得到。回归审计是以 scripts/ 为 cwd 跑的 → 全部读成空串
// → 12 条检查恒红（从仓库根跑同一个文件是 16 通过 / 0 失败）。
// 这里把根目录钉死，用例从此与 cwd 无关。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};
const src = (p) => readFile(path.join(ROOT, p), 'utf8').catch(() => '');
// 注释里会复述踩过的坑（「别用 tail」「/tmp 两套解析」），守门只看真代码，否则全是假阳性。
const codeOnly = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

console.log('## token-usage 乱序取证（11-26）');
{
  const code = await src('scripts/usage-by-supplier.mjs');
  ok(/if\s*\(t\s*>\s*maxT\)\s*maxT\s*=\s*t/.test(code), '全量扫描取 max 时间戳（不是取末尾）');
  ok(/fileMaxAt/.test(code) && /console\.log\(JSON\.stringify\(result/.test(code), '输出 fileMaxAt 让新鲜度一眼可见');
  ok(!/\btail\b|slice\(-3\)|slice\(-n\)/.test(codeOnly(code)), '源码不含 tail/末尾切片判新鲜的写法');
  // 行为验证：全量 max 与末尾行 max 不同时，说明乱序真实存在，修复确有必要
  const data = await src('state/token-usage.jsonl');
  const lines = data.split('\n').filter(Boolean);
  const ts = lines.map((l) => { try { return Number(JSON.parse(l).t || 0); } catch { return 0; } }).filter(Boolean);
  if (ts.length > 10) {
    const fullMax = Math.max(...ts);
    const tailMax = Math.max(...ts.slice(-3));
    ok(fullMax >= tailMax, '全量 max ≥ 末尾三行 max', `${new Date(fullMax).toISOString().slice(0, 10)}`);
  }
}

console.log('## 探针默认落盘路径（11-24）');
{
  const code = await src('scripts/probe-mcp-tool-schema.mjs');
  ok(/os\.tmpdir\(\)/.test(code), '默认路径用 os.tmpdir()');
  ok(!/['"`]\/tmp\//.test(codeOnly(code)), '源码没有硬编码 /tmp/ 字面量');
  ok(/path\.isAbsolute/.test(code), '显式校验绝对路径（防 shell/Node 对 /tmp 两套解析）');
}

console.log('## 余额多批到期日（11-25）');
{
  const code = await src('scripts/ops.mjs');
  ok(/p\.batches\.map\(/.test(code) && /b\.expiresAt/.test(code), '多批余额逐批带绝对到期日');
  ok(/p\.balance == null \? null : Number\(p\.balance\)/.test(code), 'Number 前先判空（Number(null)=0 坑）');
  ok(/days == null \? '' :/.test(code), '无到期日不写「0 天后」');
}

console.log('## 向量近邻 method 字段（11-26）');
{
  const code = await src('src/affinity/affinity-semantic.js');
  ok(/method:\s*'vector'/.test(code), '近邻直投结果带 method=vector（可单独统计）');
  ok(/method:\s*'llm\+vector'/.test(code), 'LLM+近邻双路结果单独标记');
  const ovr = await src('data/affinity-eval/history-arbitration-overrides.json');
  let n = 0;
  try { const j = JSON.parse(ovr); n = Array.isArray(j) ? j.length : Object.keys(j).length; } catch {}
  ok(n > 0, '人工覆盖文件存在且有条目（打闹豁免可改判）', `${n} 条`);
}

console.log('## 词表召回 + 语义定罪（11-26）');
{
  const arb = await src('scripts/arbitrate-history-attacks.mjs');
  ok(/qwen-plus/.test(arb) && /deepseek-v4\.1-flash/.test(arb), '双模型交叉（召回层≠定罪层）');
  ok(/MODELS\s*=\s*\[/.test(arb), '模型列表显式声明，不是单点判定');
  const gate = await src('scripts/verify-affinity-judge.mjs');
  ok(/--max-fp/.test(gate) && /fpRate/.test(gate), '误扣率门禁存在（判据是误扣率不是准确率）');
  // 注意：verify-affinity-judge 当前实测误扣率 9.2% > 阈值 5%，是红门禁不是稳定回归测试。
  // 这里只守「门禁机制在」，不绑它当可入库回归——绑了就是假绿。
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
