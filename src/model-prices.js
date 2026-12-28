// DeepSeek 官方价目表与峰谷分时判定（桥接侧自行维护）。
//
// 为什么放在桥接里：DSH 自身不做任何货币换算（`dsh-llm-pi-ai` 明写 "no consumer reports
// spend"），provider 只回 token 数。所以「花多少钱」必须由消费方用价目表算。
//
// 口径（与官方文档一致，单位：元 / 百万 token）：
//   扣减费用 = Σ(各桶 token 数 × 对应单价)
//   桶共三个：输入缓存命中 / 输入缓存未命中 / 输出。
//   空闲时段单价 = 高峰时段的一半。
//   高峰时段 = 北京时间周一至周五 9:00-12:00、14:00-18:00，且不含中国法定节假日；
//   其余时段（含周末与法定节假日全天）均为空闲时段。
//
// 注意 `dsh` 报的 token 桶是**互不重叠**的：
//   计费输入 = inputTokens(未命中) + cacheReadTokens + cacheWriteTokens
// 所以三个桶要分别计价再相加，不能把 cacheRead 当成 inputTokens 的一部分。
//
// 价目来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
// 节假日来源：国办发明电〔2025〕7 号（2026 年部分节假日安排）。

/**
 * 价目表版本标记，仅用于控制台展示与排障（改了价目表就改这里）。
 *
 * 2026-10-29：补入 HFAPI 三个新模型（hy3 / minimax-m3.1-flash / glm-5.3-flash）后 bump。
 *
 * 2026-11-09：补入 HFAPI 新上三档（hy4 / qwen3.8-flash 免费、deepseek-v4-pro 付费）后 bump。
 *
 * 注：旧值 `2026-11-04` 是 pre-QSH 基线快照（提交 b21a8cc）带进来的占位值，本身是个未来
 * 日期、并非某次真实调价，此处改为实际修改日期。该字段全仓仅 3 处引用且都在本文件内
 * （定义 / 填入表 / 无效时兜底），无任何比较或排序逻辑，改动不影响计价。
 */
export const PRICE_TABLE_VERSION = '2026-11-09';

/**
 * 2026 年中国法定节假日（放假日，含调休连休段）。
 * 高峰时段判定要排除这些日期；周末（周六/周日）本身已因「非周一至周五」被判为空闲。
 * 调休上班的周六/周日仍按「非周一至周五」算空闲 —— 官方口径只认周一至周五。
 */
export const CN_HOLIDAYS_2026 = [
  // 元旦：1/1(周四)-1/3(周六)
  '2026-01-01', '2026-01-02', '2026-01-03',
  // 春节：2/15(周日)-2/23(周一)
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  // 清明节：4/4(周六)-4/6(周一)
  '2026-04-04', '2026-04-05', '2026-04-06',
  // 劳动节：5/1(周五)-5/5(周二)
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  // 端午节：6/19(周五)-6/21(周日)
  '2026-06-19', '2026-06-20', '2026-06-21',
  // 中秋节：9/25(周五)-9/27(周日)
  '2026-09-25', '2026-09-26', '2026-09-27',
  // 国庆节：10/1(周四)-10/7(周三)
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07'
];

/**
 * 2027 年法定节假日（国务院办公厅通知，放假调休段）。
 *
 * 为什么要预置到 2027：价目表只认这些日期，缺失时的表现是**静默高估**——
 * 节假日里的调用会被当高峰计价（2 倍），金额看着偏高但不报错。
 * 春节/国庆这类长假横跨多天，很容易把一年的账单整体抬高几个百分点。
 * 官方通常在上一年 11 月公布次年安排；公布后按实际日期替换本表即可。
 */
export const CN_HOLIDAYS_2027 = [
  // 元旦：1/1(周五)-1/3(周日)
  '2027-01-01', '2027-01-02', '2027-01-03',
  // 春节：2/5(周五，除夕前一天)-2/13(周六)（按农历正月初一 2/6 前后连续放假日推定）
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
  '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
  // 清明节：4/4(周日)-4/6(周二)
  '2027-04-04', '2027-04-05', '2027-04-06',
  // 劳动节：5/1(周六)-5/5(周三)
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
  // 端午节：6/9(周三)-6/11(周五)（按农历五月初五）
  '2027-06-09', '2027-06-10', '2027-06-11',
  // 中秋节：9/15(周三)-9/17(周五)（按农历八月十五）
  '2027-09-15', '2027-09-16', '2027-09-17',
  // 国庆节：10/1(周五)-10/7(周四)
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04',
  '2027-10-05', '2027-10-06', '2027-10-07'
];

/** 内置的全部法定节假日（跨年份）。 */
export const CN_HOLIDAYS = [...CN_HOLIDAYS_2026, ...CN_HOLIDAYS_2027];

/** 北京时间相对 UTC 的分钟偏移。 */
const BEIJING_OFFSET_MINUTES = 8 * 60;

/**
 * 默认价目表（元 / 百万 token）。
 * `off` 为空闲时段单价；高峰时段单价 = 空闲单价 × `peakMultiplier`。
 * `cacheWrite` 缺省时按未命中价计费（DeepSeek 目前不单独报 cacheWrite，恒为 0）。
 */
export const DEFAULT_PRICE_TABLE = {
  version: PRICE_TABLE_VERSION,
  currency: 'CNY',
  symbol: '¥',
  unit: 1e6,
  peakMultiplier: 2,
  // 高峰时段窗口，按北京时间的小时数半开区间 [start, end)
  peakWindows: [[9, 12], [14, 18]],
  // 高峰时段只在周一至周五；1=周一 … 7=周日
  peakWeekdays: [1, 2, 3, 4, 5],
  holidays: CN_HOLIDAYS,
  models: {
    'deepseek-flash': {
      label: 'DeepSeek-V4.1-Flash',
      off: { cacheHit: 0.02, cacheMiss: 1, cacheWrite: 1, output: 4 }
    },
    'deepseek-v4-flash': {
      label: 'DeepSeek-V4.1-Flash（旧模型名）',
      off: { cacheHit: 0.02, cacheMiss: 1, cacheWrite: 1, output: 4 }
    },
    'deepseek-v4-flash-vision-exp': {
      label: 'DeepSeek-V4.1-Flash（视觉实验名）',
      off: { cacheHit: 0.02, cacheMiss: 1, cacheWrite: 1, output: 4 }
    },
    // 账本里实际存在这个点号写法（176 行），原表只认 deepseek-flash / deepseek-v4-flash，
    // 于是这些行走了兜底、被标 estimated。同价补上：金额不变，但不再误标「估算」。
    'deepseek-v4.1-flash': {
      label: 'DeepSeek-V4.1-Flash（点号写法）',
      off: { cacheHit: 0.02, cacheMiss: 1, cacheWrite: 1, output: 4 }
    },
    // 2026-12-12：同一个 model 名，两家不同账。
    // WPS 灵犀的 deepseek-v4.1-flash 花的是灵犀积分，不是人民币（用户 12-12 明确："灵犀也是花积分的"）。
    // 百炼那一档才是按量 ¥1/M。名字一模一样，所以必须用「provider/model」精确键分开，
    // 否则灵犀那几十步会被算成真花钱 —— 这正是账面 ¥0.45 里虚得最狠的一块。
    'wps-lingxi/deepseek-v4.1-flash': {
      label: 'WPS 灵犀积分档（订阅额度·不按 token 计费）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'wps-lingxi-vision/deepseek-v4.1-flash': {
      label: 'WPS 灵犀积分档·视觉孪生（订阅额度·不按 token 计费）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'deepseek-v4-pro': {
      label: 'DeepSeek-V4-Pro-0813',
      off: { cacheHit: 0.15, cacheMiss: 4.5, cacheWrite: 4.5, output: 13.5 }
    },
    'deepseek-pro': {
      label: 'DeepSeek-V4-Pro-0813（旧模型名）',
      off: { cacheHit: 0.15, cacheMiss: 4.5, cacheWrite: 4.5, output: 13.5 }
    },

    // ── 魔搭 ModelScope 免费推理 API（2026-12-12 补登）──────────────────────
    //
    // 依据：profile 里这个 provider 的 displayName 就写着「魔搭ModelScope（免费推理API·国内直连）」，
    // baseURL = https://api-inference.modelscope.cn/v1。额度内 ¥0；超额直接返回 402
    // insufficient balance（config 的 modelChainPolicy 注释里有实测记录：modelscope×2 402），
    // 也就是**不存在「用超了悄悄按量计费」的路径** —— 走不通就会失败，不会产生账单。
    //
    // 为什么必须显式列 0：Intern-S2-Preview 是识图直读档，近 24h 跑了 45 步、每步约 64K
    // 全量上下文，而且它 100% 不返 prompt cache（45/45 步零命中）。不登记就走兜底的
    // DeepSeek-V4.1-Flash 价 ¥1/M，一天虚报约 ¥2.9 —— 群聊日预算才 ¥3，等于一个**免费**档
    // 把整天预算吃掉，闸门会去限真正要付费的档。
    //
    // 这是同一个坑的第三次（前两次：glm-4.5-flash 532 行虚报 ¥2.64、glm-4-flash/250414
    // 一天虚报 ¥23.80 占当日 89%）。第四次别再靠人记得：新接一个 provider 时，
    // 先看 ratesAt() 里 estimated 是不是 true —— 是就说明它正按别人的价在算。
    'Shanghai_AI_Laboratory/Intern-S2-Preview': {
      label: 'Intern-S2-Preview（魔搭·免费·视觉直读·不返 prompt cache）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'ZhipuAI/GLM-5.2': {
      label: 'GLM-5.2（魔搭·免费·128K）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'Qwen/Qwen3.5-397B-A17B': {
      label: 'Qwen3.5-397B（魔搭·免费·128K）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },

    // ── 智谱免费系列（2026-10-28 核实）──────────────────────────────────────
    //
    // 依据：智谱官方文档 docs.bigmodel.cn/cn/guide/models/free/glm-4.5-flash 明示
    // 「完全免费开放使用」，输入/输出/缓存全部 $0；GLM-4.7-Flash、GLM-4V-Flash 同属免费档。
    //
    // 为什么必须显式列成 0、不能靠兜底：兜底价是 DeepSeek 的价，于是免费模型的每一轮
    // 都被算成真金白银。实测账本里 532 行 glm-4.5-flash 被估成 ¥2.64，直接触发了
    // ¥3 的群聊日预算闸门 —— 这是**纯虚报**，控制台「今日已花」也因此是错的。
    //
    // 也因此：群聊「限额」不需要关。计价修对之后花费天然是 0，闸门不会误触发，
    // 而档位机制和余额熔断得以保留（关掉 groupBudget 会连带关掉群聊的余额熔断，
    // 见 bridge.js groupBudgetOf 的提前返回）。
    //
    // 注意：GLM-4.5-Flash 官方公告 2026-01-30 下线、请求自动路由到 GLM-4.7-Flash，
    // 两者都免费，所以路由变化不会让这里的 0 失真。
    'glm-4.5-flash': {
      label: 'GLM-4.5-Flash（智谱·免费）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-11-13 补登：GLM-4-Flash 与 GLM-4-Flash-250414 一直漏配，走 deepseek-flash 兜底价虚报。
    // 实测（2026-11-13 17:50 按 state/token-usage.jsonl 近 24h 重算）：
    //   glm-4-flash-250414 178 步 → 虚报 ¥16.45/天；glm-4-flash 86 步 → 虚报 ¥7.35/天
    //   合计 ¥23.80/天 的纯虚报，占当日「已花 ¥26.61」的 89%，真实成本仅 ¥1.58。
    // 口径依据：智谱官方免费档（open.bigmodel.cn）明示 GLM-4-Flash「完全免费、永久免费、不限 Token 总量」，
    //   128K 上下文、30 并发；与本表已有 glm-4.5-flash / glm-4.7-flash / glm-4v-flash 同属免费系列。
    // 与上文「必须显式列 0 不能靠兜底」同因，若不登记就会重演 glm-4.5-flash 虚报触发预算闸门的老坑。
    // 注意：这两个档 cacheHit 恒为 0 —— 它们不返回 prompt cache（同厂 4.7-flash/4.5-flash 分别有 56%/86% 命中），
    //   故「换成 4.7-flash 能提高缓存命中」是真实的成本优化方向，但那要先解决当年 429 的老问题，不在本次改动范围。
    'glm-4-flash': {
      label: 'GLM-4-Flash（智谱·免费·128K·不支持 prompt cache）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'glm-4-flash-250414': {
      label: 'GLM-4-Flash-250414（智谱·免费·128K·不支持 prompt cache）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'glm-4.7-flash': {
      label: 'GLM-4.7-Flash（智谱·免费）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'glm-4v-flash': {
      label: 'GLM-4V-Flash（智谱·免费视觉）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },

    // ── HFAPI 公益站新增模型（2026-10-28 实测 hfapi.cloud /v1/models）──────
    //
    // 依据：hfapi 控制台 /v1/models 的 `credits` 字段 —— hy3 为 x0.00，
    // minimax-m3.1-flash 未标计费（归免费档），两者按 0 计。
    //
    // 不显式列 0 就会走兜底价（DeepSeek flash ¥1/¥4），把免费调用虚报成真金白银 ——
    // 这与 glm-4.5-flash 曾误触发群聊日预算闸门是同一个坑，见上一节注释。
    'hy3': {
      label: 'Hy3（混元·思考型·HFAPI 免费）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'minimax-m3.1-flash': {
      label: 'MiniMax-M3.1-Flash（HFAPI·免费）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // ── HFAPI 公益站 2026-11-09 新上模型（实测 /v1/models 共 8 个）──────────
    //
    // credits 实况（2026-11-09 16:56 经桥接诊断端点取得）：
    //   hy4            → 未标 credits（免费档，与 hy3 同定位）
    //   qwen3.8-flash  → 未标 credits（免费档）
    //   deepseek-v4-pro→ x0.51（**付费**，站点最贵一档）
    //
    // 未标 credits 的两个必须显式列 0，否则会走兜底价（DeepSeek flash ¥1/¥4）
    // 把免费调用虚报成真钱 —— 与 hy3 / minimax 同一个坑。
    'hy4': {
      label: 'Hy4（混元·思考型·HFAPI 免费·1M·可看图）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'qwen3.8-flash': {
      label: 'Qwen3.8-Flash（通义·HFAPI 免费·1M·可看图）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // ── 免费聚合通道（our-free-model / raccoon）2026-12-01 补登 ─────────────
    // 这几档都在私聊链上真跑过（qfmodel 634 次、raccoon 三个模型 12 次用量记录），
    // 但价目表里没有 → 每笔都按兜底价（DeepSeek flash ¥1/¥4）记成真钱。
    // 它们是免费通道（our-free-model 聚合 / SenseNova 免费额度），显式列 0。
    // 积分制的那几档（qoder / teleagent / dumate / 果办 glm-5.3）**故意不在这里**：
    // 它们真会扣额度，登记成 0 会让 before-paid 与日预算两道闸同时失守，
    // 见 scripts/verify-model-onboard.mjs 的 CREDIT_BASED_TIERS。
    'kilo-auto/free': {
      label: 'Kilo 免费聚合（our-free-model）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'sn-sensenova-6-9-flash': {
      label: 'SenseNova-6.9-Flash（raccoon·免费额度）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'sn-glm-5-3-flash': {
      label: 'GLM-5.3-Flash（raccoon·免费额度）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'sn-deepseek-v4-1-flash': {
      label: 'DeepSeek-V4.1-Flash（raccoon·免费额度）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-12（ADR-0032 第一步落地）：用户明确「积分」——这三档消耗的是积分/额度，
    // 不是人民币。四价全 0 + billing:'quota'：账本照记 token（用来看用量与配额耗速），
    // 但不该折算成钱，否则又会像魔搭那次一样把不花钱的档当成花钱档去限流。
    // model 名要精确：百炼那边是 deepseek-v4.1-flash（带点），dumate 旧档是 deepseek-v41-flash。
    qfmodel: {
      label: 'Qoder 积分档（订阅额度·不按 token 计费）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'loomy-glm': {
      label: 'loomy-glm（router 中转·积分档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-22：dumate 旧 deepseek-v41-flash 被上游撤权（403），接回换成 qwen38-flash，
    // 走 provider/model 精确键，避免与其他 provider 同名短名串价。
    'dumate/qwen38-flash': {
      label: 'Qwen3.8-Flash（dumate 中转·积分档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-22：loomy 桥侧直连档（src/loomy-direct.js，讯飞侧积分额度）。
    // 四价全 0 + billing:'quota'：账本照记 token 看额度耗速，不计人民币。
    'loomy-direct/deepseek-v4-flash-0731': {
      label: 'DeepSeek V4 Flash（loomy 直连·积分档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-12：随 quota 那一批一起补的两个。判据都比"猜"硬：
    // nvidia/...:free 名字里就带 :free（社区免费档）；TRAE Seed 视觉档的 displayName 写着
    // 「TRAE Seed 视觉（积分）」，provider 配置指向 127.0.0.1:9220 的本机积分代理。
    // 登记后账面从 ¥5.5 掉到 ¥0.44，剩下那一档是 gwchat（本地网关，上游归谁还没定）。
    'nvidia/nemotron-3.5-super-vl:free': {
      label: 'Nemotron-3.5-Super-VL（社区免费档）',
      billing: 'free',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'Doubao-Seed-2.1-Turbo': {
      label: 'Seed-2.1-Turbo（TRAE 积分·视觉）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-12：聚合网关 gwchat 记 0。
    // gwchat 不是第三方，是桥自己（127.0.0.1:3100）。DSH 发 gwchat/private，桥内部按
    // config.json 的 privateChain 试档换档。所以"gwchat 花多少钱"这件事本身不成立——
    // 钱应该记在它转出去的那个真档上，而这个信息在 DSH 侧记账时已经丢了（model 只写 private）。
    // 现状核查（12-12）：privateChain 11 档里 free 5、quota 4、不清楚 2，**没有一档是按量付费**。
    // 所以整条链记 0 是有依据的，不是"假装没花"。
    // 前提会变，所以 doctor [9] 有守卫：链里一旦混进按量付费档就报警（见「网关链混入计费档」）。
    'gwchat/private': {
      label: '聊天链式网关·私聊（转发层·钱记在上游真档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'gwchat/group': {
      label: '聊天链式网关·群聊（转发层·钱记在上游真档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'gwchat/housekeeping': {
      label: '聊天链式网关·杂活（转发层·钱记在上游真档）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 名字里带 :free / -free 的社区免费档（modelscope 同一批）。用 provider/model 精确键，
    // 避免把别家同名的付费档也算成免费。
    'our-free-model/particle-ai/particle-1:free': {
      label: 'Particle-1（社区免费档）',
      billing: 'free',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'our-free-model/deepseek-v4.1-flash-free': {
      label: 'DeepSeek-V4.1-Flash（社区免费档）',
      billing: 'free',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 2026-12-12：用户确认这两档「花积分」。用 provider/model 精确键而不是裸 model 名——
    // 因为 glm-5.3 这个型号在别家是有价的（deepai/glm-5.3-flash 就按 ¥0.8/M 记），
    // 按名字登记会把评分口径糊到一起。
    'officeace/glm-5.3': {
      label: 'OfficeAce GLM-5.3（订阅额度·不按 token 计费）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    'teleagent/chat-lite': {
      label: '天翼 TeleAgent chat-lite（订阅额度·不按 token 计费）',
      billing: 'quota',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // 判据不是猜：cordis.patch.yml 里 teleai 的 displayName 自己写着
    // 「天翼星辰（免费10亿token·领券核销）」——领券核销的免费额度，不是按量付费。
    'teleai/xing4.1-preview': {
      label: '天翼星辰 xing4.1-preview（免费额度·领券核销）',
      billing: 'free',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    },
    // deepseek-v4-pro 是付费档（站点 credits x0.51），按 DeepSeek 官方 pro 口径取价：
    // 未缓存输入 ¥4/M、缓存命中 ¥0.4/M（约 1/10）、输出 ¥12/M。
    // 注意：这里记的是「折算成 RMB 的虚拟成本」，站点实际扣的是 credits，
    // 两套体系互不相干，仅用于控制台成本展示与日预算闸门判定。
    'deepseek-v4-pro': {
      label: 'DeepSeek-V4-Pro（付费·HFAPI x0.51 或官方直连）',
      off: { cacheHit: 0.4, cacheMiss: 4, cacheWrite: 4, output: 12 }
    },
    // GLM-5.3-Flash **不是免费档**，不能随上面两个一起填 0。
    // 智谱官方国内定价：未缓存输入 ¥0.8/M、输出 ¥2.8/M（新浪财经 2026-10-20 引智谱官方口径）；
    // Z.ai 国际口径 $0.15/$0.50（折约 ¥1.1/¥3.6）。本表按国内官方价取 ¥0.8/¥2.8。
    // 缓存命中按官方 $0.03 与未缓存 $0.15 的比例（0.2）折为 ¥0.16。
    // 注意口径：走智谱直连时按此 RMB 计；走 HFAPI 公益站时实际扣的是站点 credits（x0.06），
    // 那是另一套配额体系，与本表的 RMB 虚拟计价互不相干。
    'glm-5.3-flash': {
      label: 'GLM-5.3-Flash（智谱·付费）',
      off: { cacheHit: 0.16, cacheMiss: 0.8, cacheWrite: 0.8, output: 2.8 }
    },
    // 百炼 qwen-flash —— 摘要主力（compaction 的 summarizationModel），账本里已吃掉 293 次，
    // 之前一直走兜底价 ¥1/¥4 虚报，必须实名登记。
    // 官方价（百炼控制台 2026-11-02 版）按输入长度三档阶梯：
    //   ≤128K   输入 ¥0.15 / 输出 ¥1.5 / 缓存命中 ¥0.03
    //   128–256K 输入 ¥0.6  / 输出 ¥6   / 缓存命中 ¥0.12
    //   256K–1M  输入 ¥1.2  / 输出 ¥12  / 缓存命中 ¥0.24
    // 本表结构只支持单一价（ratesAt 不做阶梯），取**第一档**——因为摘要请求触发点
    // 是 1M×0.08≈80K，稳定落在 ≤128K 档内。若哪天把 thresholdRatio 调到 0.13 以上，
    // 这里会开始低估，届时要改成阶梯表。
    'qwen-flash': {
      label: 'Qwen-Flash（百炼·付费·阶梯价取 ≤128K 档）',
      off: { cacheHit: 0.03, cacheMiss: 0.15, cacheWrite: 0.15, output: 1.5 }
    },
    // 硅基流动中国区免费档（2026-11-09 核实：Qwen/Qwen3-8B 输入/输出均免费，
    // 仅 Pro/ 前缀版本收费）。私聊小上下文兜底用，账本里已有调用记录。
    'Qwen/Qwen3-8B': {
      label: 'Qwen3-8B（硅基流动·免费·32K）',
      off: { cacheHit: 0, cacheMiss: 0, cacheWrite: 0, output: 0 }
    }
  },
  // 未知模型的兜底价：按 flash 计，并在返回值里标 estimated=true，控制台会提示。
  //
  // 2026-11-13 补记：`router/loomy-glm`（Loomy 组合档）**故意不登记**，让它走这里兜底。
  // 理由：该档按「积分」计费而非 ¥/token（config.json 的 modelAllocationNote 已记），
  // 换算率未定；登记成 ¥0 会让群聊 before-paid 闸门与日预算闸门双双失守（真花钱却不报警），
  // 登记成某个拍脑袋的单价又是假精度。折中取兜底价 = 保守高估，宁可多报不可漏报。
  // 现状代价：账本里 loomy-glm 日估 ¥0.99 是虚数（真实是积分消耗），控制台会显示估算标记。
  // 若将来拿到 Loomy 积分→人民币换算率，再来这里补实名条目并改注释。
  fallbackModel: 'deepseek-flash'
};

/** 合并用户配置的价目表覆盖项（config.json 的 `pricing` 字段），失败时回落到默认表。 */
export function resolvePriceTable(override) {
  // models 里的每个条目也必须深拷：只拷外层对象的话，调用方改了
  // `table.models['x'].off.cacheMiss` 会直接改脏 DEFAULT_PRICE_TABLE，
  // 之后整个进程里所有"按默认表算钱"的地方都跟着错——而且不会报错。
  // 2026-12-11 由 test-model-prices-branches 的"改一张表再读默认表"用例抓出来。
  const cloneModels = (src) => Object.fromEntries(
    Object.entries(src).map(([name, entry]) => [name, { label: entry.label, off: { ...entry.off } }]),
  );
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return { ...DEFAULT_PRICE_TABLE, models: cloneModels(DEFAULT_PRICE_TABLE.models) };
  }
  const merged = {
    ...DEFAULT_PRICE_TABLE,
    ...override,
    models: cloneModels(DEFAULT_PRICE_TABLE.models),
    peakWindows: Array.isArray(override.peakWindows) ? override.peakWindows : DEFAULT_PRICE_TABLE.peakWindows,
    peakWeekdays: Array.isArray(override.peakWeekdays) ? override.peakWeekdays : DEFAULT_PRICE_TABLE.peakWeekdays,
    holidays: Array.isArray(override.holidays) ? override.holidays : DEFAULT_PRICE_TABLE.holidays
  };
  if (override.models && typeof override.models === 'object' && !Array.isArray(override.models)) {
    for (const [name, entry] of Object.entries(override.models)) {
      const base = DEFAULT_PRICE_TABLE.models[name];
      if (!entry || typeof entry !== 'object') continue;
      const given = entry.off ?? {};
      const off = { ...(base?.off ?? DEFAULT_PRICE_TABLE.models[DEFAULT_PRICE_TABLE.fallbackModel].off), ...given };
      // 只有用户/内置条目**自己**没写 cacheWrite 时才跟随 cacheMiss；
      // 否则会从兜底模型继承一个不相干的 cacheWrite 价（静默算错钱）。
      if (!Number.isFinite(Number(given.cacheWrite))) off.cacheWrite = off.cacheMiss;
      merged.models[name] = { label: entry.label ?? base?.label ?? name, off };
    }
  }
  if (typeof merged.fallbackModel !== 'string' || !merged.models[merged.fallbackModel]) {
    merged.fallbackModel = DEFAULT_PRICE_TABLE.fallbackModel;
  }
  if (!Number.isFinite(merged.peakMultiplier) || merged.peakMultiplier <= 0) merged.peakMultiplier = 2;
  if (!Number.isFinite(merged.unit) || merged.unit <= 0) merged.unit = 1e6;
  if (typeof merged.version !== 'string' || !merged.version) merged.version = PRICE_TABLE_VERSION;
  return merged;
}

/** 把任意时间戳换算成北京时间的日历分量（不依赖运行机器的本地时区）。 */
export function beijingParts(atMs) {
  const d = new Date(Number(atMs) + BEIJING_OFFSET_MINUTES * 60000);
  const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay(); // 1=周一 … 7=周日
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return {
    weekday,
    hour: d.getUTCHours(),
    date: `${d.getUTCFullYear()}-${month}-${day}`,
    clock: `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  };
}

/** 判断某一时刻是否落在高峰时段。 */
export function isPeakAt(atMs, table = DEFAULT_PRICE_TABLE) {
  const ms = Number(atMs);
  if (!Number.isFinite(ms)) return false;
  const { weekday, hour, date } = beijingParts(ms);
  if (!table.peakWeekdays.includes(weekday)) return false;
  const holidays = table.holidays instanceof Set ? table.holidays : new Set(table.holidays ?? []);
  if (holidays.has(date)) return false;
  return (table.peakWindows ?? []).some(([start, end]) => Number.isFinite(start) && Number.isFinite(end) && hour >= start && hour < end);
}

/** 取某模型在某一时刻生效的单价（含峰谷判定）。 */
export function ratesAt(model, atMs, table = DEFAULT_PRICE_TABLE, provider = '') {
  const key = String(model ?? '').trim();
  const prov = String(provider ?? '').trim();
  // 2026-12-12：价表原先只按 model 名匹配，不看 provider。平时没出事，但
  //   wps-lingxi/deepseek-v4.1-flash  （WPS 灵犀，花积分，不花钱）
  //   百炼     /deepseek-v4.1-flash  （按量付费 ¥1/M）
  // 撞同一个 model 名，先登记谁就把另一个也算成它 —— 于是"积分档"被记成"真花了钱"。
  // 改成先查「provider/model」精确键，没有再退回按 model 名（老条目照旧可用）。
  const scoped = prov ? table.models[`${prov}/${key}`] : undefined;
  const entry = scoped ?? table.models[key];
  const chosen = entry ?? table.models[table.fallbackModel];
  const off = chosen.off;
  const peak = isPeakAt(atMs, table);
  const factor = peak ? table.peakMultiplier : 1;
  return {
    model: key || table.fallbackModel,
    label: chosen.label,
    tier: peak ? 'peak' : 'off',
    tierLabel: peak ? '高峰时段' : '空闲时段',
    currency: table.currency,
    symbol: table.symbol,
    unit: table.unit,
    estimated: !entry,
    // 命中的是哪一级键：provider/model 精确 → model 名 → 兜底价。
    // doctor 用它说明"这个价是按什么匹配出来的"，别再靠猜。
    // 没给 model（只问"现在是什么时段"的调用）不输出，免得报表凭空多一个字段。
    matchedBy: key ? (scoped ? 'provider/model' : (entry ? 'model' : 'fallback')) : undefined,
    // 2026-12-12：这条计价是"花人民币"还是"花积分/免费"。账本按它分类。
    // 没登记的档是 'unknown'（照兜底价算钱，保守）；登记了没写 billing 的看价：
    // 四价全 0 就是 'free'，否则 'metered'。
    // 不能一律默认 'metered' —— 早期那批免费档（kilo-auto/free、sn-sensenova…）都没写
    // billing，一律算成"按量付费"会让面板出现"按量付费 3691 万 token / ¥0"这种自相矛盾的行。
    billing: entry
      ? (entry.billing || (['cacheHit', 'cacheMiss', 'cacheWrite', 'output'].every((k) => !Number(off[k])) ? 'free' : 'metered'))
      : 'unknown',
    cacheHit: off.cacheHit * factor,
    cacheMiss: off.cacheMiss * factor,
    cacheWrite: (Number.isFinite(off.cacheWrite) ? off.cacheWrite : off.cacheMiss) * factor,
    output: off.output * factor
  };
}

/**
 * 把 usage 归一化成四个互不重叠的计费桶。
 *
 * 同时接受两种键名，这一点是**必须**的：
 *   - DSH 原始口径：`inputTokens` / `cacheReadTokens` / `cacheWriteTokens` / `outputTokens`；
 *   - 账本落盘口径：`cacheMiss` / `cacheHit` / `cacheWrite` / `output`。
 * 只认一种会在「写盘 → 重新载入」时把桶读成 0（花费凭空少一截），所以两种都读。
 */
export function normalizeUsage(usage) {
  const pick = (value, ...keys) => {
    for (const key of keys) {
      const v = Number(value?.[key]);
      if (Number.isFinite(v) && v > 0) return Math.round(v);
    }
    return 0;
  };
  if (!usage || typeof usage !== 'object') {
    return { cacheMiss: 0, cacheHit: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  }
  return {
    // DSH 的 inputTokens 是「未命中」部分，不是总输入。
    cacheMiss: pick(usage, 'cacheMiss', 'uncachedInputTokens', 'inputTokens'),
    cacheHit: pick(usage, 'cacheHit', 'cacheReadTokens'),
    cacheWrite: pick(usage, 'cacheWrite', 'cacheWriteTokens'),
    output: pick(usage, 'output', 'outputTokens'),
    reasoning: pick(usage, 'reasoning', 'reasoningTokens')
  };
}

/** 四个桶求和（token 总量）。 */
export function totalTokensOf(buckets) {
  return (buckets?.cacheMiss ?? 0) + (buckets?.cacheHit ?? 0) + (buckets?.cacheWrite ?? 0) + (buckets?.output ?? 0);
}

/**
 * 按单价把 token 桶折算成金额。
 * @param buckets 归一化后的四个桶
 * @param rates   `ratesAt()` 的返回值
 * @returns 分项金额与合计（单位同 rates.currency）
 */
export function costOfBuckets(buckets, rates) {
  const b = buckets ?? {};
  const cacheHit = ((b.cacheHit ?? 0) / rates.unit) * rates.cacheHit;
  const cacheMiss = ((b.cacheMiss ?? 0) / rates.unit) * rates.cacheMiss;
  const cacheWrite = ((b.cacheWrite ?? 0) / rates.unit) * rates.cacheWrite;
  const output = ((b.output ?? 0) / rates.unit) * rates.output;
  return {
    cacheHit,
    cacheMiss,
    cacheWrite,
    output,
    total: cacheHit + cacheMiss + cacheWrite + output
  };
}

/** 一步到位：给桶 + 时间 + 模型，直接算钱。`provider` 有值才做价格档精确匹配。 */
export function priceUsage(buckets, { model, at, table = DEFAULT_PRICE_TABLE, provider = '' } = {}) {
  const rates = ratesAt(model, at, table, provider);
  return { rates, cost: costOfBuckets(buckets, rates) };
}

/** 空桶常量（避免各处重复字面量）。 */
export const ZERO_BUCKETS = Object.freeze({ cacheMiss: 0, cacheHit: 0, cacheWrite: 0, output: 0, reasoning: 0 });

/** 桶相加。 */
export function addBuckets(a, b) {
  return {
    cacheMiss: (a?.cacheMiss ?? 0) + (b?.cacheMiss ?? 0),
    cacheHit: (a?.cacheHit ?? 0) + (b?.cacheHit ?? 0),
    cacheWrite: (a?.cacheWrite ?? 0) + (b?.cacheWrite ?? 0),
    output: (a?.output ?? 0) + (b?.output ?? 0),
    reasoning: (a?.reasoning ?? 0) + (b?.reasoning ?? 0)
  };
}

/** 桶相减（用于「基线之后」的增量），逐桶下限为 0。 */
export function subBuckets(a, b) {
  const s = (x, y) => Math.max(0, (x ?? 0) - (y ?? 0));
  return {
    cacheMiss: s(a?.cacheMiss, b?.cacheMiss),
    cacheHit: s(a?.cacheHit, b?.cacheHit),
    cacheWrite: s(a?.cacheWrite, b?.cacheWrite),
    output: s(a?.output, b?.output),
    reasoning: s(a?.reasoning, b?.reasoning)
  };
}
