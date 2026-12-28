/**
 * Compact storage for the terrain files. Each sample is stored as its difference
 * from a prediction made from its neighbours, with bytes split into planes, which
 * lets gzip shrink the files far more than it could shrink raw heights.
 */
const predict = (v: Uint16Array | Uint8Array, i: number, x: number, n: number) => {
  const left = x > 0 ? v[i - 1] : 0;
  if (i < n) return left;
  const up = v[i - n];
  return x > 0 ? left + up - v[i - n - 1] : up;
};

export function encodeHeights(h: Float32Array, n: number, min: number, max: number) {
  const q = new Uint16Array(n * n);
  const scale = 65535 / (max - min);
  for (let i = 0; i < q.length; i++) q[i] = Math.min(65535, Math.max(0, Math.round((h[i] - min) * scale)));
  const out = new Uint8Array(n * n * 2);
  for (let i = 0; i < q.length; i++) {
    const d = (q[i] - predict(q, i, i % n, n)) & 0xffff;
    // Zigzag keeps small negative steps in the low byte.
    const z = ((d << 1) ^ (d & 0x8000 ? 0xffff : 0)) & 0xffff;
    out[i] = z >> 8;
    out[q.length + i] = z & 255;
  }
  return out;
}

export function decodeHeights(bytes: Uint8Array, n: number, min: number, max: number) {
  const size = n * n;
  const q = new Uint16Array(size);
  const h = new Float32Array(size);
  const scale = (max - min) / 65535;
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      const z = (bytes[i] << 8) | bytes[size + i];
      q[i] = predict(q, i, x, n) + ((z >> 1) ^ -(z & 1));
      h[i] = min + q[i] * scale;
    }
  return h;
}

/** `v` holds `channels` interleaved bytes per sample. */
export function encodeBytes(v: Uint8Array, n: number, channels: number) {
  const size = n * n;
  const plane = new Uint8Array(size);
  const out = new Uint8Array(size * channels);
  for (let c = 0; c < channels; c++) {
    for (let i = 0; i < size; i++) plane[i] = v[i * channels + c];
    for (let i = 0; i < size; i++) out[c * size + i] = plane[i] - predict(plane, i, i % n, n);
  }
  return out;
}

export function decodeBytes(bytes: Uint8Array, n: number, channels: number) {
  const size = n * n;
  const plane = new Uint8Array(size);
  const out = new Uint8Array(size * channels);
  for (let c = 0; c < channels; c++)
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) {
        plane[i] = bytes[c * size + i] + predict(plane, i, x, n);
        out[i * channels + c] = plane[i];
      }
  return out;
}

/** Unpacks a gzip file, or passes it through if a server already unpacked it. */
export async function gunzip(data: ArrayBuffer) {
  const head = new Uint8Array(data, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return new Uint8Array(data);
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
