// 语音合成（qq_speak）的离线回归：只测纯函数，不联网、不 spawn python。
//
// 为什么单独一个文件：合成本身依赖微软在线接口，CI 里不可用；
// 但「文本怎么清洗成能念的话」「超长怎么截」「配置边界」这三件事是纯逻辑，
// 出错的代价很高（念出星号、断在半句、把 emoji 读成"表情"），必须能便宜地反复验。
//
// 用法：node scripts/test-tts-speak.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ttsConfig, toSpeechText, describeTts } from '../src/tts-edge.js';
import { readAllSrc } from './_src-all.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

console.log('## 文本清洗（念出来不能有 markdown 残渣）');
{
  // 2026-11-18 口径更新：src/tts-edge.js 于 2026-11-06 22:28 加了「句读修复」
  // （换行→句号、无标点长句补句读、结尾补句号、硬切时补句号收尾）。
  // 动机：TTS 需要句子边界才能收尾降调，旧实现把换行改成逗号，整段连成一口气。
  // 不变量没变的是「markdown 残渣必须清干净」；变的是句末/换行处现在会带句号。
  const cases = [
    ['**才不胖！**', '才不胖！', '去掉加粗记号'],
    ['~~假的~~真的', '假的真的。', '去掉删除线'],
    ['`code` 后面', 'code 后面。', '行内代码去反引号'],
    ['# 标题\n正文', '标题。正文。', '去掉井号、换行变句号'],
    ['看 https://a.com/x 这个', '看   这个。', 'URL 整个删掉'],
    ['![图](a.png)描述', '描述。', '图片删掉、保留描述'],
    ['[链接](https://a.com)文字', '链接文字。', '链接只留锚文本'],
    ['你好🐳世界', '你好世界。', 'emoji 删掉'],
    ['多行\n\n空行', '多行。空行。', '连续换行不产生连续句号']
  ];
  for (const [input, expect, name] of cases) {
    const got = toSpeechText(input, 200).text;
    ok(got === expect, name, got === expect ? `"${got}"` : `期望 "${expect}"，实际 "${got}"`);
  }
  // 代码块整段丢弃：念代码没有意义，还会把括号念成一长串
  const code = toSpeechText('前面的\n```js\nconst a = 1;\n```\n后面的', 200).text;
  ok(!code.includes('const'), '代码块整段丢弃', `"${code}"`);
  ok(code.includes('前面的') && code.includes('后面的'), '代码块前后的文字保留');
}

console.log('## 超长截断（本机无 ffprobe，字数就是唯一时长闸门）');
{
  const long = '这是一句很长的话，'.repeat(20); // 180 字
  const r = toSpeechText(long, 40);
  ok(r.truncated === true, '标记为已截断');
  ok(r.chars <= 40, '截断后不超上限', `${r.chars} 字`);
  ok(/[。！？，；]$/.test(r.text), '尽量停在句读处', `结尾 "…${r.text.slice(-6)}"`);
  ok(r.originalChars > r.chars, '保留原字数供模型自查', `${r.originalChars} -> ${r.chars}`);

  const short = toSpeechText('短句', 40);
  ok(short.truncated === false, '未超限不标记截断');

  // 极端：没有任何标点的长串，只能硬切，但不能切出空串
  const noPunct = toSpeechText('啊'.repeat(100), 30);
  // 硬切时补一个句号收尾（2026-11-06 句读修复），所以上限 30 会得到 31 字（含句号）。
  ok(noPunct.chars === 31 && noPunct.text.endsWith('。'), '无标点时硬切到上限并补句号收尾', `${noPunct.chars} 字`);
  ok(noPunct.text.length > 0, '硬切结果非空');
}

console.log('## 空内容与异常输入');
{
  ok(toSpeechText('', 80).text === '', '空字符串');
  ok(toSpeechText('   \n  ', 80).text === '', '纯空白');
  ok(toSpeechText('🐳🐳🐳', 80).text === '', '纯 emoji 清洗后为空（应报错而不是念"表情"）');
  ok(toSpeechText(null, 80).text === '', 'null 不崩');
  ok(toSpeechText(undefined, 80).text === '', 'undefined 不崩');
  ok(toSpeechText(12345, 80).text === '12345。', '数字转字符串（末尾补句号）');
}

console.log('## 配置边界');
{
  const d = ttsConfig({});
  ok(d.enabled === false, '默认关闭（必须显式开启）');
  ok(d.engine === 'edge-tts', '默认引擎');
  ok(d.maxChars === 80, '默认字数上限 80');
  ok(d.keepFiles === false, '默认不保留临时文件');

  ok(ttsConfig({ maxChars: 5 }).maxChars === 10, '字数下限夹到 10');
  ok(ttsConfig({ maxChars: 9999 }).maxChars === 300, '字数上限夹到 300');
  ok(ttsConfig({ maxChars: 'abc' }).maxChars === 80, '非法字数回落默认');
  ok(ttsConfig({ timeoutMs: 1 }).timeoutMs === 5000, '超时下限夹到 5s');
  ok(ttsConfig({ pythonPath: '' }).pythonPath === 'python', '空 pythonPath 回落 python');

  const desc = describeTts(ttsConfig({ enabled: true, voice: 'v', rate: '+10%' }));
  ok(desc.voice === 'v' && desc.rate === '+10%', 'describeTts 带出关键参数');
}

console.log('## 安全：报错信息不许泄露本机绝对路径');
{
  // 桥接把合成失败原因原样回给模型，而模型面对的是不可信群聊内容，
  // 一旦把 /home/user 念出来就等于本机路径泄露。
  const src = fs.readFileSync(path.join(ROOT, 'src', 'tts-edge.js'), 'utf8');
  ok(src.includes('scrub'), '存在路径清洗函数');
  ok(/\[A-Za-z\]:\[\\\\\/\]/.test(src), '清洗规则覆盖盘符路径');
  ok(src.includes('path.basename(pythonPath)'), 'python 错误只报文件名');
  ok(!/error:\s*`[^`]*\$\{run\.stderr\}`/.test(src), 'stderr 不直接拼进报错');
}

console.log('## 接线：路由与工具都已挂上');
{
  // 2026-12-16：语音发送路由已随 console 路由搬到 src/console-routes-*.js，
  // 只读 bridge.js 会漏掉 body.text / synthesized: 两处。接线核对扫全 src。
  const bridge = readAllSrc();
  ok(bridge.includes("from './tts-edge.js'"), 'bridge 引入合成模块');
  ok(bridge.includes('body.text'), '发送路由接受 text 参数');
  ok(bridge.includes('cleanupSynth'), '发送后清理临时文件');
  ok(bridge.includes('synthesized:'), '回执里带合成信息');

  // 2026-12-16：MCP 工具实现拆到 src/mcp-snowluma-tools-*.mjs，qq_speak 的 tts 开关判断
  // （cfg.socialV2.voice.tts.enabled === true）在 tools-memes-voice 里。读整个 mcp 家族。
  const mcp = fs.readdirSync(path.join(ROOT, 'src'))
    .filter((f) => /^mcp-snowluma.*\.(js|mjs)$/.test(f))
    .map((f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8'))
    .join('\n');
  ok(mcp.includes("'qq_speak'"), 'MCP 注册了 qq_speak');
  ok(/tts\?\.enabled === true/.test(mcp), 'qq_speak 受 tts 开关控制');

  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  ok(cfg.socialV2?.voice?.tts?.enabled === true, 'config 里 tts 已开启');
  ok(cfg.socialV2?.voice?.enabled === true, 'config 里 voice 已开启');
  ok(cfg.socialV2?.tools?.sendVoice === true, 'config 里 sendVoice 已开启');
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
