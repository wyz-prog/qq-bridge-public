# 数据备份与换机恢复（BACKUP_RESTORE.md）

> 2026-11-17 建立。目的只有一个：**换电脑不丢东西**。
> 相关文件：`scripts/backup.mjs`（打包）、`scripts/restore.mjs`（恢复）、
> `scripts/lib/zip.mjs`（零依赖 zip 读写）、`scripts/lib/upload.mjs`（上云四通道）、
> `scripts/lib/cloud-verify.mjs`（OneDrive 接手确认）、`scripts/backup-auto.bat`（可选的系统计划任务）。

---

## 一、现在是怎么自动备的

桥进程自带一个定时器（`src/bridge.js` 的 `startBackupLoop`）：

| 时机 | 打什么 | 默认策略 |
| --- | --- | --- |
| 启动后 2 分钟起，每 10 分钟查一次 | 距上次 hot 超过 `intervalMin`（默认 **120 分钟**）→ 打 hot | hot 留 48 份（约 4 天） |
| 同上 | 距上次 full 超过 `fullEveryDays`（默认 **1 天**）→ 打 full | 日包另留 14 份（约半个月） |

判断依据是**磁盘上最新包的 mtime**，不是内存变量——被 watchdog 重启也不会「一重启就备一次」。
**每次打包成功并校验通过后会自动上云**（见第三节），这一步在 `backup.mjs` 里，走定时器和手动打包都会触发。

为什么挂在桥里而不是 Windows 计划任务：

1. 装计划任务要 `schtasks` 权限，本机安全策略直接阻断（实测 `spawnSync schtasks EPERM`）；
2. 数据只在桥跑着的时候才变，桥停着的那段时间本来也没有新东西可丢。

代价：**桥长期不跑就完全不备份**。真要脱离桥，双击 `scripts/backup-auto.bat` 注册系统计划任务（hot 每 2 小时、full 每天 04:10）。

配置在 `config.json` 的 `backup` 段：

```json
"backup": { "enabled": true, "dir": "backups", "keep": 48, "keepDaily": 14, "intervalMin": 120, "fullEveryDays": 1 }
```

---

## 二、三种包的区别

| 模式 | 命令 | 内容 | 体积（实测） | 频率 |
| --- | --- | --- | --- | --- |
| hot | `node scripts/backup.mjs` | `config.json`、`constitution/`、`roles/`、`identity/`、`knowledge-base/`、`state/` | 源 16.4 MB → 2.8 MB | 每 2 小时 |
| full | `node scripts/backup.mjs --full` | hot + `src/` `scripts/` `docs/` `files/` `plugins/` `dsh/` `shared-dsh/` | 源 24.5 MB → 5.8 MB | 每天 |
| assets | `node scripts/backup.mjs --with-assets` | 再加 `assets/` `audio/` `bin/` | 数百 MB | 手动 |

**不进包**（刻意的）：`node_modules`（重装）、`tmp`、`logs`、`*.log` 与轮转的 `*.log.1`、`*.jsonl` 与 `*.jsonl.1`、`*.lock`/`*.pid`/`*.stamp`（带过去会让 ops 以为桥还在跑）、`*.bak-*`、媒体文件、`emotion.db-shm`（SQLite 会自动重建）。

**必须同包**：`state/emotion.db` 与 `state/emotion.db-wal`。备份时**不**做 checkpoint——那会和运行中的桥抢锁；恢复后 SQLite 自己 replay wal，所以别手动删 `-wal`。

**凭据（2026-11-23 加，用户选方案 A 明文入包）**：包内 `credentials/` 子目录，来自项目外的 11 个文件——AppleID 凭据、DSH 的 `.credentials.yaml` 与各 key、`secrets/`、DeepAI 网关 `.env`/`state.json`、WorkBuddy `mcp.json`。清单定义在 `backup.mjs` 的 `EXTERNAL_FILES`，原始路径写在包内 `credentials/_origins.json`。hot / full / assets 都带；缺文件只告警不阻断。**这些是明文且随包上云**，别把包转发给别人或公开链接。

---

## 三、上云：让包离开这台机器

本地备份只防「手滑删了 / 代码改坏了」，不防「硬盘挂了 / 电脑丢了 / 进水了」。
真正防灾要让包离开这台机器。`scripts/lib/upload.mjs` 做成**四通道可插拔**，配置改一行就能换，不锁死在某一家网盘上。

### 四条通道对比

| 通道 | 怎么传 | 前置条件 | 优点 | 代价 |
| --- | --- | --- | --- | --- |
| **onedrive**（当前默认） | 把包写进本机 OneDrive 同步目录，剩下的交给客户端 | 机器上装了 OneDrive 并登录 | 零 token、零依赖、零费用 | 本质是「文件夹同步」不是 API，看不到进度和错误码，只能靠包在不在目录里判断（客户端几秒到几分钟内传完） |
| **webdav** | 直接 HTTP PUT，Basic 认证 | 坚果云 / Nextcloud / 群晖 / alist 等任意 WebDAV | 通用、能拿到 HTTP 返回码确认成败 | 要填 url / 账号 / 密码 |
| **rclone** | 一条 `rclone copy` | 先装 rclone（单 exe 免安装）+ `rclone config` 授权一次 | 支持 70+ 后端（OneDrive / Google Drive / 阿里云盘 / 115 / S3 / B2…），可配 crypt 加密远端 | 多一个工具要维护 |
| **command** | 跑一条自定义命令，`{file}` `{name}` `{dir}` 会被替换 | 自己写好上传脚本 | 兜底方案，任何上面没覆盖的都能接 | 命令正确性自己负责 |

### 当前配置与实测

```json
"upload": {
  "enabled": true,
  "channel": "onedrive",
  "only": ["hot", "full"],
  "onedrive": { "dir": "${OneDrive}/qq-bridge-backup", "keepHot": 12, "keepDaily": 14, "verify": true, "verifyTimeoutSec": 30 }
}
```

- 同步目录：`/home/user\OneDrive\qq-bridge-backup\`，已实测上传多个包（hot 包约 2.9 MB / 个）。
- `only: ["hot","full"]`：assets 包几百 MB，默认不上云，要传就手动 `node scripts/backup.mjs --with-assets`。
- 云端保留：hot 留 12 份、daily/full 留 14 份。**只删本目录下匹配 `bridge-*.zip` / `daily-*.zip` 的文件**，不碰任何别的东西。
- `verify` / `verifyTimeoutSec`：接手确认开关与超时（见下节）。

### 接手确认：堵住 fire-and-forget 的盲区（2026-11-18）

文件夹同步本质是 fire-and-forget——代码把包写进目录后，只能看到「文件在」，看不到「客户端到底接没接手」。客户端没跑、同步被暂停、目录配错时，包会静静躺在本地目录里，日志却报「已上云」。这就是之前的盲区。

现在写包后会做**接手确认**（`scripts/lib/cloud-verify.mjs`）：轮询等待 OneDrive 把包转成云占位符。依据是 Windows Cloud Files API 的官方信号，本机实测确认：

| 阶段 | 文件属性 | 含义 |
| --- | --- | --- |
| 刚写入 | `0x20`（Archive） | 普通本地文件，客户端还没扫描到 |
| 客户端接手后（实测约 3 秒） | `0x420`（+ReparsePoint） | 已转成云占位符，进入同步管线 |

判断依据：占位符标记 `ReparsePoint`（0x400），并用 `fsutil` 的云文件标记 `0x9000601A` 二次确认。`--status` 会逐份显示接手状态（`✓` / `✗ 未接手` / `?`）：

```
接手确认（✓=OneDrive 已转云占位符；?=读不到属性）：
  ✓  bridge-hot-20261118-012044.zip  0x420
```

**明确边界（别误解）**：这证明的是「客户端已接手、文件进同步管线」，**不是「字节已 100% 落到微软服务器」**。要拿服务器级回执，需 Graph token（授权重）或解析占位符私有压缩块（客户端升级即失效），二者都违背"长期可靠"；真需要就改用 rclone / webdav 通道。

**失败不影响本地备份**：接手确认超时/失败只在日志标记「上云待确认」，不改退出码——本地包已落盘且校验过。关掉确认：`onedrive.verify=false`。

### 三条纪律（改动前先读）

1. **上传失败绝不影响本地备份**：包已经落盘且校验过，这里只负责「多一份异地」。失败只记一行日志，不改退出码。
2. **密码不写进 config.json**：WebDAV 密码优先走环境变量 `QQ_BRIDGE_WEBDAV_PASS`——因为 `config.json` 本身会被打包上云，密码写进去等于把钥匙放箱子里。
3. **先写 `.part` 再原子改名**：OneDrive 这类同步器盯着文件变化，直接写正式名有概率把半个包传上去；改名是原子操作，客户端只会看到成品。

### 关于「实时」

当前是**备份完成后自动上传**，不是「文件一改就传」的真·实时：hot 每 2 小时、full 每天各触发一次，传完才有云端副本。
OneDrive 客户端拿到成品包后会在几秒到几分钟内同步完。若需更密，把 `intervalMin` 调小（最低 15 分钟），代价是包和云端份数都变多。

### 换成别的通道

改 `config.json` 的 `backup.upload.channel`，填对应那一段即可。例如换坚果云 WebDAV：

```json
"channel": "webdav",
"webdav": { "url": "https://dav.jianguoyun.com/dav/qq-bridge", "user": "你的账号", "passEnv": "QQ_BRIDGE_WEBDAV_PASS" }
```

然后设环境变量 `QQ_BRIDGE_WEBDAV_PASS=你的应用密码`，跑 `node scripts/backup.mjs --upload-now <某个已有包>` 试传一次，确认成功再让定时任务接管。任何通道失败都能这样单独补传，不用重新打包。

---

## 四、换机恢复

```bash
# 1. 新机器：装 node（≥20），拉代码（或直接用 full 包里的 src/scripts）
cd /srv/qq-bridge
npm i                                    # 包里没有 node_modules，必须重装；postinstall 会打 snowluma 补丁
                                         # package.json / package-lock.json 已随包（2026-11-19 补），可直接 npm i

# 2. 把旧机器的包拷过来，先看看里面有什么
node scripts/restore.mjs --file /srv/backups\bridge-full-20261117-015417.zip --list

# 3. 恢复到新目录（不会碰现役目录）
node scripts/restore.mjs --file <zip> --to /srv/qq-bridge-data

# 4. 起桥
node scripts/ops.mjs status
node scripts/ops.mjs start
```

### 三道闸门（不是"解压就行"）

1. 目标目录**非空就拒绝**（除非 `--force`，那只覆盖同名文件，不删除多余文件）；
2. 目标目录**就是当前在用的项目目录**时拒绝——防止把旧包盖到活数据上；
3. 先解到旁边的 `.restore-<时间戳>` 临时目录，逐条校验 CRC 通过后才整体搬过去。失败时临时目录留着供排查，不会留下半个 `state/`。

包内每个路径都过 `isSafeEntryName()`：拒绝绝对路径、盘符、任何 `..` 段（zip slip）。

### 恢复后要注意

- `config.json` 里带着**旧机器的绝对路径**（`sessionCwd`、`dsh.baseUrl` 等），新机器目录不同的话先改；
- 如果备份时桥正在跑，最后几条情绪可能还在内存里没落盘——这是不 checkpoint 的代价，换来的是备份不会把线上弄挂。

- 凭据在包内 `credentials/`，**不会**自动恢复到原位置（分散在 `/srv/Apps`、`%USERPROFILE%\.dsh`、`%USERPROFILE%\.workbuddy`），按 `credentials/_origins.json` 逐个拷回；`secrets.dpapi` 只能由原机器原用户解密，换机后该文件失效，各渠道需重新登录。

---

## 五、为什么自己写 zip

试过两个系统工具，中文文件名都是坏的：

- **bsdtar**（`Windows\System32\tar.exe -a -c -f`）：写进包的是本机 ANSI 码页（GBK），且**不带** UTF-8 标志位（bit 11）；
- **PowerShell `Compress-Archive`**：实测同样写 GBK（`子目录` → `d7d3 c4bf c2bc`）。

两个都是「本机能用、换机出事」，正好违背备份的唯一目的。所以 `scripts/lib/zip.mjs` 手写了一份：文件名一律 UTF-8 且置 bit 11，只实现 deflate/store，无加密、无 zip64、无分卷。

> 排查提示：`tar -tf` 列出来像乱码，可能只是**管道输出被转成 GBK** 的显示假象。要判断包本身坏没坏，直接读中央目录的文件名字段原始字节（`zip.mjs` 的 `readZipIndex` 就是这么干的）。

---

## 六、常用命令

```bash
node scripts/backup.mjs                  # 手动打一份 hot（打完自动上云）
node scripts/backup.mjs --full           # 手动打一份 full
node scripts/backup.mjs --status         # 看已有备份（份数、体积、时间、云端同步目录）
node scripts/backup.mjs --json           # 机器可读
node scripts/backup.mjs --no-upload      # 这次只本地打包，不传云端
node scripts/backup.mjs --upload-now backups/bridge-hot-20261117-014325.zip   # 只补传一个已有包
node scripts/backup.mjs --install-schedule   # 装计划任务（本机被拦，改用 backup-auto.bat）

node scripts/restore.mjs --file <zip> --list        # 只看内容
node scripts/restore.mjs --file <zip> --to <dir> --dry-run   # 只检查不落盘
```

---

## 六·五、备份内容校验清单（2026-11-19 审计补）

换机前或改了 `backup.mjs` 白名单后，用 `restore.mjs --list` 对照，确认这些"丢了就出问题"的项都在包里：

| 类别 | 必带项 | 为什么 |
|---|---|---|
| 重建指令 | `package.json`、`package-lock.json`、`config.example.json` | 换机 `npm i` 的输入；2026-11-19 前从未进包（只剩 src 装不上依赖） |
| 配置 | `config.json`、`constitution/`、`roles/`、`identity/` | 人设 / 宪法层 / 身份，丢了大吉换个人 |
| 核心状态 | `state/emotion.db`、`state/diary.db`、`state/xiaoji-memory/`、`state/memory-library/`、`state/agents/`、`state/butler/` | 情绪 / 日记 / 小吉记忆 / 经验库 / 管家 |
| 状态型 jsonl | `persona-history.jsonl`、`intimacy-history.jsonl`、`food-ledger.jsonl`、`experience/history.jsonl`、`session-digest.jsonl`、`slang-session-summaries.jsonl` | 人格 / 亲密度 / 账本 / 经验 / 摘要 / 俚语增量——**无 DB 兜底或仅部分兜底**，2026-11-19 前被 `SKIP_ROTATED` 按扩展名误杀 |
| 代码 | `src/`、`scripts/` | 桥本体与运维脚本 |
| 凭据 | `credentials/`（以 `credentials/_origins.json` 为准） | 换机后免手动找回 Apple ID / 各 API key；**明文，仅限自用** |

**设计口径**：`backup.mjs` 的 `STATE_JSONL` 白名单放行的才进包，其余 `.jsonl`（`ops-audit` / `token-usage` / `tool-calls` / `config-change-log` 等审计流水）继续排除。新增"活状态"文件时，必须同步加进白名单，否则换机会丢。

---

## 七、已知限制

- 不支持 zip64：单包 > 4 GB 或条目 > 65534 会直接报错（assets 模式暂时够用）；
- `restore.mjs` 会把整包读进内存（几 MB 没问题，assets 包几百 MB 时要留意内存）；
- 上云是「备份后自动传」，不是文件级实时同步（见第三节「关于实时」）；
- OneDrive 通道的接手确认（见第三节）能证明「客户端已接管、进同步管线」，但**拿不到字节级服务器回执**——那需要 Graph token 或解析私有格式，都不够长期可靠。要铁证请改用 webdav / rclone 通道；
- 接手确认依赖 Windows 的 PowerShell + OneDrive 占位符机制；非 Windows 平台或 OneDrive 未启用按需文件时，会降级为 `state:unknown`（不影响本地备份）；
- 云端和本地都是同一份包：如果误删了本地目录又及时同步，云端那份也可能被一起删掉。重要节点建议把 `backups/` 再拷一份到 U 盘或另一台机器。
