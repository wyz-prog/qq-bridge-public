#!/usr/bin/env node
// 新模块脚手架：一个命令生成"天生合规"的模块骨架。
//
// 存在的理由：module-gate 会在你写完之后说"不行"，但不会在你动手前告诉你怎么写。
// 冷启动时最容易卡的地方也正是这里——文件该放哪、工厂函数长什么样、测试怎么挂、
// 依赖怎么注入，每一条都要翻文档才写得对。把它做成生成器，正确做法变成阻力最小的做法。
//
// 生成的骨架默认满足 module-gate 三条规则：
//   R1 不 import bridge.js（依赖全部从参数进来）
//   R2 起始就一行注释、一个工厂，不会长成巨石
//   R3 同时生成 scripts/test-<name>.mjs，测试锚点天然存在
//
// 用法：
//   npm run new -- order-archive           # 生成 src/order-archive.js + scripts/test-order-archive.mjs
//   npm run new -- order-archive --dry     # 只看会生成什么，不落盘
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const dry = argv.includes('--dry');
const raw = argv.find((a) => !a.startsWith('-'));

if (!raw) {
  console.error('用法：npm run new -- <模块名>   （小写连字符，如 order-archive）');
  process.exit(1);
}
// 名字只允许小写连字符：这样文件路径可预测，测试文件和模块名能一一对上，
// module-gate 的 R3 靠"测试里出现文件名"判断锚点，命名随意会让锚点失效。
const name = raw.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
if (!/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error(`非法模块名：${raw}（只能小写字母、数字、连字符，且字母开头）`);
  process.exit(1);
}

const camel = name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const srcRel = `src/${name}.js`;
const testRel = `scripts/test-${name}.mjs`;

for (const rel of [srcRel, testRel]) {
  if (fs.existsSync(path.join(ROOT, rel))) {
    console.error(`已存在：${rel}，换个名字或直接改那个文件（不要覆盖）`);
    process.exit(1);
  }
}

const srcBody = `// ${name}：一句话说清这个模块负责什么。
//
// 边界（写清楚不做什么，比写做什么更能防止它慢慢变成第二个 bridge.js）：
//   · 不碰网络 / 不碰 QQ 会话，这些由调用方注入
//   · 不 import ../bridge.js —— 主文件是汇，反向依赖会成环
//   · 单文件超过 800 行就该按域再切一次（module-gate 会拦）
//
// 依赖一律从参数进：create${camel[0].toUpperCase()}${camel.slice(1)}({ deps })，别在模块顶层 require 运行时对象，
// 那样测试就没法替换它——这也是"拆出来的模块能不能被测"的分水岭（见 ADR 0004）。
export function create${camel[0].toUpperCase()}${camel.slice(1)}(deps = {}) {
  const log = deps.log || (() => {});
  const now = deps.now || (() => Date.now());

  return {
    // 把 { deps } 摆出来是为了让调用方知道"这个模块依赖什么"，而不是让模块偷偷去 require。
    deps: Object.keys(deps),

    /** 主入口：先用一句话写清它什么时候被调用、返回什么。 */
    handle(input) {
      log('[${name}] handle', now());
      return { ok: true, input };
    },
  };
}
`;

const testBody = `// ${name} 的最小测试：只证明"能构造、主路径能跑、边界返回值稳定"。
// 不用追求覆盖率，先把锚点建起来——module-gate 的 R3 就认这个文件名。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { create${camel[0].toUpperCase()}${camel.slice(1)} } from '../${srcRel}';

test('${name}：能构造，deps 被记录', () => {
  const m = create${camel[0].toUpperCase()}${camel.slice(1)}({ log: () => {}, now: () => 123 });
  assert.deepEqual(m.deps.sort(), ['log', 'now']);
});

test('${name}：主路径返回 ok', () => {
  const m = create${camel[0].toUpperCase()}${camel.slice(1)}();
  assert.deepEqual(m.handle('ping'), { ok: true, input: 'ping' });
});
`;

if (dry) {
  console.log(`[new] --dry：会生成\n  ${srcRel}\n  ${testRel}`);
  process.exit(0);
}

fs.writeFileSync(path.join(ROOT, srcRel), srcBody);
fs.writeFileSync(path.join(ROOT, testRel), testBody);

console.log(`[new] 已生成两个文件：
  ${srcRel}
  ${testRel}

接下来三件事（不做也不算错，但会漏掉对应的保护）：
  1. 跑测试：node ${testRel}
  2. 让新模块接受准入检查：node scripts/module-gate.mjs
     （有测试文件就满足 R1/R2/R3；如果它超过 800 行，说明该再切一次）
  3. 进覆盖率基线：node scripts/coverage-gate.mjs --update
     （不更新的话新文件不计入覆盖率棘轮，等于没人盯着它别烂）
  4. 归进功能地图：node scripts/feature-map.mjs --check
     （它会说这个新文件还没归到任何域。不归的话，下一个要找这块功能的人
      只能回去满目录 grep——你省下的那两分钟就转嫁给他了）
然后再跑一次 node scripts/verify.mjs --committed 收口。`);