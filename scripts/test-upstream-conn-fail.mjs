// 验证新的上游连通失败判据：灵犀 502 必须命中，而纯抖动/额度/限流不能被误判
const UPSTREAM_CONN_FAIL_RE = new RegExp([
  '无法连接', 'upstream_error', 'upstream connect error', 'bad gateway',
  '\\b502\\b', '\\b504\\b', 'gateway time-?out', 'fetch failed',
  'und_err_connect_timeout', 'econnrefused', 'enotfound', 'eai_again', 'socket hang up',
].join('|'), 'i');

const HARD = /invalid.?api.?key|unauthorized|\b401\b|\b403\b/i;
const QUOTA = /额度|余额不足|\b402\b|1113/i;
const THROTTLE = /1305|1302|1301|rate.?limit|too many requests|\b429\b/i;

function isUpstreamConnFailure(m) {
  const s = String(m ?? '');
  if (!UPSTREAM_CONN_FAIL_RE.test(s)) return false;
  if (QUOTA.test(s) || THROTTLE.test(s) || HARD.test(s)) return false;
  return true;
}

const cases = [
  // [样本, 期望]
  ['502: {"message":"无法连接 WPS 灵犀：fetch failed","type":"upstream_error"}', true],
  ['502 bad gateway', true],
  ['fetch failed', true],
  ['upstream connect error or disconnect/reset before headers', true],
  ['socket hang up', true],
  ['connect ECONNREFUSED 127.0.0.1:8080', true],
  ['504 gateway timeout', true],
  // 不该命中（有专门分支）
  ['1302 您的账户已达到速率限制', false],
  ['1305 访问量过大', false],
  ['429 Too Many Requests', false],
  ['余额不足', false],
  ['402 Usage limit reached', false],
  ['invalid api key', false],
  ['401: api key is disabled', false],
  // 无关
  ['content refused by safety policy', false],
  ['', false],
];

let pass = 0, fail = 0;
for (const [s, want] of cases) {
  const got = isUpstreamConnFailure(s);
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} want=${want} got=${got}  | ${s.slice(0, 70)}`);
}
console.log(`\n结果：PASS ${pass} / FAIL ${fail}`);
if (fail) process.exit(1);
