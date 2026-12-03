// Debounced autosave of the project record. refresh() (the one choke point after
// any state change) calls schedulePersist(); it no-ops until enablePersist() runs,
// so the boot's initial render can't overwrite a saved session before it loads.
import { store } from "./store.js";
import { saveProject } from "./db.js";

let enabled = false;
let timer = null;

export function enablePersist() { enabled = true; }

export function schedulePersist() {
  if (!enabled) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    // Only the (small) project metadata; asset blobs are written at import time.
    saveProject({
      scenes: store.scenes,
      captions: store.captions,
      selected: store.selected,
      captionsOn: store.captionsOn,
    }).catch(() => { /* non-fatal: metadata is tiny; asset quota is handled at import */ });
  }, 400);
}
