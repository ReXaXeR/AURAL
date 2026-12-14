import { getElement, overlayEdit, overlayMetrics, overlayReady, subscribeOverlay } from "../shared/ipc";
import type { EditAction, OverlaySnapshot } from "../shared/protocol";
import { RenderHost } from "./renderer/render-host";

const record = getElement<HTMLDivElement>("record");
const artwork = record.querySelector("canvas")!;
function updateRecord(snapshot: OverlaySnapshot): void {
  const pixels = snapshot.recordPixels;
  if (pixels?.length === 96 * 96 * 6) {
    const ctx = artwork.getContext("2d")!;
    const image = ctx.createImageData(96, 96);
    for (let i = 0, k = 0; i < pixels.length; i += 6, k += 4) {
      const rgb = parseInt(pixels.slice(i, i + 6), 16);
      image.data[k] = rgb >>> 16;
      image.data[k + 1] = (rgb >>> 8) & 255;
      image.data[k + 2] = rgb & 255;
      image.data[k + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }
  record.hidden = !snapshot.showRecord;
  if (record.hidden) return;
  record.style.opacity = String(snapshot.opacity);
  record.style.width = Math.max(52, Math.min(120, 84 * snapshot.scale)) + "px";
  const spin = artwork.getAnimations()[0];
  if (spin) spin.playbackRate = snapshot.playbackRate || 1;
}

const boxes=Array.from(document.querySelectorAll<HTMLButtonElement>('.zone'));
const defaults=[[0.105,0.16,0.305,0.58],[0.59,0.15,0.315,0.62]];
const coordinates='lyric-zones-v1';
function restore(){
  try{
    const pos=JSON.parse(localStorage.getItem(coordinates)||'null');
    if(Array.isArray(pos)&&pos.length===2&&pos.every(p=>Array.isArray(p)&&p.length===4&&p.every(n=>Number.isFinite(n)&&n>=0&&n<=1))) return pos as number[][];
  }catch{}
  return defaults.map(p=>p.slice());
}
let zones=restore();
function paintZones(){
  boxes.forEach((b,i)=>{
    const [x,y,w,h]=zones[i];
    Object.assign(b.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'});
  });
  document.body.dataset.zones=JSON.stringify(zones);
}
paintZones();
boxes.forEach((box,i)=>{
  let start:number[]|null=null;
  box.onpointerdown=e=>{
    if(e.button!==0)return;
    start=[e.clientX,e.clientY,zones[i][0],zones[i][1]];
    box.setPointerCapture(e.pointerId);
  };
  box.onpointermove=e=>{
    if(!start||!box.hasPointerCapture(e.pointerId))return;
    const z=zones[i];
    z[0]=Math.min(1-z[2],Math.max(0,start[2]+(e.clientX-start[0])/innerWidth));
    z[1]=Math.min(1-z[3],Math.max(0,start[3]+(e.clientY-start[1])/innerHeight));
    paintZones();
  };
  box.onlostpointercapture=()=>{start=null;};
});
getElement('reset').onclick=()=>{zones=defaults.map(p=>p.slice());paintZones();};
function finish(cancel:boolean){
  if(cancel){zones=restore();paintZones();}
  else localStorage.setItem(coordinates,JSON.stringify(zones));
}
const controls = getElement<HTMLDivElement>("edit-controls");
const move = getElement<HTMLButtonElement>("move");
let current: OverlaySnapshot | null = null;
let drag: { pointer: number; inFlight: boolean; action: "preview" | "drop" | null } | null = null;

const host = new RenderHost(getElement("surface"), (metrics) => {
  if (current) void overlayMetrics(current.windowGeneration, metrics).catch(console.error);
});

async function edit(action: EditAction): Promise<void> {
  const snapshot = current;
  if (!snapshot || snapshot.visibility !== "Editing") return;
  if(action==="cancel"||action==="commit")finish(action==="cancel");
  await overlayEdit(snapshot.windowGeneration, snapshot.editRevision, action);
}

async function flushDrag(): Promise<void> {
  const state = drag;
  if (!state || state.inFlight || !state.action) return;
  const action = state.action;
  state.action = null;
  state.inFlight = true;
  try {
    await edit(action);
  } catch (error) {
    console.error(error);
    drag = null;
  } finally {
    state.inFlight = false;
    if (action === "drop" && drag === state) drag = null;
    if (drag === state && state.action) void flushDrag();
  }
}

move.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || drag) return;
  move.setPointerCapture(event.pointerId);
  const state = { pointer: event.pointerId, inFlight: true, action: null };
  drag = state;
  void edit("begin").catch((error: unknown) => {
    console.error(error);
    if (drag === state) drag = null;
  }).finally(() => {
    state.inFlight = false;
    void flushDrag();
  });
});

move.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointer !== event.pointerId || drag.action === "drop") return;
  drag.action = "preview";
  void flushDrag();
});

function release(event: PointerEvent): void {
  if (!drag || drag.pointer !== event.pointerId) return;
  drag.action = "drop";
  void flushDrag();
}

move.addEventListener("pointerup", release);
move.addEventListener("pointercancel", release);
getElement("cancel").addEventListener("click", () => void edit("cancel").catch(console.error));
getElement("done").addEventListener("click", () => void edit("commit").catch(console.error));
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") void edit("cancel").catch(console.error);
});
window.addEventListener("pagehide", () => host.dispose(), { once: true });

void subscribeOverlay((snapshot) => {
  if (current && snapshot.windowGeneration < current.windowGeneration) return;
  if(current?.visibility==="Editing"&&snapshot.visibility!=="Editing")finish(false);
  current = snapshot;
  const isEditing = snapshot.visibility === "Editing";
  document.body.classList.toggle("editing", isEditing);
  controls.hidden = !isEditing;
  boxes.forEach(b=>b.hidden=!isEditing);
  if (controls.hidden) drag = null;
  updateRecord(snapshot);
  host.update(snapshot);
}).then((snapshot) => overlayReady(snapshot.windowGeneration, current?.seq ?? snapshot.seq)).catch(console.error);
