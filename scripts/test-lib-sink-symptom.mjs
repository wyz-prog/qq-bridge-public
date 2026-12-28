#!/usr/bin/env node
/**
 * symptom 取词与 md frontmatter 的护栏测试（2026-12-03 新建）
 *
 * 守的是「症状词必须能被用户原话命中」这条判据：
 *   ① symptom 数组每条 ≤12 字（kb-case-lint 的 MAX_LEN）；
 *   ② 不含代码/数字碎片（config.json / R@8 / 94.8% 这类切出来只会污染召回）；
 *   ③ 不含我们的叙述句（「老大反馈」「举了具体例子」这类不是用户说的话）；
 *   ④ 引号里的用户原话必须被保留；
 *   ⑤ md frontmatter 能被 js-yaml 解析，且 symptom 是**数组**（不是字符串）。
 *
 * verify: node test-lib-sink-symptom.mjs
 */
import { createRequire } from 'node:module';
import { symptomPhrases, buildCaseMd, toCase } from './lib-sink-cases.mjs';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

let pass = 0, fail = 0;
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  PASS ' + msg); }
  else { fail++; console.log('  FAIL ' + msg + (extra ? ' — ' + extra : '')); }
};

const MAXLEN = 12;
const isCodeish = (s) => !/[\u4e00-\u9fa5]/.test(s) || (/[A-Za-z0-9]/.test(s) && /[\u4e00-\u9fa5][\w.%+-]*[\u4e00-\u9fa5]/.test(s));

console.log('\n## 取词：长度上限与碎片过滤');
{
  const f = symptomPhrases('用户说「私聊又发不出去了」，可库里搜不到标题为「发不出去」的案例。');
  ok(f.length > 0, '引号原话能取到词', JSON.stringify(f));
  ok(f.every((x) => x.length <= MAXLEN), '每条 ≤12 字', JSON.stringify(f));
  ok(f.includes('私聊又发不出去了'), '引号里的用户原话被保留', JSON.stringify(f));
  ok(f.includes('发不出去'), '第二个引号原话也被保留', JSON.stringify(f));
}
{
  const f = symptomPhrases('向量层补齐后 R@8 从 94.8% 涨到 97.4%，R@1 却从 88.3% 掉到 82.7%；');
  ok(!f.some(isCodeish), '代码/数字碎片不收进来', JSON.stringify(f));
}
{
  const f = symptomPhrases('config.json 手改后行为没变或变一半，谁也说不清「这次到底加载了没有」。');
  ok(!f.some((x) => x.includes('config.json')), '中英混排技术词不收进来', JSON.stringify(f));
  ok(f.includes('这次到底加载了没有'), '中文原话仍在', JSON.stringify(f));
}

console.log('\n## 取词：不要我们的叙述句');
{
  const f = symptomPhrases('老大反馈「她记忆逻辑不通」「说些莫名其妙的」，举了具体例子：小吉突然说「你出门了」');
  ok(f.includes('她记忆逻辑不通') && f.includes('说些莫名其妙的'), '两条原话都在', JSON.stringify(f));
  ok(!f.some((x) => /举了|具体例子|突然说/.test(x)), '叙述句残渣不收进来', JSON.stringify(f));
}

console.log('\n## 取词：无引号且过长时不造词（宁可退回整句）');
{
  const f = symptomPhrases('小吉还是有点分不清对话里的你我他');
  ok(f.length === 0, '无引号的整句不硬切（12 字以下才收）', JSON.stringify(f));
}

console.log('\n## md frontmatter 必须带 symptom 且是数组');
{
  const c = { symptom: ['记忆逻辑不通', '说些莫名其妙的'], root: '根因是一句中文。', fix: '修法是一句中文。', recurrence: '复发条件一句话。', title: '测试标题', date: '2026-12-03' };
  const md = buildCaseMd('20261203-test-case', c, 'kb', '测试项目');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  ok(!!m, 'md 有 frontmatter 块');
  let meta = null;
  try { meta = yaml.load(m[1]); } catch (e) { ok(false, 'frontmatter 能被 js-yaml 解析', e.message); }
  if (meta) {
    ok(Array.isArray(meta.symptom), 'symptom 是数组（不是字符串）', JSON.stringify(meta.symptom));
    ok(meta.symptom.length === 2 && meta.symptom[0] === '记忆逻辑不通', '数组内容与源一致', JSON.stringify(meta.symptom));
    ok(meta.id === '20261203-test-case' && meta.title === '测试标题', 'id/title 正确', JSON.stringify(meta));
  }
}

console.log('\n## toCase：写入库的 symptom 必须是短词数组');
{
  const entry = { title: '整套测试一起假红：多半是注入清单漏了新模块', date: '2026-12-03', raw: {
    '症状': '老大说「整套测试一起假红，多半是注入清单漏了新模块」',
    '根因': '注入清单漏了新模块，测试脚本仍按旧清单断言，所以一起变红。',
    '解法': '把新模块补进注入清单，并加一条断言校验清单与模块表一致。',
    '复发条件': '新增模块时忘了同步注入清单，测试就会假红。',
  } };
  const t = toCase(entry);
  ok(t.ok, '这条够格', t.reason);
  ok(Array.isArray(t.item.symptom) && t.item.symptom.length > 0, 'symptom 是数组', JSON.stringify(t.item && t.item.symptom));
  ok(t.item.symptom.every((x) => x.length <= MAXLEN), '每条 ≤12 字', JSON.stringify(t.item.symptom));
  ok(t.item.symptom.includes('整套测试一起假红'), '引号原话进了 symptom', JSON.stringify(t.item.symptom));
}

console.log('\n' + (fail ? '❌ 有失败' : '✅ 全绿'));
console.log('结果：' + pass + ' 通过，' + fail + ' 失败');
process.exit(fail ? 1 : 0);