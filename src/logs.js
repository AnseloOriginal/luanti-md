import fs from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';

/** Reads the last lines of a file without loading all of it. */
export async function tail(file, maxLines = 300, maxBytes = 256 * 1024) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop the partial first line
    const lines = text.split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    return { lines: lines.slice(-maxLines), size };
  } finally {
    await fh.close();
  }
}

/** Polls a file once a second and reports appended lines. Handles truncation and rotation. Returns a stop function. */
export function follow(file, startPos, onLines, onReset) {
  let pos = startPos;
  let partial = '';
  let busy = false;
  const decoder = new StringDecoder('utf8');
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const st = await fs.stat(file);
      if (st.size < pos) {
        pos = 0;
        partial = '';
        onReset();
      }
      if (st.size > pos) {
        const fh = await fs.open(file, 'r');
        try {
          const len = Math.min(st.size - pos, 1024 * 1024);
          const buf = Buffer.alloc(len);
          await fh.read(buf, 0, len, pos);
          pos += len;
          const parts = (partial + decoder.write(buf)).split('\n');
          partial = parts.pop();
          if (parts.length) onLines(parts);
        } finally {
          await fh.close();
        }
      }
    } catch {
      /* file missing for now: keep waiting */
    } finally {
      busy = false;
    }
  }, 1000);
  return () => clearInterval(timer);
}
