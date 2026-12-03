// Scene-list / inspector rendering and the export UI lock.
import { store, assets, controls } from "./store.js";
import { $ } from "./dom.js";
import { startOf, totalDuration } from "./timeline.js";
import { draw } from "./render.js";
import { stop } from "./playback.js";
import { schedulePersist } from "./persistence.js";

export const EXPORT_LABEL = "Export (real-time, with audio)";
export const PRECISE_LABEL = "Export (frame-accurate · beta)";

// What each title template does with the two text fields.
const TEMPLATE_HINTS = {
  statement: "Big statement. Title is the headline; supporting text sits beneath it.",
  chapter: "Section intro. Supporting text is the eyebrow label (e.g. “Chapter 1”); title is the section name.",
  formula: "Centered callout for mathematics. Title is the formula; supporting text is the caption below it.",
  endcard: "Centered closing card. Title and supporting text are centered in the frame.",
  quote: "Centered pull quote. Title is the quote; supporting text is the attribution.",
  twocolumn: "Heading on the left, supporting text as a block on the right.",
  lowerthird: "A name/role strip near the bottom. Title is the name; supporting text is the role.",
};

export function selectScene(index) {
  if (store.exporting) return;
  stop();
  store.selected = index;
  store.position = startOf(index);
  refresh();
}

// Rebuild the scene list, the timeline strip and the inspector from state,
// then repaint the preview.
export function refresh() {
  const scene = store.scenes[store.selected];
  $("scenes").replaceChildren();
  $("timeline").replaceChildren();
  store.scenes.forEach((item, index) => {
    const button = document.createElement("button");
    button.className = "scene" + (store.selected === index ? " selected" : "");
    button.textContent = item.title.replaceAll("\n", " ") || (item.type === "video" ? "Video" : item.type === "plot" ? "Plot" : "Title card");
    const meta = document.createElement("small");
    meta.textContent = item.duration.toFixed(1) + "s · " + item.type + (item.type === "video" && !assets.has(item.assetId) ? " · relink footage" : "");
    button.append(meta);
    button.onclick = () => selectScene(index);
    $("scenes").append(button);
    const segment = document.createElement("button");
    segment.textContent = item.title || (item.type === "video" ? "Video" : item.type === "plot" ? "Plot" : "Title");
    segment.className = store.selected === index ? "selected" : "";
    segment.style.flex = item.duration + " 0 110px";
    segment.draggable = true;              // reorder handled by delegation in main.js
    segment.dataset.index = index;
    segment.title = "Drag to reorder";
    segment.onclick = () => selectScene(index);
    $("timeline").append(segment);
  });
  for (const key of controls) {
    const property = key === "font-size" ? "fontSize" : key;
    $(key).value = scene[property];
  }
  $("duration").max = scene.type === "video" && assets.has(scene.assetId)
    ? Math.max(0.05, assets.get(scene.assetId).duration - scene.trim) : 3600;
  $("video-controls").hidden = scene.type !== "video";
  $("plot-controls").hidden = scene.type !== "plot";
  $("template-field").hidden = scene.type !== "title";
  $("template-hint").hidden = scene.type !== "title";
  $("template-hint").textContent = scene.type !== "title" ? "" : (TEMPLATE_HINTS[scene.template] || TEMPLATE_HINTS.statement);
  $("media-info").textContent = scene.type === "video"
    ? (assets.has(scene.assetId) ? "Source: " + assets.get(scene.assetId).name : "Import the original file with the same name to relink this scene.") : "";
  $("delete").disabled = store.scenes.length === 1;
  $("scrub").max = totalDuration();
  store.position = Math.min(store.position, totalDuration());
  draw();
  schedulePersist();
}

// Disable the interface during an export, keeping the active control usable so
// a long frame-accurate render can still be cancelled.
export function lockUI(activeId, label) {
  store.exporting = true;
  document.querySelectorAll("button,input,textarea,select").forEach(el => el.disabled = true);
  document.querySelectorAll(".button").forEach(el => el.style.pointerEvents = "none");
  $(activeId).disabled = false;
  $(activeId).textContent = label;
}

export function unlockUI() {
  store.exporting = false; store.deterministic = false; store.cancelRequested = false;
  document.querySelectorAll("button,input,textarea,select").forEach(el => el.disabled = false);
  document.querySelectorAll(".button").forEach(el => el.style.pointerEvents = "");
  $("export").textContent = EXPORT_LABEL;
  $("export-precise").textContent = PRECISE_LABEL;
  refresh();
}
