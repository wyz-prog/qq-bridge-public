# Changelog

只记对外可见的变化。本副本（`qq-bridge-public`）是开发仓的只读镜像，`main` 每次导出都会被强制覆盖，
所以这里按日期记，不按版本号翻页。桥接引擎本体当前版本见 `package.json`；六个可独立安装的工具各自发版，
版本以 npm 上的为准，不在本文件里追。

## 2026-12-27

**仓库门面**

- 补上 `CONTRIBUTING.md`、`SECURITY.md` 和本文件。这三份此前只存在于作者本机、没进版本库，
  而公开副本是按版本库里跟踪的文件导出的——所以访客点进来只看到 README，
  想提 issue、想报漏洞、想知道「这项目还在动吗」都无从下手。
- `CONTRIBUTING.md` 开头现在明说本仓是只读镜像、直接改本仓的 PR 不会被合并（下次导出即覆盖），
  免得外部贡献者白写一版 diff。

**六个 npm 工具**

- 每个包在 npm 上的页面现在有指向完整英文 README 的绝对链接。此前只有一行 `*English:*` 摘要，
  摘要里的链接是相对路径，在 npm 页面上点不开——等于英文文档写好了没人到得了。
- 六个包的英文 README 补齐（`privacy-scan` / `git-guards` / `coverage-ratchet` /
  `test-teeth` / `json-parse-gate` / `spawn-safety`）。英文页都如实写明**命令行输出目前是中文**，
  判定请以退出码为准。

## 2026-12-26

**首次公开发布**

- 六个零配置闸：`privacy-scan`（密钥/手机号/邮箱）、`git-guards`（提交前五道 git 检查）、
  `coverage-ratchet`（覆盖率只许涨）、`test-teeth`（变异测试，验证测试真能咬人）、
  `json-parse-gate`（JSON 与配置项校验）、`spawn-safety`（起子进程前先判存在）。
- 每个都能单独用；`npx git-guards` 一次跑其中五道。装完不配置也能跑，配置是选填。
