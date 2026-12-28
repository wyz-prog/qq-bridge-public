# 补丁：`message segment array entries must be objects with a non-empty string type`

> 状态：**已应用并生效**（2026-10-28 19:44:28 写入，19:44:47 桥接重启加载）。
>
> 应用方式说明：`src/bridge.js` 原被 `2026-10-27-22-02-32` 与 `2026-10-27-23-02-32` 两个工作区以 `auto-hook:Edit` 共同持有（同一条 lease 条目，`heartbeatAt 19:32 / ttlMin 120` → 到期 21:32）。本区 `acquire` 被拒后**报用户确认**，用户明确选择「现在就改」，遂按既有 override 惯例（备份 `coord/leases.json.bak-override-*` → 摘除该文件的占用条目 → `coord.js log` 留痕）解除占用后修改。改动范围仅 `src/bridge.js:10381-10410` 的 `buildSdkOutSegments` 区，与对方 19:29 落地的 1261 自愈区（约 5000-5100 行）零重叠。
>
> 备份：`src/bridge.js.bak-segfix-20261028-194423`。

## 一、现象

`state/bridge.log` 今天两条，**跨群聊和私聊，说明不是偶发**：

```
19:25:55 QQ 发送失败 (private:&lt;私聊号&gt;): message segment array entries must be objects with a non-empty string type
19:32:50 QQ 发送失败 (group:&lt;群号&gt;):   message segment array entries must be objects with a non-empty string type
```

错误由 SnowLuma 侧抛（桥接源码里 grep 不到这句）。**凡是走 SDK 的发送全挂** —— 一代转发、错误提示、非工具路径回复都发不出去；二代工具发送走裸 OneBot HTTP，所以日志里仍能看到「工具统一发送：成功 1/1 条」，容易误判成偶发。

## 二、根因（第一次判断错了，这里是实测结论）

`@snowluma/sdk` **1.14.20** 的 `text()` / `face()` 返回 **`MessageChain` 实例**，既不是单段也不是数组：

```
text('x')  →  MessageChain  { length: 1, [Symbol.iterator]: fn, ... }
Array.isArray(text('x')) === false
text('x')[0] === undefined          ← 有 length 却不是数组，索引取不到
JSON.stringify(text('x')) === '[{"type":"text","data":{"text":"x"}}]'   ← 有 toJSON，看着像数组
```

而 `buildSdkOutSegments()`（约 10381 行）用 `push` 把它塞进普通数组：

```js
const segs = [];
segs.push(face(Number(part.id)));   // segs = [ MessageChain ]  ← 元素没有 type 字段
```

`MessageChain` 没有 `type` 属性 → SnowLuma 校验报 “entries must be objects with a non-empty string type”。

**反证**：约 6668 行 `bot.sendPrivateMessage(id, text(safeMessage))` 把 `text()` 返回值**直接**当消息发，这条路一直正常 —— SDK 期望的就是 `MessageChain`（或段数组），错的是中间那层 `push`。

## 三、改动（1 个 helper + 3 行）

在 `function buildSdkOutSegments(rawMessage) {` **之前**插入：

```js
  // @snowluma/sdk 的 text()/face() 返回 MessageChain（可迭代、有 length 但无索引），
  // 不是段对象。直接 push 会得到一个没有 type 字段的容器 → SnowLuma 抛
  // "message segment array entries must be objects with a non-empty string type"。
  // 用 Array.from 拆成 plain 段；同时容忍旧版返回单段对象。
  function pushSegs(segs, made) {
    if (!made) return;
    const list = Array.isArray(made) ? made : Array.from(made);
    for (const seg of list) {
      if (seg && typeof seg === 'object' && typeof seg.type === 'string' && seg.type) segs.push(seg);
    }
  }
```

三处替换（10385 / 10386 / 10388）：

```js
      if (part.kind === 'face') pushSegs(segs, face(Number(part.id)));
      else if (String(part.text ?? '') !== '') pushSegs(segs, text(escapeCqText(part.text)));
    }
    if (segs.length === 0) segs.push({ type: 'text', data: { text: '' } });
```

注意第 3 行：原来写的是 `segs.push(text(''))`，空链经 `Array.from` 会得到 `[]`，兜底等于没兜 —— 所以改成直接塞 plain 段。

## 四、验证（已做，进程外，未发消息）

用 SDK 真实返回值 + 目标错误文本跑改造前后对比：

| 版本 | 段数 | 全部是合法对象 |
|---|---|---|
| 改造前 | 3 | ❌ 元素是 MessageChain，序列化后 `[[{...}],[{...}]]` 嵌套 |
| 改造后 | 3 | ✅ `text → face → text`，每段 `type` 为非空字符串 |
| 空文本兜底 | 1 | ✅ |

剩余验证：`node --check src/bridge.js`；重启桥接后触发一次 sendToQQ，`bridge.log` 不再出现该错误。

### 应用后实测（2026-10-28 19:47）

1. 从**文件真实源码**中切出 `pushSdkSegs` + `buildSdkOutSegments`（仅把 `splitFaceText` 换桩），用真实 `@snowluma/sdk` 跑四组：普通中文 / 带 `{"code":"1261"}` 花括号引号 / `[[face:微笑]]` 混排 / 空字符串 —— **全部产出合法段**（1、1、2、1 段）。
2. `node --check src/bridge.js` 通过。
3. 桥接 19:44:47 重启，`connected/accountOnline/dshReady` 全 true，心跳恢复收群消息。
4. `state/bridge.log` 中该错误仅剩 19:25:55、19:32:50 两条历史记录（均早于修复），重启后无新增。
5. 文件 mtime `19:44:28` 早于进程启动 `19:44:47`，确认跑的是新代码。

## 五、影响面

- 只影响 `sendToQQ()`（约 10392，一代发送的唯一出口）；
- `onebotSend()` / 二代工具发送走裸 HTTP，不经 `buildSdkOutSegments`，不受影响；
- `[[face:xx]]` 链路（`protectFaceTags` → `splitForQQ` → `restoreFaceTags`）不变。

## 六、顺带发现

`MessageChain` 自带链式构建器（`text/face/at/image/...`、`append`、`toArray`、`toSegments`、`build`）。
若以后要重写这一段，更地道的写法是直接用链式 API 拼一条 `MessageChain` 交给 `sendPrivateMessage`，
省掉 `buildSdkOutSegments` 这层手工数组。但改动面更大，本次不动。
