// Playback transport and the Web Audio graph used by the real-time export.
import { store } from "./store.js";
import { $, video } from "./dom.js";

export function stop() {
  store.playing = false;
  video.pause();
  $("play").textContent = "Play";
}

// Lazily build an AudioContext that mirrors the <video> element's audio to both
// the speakers and a MediaStream destination the real-time export records from.
export async function enableAudio() {
  if (!store.audioContext) {
    store.audioContext = new AudioContext();
    store.audioDestination = store.audioContext.createMediaStreamDestination();
    const source = store.audioContext.createMediaElementSource(video);
    source.connect(store.audioContext.destination);
    source.connect(store.audioDestination);
  }
  await store.audioContext.resume();
}
