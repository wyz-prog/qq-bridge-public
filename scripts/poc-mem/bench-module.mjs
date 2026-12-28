// 基准用假守护：模拟"每个守护自己 30MB 业务堆 + 常驻 tick"
const mem = [];
export function boot(tag = 0) {
  for (let i = 0; i < 4; i++) mem.push(new Array(1_000_000).fill(i * 7 + tag));
  setInterval(() => { mem[0][0] = tag; }, 1000);
  return mem.length;
}

// 作为 child / worker 入口时自启
if (process.argv[1] && process.argv[1].endsWith('bench-module.mjs')) {
  boot(0);
}
