import { draftBar, DRAFT_SOUNDS, MAX_MUSIC_NOTES, musicMessage } from "./music-material.js";
import { draftLayout, gridPoint, paintDraft } from "./music-grid.js";
import { openChooser } from "../effects/track-vst3.js";
import {findInstruments,instrumentFamilies} from "../audio/instrument-catalog.js";
import { practiceIcon } from "./practice-icons.js";
import { bindPracticeRecorder } from "./practice-recorder.js";
import { locale, t } from "../../shared/i18n.js";
import { bindNoteLength } from "../../shared/note-length-control.js";
import { MIN_NOTE_BEATS, magneticDelta, isDragLength, lastGridStart, noteLength, setNoteGridOptions } from "../../shared/note-time.js";
import { bindPlayheadDrag } from "../../shared/playhead-drag.js";
import {phraseText,readPhrase} from "../../shared/note-transfer.js";

export function openMusicDraft({ initial, audition, attach, trigger, isCurrent, onAttached, standalone = false, canAttach = true, sounds, excerpt, onSave }) {
  if (document.querySelector("dialog[open]")) return;
  const draft = structuredClone(initial);
  const dialog = document.createElement("dialog");
  dialog.className = "music-draft-dialog";
  dialog.setAttribute("aria-labelledby", "music-draft-title");
  dialog.innerHTML = `
    <header class="music-draft-heading">
      <h2 id="music-draft-title">${standalone ? t("practiceRoom") : t("draftTitle")}</h2>
      <div class="practice-heading-actions">
        ${excerpt ? `<button type="button" data-excerpt aria-pressed="false">${t("practiceListenProject")}</button>` : ""}
        <button type="button" data-close aria-label="${t("close")}" title="${t("close")}">${practiceIcon("close")}</button>
      </div>
    </header>
    <div class="music-draft-settings">
      <div class="practice-transport" role="group" aria-label="${t("practiceDraftPlay")}">
        <button type="button" data-rewind aria-label="${t("rewind")}" title="${t("rewind")}">${practiceIcon("rewind")}</button>
        <button type="button" data-preview aria-label="${t("play")}" title="${t("play")} · Space">${practiceIcon("play")}</button>
        <button type="button" data-loop aria-pressed="true" aria-label="${t("loop")}" title="${t("loop")}">${practiceIcon("repeat")}</button>
        ${standalone ? `<button type="button" data-record aria-pressed="false" title="${t("takeRecord")}" aria-label="${t("takeRecord")}"><svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="5"/><rect x="3" y="3" width="10" height="10" rx="1"/></svg></button>` : ""}
        <label class="practice-tempo">BPM <input data-audition-tempo type="number" min="20" max="300" step="any"
          aria-label="${t("practiceAuditionTempo")}" title="${t("practiceAuditionTempo")}"></label>
        <output data-meter></output>
        ${standalone ? `<button type="button" data-midi aria-pressed="false" title="${t("takeConnect")}">MIDI</button>` : ""}
      </div>
      <div class="music-mode" role="group" aria-label="${t("draftMode")}">
        <button type="button" data-view="notes">${t("draftNotes")}</button><button type="button" data-view="rhythm">${t("draftRhythm")}</button>
      </div>
      <label class="practice-source">${sounds ? t("practiceSound") : t("draftInstrument")}<select data-instrument></select></label>
      ${sounds ? `<button type="button" data-practice-vst>VST3…</button>` : ""}
      </div>
      <div class="music-draft-settings practice-writing">
      <label>${t("draftBars")}<select data-bars><option value="1">1</option><option value="2">2</option><option value="4">4</option><option value="8">8</option></select></label>
      <label>${t("noteGrid")}<select data-grid aria-label="${t("noteGrid")}"></select></label>
      <div class="draft-note-length"><label>${t("rollLength")}<select data-note-length aria-label="${t("rollLength")}"></select></label>
        <input class="custom-note-length" data-custom-length type="text" maxlength="25" placeholder="0.18" hidden></div>
      <output data-record-hint role="status" hidden></output>
    </div>
    <div class="music-score">
      <p class="music-grid-instructions" id="music-grid-instructions">${t("draftHelp")}</p>
      <canvas tabindex="0" aria-label="${t("draftGrid")}" aria-describedby="music-grid-instructions"></canvas>
      <i class="music-draft-playhead" aria-hidden="true"></i>
    </div>
    <footer class="music-draft-actions">

      <fieldset><legend>${t("draftKeep")}</legend>
        <label><input type="checkbox" data-beats>${t("draftBeat")}</label><label><input type="checkbox" data-pitch>${t("draftPitch")}</label>
      </fieldset>
      <div class="music-draft-transfer">
        <button type="button" data-copy>${t("draftCopy")}</button>
        <button type="button" data-attach>${t("draftAttach")}</button>
      </div>
      <output role="status" data-status></output>
      <textarea data-copy-text aria-label="${t("draftText")}" rows="3" readonly hidden></textarea>
    </footer>`;
  const q = selector => dialog.querySelector(selector);
  let recorder, live = [];
  const score = q(".music-score"), canvas = q("canvas"), preview = q("[data-preview]");
  const head = q(".music-draft-playhead"), excerptButton=q("[data-excerpt]");
  const tempoField = q("[data-audition-tempo]");
  let auditionTempo = draft.tempo;
  let excerptActive=false, excerptTicket=0;
  const instrument = q("[data-instrument]"), bars = q("[data-bars]"), grid = q("[data-grid]");
  const rhythmLock = q("[data-beats]"), pitchLock = q("[data-pitch]");
  const copy = q("[data-copy]"), copyText = q("[data-copy-text]"), status = q("[data-status]");
  const inform = (text, kind = "") => { status.textContent = text; status.dataset.kind = kind; };
  let layout, cursor = null, selected, pointer, playhead = 0, seekPreview, playing = false, attempt = 0, attached = false;
  let looping = true, transferring = false, loadingSound = Boolean(sounds), selectedSound, sourceReady = !sounds;
  let copying = false, draftVersion = 0;
  let floor = 48;
  const undo = [];
  const events = () => draft.view === "notes" ? draft.notes : draft.hits;
  if (!sounds) for (const [id, name] of Object.entries(DRAFT_SOUNDS)) instrument.append(new Option(name, id));
  if (!Array.from(bars.options).some(option => Number(option.value) === draft.bars)) bars.append(new Option(draft.bars, draft.bars));
  instrument.value = draft.instrument; bars.value = draft.bars;
  setNoteGridOptions(grid,draft.grid,locale()==="en");
  draft.grid=Number(grid.value);
  const renderLength=bindNoteLength(q("[data-note-length]"),q("[data-custom-length]"),{
    grid:()=>draft.grid,read:()=>draft.noteLength,write:value=>{if(draft.noteLength!==value){draft.noteLength=value;draftChanged();}},
  });
  renderLength();
  q("[data-meter]").textContent = `${draft.meter.numerator}/${draft.meter.denominator}`;
  tempoField.value = auditionTempo;
  tempoField.onchange = () => {
    const next = tempoField.valueAsNumber;
    if (!Number.isFinite(next) || !tempoField.validity.valid) {
      tempoField.value = auditionTempo;
      inform(t("practiceAuditionTempoRange"));
      return;
    }
    if (next === auditionTempo) return;
    auditionTempo = next;
    inform("");
    if (playing) void startPreview();
  };
  tempoField.onkeydown = event => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") tempoField.value = auditionTempo;
    tempoField.blur();
  };
  rhythmLock.checked = draft.preserve.rhythm; pitchLock.checked = draft.preserve.pitch;
  function paint() {
    const top = score.scrollTop;
    paintDraft(canvas, layout, draft, { cursor, selected, live, ghost: pointer?.ghost, resizing:pointer?.resize, guide:pointer?.guide, top });
    head.style.top = `${top+5}px`;
    head.style.height = `${Math.max(0,layout.height-top-5)}px`;
    paintPlayhead();
  }
  function paintPlayhead() {
    const x = layout.gutter + (seekPreview ?? playhead)*layout.pixels;
    head.style.transform = `translateX(${Math.floor(x)}px)`;
  }
  function render() {
    layout = draftLayout(draft, score.clientWidth, floor);
    playhead = Math.min(playhead,Math.max(0,layout.duration-.001));
    paint();
    if (recorder?.active) return;
    if (standalone) q("[data-record]").disabled = transferring || loadingSound;
    preview.disabled = !playing && !(draft.notes.length || draft.hits.length);
    q("[data-attach]").disabled = !(draft.notes.length || draft.hits.length) || !canAttach || transferring;
    copy.disabled = !(draft.notes.length || draft.hits.length) || copying;
    if (sounds) {
      instrument.disabled=loadingSound;
      q("[data-practice-vst]").disabled=loadingSound;
      if (!playing && (!sourceReady || loadingSound)) preview.disabled=true;
    }
    pitchLock.disabled = !draft.notes.length;
    for (const button of dialog.querySelectorAll("[data-view]"))
      button.setAttribute("aria-pressed", String(button.dataset.view === draft.view));
  }
  function stop() {
    attempt++;
    const stopped=audition.stop();
    playing = false;
    setPlayingIcon(false);
    return stopped;
  }
  function setPlayingIcon(on) {
    const label=t(on ? "pausePractice" : "play");
    preview.setAttribute("aria-label",label); preview.title=(on ? label : t("practiceDraftPlay"))+" · Space";
    preview.innerHTML=practiceIcon(on ? "pause" : "play");
  }
  function ping(pitch, velocity, beats) {
    if (Number.isFinite(pitch) && sourceReady && !loadingSound) audition.note?.(pitch,draft.instrument,velocity,beats === undefined ? undefined : beats*60/auditionTempo).catch(error=>inform(error.message || String(error)));
  }
  async function togglePreview() {
    if (playing) { stop(); render(); return; }
    if (preview.disabled) return;
    await startPreview();
  }
  async function startPreview() {
    stopExcerpt();
    const token = ++attempt, tempo = auditionTempo;
    playing = true; setPlayingIcon(true);
    try {
      await audition.play(draft, seconds => {
        if (token !== attempt || !dialog.open) return;
        playhead = seconds * tempo / 60;
        if (seekPreview === undefined) paintPlayhead();
      }, { tempo, startBeat:playhead, repeat:()=>looping, revision:()=>draftVersion, onEnd() { stop(); playhead=0; render(); }, onError(error) { stop(); inform(error.message || String(error)); render(); } });
    } catch (error) {
      if (token === attempt && dialog.open) { stop(); inform(error.message || String(error)); render(); }
    }
  }
  function remember() {
    undo.push({ notes: draft.notes.map(event => ({ ...event })), hits: draft.hits.map(event => ({ ...event })) });
    if (undo.length > 50) undo.shift();
    draftChanged();
  }
  function draftChanged() {
    draftVersion++;
    if (onSave) queueMicrotask(() => { try { onSave(draft); } catch { inform("草稿未能保存在本机"); } });
    copyText.hidden = true;
    copyText.value = "";
    inform("");
  }
  async function copyForCodex() {
    if (copy.disabled) return;
    if (!isCurrent()) { inform("作品已切换，请重新打开草稿"); return; }
    let text;
    try {
      text = musicMessage("这是我在 Reidom 画的音乐草稿。请按我指定的作品和编排要求使用它；仅收到草稿时不要修改工程。", [draft]);
    } catch (error) { inform(error.message); return; }
    const version = draftVersion;
    copying = copy.disabled = true;
    try {
      await navigator.clipboard.writeText(text);
      if (dialog.open && draftVersion === version) {
        copyText.hidden = true;
        copyText.value = "";
        inform("已复制，可粘贴到 Codex", "copied");
      }
    } catch {
      if (dialog.open && draftVersion === version) {
        copyText.value = text;
        copyText.hidden = false;
        copyText.focus();
        copyText.select();
        inform("无法自动复制，请按 Ctrl+C 复制选中的草稿");
      }
    } finally {
      copying = false;
      if (dialog.open) copy.disabled = !(draft.notes.length || draft.hits.length);
    }
  }
  function setView(view) {
    if (view === draft.view) return;
    draftChanged(); draft.view = view; selected = cursor = null; score.scrollTop = 0; render();
  }
  for (const button of dialog.querySelectorAll("[data-view]")) button.onclick = () => setView(button.dataset.view);
  if (sounds) {
    const choices = new Map();
    const catalog = packs => {
      const list=findInstruments("","",packs), groups=new Map();
      for (const item of list) {
        choices.set(item.id,item);
        if (!groups.has(item.group)) {
          const group=document.createElement("optgroup");group.label=t(instrumentFamilies[item.group]);groups.set(item.group,group);
        }
        const label=item.pack?.library && item.pack.library!==item.label ? item.pack.library+" · "+item.label : item.label;
        groups.get(item.group).append(new Option(label,item.id));
      }
      instrument.replaceChildren(...groups.values());
    };
    async function changeSource(item, sample = false) {
      const percussion=item.group==="drums";
      if (draft.hits.length && percussion !== (draft.instrument==="drums")) {
        instrument.value=selectedSound?.id || "";
        const message="请先清除节奏落点，再在鼓组和旋律音色之间切换";
        if (item.plugin) throw Error(message);
        inform(message);return;
      }
      loadingSound=true;render();
      try {
        await audition.select(item);
        if (!dialog.open) return;
        sourceReady=true;
        selectedSound=item;
        instrument.querySelector('option[value="vst3"]')?.remove();
        if (item.plugin) instrument.append(new Option(item.label,item.id));
        instrument.value=item.id;
        draft.practiceSound={id:item.plugin ? null : item.id,label:item.label};
        draft.instrument=percussion ? "drums" : (["guitar","bass"].includes(item.group) ? item.group : item.group==="synth" ? "lead" : "piano");
        if (percussion) setView("rhythm");
        draftChanged();
        if (sample && !playing) await audition.note(percussion ? 36 : 60,draft.instrument);
      } finally {loadingSound=false;if(dialog.open)render();}
    }
    function failed(error) {
      if (!dialog.open) return;
      instrument.value=selectedSound?.id || instrument.options[0]?.value || "";
      inform(error.message || String(error));
    }
    instrument.onchange=()=>{const item=choices.get(instrument.value);if(item) void changeSource(item,true).catch(failed);};
    q("[data-practice-vst]").onclick=()=>openChooser({
      choose:sounds.choose,instrument:true,fromPractice:true,
      commit(selection,classId,label){return changeSource({id:"vst3",label,group:"custom",plugin:{selection,classId}},true);}
    });
    void (async()=>{
      let packs=[], listError;
      try {packs=await sounds.list();} catch (error) {listError=error;}
      if (!dialog.open) return;
      catalog(packs || []);
      const preferred=draft.practiceSound?.id || ({piano:"starter.piano", guitar:"starter.guitar", bass:"starter.bass", drums:"starter.drums"})[draft.instrument] || draft.instrument;
      try { await changeSource(choices.get(preferred) || choices.get(draft.instrument) || choices.get("starter.piano")); }
      catch(error) {failed(error);}
      if (listError && sourceReady && dialog.open) inform("无法读取已安装的音色库；仍可使用内置乐器");
    })();
  } else instrument.onchange = () => {
    const wasDrums = draft.instrument === "drums", nextDrums = instrument.value === "drums";
    if (draft.hits.length && wasDrums !== nextDrums) {
      inform("切换鼓组会改变已写落点的声部，请先移除这些节奏格"); instrument.value = draft.instrument; return;
    }
    stop(); draft.instrument = instrument.value; selected = cursor = null;
    if (nextDrums) setView("rhythm");
    draftChanged(); render();
  };
  bars.onchange = () => {
    const count = Number(bars.value);
    if ([...draft.notes, ...draft.hits].some(note => note.start_beats + note.duration_beats > count * draftBar(draft) + 1e-8)) {
      inform("后面小节还有音符，移除后才能缩短"); bars.value = draft.bars; return;
    }
    stop(); draft.bars = count; cursor = null; draftChanged(); render();
  };
  grid.onchange = () => { draft.grid = Number(grid.value); cursor = null; draftChanged(); render(); };
  rhythmLock.onchange = () => { draft.preserve.rhythm = rhythmLock.checked; draftChanged(); };
  pitchLock.onchange = () => { draft.preserve.pitch = pitchLock.checked; draftChanged(); };
  function point(event) {
    const { left, top } = canvas.getBoundingClientRect();
    if (event.clientY - top < score.scrollTop + layout.ruler) return null;
    return gridPoint(layout, draft, event.clientX - left, event.clientY - top);
  }
  const rowKey = event => draft.view === "notes" ? event.pitch : event.lane;
  function itemAt(point) {
    return events().find(event => rowKey(event) === point.row.id &&
      point.beat >= event.start_beats && point.beat < event.start_beats + event.duration_beats);
  }
  function add(point, accent) {
    if (draft.notes.length + draft.hits.length >= MAX_MUSIC_NOTES) {
      inform(t("draftLimit")); return;
    }
    remember();
    const event = { id: crypto.randomUUID(), start_beats: point.start,
      duration_beats: Math.min(noteLength(draft.noteLength,draft.grid), layout.duration - point.start), velocity: accent ? 115 : 82,
      ...(draft.view === "notes" ? { pitch: point.row.id } : { lane: point.row.id }) };
    events().push(event); selected = event.id; ping(event.pitch ?? point.row.pitch,event.velocity,event.duration_beats);
  }
  function remove(event) {
    remember(); events().splice(events().indexOf(event), 1); selected = null;
  }
  canvas.oncontextmenu = event => event.preventDefault();
  canvas.onpointerdown = event => {
    const at = point(event);
    if (!at || event.button === 1) return;
    if (at.beat < 0) { if (event.button === 0) ping(at.row.pitch); return; }
    event.preventDefault(); canvas.focus({ preventScroll: true }); cursor = null;
    const existing = itemAt(at) ?? (event.button === 0 && draft.view === "notes" ?
      draft.notes.findLast(n => n.pitch === at.row.id && n.duration_beats*layout.pixels < 15 &&
        at.beat >= n.start_beats+n.duration_beats &&
        (at.beat-n.start_beats-n.duration_beats)*layout.pixels <= 4) : null);
    if (event.button === 2) { if (existing) remove(existing); render(); return; }
    if (draft.view === "rhythm") {
      if (existing && event.shiftKey) { remember(); existing.velocity = existing.velocity >= 105 ? 82 : 115; }
      else if (existing) remove(existing);
      else add(at, event.shiftKey);
      render(); return;
    }
    if (!existing) { add(at, event.shiftKey); render(); return; }
    selected = existing.id; ping(existing.pitch,existing.velocity,existing.duration_beats);
    const edge = (existing.start_beats + existing.duration_beats - at.beat) * layout.pixels;
    pointer = { id: event.pointerId, event: existing, from: at, resize: edge <= Math.min(8,existing.duration_beats * layout.pixels / 3), ghost: null };
    canvas.setPointerCapture(event.pointerId); render();
  };
  canvas.onpointermove = event => {
    if (!pointer || pointer.id !== event.pointerId) return;
    const at = point(event);
    if (!at) return;
    const { event: note, from, resize } = pointer;
    const anchor = note.start_beats + (resize ? note.duration_beats : 0);
    const delta = magneticDelta(anchor, at.beat - from.beat, draft.grid, layout.pixels, event.altKey);
    const limit = (value, min, max) => Math.min(max, Math.max(min, value));
    if (!resize && at.row.pitch !== (pointer.ghost?.pitch ?? note.pitch)) ping(at.row.pitch);
    pointer.ghost = resize ? { ...note, duration_beats: limit(note.duration_beats + delta, MIN_NOTE_BEATS, layout.duration - note.start_beats) } :
      { ...note, pitch: at.row.pitch, start_beats: limit(note.start_beats + delta, 0, layout.duration - note.duration_beats) };
    const edgeBeat = pointer.ghost.start_beats + (resize ? pointer.ghost.duration_beats : 0);
    pointer.guide = !event.altKey && Math.abs(edgeBeat / draft.grid - Math.round(edgeBeat / draft.grid)) < 1e-8 ? edgeBeat : null;
    paint();
  };
  canvas.onpointerup = event => {
    if (pointer?.id !== event.pointerId) return;
    if (pointer.ghost && (pointer.ghost.duration_beats !== pointer.event.duration_beats || pointer.ghost.pitch !== pointer.event.pitch || pointer.ghost.start_beats !== pointer.event.start_beats)) {
      remember(); Object.assign(pointer.event, pointer.ghost);
      if (pointer.resize && isDragLength(draft.noteLength)) draft.noteLength = "drag:" + pointer.ghost.duration_beats;
    }
    pointer = null; render();
  };
  canvas.onlostpointercapture = () => { if (pointer) { pointer = null; render(); } };
  const overRuler = event => {
    if (!layout) return false;
    const { left,top } = canvas.getBoundingClientRect();
    const y = event.clientY-top-score.scrollTop;
    const x = event.clientX-left;
    return y >= 0 && y < layout.ruler && x >= layout.gutter && x < layout.width;
  };
  const cancelSeek = bindPlayheadDrag(canvas,{
    begin(event) {
      if (pointer || !overRuler(event)) return;
      return { x:canvas.getBoundingClientRect().left + layout.gutter, pixels:layout.pixels,
        max:Math.max(0,layout.duration-.001), snap:beat=>Math.round(beat/draft.grid)*draft.grid };
    },
    preview(beat) { seekPreview=beat; paintPlayhead(); },
    cancel() { seekPreview=undefined; if (dialog.open) paintPlayhead(); },
    commit(beat) {
      seekPreview=undefined;
      playhead=beat;
      paintPlayhead();
      if (playing) void startPreview();
    },
  });
  canvas.addEventListener("pointermove",event => { canvas.dataset.tool = overRuler(event) ? "seek" : ""; });
  score.addEventListener("scroll", paint, { passive: true });
  canvas.oncopy = event => {
    const note=draft.notes.find(n=>n.id===selected);
    if (draft.view!=="notes" || !note || !event.clipboardData) return;
    event.clipboardData.setData("text/plain",phraseText([{...note,offset_beats:0}]));
    event.preventDefault();
  };
  canvas.onpaste = event => {
    try {
      const phrase=readPhrase(event.clipboardData?.getData("text/plain"));
      if (!phrase) return;
      event.preventDefault();
      if (draft.view!=="notes") throw Error("请切换到钢琴卷帘粘贴音符");
      const start=cursor?.start ?? playhead;
      if (phrase.length+draft.notes.length+draft.hits.length>MAX_MUSIC_NOTES ||
          phrase.some(n=>start+n.offset_beats+n.duration_beats>layout.duration+1e-8))
        throw Error("草稿空间不足，请增加小节或提前粘贴位置");
      const notes=phrase.map(({offset_beats,...n})=>({...n,id:crypto.randomUUID(),start_beats:start+offset_beats}));
      remember(); draft.notes.push(...notes); selected=notes[0].id; render();
    } catch(error) { inform(error.message); }
  };
  canvas.onkeydown = event => {
    const key = event.key;
    if (event.code === "Space") { event.preventDefault(); void togglePreview(); return; }
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "z") {
      event.preventDefault(); const last = undo.pop();
      if (last) { Object.assign(draft, last); selected = null; draftChanged(); render(); } return;
    }
    if (key === "PageUp" || key === "PageDown") {
      if (draft.view !== "notes") return;
      event.preventDefault(); floor = Math.min(92, Math.max(0, floor + (key === "PageUp" ? 12 : -12))); cursor = null; render(); return;
    }
    if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Enter","Delete","Backspace"].includes(key)) return;
    event.preventDefault();
    cursor ??= { row: layout.rows.find(row => row.pitch === 60)?.id ?? layout.rows[0].id, start: 0 };
    let index = layout.rows.findIndex(row => row.id === cursor.row);
    if (index < 0) index = 0;
    if (key === "ArrowUp") index = Math.max(0, index - 1);
    if (key === "ArrowDown") index = Math.min(layout.rows.length - 1, index + 1);
    if (key === "ArrowLeft") cursor.start = Math.max(0,(Math.round(cursor.start/draft.grid)-1)*draft.grid);
    if (key === "ArrowRight") cursor.start = Math.min(lastGridStart(layout.duration,draft.grid), (Math.round(cursor.start/draft.grid)+1)*draft.grid);
    cursor.row = layout.rows[index].id;
    const row = layout.rows[index];
    if (key === "Enter") {
      const item = itemAt({ row, beat: cursor.start });
      if (item) { selected = item.id; } else add({ row, start: cursor.start }, event.shiftKey);
    } else if (key === "Delete" || key === "Backspace") {
      const item = events().find(note => note.id === selected) || itemAt({ row, beat: cursor.start });
      if (item) remove(item);
    }
    if (row.y < score.scrollTop + layout.ruler) score.scrollTop = row.y - layout.ruler;
    else if (row.y + row.height > score.scrollTop + score.clientHeight) score.scrollTop = row.y + row.height - score.clientHeight;
    canvas.setAttribute("aria-label", `音乐输入网格，${row.label}，第 ${Math.floor(cursor.start / draftBar(draft)) + 1} 小节`);
    render();
  };
  q("[data-loop]").onclick = event => { looping = !looping; event.currentTarget.setAttribute("aria-pressed",String(looping)); };
  q("[data-rewind]").onclick = () => { playhead=0; paintPlayhead(); if (playing) void startPreview(); };
  function stopExcerpt() {
    if (!excerptActive) return;
    excerptTicket++;excerptActive=false;excerpt.stop();
    excerptButton.setAttribute("aria-pressed","false");
    excerptButton.textContent=t("practiceListenProject");
    if (status.textContent===t("practicePreparingProject")) inform("");
  }
  if (excerptButton) excerptButton.onclick=async()=>{
    if (excerptActive) { stopExcerpt(); return; }
    const ticket=++excerptTicket;
    excerptActive=true;excerptButton.setAttribute("aria-pressed","true");
    excerptButton.textContent=t("practiceStopProject");
    inform(t("practicePreparingProject"));
    try {
      await stop();
      if (ticket!==excerptTicket || !dialog.open) return;
      await excerpt.play(()=>{ if(ticket===excerptTicket)stopExcerpt(); });
      if (ticket===excerptTicket && dialog.open) inform("");
    } catch (error) {
      if (ticket!==excerptTicket || !dialog.open) return;
      stopExcerpt();inform(error.message || String(error));
    }
  };
  if (standalone) {
    const locked = [...dialog.querySelectorAll("button:not([data-record],[data-close]),input,select,textarea,canvas")];
    recorder = bindPracticeRecorder({
      dialog,draft,ping,inform,nativeMidi:audition.midi,
      start() {
        if (pointer || transferring || copying || loadingSound || !isCurrent()) return;
        cancelSeek(); stopExcerpt(); stop(); inform("");
        selected = cursor = null;
        for (const control of locked) control.inert=true;
        dialog.classList.add("recording");
        return {from:playhead,end:layout.duration,tempo:auditionTempo};
      },
      frame(beat,done,held) {
        playhead=beat;
        live=done.concat([...held.values()]);
        const pitch=live.at(-1)?.pitch;
        if (pitch!=null && (pitch<floor || pitch>floor+35)) {
          floor=Math.max(0,Math.min(92,pitch-18));
          layout=draftLayout(draft,score.clientWidth,floor);
        }
        const row=pitch!=null && layout.rows.find(r=>r.pitch===pitch);
        if (row && (row.y<score.scrollTop+layout.ruler || row.y+row.height>score.scrollTop+score.clientHeight))
          score.scrollTop=row.y-score.clientHeight/2;
        const x=layout.gutter+beat*layout.pixels;
        if (x>score.scrollLeft+score.clientWidth-12 || x<score.scrollLeft) score.scrollLeft=x-score.clientWidth/2;
        paint();
      },
      finish(notes,from,reason) {
        live=[];playhead=from;
        for (const control of locked) control.inert=false;
        dialog.classList.remove("recording");
        if (notes.length) {
          remember();
          events().push(...notes);
          draft.tempo=auditionTempo;
          events().sort((a,b)=>a.start_beats-b.start_beats);
        }
        if (!dialog.open) return;
        score.scrollLeft=Math.max(0,from*layout.pixels-20);
        render();
        inform([reason,notes.length ? "已写入 "+notes.length+" 个音符 · Ctrl+Z 撤销" : ""].filter(Boolean).join(" · "));
        canvas.focus({preventScroll:true});
      },
    });
  }
  preview.onclick = () => void togglePreview();
  copy.onclick = () => void copyForCodex();
  q("[data-close]").onclick = async () => {await recorder?.stop(); dialog.close();};
  q("[data-attach]").onclick = async () => {
    if (transferring || !canAttach) return;
    if (!isCurrent()) { inform("作品已切换，请重新打开草稿"); return; }
    try { transferring=true; render(); await attach(draft); attached = true; dialog.close(); } catch (error) { inform(error.message); } finally { transferring=false; if (dialog.open) render(); }
  };
  const resize = new ResizeObserver(render);
  resize.observe(score);
  dialog.addEventListener("close", () => {
    cancelSeek(); resize.disconnect(); stopExcerpt(); stop(); dialog.remove();
    if (attached) onAttached?.(); else if (trigger?.isConnected) trigger.focus();
  }, { once: true });
  document.body.append(dialog);
  if (standalone) dialog.show(); else dialog.showModal();
  render();
  canvas.focus({ preventScroll: true });
  return dialog;
}
