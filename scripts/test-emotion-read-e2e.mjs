// 端到端验证：从 src 全量里真实切取 buildEmotionReadLine，断言对方情绪确实注入 prompt 链路。
// 复制品测不出接线断裂，切真实源码（同 test-intimacy-tone-e2e 哲学）。
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readEmotion, buildEmotionReadLine as libLine } from '../src/emotion/emotion-read-lib.js';
import { listSourceFiles, cutFunction } from './lib/bridge-source.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 2026-12-16：接线断言改在「src 全量」上查——入队打标已随拆分搬到 src/social-media-domain.js
// （emotionRead: 与 peerEmotionState.observe / buildModulatedLine 都在那儿），只读 bridge.js 会假红。
// 2026-12-27：函数体切取也一并改到 src 全量（本体已搬进 src/bridge-build-emotion-read-line.js）。
const srcAll = listSourceFiles()
  .filter((p) => p.endsWith('.js'))
  .map((p) => fs.readFileSync(p, 'utf8'))
  .join('\n');

// 1) 入队打标接线存在
assert.ok(srcAll.includes('emotionRead:'), '入队消息应挂 emotionRead 字段');
// 2) prompt 拼装接线存在（emotionReadLine 在 base 里）
assert.ok(srcAll.includes('emotionReadLine + mindLine'), 'base 应把 emotionReadLine 拼进 prompt');
// 3) bootstrap 跳过
assert.ok(/const emotionReadLine = reason === 'bootstrap' \? ''/.test(srcAll), 'bootstrap 应跳过情绪注入');

// 切真实函数体
// 2026-12-27：函数本体已随拆分搬进 src/bridge-build-emotion-read-line.js，
// 老的「在 bridge.js 里按两空格缩进 indexOf、再找 '  // 心念注入' 收尾」直接锚点漂移。
// 改成在本体文件里按名字 + 花括号配对切（不进全量拼接里找，免得撞同名），并校验取到的是 (key, st) 那版
// （src/emotion/emotion-read-lib.js 里还有个同名的 (text) 版，不能取错）。
const EMOTION_READ_LINE_FILE = path.join(root, 'src/bridge-build-emotion-read-line.js');
let fnSrc = '';
try {
  fnSrc = cutFunction(fs.readFileSync(EMOTION_READ_LINE_FILE, 'utf8'), 'buildEmotionReadLine');
} catch (e) {
  console.error('读不到本体文件 ' + EMOTION_READ_LINE_FILE + '：' + e.message);
  process.exit(1);
}
// 只在本体文件里切，不去全量里按名字碰运气；签名再校验一次（src/emotion/emotion-read-lib.js 里还有个同名 (text) 版）
if (!fnSrc || !/function buildEmotionReadLine\s*\(key,\s*st\)/.test(fnSrc)) {
  console.error('切取 buildEmotionReadLine 失败，锚点漂移（应在 src/bridge-build-emotion-read-line.js 的 key, st 版）');
  process.exit(1);
}

function run(key, msgs) {
  const ctx = vm.createContext({
    social: { recentMessages: { get: () => [] } },
    readEmotion,
    buildLocalEmotionReadLine: libLine,
    ROAST_TARGET_WORDS: ['小吉', '大肥鱼', '鲸鱼'],
    ROAST_TARGET_RE: /小吉|大肥鱼/,
    log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionReadLine("' + key + '", { recentMessages: ' + JSON.stringify(msgs) + ' });', ctx);
  return ctx.__line;
}

let passed = 3;
function ok(cond, label) { assert.ok(cond, label); passed++; console.log('  ✓ ' + label); }

console.log('── 真实接线验证 ──');
const angry = run('private:10001', [{ plain: '气死我了', sender: '老大', isSelf: false }]);
ok(angry.includes('对方此刻情绪'), '私聊生气→注入结论行');
ok(angry.includes('生气'), '标签正确');

const calm = run('private:10001', [{ plain: '今天开会', sender: '老大', isSelf: false }]);
ok(calm === '', '平静→空串，零 token');

const sad = run('private:10001', [{ plain: '我好难过', sender: '老大', isSelf: false }]);
ok(sad.includes('低落'), '难过→低落标签');

const groupIdle = run('group:999', [{ plain: '气死我了', sender: '路人', isSelf: false, senderTag: '#1234' }]);
ok(groupIdle.startsWith('（群友闲聊'), '群里非冲她说的→加免责前缀');

// 优先用快照 emotionRead，不再重算
const fromSnapshot = run('private:10001', [{ plain: '今天开会', sender: '老大', isSelf: false, emotionRead: readEmotion('太好了') }]);
ok(fromSnapshot.includes('开心'), '有 emotionRead 快照时优先用快照，不重算原文');

console.log('── 02:30 升级：调制行 + 余温行 ──');
// 快照带 modulatedLine → 优先用它（而不是 read.summary）
const modulated = run('private:10001', [{
  plain: '气死我了', sender: '老大', isSelf: false,
  emotionRead: { ...readEmotion('气死我了'), modulatedLine: '调制结论：自己人真伤到，不必记一辈子。', residualLine: '' },
}]);
ok(modulated.includes('调制结论'), '有 modulatedLine 时优先注入调制行');
ok(!modulated.includes('强度 8/9'), '调制行替代原 summary，不重复原强度描述');
// 余温行拼接（本句情绪≠余温情绪时）
const residual = run('private:10001', [{
  plain: '我好难过', sender: '老大', isSelf: false,
  emotionRead: { ...readEmotion('我好难过'), modulatedLine: '本句结论。', residualLine: '\n对方情绪余温：还在气头上（尚存 6/9）' },
}]);
ok(residual.includes('本句结论') && residual.includes('余温'), '余温行拼在主结论后');
// 接线存在性：入队处有 observe / modulate / residualLine
ok(srcAll.includes('peerEmotionState.observe('), '入队处接了余温 observe');
ok(srcAll.includes('buildModulatedLine(read,'), '入队处接了调制');

console.log(`\n✓ 对方情绪端到端注入验证：全部通过（${passed} 项）`);
