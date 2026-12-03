// The two export pipelines. Importing this module wires up both export buttons.
import { store, assets } from "./store.js";
import { $, canvas, status, download } from "./dom.js";
import { totalDuration, sceneAt } from "./timeline.js";
import { draw, seekVideoTo, buildTimelineAudio, AUDIO_RATE } from "./render.js";
import { stop, enableAudio } from "./playback.js";
import { lockUI, unlockUI } from "./ui.js";

// Frame-accurate export: render every frame deterministically (waiting for each
// source-video frame to decode), mix the timeline audio with an offline pass,
// and feed canvas + audio through WebCodecs VideoFrame/AudioData -> two
// MediaStreamTrackGenerator tracks that MediaRecorder muxes to WebM. Timing never
// depends on wall-clock speed, so loading pauses and dropped frames can't leak in.
$("export-precise").onclick = async () => {
  if (store.exporting) { store.cancelRequested = true; status("Cancelling…"); return; }
  if (store.scenes.some(s => s.type === "video" && !assets.has(s.assetId))) return status("Relink missing footage before exporting.");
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
    store.cancelRequested = false;
    store.exportErrorMsg = "";
    store.deterministic = true;
    lockUI("export-precise", "Preparing…");
    await document.fonts.ready;

    // Pre-render the timeline audio deterministically (best-effort: video-only
    // if WebCodecs audio is unavailable or nothing decodable contributes sound).
    let audio = null;
    if (typeof window.AudioData === "function" && store.scenes.some(s => s.type === "video" && assets.has(s.assetId))) {
      status("Preparing audio…");
      try { audio = await buildTimelineAudio(frameCount, fps); } catch { audio = null; }
    }
    if (store.cancelRequested) { unlockUI(); return status("Export cancelled."); }
    hadAudio = !!audio;

    generator = new MediaStreamTrackGenerator({ kind: "video" });
    writer = generator.writable.getWriter();
    const tracks = [generator];
    if (audio) {
      audioGen = new MediaStreamTrackGenerator({ kind: "audio" });
      audioWriter = audioGen.writable.getWriter();
      tracks.push(audioGen);
    }
    stream = new MediaStream(tracks);
    store.exportChunks = [];
    store.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12000000 });
    store.recorder.ondataavailable = e => { if (e.data.size) store.exportChunks.push(e.data); };
    store.recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (store.exportErrorMsg) {
        status("Frame-accurate export failed: " + store.exportErrorMsg);
      } else if (!store.cancelRequested && store.exportChunks.length) {
        download(new Blob(store.exportChunks, { type: "video/webm" }), "chalkwave-export.webm");
        status("Frame-accurate render finished (" + (hadAudio ? "with audio" : "video only") + "). Decode or play the file to confirm timing, audio sync, and resolution before publishing.");
      } else {
        status(store.cancelRequested ? "Export cancelled." : "Nothing was recorded. Try the real-time export.");
      }
      store.exportErrorMsg = "";
      unlockUI();
    };
    store.recorder.onerror = () => { status("Export failed while encoding."); if (store.recorder.state !== "inactive") store.recorder.stop(); };

    lockUI("export-precise", "Rendering 0%");
    store.loadedAsset = null;
    store.recorder.start();
    const frameDur = Math.round(1e6 / fps);
    const spf = audio ? audio.samplesPerFrame : 0;
    const scratch = audio ? new Float32Array(spf * 2) : null;
    for (let f = 0; f < frameCount; f++) {
      if (store.cancelRequested) break;
      store.position = Math.min(total, f / fps);
      const { scene, local } = sceneAt(store.position);
      if (scene.type === "video" && assets.has(scene.assetId)) {
        await seekVideoTo(scene.assetId, scene.trim + Math.max(0, local));
      }
      await writer.ready;
      draw();
      // Round each timestamp from the exact time so rounding error never
      // accumulates across a long render.
      const vf = new VideoFrame(canvas, { timestamp: Math.round(f * 1e6 / fps), duration: frameDur });
      await writer.write(vf);
      vf.close();
      if (audio) {
        const s = f * spf;
        scratch.set(audio.ch0.subarray(s, s + spf), 0);
        scratch.set(audio.ch1.subarray(s, s + spf), spf);
        await audioWriter.ready;
        const ad = new AudioData({ format: "f32-planar", sampleRate: AUDIO_RATE, numberOfChannels: 2, numberOfFrames: spf, timestamp: Math.round(s * 1e6 / AUDIO_RATE), data: scratch });
        await audioWriter.write(ad);
        ad.close();
      }
      $("export-precise").textContent = "Rendering " + Math.round((f + 1) / frameCount * 100) + "% (cancel)";
    }
    await writer.close();
    if (audioWriter) await audioWriter.close();
    if (store.recorder.state !== "inactive") store.recorder.stop();
  } catch (error) {
    store.exportErrorMsg = error.message || String(error);
    try { await writer?.abort(); } catch {}
    try { await audioWriter?.abort(); } catch {}
    stream?.getTracks().forEach(t => t.stop());
    if (store.recorder && store.recorder.state !== "inactive") {
      store.recorder.stop(); // onstop reports exportErrorMsg and unlocks the UI
    } else {
      status("Frame-accurate export failed: " + store.exportErrorMsg);
      store.exportErrorMsg = "";
      unlockUI();
    }
  }
};

// Real-time export: capture the canvas and the Web Audio stream through
// MediaRecorder at playback speed. Carries source audio; timing follows the
// wall clock, so loading pauses can appear in the file.
$("export").onclick = async () => {
  if (store.exporting) return;
  if (store.scenes.some(s => s.type === "video" && !assets.has(s.assetId))) return status("Relink missing footage before exporting.");
  if (!window.MediaRecorder || !canvas.captureStream) return status("Video export requires a browser supporting MediaRecorder and canvas.captureStream, such as desktop Chrome or Edge.");
  const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return status("This browser cannot record WebM. Try desktop Chrome or Edge.");
  let stream;
  try {
    stop(); await document.fonts.ready; await enableAudio();
    stream = canvas.captureStream(30);
    store.audioDestination.stream.getAudioTracks().forEach(t => stream.addTrack(t.clone()));
    store.exportChunks = [];
    store.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12000000 });
    store.recorder.ondataavailable = e => { if (e.data.size) store.exportChunks.push(e.data); };
    store.recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (store.exportChunks.length) download(new Blob(store.exportChunks, { type: mime }), "chalkwave-export.webm");
      unlockUI();
      status("Recording finished. Check your exported video before publishing.");
    };
    store.recorder.onerror = () => { stop(); status("Export failed. Try a shorter project."); if (store.recorder.state !== "inactive") store.recorder.stop(); };
    lockUI("export", "Recording…");
    store.position = 0; store.loadedAsset = null; store.lastFrame = 0;
    draw();
    store.recorder.start(1000);
    store.playing = true;
    status("Exporting at playback speed. Keep this tab visible and wait until the download starts.");
  } catch (error) {
    stream?.getTracks().forEach(t => t.stop());
    stop(); unlockUI();
    status("Export failed: " + error.message);
  }
};
