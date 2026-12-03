// Entry point: set up the starting project, wire every control, run the preview
// loop. Importing ./exporter.js for its side effects attaches the export buttons.
import { store, assets, controls } from "./store.js";
import { $, video, status, download } from "./dom.js";
import { makeScene, totalDuration, startOf, sceneAt } from "./timeline.js";
import { draw, TEMPLATES } from "./render.js";
import { stop, enableAudio } from "./playback.js";
import { selectScene, refresh } from "./ui.js";
import { commit, undo, redo, updateButtons } from "./history.js";
import { parseCaptions } from "./captions.js";
import { loadProject, loadAssets, putAsset, deleteAssets, clearAll, usage } from "./db.js";
import { enablePersist, schedulePersist } from "./persistence.js";
import "./exporter.js";

// --- Starting project -------------------------------------------------------
function defaultScenes() {
  return [
    makeScene({ title: "An idea worth\nunderstanding.", subtitle: "Mathematics with Paul", duration: 5 }),
    makeScene({ title: "Start with a question.", subtitle: "Build the explanation, one step at a time.", duration: 5, background: "#173835" }),
  ];
}
store.scenes = defaultScenes();

// --- Inspector fields -------------------------------------------------------
for (const key of controls) {
  $(key).addEventListener("input", () => {
    if (store.exporting) return;
    stop();
    const scene = store.scenes[store.selected];
    const property = key === "font-size" ? "fontSize" : key;
    let value = $(key).value;
    if (["duration", "trim", "font-size", "xmin", "xmax"].includes(key)) {
      value = Number(value);
      if (!Number.isFinite(value)) return;
      if (key === "trim") value = Math.max(0, value);
      else if (key === "duration") value = Math.max(0.05, value);
      else if (key === "font-size") value = Math.max(36, value);
    }
    commit(key); // coalesces a run of edits to the same field into one undo step
    scene[property] = value;
    if (scene.type === "video" && assets.has(scene.assetId)) {
      const max = assets.get(scene.assetId).duration;
      scene.trim = Math.min(scene.trim, Math.max(0, max - 0.05));
      scene.duration = Math.min(scene.duration, max - scene.trim);
    }
    store.position = startOf(store.selected);
    refresh();
  });
}

// --- Scene add / duplicate / delete / reorder -------------------------------
$("add-title").onclick = () => {
  commit();
  store.scenes.push(makeScene({ title: "Your next idea", subtitle: "Add a clear explanation." }));
  selectScene(store.scenes.length - 1);
};
$("add-plot").onclick = () => {
  commit();
  store.scenes.push(makeScene({ type: "plot", title: "y = sin(x)", subtitle: "", expr: "sin(x)", xmin: -6.5, xmax: 6.5,
    background: "#0f1216", foreground: "#eef1f5", accent: "#8fd6ff" }));
  selectScene(store.scenes.length - 1);
};
$("duplicate").onclick = () => {
  commit();
  store.scenes.splice(store.selected + 1, 0, { ...store.scenes[store.selected], id: crypto.randomUUID() });
  selectScene(store.selected + 1);
};
$("delete").onclick = () => {
  if (store.scenes.length < 2) return;
  commit();
  store.scenes.splice(store.selected, 1);
  selectScene(Math.min(store.selected, store.scenes.length - 1));
};
for (const [id, offset] of [["earlier", -1], ["later", 1]]) {
  $(id).onclick = () => {
    const destination = store.selected + offset;
    if (destination < 0 || destination >= store.scenes.length) return;
    commit();
    [store.scenes[store.selected], store.scenes[destination]] = [store.scenes[destination], store.scenes[store.selected]];
    selectScene(destination);
  };
}

// --- Drag-to-reorder on the timeline ---------------------------------------
// The #timeline container persists across refreshes, so listen there and read
// the index off each segment's data attribute (set in ui.js). `insertAt` is the
// desired position in the pre-move array; converting it to a post-removal index
// is the only fiddly part.
function reorder(from, insertAt) {
  if (store.exporting || from < 0 || from >= store.scenes.length) return;
  let to = insertAt;
  if (to > from) to -= 1; // removing `from` shifts everything after it down one
  to = Math.max(0, Math.min(store.scenes.length - 1, to));
  if (to === from) return;
  commit();
  const [moved] = store.scenes.splice(from, 1);
  store.scenes.splice(to, 0, moved);
  selectScene(to);
}

let dragFrom = null;
const timeline = $("timeline");
timeline.addEventListener("dragstart", (e) => {
  const seg = e.target.closest("button[data-index]");
  if (!seg || store.exporting) return;
  dragFrom = Number(seg.dataset.index);
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", String(dragFrom)); // needed for Firefox to start a drag
  seg.classList.add("dragging");
});
timeline.addEventListener("dragover", (e) => {
  if (dragFrom === null) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
});
timeline.addEventListener("drop", (e) => {
  if (dragFrom === null) return;
  e.preventDefault();
  const seg = e.target.closest("button[data-index]");
  let insertAt;
  if (!seg) {
    insertAt = store.scenes.length; // dropped past the last segment -> append
  } else {
    const idx = Number(seg.dataset.index);
    const rect = seg.getBoundingClientRect();
    insertAt = e.clientX > rect.left + rect.width / 2 ? idx + 1 : idx; // before/after by pointer
  }
  const from = dragFrom;
  dragFrom = null;
  reorder(from, insertAt);
});
timeline.addEventListener("dragend", () => {
  dragFrom = null;
  timeline.querySelector(".dragging")?.classList.remove("dragging");
});

// --- Media import -----------------------------------------------------------
function readMetadata(file) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement("video");
    const url = URL.createObjectURL(file);
    probe.preload = "metadata";
    const timeout = setTimeout(() => { URL.revokeObjectURL(url); reject(new Error("Could not read this video.")); }, 15000);
    probe.onloadedmetadata = () => {
      clearTimeout(timeout);
      if (!Number.isFinite(probe.duration) || probe.duration <= 0) {
        URL.revokeObjectURL(url);
        reject(new Error("Video needs a finite, readable duration."));
      } else resolve({ name: file.name, url, duration: probe.duration, blob: file });
    };
    probe.onerror = () => { clearTimeout(timeout); URL.revokeObjectURL(url); reject(new Error("Unsupported or damaged video: " + file.name)); };
    probe.src = url;
  });
}
// Persist an imported blob so the footage survives a reload. Quota/other
// failures are non-fatal: the session keeps working, we just couldn't cache it.
function persistAsset(id, asset) {
  putAsset(id, { name: asset.name, duration: asset.duration, blob: asset.blob }).catch((err) => {
    status(err && err.name === "QuotaExceededError"
      ? "Imported, but this browser's storage is full, so the footage won't be saved for next time."
      : "Imported, but the footage couldn't be saved for offline reuse.");
  });
}
$("media").onchange = async (event) => {
  let recorded = false; // record one undo step for the whole import batch, lazily
  for (const file of event.target.files) {
    try {
      const asset = await readMetadata(file);
      const missing = store.scenes.filter(s => s.type === "video" && s.assetName === file.name && !assets.has(s.assetId));
      if (missing.length) {
        // Relink only touches the asset map (not the snapshotted scene list),
        // so it isn't an undoable change.
        missing.forEach(s => { assets.set(s.assetId, asset); persistAsset(s.assetId, asset); });
      } else {
        if (!recorded) { commit(); recorded = true; }
        const id = crypto.randomUUID();
        assets.set(id, asset);
        store.scenes.push(makeScene({ type: "video", title: "", subtitle: "", assetId: id, assetName: file.name,
          duration: asset.duration, foreground: "#ffffff", background: "#101217" }));
        persistAsset(id, asset);
      }
      status("Imported " + file.name);
    } catch (error) { status(error.message); }
  }
  event.target.value = "";
  selectScene(store.scenes.length - 1);
};

// --- Captions ---------------------------------------------------------------
// Captions are a project-level track, independent of the scene list, so they sit
// outside the scene undo history.
function captionInfo() {
  $("captions-info").textContent = store.captions.length
    ? store.captions.length + " cue" + (store.captions.length === 1 ? "" : "s") + " — edit times (seconds) and text below."
    : "No captions loaded.";
}

// Editable cue list. Text/time inputs update the cue in place and repaint
// without re-rendering the list (so focus is never lost mid-edit); only
// add/delete rebuild it. Caption edits live outside the scene undo history.
function cueTimeInput(value) {
  const i = document.createElement("input");
  i.type = "number"; i.step = "0.1"; i.min = "0"; i.className = "cue-time";
  i.value = Math.round(value * 100) / 100;
  return i;
}
function renderCaptionList() {
  const list = $("caption-list");
  list.replaceChildren();
  for (const cue of store.captions) {
    const row = document.createElement("div");
    row.className = "cue";
    const start = cueTimeInput(cue.start);
    const end = cueTimeInput(cue.end);
    const text = document.createElement("input");
    text.type = "text"; text.className = "cue-text"; text.value = cue.text; text.maxLength = 300;
    start.oninput = () => { const v = Number(start.value); if (Number.isFinite(v)) { cue.start = Math.max(0, v); draw(); schedulePersist(); } };
    end.oninput = () => { const v = Number(end.value); if (Number.isFinite(v)) { cue.end = Math.max(0, v); draw(); schedulePersist(); } };
    text.oninput = () => { cue.text = text.value.slice(0, 300); draw(); schedulePersist(); };
    const del = document.createElement("button");
    del.className = "cue-del"; del.textContent = "×"; del.title = "Delete cue";
    del.onclick = () => { store.captions = store.captions.filter((c) => c.id !== cue.id); renderCaptionList(); captionInfo(); draw(); schedulePersist(); };
    row.append(start, end, text, del);
    list.append(row);
  }
}
$("caption-file").onchange = async (event) => {
  const file = event.target.files[0];
  if (file) {
    try {
      const cues = parseCaptions(await file.text());
      if (!cues.length) throw new Error("No cues found. Expected an SRT or VTT file.");
      store.captions = cues;
      status("Imported " + cues.length + " caption cue" + (cues.length === 1 ? "" : "s") + " from " + file.name + ".");
    } catch (error) { status("Could not import captions: " + error.message); }
    captionInfo();
    renderCaptionList();
    draw();
    schedulePersist();
  }
  event.target.value = "";
};
$("caption-add").onclick = () => {
  const start = Math.round(store.position * 100) / 100;
  store.captions.push({ id: crypto.randomUUID(), start, end: start + 2, text: "New caption" });
  captionInfo(); renderCaptionList(); draw(); schedulePersist();
};
$("captions-clear").onclick = () => { store.captions = []; captionInfo(); renderCaptionList(); draw(); schedulePersist(); status("Captions cleared."); };
$("captions-toggle").onchange = () => { store.captionsOn = $("captions-toggle").checked; draw(); schedulePersist(); };

// --- Transport --------------------------------------------------------------
$("play").onclick = async () => {
  if (store.playing) return stop();
  await enableAudio();
  if (store.position >= totalDuration()) store.position = 0;
  store.playing = true; store.lastFrame = 0; $("play").textContent = "Pause";
};
$("scrub").oninput = () => { if (store.exporting) return; stop(); store.position = Number($("scrub").value); draw(); };

// --- Project save / open ----------------------------------------------------
$("save").onclick = () => {
  download(new Blob([JSON.stringify({ version: 1, scenes: store.scenes, captions: store.captions }, null, 2)], { type: "application/json" }), "chalkwave-project.json");
  status("Saved project settings. Keep your original video files to relink them when reopening.");
};
$("open").onclick = () => $("project-file").click();
$("project-file").onchange = async (event) => {
  try {
    const file = event.target.files[0]; if (!file) return;
    const data = JSON.parse(await file.text());
    if (data.version !== 1 || !Array.isArray(data.scenes) || !data.scenes.length || data.scenes.length > 200) throw new Error("Invalid project file.");
    const next = data.scenes.map(s => {
      if (!["video", "title", "plot"].includes(s.type) || !Number.isFinite(s.duration) || s.duration < 0.05 || s.duration > 3600) throw new Error("Invalid scene duration or type.");
      if (![s.background, s.foreground, s.accent].every(c => /^#[0-9a-f]{6}$/i.test(c))) throw new Error("Invalid scene color.");
      if (!Number.isFinite(s.fontSize) || s.fontSize < 36 || s.fontSize > 128 || !Number.isFinite(s.trim) || s.trim < 0) throw new Error("Invalid scene settings.");
      return makeScene({ ...s, title: String(s.title).slice(0, 500), subtitle: String(s.subtitle).slice(0, 500),
        fit: s.fit === "cover" ? "cover" : "contain",
        template: TEMPLATES.includes(s.template) ? s.template : "statement",
        expr: typeof s.expr === "string" ? s.expr.slice(0, 200) : "sin(x)",
        xmin: Number.isFinite(s.xmin) ? s.xmin : -6.5,
        xmax: Number.isFinite(s.xmax) ? s.xmax : 6.5 });
    });
    const captions = Array.isArray(data.captions)
      ? data.captions
          .filter(c => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && typeof c.text === "string")
          .slice(0, 2000)
          .map(c => ({ id: crypto.randomUUID(), start: c.start, end: c.end, text: c.text.slice(0, 300) }))
          .sort((a, b) => a.start - b.start)
      : [];
    commit();
    store.scenes = next;
    store.captions = captions;
    captionInfo();
    selectScene(0);
    status("Project opened. Import original videos with matching filenames to relink missing footage.");
  } catch (error) { status("Could not open project: " + error.message); }
  event.target.value = "";
};

// --- Source <video> element events ------------------------------------------
video.addEventListener("loadeddata", () => {
  if (store.pendingSeek !== null) { video.currentTime = store.pendingSeek; store.pendingSeek = null; }
});
video.addEventListener("error", () => {
  stop();
  status("The video could not be decoded. Import an H.264 MP4 or a browser-supported WebM.");
  if (store.recorder?.state === "recording") store.recorder.stop();
});

// --- Preview loop -----------------------------------------------------------
function frame(timestamp) {
  if (store.playing) {
    const dt = store.lastFrame ? Math.min(0.1, (timestamp - store.lastFrame) / 1000) : 0;
    // Wait for local video to load or seek, preserving its first frames.
    const active = sceneAt(store.position).scene;
    const canAdvance = active.type !== "video" || (store.loadedAsset === active.assetId && video.readyState >= 2 && !video.seeking);
    if (canAdvance) store.position += dt;
    if (store.position >= totalDuration()) {
      store.position = totalDuration();
      stop();
      if (store.recorder?.state === "recording") store.recorder.stop();
    }
  }
  store.lastFrame = timestamp;
  draw();
  requestAnimationFrame(frame);
}

// --- Undo / redo ------------------------------------------------------------
$("undo").onclick = undo;
$("redo").onclick = redo;
window.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  // Leave native text undo alone while a text field is focused.
  const el = document.activeElement;
  if (el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && el.type === "text"))) return;
  const k = e.key.toLowerCase();
  if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
});

// --- Storage: forget saved session ------------------------------------------
$("forget").onclick = async () => {
  if (!window.confirm("Forget the saved session? This clears the footage and project data stored in this browser.")) return;
  try { await clearAll(); } catch { /* ignore */ }
  for (const a of assets.values()) { try { URL.revokeObjectURL(a.url); } catch { /* ignore */ } }
  assets.clear();
  store.scenes = defaultScenes();
  store.captions = []; store.selected = 0; store.position = 0;
  captionInfo(); renderCaptionList();
  refresh(); // re-saves the fresh default project
  status("Saved session cleared. Starting fresh.");
};

// --- Boot -------------------------------------------------------------------
refresh();
updateButtons();
captionInfo();
renderCaptionList();
requestAnimationFrame(frame);

// Restore a saved session, then turn on autosave. Until enablePersist() runs,
// refresh()'s schedulePersist() is a no-op, so the lines above can't overwrite
// saved data before we've read it.
(async function restore() {
  let ok = false;
  try {
    const project = await loadProject();
    ok = true;
    if (project && Array.isArray(project.scenes) && project.scenes.length) {
      // Hydrate only the blobs this project still references; delete the rest.
      // Safe here because the undo history is empty on boot (no delete+undo race).
      const referenced = new Set(project.scenes.filter((s) => s.type === "video" && s.assetId).map((s) => s.assetId));
      const assetMap = await loadAssets();
      const orphans = [];
      for (const [id, rec] of assetMap) {
        if (referenced.has(id)) assets.set(id, { name: rec.name, duration: rec.duration, url: URL.createObjectURL(rec.blob), blob: rec.blob });
        else orphans.push(id);
      }
      if (orphans.length) deleteAssets(orphans).catch(() => { /* non-fatal */ });
      store.scenes = project.scenes.map((s) => makeScene({ ...s }));
      store.captions = Array.isArray(project.captions)
        ? project.captions.filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && typeof c.text === "string")
        : [];
      store.captionsOn = project.captionsOn !== false;
      $("captions-toggle").checked = store.captionsOn;
      store.selected = Math.min(Math.max(0, project.selected | 0), store.scenes.length - 1);
      store.position = startOf(store.selected);
      captionInfo();
      renderCaptionList();
      refresh();
      const stillMissing = store.scenes.some((s) => s.type === "video" && !assets.has(s.assetId));
      status(stillMissing
        ? "Restored your last session. Some footage wasn't in storage — re-import to relink it."
        : "Restored your last session from this browser.");
    }
  } catch { ok = false; }
  let note = ok ? "Your work is saved automatically in this browser." : "Automatic saving is unavailable in this browser.";
  if (ok) {
    const est = await usage();
    if (est && Number.isFinite(est.usage)) note += " " + (est.usage / 1048576).toFixed(1) + " MB used.";
  }
  $("storage-info").textContent = note;
  enablePersist();
})();
