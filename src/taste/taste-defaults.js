// 好恶与表情审美的共享默认参数（2026-12-19 从 src/taste-lib.js 抽出）。
//
// 为什么单独占一层：taste-lib 与 taste-meme 互相 import —— lib 尾部 re-export meme 的
// 三个构造器，meme 又要读 lib 里的 TASTE_DEFAULTS，arch-gate 判成 P0 顶层循环。
// 之前靠「只在函数体和默认参数里求值、调用时才访问」躲开 TDZ，那是时序运气，不是结构。
// 把常量下沉到这个叶子模块（谁都不 import，只被两边 import），环就从结构上断掉了。
//
// 改这里等于改全局口味判据：衰减、阈值、容量上限都在这一处，别在调用方另写魔数。

export const TASTE_DEFAULTS = Object.freeze({
  enabled: true,
  maxThings: 240,        // 账本容量上限
  thingMaxChars: 20,     // 一个"东西"的名字最长多少字
  whyMaxChars: 60,       // 理由最长多少字
  likeThreshold: 0.35,   // ≥ 这个值算"喜欢"
  hateThreshold: -0.35,  // ≤ 这个值算"讨厌"
  promptMaxLikes: 6,     // bootstrap 提示里最多列几个喜欢的
  promptMaxHates: 4,     // 最多列几个讨厌的（讨厌的东西列多了会显得刻薄）
  decayPerDay: 0.02,     // 每天向 0 回落多少
  minStrength: 0.15,     // 衰减底线：低于这个绝对值就不再淡了
  styleMaxChars: 300,    // 自述审美风格最长多少字
  promptMaxStyleChars: 160,
  maxMemeRatings: 300    // 表情评级表容量上限
});