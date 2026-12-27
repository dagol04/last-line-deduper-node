// Last-Line Deduper: keep each distinct line once, at its last occurrence.
//
// The bytes are walked backwards, line by line. The first time a line is
// met on this walk is its last occurrence in the file, so the kept lines
// are exactly the lines not seen yet, and they are met in reverse order.
//
// While scanning a line backwards for its LF, every byte is folded into
// an FNV-1a hash, so finding the line and hashing it are one pass with
// no per-line allocation and no decoding (a byte-order mark is just
// bytes, and only LF ends a line). Seen lines live in a custom open-
// addressing table over one Int32Array, two slots per entry: the hash
// and a packed word holding the kept copy's position and its length
// (capped at 15). A hash match is never trusted on its own: the
// candidate is compared byte for byte against the kept copy, so lines
// crafted to collide under common hashes, or to share length and both
// ends, are still told apart. Lines of one or two bytes skip the table
// entirely through a direct-addressed seen array.
//
// Kept lines are compacted into the tail of the input buffer itself:
// the write cursor starts at the end and moves left as lines are kept,
// so the answer finishes as one contiguous slice of the buffer. A
// stored position points into that compacted tail, which later (more
// leftward) writes never overwrite, so byte comparisons always read
// intact kept copies. Short copies move with a backwards byte loop
// (memmove semantics for the overlapping ranges); long ones use
// Buffer.copy, and long comparisons use Buffer.compare.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

let name = '';
for (const entry of readdirSync(inDir)) {
  if (entry.endsWith('.in')) { name = entry; break; }
}
const buf = readFileSync(inDir + '/' + name);
const n = buf.length;

// Table capacity: a power of two sized from the file length, grown by
// rehashing if the distinct-line count ever pushes the load too high,
// so probing stays short whatever the line-length mix turns out to be.
let cap = 1024;
while (cap * 8 < n) cap <<= 1;

function dedup(buf, n, cap) {
  let table = new Int32Array(cap * 2);
  let mask = cap - 1;
  let limit = (cap * 0.72) | 0;
  let count = 0;
  const seen = new Uint8Array(262144); // direct seen flags, lines of <= 2 bytes
  let w = n; // write cursor: the answer occupies buf[w..n)
  let e = n - 1; // index of the LF ending the current line

  while (e > 0) {
    // Scan back to the previous LF, hashing every byte of the line.
    // The scan stops on that LF, or at index 0 for the first line,
    // whose first byte the loop condition leaves unhashed.
    let s = e - 1;
    let h = 0x811c9dc5 | 0;
    while (s > 0 && buf[s] !== 10) {
      h = Math.imul(h ^ buf[s], 0x01000193);
      s--;
    }
    const start = buf[s] === 10 ? s + 1 : 0;
    const len = e - start;

    if (len <= 2) {
      const k = (len << 16) | (buf[start] << 8) | (len === 2 ? buf[start + 1] : 0);
      if (!seen[k]) {
        seen[k] = 1;
        w -= len + 1;
        if (w !== start) {
          for (let i = len; i >= 0; i--) buf[w + i] = buf[start + i];
        }
      }
      e = s;
      continue;
    }

    if (s === 0) h = Math.imul(h ^ buf[0], 0x01000193);
    if (h === 0) h = 1; // 0 marks an empty slot
    let idx = h & mask;

    for (;;) {
      const o = idx << 1;
      const th = table[o];
      if (th === 0) {
        // Not seen yet: this is the line's last occurrence, keep it.
        w -= len + 1;
        table[o] = h;
        table[o + 1] = (w << 4) | (len < 15 ? len : 15);
        if (w !== start) {
          if (len < 64) {
            for (let i = len; i >= 0; i--) buf[w + i] = buf[start + i];
          } else {
            buf.copy(buf, w, start, e + 1);
          }
        }
        if (++count > limit) {
          const old = table;
          cap <<= 1;
          mask = cap - 1;
          limit = (cap * 0.72) | 0;
          table = new Int32Array(cap * 2);
          for (let i = 0; i < old.length; i += 2) {
            const oh = old[i];
            if (oh !== 0) {
              let j = oh & mask;
              while (table[j << 1] !== 0) j = (j + 1) & mask;
              table[j << 1] = oh;
              table[(j << 1) + 1] = old[i + 1];
            }
          }
        }
        break;
      }
      if (th === h) {
        const packed = table[o + 1];
        if ((packed & 15) === (len < 15 ? len : 15)) {
          const pos = packed >>> 4;
          // The kept copy must end exactly len bytes on, and match
          // the candidate in every byte.
          if (buf[pos + len] === 10) {
            if (len >= 128) {
              if (buf.compare(buf, pos, pos + len, start, e) === 0) break;
            } else {
              let same = true;
              for (let i = 0; i < len; i++) {
                if (buf[pos + i] !== buf[start + i]) { same = false; break; }
              }
              if (same) break;
            }
          }
        }
      }
      idx = (idx + 1) & mask;
    }
    e = s;
  }
  return w;
}

const w = dedup(buf, n, cap);
const outPath = outDir + '/' + name.slice(0, -3) + '.out';
try {
  writeFileSync(outPath, buf.subarray(w, n));
} catch {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(outPath, buf.subarray(w, n));
}
