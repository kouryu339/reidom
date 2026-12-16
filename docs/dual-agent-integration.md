# Reidom 双入口 AI

内置 Orbit 和外部智能体共用 JUCE 的文档校验与编辑逻辑。Orbit 仍只操作当前会话的作品；本机 MCP 可编辑整个作品库。

需要处理独立 `.reidom` 文件或导出 WAV / MIDI 时，先走 [CLI 路线](../integrations/codex/skills/reidom/references/cli.md)，无需连接桌面版。若要无头 MCP，先确认 `reidom --help` 包含 `mcp`，按[独立工作区配置](cli-studio.md#standalone-mcp)单独注册 `reidom-cli`。用 `reidom_status` 核对 host 和 workspace。两个作品库不自动同步。以下接入流程仅适用于桌面作品库。

## 一次接入

1. 点击标题栏右侧的「接入智能体」叠牌按钮，复制同一份安装提示词，发给你使用的、支持本地 stdio MCP 的 AI 工具。无需在 Reidom 内选择客户端或先打开作品，也无需 API key。
2. 智能体按 Skill 说明复制完整目录并保留 `references/app.json`，从它找到稳定的 `agent-setup.json`。按清单中的命令和参数配置 `reidom` stdio 服务，保留其他 MCP 配置。
3. 调用 `reidom_status` 验证宿主实际可达。本机客户端如果尚未加载新配置，需要刷新或打开新会话。复制提示词和注册配置都不修改作品。

切换作品或重启 Reidom 不需要重新安装。客户端每次调用读取私有连接文件中的当前端点和凭据。不要把凭据文件粘贴到会话。此前按作品注册过旧版 MCP 的用户，需要按新版提示词替换那一条注册。

## 读取与编辑

需要把用户画的草稿交给外部客户端时，在 Reidom 的「编辑 → 操作 → 绘制音乐草稿」（或 Ctrl+K）中画完音符或节奏，点「复制给 Codex」并粘贴到对话。复制内容包含拍号、速度、音符或节奏以及保留选项，不会发送内置会话，也不会改工程。

`project_create` 新建并保存空白 4/4 作品，不切换当前作品。传 `name`、32 位小写十六进制 UUID 格式的 `request_id`，以及可选的 `tempo`（默认 120 BPM）。同一请求重试返回已创建的作品，不会重复创建。

| 目标 | 用文件工具读取 | 提交 |
|---|---|---|
| 当前作品 | 接入清单的 `active_project_view`（`current.json`） | 传实时版本和编辑代数 |
| 后台作品 | `library_index` → 对应 `archive_path` 的 `document.project` | 传存档版本，`edit_epoch: 0` |

外部 stdio 调用转成 gRPC `ProjectEdit`；内置 Orbit 仍用 GrepJson 和 `edit_json`。两条入口共用 [编辑字段](../contracts/project-edit.v1.json) 与 [编辑指南](../contracts/project-editing-guide.v1.json)。用 `mode: "validate"` 可做不落盘的预检。作品从后台变为当前作品时，旧的后台预检结果不能用于提交。

编辑、打开和保存由宿主串行执行。编辑后台作品只对目标存档应用变更，不切换实时工程，也不重置当前播放、选区或撤销记录。作品库保留最近 128 条外部编辑记录和上一份存档；当最新存档正是一次后台提交，打开作品可在手动编辑模式撤销该批。恢复上次工程时优先使用库中更新的版本，不用旧自动恢复覆盖 MCP 提交。

## 边界与验收

- 手动编辑和录音期间宿主拦截 AI 写入；版本冲突时重新读取同一目标，不盲重试或换请求 ID 重放。
- App 未运行则无法编辑。引擎和服务只监听回环地址，凭据与安装提示分离；Reidom 不替用户写客户端全局配置。本机接入不授予任意文件、加载插件或执行进程的权限。
- 运行 `scripts/smoke-midi-tools.py`，用临时作品和端口验收真实 Orbit、打包后的 stdio、当前/后台提交、播放隔离、撤销、冲突、恢复与重连，不发送真实模型请求。
