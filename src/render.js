// The canvas renderer: one draw() that both the live preview loop and the
// frame-accurate export call, plus the helpers that keep footage frame-exact.
import { store, assets } from "./store.js";
import { sceneAt, totalDuration } from "./timeline.js";
import { $, canvas, ctx, video, status, format } from "./dom.js";
import { stop } from "./playback.js";

// Typography and motion tuned for calm, launch-video-style title cards.
const TITLE_FONT = '"Instrument Serif", Georgia, "Times New Roman", serif';
const TITLE_WEIGHT = "400";
const SUB_FONT = '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const SUB_FONT_SPEC = '500 36px ' + SUB_FONT;
export const AUDIO_RATE = 48000; // Opus-native; 48000 / 30 fps = 1600 samples per frame (integer)

const clamp01 = (v) => Math.min(1, Math.max(0, v));
// Expo-out: fast start, long gentle settle — reads as intentional rather than snappy.
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);

// Word-wrap text to a pixel width, honouring explicit newlines.
function wrap(text, maxWidth, font) {
  ctx.font = font;
  const result = [];
  for (const line of text.split("\n")) {
    let current = "";
    for (const word of line.split(" ")) {
      const next = current ? current + " " + word : word;
      if (ctx.measureText(next).width > maxWidth && current) { result.push(current); current = word; }
      else current = next;
    }
    result.push(current);
  }
  return result;
}

// Paint the current <video> frame into the canvas with the chosen framing.
function drawFrame(fit) {
  if (!video.videoWidth || !video.videoHeight) return;
  const scale = fit === "cover"
    ? Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight)
    : Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
  const w = video.videoWidth * scale, h = video.videoHeight * scale;
  ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
}

// Deterministically load and seek the source video to an exact time, resolving
// only once the frame at that time is decoded and ready to paint. This is what
// lets export step frame-by-frame instead of recording in real time.
export function seekVideoTo(assetId, target) {
  return new Promise((resolve, reject) => {
    const asset = assets.get(assetId);
    if (!asset) return resolve();
    const t = Math.min(Math.max(0, target), Math.max(0, asset.duration - 0.001));
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error("Could not decode " + asset.name)); };
    const timer = setTimeout(fail, 15000);
    function cleanup() {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      video.removeEventListener("error", fail);
    }
    video.addEventListener("error", fail, { once: true });
    if (store.loadedAsset !== assetId) {
      store.loadedAsset = assetId;
      video.addEventListener("seeked", done, { once: true });
      video.addEventListener("loadeddata", () => { video.currentTime = t; }, { once: true });
      video.src = asset.url;
      video.load();
      return;
    }
    if (Math.abs(video.currentTime - t) < 0.0005 && video.readyState >= 2 && !video.seeking) return done();
    video.addEventListener("seeked", done, { once: true });
    video.currentTime = t;
  });
}

// Deterministically mix the whole timeline's audio ahead of export: decode each
// clip once, place it (trimmed) at its scene's start on an offline timeline, and
// render a single stereo buffer. Title scenes are simply silence. Returns the two
// channel arrays (exactly frameCount * samplesPerFrame long) or null if nothing
// decodable contributes audio. Never throws for a single bad clip — it skips it,
// so a missing/absent audio track can't fail the whole export.
export async function buildTimelineAudio(frameCount, fps) {
  if (typeof OfflineAudioContext !== "function") return null;
  const samplesPerFrame = AUDIO_RATE / fps;
  const length = frameCount * samplesPerFrame;
  const offline = new OfflineAudioContext(2, length, AUDIO_RATE);
  const cache = new Map(); // object URL -> decoded AudioBuffer (or null if undecodable)
  let scheduled = 0, start = 0;
  for (const scene of store.scenes) {
    if (scene.type === "video" && assets.has(scene.assetId)) {
      const asset = assets.get(scene.assetId);
      if (!cache.has(asset.url)) {
        try {
          const bytes = await (await fetch(asset.url)).arrayBuffer();
          cache.set(asset.url, await offline.decodeAudioData(bytes));
        } catch { cache.set(asset.url, null); } // no audio track, or undecodable
      }
      const buf = cache.get(asset.url);
      if (buf) {
        const offset = Math.min(scene.trim, Math.max(0, buf.duration - 0.0001));
        const playDur = Math.max(0, Math.min(scene.duration, buf.duration - offset));
        if (playDur > 0) {
          const src = offline.createBufferSource();
          src.buffer = buf;
          src.connect(offline.destination);
          src.start(start, offset, playDur);
          scheduled++;
        }
      }
    }
    start += scene.duration;
  }
  if (!scheduled) return null;
  const rendered = await offline.startRendering();
  return { ch0: rendered.getChannelData(0), ch1: rendered.getChannelData(1), samplesPerFrame };
}

// The title templates a scene may use. Kept here so UI, validation and the
// renderer agree on one list.
export const TEMPLATES = ["statement", "chapter", "formula", "endcard", "quote", "twocolumn", "lowerthird"];

// How long the text block holds before fading out over the scene's final beat.
function sceneOutFade(scene, local) {
  return scene.duration > 1.2 ? easeOutCubic((scene.duration - local) / 0.45) : 1;
}

// Staggered line reveal shared by every template and the video lower third:
// each line fades in and settles upward, delayed a little after the one before.
function revealLines(lines, { font, x, baseY, lineH, align = "left", color, delay = 0, stagger = 0.12, rise = 46, outFade = 1, local = 0 }) {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  if (color) ctx.fillStyle = color;
  lines.forEach((line, i) => {
    const p = easeOutExpo(clamp01((local - (delay + i * stagger)) / 0.6));
    ctx.globalAlpha = p * outFade;
    ctx.fillText(line, x, baseY + i * lineH + (1 - p) * rise);
  });
  ctx.restore();
  ctx.globalAlpha = 1;
}

// Faint concentric rings that breathe — a quiet backdrop motif.
function drawRings(cx, cy, r1, r2, color) {
  const breathe = 1 + Math.sin(store.position * 0.6) * 0.012;
  ctx.save();
  ctx.globalAlpha = 0.09;
  ctx.strokeStyle = color; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, r1 * breathe, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, r2 * breathe, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

// Soft radial glow so flat fills feel lit rather than printed.
function drawGlow(cx, cy, accent) {
  const glow = ctx.createRadialGradient(cx, cy, 80, cx, cy, 1100);
  glow.addColorStop(0, accent + "22");
  glow.addColorStop(1, "transparent");
  ctx.save();
  ctx.fillStyle = glow; ctx.fillRect(0, 0, 1920, 1080);
  ctx.restore();
}

export function draw() {
  const { scene, local } = sceneAt(store.position);
  ctx.fillStyle = scene.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (scene.type === "video") drawVideoScene(scene, local);
  else if (scene.type === "plot") drawPlotScene(scene, local);
  else drawTitleCard(scene, local);
  drawCaptions();
  $("scrub").value = store.position;
  $("time").value = format(store.position) + " / " + format(totalDuration());
}

// Compile a user function expression into f(x). Math names are in scope via
// destructuring (no `with`), so it is strict-safe. Returns null on a bad
// expression. This runs only the user's own locally typed formula.
function compileExpr(expr) {
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function("x",
      "const {sin,cos,tan,asin,acos,atan,atan2,sinh,cosh,tanh,exp,log,log2,log10,sqrt,cbrt,abs,sign,pow,hypot,floor,ceil,round,min,max,PI,E}=Math; return (" + String(expr) + ");");
    const probe = fn(1);
    if (typeof probe !== "number") return null;
    return fn;
  } catch { return null; }
}

// An animated y = f(x) plot with grid and axes — for calculus/probability.
function drawPlotScene(scene, local) {
  if (!video.paused) video.pause();
  const outFade = sceneOutFade(scene, local);
  const fg = scene.foreground, accent = scene.accent;
  const x0 = 150, x1 = 1770, yTop = 250, yBot = 965; // plot rectangle
  const xmin = Number.isFinite(scene.xmin) ? scene.xmin : -6.5;
  const xmax = Number.isFinite(scene.xmax) ? scene.xmax : 6.5;
  const span = xmax - xmin || 1;
  const fn = compileExpr(scene.expr);

  // Sample the curve and find its vertical range.
  const N = 500;
  const xs = new Array(N + 1), ys = new Array(N + 1);
  let ymin = Infinity, ymax = -Infinity;
  if (fn) {
    for (let i = 0; i <= N; i++) {
      const x = xmin + span * i / N;
      let y; try { y = fn(x); } catch { y = NaN; }
      if (typeof y !== "number" || !Number.isFinite(y)) y = NaN;
      xs[i] = x; ys[i] = y;
      if (Number.isFinite(y)) { if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
    }
  }
  if (!Number.isFinite(ymin) || !Number.isFinite(ymax) || ymin === ymax) { ymin = -1; ymax = 1; }
  const yPad = (ymax - ymin) * 0.12; ymin -= yPad; ymax += yPad;
  const sx = (v) => x0 + (v - xmin) / span * (x1 - x0);
  const sy = (v) => yBot - (v - ymin) / (ymax - ymin) * (yBot - yTop);

  // Grid lines on integer coordinates.
  ctx.save();
  ctx.strokeStyle = fg; ctx.globalAlpha = 0.12; ctx.lineWidth = 1;
  for (let gx = Math.ceil(xmin); gx <= Math.floor(xmax); gx++) { ctx.beginPath(); ctx.moveTo(sx(gx), yTop); ctx.lineTo(sx(gx), yBot); ctx.stroke(); }
  for (let gy = Math.ceil(ymin); gy <= Math.floor(ymax); gy++) { ctx.beginPath(); ctx.moveTo(x0, sy(gy)); ctx.lineTo(x1, sy(gy)); ctx.stroke(); }
  ctx.restore();

  // Axes where zero is in range.
  ctx.save();
  ctx.strokeStyle = fg; ctx.globalAlpha = 0.4; ctx.lineWidth = 2;
  if (xmin <= 0 && xmax >= 0) { ctx.beginPath(); ctx.moveTo(sx(0), yTop); ctx.lineTo(sx(0), yBot); ctx.stroke(); }
  if (ymin <= 0 && ymax >= 0) { ctx.beginPath(); ctx.moveTo(x0, sy(0)); ctx.lineTo(x1, sy(0)); ctx.stroke(); }
  ctx.restore();

  // The curve, drawn progressively over the first ~0.9s. Gaps (NaN / jumps
  // across an asymptote) lift the pen so no spurious vertical line appears.
  if (fn) {
    const drawTo = Math.floor(N * easeOutCubic(clamp01(local / 0.9)));
    ctx.save();
    ctx.strokeStyle = accent; ctx.lineWidth = 5; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.globalAlpha = outFade;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= drawTo; i++) {
      const y = ys[i];
      if (!Number.isFinite(y) || y < ymin - (ymax - ymin) || y > ymax + (ymax - ymin)) { pen = false; continue; }
      const px = sx(xs[i]), py = sy(y);
      if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.restore();
  } else {
    revealLines(["Enter a valid f(x), e.g. sin(x)"], { font: SUB_FONT_SPEC, x: 960, baseY: 600, lineH: 48, align: "center", color: accent, outFade, local });
  }

  // Heading (top-left) and caption (bottom-left).
  const headSize = Math.round(scene.fontSize * 0.7);
  const headFont = TITLE_WEIGHT + " " + headSize + "px " + TITLE_FONT;
  if (scene.title) revealLines(wrap(scene.title, 1600, headFont).slice(0, 2), { font: headFont, x: x0, baseY: 180, lineH: headSize * 1.1, color: fg, outFade, local });
  if (scene.subtitle) revealLines(wrap(scene.subtitle, 1600, SUB_FONT_SPEC).slice(0, 1), { font: SUB_FONT_SPEC, x: x0, baseY: 1035, lineH: 44, color: fg, delay: 0.2, outFade, local });
}

// Burn in the caption active at the current time, bottom-centered over a
// translucent backing so it stays legible over any template or footage.
function drawCaptions() {
  if (!store.captionsOn || store.captions.length === 0) return;
  const t = store.position;
  const cue = store.captions.find(c => t >= c.start && t < c.end);
  if (!cue) return;
  const font = "500 46px " + SUB_FONT;
  const lineH = 56, padX = 36, padY = 16;
  const lines = wrap(cue.text, 1500, font).slice(0, 3);
  ctx.save();
  ctx.font = font;
  ctx.textAlign = "center";
  let maxW = 0;
  for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line).width);
  const boxW = Math.min(1640, maxW + padX * 2);
  const boxH = lines.length * lineH + padY * 2;
  const boxTop = 1020 - boxH;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(960 - boxW / 2, boxTop, boxW, boxH, 14); ctx.fill(); }
  else ctx.fillRect(960 - boxW / 2, boxTop, boxW, boxH);
  ctx.fillStyle = "#ffffff";
  lines.forEach((line, i) => ctx.fillText(line, 960, boxTop + padY + 40 + i * lineH));
  ctx.restore();
}

function drawVideoScene(scene, local) {
  const asset = assets.get(scene.assetId);
  const titleFont = TITLE_WEIGHT + " " + scene.fontSize + "px " + TITLE_FONT;
  const lineH = scene.fontSize * 1.14;
  const outFade = sceneOutFade(scene, local);
  if (!asset) {
    // Footage not linked: a centered prompt instead of the frame.
    revealLines(["Relink your original footage"], { font: titleFont, x: 960, baseY: 540, lineH, align: "center", color: scene.foreground, rise: 40, outFade, local });
    return;
  }
  const target = scene.trim + Math.max(0, local);
  // In deterministic (frame-accurate) export, seekVideoTo() has already loaded
  // and seeked the source to the exact frame, so draw() must not mutate
  // currentTime or start playback — it only paints the ready frame.
  if (store.deterministic) {
    if (video.readyState >= 2) drawFrame(scene.fit);
  } else if (store.loadedAsset !== scene.assetId) {
    video.pause();
    store.loadedAsset = scene.assetId;
    store.pendingSeek = target;
    video.src = asset.url;
    video.load();
  } else if (video.readyState >= 2 && !video.seeking) {
    if (Math.abs(video.currentTime - target) > (store.playing ? 0.3 : 0.03)) {
      video.currentTime = Math.min(target, asset.duration - 0.001);
    }
    if (store.playing && video.paused) video.play().catch(() => { stop(); status("Video playback failed. Try another browser or file."); });
    drawFrame(scene.fit);
  }
  if (!scene.title && !scene.subtitle) return;
  // Legibility gradient, then a left-aligned lower third.
  const gradient = ctx.createLinearGradient(0, 500, 0, 1080);
  gradient.addColorStop(0, "transparent"); gradient.addColorStop(1, "#000b");
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1920, 1080);
  const lines = wrap(scene.title, 1570, titleFont).slice(0, 5);
  const baseY = 790 - (lines.length - 1) * lineH;
  revealLines(lines, { font: titleFont, x: 130, baseY, lineH, color: scene.foreground, outFade, local });
  const subLines = wrap(scene.subtitle, 1570, SUB_FONT_SPEC).slice(0, 2);
  const subY = Math.min(1000, baseY + lines.length * lineH + 40);
  revealLines(subLines, { font: SUB_FONT_SPEC, x: 135, baseY: subY, lineH: 48, color: scene.foreground, delay: 0.18 + lines.length * 0.12, stagger: 0.1, rise: 30, outFade, local });
}

function drawTitleCard(scene, local) {
  if (!video.paused) video.pause();
  const template = TEMPLATES.includes(scene.template) ? scene.template : "statement";
  const outFade = sceneOutFade(scene, local);
  const fg = scene.foreground, accent = scene.accent;
  const titleFont = TITLE_WEIGHT + " " + scene.fontSize + "px " + TITLE_FONT;
  const lineH = scene.fontSize * 1.14;
  const title = wrap(scene.title, 1570, titleFont);
  const bar = easeOutExpo(clamp01(local / 0.55));

  if (template === "chapter") {
    // Section intro: tracked uppercase eyebrow over a large section title.
    drawGlow(1620, 150, accent);
    drawRings(1750, 170, 290, 240, fg);
    ctx.save(); ctx.fillStyle = accent; ctx.fillRect(130, 300, 95 * bar, 8); ctx.restore();
    if (scene.subtitle) {
      ctx.save();
      ctx.letterSpacing = "6px";
      revealLines([scene.subtitle.replaceAll("\n", " ").toUpperCase().slice(0, 60)],
        { font: "500 40px " + SUB_FONT, x: 130, baseY: 392, lineH: 48, color: accent, delay: 0.05, rise: 24, outFade, local });
      ctx.restore();
    }
    revealLines(title.slice(0, 4), { font: titleFont, x: 130, baseY: 500, lineH, color: fg, delay: 0.2, outFade, local });
    return;
  }

  if (template === "formula") {
    // Centered formula callout with an accent underline and a caption.
    drawGlow(960, 540, accent);
    const fFont = TITLE_WEIGHT + " " + Math.round(scene.fontSize * 1.12) + "px " + TITLE_FONT;
    const fLineH = Math.round(scene.fontSize * 1.12) * 1.2;
    const fLines = title.slice(0, 3);
    const blockTop = 520 - (fLines.length * fLineH) / 2;
    revealLines(fLines, { font: fFont, x: 960, baseY: blockTop + fLineH * 0.78, lineH: fLineH, align: "center", color: fg, stagger: 0.1, rise: 30, outFade, local });
    const u = easeOutExpo(clamp01((local - 0.18) / 0.6));
    const underlineY = blockTop + fLines.length * fLineH + 24;
    ctx.save(); ctx.globalAlpha = outFade; ctx.fillStyle = accent; ctx.fillRect(960 - 110 * u, underlineY, 220 * u, 6); ctx.restore();
    const subLines = wrap(scene.subtitle, 1400, SUB_FONT_SPEC).slice(0, 2);
    revealLines(subLines, { font: SUB_FONT_SPEC, x: 960, baseY: underlineY + 64, lineH: 48, align: "center", color: fg, delay: 0.3, stagger: 0.1, rise: 24, outFade, local });
    return;
  }

  if (template === "endcard") {
    // Centered closing card over the ring motif.
    drawGlow(960, 540, accent);
    drawRings(960, 540, 380, 320, fg);
    ctx.save(); ctx.fillStyle = accent; ctx.fillRect(960 - 48 * bar, 420, 96 * bar, 8); ctx.restore();
    const lines = title.slice(0, 3);
    const top = 540 - (lines.length * lineH) / 2;
    revealLines(lines, { font: titleFont, x: 960, baseY: top + lineH * 0.78, lineH, align: "center", color: fg, delay: 0.15, stagger: 0.1, rise: 30, outFade, local });
    const subLines = wrap(scene.subtitle, 1400, SUB_FONT_SPEC).slice(0, 2);
    revealLines(subLines, { font: SUB_FONT_SPEC, x: 960, baseY: top + lines.length * lineH + 60, lineH: 48, align: "center", color: fg, delay: 0.35, stagger: 0.1, rise: 24, outFade, local });
    return;
  }

  if (template === "quote") {
    // Centered pull quote with a large faint quotation mark and attribution.
    drawGlow(960, 540, accent);
    ctx.save();
    ctx.globalAlpha = 0.16 * easeOutExpo(clamp01(local / 0.5)) * outFade;
    ctx.fillStyle = accent; ctx.textAlign = "left";
    ctx.font = "700 300px " + TITLE_FONT;
    ctx.fillText("“", 150, 430);
    ctx.restore();
    const lines = title.slice(0, 4);
    const top = 520 - (lines.length * lineH) / 2;
    revealLines(lines, { font: titleFont, x: 960, baseY: top + lineH * 0.78, lineH, align: "center", color: fg, stagger: 0.1, outFade, local });
    const subLines = wrap(scene.subtitle, 1200, SUB_FONT_SPEC).slice(0, 1);
    revealLines(subLines, { font: "500 36px " + SUB_FONT, x: 960, baseY: top + lines.length * lineH + 72, lineH: 48, align: "center", color: accent, delay: 0.3, rise: 24, outFade, local });
    return;
  }

  if (template === "twocolumn") {
    // Heading on the left, a block of supporting text on the right.
    drawGlow(1620, 150, accent);
    ctx.save(); ctx.fillStyle = accent; ctx.fillRect(130, 170, 95 * bar, 8); ctx.restore();
    const leftLines = wrap(scene.title, 760, titleFont).slice(0, 6);
    revealLines(leftLines, { font: titleFont, x: 130, baseY: 430, lineH, color: fg, outFade, local });
    const bodyFont = "400 34px " + SUB_FONT;
    const rightLines = wrap(scene.subtitle, 780, bodyFont).slice(0, 11);
    revealLines(rightLines, { font: bodyFont, x: 1010, baseY: 436, lineH: 50, color: fg, delay: 0.25, stagger: 0.06, rise: 24, outFade, local });
    return;
  }

  if (template === "lowerthird") {
    // A name/role strip near the bottom with a vertical accent that grows in.
    const nameSize = Math.round(scene.fontSize * 0.8);
    const nameFont = TITLE_WEIGHT + " " + nameSize + "px " + TITLE_FONT;
    const nameLineH = nameSize * 1.12;
    const nameLines = wrap(scene.title, 1300, nameFont).slice(0, 2);
    const baseY = 824;
    const grow = easeOutExpo(clamp01(local / 0.5));
    const barH = nameLines.length * nameLineH + 54;
    ctx.save(); ctx.globalAlpha = outFade; ctx.fillStyle = accent;
    ctx.fillRect(130, baseY - nameSize * 0.78, 10, barH * grow);
    ctx.restore();
    revealLines(nameLines, { font: nameFont, x: 172, baseY, lineH: nameLineH, color: fg, outFade, local });
    const roleLines = wrap(scene.subtitle, 1300, SUB_FONT_SPEC).slice(0, 1);
    revealLines(roleLines, { font: "500 32px " + SUB_FONT, x: 172, baseY: baseY + nameLines.length * nameLineH + 18, lineH: 44, color: accent, delay: 0.2, rise: 20, outFade, local });
    return;
  }

  // statement (default): big left-aligned headline with supporting text.
  drawGlow(1620, 150, accent);
  drawRings(1750, 170, 290, 240, fg);
  ctx.save(); ctx.fillStyle = accent; ctx.fillRect(130, 170, 95 * bar, 8); ctx.restore();
  const lines = title.slice(0, 5);
  revealLines(lines, { font: titleFont, x: 130, baseY: 380, lineH, color: fg, outFade, local });
  const subLines = wrap(scene.subtitle, 1570, SUB_FONT_SPEC).slice(0, 2);
  const subY = Math.min(1000, 380 + lines.length * lineH + 40);
  revealLines(subLines, { font: SUB_FONT_SPEC, x: 135, baseY: subY, lineH: 48, color: fg, delay: 0.18 + lines.length * 0.12, stagger: 0.1, rise: 30, outFade, local });
}
