// bridge 纯函数工具集（三/三）：同批搬出，判据与纪律见 bridge-pure-utils.js 头注释。

  /** 归一化操作者输入：统一行尾、去掉 BOM 与控制字符，只裁首尾空白（保留段落换行）。 */
  export function normalizeInitialPromptText(raw) {
    return String(raw ?? '')
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
  }

  // ── 真人式分条发送 ──────────────────────────────────────────────────────
  export function singleLineForQQ(s) {
    return String(s ?? '')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }

  /**
   * 私聊里「到达时间晚于最后一次我方发言」的未读，按到达时间从新到旧排序。
   * 这是「还没回」的唯一可靠判据：lastAiReplyAt 只在真正发出去时更新（含图片/表情），
   * 所以它之后到达的消息一定没被回过（2026-12-09 B 方案 / 回合看门狗共用）。
   */
  export function unreadNewerThanReplyV2(st) {
    const lastReply = Number(st?.lastAiReplyAt) || 0;
    return (Array.isArray(st?.unread) ? st.unread : [])
      .filter((m) => (Number(m?.time) || 0) > lastReply)
      .sort((a, b) => (Number(b?.time) || 0) - (Number(a?.time) || 0));
  }

  /** 唤醒原因里带的本地 seq（形如 `atMention@seq194`），没有就 null。 */
  export function wakeReasonSeq(reason) {
    const match = /@seq(\d+)$/.exec(String(reason ?? '').trim());
    if (!match) return null;
    const seq = Number(match[1]);
    return Number.isSafeInteger(seq) && seq > 0 ? seq : null;
  }

export function describeProcessTarget(req) {
  const pid = Number(req?.pid || 0);
  const nm = String(req?.name || '').trim();
  if (pid) return nm ? `${nm}（PID ${pid}）` : `PID ${pid}`;
  return nm || '（没给 PID 也没给名字）';
}

  // QQ 表情包 CDN 的地址可以只靠 emoji_id 推出来（实测形态：
  // https://gxh.vip.qq.com/club/item/parcel/item/<id 前两位>/<id>/raw300.gif）。
  // 市场表情不在网关缓存里（get_image 返回 image not found in cache），url 又可能缺失，
  // 这条兜底能救回这一类；只接受纯十六进制 id，绝不把任意字符串拼进 URL。
  export function emojiCdnCandidates(emojiId) {
    const id = String(emojiId ?? '').trim();
    if (!/^[0-9a-f]{16,64}$/i.test(id)) return [];
    return [`https://gxh.vip.qq.com/club/item/parcel/item/${id.slice(0, 2)}/${id}/raw300.gif`];
  }

  export function clampGapV2(ms, sendCfg) {
    const min = Math.max(100, Number(sendCfg.burstIntervalMinMs) || 300);
    const max = Math.max(min, Number(sendCfg.maxGapMs) || 10000);
    return Math.max(min, Math.min(max, Math.round(Number(ms) || min)));
  }

  export function nextMidnightTs() {
    const d = new Date();
    d.setHours(24, 5, 0, 0); // 次日 00:05，给服务端额度重置留余量
    return d.getTime();
  }

  // ══ our-free-model 免费车道（2026-11-13 接入）════════════════════════════════
  // `dsh-our-free-model` 插件在 DSH 进程内起了一个 OpenAI 兼容网关（默认 127.0.0.1:8326，
  // 可用 DSH_OPENAI_GATEWAY_PORT 改），把 31 个免费档（Kilo / OpenCode / 原生免费道）
  // 统一成 provider = `our-free-model`。杂活链要直接打它，必须补三件事：
  //   ① 地址：不能写死 baseUrl —— 8326 是插件口，跟 DSH 内核口（baseUrl，随机）不是一个服务；
  //   ② 凭据：`~/.dsh/openai-gateway/api-key`（DSH_OPENAI_GATEWAY_API_KEY 可覆盖），
  //      它不是 .credentials.yaml 里的厂商 key，所以不能走 readCredential；
  //   ③ 模型名：该网关只认 `provider/model`（实测裸名回 400 "model must use provider/model format"），
  //      所以拼前缀这一步必须由这里做，配置里只写模型 id。
  export function ofmGatewayPort() {
    const raw = String(process.env.DSH_OPENAI_GATEWAY_PORT ?? '').trim();
    const n = Number.parseInt(raw, 10);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 8326;
  }

  /**
   * 纯函数④：这条失败是不是「按自然日重置」的额度。
   * 只有明确写了 daily / requests today / 今日请求数 才算 —— 余额不足、一次性资源包
   * 用尽（LongCat 402 Usage limit）不能每天自动解禁，否则每天白撞一次 402。
   */
  export function isDailyResetFailure(why) {
    // 2026-11-20：qoder 的 "Billing daily count exceeded"（code 110）也是按自然日重置的，
    // 漏了它就会被当成「一次性资源包」按 24h→3d→7d 阶梯隔离，或者更糟：当限流 60s 一次。
    return /daily[_\s-]?requests?|\d+\s*\/\s*\d+\s*requests\s+today|requests?\s+today|今日请求数|请求数已用|billing\s+daily\s+count|daily\s+count\s+exceeded/i.test(String(why ?? ''));
  }

  // 用户「钦定模型」（config.dsh.pinnedModel）：把它挪到链首，而不是绕过整条链。
  // 为什么不是直接强制 select：那样模型一挂会话就彻底不回话，等于把自动降级废掉。
  // 挪到链首 = 平时优先用它，挂了照常降级，恢复后升档逻辑自然把它升回来。
  //
  // 老大的问题「我手动改了模型，他还会跳到错误的那个」——根因是桥接每次唤醒都会
  // selectModel 覆盖，UI 里手改只是一次性的，**桥接才是模型调度的唯一主人**。
  // 想真正固定，就把模型写进 pinnedModel（或告诉我，我给你配上），而不是在 UI 里点。
  //
  // ── 「手动换模型当天不回切」（2026-11-27 老大要求）────────────────────────────
  // 原话：「我手动换了别自动给我切回来，除非第二天了」。
  // 桌面 UI 里手改只是一次性的，下一次唤醒就会被链头覆盖。这里把人工选择记成一条
  // **当天有效的钉子**：按 QQ key 记账（会话重建后仍有效），本地时间第二天零点自动失效。
  // 钉住只决定「优先用哪档」——照旧走整条链的窗口/隔离/并发/群聊禁付费护栏，
  // 所以钉住的档挂了仍会自动降级，不会把会话卡死。
  export function nextLocalMidnight() {
    const d = new Date();
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  /**
   * 挑出「最近联系过」的 N 条印象。
   *
   * 为什么不是 `Object.keys().slice(-10)`：对象键序是**首次记录顺序**，
   * 按它截断等于「最早认识的人先被挤出注入清单」。而注入是唯一的强化来源
   * （reinforceOnWake），被挤出的条目只降不升，7 天半衰期下约 32 天会跌过清除线
   * 被自动删除 —— 于是「天天见面的人反而被忘掉」。
   * 按 lastSeenAt 排序才符合直觉：不联系的人慢慢淡，常来的记得住。
   */
  export function topImpressions(impressions, limit = 10) {
    const entries = Object.entries(impressions || {}).filter(([k, v]) => k && v && typeof v === 'object');
    entries.sort((a, b) => (Number(a[1].lastSeenAt) || 0) - (Number(b[1].lastSeenAt) || 0));
    return entries.slice(-Math.max(1, limit));
  }

  export function clearPendingWakeDrainV2(st) {
    if (!st || !st.pendingWakeDrainTimer) return;
    clearTimeout(st.pendingWakeDrainTimer);
    st.pendingWakeDrainTimer = null;
  }

  // 有些网关不带 emoji_id，但 file 名里就嵌着它（实测 "f9-<32 位 hex>.gif"）。
  export function emojiIdFromFileName(file) {
    const match = /(?:^|[^0-9a-f])([0-9a-f]{32})\.(?:gif|png|jpe?g|webp)$/i.exec(String(file ?? '').trim());
    return match ? match[1] : '';
  }

  export function quotaProbeDayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // 2026-12-05：常规轮从「上次实际完成时刻」算下一次，不再用固定相位的 setInterval。
  // 旧写法从安装点算 30 分钟相位，而首轮 force 延迟 3 分钟才跑完 → 第一次常规触发
  // 距 lastRunAt 只有 27 分钟 < 29 分钟守卫门槛 → 静默 return，整轮被吞。
  export function quotaProbeDelayMs(lastRunAt, now, probeIntervalMs) {
    const elapsed = now - Number(lastRunAt || 0);
    return Math.max(60_000, Number(probeIntervalMs) - elapsed);
  }

  // ── 仿真群友社交引擎（仿真模式，内部标识 reserved） ────────────────────────
  export const randInt = (min, max) => {
    if (min > max) [min, max] = [max, min];
    return Math.floor(min + Math.random() * (max - min + 1));
  };

  /**
   * 这条消息里有没有语音段（QQ 语音在 OneBot 里是 `record` 段）。
   *
   * 刻意**只看段类型、不看转写结果**：语音能不能听清是 ASR 的事，
   * 「有人特地开口说了话」这个事实跟转写成功率无关。若按转写结果判定，
   * ASR 一挂（线上出现过 ENOENT / 4294966146）语音就又变回「不触发唤醒」的老毛病。
   */
  export function hasVoiceSegment(event) {
    const segs = Array.isArray(event?.message) ? event.message : [];
    return segs.some((s) => String(s?.type ?? '').toLowerCase() === 'record');
  }

  /** 取当前（平滑后）亲密度；还没算过就先用目标值。 */
  export function intimacyCurrentOfV2(st, target) {
    const s = Number(st?.intimacyState?.score);
    return Number.isFinite(s) ? s : target;
  }

  /**
   * 图片文字化的通道优先级（2026-12-05 老大定调：转述 > 像素网格）。
   * 转述：专职视觉档/视觉模型先看懂画面，再写成文字（小吉要的「真看懂」）。
   * 网格：原图量化成色块采样，模型自己从数据推——小吉反馈「看了跟没看一样」，降为兜底。
   * 返回按先后尝试的数组；preferDescribeOverGrid=false 时回退 11-17 旧顺序（网格优先）。
   */
  export function imageChannelOrder(preferDescribeOverGrid) {
    return preferDescribeOverGrid ? ['describe', 'grid'] : ['grid', 'describe'];
  }

  export function visionSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ── 沉睡前观察窗口：按会话类型分档（2026-10-30，用户要求）────────────────
  //
  // 老大原话：「私聊可以让他观察久一点，不要聊完后再注入一次只为了观察，那样上下文用得太快」。
  //
  // 观察窗口本质是「一轮里愿意陪多久」。它越长，靠额外注入补观察的次数就越少：
  //   · 群聊用全局 preSleepWaitMs（90 秒）：群里人多等太久会错过话题，且有驻留回合兜底；
  //   · 私聊更长（privatePreSleepWaitMs，默认 180 秒）：一对一里对方走开几分钟是常态，
  //     90 秒就逼她「要么开口要么睡」太急，拉长后她在一轮里多陪一会儿，
  //     就不必靠「聊完 30 秒再注入一次只为看一眼」来补。
  // 配置 `socialV2.wake.privatePreSleepWaitMs`；缺省/非法/小于群聊值时退回群聊值。
  export function isPrivateV2(key) {
    return String(key ?? '').startsWith('private:');
  }

  /**
   * 归档守卫（2026-10-27）：全仓库唯一的「能不能归档这个会话」判据。
   *
   * 事故背景：私聊会话（主人自己的历史）被当成群聊旧会话归档，导致 DSH 界面里
   * 私聊记录消失、桥接侧映射被摘。根因是各条归档路径各写各的，守卫不统一。
   *
   * 硬约束：只有 `group:` 开头的 key 才允许归档。`private:` 一律不归档 ——
   * 私聊是主人自己的历史，桥接没有资格替他收进柜子。拿不准时（key 为空、
   * 格式不认识）也一律不归档，倾向于「宁可漏归档，不可错归档」。
   */
  export function canArchiveSession(key) {
    return String(key || '').startsWith('group:');
  }

  export function promotionPlanKey(plan) {
    return plan ? `${plan.tiers.join('>')}@${plan.until}` : '';
  }

  export function providerOf(tier) {
    return String(tier).split('/')[0];
  }

  // 2026-12-01：本机 DeepAICode2API（/srv/…，默认 10087）
  // 是 OpenAI 兼容口，/v1/models 实测能列出 glm-5.3-flash 等模型、chat 实测能出话，且不需要 key。
  // 此前 deepai 档在桥接侧没有端点 → 恒 no-endpoint。端口可用 DEEPAI_BASE_URL 覆盖。
  export function deepAiLocalEndpoint() {
    return String(process.env.DEEPAI_BASE_URL || 'http://127.0.0.1:10087/v1/chat/completions').trim();
  }

  export function normalizeAtName(s) {
    return String(s ?? '').replace(/\s+/g, '').toLowerCase();
  }

  export function atMemberLabel(m) {
    return m.card || m.nickname || m.userId;
  }

  /**
   * 私聊「攒批防抖」：连发的消息合并成一次回复，而不是各回各的。
   *
   * 2026-11-01 老大要求：私聊里他正在回复时对方又发了一句，应该一起回。
   * 机制：窗口内每来一条新消息就**重置**计时（防抖），最终唤醒在
   * 「最后一条消息 + 窗口」之后才发出 → 连发的几条被同一次唤醒带走 → 一次回复。
   * 只在私聊启用（群聊走 20-40s 轮询批量，本就一次带走一批）。
   */
  export function isPrivateKey(key) {
    return String(key || '').startsWith('private:');
  }

  // ── 群聊付费天花板（2026-11-04）────────────────────────────────────────────
  // 老大明确要求：群聊（group:）绝不落到付费档，哪怕因此用小窗口免费档甚至短暂不回话。
  // 私聊（private:）保留付费兜底。实现：按会话 kind 给一个「免费段末档」天花板索引，
  // 模型链的所有选档/升降级判定都不得越过它。
  export const isGroupKey = (k) => String(k || '').startsWith('group:');

  /**
   * 现场语境判据（2026-12-27 #206）：全仓唯一的「此刻在哪个场所、面对几个人」入口。
   *
   * 背景：历史上各注入段各写一遍 `startsWith('group:')`，口径漂移过一次——
   * 一对一私聊吃到了群聊多人措辞（群友/正热/撑场）。新代码一律走 venueOf，
   * 不再内联写前缀判断；旧的 isGroupKey/isPrivateKey/isPrivateV2 保留兼容，不删。
   *
   * @param {string} key 会话键 private:<qq> / group:<qq>
   * @returns {{kind:'private'|'group'|'other', isPrivate:boolean, isGroup:boolean, audience:'one-on-one'|'multi'|'unknown'}}
   *   audience 是「此刻谁在听」：一对一=one-on-one，群聊=multi；认不出的键按 unknown 收敛。
   */
  export function venueOf(key) {
    const k = String(key ?? '');
    if (k.startsWith('group:')) return { kind: 'group', isPrivate: false, isGroup: true, audience: 'multi' };
    if (k.startsWith('private:')) return { kind: 'private', isPrivate: true, isGroup: false, audience: 'one-on-one' };
    return { kind: 'other', isPrivate: false, isGroup: false, audience: 'unknown' };
  }

  // 日配额类错误：这家今天的额度用完了，重试到明天零点前都是白打。
  export const isDailyQuotaError = (msg) => /daily[_\s-]?request[s]?\s+quota\s+exceeded|daily_requests|\b700\/700\b/i.test(String(msg || ''));

  // ── 时间观念（沉睡后醒来最容易犯的错） ────────────────────────────────────
  //
  // 现象（操作者报告 + 会话实证）：AI 沉睡很久后被唤醒，看到一小时前的话仍然当成"刚发的"去接，
  // 甚至抢进早已散场的话题。根因有两层：
  //   ① 模型看到的时间是裸 epoch（`time: 1792294529471`），它根本算不出"这是 38 分钟前"
  //      → 已由 qq-model-view.js 换成 `at`/`ago`；
  //   ② 提示词里**没有任何一条规则**告诉它"旧消息不该按实时对话接"。
  // 这里补第二层：把「现在 / 最新一条多旧 / 唤醒原因那条多旧」算好直接写进去，并给分档规则。
  // 阈值可调（config.json 的 socialV2.wake.staleChatMinutes / staleSilentMinutes）。
  export const pad2 = (n) => (n < 10 ? `0${n}` : String(n));
