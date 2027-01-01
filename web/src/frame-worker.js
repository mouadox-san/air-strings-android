// Gets camera frames ready for the native tracker, off the page's thread: small
// I420 pictures as base64. Reads the camera's own pixels where the browser allows
// it (`stream`), which costs far less than going through a canvas (`frame`).
let size = { width: 384, height: 216 }, wanted = 0, latest = null, latestAt = 0, reading = 0;
let turn = null;       // how the camera's pixels lie compared with the picture on screen
let reference = null;  // a tiny copy of that picture, to work `turn` out from
let raw = new Uint8Array(0), out = new Uint8Array(0), busy = false, canvas, ctx;
const SMALL = { width: 32, height: 18 };

onmessage = ({ data }) => {
  if (data.size) size = data.size;
  if (data.reference) reference = data.reference;
  if (data.go) { wanted += data.go; work(); }
  if (data.stream) read(data.stream, ++reading);
  if (data.frame) fromCanvas(data.frame);
};

async function read(stream, mine) {
  const reader = stream.getReader();
  try {
    while (mine === reading) {
      const { done, value } = await reader.read();
      if (done) break;
      latest?.close();
      latest = value;
      latestAt = performance.now();
      work();
    }
  } catch (err) { if (mine === reading) postMessage({ failed: String(err) }); }
  reader.cancel().catch(() => {});
}

// Offsets of each output column and row in a plane. Bits of `turn`: 1 mirrors
// left to right, 2 top to bottom, 4 swaps the axes.
function offsets({ offset, stride }, step, w, h, W, H, turn) {
  const line = (n, count, by, flip) => Int32Array.from({ length: n }, (_, i) => Math.floor(((flip ? n - 1 - i : i) + 0.5) * count / n) * by);
  const swap = turn & 4;
  const cols = swap ? line(W, h, stride, turn & 1) : line(W, w, step, turn & 1);
  const rows = swap ? line(H, w, step, turn & 2) : line(H, h, stride, turn & 2);
  for (let i = 0; i < H; i++) rows[i] += offset;
  return { cols, rows };
}

function pick(plane, step, w, h, W, H, turn, to, at) {
  const { cols, rows } = offsets(plane, step, w, h, W, H, turn);
  for (let y = 0; y < H; y++) for (let x = 0, row = rows[y]; x < W; x++) to[at++] = raw[row + cols[x]];
  return at;
}

// Tries all eight ways round and keeps the one that looks most like the screen.
function compare(plane, w, h) {
  const { width, height } = SMALL, test = new Uint8Array(width * height), n = test.length;
  const spread = a => { let m = 0, s = 0; for (const v of a) m += v / n; for (const v of a) s += (v - m) ** 2; return [m, Math.sqrt(s) || 1]; };
  const [rm, rs] = spread(reference), scores = [];
  for (let t = 0; t < 8; t++) {
    pick(plane, 1, w, h, width, height, t, test, 0);
    const [m, s] = spread(test);
    let c = 0;
    for (let i = 0; i < n; i++) c += (test[i] - m) * (reference[i] - rm);
    scores.push(c / (s * rs));
  }
  reference = null;
  const best = scores.indexOf(Math.max(...scores));
  if (turn === null || scores[best] > scores[turn] + 0.1) turn = best;
}

async function work() {
  if (busy || !wanted || !latest || (turn === null && !reference)) return;
  busy = true;
  const frame = latest, start = performance.now(), waited = start - latestAt;
  latest = null;
  try {
    const { format } = frame, w = frame.visibleRect.width, h = frame.visibleRect.height;
    if (!['I420', 'I420A', 'NV12'].includes(format)) throw new Error(`camera format ${format}`);
    const bytes = frame.allocationSize();
    if (raw.length < bytes) raw = new Uint8Array(bytes);
    const planes = await frame.copyTo(raw);
    if (reference) compare(planes[0], w, h);
    const { width: W, height: H } = size, total = W * H * 3 / 2, cw = w + 1 >> 1, ch = h + 1 >> 1;
    if (out.length !== total) out = new Uint8Array(total);
    let at = pick(planes[0], 1, w, h, W, H, turn, out, 0);
    const [u, v, step] = format === 'NV12' ? [planes[1], { ...planes[1], offset: planes[1].offset + 1 }, 2] : [planes[1], planes[2], 1];
    at = pick(u, step, cw, ch, W / 2, H / 2, turn, out, at);
    pick(v, step, cw, ch, W / 2, H / 2, turn, out, at);
    wanted--;
    send(W, H, waited, start);
  } catch (err) { reading++; postMessage({ failed: String(err) }); }
  finally { frame.close(); busy = false; }
  if (latest) work();
}

function fromCanvas(frame) {
  const start = performance.now(), W = frame.width & ~1, H = frame.height & ~1;
  try {
    if (canvas?.width !== W || canvas?.height !== H) {
      canvas = new OffscreenCanvas(W, H);
      ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    }
    ctx.drawImage(frame, 0, 0);
    const p = ctx.getImageData(0, 0, W, H).data;
    if (out.length !== W * H * 3 / 2) out = new Uint8Array(W * H * 3 / 2);
    for (let i = 0, j = 0; i < W * H; i++, j += 4) out[i] = 16 + (66 * p[j] + 129 * p[j + 1] + 25 * p[j + 2] >> 8);
    for (let y = 0, u = W * H, v = u + W * H / 4; y < H; y += 2) for (let x = 0; x < W; x += 2, u++, v++) {
      const j = (y * W + x) * 4;
      out[u] = 128 + (-38 * p[j] - 74 * p[j + 1] + 112 * p[j + 2] >> 8);
      out[v] = 128 + (112 * p[j] - 94 * p[j + 1] - 18 * p[j + 2] >> 8);
    }
    send(W, H, 0, start);
  } catch (err) { postMessage({ skipped: String(err) }); }
  finally { frame.close(); }
}

function send(width, height, waited, start) {
  let pixels = ''; // pieces of a multiple of 3 bytes, so their base64 joins up
  for (let i = 0; i < out.length; i += 24576) pixels += btoa(String.fromCharCode.apply(null, out.subarray(i, i + 24576)));
  const took = performance.now() - start;
  postMessage({ pixels, width, height, took, age: waited + took });
}
