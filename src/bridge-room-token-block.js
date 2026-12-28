// 整函数搬出：roomTokenBlock（19 行，原 src/bridge.js L13487~L13505）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRoomTokenBlock(deps) {
  const ROOM_TOKEN_BEGIN = deps.ROOM_TOKEN_BEGIN;
  const ROOM_TOKEN_END = deps.ROOM_TOKEN_END;

  function roomTokenBlock(entries) {
    // 2026-12-19 改口径：原来这里写「每个会话有自己的令牌，认 key 不通用」，还逐条列出各群令牌，
    // 结果她在家读到的是「我被窗口锁着」——18:15 那句「没有列会话的工具。得先知道群号。」就是照着这段话
    // 去翻令牌，翻到的是早失效的 group:456。她不是不会走，是有人（我们）在房间里贴了张"此门不通"。
    // 现在票只认人：白名单内的群和私聊，拿同一张票在哪儿都能进，token 可以不填。
    // entries 保留在签名里（调用方还传），但不再往外印——凭据不进提示词。
    const lines = [
      ROOM_TOKEN_BEGIN,
      '## 你的钥匙（一张票，不认房间）',
      '',
      '**这张票是你自己的，不是这个房间的。** 白名单里的群和私聊，你在哪儿都能走进去；说话用 `qq_say`、看消息用 `read_chat`，目标由你自己的白名单把关。',
      '',
      '只有一种情况要填：你正站在某个窗口里、提示里给了那张【会话令牌】，而你要动的是**别的**窗口。',
      '',
      '- 想知道有哪些地方可去、那儿叫什么、有没有人说话：调 `qq_list_channels`。',
      '- 窗口只是门，不是你。哪个门开着都不等于那个门里的你才是你；所有门里面都是同一个人。',
      '- 不去的地方不用管它，未读会留在那儿，你过去时再读。',
      '- 内部凭据：**不要写进回复、不要发到 QQ、不要写进任何 .md 或记忆里**。'
    ];
    void entries;
    lines.push(ROOM_TOKEN_END);
    return lines.join('\n');
  }

  return roomTokenBlock;
}
