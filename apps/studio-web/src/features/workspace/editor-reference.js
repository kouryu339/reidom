export const shortcutGroups = [
  { title:"工程", keys:[["Ctrl+N / O / S","新建 / 最近作品 / 保存"],["Ctrl+K","搜索操作"],["Ctrl+Z / Ctrl+Shift+Z","撤销 / 重做"],["F1","查看快捷键"]] },
  { title:"走带", keys:[["空格","播放 / 暂停"],["Shift+空格","急停"],["Home","回到开头"],["Alt+左 / 右","上一个 / 下一个标记"]] },
  { title:"编排与钢琴卷帘", keys:[["Ctrl+A","全选当前编辑区"],["Ctrl+X / C / V","剪切 / 复制 / 粘贴"],["Ctrl+D","就地复制一份"],["Delete","删除选中项"],["Esc","取消选择"],["左 / 右","按网格移动"]] },
  { title:"编排", keys:[["S","在播放头分割片段"],["L","将选区设为循环"],["Ctrl+点击","多选片段"],["Alt+拖动","拖选时间范围"]] },
  { title:"钢琴卷帘", keys:[["Q","量化"],["上 / 下","移调半音"],["Shift+上 / 下","移调八度"],["Alt+拖动","暂时绕过吸附"]] },
];

const labels = {
  "tracks.add":"新建轨道", "tracks.delete":"删除轨道", "tracks.rename":"重命名轨道",
  "tracks.import_midi":"添加 MIDI 轨道",
  "tracks.set_instrument":"更换音源", "routes.set_state":"调整轨道", "effects.set_state":"调整效果",
  "master.set_state":"调整主输出", "song.set_structure":"调整段落或拍号",
  "song.duplicate_section":"复制段落及片段",
  "notes.add":"写入音符", "notes.delete":"删除音符", "notes.move":"移动音符", "notes.resize":"调整音符时值",
  "notes.transpose":"移调", "notes.quantize":"量化音符", "notes.batch_update":"批量修改音符",
  "notes.paste":"粘贴音符", "clips.add":"新建片段", "clips.create":"新建片段",
  "clips.move":"移动片段", "clips.delete":"删除片段", "clips.split":"分割片段", "clips.paste":"粘贴片段",
  "clips.insert_time":"插入轨道空白", "history.undo":"撤销", "history.redo":"重做", "document.edit":"编辑作品文档",
};

export function recentEdits(log, projectId) {
  if (log?.project_id !== projectId || !Array.isArray(log.entries)) return [];
  return log.entries.filter(entry => Number(entry.result_revision) > Number(entry.base_revision))
    .slice(-25).reverse().map(entry => ({
      title: Object.hasOwn(labels, entry.type) ? labels[entry.type] : entry.type === "transport.set_state"
        ? "调整走带或保存录音" : entry.type === "transport.panic" ? "急停并保存录音" : entry.type,
      revision: entry.result_revision,
      source: entry.source === "mcp" ? "外部智能体" : entry.source === "ai" ? "内置 AI" : entry.source === "device" ? "设备" : "手动",
    }));
}

export function openEditorReference({ kind, entries = [], returnFocus }) {
  if (document.querySelector("dialog[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog new-project-dialog editor-reference";
  dialog.setAttribute("aria-labelledby","editor-reference-title");
  const section = node("section");
  const title = node("h2", kind === "history" ? "编辑记录" : "快捷键");
  title.id = "editor-reference-title";
  section.append(title);
  if (kind === "history") {
    if (!entries.length) section.append(node("p","当前作品暂无可显示的编辑记录。"));
    else {
      const history = node("ol");
      for (const entry of entries) {
        const row = node("li");
        row.append(node("span",entry.title), node("small",`${entry.source} · 版本 ${entry.revision}`));
        history.append(row);
      }
      section.append(history);
    }
  } else {
    const shortcuts = node("div");
    shortcuts.className = "shortcut-reference-groups";
    for (const group of shortcutGroups) {
      const column = node("section");
      const list = node("dl");
      for (const [keys, label] of group.keys) {
        const key = node("dt");
        key.append(node("kbd",keys));
        list.append(key, node("dd",label));
      }
      column.append(node("h3",group.title),list);
      shortcuts.append(column);
    }
    section.append(shortcuts);
  }
  const close = node("button","关闭");
  close.type = "button";
  close.onclick = () => dialog.close();
  section.append(close);
  dialog.append(section);
  dialog.addEventListener("close",() => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus();
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  close.focus();
}

function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}
