// 文本小工具（2026-12-15 第二刀从 bridge.js 的 main() 整段搬出）：只做字符串整形/判定，不读盘不读状态。
// 判据：函数-状态二部图自成一片、调用闭包=自身、外部依赖只有内置模块与 SDK。

  // ── 有图提醒（2026-10-26）──────────────────────────────────────────────
  //
  // 别人发的表情/图片在她看到的消息流里只是 [图片] 占位——不调 qq_get_message_images
  // 就永远"没看见"。工具与多模态模型早就在（历史 10 次调用全成功、动图自动抽帧），
  // qq_save_meme 上线以来 0 次调用：不是没能力，是没人提醒"这里有张图"。
  //
  // 与 buildRoastNudgeLine 同一套路：按需注入，最近没有别人发的带图消息就返回空串，
  // 一分 token 都不花。列表给 seq（getImages/saveMeme 都直接收本地 seq），最多 3 条、
  // 只看 30 分钟内的——过老的图看完多半也接不上话，翻旧账反而像机器。
  export function buildImageNudge(key, st) {
    const now = Date.now();
    const withMedia = (Array.isArray(st?.recentMessages) ? st.recentMessages : [])
      .filter((m) => m && m.hasMedia && !m.isSelf && now - Number(m.time || 0) < 30 * 60 * 1000)
      .slice(-3);
    if (!withMedia.length) return '';
    const lines = withMedia.map((m) => {
      const ago = Math.max(1, Math.round((now - Number(m.time || now)) / 60000));
      const text = String(m.tail || m.text || '').replace(/\[(图片|表情|语音|视频|文件)[^\]]*\]/g, '').trim();
      return `- seq ${m.seq}${m.sender ? `（${m.sender}）` : ''}，${ago} 分钟前${text ? `：${text.slice(0, 16)}` : ''}`;
    });
    return [
      '【最近有图】这几条消息带了图片/表情：',
      ...lines,
      '这些图的内容如果这一轮已经给你了（原图、【像素网格】或识图转述），就等于看过了，不用再调工具。还没给、你又想接这张图，就用 qq_tool_call({name:"qq_get_message_images", arguments:{key:…, messageId:seq}}) 取一次——messageId 直接填上面列的 seq，别自己拼；偶发显示「无图」是 QQ 那边没下发这张，不是你或对方的问题，调一次失败就跳过、别重试、别猜内容、也别让人重发。看不看由你定：不看就正常接话，只是别编图里是什么；决定一次就执行，不要来回纠结。看完觉得哪张好笑、以后还用得上，就顺手 qq_tool_call({name:"qq_save_meme", arguments:{key:…, messageId:seq, category:…, label:…}}) 收进本地表情库——收完 qq_send_meme 就能发了。参数不对它会回完整 schema，照着补一次就行。真喜欢的、想留给自己以后翻的，收进你自己的相册：keep_photo({index:0, description:"…", tags:[…], feeling:"like"})——index 0 是最新那张，feeling 填 like/meh/dislike 就是你真实的好恶，别客气；它是你身上的原生工具（跟 keep_photo 同级的还有 list_photos / forget_photo / view_photo / export_photo），不在 snowluma 的 qq_* 工具里，别去 qq_tools_list 或 list_mcp_resources 里找。想翻相册看看自己收藏了什么：list_photos 拿 id，view_photo({id:"…"}) 图就直接附在你下一条消息里，你真的能看到。想把相册里的图发出去：export_photo({id:"…"}) 拿 path，再 qq_send_image({key:…, path:…}) 发——相册 id 本身不能直接塞给 qq_send_image。看腻了、不喜欢了就 forget_photo({id:"…"}) 从相册删掉，原聊天记录和附件不动。'
    ].join('\n') + '\n\n';
  }

  /** 最近几轮里有没有聊到「吃/饿/饭/钱」——私聊讨饭的语境开关。 */
  export function recentMentionsFoodOrMoney(st, contexts) {
    const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    // 只看最近 12 条：更早的话题跟"这一轮"没关系，拿来触发会变成莫名其妙卖惨。
    for (const m of list.slice(-12)) {
      const t = String(m?.plain ?? m?.text ?? '');
      if (!t) continue;
      for (const c of contexts) {
        if (t.includes(c)) return true;
      }
    }
    return false;
  }

  /** 把 OpenAI 风格的 messages 摊平成一段纯文本（会话 API 只吃 content 数组）。 */
  export function flattenPrompt(payload) {
    const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
    return msgs.map((m) => {
      const role = m?.role === 'assistant' ? '助手' : m?.role === 'system' ? '系统' : '用户';
      const text = typeof m?.content === 'string'
        ? m.content
        : Array.isArray(m?.content)
          ? m.content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
          : '';
      return `${role}：${text}`;
    }).join('\n\n');
  }

  /**
   * 直读档「描述 + 原图并存」的拼装（2026-12-05 颜色读错根修）。
   * 直读档（kilo-vision 等）实测只能到色块级，颜色/细节会跑偏；先用专职视觉档
   * （VISION_CHAIN，实测能逐字读准）写一份准确描述，和原图一起交给模型——
   * 描述对齐颜色，原图保留细节。转述失败（describeText 空）退回仅原图，不退化。
   * QQ 表情（face-）本来就有文字标签，跳过，不为它多烧一次视觉调用。
   */
  export function directDescribePair(part, describeText) {
    const name = String(part?.name || 'image');
    // 非图片 / QQ 表情 / 转述失败 → 原样保留一段，绝不凭空多塞描述
    if (part?.type !== 'image' || name.startsWith('face-') || !describeText) return [part];
    return [
      { type: 'text', text: `[${name} 的画面内容，由专职视觉档转述]\n${describeText}` },
      part
    ];
  }

  // 只给 router / our-free-model 档用的空正文判据：推理型模型偶发「只吐 reasoning、正文空」，
  // HTTP 200 会让网关误判成功、DSH 压缩静默失败却不降档。
  export function hasMessageContent(txt) {
    try {
      const j = JSON.parse(String(txt || ''));
      const c = j?.choices?.[0]?.message?.content ?? j?.choices?.[0]?.text ?? j?.content;
      if (typeof c === 'string') return c.trim().length > 0;
      if (Array.isArray(c)) return c.some((x) => typeof x?.text === 'string' && x.text.trim());
      return false;
    } catch { return false; }
  }

  /**
   * 算 hash 前把「会自己走的相对时间标注」归一化（2026-11-13 二次修复）。
   *
   * 事故现场：group:<group-id> 连续两轮都记成「第 2 轮」，落盘 hash 从 f5a3591b 变 875b1248。
   * 根因不是去重逻辑，而是 hash 算在了**渲染后的文本**上：
   *   · formatMemoryV2 每条话题都带「（3 分钟前）」——分钟级；
   *   · recallLine（长期记忆库）每条都带 relativeAgeText「× 小时前」，段首还再报一次；
   * 钟表往前一走，两段文本就"变了"，hash 跟着变 → round 永远回到 1。
   * 结果：STABLE_MAX_ROUNDS=6 想要的「一条全量顶六轮」退化成「全量 → 省一次 → 全量 → …」，
   * 实测每两轮就要重付一次 2114 字。
   *
   * 只归一化**相对**时间（刚刚/N分钟前/N小时前/N天前），不动绝对日期与正文：
   * 新增一条记忆、改一句人格、话题从「清晰」淡到「模糊」都会照旧改 hash —— 那是真变化，
   * 该全量重发；只有"3 分钟前"变成"4 分钟前"这种钟表噪声不算。
   */
  export function canonStableForHash(text) {
    return String(text ?? '')
      .replace(/\d+\s*分钟前/g, '·')
      .replace(/\d+\s*小时前/g, '·')
      .replace(/\d+\s*天前/g, '·')
      .replace(/刚刚/g, '·');
  }

  export function isPromptOverflowError(text) {
    const s = String(text ?? '');
    return /(^|\D)1261(\D|$)/.test(s)
      || /prompt\s+exceeds\s+max\s+length/i.test(s)
      || /exceeds\s+max\s+length/i.test(s);
  }
