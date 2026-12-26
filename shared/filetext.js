// A note file as text and back. Everything the user did not change keeps its exact bytes.
const BOM = '\ufeff';
const normalize = raw => raw.replace(/\r\n?/g, '\n');

/** `raw` is the exact file text, `text` the editor's view of it. Null when it is not UTF-8. */
export function decodeFile(bytes) {
  try {
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { raw, text: normalize(raw.startsWith(BOM) ? raw.slice(1) : raw) };
  } catch { return null; }
}

/** Put edited text back into the original file: keeps the BOM and the line ending of every untouched line. */
export function encodeText(raw, text) {
  const bom = raw.startsWith(BOM) ? BOM : '';
  const body = bom ? raw.slice(1) : raw;
  if (!body.includes('\r')) return bom + text;
  const parts = body.split(/(\r\n|\r|\n)/);
  const lines = [], ends = [];
  for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]); ends.push(parts[i + 1] ?? ''); }
  const count = end => ends.filter(item => item === end).length;
  const usual = ['\r\n', '\n', '\r'].reduce((a, b) => count(b) > count(a) ? b : a);
  const next = text.split('\n');
  let head = 0;
  while (head < lines.length && head < next.length && lines[head] === next[head]) head++;
  let tail = 0;
  while (tail < lines.length - head && tail < next.length - head && lines[lines.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return bom + next.map((line, i) => {
    if (i === next.length - 1) return line;
    const old = i < head ? i : i >= next.length - tail ? lines.length - (next.length - i) : lines.length === next.length ? i : -1; // As many lines as before: the text in them changed.
    return line + (ends[old] || usual);
  }).join('');
}
