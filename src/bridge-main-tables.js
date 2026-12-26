// main() 内的三张纯数据表搬出（无闭包依赖，可直接 export）

export const MEME_INTENT_ALIASES = {
  无语: ['teasing', 'confused', 'reply'],
  嫌弃: ['teasing'],
  白眼: ['teasing'],
  翻白眼: ['teasing'],
  小丑: ['teasing'],
  自嘲: ['teasing', 'sad'],
  嘲讽: ['teasing'],
  反讽: ['teasing'],
  笑死: ['happy', 'teasing'],
  好笑: ['happy', 'teasing'],
  开心: ['happy'],
  高兴: ['happy'],
  庆祝: ['happy'],
  赞: ['happy'],
  点赞: ['happy'],
  夸: ['happy', 'affection'],
  生气: ['angry'],
  愤怒: ['angry'],
  骂: ['angry'],
  委屈: ['sad'],
  难过: ['sad'],
  哭: ['sad'],
  伤心: ['sad'],
  摆烂: ['sad', 'sleep'],
  躺平: ['sad', 'sleep'],
  震惊: ['surprised'],
  吓: ['surprised'],
  害怕: ['surprised'],
  慌: ['surprised'],
  愣: ['confused'],
  问号: ['confused'],
  不懂: ['confused'],
  困惑: ['confused'],
  害羞: ['shy'],
  脸红: ['shy'],
  卖萌: ['shy', 'affection'],
  可爱: ['shy', 'affection'],
  喜欢: ['affection'],
  爱: ['affection'],
  抱抱: ['affection'],
  安慰: ['affection'],
  睡觉: ['sleep'],
  晚安: ['sleep'],
  困: ['sleep'],
  摸鱼: ['work', 'sleep'],
  加班: ['work'],
  上班: ['work'],
  工作: ['work'],
  吃: ['food'],
  饿: ['food'],
  馋: ['food'],
  喝: ['food'],
  钱: ['money'],
  红包: ['money'],
  富: ['money'],
  穷: ['money', 'sad'],
  打招呼: ['greeting'],
  嗨: ['greeting'],
  在吗: ['greeting'],
  冒泡: ['greeting'],
  早: ['greeting'],
  唱歌: ['entertainment'],
  跳舞: ['entertainment'],
  游戏: ['entertainment'],
  音乐: ['entertainment'],
  嗯: ['reply'],
  同意: ['reply'],
  拒绝: ['reply'],
  不行: ['reply'],
  摇头: ['reply']
};

export const QUOTA_PING_ENDPOINTS = {
  // 2026-12-14：WorkBuddy 走本机 /srv/WorkBuddy2API（codebuddy 反代，一账号一端口）。
  // 8789 号实测无 Authorization 也 200、3.9s 回「收到」；本地服务故 local:true 免凭据。
  workbuddy: { local: true, url: 'http://127.0.0.1:8789/v1/chat/completions' },
  longcat: { keyEnv: 'LONGCAT_API_KEY', url: 'https://api.longcat.chat/openai/v1/chat/completions' },
  zhipu: {
    keyEnv: 'ZHIPU_API_KEY',
    url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    // 智谱默认开思考，探针会被 reasoning 吃掉一堆 token；关掉才能真正做到「1 token」
    extraBody: { thinking: { type: 'disabled' } },
  },
  bailian: { keyEnv: 'BAILIAN_API_KEY', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' },
  modelscope: { keyEnv: 'MODELSCOPE_ACCESS_TOKEN', url: 'https://api-inference.modelscope.cn/v1/chat/completions' },
  // 2026-11-04 接 TokenHub 新人限免档。readCredential 会从 .dsh/.credentials.yaml 兜底读 key，
  // 所以不必重启守护进程也能探。逐档 1-token 探针用来盯「免费额度是否已耗尽」。
  tokenhub: { keyEnv: 'TOKENHUB_API_KEY', url: 'https://tokenhub.tencentmaas.com/v1/chat/completions' },
  // 2026-11-30 23:45（老大令「把那个 10 亿的也接一下」）：天翼星辰 Xing4.1-Preview，
  // 285B(激活17B)/1M 窗口/免费 10 亿 token 券。DSH 侧已注册（cordis.patch.yml > providers.teleai），
  // 桥接此前 config.json 里 0 次出现 —— 端点表没有它，任何链放进去都会被判 no-endpoint。
  // 模型默认开思考（reasoningEffort: low），摘要/杂活场景可接受；不要在这里写 extraBody，
  // 天翼的关思考参数名未实测确认，乱加会让整档 400。
  teleai: {
    keyEnv: 'TELEAI_API_KEY',
    url: 'https://api-maas.teleai.com.cn/v1/chat/completions',
    // 2026-11-30 23:58 对照实验（同一 prompt，max_tokens 512）：
    //   不带参数     → reasoning_content 1409 字符，正文被挤到额度边缘（小额度时正文直接为空）
    //   enable_thinking:false → 思考 0，正文正常
    // thinking:{type:'disabled'} 与 reasoning_effort:'none' 同样有效，取天翼原生字段。
    // 必须关：摘要/杂活是机械压缩，思考既浪费 10 亿额度，又会让 maxTokens 被 reasoning 吃掉 → 摘要截断。
    extraBody: { enable_thinking: false },
  },
};

export const WAKE_PRIORITY = {
  private: 100,
  // 私聊回合看门狗的补投：仅次于真实私聊消息，压过群聊一切原因（它是「已读不回」的最后一次救回）。
  privateWatchdog: 95,
  atMention: 90,
  // 「饭来了」（有人发红包）比普通提问还急：红包抢完就没了，晚一步连谢都没得谢。
  // 讨饭回合（beg）给同一档——它本身就是被额度拦下后改派的，不该被合并覆盖掉。
  feed: 85,
  beg: 85,
  question: 80,
  speaker: 75,
  nameMention: 70,
  keyword: 60,
  // 语音：有人在说话，比随机冒泡明确，但不及点名/关键词（那是有指向的）。
  voice: 55,
  anyMessage: 50,
  replyCheck: 40,
  // 兜底补投（wake-guard 发现未读压了十分钟以上没人应）：低于回复检查，
  // 任何真实消息都能合并掉它——它只是"别让这批未读烂在那儿"，不是新话题。
  staleUnread: 35,
  timeout: 30,
  proactiveCheck: 20,
  // 视频任务回执（画好了/没画成）：系统既成事实，不该被普通闲聊合并掉太久，
  // 但也不急到压过真实的点名/私聊。
  videoJobDone: 65,
  // 造表情回执（2026-11-15 异步化）：同类系统既成事实，压过普通闲聊但不抢真实点名。
  memeDone: 60,
  // 早安心跳：全天最低优先级——任何真实的消息/事务都能把它合并掉，它只是兜底。
  morningRitual: 15
};
