// Undo / redo over the scene list. Scenes hold only primitive fields, so a
// per-scene spread is a complete deep copy — no structuredClone needed.
import { store } from "./store.js";
import { startOf } from "./timeline.js";
import { refresh } from "./ui.js";
import { stop } from "./playback.js";
import { $ } from "./dom.js";

const past = [];
const future = [];
const LIMIT = 100;        // cap history so long sessions don't grow unbounded
const COALESCE_MS = 700;  // merge rapid edits to the same field into one step
let lastKey = null, lastTime = 0;

function snapshot() {
  return { scenes: store.scenes.map(s => ({ ...s })), selected: store.selected };
}

function apply(state) {
  stop();
  store.scenes = state.scenes.map(s => ({ ...s }));
  store.selected = Math.min(state.selected, store.scenes.length - 1);
  store.position = startOf(store.selected);
  refresh();
  updateButtons();
}

function updateButtons() {
  const u = $("undo"), r = $("redo");
  if (u) u.disabled = store.exporting || past.length === 0;
  if (r) r.disabled = store.exporting || future.length === 0;
}

// Record the current state as an undo restore point. Call this BEFORE applying a
// mutation. Pass a `token` (e.g. the field name) for continuous edits so a run of
// them within COALESCE_MS collapses into a single undo step; pass nothing for a
// discrete action, which always records.
export function commit(token = null) {
  if (store.exporting) return;
  const now = performance.now();
  const coalesce = token !== null && token === lastKey && (now - lastTime) < COALESCE_MS;
  lastKey = token; lastTime = now;
  if (coalesce) return;
  past.push(snapshot());
  if (past.length > LIMIT) past.shift();
  future.length = 0;
  updateButtons();
}

export function undo() {
  if (store.exporting || past.length === 0) return;
  future.push(snapshot());
  const state = past.pop();
  lastKey = null;
  apply(state);
}

export function redo() {
  if (store.exporting || future.length === 0) return;
  past.push(snapshot());
  const state = future.pop();
  lastKey = null;
  apply(state);
}

export { updateButtons };
