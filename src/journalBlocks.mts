import { closeSync, openSync, readSync, statSync } from 'node:fs';

/** Read complete newline-terminated records. Offsets are bytes, including the newline. */
export function* journalBlocks(path: string, start = 0, end = statSync(path).size) {
  const fd = openSync(path, 'r');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  let tail = Buffer.alloc(0), offset = start;
  try {
    while (offset < end) {
      const bytes = readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset);
      if (!bytes) break;
      offset += bytes;
      const chunk = tail.length ? Buffer.concat([tail, buffer.subarray(0, bytes)]) : buffer.subarray(0, bytes);
      const newline = chunk.lastIndexOf(10);
      tail = Buffer.from(chunk.subarray(newline + 1));
      if (newline < 0) continue;
      const next = offset - tail.length;
      yield { start, end: next, text: chunk.toString('utf8', 0, newline) };
      start = next;
    }
  } finally { closeSync(fd); }
}
