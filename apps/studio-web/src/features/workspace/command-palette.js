import { t, locale } from "../../shared/i18n.js";
const actionKeys = {"new":"create","recent":"openRecent","save":"save","music-draft":"draft","track":"addTrack","clip":"addClip","midi-add":"addMidiTrack","midi-open":"openMidi","notes":"notes","properties":"properties","sound":"sound","midi-export":"midi","dawproject-export":"dawproject","wav-export":"wav","stems-export":"stems","rewind":"rewind","loop":"loopSelection","help":"help","vst3-render":"vstRender"};
actionKeys["score-export"]="scorePDF";
export function workspaceCommands({ hasProject, hasTracks, hasClips, hasTrack, hasSelectedClip, hasRange, playing, manual, canEdit, busy, native, reading=false }) {
  const item = (id, label, aliases, keys) => {
    const key = id === "mode" ? (manual ? "done" : "manual") : id === "play" ? (playing ? "pause" : "play") : actionKeys[id];
    return {id, label:locale() === "en" ? t(key) : label, aliases:aliases+" "+label, keys:keys==="空格"?t("space"):keys};
  };
  const choices = [];
  if (!busy) choices.push(item("new", "新建作品", "创建 新工程 new", "Ctrl+N"), item("recent", "打开最近作品", "项目库 工程 历史 open", "Ctrl+O"));
  if (!busy && hasProject) {
    choices.push(item("save", "保存作品", "存盘 保存工程 save", "Ctrl+S"));
    choices.push(item("music-draft", "绘制音乐草稿", "Codex 音乐素材 节奏网格 draft"));
    if (!reading) choices.push(item("mode", manual ? "完成编辑" : "进入手动编辑", "编辑模式 AI manual"));
    if (canEdit || !hasTracks) choices.push(item("track", "添加轨道", "新建音轨 合成器 音色 乐器 track"));
    if (canEdit && hasTrack) choices.push(item("clip", "在播放头新建片段", "新增 MIDI 片段 clip"));
    if (canEdit) {
      choices.push(item("midi-add", "添加 MIDI 轨道", "叠加 导入 MIDI import"));
      choices.push(item("midi-open", "将 MIDI 打开为新作品", "导入 MIDI 新工程 open"));
    }
    if (!reading && hasSelectedClip) choices.push(item("notes", "打开音符编辑器", "钢琴卷帘 片段 MIDI piano roll"));
    if (canEdit && hasSelectedClip) choices.push(item("properties", "查看片段属性", "片段名称 位置 长度 clip"));
    if (!reading && hasTrack) choices.push(item("sound", "打开轨道声音", "音源 混音 效果器 音色 sound"));
    if (hasTracks) choices.push(item("midi-export", "导出 MIDI", "下载 导出音符 export"));
    if (hasTracks) choices.push(item("score-export", "导出乐谱 PDF…", "钢琴 总谱 五线谱 pdf score piano"));
    if (hasTracks) choices.push(item("dawproject-export", "导出 DAWproject 编排", "交换 轨道 片段 export"));
    if (hasClips) {
      choices.push(item("wav-export", "导出音频…", "下载 导出音频 WAV MP3 FLAC export"));
      choices.push(item("stems-export", "导出分轨 WAV", "分开 单轨 音频 stems export"));
    }
    if (hasClips || playing) {
      choices.push(item("play", playing ? "暂停播放" : "播放作品", "试听 继续 play pause", "空格"));
      choices.push(item("rewind", "回到作品开头", "回到起点 返回开头 rewind", "Home"));
    }
    if (canEdit && (hasRange || hasSelectedClip)) choices.push(item("loop", "将选区设为循环", "循环播放 循环片段 loop", "L"));
  }
  choices.push(item("help", "查看快捷键", "操作指南 shortcut", "F1"));
  if (!busy && native) choices.push(item("vst3-render","使用 VST3 导出 WAV","插件 乐器 效果 处理 vst3"));
  return choices;
}

export function searchWorkspaceCommands(commands, query) {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return commands.filter(({ label, aliases, keys = "" }) => {
    const text = `${label} ${aliases} ${keys}`.toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
}

export function openCommandPalette({ getCommands, invoke, returnFocus = document.activeElement }) {
  if (document.querySelector("dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog app-dialog command-palette";
  dialog.setAttribute("aria-labelledby", "command-palette-title");
  dialog.innerHTML = `
    <header><h2 id="command-palette-title">${t("actions")}</h2><button type="button" data-close>${t("close")}</button></header>
    <input type="search" aria-label="${t("searchActions")}" placeholder="${t("searchActions")}">
    <div class="command-results" role="group" aria-label="${t("available")}"></div>
    <p class="command-empty" role="status" hidden>${t("noActions")}</p>`;
  const input = dialog.querySelector("input");
  const results = dialog.querySelector(".command-results");
  const empty = dialog.querySelector(".command-empty");
  let next = null;

  function choose(id) {
    next = id;
    dialog.close();
  }

  function render() {
    const commands = searchWorkspaceCommands(getCommands(), input.value);
    results.replaceChildren(...commands.map(command => {
      const button = document.createElement("button");
      button.type = "button";
      const label = document.createElement("span");
      label.textContent = command.label;
      button.append(label);
      if (command.keys) {
        const keys = document.createElement("kbd");
        keys.textContent = command.keys;
        button.append(keys);
      }
      button.onclick = () => choose(command.id);
      return button;
    }));
    empty.hidden = commands.length > 0;
    results.scrollTop = 0;
  }

  input.addEventListener("input", render);
  dialog.addEventListener("keydown", event => {
    const rows = Array.from(results.children);
    const index = rows.indexOf(document.activeElement);
    if (event.key === "Enter" && event.target === input && !event.isComposing) {
      event.preventDefault();
      rows[0]?.click();
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.target !== input && index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) input.focus();
    else rows[index < 0 && event.key === "ArrowUp" ? rows.length - 1 :
      Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  });
  dialog.querySelector("[data-close]").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    if (next && getCommands().some(command => command.id === next)) void invoke(next);
  }, { once: true });
  render();
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}
