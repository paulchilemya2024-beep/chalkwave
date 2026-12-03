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

export function draw() {
  const { scene, local } = sceneAt(store.position);
  ctx.fillStyle = scene.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let missing = false;
  if (scene.type === "video") {
    const asset = assets.get(scene.assetId);
    if (asset) {
      const target = scene.trim + Math.max(0, local);
      // In deterministic (frame-accurate) export, seekVideoTo() has already
      // loaded and seeked the source to the exact frame, so draw() must not
      // mutate currentTime or start playback — it only paints the ready frame.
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
    } else missing = true;
    if (scene.title || scene.subtitle) {
      const gradient = ctx.createLinearGradient(0, 500, 0, 1080);
      gradient.addColorStop(0, "transparent"); gradient.addColorStop(1, "#000b");
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1920, 1080);
    }
  } else {
    if (!video.paused) video.pause();
    // Soft radial depth so flat fills feel lit, not printed.
    const glow = ctx.createRadialGradient(1620, 150, 80, 1620, 150, 1100);
    glow.addColorStop(0, scene.accent + "22");
    glow.addColorStop(1, "transparent");
    ctx.fillStyle = glow; ctx.fillRect(0, 0, 1920, 1080);
    // Breathing concentric geometry — slow, almost subliminal motion.
    const breathe = 1 + Math.sin(store.position * 0.6) * 0.012;
    ctx.globalAlpha = 0.09;
    ctx.strokeStyle = scene.foreground; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(1750, 170, 290 * breathe, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(1750, 170, 240 * breathe, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1;
    // Accent bar draws itself in from the left on entrance.
    const bar = easeOutExpo(clamp01(local / 0.55));
    ctx.fillStyle = scene.accent;
    ctx.fillRect(130, 170, 95 * bar, 8);
  }
  // Lines reveal one after another and settle upward; the whole block fades
  // out over the scene's final beat so cuts never feel abrupt.
  const titleFont = TITLE_WEIGHT + " " + scene.fontSize + "px " + TITLE_FONT;
  const lines = wrap(missing ? "Relink your original footage" : scene.title, 1570, titleFont).slice(0, 5);
  const subLines = wrap(scene.subtitle, 1570, SUB_FONT_SPEC).slice(0, 2);
  const outFade = scene.duration > 1.2 ? easeOutCubic((scene.duration - local) / 0.45) : 1;
  const lineH = scene.fontSize * 1.14;
  const baseY = scene.type === "video" ? 790 - (lines.length - 1) * lineH : 380;
  ctx.save();
  ctx.fillStyle = scene.foreground;
  ctx.font = titleFont;
  lines.forEach((line, i) => {
    const p = easeOutExpo(clamp01((local - i * 0.12) / 0.6));
    ctx.globalAlpha = p * outFade;
    ctx.fillText(line, 130, baseY + i * lineH + (1 - p) * 46);
  });
  ctx.font = SUB_FONT_SPEC;
  const subY = Math.min(1000, baseY + lines.length * lineH + 40);
  subLines.forEach((line, i) => {
    const p = easeOutExpo(clamp01((local - (0.18 + lines.length * 0.12 + i * 0.1)) / 0.6));
    ctx.globalAlpha = p * outFade;
    ctx.fillText(line, 135, subY + i * 48 + (1 - p) * 30);
  });
  ctx.restore();
  ctx.globalAlpha = 1;
  $("scrub").value = store.position;
  $("time").value = format(store.position) + " / " + format(totalDuration());
}
