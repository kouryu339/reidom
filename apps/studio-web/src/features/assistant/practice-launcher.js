import { excerptRange } from "./practice-excerpt.js";
import { makeDraft } from "./music-material.js";
import { t } from "../../shared/i18n.js";

export function createPracticeLauncher({ getProject, getPlayhead, getRange, report, attach }) {
  const channel = new BroadcastChannel("reidom.practice.v1");
  const session = crypto.randomUUID();
  let opening = false;
  function contextChanged() {
    const p = getProject();
    channel.postMessage({ kind:"context", session, project:p.project_id, initial:makeDraft(p, getPlayhead()) });
  }
  channel.onmessage = ({data}) => {
    if (data.kind === "ready") return contextChanged();
    if (data.session !== session) return;
    if (data.kind === "excerpt-query") {
      let range,error;
      try {
        const p=getProject();
        if(p.project_id!==data.project) throw Error("当前作品已切换，请重开试奏室");
        range=excerptRange(p,getPlayhead(),getRange?.());
      } catch (e) {error=e.message;}
      channel.postMessage({kind:"excerpt-reply",id:data.id,range,error});
      return;
    }
    if (data.kind !== "attach") return;
    let error;
    try {
      if (getProject().project_id !== data.project || data.project === "empty") throw Error("请先打开目标作品，再引用草稿");
      attach(data.material);
    } catch (e) { error = e.message; }
    channel.postMessage({ kind:"reply", id:data.id, error });
  };
  window.addEventListener("pagehide", () => channel.close(), {once:true});
  async function open() {
    if (opening) return; opening = true;
    try {
      if ("__TAURI_INTERNALS__" in window) {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("open_practice_room", {title:t("practiceRoom")});
      } else {
        const room = window.open("./practice.html","reidom-practice","popup,width=960,height=620");
        if (!room) throw Error("请允许弹出试奏窗口");
        room.focus();
      }
      contextChanged();
    } catch (e) { report(e.message || String(e)); }
    finally { opening = false; }
  }
  return { open, contextChanged };
}
