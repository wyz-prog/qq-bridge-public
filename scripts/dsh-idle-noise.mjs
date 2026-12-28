#!/usr/bin/env node
/**
 * dsh-idle-noise.mjs —— 「机器还在动吗」的物理信号 + 空闲噪音表 + --diagnose 诊断
 * （2026-12-18 从 restart-dsh-when-idle.mjs 按域切出；判据逐字搬来，未改语义）
 *
 * 导出：NOISE_LINE / LOG_WINDOW / lastMeaningfulLineMs / newestActivityMs / diagnoseNoise
 * 使用方：scripts/restart-dsh-when-idle.mjs（空闲判定、--diagnose）
 * 回归：scripts/test-pin-default-model.mjs、scripts/test-busy-gate.mjs 的文本锚点指向本文件
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newestSessionMtime } from './lib-busy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// —— 「机器还在动吗」的物理信号 ——
// 只看 lastAiReplyAt 是不够的（2026-11-14 实测踩到）：那字段只在**她真正发言**时更新，
// 而「硬独白 → 标读收尾、不重投」这类回合工具零调用、正文不代发，字段一动不动。
// 结果 dry-run 报「已空闲 41.9 分钟」，桥日志 2 分钟前还在写 —— 会打断正在跑的回合。
// 补两个便宜的信号，取三者最小值：
//   A. state/bridge.log **最后一条有意义的行**的时间戳（不是 mtime，见下）
//   B. ~/.dsh/sessions 下桥专属目录里 session.v4.jsonl.zstd 的最新 mtime：
//      模型真在生成时必写，这是「回合进行中」最直接的证据
// 不遍历全部 16 个顶层目录（1100+ 文件、约 2.6s），只扫名字含 qq-bridge 的（约 0.5s）。
const BRIDGE_LOG = path.join(ROOT, 'state', 'bridge.log');

// bridge.log 为什么不能只看 mtime（2026-11-15 踩到，白等 4 分钟才想明白）：
// 群成员每十几秒聊一句就会写一行 `[情绪·人] … chatBoost(joy+0.1)`，那是**别人的消息**
// 在记账，不代表她在跑回合。实测最后 300 行里 110 行是这种噪音 → mtime 永远只差
// 0.1~0.3 分钟，`--idle-minutes 5` 的窗口等于永远等不到。
// 所以改成按行过滤：含 chatBoost( 的行算噪音跳过，其余都算「机器在动」。
// 关键点：`[reserved2] 会话繁忙，暂存唤醒原因…` 这类行**只在回合进行中才出现**，
// 正好就是我们要的忙碌信号，不能一起过滤掉。
// 2026-11-24 修（缺陷③）：以前只滤 chatBoost(，实测不够 —— bridge.log 尾部 400 行里
// `[性情] group:X 沉淀 0 处：` 独占 90 行（每来一条消息就记账一次），把 gapMin 永久压在
// 0.x 分钟，`--idle-minutes 5` 等于永远等不到，脚本只能靠 --idle-minutes 0 硬来。
// 现在把「纯记账、跟回合无关」的周期行一起滤掉。红线：**不能滤忙碌信号** ——
// `[reserved2] 会话繁忙，暂存唤醒原因…` 只在回合进行中出现，是最准的证据，必须留着。
const NOISE_LINE = new RegExp([
  'chatBoost\\(',            // 聊天情绪记账（旧规则，保留）
  '\\[性情\\]',              // 「沉淀 0 处」每消息一条，纯记账
  '\\[情绪·人\\]',           // 同上，chatBoost 之外的尾巴
  '\\[情绪\\] ',             // 情绪档位推算结果
  'token 账本：',            // 淘汰旧账本条目
  '唤醒频率超限',            // 限流计数（注意与「会话繁忙」区分，那条要留）
  '\\[stable-dedup\\]',      // 去重统计
  '\\[分档\\]',              // 黑话表分档
  '\\[语境\\]',              // daily 语境统计
  '台账自动对账',            // modelChain 周期对账
  '\\[health\\]',            // 2026-11-27 补：桌面侧每 5 分钟回传一次健康账，
                             //   正好在 --idle-minutes 5 的门槛前把窗口清零（实测卡在 4.9 分重来）。
                             //   它只是记账回传，与回合无关；真正的忙碌信号是 [reserved2] 那条，不动。
  '已安排主动机会检查',      // 2026-11-28 补：主动机会定时器每 ~2 分钟安排一次检查，
                             //   是「排下一次」的调度日志，不是回合进行中。
  '\\[modelChain\\] 🎫',      // 2026-11-28 补：促销窗口每 ~5 分钟重算一次，纯调度。
  '控制台/工具标记',       // 2026-11-28 补：每段回合收尾；纯记账，不算回合进行中
  // 2026-11-28 18:35 补：--diagnose 实测出来的新一批清零源。原先等待 30 分钟一次都没等到，
  // 就是因为下面这几行在「仍在写」里占了大头，中位间隔都在 0~10 分钟，idle 窗口永远归零。
  '已归档被换掉的旧会话',   // 22 次/小时、间隔 0.0 分：会话巡检每次把旧本子归档就记一行，跟回合无关（最大元凶）
  '\\[vision\\]',            // 看图档自检/图片能力探测，纯能力探测记账
  '唤醒快照',               // 唤醒**之前**的快照记账；真在跑回合时会有「会话繁忙」那条，不靠它
  '记忆无新增',             // 记忆比对结果，纯记账
  '已注入关系压缩摘要',     // 注入摘要后的长度记账
  '计划唤醒',               // 「Ns 后发送」= 排下一次，不是正在跑
  '已安排回复检查唤醒',     // 同上，定时器调度
  '折叠补发',               // 积压合并记账
  '已命名为「',             // 会话命名回填，纯记账
  '已挂载 preset',          // 挂载回执
  '-> session-',            // 「新会话 X -> session-Y」创建回执
  '全量条款',               // repeat-inject 全量重发记账
  '回合作废标记',           // 明确是「这轮已作废」（换本/工具面掉线），不是进行中
  '工具已发送消息，跳过自动转发', // 回合尾部：她已经发完了
  '唯一实测识图档',         // 识图档能力探测记账
  '\\[撤回\\]',              // 群成员撤回消息——**别人的动作**，不是她在跑回合
  '\\[trae-keepalive\\]',     // 周期保活回执（每几分钟一次）
  '\\[archive\\]',            // 「已归档 N 个历史会话」巡检记账
  // 2026-11-28 22:5x 补：第二次自动等待又超时，--diagnose 显示下面几行仍在清零窗口。
  //   都是桥接自检/热重载的周期回执，与回合无关；「会话繁忙」「工具统一发送」两条红线不动。
  'DSH 已就绪（模式',        // 每 5 分钟一次的就绪回执
  '桥接模式已确定为',        // 同上，紧随其后的一行
  '配置已热重载',            // config.json 变更触发的重载回执（我们自己改配置也会发）
  '重载后有效链',            // modelChain 热重载后的链快照
  '\\[wake-score\\]',         // 唤醒评分判定（hold/block），是评分记账，不是回合在跑
  '私聊消息本身必然唤醒',    // 私聊注入前的说明性记账
  // 2026-11-28 23:2x 补：第三次等待又超时（30 分钟一次没等到），--diagnose 列出下面这批
  // 仍在写的周期性回执。全部与回合无关；「会话繁忙」「工具统一发送会话繁忙」一类红线不动。
  '房间钥匙已同步',          // 每完成一次钥匙同步就记一行
  '对管理员启用冲突提示',    // [软化] 注入回执
  '注入记仇提示',            // [好感] 注入回执
  '\\[好感\\]',              // 好感记账（含上一条之外的尾巴）
  '\\[repeat-inject\\]',     // 省略/重发条款的记账
  '端点已是最新',            // config 端点自检回执
  '自愈完成：账号',          // 账号自愈回执
  'SnowLuma 已连接',         // 重连回执（每 5 分钟一次）
  '机器人昵称',              // 启动回执
  '已同步 QQ 收藏表情',      // 启动回执
  '已安排重启补投检查',      // 定时器调度
  '\\[doctor\\] 启动补检',   // 启动体检结果
  '\\[butler\\] 启动巡检',   // 启动巡检结果
  '工具统一发送 .* 成功',    // 工具批量发送的**完成**回执（回合已结束）；「会话繁忙」那条仍算忙碌
  // 2026-12-05 20:0x 补：第四次自动等待又超时，--diagnose 列出下面这批仍在清零窗口。
  //   全是桥接后台定时器/自检的周期记账，与回合无关；「会话繁忙」「工具统一发送会话繁忙」两条红线不动。
  '\\[quota\\] 降级复测跳过', // 配额降级复测的「跳过」回执，纯节流记账
  '\\[doubao\\] 自动签到',    // 每日签到定时任务（启动/跳过）
  '\\[影子\\] 样例库已载入',  // 影子模式样例库启动时载入
  '\\[modelscope\\] 启动巡检',// modelscope 每日余额/绑定巡检
  '每日会话目录清理',        // 会话保留期清理定时任务
  '会话隔离区清理',          // 隔离区清理定时任务
  '自动清扫：没有需要归档',  // 孤儿会话清扫记账
  '二代仿真配置已更新',      // 仿真配置刷新回执
  '更新唤醒配置',            // 唤醒配置刷新（排下一次，不是正在跑）
  '刚确认过下一次唤醒配置',  // 同上，幂等确认回执
  // 2026-12-16 补：第五次自动等待超时（--idle-minutes 1 等了 15 分钟没等到）。
  //   --diagnose 显示最大元凶是判官档：中转站链路在循环换档，每 6 秒一条
  //   「[判官档] teleai/… 命中 Nms」「…不合格(timeout)」「总预算用完，跳过」。
  //   这些是**桥接的模型选档记账**，她根本没在 DSH 上跑回合；DSH 真要跑回合时
  //   仍有「[reserved2] 会话繁忙」「已设置会话模型」两条红线，没有动。
  '\\[判官档\\]',            // 模型链选档/换档记账，与 DSH 回合无关
  '\\[ctx-shape\\]',         // 上下文形态统计，纯度量
  '\\[poke\\] 字段',         // 戳一戳字段解析回执
  '\\[影子\\] 今日预算用尽', // 影子判定预算记账
  '压掉群聊提问唤醒',        // 唤醒节流记账（注意：红线是「[reserved2] 会话繁忙」，不能滤）
  '\\[多轴\\]',              // 情绪多轴阻力记账
  // 2026-12-17 01:30 补：第 6 次卡死，这次是**死锁型**，比前几次都严重。
  //   现象：DSH 白屏（进程在、kernel 没起端口），桥接每 30 秒重连一次并打两行
  //   「连接 DSH 事件流…」「DSH 事件流已结束（本次收到 0 帧）」→ 窗口被永久清零
  //   → ops 判「在途」→ 拒绝重启白屏 DSH → 下一轮又重连，永远出不来。
  //   实测 00:58 那次 `--idle-minutes 2` 就是被它挡回来的（exit 2，诊断写「0.2 分钟前」）。
  //   这四行全是桥接的**连接尝试/重试记账**，恰恰是「DSH 不可用」的证据，不是回合在跑；
  //   真在跑回合时仍有「[reserved2] 会话繁忙」「已设置会话模型」两条红线，没有动。
  '连接 DSH 事件流',         // 每次连接尝试一行（DSH 挂了就是每 30 秒一行）
  'DSH 事件流已结束',        // 紧随其后的结束回执；带 0 帧时更明确是连不上
  'DSH 不可用（重启中',      // 「QQ 消息将入队等待」——明确说 DSH 不在
  '已补投 group:',           // 失败消息的补投重试，回合早结束了
  'SnowLuma 错误：',         // QQ 通道报错，与 DSH 回合无关
  'SnowLuma 连接断开',       // 同上，重连中
  '\\[housekeeping\\]',      // 模型链档跳过/降级记账（探针节流，不是回合在跑）
  '\\[outage\\] 已记断档',   // DSH 断档时长记账，纯故障记录，不是回合在跑
  'DSH 连续 \\d+ 次探测失败',  // 服务层 RPC 失败周期回执（DSH 挂了才反复打），不是回合在跑
  '未读积压兜底',            // 积压兜底的唤醒记账；真在跑回合仍有「会话繁忙」红线
  'staleUnread',            // 同上，stale 未读唤醒/入队/计划唤醒，都是排下一次补投
  '一帧都没收到就断开',       // 事件流 0 帧重连告警，DSH 不可用证据，不是回合在跑
  'DSH 端口已变化',          // 端口漂移自适应记账，纯跟随
  '可选择性清单已挂载',       // tier-selection 周期挂载/复核记账
  '桌面失败回传已挂载',       // desktop-tier-events 增量回传记账
  '机器会话自动清扫已挂载',   // 机器会话清扫定时器挂载回执
  '额度主动监测已启动',       // 额度探针定时器启动回执
  '会话状态字段 .* 只在内存里', // 自检告警：某字段没进保存白名单，纯运行时告警
  '会话状态字段',            // 同上，自检批量提示，不是回合在跑
  'DSH 恢复：',             // 断连恢复回执；恢复前的「不可用」已在噪音表
  '上线补历史',             // 上线历史补投记账，无消息时就是收尾
  '保底转发已关闭',         // 回合尾：零工具/正文不代发判定，纯收尾记账（与「工具统一发送成功」同类）
  '本轮零发送',             // 同上，零发送收尾/纠偏重投记账
  '压缩规避',              // 换本子延后判定，纯记账，不是回合进行中
  '醒来说话闸门拦下',        // 闸门拦截记账（本轮没开口被拦），纯判定，不是回合在跑
  '调用失败：This operation was aborted', // 选档中断/取消，链探测记账，不是回合进行中
  '排队超时让位',            // 队列超时回放记账，纯调度
  '积压唤醒全部过期',        // 积压唤醒清理记账
  '漏调 mark_read',         // 已读后补确认已读记账
  '\\[auto-reflect\\]',      // 自动记策略经验记账，不是回合在跑
  '设置会话模型失败',        // 选档失败重试（model-unavailable/超时），链探测记账，不是回合在跑
  '对方已',                // 私聊长期未说话闸门跳过（如「32.9 天没说话」）
  '已安排主动机会检查',       // 主动机会定时器排程，纯调度
  '黑话提取',              // 黑话表入库记账，纯度量
  '\\[watchlist\\] 采集快照', // watchlist 周期快照记账
  '台账自动对账',          // 额度台账定时重算记账
  // 2026-12-17 补：--diagnose 实测，模型链选档/记账周期行仍在把 idle 窗口清零。
  //   全是选档重试/记账，她没在 DSH 上跑回合；红线「会话繁忙」「已设置会话模型」
  //   「设置会话模型失败」一条不动。
  '不支持 reasoning',       // 选档后模型不支持 reasoning effort，改不指定重试（链探测记账）
  '快照跳过旧账',           // 积压水位推进/跳旧账记账，纯水位调度，不是回合在跑
  '分块 group:',           // 上下文分块字数统计记账，注入前的形态统计，不是回合在跑
  '连续未设置唤醒条件',     // 唤醒配置兜底重置记账，纯调度，不是回合在跑
  '黑话学习会话已创建',     // 黑话学习会话创建回执（探针，可能随后失败作废）
  '黑话会话作废',          // 学习会话失败/作废后摘要入库删除，纯收尾记账
  '排队已超',             // 复查在途调用的等待行（前面已有「会话繁忙」红线证明在跑），本身是等待调度
  '档位 .* 限流',          // 模型链选档被上游 429/超时冷却，链探测记账，不是回合在跑
  '撞限流',              // 并发/账户级限流收紧上限，链探测记账，不是回合在跑
  '撞账户级限流',          // 同上，账户维度限流收紧
  '\\[rate\\]',           // 频率收紧记账（限流兜底，不是回合在跑）
  'offline-rollup',       // 离线时间账/感知种子周期汇总，纯记账，不是回合在跑
  '重复的 戳一戳',         // 戳一戳去重丢弃，别人的动作，不是回合在跑
  '唤醒 group:.*prompt',  // 唤醒注入前 prompt 字数/表情清单记账；真在跑回合仍有「会话繁忙」红线
  '唤醒快照',            // 唤醒前未读/回顾快照字数记账（已在表内补正则保底）
  '折叠补发',            // 积压合并后只唤醒一次的记账，纯调度
  '会话标题对账',         // 活跃会话标题巡检改正，纯记账
  '已命名为「',           // 会话命名回填（已在表内，补正则保底）
  // 2026-12-20 补：--diagnose 实测两个新清零源。
  //   [diary-night] 两类都是日记闹钟自检/挂载回执（"到点没在跑先不叫"、"已挂上每天 23:15"），
  //   不是回合进行中；真写日记走普通回合，仍有「会话繁忙/已设置会话模型」红线。
  '\\[diary-night\\]',
  '孤儿机器会话',         // 孤儿会话归档巡检："已归档孤儿机器会话" / "自动清扫：命中 N 个孤儿机器会话"，纯记账
  'remote\\.mux (出错|关闭)', // DSH 连接被拒/断开的重连记账（ECONNREFUSED/ECONNRESET/1006），离线证据，不是回合在跑
  // 2026-12-20 23:48 补：--diagnose 又实测出一批周期记账。红线「已设置会话模型」保留不动。
  '\\[探活\\] alive',        // 服务层探活回执（鉴权/未授权，服务层在），纯探测，不是回合在跑
  '\\[diag-zero-send\\]',    // 零出站回合的诊断快照记账，纯判定记录，不是回合在跑
  '已抄下轮换前的尾巴',       // 换本/归档前的尾巴抄录巡检，纯记账，不是回合在跑
  '已标记为「',              // 旧会话标记回填（如「梧桐片月（旧）」），巡检记账
  '跳过归档',               // 归档守卫跳过记账（私聊不归档等），纯调度，不是回合在跑
  // 2026-12-23 补：--diagnose 实测三条仍在写的清零源。
  //   全是配额探针跑完回执 / DSH 离线重连凭据重探 / 探针被上游限流，与 DSH 回合无关；
  //   红线「[reserved2] 会话繁忙」「已设置会话模型」「设置会话模型失败」一条不动。
  '\\[quota\\] 本轮探测完成', // 配额探针本轮跑完记账（今日 N/480 次），纯探针回执
  '\\[mux\\] 连续.*空流',   // DSH 连接空流后丢弃旧凭据重探签名密钥，离线重连证据
  '\\[quota\\] .* 探针被限流', // 探针被上游 429/限流（不算额度问题），链探测记账
  '自动清扫跳过：DSH 当前不可达', // 归档清扫因 DSH 连不上而跳过，离线证据，不是回合在跑
  // 2026-12-23 15:1x 补：老板在 DSH 上看着是空闲，脚本却一直「最近写入 0.1 分」。
  //   逐行捞出来看，压住 idle 的是下面这几类「每回合都刷、但和回合跑没跑无关」的记账：
  //   - 「自检」字段白名单告警：一次回合能连刷几十条（emotionLoad/emotionFatigue…）
  //   - 「只有一个她 … 只记一笔」：路由记账；它真正的忙由紧随的「会话繁忙」那条表达
  //   - 预热 / 补推 / 插件签到：定时器回执，回合没跑也照刷
  //   红线一条不动：会话繁忙 / 已设置会话模型 / 注入关系记忆 / 分块 / 唤醒 … prompt，
  //   这五类是真回合信号，滤了就会「以为空闲」把正在跑的回合砍掉。
  '⚠️ \\[自检\\] 会话状态字段', // social-v2 保存白名单告警，每回合连刷几十条
  '只有一个她：.*只记一笔',     // 多会话路由记账（真正的忙看「会话繁忙」那条）
  '\\[vision-warm\\]',         // 视觉模型预热回执（9941ms 这类），定时器
  '\\[owner-remind\\]',        // 启动补推记账
  '\\[teleagent\\]',           // 插件自动签到回执（封禁登记跳过等）
  '\\[lingxi\\]',              // 灵犀插件自动签到回执
  '黑话学习会话创建失败',        // 旁路学习会话起不来，与本回合无关
  // 2026-12-25 23:5x 补：第六次等不到 —— 这次是 ops dsh-restart 连跑 5 分钟没动，
  //   --diagnose 抓出元凶：[bridge] [history] 静默巡检补历史：没有需要补的消息，每 2.0 分钟一条。
  //   这句的字面意思就是「没东西可补」，是最典型的空转回执；它把 idle 窗口永远压在 2 分钟内，
  //   `--idle-minutes 5` 就永远等不到，DSH 也就永远重启不了。
  //   同族的「补历史失败（已跳过）」也是同一个 2 分钟巡检的产物：实测滤掉第一条之后
//   它立刻接棒把窗口压到 1.6 分钟（3 次同秒爆开＝周期行 + 并发）。它写的是「已跳过」，
//   即这一轮不补了，不是回合在跑。这类失败靠审计/告警看，不靠 idle 闸表达。
  '\\[history\\] 静默巡检补历史',
  '\\[history\\] .*补历史失败（已跳过）',
  // 2026-12-27 01:4x 补：第七次等不到 —— ops dsh-restart 连发三次全被
  //   「已有实例在等（pid 50120）」挡回，50120 自己等了 8 分钟没动一下。
  //   --diagnose 抓出两个仍在写的清零源，已逐行对上下文核实，都不是回合信号：
  //   · [tool-scope] 请求体没有 tools 数组：每次都紧跟 [housekeeping]（已在表内），
  //     顶层键是 model,messages,max_tokens,stream —— 没有 tools 恰好说明它不是
  //     DSH 回合，是桥接自己的判官/选档裸请求。中位 7.5 分钟一次。
  //   · [butler] DSH 端口对齐 → ⚠️ N 项待拍板：巡视器每 ~12 分钟一轮的回执，纯调度。
  //   红线不动：[reserved2] 会话繁忙 / 已设置会话模型 / 设置会话模型失败。
  '\\[tool-scope\\] 请求体没有 tools 数组',
  '\\[butler\\] DSH 端口对齐',
  // 2026-12-28 补：第八次等不到 —— 重启 DSH 让新预设进内存时，idle 闸连报 10 次「在途」。
  //   --diagnose 抓到的两个仍在写清零源都是 `[bridge] [百炼] HTTP N: {"error":…}`（Incorrect API key /
  //   Invalid *** F），中位间隔 4.5 / 9.3 分钟，距最后 1.7 分钟 —— 正好压在 --idle-minutes 2 上面。
  //   这两行是桥接自己探百炼档位的失败回执（账户/Key 侧问题），她根本没在 DSH 上跑回合；
  //   红线仍是那三条（会话繁忙 / 已设置会话模型 / 设置会话模型失败），一条不动。
  '\\[百炼\\] HTTP',
  // 红线：以下**不能**滤，它们是「回合真的在跑」的唯一证据
  //   [reserved2] 会话繁忙，暂存唤醒原因 …（回合进行中）
  //   [bridge] 设置会话模型失败 …（模型切换重试中，属于回合前段）
  //   [bridge] 已设置会话模型 session-… -> …（选档成功＝马上要跑回合）
].join('|'));
const LOG_WINDOW = 512 * 1024; // 只读尾部 512KB，够覆盖上千行，不扫全文件

function lastMeaningfulLineMs() {
  let stat;
  try { stat = fs.statSync(BRIDGE_LOG); } catch { return 0; }
  const start = Math.max(0, stat.size - LOG_WINDOW);
  let text = '';
  try {
    const fd = fs.openSync(BRIDGE_LOG, 'r');
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return 0; }
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = /^(\d{2}):(\d{2}):(\d{2})\s/.exec(lines[i]);
    if (!m) continue;                       // 起点被截断的半行、空行
    if (NOISE_LINE.test(lines[i])) continue; // 纯记账行，不算她在干活
    const d = new Date(stat.mtimeMs);
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
    let t = d.getTime();
    // 跨零点：解析出的时刻若比 mtime 还晚 2 小时以上，那就是昨天的行，减一天。
    if (t > stat.mtimeMs + 2 * 3600 * 1000) t -= 24 * 3600 * 1000;
    return t;
  }
  return stat.mtimeMs; // 窗口里连一行带时间戳的都没有 → 退回 mtime
}

function newestActivityMs() {
  const now = Date.now();
  let newest = 0;
  const logTs = lastMeaningfulLineMs();
  if (logTs > newest) newest = logTs;
  // 2026-12-02 修：旧版只扫名字含 qq-bridge 的目录 → 家会话（小吉的家，DSH 桌面版
  // 自己的 home session）完全不在探测范围 → 我 dsh-restart 时把老大正在跑的任务打断了。
  // 实测 ~/.dsh/sessions 下 13 个目录只有 4 个在闸内；被打断那条 0.2 分钟前还在写。
  // 现在扫**所有**会话目录（判据住在 lib-busy.mjs 这个唯一真源里，两边不再各写一份）。
  // 判据合流（2026-12-19）：会话这一路直接问 lib-busy 的唯一实现。
  // 那边已改成「按字节增长」——DSH 会周期性 touch 会话文件（内容不变、mtime 变），
  // 按 mtime 判会永远「0.1 分钟前刚写」→ 等空闲永远等不到 → 只能 --force → 截断她正在跑的回合。
  const sessionAt = newestSessionMtime();
  if (sessionAt > newest) newest = sessionAt;
  return { newest, gapMin: newest > 0 ? Math.max(0, (now - newest) / 60000) : Infinity };
}

// ── --diagnose：谁在把空闲窗口清零（2026-11-28 固化）────────────────────────
// 起因：2026-11-27 修 [health] 时靠人肉翻日志才发现「每 5 分钟一条，正好卡在门槛前」。
// 这类噪音会反复出现（新加一个定时器就多一条），所以把「找噪音」本身做成一条命令：
// 按模板分组，列出最近几小时周期性出现、且**没被 NOISE_LINE 过滤**的行。
// 判据三条：出现次数、中位间隔、距最后多久。间隔短且不是回合信号 → 该进噪音表。
function diagnoseNoise({ windowHours = 6 } = {}) {
  let stat;
  try { stat = fs.statSync(BRIDGE_LOG); } catch {
    console.log(`[diagnose] 读不到 ${BRIDGE_LOG}`);
    return;
  }
  const start = Math.max(0, stat.size - Math.max(LOG_WINDOW, 1024 * 1024));
  let text = '';
  try {
    const fd = fs.openSync(BRIDGE_LOG, 'r');
    try {
      const buf = Buffer.alloc(stat.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch (e) {
    console.log(`[diagnose] 读取失败：${e?.message ?? e}`);
    return;
  }
  const now = Date.now();
  const since = now - windowHours * 3600 * 1000;
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d{2}):(\d{2}):(\d{2})\s/.exec(line);
    if (!m) continue;
    const d = new Date(stat.mtimeMs);
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
    let t = d.getTime();
    if (t > stat.mtimeMs + 2 * 3600 * 1000) t -= 24 * 3600 * 1000; // 跨零点
    if (t < since) continue;
    rows.push({ t, line, noise: NOISE_LINE.test(line) });
  }
  if (!rows.length) { console.log(`[diagnose] 最近 ${windowHours} 小时没有带时间戳的日志`); return; }

  const tpl = (s) => s
    .replace(/^\d{2}:\d{2}:\d{2}\s+/, '')
    .replace(/session-[0-9a-f-]+/g, 'session-X')
    .replace(/private:\d+/g, 'private:X')
    .replace(/group:\d+/g, 'group:X')
    .replace(/\d+(\.\d+)?/g, 'N')
    .slice(0, 56);

  const groups = new Map();
  for (const r of rows) {
    const k = tpl(r.line);
    if (!groups.has(k)) groups.set(k, { n: 0, times: [], noise: r.noise });
    const g = groups.get(k);
    g.n += 1;
    g.times.push(r.t);
  }
  const ranked = [...groups.entries()].map(([k, g]) => {
    const gaps = [];
    for (let i = 1; i < g.times.length; i += 1) gaps.push((g.times[i] - g.times[i - 1]) / 60000);
    gaps.sort((a, b) => a - b);
    return {
      k, n: g.n, noise: g.noise,
      med: gaps.length ? gaps[Math.floor(gaps.length / 2)] : Infinity,
      lastMin: (now - g.times[g.times.length - 1]) / 60000
    };
  }).filter((x) => x.n >= 3).sort((a, b) => b.n - a.n);

  const noisy = ranked.filter((x) => !x.noise);
  // 分两段：「还在写」的才是当前清零源；「早就停了」的多半是启动时批量打的（归档/初始化），
  // 它们次数多、中位间隔小，混在一起排会把真正的元凶挤下去。
  const active = noisy.filter((x) => x.lastMin <= 15);
  const stale = noisy.filter((x) => x.lastMin > 15);
  console.log(`[diagnose] 最近 ${windowHours} 小时 ${rows.length} 行；未过滤模板 ${noisy.length} 个，其中仍在写（≤15 分钟）${active.length} 个\n`);
  console.log('  —— 仍在写：这些才是当前把 idle 窗口清零的 ——');
  console.log('  次数 | 中位间隔(分) | 距最后(分) | 模板');
  for (const x of active.slice(0, 15)) {
    const med = Number.isFinite(x.med) ? x.med.toFixed(1) : '  - ';
    console.log(`  ${String(x.n).padStart(4)} | ${String(med).padStart(11)} | ${x.lastMin.toFixed(1).padStart(9)} | ${x.k}`);
  }
  if (stale.length) {
    console.log(`\n  —— 已停写（>15 分钟）：多半是启动时的批量日志，别误当周期噪音（共 ${stale.length} 个，列前 5）——`);
    for (const x of stale.slice(0, 5)) {
      console.log(`  ${String(x.n).padStart(4)} | ${'           | '}${x.lastMin.toFixed(1).padStart(9)} | ${x.k}`);
    }
  }
  console.log('\n[diagnose] 判读：在「仍在写」里，中位间隔 ≤10 分钟、且不是「会话繁忙/回合进行中」的，就是新的 idle 清零源 → 加进 NOISE_LINE。');
  console.log('[diagnose] 红线：能证明「她正在跑回合」的行（如 [reserved2] 会话繁忙）绝不能滤。');
  const act = newestActivityMs();
  console.log(`[diagnose] 当前判定：最近一次有意义活动 ${Number.isFinite(act.gapMin) ? act.gapMin.toFixed(1) + ' 分钟前' : '未知'}（--idle-minutes 默认 5 就卡在它上面）`);
}

export { NOISE_LINE, LOG_WINDOW, lastMeaningfulLineMs, newestActivityMs, diagnoseNoise };
