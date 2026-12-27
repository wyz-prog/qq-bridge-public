// ADR-0068：同族判据第二档（处境/应对双键）的回归测试。
// 造一个临时库：11 条“嘴硬 → 调侃”的 observe + 3 条互不相同的杂项。
// 期望 label 口径下这 11 条聚成 1 族 → 合成 1 条 candidate，原件进归档（mergedObserve=11）；
// 杂项认不出双键、不成族（promoteFamilyKeyOf 返回 null），一条也不许被顺手合并。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promoteExperiences } from '../src/experience/experience-gc.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promo-label-'));
fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
const mk = (i, scene, action) => ({
  id: 'x' + i, scene, action, outcome: 'positive', layer: 'observe',
  createdAt: Date.now() - 3600_000, weight: 0.5, conf: 0.6, evidence: 'e' + i, when: 'w',
  source: { kind: 'self', trust: 0.9 }, origin: 'group'
});
const scenes = [
  '他嘴硬说记着路却没来时', '小黛嘴硬说不认账还嫌规矩多时', '对方嘴硬说不用帮忙时',
  '他嘴硬说锅皮实还接了活时', '对方嘴硬说早就不生气时', '他嘴硬说没等我时',
  '对方嘴硬说随便吃时', '她嘴硬说不在意排名时', '他嘴硬说不用提醒时',
  '对方嘴硬说已经吃过饭时', '他嘴硬说只是路过时'
];
const items = scenes.map((s, i) => mk(i, s, '用调侃回应对方的威胁，把账转化为凭证'));
items.push(mk(20, '对方发来一张风景图时', '用表情包确认收到'));
items.push(mk(21, '对方问今天吃了什么时', '照实回答'));
items.push(mk(22, '对方提到周末安排时', '记下来等回复'));
fs.writeFileSync(path.join(dir, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: Date.now(), items }));

const ecfg = { ...EXPERIENCE_DEFAULTS, layers: { ...EXPERIENCE_DEFAULTS.layers, promoteFamilyKey: 'label' } };
const r = promoteExperiences(dir, { ecfg });
const after = JSON.parse(fs.readFileSync(path.join(dir, 'experience', 'policy.json'), 'utf8'));
const cands = after.items.filter((i) => i.layer === 'candidate');

let fail = 0;
const chk = (name, cond, got) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + '  ' + got); if (!cond) fail++; };
chk('1 条 candidate', cands.length === 1, 'candidates=' + cands.length);
chk('候选吸收了 11 条原草稿', (cands[0]?.observeCount || 0) === 11, 'observeCount=' + (cands[0]?.observeCount || 0));
chk('mergedObserve=11', r.mergedObserve === 11, 'merged=' + r.mergedObserve);
chk('杂项一条没被合并', after.items.filter((i) => i.layer === 'observe').length === 3, 'observe=' + after.items.filter((i) => i.layer === 'observe').length);
chk('来源被继承', !!cands[0]?.origin && !!cands[0]?.source?.kind, 'origin=' + (cands[0]?.origin || '-'));
console.log(fail ? 'FAIL ' + fail : 'PASS');
process.exit(fail ? 1 : 0);
