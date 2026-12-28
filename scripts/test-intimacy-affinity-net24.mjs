// test-intimacy-affinity-net24.mjs
// 验证控制台「近24h净变化」汇总行：从 console.html 原样抠渲染代码 + mock DOM，
// 不重写逻辑。重点：只统计 24h 内、涨绿跌红；好感度表下区块 2026-11-27 已撤，不再渲染。
import fs from 'node:fs';

const HTML = fs.readFileSync('D:/qq-bridge/public/console.html', 'utf8');
const START = '  // 亲密度变化细节（2026-11-16）';
// 2026-11-19：控制台渲染段末尾新增了 renderEmotionV2() 调用与它的函数定义（情绪三批同步进来的），
// 旧收尾标记 '\n}\n\nrefresh(); refreshRoles()' 现在会切到新函数的结尾，
// 于是切出来的是「函数体里嵌着函数定义」→ new Function 编译直接 SyntaxError。
// 改成找渲染函数自己的收尾：START 之后第一处**单独一行**的 '}'（内层代码都带缩进，不会误匹配）。
const a = HTML.indexOf(START);
const rest = a >= 0 ? HTML.slice(a) : '';
const endMatch = /\n\}\s*\n/.exec(rest);
const b = endMatch ? a + endMatch.index : -1;
if (a < 0 || b < 0) { console.error('FAIL 提取渲染段失败 a=' + a + ' b=' + b); process.exit(1); }
const body = HTML.slice(a, b);

let pass = 0, fail = 0;
const check = (name, got, want) => {
  if (got === want) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + '\n  got : ' + got + '\n  want: ' + want); }
};
const has = (name, s, needle, want = true) => check(name, s.includes(needle), want);

function render(e) {
  const els = {
    'e-intimacy-detail': { innerHTML: '' },
    'e-affinity-detail': { innerHTML: '' },
  };
  const doc = {
    getElementById: (id) => els[id] || null,
    querySelector: (sel) => sel === '#e-affinity tbody' ? { innerHTML: '' } : null,
  };
  const esc = (s) => String(s).replace(/</g, '&lt;');
  const emoFmtTime = (t) => new Date(Number(t)).toISOString().slice(11, 16);
  // new Function 编译即语法校验；这段是 HTML 里的真代码，不是重写
  // renderEmotionV2 是 11-19 情绪三批引进的新依赖，这段渲染里会调它 —— 补一个空桩。
  new Function('e', 'document', 'esc', 'emoFmtTime', 'renderEmotionV2', body)(e, doc, esc, emoFmtTime, () => {});
  return { intimacy: els['e-intimacy-detail'].innerHTML, affinity: els['e-affinity-detail'].innerHTML };
}

const NOW = Date.now();
const H = 3600 * 1000;
const e = {
  intimacy: [
    { key: 'private:111', name: '甲', score: 70, target: 75 },
    { key: 'private:222', name: '乙', score: 50, target: 50 },
  ],
  intimacyHistory: [
    { at: NOW - 1 * H, key: 'private:111', name: '甲', from: 69.5, to: 70, d: 0.5, target: 75 },
    { at: NOW - 2 * H, key: 'private:111', name: '甲', from: 69.1, to: 69.5, d: 0.4, target: 75 },
    { at: NOW - 25 * H, key: 'private:111', name: '甲', from: 67, to: 69, d: 2.0, target: 75 }, // 超窗，排除
    { at: NOW - 3 * H, key: 'private:222', name: '乙', from: 50.3, to: 50, d: -0.3, target: 50 },
  ],
  affinity: [
    { sender: '丙', name: '丙', key: 'private:333', score: 55, target: 60, kindTotal: 1, attackTotal: 0 },
  ],
  affinityHistory: [
    { at: NOW - 1 * H, sender: '丙', key: 'private:333', type: 'target', cause: 'kind', from: 58, to: 60 },
    { at: NOW - 2 * H, sender: '丙', key: 'private:333', type: 'display', cause: 'settle', from: 53.5, to: 55 },
    { at: NOW - 26 * H, sender: '丙', key: 'private:333', type: 'display', cause: 'settle', from: 49, to: 52 }, // 超窗，排除
  ],
};

const out = render(e);

console.log('\n== 亲密度净变化 ==');
has('亲密度标题标注24h口径', out.intimacy, '近24h净变化=窗口内涨跌合计');
has('甲 24h净=+0.9（0.5+0.4）', out.intimacy, '+0.9');
has('甲不含25h前的+2.0（否则会是+2.9）', out.intimacy, '+2.9', false);
has('甲净变化绿色', out.intimacy, '24h净 <b style="color:var(--ok,#3ba55d)">+0.9</b>');
has('乙 24h净=-0.3', out.intimacy, '-0.3');
has('乙净变化红色', out.intimacy, '24h净 <b style="color:var(--bad,#e05a5a)">-0.3</b>');

console.log('\n== 好感度表下区块（11-27 撤 → 12-01 关系网重构按需恢复）==');
// 2026-12-01：11-27 老大拍板「表下那坨撤掉」，当天关系网重构又把**真数据**（判定依据 /
// 五轴现状 / 最近真账）恢复回来 —— 那部分不是重复表格，是有信息量的。本文件改成守两条更实的：
//   ① 表下不许重复渲染好感度表本体（表头/排名列）——那才是 11-27 要撤的东西；
//   ② 没有真账时整块不渲染（空环境里挂一段静态说明，看着就像「又塞回来了」）。
check('表下不重复渲染好感度表本体（无表头/排名列）', !/排名|好感度说明<\/th>|<thead/i.test(out.affinity), true);
check('有真账时只出卖明细（最近真账）', out.affinity.includes('最近真账'), true);

console.log('\n== 空流水不崩 ==');
const empty = render({ intimacy: [], intimacyHistory: [], affinity: [], affinityHistory: [] });
has('亲密空态仍渲染', empty.intimacy, '暂无涨跌记录');
check('好感空态也不渲染', empty.affinity, '');

console.log('\n结果: PASS ' + pass + ' / FAIL ' + fail);
process.exit(fail ? 1 : 0);
