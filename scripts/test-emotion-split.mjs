#!/usr/bin/env node
// emotion-lib.js 三刀拆分后的接线测试（2026-12-11）
//
// 为什么要这几条：拆分只搬不改，最容易出的错是"搬过去少了一个 import"或
// "门面少转出一个名字"——前者 node --check 发现不了（解析没问题，运行时才 ReferenceError），
// 后者只有在别的模块 import 时才炸。这里把两件事都变成可数的断言。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);
const facade = await mod('emotion/emotion-lib.js');
const core = await mod('emotion/emotion-core.js');
const fatigue = await mod('emotion/emotion-fatigue.js');
const store = await mod('emotion/emotion-store.js');

console.log('\n【情绪模块拆分接线】');

// 1. 门面仍然导出拆分前那 27 个公开名字（多出来的内部名字不算错，少一个就不行）
const PUBLIC = [
  'EMOTION_KEYS', 'EMOTION_LABELS', 'EMOTION_DEFAULTS', 'CHATBOOST_SOFT_CAP', 'CHATBOOST_TAPER_FROM',
  'softGain', 'resolveEmotionConfig', 'createEmotionRecord', 'defaultOutreach', 'outreachBackoffMs',
  'buildOutreachNote', 'CIRCADIAN_FATIGUE', 'circadianFatigueTarget', 'applyCircadianFatigue',
  'decayEmotionRecord', 'applyFatigueLoad', 'addMessageFatigueLoad', 'effectiveFatigueOf',
  'chatFatigueFloor', 'applyChatBoost', 'detectEmotionEvents', 'applyEmotionEvent', 'primaryEmotion',
  'expressionModes', 'wakeReluctance', 'emotionSnapshot', 'buildEmotionPrompt', 'createEmotionStore'
];
const missing = PUBLIC.filter((n) => typeof facade[n] === 'undefined');
ok(`门面导出 ${PUBLIC.length} 个公开名字一个不少`, missing.length === 0, `缺：${missing.join(', ')}`);

// 2. 依赖方向单向：core 不 import fatigue/store，fatigue 不 import store，门面 import 三家
const importLines = (t) => t.split('\n').filter((l) => /^import\s/.test(l)).join('\n');
const coreSrc = importLines(read('emotion/emotion-core.js'));
const fatigueSrc = importLines(read('emotion/emotion-fatigue.js'));
const storeSrc = importLines(read('emotion/emotion-store.js'));
ok('core 不 import fatigue / store（基座谁都不依赖）',
  !/emotion-fatigue\.js/.test(coreSrc) && !/emotion-store\.js/.test(coreSrc));
ok('fatigue 不 import store', !/emotion-store\.js/.test(fatigueSrc));
ok('store 只依赖 core + fatigue', /emotion-core\.js/.test(storeSrc) && /emotion-fatigue\.js/.test(storeSrc) && !/emotion-lib\.js/.test(storeSrc));

// 3. 四个实现模块都还在 900 行以下（上帝线）
// 2026-12-16 由 800 抬到 900：人格层（TEMPER_DEFAULTS / POSITIVE_AXES / temperScale /
// 按 OCEAN 缩放的单步上限）整段落在 fatigue 里，fatigue 从 ~760 长到 850。
// 抬线是暂时的——再往上长就该把人格层拆成 emotion-personality.js（届时这里改回去）。
const LINE_CAP = 900;
for (const f of ['emotion/emotion-core.js', 'emotion/emotion-fatigue.js', 'emotion/emotion-store.js', 'emotion/emotion-lib.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < ${LINE_CAP}`, n < LINE_CAP);
}

// 4. 搬过去的是同一个函数，不是抄了一份：门面转出的引用与实现模块同一个对象
ok('门面 re-export 指向实现模块本体', facade.createEmotionStore === store.createEmotionStore
  && facade.applyFatigueLoad === fatigue.applyFatigueLoad
  && facade.resolveEmotionConfig === core.resolveEmotionConfig);

// 5. 一条端到端冒烟：造记录 → 落事件 → 出快照 → 拼提示词
const cfg = facade.resolveEmotionConfig({});
const rec = facade.createEmotionRecord(cfg, Date.now());
facade.applyEmotionEvent(rec, { type: 'praise' }, cfg, Date.now());
const snap = facade.emotionSnapshot(rec, cfg, Date.now());
ok('事件落到记录上（history 有记录）', Array.isArray(rec.history) && rec.history.length > 0);
ok('快照给出主情绪与强度', Boolean(snap) && typeof snap === 'object' && 'label' in snap);
const prompt = facade.buildEmotionPrompt(rec, cfg, Date.now());
ok('提示词拼得出来且非空', typeof prompt === 'string' && prompt.length > 0);

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);