# <img src="apps/studio-web/src/assets/reidom.svg" width="36" alt=""> Reidom

**一款可以自己编曲，也可以交给 AI 智能体操作的 MIDI 音乐工作站。**

[English](README.md) · [下载 Windows 版](https://github.com/kouryu339/reidom/releases/tag/v0.1.0) · [CLI 与 JavaScript](docs/cli-studio.md) · [接入智能体](docs/dual-agent-integration.md)

先弹出一段旋律，让 AI 试写几种鼓点和贝斯走向，再把喜欢的几小节留下来。Reidom 把这些改动写进轨道、片段和音符，你随时可以打开钢琴卷帘，亲手调整每个音。只想自己写歌，也可以不配置 AI。

![《Signal Bloom》的编排视图：12 小节、6 条轨道，时间轴上方显示段落和和弦](docs/images/arrangement.png)

**《Signal Bloom》** · [试听 32 秒](examples/signal-bloom.mp3?raw=true) · [查看示例工程](examples/signal-bloom.reidom)

听听吉他是怎么在第 5 小节加入的。到了第 7 小节，贝斯开始跳八度，军鼓从每小节第 3 拍改到第 2、4 拍。听起来像是加速了，其实整首曲子一直是 96 BPM。

## 选一个版本

目前提供 [Windows x64 预览版 v0.1.0](https://github.com/kouryu339/reidom/releases/tag/v0.1.0)。两个版本均未签名，请完整解压后再运行。

| 版本 | 适合什么场景 | 如何启动 |
| --- | --- | --- |
| [桌面版](https://github.com/kouryu339/reidom/releases/download/v0.1.0/Reidom-Desktop-0.1.0-windows-x64.zip) | 日常创作、管理作品、使用内置助手，或让外部智能体通过 MCP 编曲 | 双击 `Start-Reidom.cmd`。需要 WebView2，首次运行会下载并校验 Orbit Runtime。离线安装见包内 README。 |
| [CLI + Studio JS](https://github.com/kouryu339/reidom/releases/download/v0.1.0/Reidom-CLI-0.1.0-windows-x64.zip) | 从文件打开工程、批量渲染、用浏览器编辑，或把编曲界面嵌入自己的应用 | 在解压目录打开 PowerShell，无需启动 Tauri 或 Orbit 服务。 |

想直接打开截图中的曲子，把[示例工程原文件](examples/signal-bloom.reidom?raw=true)保存到 **CLI 解压目录**，文件名为 `signal-bloom.reidom`，然后运行：

```powershell
.\reidom.cmd serve .\signal-bloom.reidom --write
```

用浏览器打开终端打印的本机地址。链接含有会话凭据，请勿转发。**带上 `--write` 会保存到原文件**，只想先听听就去掉它。声音从运行 CLI 的电脑输出，按 Ctrl+C 停止服务。

## 试着改一句旋律

在「轨道」视图进入「手动编辑」，选中 Glass Lead 轨道上的 **First light** 片段，按 Enter。把最后一个音往下拖两个半音，听听接到 **High tide** 时的变化，再撤销对比。

![钢琴卷帘里的 First light 旋律，下方是每个音的力度](docs/images/piano-roll.png)

切到「乐谱」就能读同一段音乐。可以看合奏总谱，把多个声部合成钢琴双谱表，或只看钢琴轨。点击音符定位，放大查看细节，需要打印时再导出 PDF。

![合奏总谱：吉他在第 5 小节进入，和弦标在最下方](docs/images/score.png)

## 让智能体帮你编曲

桌面版可以使用内置助手，也可以点击标题栏的「接入智能体」，把安装提示词发给支持本地 stdio MCP 的客户端，例如 Codex 或 Claude Code。必要时重载客户端，调用 `reidom_status` 确认连接。使用过程中请保持 Reidom 桌面版运行。

可以在有贝斯轨的作品里试试：

> 保留旋律和和弦。只改第 7–10 小节的贝斯，让根音和高八度交替出现，第 10 小节最后一拍留空。其他轨道不要动。

内置助手只操作当前作品。**本机 MCP 可以访问整个桌面作品库**，请只连接可信客户端，并明确要修改的作品。手动编辑和录音期间，Reidom 会阻止 AI 写入当前作品。点「完成编辑」后再让它继续。

[接入指南](docs/dual-agent-integration.md) · [Reidom Skill](integrations/codex/skills/reidom/SKILL.md) · [编辑协议](contracts/project-edit.v1.json)

## 音色与转谱

- 示例使用内置音色。也可以导入 [SoundFont 和采样](docs/sound-library.md)，或使用 [VST3 乐器](docs/vst3-instruments.md)。
- 桌面版支持按需下载[本地转谱模型](docs/local-models.md)。独唱干声可以试 GAME，钢琴、吉他等独立乐器分轨可以试 Basic Pitch。转出的 MIDI 还可以在卷帘里修正。
- 想直接导出音频或 MIDI，停止 CLI 服务后运行：

```powershell
.\reidom.cmd render signal-bloom.reidom mix.wav
.\reidom.cmd midi signal-bloom.reidom parts.mid
```

## 开发与许可

桌面版与 CLI 共用 [Rust 宿主](crates/reidom-host/) 和 [JUCE 引擎](engine/)。引擎负责工程状态和编辑校验。桌面版管理作品库与 Orbit 服务，CLI 则打开指定文件。Studio JS 也能由自己的应用提供数据和命令回调。

[从源码构建](README.md#for-developers) · [嵌入 Studio JS](docs/cli-studio.md#js) · [架构](docs/architecture.md)

Reidom 自有源码采用 [Apache-2.0](LICENSE)。JUCE 使用 AGPLv3 或商业许可证，第三方依赖和音色保留各自的许可条款。详见[授权说明](docs/licensing.md)和 [NOTICE](NOTICE)。
