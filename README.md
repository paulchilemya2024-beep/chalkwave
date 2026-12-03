# Chalkwave

A small, browser-based editor for mathematics and educational YouTube videos — where the clarity of the chalkboard meets intentional motion. (Formerly "Paul Video Studio".)

## Run

The app is built from native ES modules, which browsers will not load over `file://`, so serve it over HTTP from this folder:

    python -m http.server 8000    # or: npm start

then open http://localhost:8000 in current desktop Chrome or Edge. No package installation or build step is required (the `package.json` only marks the sources as modules and provides the `start`/`check` scripts). Fonts use Google Fonts when online, with system fallbacks.

Syntax-check every module with `npm run check`.

## What is implemented

- 1920 x 1080 canvas preview with animated title cards.
- Import multiple browser-supported local videos.
- Arrange, duplicate, delete, and trim scenes. Reorder by dragging timeline segments, or with the move-earlier/later buttons.
- Edit titles, supporting text, colors, text size, and video fit.
- Title-card templates — Statement, Chapter intro, Formula callout, End card, Quote, Two column, and Lower third — each with its own layout and entrance motion. The two text fields take on a role per template (an inline hint explains which).
- Plot scenes: an animated `y = f(x)` graph with grid and axes for mathematics lessons. Type a function of `x` (sin, cos, exp, sqrt, pow, …) and an x range; the curve draws itself in. (For a static, typeset-looking formula, use the Formula-callout title template; full LaTeX typesetting is out of scope for a zero-dependency build.)
- Undo/redo (buttons or Ctrl/Cmd+Z and Ctrl+Shift+Z / Ctrl+Y) over the scene list. Rapid edits to one field collapse into a single step; it stays out of the way while you type in a text field so native text undo still works.
- Captions: import an SRT or WebVTT file and burn the cues in bottom-centered over any scene, with a show/hide toggle. Cues are saved with the project.
- Timeline seeking and sequential playback.
- Two export paths to WebM:
  - **Real-time (with audio):** canvas capture + MediaRecorder, including source video audio through Web Audio. Records at playback speed.
  - **Frame-accurate (beta):** a deterministic renderer that steps through every frame, waits for each source-video frame to decode, and feeds the canvas through a WebCodecs `VideoFrame` → `MediaStreamTrackGenerator` track that MediaRecorder muxes. Timing never depends on wall-clock speed, so loading pauses and dropped frames cannot leak into the output. Source audio is mixed deterministically too: each clip is decoded once and placed (trimmed) at its scene's start on an offline 48 kHz stereo timeline via `OfflineAudioContext`, then written frame-synced as WebCodecs `AudioData` on a second track. If WebCodecs audio is unavailable or no clip has decodable audio, it degrades cleanly to a video-only render.
- Save/open JSON project settings. Reimport original video files with the same names to relink footage.
- Automatic local persistence: the project and imported footage are saved to IndexedDB and restored on the next visit, so a reload doesn't force a relink. Footage from deleted scenes is garbage-collected on the next load, and current storage use is shown. A "Forget saved session" button clears it; if storage is full or unavailable, the session still works and says so.

Files stay local to your browser. Project JSON contains settings and original filenames, not video data.

## Starter limitations

This is an initial implementation, not a production editor. JavaScript syntax was checked. Browser playback, video audio, export quality, and project reopening need end-to-end testing: the preview tool was unavailable during creation.

The **real-time** export records at playback speed: keep the tab visible, and expect that video loading and seek pauses can appear in the recording with timing that varies by device.

The **frame-accurate** export (beta) removes that real-time dependency by rendering deterministically and mixes source audio through an offline pass, but has **not yet been verified end to end against a decoded output file** — treat it as beta until you have confirmed a render's duration, frame count, resolution, and audio sync. It requires a browser with WebCodecs (`VideoFrame`, `AudioData`, `MediaStreamTrackGenerator`) and `OfflineAudioContext`, recent desktop Chrome or Edge, and still produces WebM. Audio is decoded fully into memory, so very long or many clips raise memory use.

WebM export is implemented on both paths. Added narration/music tracks with volume and fades, MP4 export, multi-track editing, captions, undo/redo, waveform views, and GPU effects remain future work. There is no speech generation or automatic video generation. Longer projects can consume substantial browser memory.

The design starts with calm typography and simple motion. High-quality finished videos also depend on your source footage, sound, script, pacing, and editing choices.

## Verify before publishing

1. Play and export the default two title cards.
2. Import a short MP4 with speech, trim it, and verify its sound and ending.
3. Put two videos back-to-back and check the boundary.
4. Export a title-video-title sequence and inspect sync, pauses, and resolution.
5. Run the frame-accurate export on the same sequence, then decode the file (for example `ffprobe chalkwave-export.webm`) and confirm its duration matches the timeline, its frame count is `duration x 30`, its resolution is 1920x1080, and that it carries an Opus audio track whose sound stays in sync with the footage (check a clip's start, a trim point, and a title-to-video boundary). Compare the title-card motion to the preview.
6. Save a project, reload, reopen, and relink the original footage.
7. Test invalid project JSON, unsupported video, and deleting the last scene. Cancel a frame-accurate render midway and confirm the UI recovers.
8. Exercise undo/redo: drag a slider and confirm one undo reverts the whole drag; add, reorder and delete scenes and step back and forth; confirm Ctrl/Cmd+Z does native text undo while a title field is focused, and scene undo otherwise.
9. Drag timeline segments to reorder, including dropping before the first and past the last segment; confirm the selection follows the moved scene and that a single undo reverts the move.
10. Switch a title scene through all four templates and confirm each lays out and animates correctly, the inline hint updates, and the template is saved/restored across save-and-reopen.
11. Import an SRT and a VTT file; scrub and confirm cues appear and clear at the right times, the show/hide toggle works, cues survive save-and-reopen, and they burn into a frame-accurate export.
12. Import footage, edit scenes, then reload the page: confirm the project and footage return without relinking. Use "Forget saved session" and reload to confirm it resets to the default project. In a browser with IndexedDB disabled, confirm the app still runs and the storage note says saving is unavailable.
13. Add caption cues in-app, edit their times and text, delete one, and confirm the burn-in updates live and survives save-and-reopen.
14. Try the Quote, Two-column and Lower-third templates and confirm each lays out and animates.
15. Add a plot scene; set f(x) to `exp(-x*x)` and a new x range and confirm the curve, grid and axes render and the curve animates in; enter an invalid function and confirm the prompt; export and confirm the plot appears.

## Architecture

`index.html` defines the interface and `style.css` the responsive layout. The JavaScript is split into small ES modules under `src/`, loaded via `src/main.js`:

- `dom.js` — element references and `status` / `format` / `download` helpers.
- `store.js` — the single shared mutable state object, the asset map, and the inspector field list. Centralizing state here is what lets the modules read and write the same scene list and playhead.
- `timeline.js` — the scene model (`makeScene`) and timeline arithmetic (`totalDuration`, `sceneAt`, `startOf`).
- `playback.js` — the transport `stop()` and the Web Audio graph (`enableAudio`).
- `render.js` — typography, easing, text wrapping, the title-card templates, animated plot scenes, the canvas `draw()` shared by preview and export, the frame-exact `seekVideoTo`, and the offline audio mixdown `buildTimelineAudio`.
- `ui.js` — scene-list / inspector rendering (`refresh`, `selectScene`) and the export UI lock.
- `history.js` — undo/redo stacks over scene snapshots, with edit coalescing.
- `captions.js` — a pure SRT/WebVTT parser (`parseCaptions`).
- `db.js` — an IndexedDB wrapper (project record + asset blob store).
- `persistence.js` — debounced autosave of the project, hooked into `refresh`.
- `exporter.js` — the real-time and frame-accurate export pipelines.
- `main.js` — the starting project, session restore, all event wiring, and the preview loop.

The dependency graph is strictly layered (dom/store/captions/db → timeline → playback → render → persistence → ui → {history, exporter} → main), so there are no import cycles. There is no server, paid API, or bundler (IndexedDB is the browser's own local store, not a server database).

Use CLAUDE_PROMPT.txt to extend this project.
