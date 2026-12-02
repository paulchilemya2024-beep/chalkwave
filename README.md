# Chalkwave

A small, browser-based editor for mathematics and educational YouTube videos — where the clarity of the chalkboard meets intentional motion. (Formerly "Paul Video Studio".)

## Run

Unzip the folder and open index.html in current desktop Chrome or Edge. No package installation is required. Fonts use Google Fonts when online, with system fallbacks.

If your browser restricts local files, run:
python -m http.server 8000
from this folder, then open http://localhost:8000.

## What is implemented

- 1920 x 1080 canvas preview with animated title cards.
- Import multiple browser-supported local videos.
- Arrange, duplicate, delete, and trim scenes.
- Edit titles, supporting text, colors, text size, and video fit.
- Timeline seeking and sequential playback.
- Export to WebM using canvas capture and MediaRecorder, including source video audio through Web Audio.
- Save/open JSON project settings. Reimport original video files with the same names to relink footage.

Files stay local to your browser. Project JSON contains settings and original filenames, not video data.

## Starter limitations

This is an initial implementation, not a production editor. JavaScript syntax was checked. Browser playback, video audio, export quality, and project reopening need end-to-end testing: the preview tool was unavailable during creation.

Export records at playback speed. Keep the tab visible. Video loading and seek pauses can appear in the recording and timing can vary by device. Record short projects first and inspect the result.

WebM export is implemented. MP4 export, frame-accurate rendering, multi-track editing, captions, background music, undo/redo, waveform views, and GPU effects remain future work. There is no speech generation or automatic video generation. Longer projects can consume substantial browser memory.

The design starts with calm typography and simple motion. High-quality finished videos also depend on your source footage, sound, script, pacing, and editing choices.

## Verify before publishing

1. Play and export the default two title cards.
2. Import a short MP4 with speech, trim it, and verify its sound and ending.
3. Put two videos back-to-back and check the boundary.
4. Export a title-video-title sequence and inspect sync, pauses, and resolution.
5. Save a project, reload, reopen, and relink the original footage.
6. Test invalid project JSON, unsupported video, and deleting the last scene.

## Architecture

index.html defines the interface, style.css provides responsive layout, and app.js holds the scene model, canvas renderer, local media references, and export pipeline. There is no server, database, paid API, or build step.

Use CLAUDE_PROMPT.txt to extend this project.
