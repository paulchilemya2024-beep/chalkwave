// Parse SRT and WebVTT subtitles into timeline cues. Pure module (no imports),
// so it sits at the base layer alongside dom/store.
//
// Handles both formats: SRT uses comma milliseconds (00:00:01,000) and a numeric
// index line; VTT uses dot milliseconds (00:00:01.000), a WEBVTT header, optional
// cue identifiers, and may omit the hours field. Blocks without a timestamp line
// (WEBVTT header, NOTE/STYLE blocks) are skipped.

const TS = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/; // [hh:]mm:ss[.,]ms

function toSeconds(h, m, s, ms) {
  return (h ? +h : 0) * 3600 + (+m) * 60 + (+s) + (+ms.padEnd(3, "0")) / 1000;
}

export function parseCaptions(text) {
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map(l => l.trim()).filter(Boolean);
    const tsIndex = lines.findIndex(l => l.includes("-->"));
    if (tsIndex === -1) continue;
    const [left, right] = lines[tsIndex].split("-->");
    const a = left && left.match(TS);
    const b = right && right.match(TS);
    if (!a || !b) continue;
    const start = toSeconds(a[1], a[2], a[3], a[4]);
    const end = toSeconds(b[1], b[2], b[3], b[4]);
    const body = lines.slice(tsIndex + 1).join("\n").trim();
    if (end > start && body) {
      cues.push({ id: crypto.randomUUID(), start, end, text: body.slice(0, 300) });
    }
  }
  cues.sort((x, y) => x.start - y.start);
  return cues;
}
