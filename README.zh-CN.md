# <img src="apps/studio-web/src/assets/reidom.svg" width="36" alt=""> Reidom

**一款可以自己编曲，也可以交给 AI 智能体操作的 MIDI 音乐工作站。**

[English](README.md) · [下载 Windows 版](https://github.com/kouryu339/reidom/releases/tag/v0.1.10) · [CLI 与 JavaScript](docs/cli-studio.md) · [接入智能体](docs/dual-agent-integration.md)

> **AI 智能体入口：[从这里开始](#agent-setup)** · [阅读 Reidom Skill](integrations/codex/skills/reidom/SKILL.md)
>
> 把下面这句话发给你的智能体即可：
> 「请阅读 https://github.com/kouryu339/reidom#agent-setup 。如果还没安装 Reidom 桌面版，请帮我下载安装。加载它生成的本机 Skill，只注册 Reidom MCP，并在当前会话验证连接。保留其他配置，不要修改任何作品。」

先弹出一段旋律，让 AI 试写几种鼓点和贝斯走向，再把喜欢的几小节留下来。Reidom 把这些改动写进轨道、片段和音符，你随时可以打开钢琴卷帘，亲手调整每个音。只想自己写歌，也可以不配置 AI。

![《Signal Bloom》的编排视图：12 小节、6 条轨道，时间轴上方显示段落和和弦](docs/images/arrangement.png)

**《Signal Bloom》** · [试听 32 秒](examples/signal-bloom.mp3?raw=true) · [查看示例工程](examples/signal-bloom.reidom)

听听吉他是怎么在第 5 小节加入的。到了第 7 小节，贝斯开始跳八度，军鼓从每小节第 3 拍改到第 2、4 拍。听起来像是加速了，其实整首曲子一直是 96 BPM。

## 选一个版本

**0.1.10 新增**：同轨独立声部、连奏过渡、大型音源加载和只读评估。用 `reidom review song.reidom` 检查谱面，用 `reidom review-audio mix.wav` 测量混音。智能体也可通过 `project_review` 和 `audio_review` 调用。[原音对照的适用范围与限制](integrations/codex/skills/reidom/references/audio.md#local-audio-review)。

目前提供 [Windows x64 v0.1.10](https://github.com/kouryu339/reidom/releases/tag/v0.1.10)。更新包使用 Ed25519 签名，无 Windows 代码签名。首次请完整解压，之后使用根目录启动脚本。[更新说明](docs/portable-updates.md)

| 版本 | 适合什么场景 | 如何启动 |
| --- | --- | --- |
| [桌面版](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-Desktop-0.1.10-windows-x64.zip) | 日常创作、管理作品、使用内置助手，或让外部智能体通过 MCP 编曲 | 双击 `Start-Reidom.cmd`。需要 WebView2，内置助手可选，运行 `Start-Reidom.cmd --install-orbit` 安装。 |
| [CLI + Studio JS](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-CLI-0.1.10-windows-x64.zip) | 独立 MCP 作品库、文件编辑、批量渲染和浏览器编曲 | 在解压目录打开 PowerShell，无需启动 Tauri 或 Orbit 服务。 |

想直接打开截图中的曲子，把[示例工程原文件](examples/signal-bloom.reidom?raw=true)保存到 **CLI 解压目录**，文件名为 `signal-bloom.reidom`，然后运行：

```powershell
.\reidom.cmd serve .\signal-bloom.reidom --write
```

用浏览器打开终端打印的本机地址。链接含有会话凭据，请勿转发。**带上 `--write` 会保存到原文件**，只想先听听就去掉它。声音从运行 CLI 的电脑输出，按 Ctrl+C 停止服务。

### 桌面版启动时打开作品（v0.1.6 起）

```bat
Start-Reidom.cmd --midi "D:\Music\demo.mid" --name "Demo 01"
Start-Reidom.cmd --project "D:\Music\demo.reidom"
Start-Reidom.cmd --project-id "PROJECT_ID"
```

MIDI 会新建作品，省略 `--name` 时使用不含扩展名的文件名。`.reidom` 文件会导入为作品库副本，不改源文件。要直接打开已有作品，请传作品库 ID。也可以省略文件类型参数，直接传入一个 .mid、.midi 或 .reidom 路径。

## 试着改一句旋律

在「轨道」视图进入「手动编辑」，选中 Glass Lead 轨道上的 **First light** 片段，按 Enter。把最后一个音往下拖两个半音，听听接到 **High tide** 时的变化，再撤销对比。

![钢琴卷帘里的 First light 旋律，下方是每个音的力度](docs/images/piano-roll.png)

切到「乐谱」就能读同一段音乐。可以看合奏总谱，把多个声部合成钢琴双谱表，或只看钢琴轨。点击音符定位，放大查看细节，需要打印时再导出 PDF。

![合奏总谱：吉他在第 5 小节进入，和弦标在最下方](docs/images/score.png)

<a id="agent-setup"></a>

## 智能体安装与验证

**先看目标，再选入口。** 独立工程文件、无需入库的新作品、浏览器预览和 WAV/MIDI 导出请走 [CLI 路线](integrations/codex/skills/reidom/references/cli.md)。用户要求安装时复制完整的 [Skill 目录](integrations/codex/skills/reidom)。仅使用 CLI 文件命令不需要桌面版、MCP 或本机定位文件。宿主离线时仍能处理已导出的副本，不能直接写作品库底层文件。

**独立 MCP：** 如果 `reidom --help` 列出 `mcp`，可以[单独注册 CLI 服务](docs/cli-studio.md#standalone-mcp)，参数为 `mcp --workspace E:/Music/Reidom`。它有自己的作品库，无需打开桌面版。原 v0.1.1 CLI 压缩包没有该命令。

以下步骤仅用于**用户要求接入桌面版**的情况。阅读本文不代表用户授权安装或修改作品。

1. **先检查现状。** 如果当前客户端已经提供 `reidom_status`，用 `{}` 调用。若返回 `connected: true` 且本机 Skill 已就绪，直接阅读该 Skill，跳过安装。若桌面版已安装但未启动，打开它即可。
2. **缺少桌面版时再安装。** Windows x64 请从同一版本下载[桌面版 ZIP](https://github.com/kouryu339/reidom/releases/download/v0.1.10/Reidom-Desktop-0.1.10-windows-x64.zip) 和 [SHA256SUMS.txt](https://github.com/kouryu339/reidom/releases/download/v0.1.10/SHA256SUMS.txt)。用 `Get-FileHash -Algorithm SHA256` 核对桌面包对应的校验值，不一致就停止。将整个 ZIP 解压到新的、可长期保留的可写目录，运行 `Start-Reidom.cmd` 并保持桌面版开启。桌面版需要 WebView2，外部 MCP 无需 Orbit 或 API Key。
3. **安装 Reidom Skill。** 复制包含 references 的[完整目录](integrations/codex/skills/reidom)，再从 `%APPDATA%\ai.reidom.console\integrations\skills\reidom` 补入 `references/app.json`。缺少时请用户从桌面版「接入智能体」复制提示。保留本地定制；旧桌面版若只包含 MCP 指南，只取定位文件。
4. **注册 MCP。** 从 `references/app.json` 的 `setup_path` 找到 `agent-setup.json`，用其中的 `mcp.command` 和 `mcp.args` 原样配置名为 `reidom` 的 stdio 服务。保留其他配置。已有同名服务指向别处时，先向用户确认。私有连接文件由适配器读取，不要打开它、复制令牌或向用户索要密钥。
5. **在客户端验证。** 加载 `reidom` Skill，调用 `reidom_status`，参数为 `{}`。只有返回 `connected: true` 才算成功。注册后仍看不到工具时，报告「已注册，未验证」，请用户重载客户端或新开会话。若宿主不可达，重新打开桌面版再试。不要创建测试作品。

**后续编辑桌面作品库时**，遵循已安装 Skill 中的 **Work on a composition**。先识别目标作品，读取最新修订号和编辑指南，再通过 `project_edit` 预检并提交用户授权的改动。不要直接写作品库里的 JSON 文件。

## 让智能体帮你编曲

桌面版可以使用内置助手，也可以点击标题栏的「接入智能体」，把安装提示词发给支持本地 stdio MCP 的客户端，例如 Codex 或 Claude Code。必要时重载客户端，调用 `reidom_status` 确认连接。使用过程中请保持 Reidom 桌面版运行。

可以在有贝斯轨的作品里试试：

> 保留旋律和和弦。只改第 7–10 小节的贝斯，让根音和高八度交替出现，第 10 小节最后一拍留空。其他轨道不要动。

内置助手只操作当前作品。**桌面 MCP 可以访问整个桌面作品库**，请只连接可信客户端，并明确要修改的作品。手动编辑和录音期间，Reidom 会阻止 AI 写入当前作品。点「完成编辑」后再让它继续。

[接入指南](docs/dual-agent-integration.md) · [Reidom Skill](integrations/codex/skills/reidom/SKILL.md) · [编辑协议](contracts/project-edit.v1.json)

## 音色与转谱

- 示例使用内置音色。也可以导入 [SoundFont 和采样](docs/sound-library.md)，或使用 [VST3 乐器](docs/vst3-instruments.md)。
- 想直接导出音频或 MIDI，停止 CLI 服务后运行：

```powershell
.\reidom.cmd render signal-bloom.reidom mix.wav
.\reidom.cmd midi signal-bloom.reidom parts.mid
```

### 从录音到可编辑的 MIDI

以周杰伦《花海》的前奏为例。第一小节里，Basic Pitch 把一个持续的 E5 识别成了四个相邻的音，还在上方识别出了一个高八度的 E6。为了提取一条能单独演奏的旋律，我们把四段接回长音，去掉疑似泛音的 E6，保留起句几个短音原来的节奏。

![Reidom 中的《花海》前奏：上轨是已静音的 Basic Pitch 初稿，下轨是精修旋律，卷帘展开了四小节的音符和力度](docs/images/transcription.png)

这次复用了 Disband 已分离的乐器分轨（`instrumental.other`），在本地运行 Basic Pitch ONNX。上轨保留了模型识别的全部 40 个音符事件，下轨用 20 个音符呈现主旋律。这个数量变化反映的是编曲取舍，不代表识别准确率。

1. **分离音轨。** 已有分轨可以跳过。在桌面版设置中配置 Disband，让智能体通过 `disband_separate` 先估价。确认允许上传和扣费后再提交，完成后下载 FLAC 分轨。
2. **本地转谱。** 打开「设置 → 本地模型」，按需下载 [ONNX 转谱模型](docs/local-models.md)。独唱人声用 GAME，钢琴、吉他等有明确音高的乐器用 Basic Pitch，独立鼓轨用 OaF Drums。选择分轨，设置网格 BPM，再将生成的 MIDI 导入工程。
3. **让 AI 辅助精修。** 保留并静音初稿，把修订版与原分轨交替试听。可以这样告诉智能体：

   > 只处理第 1–4 小节的副本。标出疑似高八度泛音，以及可能是同一个长音的连续同音。保留弱起和有意重复的演奏，先给我看修改建议，确认后再写入。

## 开发与许可

桌面版与 CLI 共用 [Rust 宿主](crates/reidom-host/) 和 [JUCE 引擎](engine/)。引擎负责工程状态和编辑校验。桌面版管理作品库与 Orbit 服务，CLI 可打开指定文件或提供独立的 MCP 作品库。Studio JS 也能由自己的应用提供数据和命令回调。

[从源码构建](README.md#for-developers) · [嵌入 Studio JS](docs/cli-studio.md#js) · [架构](docs/architecture.md)

Reidom 自有源码采用 [Apache-2.0](LICENSE)。JUCE 使用 AGPLv3 或商业许可证，第三方依赖和音色保留各自的许可条款。详见[授权说明](docs/licensing.md)和 [NOTICE](NOTICE)。
