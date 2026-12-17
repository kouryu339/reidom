// The range remains the keyboard and accessibility surface. Pointer gestures
// preview locally and commit once on release, using the same change path.
export function installDial(field, input, caption, output, pan) {
  const face = document.createElement("div");
  face.className = "dial-face";
  const arc = document.createElement("span");
  arc.innerHTML = '<svg viewBox="0 0 88 88" aria-hidden="true"><circle cx="44" cy="44" r="36" pathLength="360"/><circle cx="44" cy="44" r="36" pathLength="360"/></svg>';
  const value = document.createElement("button");
  value.type = "button";
  value.className = "dial-readout";
  value.append(output);
  const editor = document.createElement("input");
  editor.type = "number";
  editor.step = "any";
  editor.min = pan ? "-100" : "-96";
  editor.max = pan ? "100" : "3.53";
  editor.hidden = true;
  editor.setAttribute("aria-label", pan ? "声像百分比" : "音量 dB");
  field.className = "mix-dial";
  face.append(arc,input);
  field.append(caption,face,value,editor);
  let drag;
  function change(next, finish) {
    if (input.disabled) return;
    input.value = String(next);
    input.dispatchEvent(new Event("input"));
    if (finish) input.dispatchEvent(new Event("change"));
  }
  input.onpointerdown = event => {
    if (event.button !== 0 || input.disabled || drag) return;
    event.preventDefault();
    input.focus({preventScroll:true});
    input.setPointerCapture(event.pointerId);
    drag = { id:event.pointerId, y:event.clientY, start:input.valueAsNumber };
  };
  input.onpointermove = event => {
    if (event.pointerId !== drag?.id) return;
    const delta = (drag.y-event.clientY) * (event.shiftKey ? .002 : .01);
    change(drag.start + delta,false);
  };
  input.onpointerup = event => {
    if (event.pointerId !== drag?.id) return;
    const start = drag.start;
    drag = null;
    if (start !== input.valueAsNumber) change(input.valueAsNumber,true);
    else input.dispatchEvent(new Event("pointercancel"));
  };
  input.onlostpointercapture = () => {
    if (!drag) return;
    input.value = String(drag.start);
    drag = null;
    input.dispatchEvent(new Event("pointercancel"));
  };
  input.ondblclick = () => change(pan ? 0 : 1,true);
  input.addEventListener("wheel", event => {
    if (input.disabled || drag || !event.deltaY) return;
    event.preventDefault();
    change(input.valueAsNumber - Math.sign(event.deltaY)*.01,true);
  },{passive:false});
  value.onclick = () => {
    const x = input.valueAsNumber;
    editor.value = String(pan ? Math.round(x*100) : x ? +(20*Math.log10(x)).toFixed(1) : -96);
    editor.hidden = false;
    value.hidden = true;
    editor.focus();
    editor.select();
  };
  function finish(save) {
    if (editor.hidden) return;
    const n = editor.valueAsNumber;
    editor.hidden = true;
    value.hidden = false;
    if (save && Number.isFinite(n)) change(pan ? n/100 : n <= -96 ? 0 : 10**(n/20),true);
  }
  editor.onblur = () => finish(true);
  editor.onkeydown = event => {
    if (!["Escape","Enter"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key==="Enter");
    value.focus();
  };
  return () => {
    const angle = pan ? input.valueAsNumber*135 : input.valueAsNumber*180-135;
    const start = pan ? Math.min(0,angle) : -135;
    face.style.setProperty("--angle",angle+"deg");
    face.style.setProperty("--start",start+"deg");
    face.style.setProperty("--span",String(pan ? Math.abs(angle) : angle+135));
    input.setAttribute("aria-valuetext",output.textContent);
  };
}
