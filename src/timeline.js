// The scene data model and the timeline arithmetic built on top of it.
import { store } from "./store.js";

// A scene is either a title card or a piece of footage. New scenes get a stable
// id (used to key assets and, later, undo/redo) and sensible Chalkwave defaults.
export function makeScene(values = {}) {
  return {
    id: crypto.randomUUID(), type: "title", template: "statement", title: "", subtitle: "", duration: 5,
    trim: 0, fit: "contain", fontSize: 94, background: "#ecebe6",
    foreground: "#162b2a", accent: "#a45237",
    expr: "sin(x)", xmin: -6.5, xmax: 6.5, // plot scenes only; ignored otherwise
    ...values,
  };
}

export function totalDuration() {
  return store.scenes.reduce((sum, scene) => sum + scene.duration, 0);
}

// Which scene is on screen at a given time, plus the time offset within it.
export function sceneAt(time) {
  let start = 0;
  for (let i = 0; i < store.scenes.length; i++) {
    if (time < start + store.scenes[i].duration || i === store.scenes.length - 1) {
      return { scene: store.scenes[i], local: time - start, index: i };
    }
    start += store.scenes[i].duration;
  }
}

// Timeline start time of the scene at the given index.
export function startOf(index) {
  return store.scenes.slice(0, index).reduce((sum, scene) => sum + scene.duration, 0);
}
