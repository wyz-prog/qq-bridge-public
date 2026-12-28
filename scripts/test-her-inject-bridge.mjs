// her-inject-bridge 单测：搬家不能丢内容、标记不能漏进模型。
// 跑法：node scripts/test-her-inject-bridge.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  tag, extract, kindOf, migrate, renderFile, hasMarks, stripMarks, injectDir, mergeWrite, stash,
} from '../src/reply/her-inject-bridge.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hi-'));

// 1) 套标记 → 抠出来：内容不丢、正文里没有块、没有残留标记
{
  const p = '【时间】现在 02:30\n\n' + tag('ourMemory', '【我们之间的事】白饭\n四扇门') + '\n\n【表情】随便\n';
  const { rest, blocks } = extract(p);
  ok(blocks.ourMemory === '【我们之间的事】白饭\n四扇门', '块被完整抠出', JSON.stringify(blocks));
  ok(!rest.includes('白饭'), '正文里没有块内容');
  ok(rest.includes('【时间】现在 02:30'), '其他段落原样留着');
  ok(!/⟦\/?HI:/.test(rest), '正文没有残留标记');
}

// 2) 半个标记：整段不动（少省一次好过丢规矩）
{
  const broken = '⟦HI:ourMemory⟧没闭合的块';
  const { rest, blocks } = extract(broken);
  ok(Object.keys(blocks).length === 0, '不配对标记不搬');
  ok(rest === broken, '不配对时正文原样', rest);
}

// 3) 白名单外的块：脱标记、内容留在原位
{
  const p = 'A\n' + tag('ourMemory', '要搬的') + '\n⟦HI:somethingElse⟧别搬我⟦/HI⟧\nB';
  const { rest, blocks } = extract(p);
  ok(!blocks.somethingElse && rest.includes('别搬我'), '白名单外留在原位');
  ok(!rest.includes('⟦'), '标记被剥掉');
}

// 4) 开关关着：块还在正文（等于零行为变更），只是标记不见
{
  const dir = tmp();
  const p = '头\n\n' + tag('constitution', '【宪法】不偷不抢') + '\n\n尾';
  const r = migrate('private:10001', p, { enabled: false, dir, log: () => {} });
  ok(r.text.includes('不偷不抢'), '关闭态正文里仍有块');
  ok(!r.text.includes('⟦'), '关闭态没有标记');
  // 2026-12-25 改：原来断言「关闭态也写文件（供 section 预热）」，与模块自己的注释
  // 「开关关着只剥标记、零行为变更」矛盾——关着还写文件，插件就会读到这些块，回滚开关回不到旧行为
  // （审查 0fff7eb 发现①）。现在断言：关着就完全不碰文件系统。
  ok(!fs.existsSync(path.join(dir, 'private.md')), '关闭态不写文件（开关关着零行为变更）');
}

// 5) 开关打开：正文换指针，块进文件
{
  const dir = tmp();
  const p = '头\n\n' + tag('ourMemory', '【我们之间的事】白饭') + '\n\n' + tag('sticker', '【顺手补张表情】补一张') + '\n\n尾';
  const r = migrate('group:20002', p, { enabled: true, dir, log: () => {} });
  ok(r.text.includes('常驻条款已在系统提示里'), '打开态正文有指针');
  ok(!r.text.includes('白饭'), '打开态正文没有块内容');
  ok(r.text.includes('尾'), '打开态保留其他内容');
  const f = fs.readFileSync(path.join(dir, 'group.md'), 'utf8');
  ok(f.includes('## 我们之间的事') && f.includes('白饭'), '文件里有我们之间的事');
  ok(f.includes('## 表情与画面') && f.includes('补一张'), '文件里有表情块');
}

// 6) 合并写：这次只给一块，上次那块不能被冲掉
{
  const dir = tmp();
  migrate('private:10001', 'x\n' + tag('ourMemory', '第一块'), { enabled: true, dir, log: () => {} });
  migrate('private:10001', 'x\n' + tag('sticker', '第二块'), { enabled: true, dir, log: () => {} });
  const f = fs.readFileSync(path.join(dir, 'private.md'), 'utf8');
  ok(f.includes('第一块') && f.includes('第二块'), '两次写入按块合并，旧块不丢');
}

// 7) kind 映射
{
  ok(kindOf('private:1') === 'private', 'private 键');
  ok(kindOf('group:2') === 'group', 'group 键');
  ok(kindOf('home') === 'home', '其他键归 home');
  ok(kindOf('not-a-key') === 'home', '认不出的场所键按 home 兜底（venueOf.other 映射）');
}

// 8) 渲染顺序稳定（宪法在最前，表情在最后）
{
  const t = renderFile({ constitution: 'C', ourMemory: 'O', sticker: 'S' });
  ok(t.indexOf('C') < t.indexOf('O') && t.indexOf('O') < t.indexOf('S'), '渲染顺序固定');
}

// 9) 空块不产生空小节
{
  const t = renderFile({ constitution: 'C', ourMemory: '' });
  ok(!t.includes('## 我们之间的事'), '空块不落地');
}

// 10) 工具函数直测：hasMarks / stripMarks / injectDir / mergeWrite
{
  ok(hasMarks(tag('ourMemory', '有块')) === true, 'hasMarks 认成对标记');
  ok(hasMarks('没有标记的正文') === false, 'hasMarks 对普通正文为假');
  const stripped = stripMarks(`A\n${tag('ourMemory', '块内容')}\nB`);
  ok(stripped.includes('块内容') && !stripped.includes('⟦'), 'stripMarks 只剥标记不丢内容');
  ok(/state[\\/]inject$/.test(injectDir()), 'injectDir 指向 state/inject', injectDir());
  const dir = tmp();
  const w = mergeWrite(dir, 'home', { constitution: '只给一块' });
  ok(w.names.length === 1 && fs.existsSync(w.file), 'mergeWrite 返回文件与块名');
  ok(fs.readFileSync(w.file, 'utf8').includes('只给一块'), 'mergeWrite 真的落盘');

  // 10b) 内嵌小标题不被回读拆分（0fff7eb）：块正文里的 `## ` 不是顶层标题，
  //      第二次 migrate 不带这块时，内嵌标题后的正文不能被当未知节丢掉。
  const d2 = tmp();
  migrate('private:1', tag('ourMemory', 'line1\n## sub\nline2'), { enabled: true, dir: d2 });
  migrate('private:1', tag('chatDir', 'win'), { enabled: true, dir: d2 });
  const f2 = fs.readFileSync(path.join(d2, 'private.md'), 'utf8');
  ok(f2.includes('line1') && f2.includes('line2'), '内嵌小标题后的正文不丢段', f2);
  ok(f2.includes('## sub'), '内嵌小标题本身保留', f2);
}

// 11) B3 直写版 stash：开关关=原样；首次=写盘+指针；同内容=空；变了=再写盘但指针只发一次
{
  const dir = tmp();
  const before = process.env.HER_INJECT_DIR;
  process.env.HER_INJECT_DIR = dir;
  try {
    const on = { socialV2: { herInjectMigration: true } };
    const off = { socialV2: { herInjectMigration: false } };
    ok(stash('constitution', '底线一条', 'private:1', off) === '底线一条', 'stash 开关关着时原样返回');
    const first = stash('constitution', '底线一条', 'private:1', on);
    ok(first.includes('常驻条款已在系统提示里'), 'stash 首次搬走返回指针', first.slice(0, 20));
    const file = path.join(dir, 'private.md');
    ok(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('底线一条'), 'stash 真的落盘');
    ok(stash('constitution', '底线一条', 'private:1', on) === '', 'stash 同内容不再发一个字');
    ok(stash('constitution', '底线改过', 'private:1', on) === '', 'stash 指针一个 kind 只发一次');
    ok(fs.readFileSync(file, 'utf8').includes('底线改过'), 'stash 内容变了会重写文件');
    // 2026-12-25（审查建议 b30a586）：只断言"新内容在"是不够的 —— 实现若从覆盖变成追加，
    // 旧条款会永远留在常驻 section 里、越积越多，而上面那条照样绿。补一条反向断言。
    ok(!fs.readFileSync(file, 'utf8').includes('底线一条'), 'stash 重写是覆盖不是追加（旧内容不残留）');
    ok(stash('notInWhiteList', '别的块', 'private:1', on) === '别的块', 'stash 白名单外原样返回');
    ok(stash('constitution', '', 'private:1', on) === '', 'stash 空内容返回空');
    // 2026-12-25（审查 finding b30a5863 中危）：空内容必须清掉上一轮同名块，
    // 旧条款不能继续留在常驻 section 里被模型看到。
    ok(!fs.readFileSync(file, 'utf8').includes('底线改过'), 'stash 空内容清掉旧块');
    // 缓存键带 key：换会话后同一块不命中上一会话的缓存，真内容要重新写盘。
    stash('chatDir', '房间甲', 'private:1', on);
    stash('chatDir', '房间乙', 'private:2', on);
    ok(fs.readFileSync(file, 'utf8').includes('房间乙'), '换私聊会话后 chatDir 重新写盘不串缓存');
    // 2026-12-25（审查建议 ffcc421b）：上面只断言「乙的内容进了文件」，缓存键要是丢了会话 key，
    // 甲回头再说一次同样的话就会把文件写回甲的旧块（两次会话互相覆盖 = 串话），而上面那条照样绿。
    // 补第三步：甲再写一遍，命中自己的缓存槽应该什么都不做，文件必须还留着乙的。
    const again = stash('chatDir', '房间甲', 'private:1', on);
    const after = fs.readFileSync(file, 'utf8');
    ok(again === '', '甲会话重说同一段命中的是自己的缓存槽', JSON.stringify(again));
    ok(after.includes('房间乙') && !after.includes('房间甲'), '甲回头不会覆盖乙（缓存键真按会话隔离）', after.slice(0, 60));
  } finally {
    if (before === undefined) delete process.env.HER_INJECT_DIR; else process.env.HER_INJECT_DIR = before;
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
