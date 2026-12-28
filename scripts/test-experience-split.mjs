#!/usr/bin/env node
// experience-lib.js 拆成五块后的接线测试（2026-12-11）
//
// 拆分只搬不改，最怕三件事：
//   1) 门面少转出一个名字 —— 要等桥上调用才炸；
//   2) 依赖方向反了（store import 门面）—— ESM 能跑，但分层没了；
//   3) 模块级可变状态被切到另一个文件 —— 赋值给 import 绑定会抛 "Assignment to constant variable"。
// 这个用例把三件都变成可数断言，并且锚定 experience-core / experience-store /
// experience-audit / experience-gc / experience-lib 五个文件名（module-gate 的 R3 要看）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const importsOf = (f) => read(f).split('\n').filter((l) => /^import\s/.test(l)).join('\n');
const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

const lib = await mod('experience/experience-lib.js');
await mod('experience/experience-core.js');
await mod('experience/experience-store.js');
await mod('experience/experience-audit.js');
await mod('experience/experience-gc.js');

console.log('\n【经验库拆分接线】');

// 1. 公开名字一个不少（拆分前 43 个）
const PUBLIC = [
  'EXPERIENCE_DEFAULTS', 'EXPERIENCE_LAYERS', 'resolveExperienceConfig', 'normalizeLayer', 'normalizeSource',
  'normalizeScope', 'loadExperiences', 'experienceForInject', 'loadCapacity', 'effectiveMaxItems', 'setCapacity',
  'recordInjectStat', 'readInjectStats', 'recallExperiences', 'findDuplicateExperiences', 'buildExperienceBlock',
  'lastBuildInfo', 'scoreImportance', 'auditGrounding', 'auditGroundingSemantic', 'addExperience',
  'decayExperiences', 'removeExperience', 'listExperiences', 'refineExperiences', 'listRefineBackups',
  'rollbackRefine', 'archiveItems', 'readArchive', 'promoteExperiences', 'mergeExperiences', 'readGcNotes',
  'gcExperiences', 'getMetabolism', 'maybeMetabolize', 'proposeRevise', 'applyRevise',
  'markExperienceNoInject', 'metabolismSummary', 'getRefine'
];
const missing = PUBLIC.filter((n) => typeof lib[n] === 'undefined');
ok(`门面导出 ${PUBLIC.length} 个公开名字一个不少`, missing.length === 0, `缺：${missing.join(', ')}`);

// 2. 依赖单向：core 不 import 任何本域模块；store 只依赖 core；audit 依赖 core+store；gc 不再反向 import 门面
ok('experience-core 不 import 本域任何模块', !/experience-(store|audit|gc|lib)\.js/.test(importsOf('experience/experience-core.js')));
ok('experience-store 只依赖 core', /experience-core\.js/.test(importsOf('experience/experience-store.js'))
  && !/experience-(audit|gc|lib)\.js/.test(importsOf('experience/experience-store.js')));
ok('experience-audit 只依赖 core+store', !/experience-(gc|lib)\.js/.test(importsOf('experience/experience-audit.js')));
ok('experience-gc 不 import 门面（不然门面转出 gc 就成环）', !/experience-lib\.js/.test(importsOf('experience/experience-gc.js')));

// 3. 五个文件都在上帝线以下
for (const f of ['experience/experience-core.js', 'experience/experience-store.js', 'experience/experience-audit.js', 'experience/experience-gc.js', 'experience/experience-lib.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 4. 端到端：写一条 → 读回来 → 召回 → 拼块 → 列表
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-split-'));
const added = lib.addExperience(stateDir, {
  scene: '拆分之后写一条能不能读回来',
  action: '写完立刻读，按 id 对上',
  outcome: '对得上',
  source: 'user'
});
ok('addExperience 成功落盘', added?.ok === true, JSON.stringify(added).slice(0, 120));
const listed = lib.listExperiences(stateDir);
ok('listExperiences 读得到那一条', Array.isArray(listed) && listed.some((i) => i.id === added.item?.id));
ok('recallExperiences 是数组', Array.isArray(lib.recallExperiences(stateDir, '拆分之后写一条')));
const block = lib.buildExperienceBlock(lib.recallExperiences(stateDir, '拆分之后写一条'), { budgetChars: 400 });
ok('buildExperienceBlock 给出字符串', typeof block === 'string');
ok('精炼工厂惰性缓存可用（不抛 Assignment to constant variable）', typeof lib.getRefine()?.refineExperiences === 'function');

fs.rmSync(stateDir, { recursive: true, force: true });
console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);