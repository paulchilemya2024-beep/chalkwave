// Thin DOM helpers and the shared element references. Imported by most modules.
// Module scripts are deferred, so these elements exist by the time this runs.
export const $ = (id) => document.getElementById(id);
export const canvas = $("canvas");
export const ctx = canvas.getContext("2d");
export const video = $("source-video");

export function status(message) { $("status").textContent = message; }

export function format(seconds) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

// Trigger a client-side download of a Blob, then release the object URL.
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
