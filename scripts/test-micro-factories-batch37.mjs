// 微型搬运工厂批量直测（第 37 批）：islands-peel-1 / self-project / intelligent 场所判据收口 venueOf。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { SessionIntelligence } from '../src/intelligent/intelligent-session-manager.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) getMaxContextSize：群 100k / 私聊 80k / 未知默认 90k
{
  const eng = new SessionIntelligence();
  assert.equal(eng.getMaxContextSize('group:<group-id>'), 100000, '群聊 100k');
  assert.equal(eng.getMaxContextSize('private:<qq-id>'), 80000, '私聊 80k');
  assert.equal(eng.getMaxContextSize('home:workbench'), 90000, '未知场所默认 90k');
  ok('SessionIntelligence.getMaxContextSize：群/私/默认三档');
}

// 2) 两处私有标签函数判据收口 venueOf（函数不导出，用源码锚点断言）
{
  const peel = read('src/bridge-islands-peel-1.js');
  assert.match(peel, /venueOf\(key\)\.isGroup/, 'islands-peel-1 labelOf 走 venueOf');
  const self = read('src/self/self-project.js');
  assert.match(self, /const v = venueOf\(s\)/, 'self-project placeLabel 走 venueOf');
  ok('labelOf / placeLabel 场所判据收口 venueOf');
}

console.log(`\n${n} 条全绿`);
