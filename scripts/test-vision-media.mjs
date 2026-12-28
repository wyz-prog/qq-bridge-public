// 视觉/图片链路自检脚本：
// 1. 校验「看图这条路」是通的：识图转文字（Agnes）或主模型本身多模态，至少有一条
// 2. 校验 safe-fetch 的 SSRF 防护（本机地址应被拒绝）
// 3. 若桥接运行中，校验 /api/images/message 端点可用（用二代 agent token）
// 运行：node scripts/test-vision-media.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeFetchBuffer } from '../src/safe-fetch.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readJson(file) {
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return JSON.parse(text);
}

const config = readJson(path.join(ROOT, 'config.json'));
let passed = 0;
let failed = 0;

function check(name, cond, extra = '') {
  if (cond) {
    passed += 1;
    console.log(`✅ ${name}${extra ? ' — ' + extra : ''}`);
  } else {
    failed += 1;
    console.error(`❌ ${name}${extra ? ' — ' + extra : ''}`);
  }
}

// 1. 配置
// 【2026-10-31 改写】原来这里断言「主模型必须是多模态 + reasoningEffort=max」。
// 那条断言属于「有图就把会话切到视觉模型」的老架构。现在识图在桥接内部完成：
// 图片先由 Agnes 转成文字描述再进对话（socialV2.media.imageDescribe），主模型
// 只要会读字就能"看图"，所以主模型是不是多模态已经不再是硬条件。
// 改为校验「至少有一条能看图的路径」——两条都没有才是真的瞎，必须失败。
//
// 多模态模型清单：DSH 0.1.5 的 llm-deepseek 里声明 inputModalities 含 image 的模型。
const MULTIMODAL_MODELS = ['deepseek-flash', 'deepseek-v4-flash-vision-exp'];
// 实测能看图的 Agnes 模型（2026-10-31 探过：2.5-flash ✅、3.0-flash ✅；
// 2.5-pro 该账号额度为 0，配上会静默失败，故不列入）。只用来做**提示**，不做硬门槛。
const AGNES_VISION_VERIFIED = ['agnes-2.5-flash', 'agnes-3.0-flash'];

const describe = config.socialV2?.media?.imageDescribe;
const describeOn = describe?.enabled === true;
const describeModel = typeof describe?.model === 'string' ? describe.model.trim() : '';
const mainIsMultimodal = MULTIMODAL_MODELS.includes(config.dsh?.model);

check(
  '看图路径可用（识图转文字 或 主模型多模态）',
  (describeOn && Boolean(describeModel)) || mainIsMultimodal,
  describeOn && describeModel
    ? `识图转文字 → ${describeModel}`
    : `识图关闭，主模型 ${config.dsh?.model} ${mainIsMultimodal ? '可看图' : '不可看图'}`
);
if (describeOn && describeModel && !/^agnes-/i.test(describeModel)) {
  console.error(`⚠️ 识图模型 ${describeModel} 不像是老大装的 Agnes 模型，确认一下是不是被换回桥接自带的了`);
}
if (describeOn && describeModel && !AGNES_VISION_VERIFIED.includes(describeModel)) {
  console.log(`⚠️ 识图模型 ${describeModel} 不在实测可看图清单（${AGNES_VISION_VERIFIED.join(' / ')}），需手动验证一次`);
}
check('config.socialV2.tools.getImages 默认开启', config.socialV2?.tools?.getImages !== false);

// reasoningEffort 不再要求 max（识图已外包给 Agnes，不靠主模型推理档位）。只校验取值合法，
// 免得写错一个非法值让会话直接报错。
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'max'];
check('config.dsh.reasoningEffort 取值合法', config.dsh?.reasoningEffort == null || EFFORTS.includes(config.dsh?.reasoningEffort), `当前 ${config.dsh?.reasoningEffort}`);

// 2. safe-fetch SSRF
try {
  await safeFetchBuffer('http://127.0.0.1/');
  check('safe-fetch 拒绝本机地址', false, '未抛出异常');
} catch (error) {
  check('safe-fetch 拒绝本机地址', /内网|本机|禁止/.test(String(error?.message ?? error)), error?.message);
}

// 3. 桥接端点（可选）
const consoleTokenFile = path.join(ROOT, 'state', 'console-token');
const socialV2File = path.join(ROOT, 'state', 'social-v2.json');
if (fs.existsSync(consoleTokenFile) && fs.existsSync(socialV2File)) {
  try {
    const consoleToken = fs.readFileSync(consoleTokenFile, 'utf8').trim();
    const social = JSON.parse(fs.readFileSync(socialV2File, 'utf8'));
    const conv = social?.conversations ? Object.entries(social.conversations)[0] : null;
    if (conv) {
      const [key, st] = conv;
      const agentToken = st?.agentToken;
      const messageId = st?.recentMessages?.find((m) => m && !m.isSelf)?.messageId || st?.recentMessages?.[0]?.messageId;
      if (agentToken && messageId) {
        const url = `http://127.0.0.1:${config.consolePort || 3100}/api/images/message?key=${encodeURIComponent(key)}&messageId=${encodeURIComponent(String(messageId))}`;
        const res = await fetch(url, { headers: { 'x-agent-token': agentToken, 'x-console-token': consoleToken }, signal: AbortSignal.timeout(10000) });
        const body = await res.json().catch(() => ({}));
        check('桥接 /api/images/message 端点可访问', res.ok === true && body.ok === true, `HTTP ${res.status}`);
      } else {
        console.log('⚠️ 跳过桥接端点检查：没有可用 agentToken/messageId');
      }
    }
  } catch (error) {
    console.log(`⚠️ 桥接端点检查跳过：${error?.message ?? error}`);
  }
} else {
  console.log('⚠️ 跳过桥接端点检查：缺少 state/console-token 或 state/social-v2.json');
}

console.log(`\n结果：${passed} 通过，${failed} 失败`);
// 2026-12-03 修退场方式：原来用 process.exit() 硬退。上面第 3 步刚发过 fetch（keep-alive 连接），
// 此刻 socket 还在 CLOSING 状态 → Node 在 Windows 上抛 uv 断言
// 「Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)」，进程退出码变成 0xC0000409，
// 于是「5 通过 / 0 失败」的用例被判成红（门禁 K1 散装体检里长期挂着这一条）。
// 改成只设退出码、让事件循环自然收尾：断言结果与退出码一致，不再有 teardown 崩溃。
process.exitCode = failed > 0 ? 1 : 0;
