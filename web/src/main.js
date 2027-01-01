import { WIDTH, NOTES, TUNING, HandTracker, Instrument, distToSegment } from './instrument.js';
import { Synth } from './synth.js';
import { Renderer } from './render.js';
import { RUNAWAY, layout } from './songs.js';

const VENDOR = new URL('../vendor/mediapipe/', import.meta.url);

const inApp = Boolean(window.AirStringsApp); // the Android app; otherwise a browser, such as Safari on an iPhone

const $ = id => document.getElementById(id);
const canvas = $('stage');
const renderer = new Renderer(canvas);
const instrument = new Instrument();
const tracker = new HandTracker();
const synth = new Synth();

TUNING.silentReturn = false; // every crossing sounds, both ways

let video = null, tracking = null, // tracking: { name, width, send(frame, t) }
  cursor = null;
let freeScale = NOTES; // what hand-drawn strings snap to outside a song preset
let guide = null; // { steps, at } while a song's play-along is running
let lastDraw = 0, lastVideoTime = -1, busy = false, frames = 0, fpsSince = 0;
document.fonts.load('italic 300 26px Fraunces').catch(() => {}); // for the canvas labels

const name = string => instrument.sounding(string).note.name;

function handle(events, t) {
  for (const e of events) {
    switch (e.type) {
      case 'string': renderer.say(`${name(e.string)} string`); break;
      case 'too-short': renderer.say('Too short to hold'); break;
      case 'removed': renderer.say('Oldest string removed'); break;
      case 'range': renderer.say(`Range ${instrument.range.join(' to ')}`); break;
      case 'bend': synth.bend(instrument.sounding(e.string)); break;
      case 'grab': case 'retune': renderer.say(`${name(e.string)} string`); break;
      case 'pluck':
      {
        // A guide step can say what its string plays this time (the octave drop).
        const step = guide?.steps[guide.at], hit = step && e.string.label === step.label;
        const played = { ...e, string: instrument.sounding(hit && step.note ? { ...e.string, note: step.note } : e.string) };
        synth.pluck(played, WIDTH);
        renderer.pluck(played, t);
        if (hit) {
          guide.at = (guide.at + 1) % guide.steps.length;
          renderer.next = guide.steps[guide.at].label;
        }
      }
        break;
    }
  }
}

// Send the newest camera frame to the tracker, one at a time: if it falls
// behind, frames are skipped rather than queued.
async function track(t) {
  if (busy || !tracking || tracking.selfDriven || video.readyState < 2 || video.currentTime === lastVideoTime) return;
  busy = true;
  lastVideoTime = video.currentTime;
  try {
    // The model works on much smaller crops, so a small frame is enough.
    const width = Math.min(tracking.width, video.videoWidth), height = Math.round((width * video.videoHeight) / video.videoWidth);
    tracking.send(await createImageBitmap(video, { resizeWidth: width, resizeHeight: height, resizeQuality: 'low' }), t);
  } catch (err) { busy = false; console.warn('Camera frame skipped', err); }
}

function tracked(landmarks, t, timing = '', cpu = '') {
  busy = false;
  if (!landmarks) return;
  frames++;
  renderer.timing = `${tracking.name} ${Math.round(performance.now() - t)} ms${timing}`;
  renderer.cpu = cpu;
  // The only place where mirroring happens.
  const hands = landmarks.map(lm => lm.map(p => ({ x: (1 - p.x) * WIDTH, y: p.y * renderer.height })));
  handle(tracker.update(hands, t), t);
  handle(instrument.update(tracker.hands, t), t);
}

function loop() {
  requestAnimationFrame(loop); // first, so an error in one frame can't freeze the app
  const t = performance.now();
  // Half the screen's rate looks the same here and leaves the phone more time for the hands.
  if (video && t - lastDraw < 28) return;
  lastDraw = t;
  if (video) track(t);
  else frames++;
  if (t - fpsSince > 1000) {
    renderer.fps = Math.round((frames * 1000) / (t - fpsSince));
    frames = 0;
    fpsSince = t;
  }
  renderer.draw({ video, hands: tracker.hands, instrument, cursor, t });
}

const aspect = () => (video ? video.videoWidth / video.videoHeight : 16 / 9);

function begin() {
  synth.loadPiano().then(() => renderer.say('Piano ready'), err => {
    console.warn('Piano recordings did not load', err);
    renderer.say('Piano unavailable, using plucked strings');
  });
  document.body.classList.add('playing');
  renderer.resize(aspect());
  fpsSince = performance.now();
  requestAnimationFrame(loop);
}

// The fast tracker: a native program that the Android side runs. Its answers come
// back through window.airStringsTracked, one per frame; null means it has died.
// Each answer asks for the newest frame, so nothing old waits in a queue.
function loadNativeTracker() {
  const app = window.AirStringsApp;
  if (!app?.startTracker) return Promise.reject(new Error('no native tracker here'));
  return new Promise(async (resolve, reject) => {
    const code = await (await fetch(new URL('./frame-worker.js', import.meta.url))).text();
    const reader = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const flight = []; // frames being tracked: { t, took }
    let ready = false, asked = false;
    const native = {
      name: 'native', width: 384,
      selfDriven: typeof MediaStreamTrackProcessor === 'function', // reads the camera without the page's help
      attach(stream) {
        if (!native.selfDriven) return;
        try {
          const { readable } = new MediaStreamTrackProcessor({ track: stream.getVideoTracks()[0], maxBufferSize: 1 });
          native.look();
          reader.postMessage({ stream: readable }, [readable]);
          if (!asked) reader.postMessage({ go: 1 });
          asked = true;
        } catch (err) { native.selfDriven = false; console.warn('Reading the camera directly failed', err); }
      },
      // Shows the reader what is on screen, so it knows which way up the camera's pixels are.
      look() {
        if (!native.selfDriven || !video || video.readyState < 2) return;
        const small = new OffscreenCanvas(32, 18), ctx = small.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(video, 0, 0, 32, 18);
        const p = ctx.getImageData(0, 0, 32, 18).data;
        const reference = Uint8Array.from({ length: 32 * 18 }, (_, i) => (p[4 * i] * 77 + p[4 * i + 1] * 150 + p[4 * i + 2] * 29) >> 8);
        reader.postMessage({ reference, size: { width: 384, height: 2 * Math.round((192 * video.videoHeight) / video.videoWidth) } });
      },
      send(frame) { reader.postMessage({ frame }, [frame]); },
    };
    reader.onmessage = ({ data }) => {
      if (data.failed) { native.selfDriven = false; busy = false; console.warn('Reading the camera through a canvas instead:', data.failed); return; }
      if (data.skipped) { busy = false; return; }
      flight.push({ t: performance.now() - data.age, took: data.took });
      app.track(data.pixels, data.width, data.height);
    };
    reader.onerror = e => { native.selfDriven = false; busy = false; console.error('Frame reader error', e.message); };
    window.airStringsTracked = async answer => {
      if (!answer) {
        reader.terminate();
        if (!ready) return reject(new Error('the native tracker did not start'));
        console.warn('Native tracker stopped, using the web one');
        tracking = null;
        busy = false;
        try { tracking = await loadWebTracker(); } catch (err) { renderer.say(explain(err)); }
        return;
      }
      if (answer.ready) { ready = true; return resolve(native); }
      if (native.selfDriven) reader.postMessage({ go: 1 });
      const { t, took } = flight.shift();
      const landmarks = answer.hands.map(h => Array.from({ length: 21 }, (_, i) => ({ x: h[2 * i], y: h[2 * i + 1] })));
      tracked(landmarks, t, ` (camera ${Math.round(took)}${native.selfDriven ? '' : ' canvas'}, palm ${Math.round(answer.palm)}, hand ${Math.round(answer.hand)})`, answer.cpu);
    };
    app.startTracker();
  });
}

const loadTracker = () => loadNativeTracker().catch(err => { console.warn('Native tracker unavailable:', err.message); return loadWebTracker(); });

// The same tracker as WebAssembly. Works anywhere, but slowly in a WebView.
async function loadWebTracker() {
  const get = async (file, type) => {
    const response = await fetch(new URL(file, VENDOR));
    if (!response.ok) throw new Error(`${file} is missing from the app.`);
    const bytes = await response.arrayBuffer();
    return type ? URL.createObjectURL(new Blob([bytes], { type })) : bytes;
  };
  const [bundle, loader, wasm, model, code] = await Promise.all([
    get('vision_bundle.mjs', 'text/javascript'), get('vision_wasm_internal.js', 'text/javascript'),
    get('vision_wasm_internal.wasm', 'application/wasm'), get('hand_landmarker.task'),
    get('../../src/tracker-worker.js', 'text/javascript'),
  ]);
  return new Promise((resolve, reject) => {
    const worker = new Worker(code);
    worker.onerror = e => reject(new Error(e.message || 'the hand tracker did not load.'));
    worker.onmessage = ({ data }) => {
      if (data.failed) { worker.terminate(); return reject(new Error(data.failed)); }
      console.info(`Hand tracker ready on ${data.delegate}`);
      worker.onmessage = ({ data }) => tracked(data.landmarks, data.t);
      worker.onerror = e => { busy = false; console.error('Hand tracker error', e.message); };
      resolve({ name: `web ${data.delegate}`, width: 640, send: (frame, t) => worker.postMessage({ frame, t }, [frame]) });
    };
    worker.postMessage({ init: { bundle, loader, wasm, model } });
  });
}

function explain(err) {
  if (err.name === 'NotAllowedError') return inApp
    ? 'Camera access is off. Allow it in Settings > Apps > Air Strings > Permissions, then try again.'
    : 'Camera access is off. Allow the camera for this site in the browser’s settings, then reload the page.';
  if (err.name === 'NotFoundError') return 'No front camera found. You can still play by touch.';
  if (err.name === 'NotReadableError') return 'The camera is in use by another app. Close that app, then try again.';
  return `Couldn’t start hand tracking: ${err.message}`;
}

const openCamera = async () => {
  if (!navigator.mediaDevices) throw new Error('this browser gives no access to the camera.');
  return navigator.mediaDevices.getUserMedia({
    // Small, because the picture is only a dim background and the model sees less anyway.
    video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30 }, facingMode: 'user' },
  });
};

async function startCamera() {
  const buttons = [$('camera'), $('touch')];
  buttons.forEach(b => (b.disabled = true));
  let stream;
  try {
    const audio = synth.start(); // must begin inside the tap
    $('status').textContent = 'Waiting for the camera…';
    stream = await openCamera();
    $('status').textContent = 'Loading the hand tracker…';
    const el = Object.assign(document.createElement('video'), { srcObject: stream, muted: true, playsInline: true });
    [tracking] = await Promise.all([loadTracker(), el.play(), audio]);
    video = el;
    el.id = 'cam';
    canvas.before(el);
    tracking.attach?.(stream);
    for (const wait of [1500, 4000]) setTimeout(() => tracking?.look?.(), wait);
    video.addEventListener('resize', () => renderer.resize(aspect()));
    touchInput();
    setMode('play');
    begin();
  } catch (err) {
    console.error(err);
    stream?.getTracks().forEach(track => track.stop());
    $('status').textContent = explain(err);
    buttons.forEach(b => (b.disabled = false));
  }
}

// Leaving the app turns the camera and sound off; coming back restores them.
let visit = 0;
document.addEventListener('visibilitychange', async () => {
  const mine = ++visit;
  if (document.hidden) {
    synth.ctx?.suspend();
    video?.srcObject?.getTracks().forEach(track => track.stop());
    return;
  }
  synth.ctx?.resume();
  if (!video) return;
  try {
    const stream = await openCamera();
    if (mine !== visit) return stream.getTracks().forEach(track => track.stop());
    video.srcObject = stream;
    await video.play();
    tracking?.attach?.(stream);
  } catch (err) { console.error(err); if (mine === visit) renderer.say(explain(err)); }
});

// Touch works alongside hands. Playing: every finger strums what it crosses, and
// a tap plucks. Drawing: drag to stretch a string, or drag an end to retune it.
let mode = 'draw';
function setMode(next) {
  mode = next;
  $('mode').textContent = mode === 'draw' ? 'Touch: draw' : 'Touch: play';
  $('mode').classList.toggle('on', mode === 'draw');
}

function touchInput() {
  const strums = new Map(); // pointerId -> { p, t }
  let anchor = null, held = null, sliding = false, owner = null; // owner: the one finger that draws
  const at = e => {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * WIDTH, y: ((e.clientY - r.top) / r.height) * renderer.height };
  };
  const tap = (p, t) => {
    let best = null;
    for (const string of instrument.strings) {
      const d = distToSegment(p, string.a, string.b);
      if (d < 26 && !(best && best.d <= d)) best = { string, d };
    }
    if (!best) return;
    const { a, b, length } = best.string;
    const u = Math.min(1, Math.max(0, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length ** 2));
    const point = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    handle([{ type: 'pluck', string: best.string, at: u, point, velocity: 0.6, direction: 1 }], t);
  };
  canvas.addEventListener('pointerdown', e => {
    e.preventDefault();
    const p = at(e), t = performance.now();
    canvas.setPointerCapture(e.pointerId);
    if (owner === null && instrument.onSlider(p) && !instrument.slider.held) {
      owner = e.pointerId;
      sliding = true;
      return handle(instrument.slide(p.x), t);
    }
    if (mode === 'play') {
      strums.set(e.pointerId, { p, t });
      return tap(p, t);
    }
    if (owner !== null || instrument.pull) return;
    owner = e.pointerId;
    held = instrument.endNear(p, 48); // on a string end: drag it to retune
    if (held) return handle([instrument.hold(held.string)], t);
    anchor = p;
    instrument.stretch(anchor, anchor);
  });
  canvas.addEventListener('pointermove', e => {
    const t = performance.now(), p = at(e);
    if (e.pointerId === owner) {
      cursor = p;
      if (sliding) handle(instrument.slide(p.x), t);
      else if (held) handle(instrument.moveEnd(held.string, held.end, p), t);
      else if (anchor) instrument.stretch(anchor, p);
      return;
    }
    const last = strums.get(e.pointerId);
    if (!last || t - last.t < 4) return;
    cursor = p;
    handle(instrument.sweep(`touch${e.pointerId}:0`, last.p, p, t - last.t, t), t);
    strums.set(e.pointerId, { p, t });
  });
  const up = e => {
    strums.delete(e.pointerId);
    if (!strums.size) cursor = null;
    if (e.pointerId !== owner) return;
    owner = null;
    const t = performance.now();
    if (sliding) { sliding = false; instrument.dropSlider(); }
    else if (held) { handle(instrument.letGo(held.string, 'touch', t), t); held = null; }
    else if (anchor) { anchor = null; handle(instrument.release(t), t); }
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
}

async function startTouch() {
  touchInput();
  setMode('draw');
  await synth.start();
  begin();
  renderer.say('Drag to draw a string. Tap “Touch: draw” to switch to playing.');
}

// In a browser: the share sheet on phones (Save Image is in it), a download elsewhere.
async function sharePicture(url) {
  const bytes = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
  const file = new File([bytes], 'air-strings.png', { type: 'image/png' });
  try {
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file] });
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    renderer.say('Picture downloaded');
  } catch (err) { if (err.name !== 'AbortError') { console.error(err); renderer.say('Could not save the picture'); } }
}

const actions = {
  mode() {
    if (mode === 'play' && instrument.locked) return renderer.say('Clear the song first to draw your own strings');
    setMode(mode === 'draw' ? 'play' : 'draw');
    renderer.say(mode === 'draw' ? 'Drag to draw a string' : 'Tap or swipe across strings');
  },
  more() { document.body.classList.toggle('more'); renderer.resize(aspect()); },
  debug() { renderer.debug = !renderer.debug; },
  undo() { const s = instrument.undo(); if (s) renderer.say(`${name(s)} string removed`); },
  clear() { instrument.clear(); instrument.scale = freeScale; renderer.clear(); guide = renderer.next = null; renderer.say('Cleared'); if (!video) setMode('draw'); },
  key() {
    freeScale = freeScale === NOTES ? RUNAWAY.scale : NOTES;
    if (!instrument.locked) instrument.scale = freeScale;
    renderer.say(freeScale === NOTES ? 'New strings: C D E♭ G A♭' : 'New strings: E major');
  },
  camera() { renderer.showCamera = !renderer.showCamera; },
  slider() {
    instrument.sliderShown = !instrument.sliderShown;
    renderer.say(instrument.sliderShown ? 'Slider shown' : `Slider hidden, range ${instrument.range.join(' to ')}`);
  },
  look() { renderer.nextLook(); },
  sound() {
    synth.sound = synth.sound === 'piano' ? 'string' : 'piano';
    renderer.say(synth.sound === 'string' ? 'Sound: plucked string' : synth.pianoReady ? 'Sound: piano' : 'Sound: piano (still loading)');
  },
  song() {
    instrument.clear();
    renderer.clear();
    for (const s of layout(RUNAWAY, renderer.height)) instrument.add(s.a, s.b, s.note);
    instrument.scale = RUNAWAY.scale;
    instrument.locked = true; // playing a song: pinching can't add strings by accident
    guide = { steps: RUNAWAY.guide, at: 0 };
    renderer.next = guide.steps[0].label;
    setMode('play');
    renderer.say(`${RUNAWAY.title}: play the string that pulses`);
  },
  save() {
    const picture = renderer.picture(video);
    if (!inApp) return sharePicture(picture);
    const saved = window.AirStringsApp.savePicture(picture.split(',')[1]);
    renderer.say(saved ? 'Saved to Pictures/Air Strings' : 'Could not save the picture');
  },
};
for (const id of Object.keys(actions)) $(id === 'camera' ? 'camera-toggle' : id).addEventListener('click', actions[id]);
addEventListener('resize', () => renderer.resize(aspect()));
// The phone was turned the other way up: the camera's pixels may be, too.
screen.orientation?.addEventListener('change', () => { for (const wait of [300, 1000, 2500]) setTimeout(() => tracking?.look?.(), wait); });
$('camera').addEventListener('click', startCamera);
$('touch').addEventListener('click', startTouch);
// iPhones silence a page after a call or a trip to another app until the next touch.
addEventListener('pointerdown', () => { if (synth.ctx && synth.ctx.state !== 'running') synth.ctx.resume(); });
if (!inApp && navigator.serviceWorker) navigator.serviceWorker.register('sw.js').catch(err => console.warn('No offline copy', err));
