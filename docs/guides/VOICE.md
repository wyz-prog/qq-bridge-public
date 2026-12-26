# 语音系统（Voice）

qq-bridge 的 AI 发语音能力，由「桥接内核（本仓库 `src/voice-core.js` / `src/send-voice-lib.js`）+ 独立发语音工具（`../voice-tool/`）」两部分组成。内核负责路由、额度、审计与回读校验；独立工具负责把文本合成成语音、调用 SnowLuma 发送。

> 独立的「发语音」工具不在这里：它是仓库上一级的 `../voice-tool/`（`voice-cli.mjs` / `voice-gui.mjs` / `public/voice.html` / `发语音.cmd`）。图形界面双击上一级的「发语音-图形界面.cmd」即可打开。

## 图形界面（GUI）

双击上一级的 **`发语音-图形界面.cmd`**，会启动 `voice-gui.mjs`（一个本地小服务 + 浏览器 UI）。在界面里选群聊/私聊、选语音库里的音色、填要发的文字，点发送即可。它内部复用 `../qq-bridge/src/voice-core.js`，不复制实现。

命令行党用 **`voice-cli.mjs`**：

```
node voice-cli.mjs status     # 账号/token 自动发现 + 连通性
node voice-cli.mjs list       # 可发的群聊/私聊 + 语音库
node voice-cli.mjs            # 交互菜单
```

## AI 发语音默认是关的

语音功能**默认是关的**（`socialV2.voice.enabled` 与 `socialV2.tools.sendVoice` 出厂默认 `false`）。原因：语音是「开口说话」的强表达，比打字更亲密也更打扰，且要先准备好语音库与音色。打开方式：控制台 → 语音工具开关（`data-v2-tool="sendVoice"`）→ 同时开启 `voice.enabled` 与 `tools.sendVoice`。你自己手动发语音不受这个开关影响（操作者通道不被 `voice.enabled` 挡住），默认关闭时也能试发。

AI 侧用两个 MCP 工具表达语音能力：`qq_list_voices`（查语音库）、`qq_send_voice`（发语音条）。返回 `verified=true` 才代表这条语音确实落地，否则不要假装发了语音。

## 桥接侧守卫

- 路由：`/api/voice/send`、`/api/send/voice`、`/api/socialV2/send-voice`、`/api/voice/list`、`/api/socialV2/voices`。
- AI 通道受 `tools.sendVoice` 开关控制；操作者通道不受 `voice.enabled` 挡。
- 语音额度检查（`voiceBudgetCheck`）与记账（`voiceBudgetCommit`）分离；发送后回读校验（`verifyVoiceMessageSent`）确认落地；文件名审计（`assertOutboundAuditOk`）防越权。

## 详见

- 控制台调试面板：`public/console.html` 的语音库调试区（`id="voiceList"` / `id="voiceSendBtn"`）。
- 完整自检：`scripts/test-voice-system.mjs`、`scripts/test-voice.mjs`、`scripts/test-voice-gui.mjs`。
