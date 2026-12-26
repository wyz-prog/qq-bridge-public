// 二代“对面没说完 / 结束前等待”逻辑测试。
// 验证：
// 1. looksLikeUnfinished 能识别常见“话说一半”的结尾；
// 2. 已说完的句子不会被误判；
// 3. 等待时长必须落在上下文缓存窗口内（< 5 分钟）；
// 4. 提供了可用的催话短句。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  looksLikeUnfinished,
  UNFINISHED_PROMPT_REPLIES,
  END_ROUND_WAIT_MIN_MS,
  END_ROUND_WAIT_MAX_MS
} from '../src/v2-wait.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let failed = 0;
function assert(cond, label) {
  if (cond) {
    console.log(`✅ ${label}`);
  } else {
    console.error(`❌ ${label}`);
    failed = 1;
  }
}

// 1. 未说完特征
const unfinishedCases = [
  '你知道',
  '等一下',
  '我跟你讲',
  '但是',
  '所以说',
  '然后',
  '那个',
  '就是',
  '我想说',
  '对了',
  '等我',
  '等等',
  '我看看',
  '还有',
  '再说',
  '主要是',
  '回头说',
  '待会',
  '再说吧',
  '你听我说，'
];
for (const text of unfinishedCases) {
  assert(looksLikeUnfinished(text) === true, `未说完判定 true: ${JSON.stringify(text)}`);
}

// 2. 已说完/普通消息不应误判
const finishedCases = [
  '',
  '好的',
  '今天好累',
  'B站搜猫踩奶视频 解压一绝',
  '那去看跳伞第一视角视频',
  '你再说一遍试试',
  '？',
  '哦牛批',
  '这么刺激',
  '你说完了。'
];
for (const text of finishedCases) {
  assert(looksLikeUnfinished(text) === false, `已说完/普通判定 false: ${JSON.stringify(text)}`);
}

// 3. 等待配置必须落在上下文缓存窗口内
//    实测模型侧 prompt cache 的空闲寿命正好 5 分钟：两次请求间隔 <5 分钟时 169/169 命中，
//    ≥5 分钟时只有 5/18 命中。所以单次等待一旦跨线，下一次请求就整段 hit=0、按全价重算
//    7~11 万 token。maxMs 与 preSleepWaitMs 都必须小于这条线，且观察窗口不能超过单次上限。
try {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const maxMs = Number(cfg.socialV2?.wait?.maxMs) || 0;
  const preSleepMs = Number(cfg.socialV2?.wake?.preSleepWaitMs) || 0;
  const CACHE_TTL_MS = 5 * 60 * 1000;
  assert(maxMs > 0 && maxMs < CACHE_TTL_MS, `wait.maxMs=${maxMs} 必须小于缓存空闲寿命 ${CACHE_TTL_MS}ms`);
  assert(preSleepMs > 0 && preSleepMs < CACHE_TTL_MS, `wake.preSleepWaitMs=${preSleepMs} 必须小于缓存空闲寿命 ${CACHE_TTL_MS}ms`);
  assert(preSleepMs <= maxMs, `沉睡前观察窗口 preSleepWaitMs=${preSleepMs} 不能超过单次等待上限 wait.maxMs=${maxMs}`);
} catch (error) {
  console.error('❌ 读取 config.json 失败:', error.message);
  failed = 1;
}

// 4. 催话短句
assert(Array.isArray(UNFINISHED_PROMPT_REPLIES) && UNFINISHED_PROMPT_REPLIES.length > 0, '提供催话短句');
assert(END_ROUND_WAIT_MIN_MS >= 2 * 60 * 1000 && END_ROUND_WAIT_MAX_MS >= END_ROUND_WAIT_MIN_MS &&
  END_ROUND_WAIT_MAX_MS < 5 * 60 * 1000, '结束前等待常量落在缓存窗口内');

if (failed) {
  console.error('\n❌ 测试失败');
  process.exit(1);
}
console.log('\n🎉 二代等待/结束回合逻辑测试通过');
