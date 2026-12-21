const TIMING = /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;
const MAX_CUES = 20_000;

const seconds = (h: string | undefined, m: string, s: string, part: string) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(part.padEnd(3, "0")) / 1000;

function stamp(time: number) {
  const ms = Math.round(time * 1000);
  const two = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)}.${String(ms % 1000).padStart(3, "0")}`;
}

/** Keeps italics, bold and underline. Everything else that looks like code is removed or shown as plain text. */
function cleanText(text: string) {
  return text
    .replace(/\{\\[^}]*\}/g, "") // Placement codes such as {\an8}
    .replace(/<(?!\/?[biu]>)[^<>]*>/gi, "")
    .replace(/&(?!(?:amp|lt|gt|nbsp|lrm|rlm);)/g, "&amp;")
    .replace(/<(?!\/?[biu]>)/gi, "&lt;")
    .replace(/-->/g, "→")
    .trim();
}

/** Turns an SRT or WebVTT file into clean WebVTT, the only kind browsers show. Null if there are no subtitles in it. */
export function toVtt(source: string): string | null {
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const cues: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length && cues.length < MAX_CUES; i++) {
    const t = TIMING.exec(lines[i]!);
    if (!t) continue;
    const [start, end] = [seconds(t[1], t[2]!, t[3]!, t[4]!), seconds(t[5], t[6]!, t[7]!, t[8]!)];
    const text: string[] = [];
    while (i + 1 < lines.length && lines[i + 1]!.trim()) {
      // Some files leave out the empty line between two subtitles.
      if (TIMING.test(lines[i + 1]!) || (/^\s*\d+\s*$/.test(lines[i + 1]!) && TIMING.test(lines[i + 2] ?? ""))) break;
      text.push(lines[++i]!);
    }
    const clean = cleanText(text.join("\n"));
    if (clean && end > start) cues.push({ start, end, text: clean });
  }
  if (!cues.length) return null;
  cues.sort((a, b) => a.start - b.start);
  return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join("\n")}`;
}
