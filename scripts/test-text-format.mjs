// test-text-format —— 2026-12-24 peel-1 顶到 793/800 行，把「路径脱敏 / 幕后自述摘除 /
// 中文空格提醒」这一族搬到 src/text/text-format.js，peel-1 只 re-export。
// 这里钉住搬完后行为不变：函数还在、脱敏与摘除照旧、peel-1 的对外 API 不破。
// 注意：本文件是跨平台用例，别写死本机盘符路径（local-fact 闸会拦）；路径一律用 /home 这类
// 通用绝对路径当输入，判据只看「敏感片段有没有被替换成占位符」。
import path from 'node:path';
import * as textFormat from '../src/text/text-format.js';
import * as peel from '../src/bridge-islands-peel-1.js';

let pass = 0, fail = 0;
const out = [];
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  out.push(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` → 实际 ${JSON.stringify(got)} 期望 ${JSON.stringify(want)}`}`);
  if (ok) pass++; else fail++;
}

const {
  preprocessPaths,
  stripMetaNarrationLines,
  convertExampleSpacesToComma,
  findCjkSpaceWarning,
  normalizeLocalFilePath,
} = textFormat;

// ① 模块导出齐全（顺带确认 peel-1 的 re-export 没断）
for (const k of ['preprocessPaths', 'stripMetaNarrationLines', 'convertExampleSpacesToComma', 'findCjkSpaceWarning', 'normalizeLocalFilePath']) {
  check(`text-format 导出 ${k}`, typeof textFormat[k], 'function');
  check(`peel-1 仍 re-export ${k}`, typeof peel[k], 'function');
}

// ② 路径脱敏：散落的绝对路径变成占位符
check('散落路径被替换', preprocessPaths('图在 /home/u/a.png 里'), '图在 [本地文件] 里');
check('markdown 链接只留锚文本', preprocessPaths('看[这张图](/home/u/a.png)'), '看这张图');
check('普通文本不动', preprocessPaths('今天群里挺热闹'), '今天群里挺热闹');

// ③ 幕后自述摘除：纯自述整段清空，带人话的混合段保留人话
const mono = stripMetaNarrationLines('这窗口没新消息，潜水配置留着，等下回有人找我再抬头。');
check('纯幕后自述被清空', mono.text, '');
check('清空时标出 monoKind', typeof mono.monoKind, 'string');
const mixed = stripMetaNarrationLines('收尾完成。你们先聊，我明早再来。');
check('混合段保留人话', mixed.text.includes('明早'), true);

// ④ 中文空格转逗号（群里真人不会这么打）
check('中文之间空格转逗号', convertExampleSpacesToComma('你好 世界'), '你好，世界');
check('英数之间的空格不转', convertExampleSpacesToComma('npm run build'), 'npm run build');
check('标点旁的空格不转', convertExampleSpacesToComma('好的 / 行'), '好的 / 行');

// ⑤ 中文空格提醒（返回提示文案，没有就 null）
check('有中文空格给提醒', String(findCjkSpaceWarning(['你好 世界'])).includes('中文空格'), true);
check('没空格给 null', findCjkSpaceWarning(['你好，世界']), null);

// ⑥ 路径归一：file:// 前缀要还原成系统路径，相对路径要转绝对
const fromUrl = normalizeLocalFilePath('file:///home/u/a.txt');
check('file:// 前缀不再保留', /^file:/i.test(fromUrl), false);
check('file:// 还原后保留文件名', fromUrl.endsWith('a.txt'), true);
const rel = normalizeLocalFilePath('a.txt');
check('相对路径转绝对', path.isAbsolute(rel), true);
check('相对路径保留文件名', rel.endsWith('a.txt'), true);

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;
