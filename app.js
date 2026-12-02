const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const video = $("source-video");
const controls = ["title", "subtitle", "duration", "trim", "fit", "font-size", "background", "foreground", "accent"];
const assets = new Map();
let scenes = [
  makeScene({title: "An idea worth\nunderstanding.", subtitle: "Mathematics with Paul", duration: 5}),
  makeScene({title: "Start with a question.", subtitle: "Build the explanation, one step at a time.", duration: 5, background: "#173835"})
];
let selected = 0;
let position = 0;
let playing = false;
let exporting = false;
let deterministic = false;
let lastFrame = 0;
let loadedAsset = null;
let audioContext;
let audioDestination;
let recorder;
let exportChunks = [];
let pendingSeek = null;

// Typography and motion tuned for calm, launch-video-style title cards.
const TITLE_FONT = '"Instrument Serif", Georgia, "Times New Roman", serif';
const TITLE_WEIGHT = "400";
const SUB_FONT = '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
const SUB_FONT_SPEC = '500 36px ' + SUB_FONT;
const AUDIO_RATE = 48000; // Opus-native; 48000 / 30 fps = 1600 samples per frame (integer)
const clamp01 = (v) => Math.min(1, Math.max(0, v));
// Expo-out: fast start, long gentle settle — reads as intentional rather than snappy.
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);

function makeScene(values = {}) {
  return {id: crypto.randomUUID(), type: "title", title: "", subtitle: "", duration: 5,
    trim: 0, fit: "contain", fontSize: 94, background: "#ecebe6",
    foreground: "#162b2a", accent: "#a45237", ...values};
}
function totalDuration() { return scenes.reduce((sum, scene) => sum + scene.duration, 0); }
function sceneAt(time) {
  let start = 0;
  for (let i = 0; i < scenes.length; i++) {
    if (time < start + scenes[i].duration || i === scenes.length - 1) return {scene: scenes[i], local: time - start, index: i};
    start += scenes[i].duration;
  }
}
function startOf(index) { return scenes.slice(0, index).reduce((sum, scene) => sum + scene.duration, 0); }
function status(message) { $("status").textContent = message; }
function format(seconds) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}
function stop() {
  playing = false;
  video.pause();
  $("play").textContent = "Play";
}
function selectScene(index) {
  if (exporting) return;
  stop();
  selected = index;
  position = startOf(index);
  refresh();
}
function refresh() {
  const scene = scenes[selected];
  $("scenes").replaceChildren();
  $("timeline").replaceChildren();
  scenes.forEach((item, index) => {
    const button = document.createElement("button");
    button.className = "scene" + (selected === index ? " selected" : "");
    button.textContent = item.title.replaceAll("\n", " ") || (item.type === "video" ? "Video" : "Title card");
    const meta = document.createElement("small");
    meta.textContent = item.duration.toFixed(1) + "s · " + item.type + (item.type === "video" && !assets.has(item.assetId) ? " · relink footage" : "");
    button.append(meta);
    button.onclick = () => selectScene(index);
    $("scenes").append(button);
    const segment = document.createElement("button");
    segment.textContent = item.title || "Video";
    segment.className = selected === index ? "selected" : "";
    segment.style.flex = item.duration + " 0 110px";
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
  $("media-info").textContent = scene.type === "video"
    ? (assets.has(scene.assetId) ? "Source: " + assets.get(scene.assetId).name : "Import the original file with the same name to relink this scene.") : "";
  $("delete").disabled = scenes.length === 1;
  $("scrub").max = totalDuration();
  position = Math.min(position, totalDuration());
  draw();
}
for (const key of controls) {
  $(key).addEventListener("input", () => {
    if (exporting) return;
    stop();
    const scene = scenes[selected];
    const property = key === "font-size" ? "fontSize" : key;
    let value = $(key).value;
    if (["duration", "trim", "font-size"].includes(key)) {
      value = Number(value);
      if (!Number.isFinite(value)) return;
      value = Math.max(key === "trim" ? 0 : key === "duration" ? 0.05 : 36, value);
    }
    scene[property] = value;
    if (scene.type === "video" && assets.has(scene.assetId)) {
      const max = assets.get(scene.assetId).duration;
      scene.trim = Math.min(scene.trim, Math.max(0, max - 0.05));
      scene.duration = Math.min(scene.duration, max - scene.trim);
    }
    position = startOf(selected);
    refresh();
  });
}
function addTitle() {
  scenes.push(makeScene({title: "Your next idea", subtitle: "Add a clear explanation."}));
  selectScene(scenes.length - 1);
}
$("add-title").onclick = addTitle;
$("duplicate").onclick = () => {
  scenes.splice(selected + 1, 0, {...scenes[selected], id: crypto.randomUUID()});
  selectScene(selected + 1);
};
$("delete").onclick = () => {
  if (scenes.length < 2) return;
  scenes.splice(selected, 1);
  selectScene(Math.min(selected, scenes.length - 1));
};
for (const [id, offset] of [["earlier", -1], ["later", 1]]) {
  $(id).onclick = () => {
    const destination = selected + offset;
    if (destination < 0 || destination >= scenes.length) return;
    [scenes[selected], scenes[destination]] = [scenes[destination], scenes[selected]];
    selectScene(destination);
  };
}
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
      } else resolve({name: file.name, url, duration: probe.duration});
    };
    probe.onerror = () => { clearTimeout(timeout); URL.revokeObjectURL(url); reject(new Error("Unsupported or damaged video: " + file.name)); };
    probe.src = url;
  });
}
$("media").onchange = async (event) => {
  for (const file of event.target.files) {
    try {
      const asset = await readMetadata(file);
      const missing = scenes.filter(s => s.type === "video" && s.assetName === file.name && !assets.has(s.assetId));
      if (missing.length) {
        missing.forEach(s => assets.set(s.assetId, asset));
      } else {
        const id = crypto.randomUUID();
        assets.set(id, asset);
        scenes.push(makeScene({type: "video", title: "", subtitle: "", assetId: id, assetName: file.name,
          duration: asset.duration, foreground: "#ffffff", background: "#101217"}));
      }
      status("Imported " + file.name);
    } catch (error) { status(error.message); }
  }
  event.target.value = "";
  selectScene(scenes.length - 1);
};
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
function seekVideoTo(assetId, target) {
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
    video.addEventListener("error", fail, {once: true});
    if (loadedAsset !== assetId) {
      loadedAsset = assetId;
      video.addEventListener("seeked", done, {once: true});
      video.addEventListener("loadeddata", () => { video.currentTime = t; }, {once: true});
      video.src = asset.url;
      video.load();
      return;
    }
    if (Math.abs(video.currentTime - t) < 0.0005 && video.readyState >= 2 && !video.seeking) return done();
    video.addEventListener("seeked", done, {once: true});
    video.currentTime = t;
  });
}
// Deterministically mix the whole timeline's audio ahead of export: decode each
// clip once, place it (trimmed) at its scene's start on an offline timeline, and
// render a single stereo buffer. Title scenes are simply silence. Returns the two
// channel arrays (exactly frameCount * samplesPerFrame long) or null if nothing
// decodable contributes audio. Never throws for a single bad clip — it skips it,
// so a missing/absent audio track can't fail the whole export.
async function buildTimelineAudio(frameCount, fps) {
  if (typeof OfflineAudioContext !== "function") return null;
  const samplesPerFrame = AUDIO_RATE / fps;
  const length = frameCount * samplesPerFrame;
  const offline = new OfflineAudioContext(2, length, AUDIO_RATE);
  const cache = new Map(); // object URL -> decoded AudioBuffer (or null if undecodable)
  let scheduled = 0, start = 0;
  for (const scene of scenes) {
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
  return {ch0: rendered.getChannelData(0), ch1: rendered.getChannelData(1), samplesPerFrame};
}
function draw() {
  const {scene, local} = sceneAt(position);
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
      if (deterministic) {
        if (video.readyState >= 2) drawFrame(scene.fit);
      } else if (loadedAsset !== scene.assetId) {
        video.pause();
        loadedAsset = scene.assetId;
        pendingSeek = target;
        video.src = asset.url;
        video.load();
      } else if (video.readyState >= 2 && !video.seeking) {
        if (Math.abs(video.currentTime - target) > (playing ? 0.3 : 0.03)) {
          video.currentTime = Math.min(target, asset.duration - 0.001);
        }
        if (playing && video.paused) video.play().catch(() => { stop(); status("Video playback failed. Try another browser or file."); });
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
    const breathe = 1 + Math.sin(position * 0.6) * 0.012;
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
  $("scrub").value = position;
  $("time").value = format(position) + " / " + format(totalDuration());
}
video.addEventListener("loadeddata", () => {
  if (pendingSeek !== null) { video.currentTime = pendingSeek; pendingSeek = null; }
});
video.addEventListener("error", () => {
  stop();
  status("The video could not be decoded. Import an H.264 MP4 or a browser-supported WebM.");
  if (recorder?.state === "recording") recorder.stop();
});
function frame(timestamp) {
  if (playing) {
    const dt = lastFrame ? Math.min(0.1, (timestamp - lastFrame) / 1000) : 0;
    // Wait for local video to load or seek, preserving its first frames.
    const active = sceneAt(position).scene;
    const canAdvance = active.type !== "video" || (loadedAsset === active.assetId && video.readyState >= 2 && !video.seeking);
    if (canAdvance) position += dt;
    if (position >= totalDuration()) {
      position = totalDuration();
      stop();
      if (recorder?.state === "recording") recorder.stop();
    }
  }
  lastFrame = timestamp;
  draw();
  requestAnimationFrame(frame);
}
async function enableAudio() {
  if (!audioContext) {
    audioContext = new AudioContext();
    audioDestination = audioContext.createMediaStreamDestination();
    const source = audioContext.createMediaElementSource(video);
    source.connect(audioContext.destination);
    source.connect(audioDestination);
  }
  await audioContext.resume();
}
$("play").onclick = async () => {
  if (playing) return stop();
  await enableAudio();
  if (position >= totalDuration()) position = 0;
  playing = true; lastFrame = 0; $("play").textContent = "Pause";
};
$("scrub").oninput = () => { if (exporting) return; stop(); position = Number($("scrub").value); draw(); };
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
$("save").onclick = () => {
  download(new Blob([JSON.stringify({version: 1, scenes}, null, 2)], {type: "application/json"}), "chalkwave-project.json");
  status("Saved project settings. Keep your original video files to relink them when reopening.");
};
$("open").onclick = () => $("project-file").click();
$("project-file").onchange = async (event) => {
  try {
    const file = event.target.files[0]; if (!file) return;
    const data = JSON.parse(await file.text());
    if (data.version !== 1 || !Array.isArray(data.scenes) || !data.scenes.length || data.scenes.length > 200) throw new Error("Invalid project file.");
    const next = data.scenes.map(s => {
      if (!["video", "title"].includes(s.type) || !Number.isFinite(s.duration) || s.duration < 0.05 || s.duration > 3600) throw new Error("Invalid scene duration or type.");
      if (![s.background, s.foreground, s.accent].every(c => /^#[0-9a-f]{6}$/i.test(c))) throw new Error("Invalid scene color.");
      if (!Number.isFinite(s.fontSize) || s.fontSize < 36 || s.fontSize > 128 || !Number.isFinite(s.trim) || s.trim < 0) throw new Error("Invalid scene settings.");
      return makeScene({...s, title: String(s.title).slice(0, 500), subtitle: String(s.subtitle).slice(0, 500), fit: s.fit === "cover" ? "cover" : "contain"});
    });
    scenes = next; selectScene(0);
    status("Project opened. Import original videos with matching filenames to relink missing footage.");
  } catch (error) { status("Could not open project: " + error.message); }
  event.target.value = "";
};
const EXPORT_LABEL = "Export (real-time, with audio)";
const PRECISE_LABEL = "Export (frame-accurate · beta)";
function lockUI(activeId, label) {
  exporting = true;
  document.querySelectorAll("button,input,textarea,select").forEach(el => el.disabled = true);
  document.querySelectorAll(".button").forEach(el => el.style.pointerEvents = "none");
  $(activeId).disabled = false; // keep the active control usable (e.g. to cancel)
  $(activeId).textContent = label;
}
function unlockUI() {
  exporting = false; deterministic = false; cancelRequested = false;
  document.querySelectorAll("button,input,textarea,select").forEach(el => el.disabled = false);
  document.querySelectorAll(".button").forEach(el => el.style.pointerEvents = "");
  $("export").textContent = EXPORT_LABEL;
  $("export-precise").textContent = PRECISE_LABEL;
  refresh();
}

// Frame-accurate export: render every frame deterministically (waiting for each
// source-video frame to decode) and feed the canvas through a WebCodecs
// VideoFrame -> MediaStreamTrackGenerator track, which MediaRecorder muxes to
// WebM. Unlike the real-time path, timing never depends on wall-clock speed, so
// loading pauses and dropped frames can't leak into the output. Video only for
// now; use the real-time export when you need source audio in the file.
let cancelRequested = false;
let exportErrorMsg = "";
$("export-precise").onclick = async () => {
  if (exporting) { cancelRequested = true; status("Cancelling…"); return; }
  if (scenes.some(s => s.type === "video" && !assets.has(s.assetId))) return status("Relink missing footage before exporting.");
  if (!window.MediaStreamTrackGenerator || typeof window.VideoFrame !== "function" || !window.MediaRecorder) {
    return status("Frame-accurate export needs WebCodecs + MediaStreamTrackGenerator (desktop Chrome or Edge). Use the real-time export instead.");
  }
  const mime = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return status("This browser cannot record WebM. Try desktop Chrome or Edge.");
  const fps = 30;
  const total = totalDuration();
  const frameCount = Math.max(1, Math.round(total * fps));
  let generator, writer, stream, audioGen, audioWriter;
  let hadAudio = false;
  try {
    stop();
    cancelRequested = false;
    exportErrorMsg = "";
    deterministic = true;
    lockUI("export-precise", "Preparing…");
    await document.fonts.ready;

    // Pre-render the timeline audio deterministically (best-effort: video-only
    // if WebCodecs audio is unavailable or nothing decodable contributes sound).
    let audio = null;
    if (typeof window.AudioData === "function" && scenes.some(s => s.type === "video" && assets.has(s.assetId))) {
      status("Preparing audio…");
      try { audio = await buildTimelineAudio(frameCount, fps); } catch { audio = null; }
    }
    if (cancelRequested) { unlockUI(); return status("Export cancelled."); }
    hadAudio = !!audio;

    generator = new MediaStreamTrackGenerator({kind: "video"});
    writer = generator.writable.getWriter();
    const tracks = [generator];
    if (audio) {
      audioGen = new MediaStreamTrackGenerator({kind: "audio"});
      audioWriter = audioGen.writable.getWriter();
      tracks.push(audioGen);
    }
    stream = new MediaStream(tracks);
    exportChunks = [];
    recorder = new MediaRecorder(stream, {mimeType: mime, videoBitsPerSecond: 12000000});
    recorder.ondataavailable = e => { if (e.data.size) exportChunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (exportErrorMsg) {
        status("Frame-accurate export failed: " + exportErrorMsg);
      } else if (!cancelRequested && exportChunks.length) {
        download(new Blob(exportChunks, {type: "video/webm"}), "chalkwave-export.webm");
        status("Frame-accurate render finished (" + (hadAudio ? "with audio" : "video only") + "). Decode or play the file to confirm timing, audio sync, and resolution before publishing.");
      } else {
        status(cancelRequested ? "Export cancelled." : "Nothing was recorded. Try the real-time export.");
      }
      exportErrorMsg = "";
      unlockUI();
    };
    recorder.onerror = () => { status("Export failed while encoding."); if (recorder.state !== "inactive") recorder.stop(); };

    lockUI("export-precise", "Rendering 0%");
    loadedAsset = null;
    recorder.start();
    const frameDur = Math.round(1e6 / fps);
    const spf = audio ? audio.samplesPerFrame : 0;
    const scratch = audio ? new Float32Array(spf * 2) : null;
    for (let f = 0; f < frameCount; f++) {
      if (cancelRequested) break;
      position = Math.min(total, f / fps);
      const {scene, local} = sceneAt(position);
      if (scene.type === "video" && assets.has(scene.assetId)) {
        await seekVideoTo(scene.assetId, scene.trim + Math.max(0, local));
      }
      await writer.ready;
      draw();
      // Round each timestamp from the exact time so rounding error never
      // accumulates across a long render.
      const vf = new VideoFrame(canvas, {timestamp: Math.round(f * 1e6 / fps), duration: frameDur});
      await writer.write(vf);
      vf.close();
      if (audio) {
        const s = f * spf;
        scratch.set(audio.ch0.subarray(s, s + spf), 0);
        scratch.set(audio.ch1.subarray(s, s + spf), spf);
        await audioWriter.ready;
        const ad = new AudioData({format: "f32-planar", sampleRate: AUDIO_RATE, numberOfChannels: 2, numberOfFrames: spf, timestamp: Math.round(s * 1e6 / AUDIO_RATE), data: scratch});
        await audioWriter.write(ad);
        ad.close();
      }
      $("export-precise").textContent = "Rendering " + Math.round((f + 1) / frameCount * 100) + "% (cancel)";
    }
    await writer.close();
    if (audioWriter) await audioWriter.close();
    if (recorder.state !== "inactive") recorder.stop();
  } catch (error) {
    exportErrorMsg = error.message || String(error);
    try { await writer?.abort(); } catch {}
    try { await audioWriter?.abort(); } catch {}
    stream?.getTracks().forEach(t => t.stop());
    if (recorder && recorder.state !== "inactive") {
      recorder.stop(); // onstop reports exportErrorMsg and unlocks the UI
    } else {
      status("Frame-accurate export failed: " + exportErrorMsg);
      exportErrorMsg = "";
      unlockUI();
    }
  }
};
$("export").onclick = async () => {
  if (exporting) return;
  if (scenes.some(s => s.type === "video" && !assets.has(s.assetId))) return status("Relink missing footage before exporting.");
  if (!window.MediaRecorder || !canvas.captureStream) return status("Video export requires a browser supporting MediaRecorder and canvas.captureStream, such as desktop Chrome or Edge.");
  const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return status("This browser cannot record WebM. Try desktop Chrome or Edge.");
  let stream;
  try {
    stop(); await document.fonts.ready; await enableAudio();
    stream = canvas.captureStream(30);
    audioDestination.stream.getAudioTracks().forEach(t => stream.addTrack(t.clone()));
    exportChunks = [];
    recorder = new MediaRecorder(stream, {mimeType: mime, videoBitsPerSecond: 12000000});
    recorder.ondataavailable = e => { if (e.data.size) exportChunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (exportChunks.length) download(new Blob(exportChunks, {type: mime}), "chalkwave-export.webm");
      unlockUI();
      status("Recording finished. Check your exported video before publishing.");
    };
    recorder.onerror = () => { stop(); status("Export failed. Try a shorter project."); if (recorder.state !== "inactive") recorder.stop(); };
    lockUI("export", "Recording…");
    position = 0; loadedAsset = null; lastFrame = 0;
    draw();
    recorder.start(1000);
    playing = true;
    status("Exporting at playback speed. Keep this tab visible and wait until the download starts.");
  } catch (error) {
    stream?.getTracks().forEach(t => t.stop());
    stop(); unlockUI();
    status("Export failed: " + error.message);
  }
};
refresh();
requestAnimationFrame(frame);
