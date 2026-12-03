// Shared, mutable application state. Everything lives on one object so modules
// read and write the same values — ES module bindings can't be reassigned from
// another file, but object properties can, which is exactly what the scene list,
// playhead and export flags need.
export const store = {
  scenes: [],              // the ordered scene list (set up in main.js)
  selected: 0,             // index of the scene being edited
  position: 0,             // playhead time in seconds
  playing: false,
  exporting: false,
  deterministic: false,    // true only during a frame-accurate export render
  lastFrame: 0,            // timestamp of the previous rAF tick
  loadedAsset: null,       // assetId currently loaded into the <video> element
  pendingSeek: null,       // seek to apply once the <video> has loaded data
  audioContext: null,
  audioDestination: null,
  recorder: null,
  exportChunks: [],
  cancelRequested: false,  // frame-accurate export cancel flag
  exportErrorMsg: "",
  captions: [],            // sorted cue list { id, start, end, text } on the global timeline
  captionsOn: true,        // burn-in toggle
};

// assetId -> { name, url (object URL), duration }. Never reassigned, so a const
// Map is fine and can be imported directly.
export const assets = new Map();

// Inspector fields that map 1:1 onto scene properties.
export const controls = ["template", "title", "subtitle", "duration", "trim", "fit", "font-size", "background", "foreground", "accent", "expr", "xmin", "xmax"];
