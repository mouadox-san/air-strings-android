import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTES, HandTracker, Instrument, crossing, noteForLength, velocityForSpeed } from '../web/src/instrument.js';
import { renderPluck } from '../web/src/synth.js';

// Synthetic hand, 100 px from wrist to middle knuckle. `p` is the thumb-index midpoint.
function hand(p, gap) {
  const lm = Array.from({ length: 21 }, () => ({ x: p.x, y: p.y + 60 }));
  lm[0] = { x: p.x, y: p.y + 160 };
  lm[4] = { x: p.x - gap * 50, y: p.y };
  lm[8] = { x: p.x + gap * 50, y: p.y };
  lm[12] = { x: p.x, y: p.y + gap * 87 }; // the same distance from both
  return lm;
}

function rig() {
  const tracker = new HandTracker(), inst = new Instrument();
  let t = 0;
  const log = [];
  return {
    tracker, inst, log,
    frame(...hands) {
      t += 33;
      log.push(...tracker.update(hands, t), ...inst.update(tracker.hands, t));
    },
    count: type => log.filter(e => e.type === type).length,
  };
}

function withString() {
  const r = rig();
  for (let i = 0; i < 20; i++) r.frame(hand({ x: 600 - i * 10, y: 300 }, 0.1), hand({ x: 700 + i * 10, y: 300 }, 0.1));
  for (let i = 0; i < 20; i++) r.frame(hand({ x: 410, y: 300 }, 0.9), hand({ x: 890, y: 300 }, 0.9));
  return r;
}

test('24 notes; longer is lower', () => {
  assert.equal(NOTES.length, 24);
  assert.equal(NOTES[0].name, 'C2');
  assert.ok(Math.abs(NOTES[0].freq - 65.406) < 0.01);
  assert.equal(noteForLength(5000).name, 'C2');
  assert.equal(noteForLength(0).name, NOTES[23].name);
  for (let l = 100; l < 1000; l += 10) assert.ok(noteForLength(l + 10).freq <= noteForLength(l).freq);
});

test('crossing', () => {
  const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };
  assert.equal(crossing({ x: 25, y: -5 }, { x: 25, y: 5 }, a, b), 0.25);
  assert.equal(crossing({ x: 25, y: 5 }, { x: 25, y: 15 }, a, b), null);
  assert.equal(crossing({ x: 125, y: -5 }, { x: 125, y: 5 }, a, b), null);
});

test('pinch, pull, let go: one string, no self-pluck', () => {
  const r = withString();
  assert.equal(r.count('string'), 1);
  assert.equal(r.count('pluck'), 0);
  assert.ok(Math.abs(r.inst.strings[0].length - 480) < 25, String(r.inst.strings[0].length));
});

test('one pass plays at most once per finger; faster is louder; slow drift is silent', () => {
  const flick = step => {
    const r = withString();
    for (let i = 0; i < 12; i++) r.frame();
    for (let y = 160; y < 460; y += step) {
      const lm = hand({ x: 650, y }, 0.9);
      [4, 8, 12, 16, 20].forEach((tip, i) => { lm[tip] = { x: 600 + i * 25, y: y - i * 22 }; });
      r.frame(lm);
    }
    return r.log.filter(e => e.type === 'pluck');
  };
  const soft = flick(20), hard = flick(90);
  assert.ok(soft.length >= 1 && soft.length <= 5, `soft ${soft.length}`);
  assert.ok(hard.length >= 1 && hard.length <= 5, `hard ${hard.length}`);
  assert.ok(hard[0].velocity > soft[0].velocity);
  assert.equal(flick(4).length, 0);
});

test('a jittering hand resting on a string is silent', () => {
  for (const ms of [16, 33]) {
    const inst = new Instrument();
    inst.stretch({ x: 300, y: 300 }, { x: 900, y: 300 });
    inst.release(0);
    const tracker = new HandTracker();
    let plucks = 0;
    for (let t = 1000; t < 6000; t += ms) {
      const lm = hand({ x: 600, y: 300 }, 0.9).map(p => ({ x: p.x + Math.random() * 6 - 3, y: p.y + Math.random() * 6 - 3 }));
      tracker.update([lm], t);
      plucks += inst.update(tracker.hands, t).filter(e => e.type === 'pluck').length;
    }
    assert.equal(plucks, 0, `${plucks} plucks at ${ms} ms`);
  }
});

test('relaxing the hand to a 0.35 gap lets go', () => {
  const r = rig();
  const at = gap => [hand({ x: 300, y: 300 }, gap), hand({ x: 900, y: 300 }, gap)];
  for (let i = 0; i < 12; i++) r.frame(...at(0.1));
  for (let i = 0; i < 5; i++) r.frame(...at(0.35));
  assert.equal(r.count('string'), 1);
});

test('hands keep identity when detection order swaps', () => {
  const r = rig();
  const l = hand({ x: 300, y: 300 }, 0.9), rr = hand({ x: 900, y: 300 }, 0.9);
  r.frame(l, rr);
  const id = r.tracker.hands[0].id;
  r.frame(rr, l);
  assert.equal(r.tracker.hands.find(h => h.id === id).lm, l);
  assert.equal(r.count('hand-new'), 2);
});

test('a short tracking dropout does not cut the pull', () => {
  const r = rig();
  const l = hand({ x: 300, y: 300 }, 0.1), rr = hand({ x: 900, y: 300 }, 0.1);
  for (let i = 0; i < 12; i++) r.frame(l, rr);
  r.frame(l); r.frame(l); r.frame(l, rr);
  assert.ok(r.inst.pull);
  assert.equal(r.count('string'), 0);
});

test('velocity is clamped to 0..1', () => {
  assert.equal(velocityForSpeed(0), 0);
  assert.equal(velocityForSpeed(1e6), 1);
});

// Phase advance of the fundamental between two windows gives a precise pitch.
function measure(data, f, sr) {
  const len = 8192, hop = Math.round(sr / f / 4);
  const phase = start => {
    let re = 0, im = 0;
    for (let i = 0; i < len; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / len);
      re += w * data[start + i] * Math.cos((2 * Math.PI * f * i) / sr);
      im -= w * data[start + i] * Math.sin((2 * Math.PI * f * i) / sr);
    }
    return Math.atan2(im, re);
  };
  let d = phase(4000 + hop) - phase(4000) - (2 * Math.PI * f * hop) / sr;
  d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
  return f + (d * sr) / (2 * Math.PI * hop);
}

test('every note is in tune (within 5 cents), finite and not clipping', () => {
  for (const sr of [44100, 48000])
    for (const n of NOTES) {
      const data = renderPluck(n.freq, 0.7, 0.3, sr);
      const cents = 1200 * Math.log2(measure(data, n.freq, sr) / n.freq);
      assert.ok(Math.abs(cents) < 5, `${n.name} @${sr}: ${cents.toFixed(1)} cents`);
      const peak = data.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      assert.ok(peak > 0.05 && peak < 1.6, `${n.name} peak ${peak}`);
    }
});

test('Runaway preset: tuned strings on screen, chords strum, drawn strings follow the key', async () => {
  const { RUNAWAY, layout, tone } = await import('../web/src/songs.js');
  assert.equal(tone('A4'), 440);
  assert.ok(Math.abs(tone('C#5') - 554.37) < 0.01);
  const inst = new Instrument();
  const placed = layout(RUNAWAY, 720);
  assert.equal(placed.length, 6);
  for (const s of placed) {
    inst.add(s.a, s.b, s.note);
    for (const p of [s.a, s.b]) assert.ok(p.x > 0 && p.x < 1280 && p.y > 40 && p.y < 720);
  }
  // far enough apart to hit one at a time: chords stacked left, melody stacked right
  for (let i = 1; i < 3; i++) assert.ok(placed[i].a.y - placed[i - 1].a.y > 80);
  for (let i = 4; i < 6; i++) assert.ok(placed[i].a.y - placed[i - 1].a.y > 80);
  assert.ok(Math.max(...placed.slice(0, 3).map(s => s.b.x)) < Math.min(...placed.slice(3).map(s => s.a.x)) - 300, 'middle stays clear');
  for (const { label } of RUNAWAY.guide) assert.ok(placed.some(s => s.note.name === label), `guide step ${label} has a string`);
  assert.equal(RUNAWAY.guide.length, 15);
  assert.ok(Math.abs(RUNAWAY.guide[4].note.freq - tone('E4')) < 0.01, 'fourth hit drops an octave');
  assert.equal(RUNAWAY.guide[3].note, null);
  const e = inst.strings.find(s => s.label === 'E');
  const hits = inst.sweep('f', { x: 150, y: e.a.y - 40 }, { x: 150, y: e.a.y + 40 }, 33, 1000);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].string.note.freqs.length, 3);
  inst.scale = RUNAWAY.scale;
  inst.stretch({ x: 0, y: 0 }, { x: 5000, y: 0 });
  assert.equal(inst.pull.note.name, 'E2');
});

test('piano: every note maps to a recording within a tone and a half', async () => {
  const { pianoSample } = await import('../web/src/synth.js');
  const { RUNAWAY } = await import('../web/src/songs.js');
  assert.deepEqual([pianoSample(440).file, pianoSample(440).rate], ['A4.mp3', 1]);
  assert.equal(pianoSample(311.13).file, 'Ds4.mp3');
  const base = [...NOTES.map(n => n.freq), ...RUNAWAY.scale.map(n => n.freq), ...RUNAWAY.chords.flatMap(c => c.freqs)];
  const freqs = base.flatMap(f => [f / 2, f, f * 2]); // everywhere the range slider goes
  for (const f of freqs) assert.ok(Math.abs(12 * Math.log2(pianoSample(f).rate)) <= 1.51, `${f}`);
});

test('bringing the hand back across a string is silent; the next stroke plays', () => {
  const inst = new Instrument();
  inst.stretch({ x: 300, y: 300 }, { x: 900, y: 300 });
  inst.release(0);
  let t = 1000;
  // three fingertips side by side, moving down or up through the string
  const pass = (y0, y1) => {
    let n = 0;
    for (const [i, x] of [560, 600, 640].entries()) n += inst.sweep(`f${i}`, { x, y: y0 }, { x, y: y1 }, 33, t + i * 60).length;
    t += 700;
    return n;
  };
  assert.equal(pass(250, 350), 3, 'down plays');
  assert.equal(pass(350, 250), 0, 'back up is silent for the whole hand');
  assert.equal(pass(250, 350), 3, 'down again plays');
  assert.equal(pass(250, 350), 3, 'same way again (went around) plays');
  assert.equal(pass(350, 250), 0);
  assert.equal(pass(350, 250), 3, 'only one silent return per pluck');
});

test('a quick pinch does not start a string, and a loaded song locks drawing', () => {
  const quick = rig();
  const at = gap => [hand({ x: 300, y: 300 }, gap), hand({ x: 900, y: 300 }, gap)];
  for (let i = 0; i < 4; i++) quick.frame(...at(0.1));
  for (let i = 0; i < 4; i++) quick.frame(...at(0.9));
  assert.equal(quick.inst.strings.length, 0);
  const locked = rig();
  locked.inst.locked = true;
  for (let i = 0; i < 20; i++) locked.frame(...at(0.1));
  for (let i = 0; i < 4; i++) locked.frame(...at(0.9));
  assert.equal(locked.inst.strings.length, 0);
});

// One hand holds the left end of the 480 px string; `right` is the other, open hand.
function holding(right = { x: 1000, y: 150 }) {
  const r = withString();
  const s = r.inst.strings[0];
  r.left = { x: 410, y: 300 };
  r.right = right;
  r.step = (left = r.left, rightAt = r.right, gap = 0.1) => {
    r.left = left; r.right = rightAt;
    r.frame(hand(left, gap), hand(rightAt, 0.9));
  };
  for (let i = 0; i < 12; i++) r.step();
  return { r, s };
}

test('holding one end retunes the string while the other hand plays it', () => {
  const { r, s } = holding();
  assert.equal(r.count('grab'), 1);
  assert.equal(r.count('pull'), 1, 'no new string was started');
  const before = s.note, a0 = s.a.x;
  // pluck, then return (silent), while the end is held still
  r.step(r.left, { x: 650, y: 200 }); r.step(r.left, { x: 650, y: 400 });
  const first = r.log.filter(e => e.type === 'pluck');
  assert.ok(first.length >= 1 && first.every(e => e.string === s), 'plays while held');
  r.step(r.left, { x: 650, y: 200 });
  assert.equal(r.count('pluck'), first.length, 'the way back is still silent');

  for (let x = 400; x >= 180; x -= 10) r.step({ x, y: 300 }); // ends clear of a note boundary
  for (let i = 0; i < 40; i++) r.step(); // the pinch point is smoothed; let it settle
  assert.equal(r.inst.strings.length, 1);
  assert.ok(Math.abs(s.a.x - (a0 - 230)) < 0.01, 'the end follows the hand without jumping');
  assert.ok(Math.abs(s.length - (s.b.x - s.a.x)) < 0.01);
  assert.equal(s.note, noteForLength(s.length));
  assert.notEqual(s.note, before);
  assert.ok(s.note.freq < before.freq, 'longer is lower');
  r.step(r.left, { x: 650, y: 400 });
  assert.ok(r.count('pluck') > first.length, 'the next stroke sounds, at the new note');
});

test('a held end jittering on a note boundary keeps its note', () => {
  const { r, s } = holding();
  // find a length where the note changes, then wobble across it
  let edge = 481;
  while (noteForLength(edge) === noteForLength(edge - 1)) edge++;
  r.step({ x: 890 - edge - 20, y: 300 });
  const settled = s.note, changes = r.count('retune');
  for (let i = 0; i < 30; i++) r.step({ x: 890 - edge + (i % 2 ? 5 : -5), y: 300 });
  assert.equal(s.note, settled);
  assert.equal(r.count('retune'), changes);
});

test('letting go of an end does not pluck it, and the string cannot be squeezed away', () => {
  const { r, s } = holding();
  for (let x = 420; x <= 880; x += 20) r.step({ x, y: 300 });
  assert.equal(r.inst.strings.length, 1);
  assert.ok(Math.abs(s.length - 90) < 0.01, 'stops at the shortest length');
  // open the hand and pull it away through the string
  r.step(r.left, r.right, 0.9);
  r.step(r.left, r.right, 0.9);
  r.step(r.left, r.right, 0.9);
  r.step({ x: 850, y: 240 }, r.right, 0.9); r.step({ x: 850, y: 360 }, r.right, 0.9);
  assert.equal(r.count('grab-end'), 1);
  assert.equal(r.count('pluck'), 0);
});

test('a string pulled past a resting finger plays on the next stroke', () => {
  const { r, s } = holding();
  r.step(r.left, { x: 650, y: 200 });
  r.step(r.left, { x: 650, y: 400 }); // pluck downwards; finger rests below
  const n = r.count('pluck');
  assert.ok(n >= 1);
  // swing the held end far down: the string now passes below the resting finger
  for (let y = 300; y <= 900; y += 40) r.step({ x: 410, y });
  r.step(r.left, { x: 650, y: 700 }); // same direction as before: must sound
  assert.ok(r.count('pluck') > n);
});

test('a song preset cannot be retuned by a stray pinch', () => {
  const r = rig();
  r.inst.add({ x: 300, y: 300 }, { x: 800, y: 300 }, NOTES[5]);
  r.inst.locked = true;
  for (let i = 0; i < 15; i++) r.frame(hand({ x: 300, y: 300 }, 0.1));
  for (let i = 0; i < 5; i++) r.frame(hand({ x: 200, y: 300 }, 0.1));
  assert.equal(r.count('grab'), 0);
  assert.equal(r.inst.strings[0].a.x, 300);
});

test('a pinch left over from drawing, or one that wanders onto an end, does not take hold', () => {
  const r = rig();
  for (let i = 0; i < 20; i++) r.frame(hand({ x: 600 - i * 10, y: 300 }, 0.1), hand({ x: 700 + i * 10, y: 300 }, 0.1));
  // the right hand opens first; the left stays pinched, drifts 60 px, then opens
  for (let i = 0; i < 4; i++) r.frame(hand({ x: 410, y: 300 }, 0.1), hand({ x: 890, y: 300 }, 0.9));
  const s = r.inst.strings[0], was = { a: { ...s.a }, b: { ...s.b }, note: s.note };
  for (let i = 1; i <= 6; i++) r.frame(hand({ x: 410 - i * 10, y: 300 + i * 5 }, 0.1), hand({ x: 890, y: 300 }, 0.9));
  for (let i = 0; i < 4; i++) r.frame(hand({ x: 350, y: 330 }, 0.9), hand({ x: 890, y: 300 }, 0.9));
  assert.equal(r.count('grab'), 0);
  assert.deepEqual({ a: s.a, b: s.b, note: s.note }, was);

  // pinch far away, hold, then travel onto the right end
  for (let i = 0; i < 12; i++) r.frame(hand({ x: 350, y: 330 }, 0.9), hand({ x: 890, y: 100 }, 0.1));
  for (let i = 0; i <= 10; i++) r.frame(hand({ x: 350, y: 330 }, 0.9), hand({ x: 890, y: 100 + i * 20 }, 0.1));
  for (let i = 0; i < 6; i++) r.frame(hand({ x: 350, y: 330 }, 0.9), hand({ x: 990, y: 300 }, 0.1));
  assert.equal(r.count('grab'), 0);
  assert.deepEqual({ a: s.a, b: s.b, note: s.note }, was);
});

test('a held string slides in pitch with its length and settles on a note when let go', async () => {
  const { freqForLength } = await import('../web/src/instrument.js');
  for (const n of NOTES) assert.ok(Math.abs(freqForLength(110 + (960 - 110) * (1 - n.index / 23)) / n.freq - 1) < 1e-9, 'passes through every note');
  for (let l = 100; l < 1000; l += 7) assert.ok(freqForLength(l) >= freqForLength(l + 7), 'longer is never higher');

  const { r, s } = holding();
  const heard = [];
  for (let x = 400; x >= 200; x -= 10) { r.step({ x, y: 300 }); heard.push(s.pitch); }
  assert.ok(heard.every((f, i) => i === 0 || f < heard[i - 1]), 'every bit of slack lowers the pitch');
  assert.ok(new Set(heard).size > 15, 'not just a few steps');
  assert.ok(r.count('bend') >= heard.length);
  for (let i = 0; i < 4; i++) r.step(r.left, r.right, 0.9);
  assert.equal(s.pitch, null);
  assert.equal(s.note, noteForLength(s.length));
  assert.equal(r.log.at(-1).type, 'bend', 'the ringing sound is told to settle');
});

// A flat string and a finger that crosses it at a chosen time; returns notes played.
function strokes() {
  const inst = new Instrument();
  inst.add({ x: 300, y: 300 }, { x: 900, y: 300 }, NOTES[5]);
  const cross = (finger, dir, t, step = 50) => {
    // step = px per 33 ms frame, so 50 is about 1500 px/s
    let n = 0;
    for (let y = -2.5; y < 2.5; y++)
      n += inst.sweep(finger, { x: 600, y: 300 + dir * y * step }, { x: 600, y: 300 + dir * (y + 1) * step }, 33, t + (y + 2.5) * 33).length;
    return n;
  };
  return { inst, cross };
}
const DOWN = 1, UP = -1;

test('one hand returning does not silence the other hand', () => {
  const { cross } = strokes();
  assert.equal(cross('1:8', DOWN, 1000), 1);
  assert.equal(cross('2:8', UP, 1300), 1, 'the other hand strikes upwards');
  assert.equal(cross('1:8', UP, 1600), 0, 'the first hand comes back');
});

test('a late finger or an opposing thumb on the way back does not swallow the next stroke', () => {
  const { cross } = strokes();
  assert.equal(cross('1:8', DOWN, 1000), 1);
  assert.equal(cross('1:4', UP, 1100), 0, 'thumb closes the other way');
  assert.equal(cross('1:8', UP, 1650), 0, 'the finger itself comes back late');
  assert.equal(cross('1:8', DOWN, 2000), 1, 'the next stroke plays');
});

test('after a too-gentle stroke the way back stays silent and the next stroke plays', () => {
  const { cross } = strokes();
  assert.equal(cross('1:8', DOWN, 1000), 1);
  assert.equal(cross('1:8', UP, 1250), 0);
  assert.equal(cross('1:8', DOWN, 1900, 5), 0, 'below the speed that sounds');
  // clear of the string before turning round
  cross('1:8', DOWN, 2100, 0);
  assert.equal(cross('1:8', UP, 2300), 0, 'way back');
  assert.equal(cross('1:8', DOWN, 2700), 1);
});

test('after a pause, a firm stroke the other way plays; a gentle return does not', () => {
  const firm = strokes();
  assert.equal(firm.cross('1:8', DOWN, 1000), 1);
  assert.equal(firm.cross('1:8', UP, 3000), 1);
  const gentle = strokes();
  assert.equal(gentle.cross('1:8', DOWN, 1000), 1);
  assert.equal(gentle.cross('1:8', UP, 3000, 15), 0);
  assert.equal(gentle.cross('1:8', DOWN, 3600), 1);
});

test('steady playing at song tempo: one note per stroke, none on the way back', () => {
  const { cross } = strokes();
  for (let i = 0; i < 40; i++) {
    const t = 1000 + i * 690; // one beat at 87 bpm
    const tips = i % 2 ? ['8', '12', '16'] : ['12', '8', '16']; // whichever finger leads
    const down = tips.map((tip, k) => cross(`1:${tip}`, DOWN, t + k * 60));
    const up = tips.map((tip, k) => cross(`1:${tip}`, UP, t + 250 + k * 90));
    assert.deepEqual([down, up], [[1, 0, 0], [0, 0, 0]], `beat ${i}`);
  }
});

test('an open-hand stroke is one note at any playing speed', () => {
  for (const px of [12, 20, 30, 60]) {
    const { inst } = strokes();
    let n = 0;
    const tips = { 4: -60, 8: 0, 12: 8, 16: -25, 20: -70 }; // how far each finger leads or trails
    for (let y = 150; y < 480; y += px)
      for (const [tip, o] of Object.entries(tips))
        n += inst.sweep(`1:${tip}`, { x: 600, y: y + o }, { x: 600, y: y + o + px }, 33, 1000 + ((y - 150) / px) * 33).length;
    assert.equal(n, 1, `${px} px per frame`);
  }
});

test('one stroke, one note does not cost other notes', () => {
  const fast = strokes();
  for (let i = 0; i < 6; i++) {
    assert.equal(fast.cross('1:8', DOWN, 1000 + i * 200, 100), 1, 'quick repeats with one finger');
    assert.equal(fast.cross('1:8', UP, 1100 + i * 200, 100), 0);
  }
  const two = strokes();
  assert.equal(two.cross('1:8', DOWN, 1000), 1);
  assert.equal(two.cross('2:8', DOWN, 1100), 1, 'the other hand');
  const soft = strokes();
  soft.cross('1:8', DOWN, 1000); soft.cross('1:8', UP, 1250);
  assert.equal(soft.cross('1:8', DOWN, 1900, 5), 0, 'first finger too gentle to sound');
  assert.equal(soft.cross('1:12', DOWN, 2000), 1, 'so the next finger does');
});

test('a stroke sounds even if tracking drops out as it crosses; a long gap does not', () => {
  for (const [gap, notes] of [[2, 1], [5, 0]]) {
    const r = rig();
    r.inst.add({ x: 300, y: 300 }, { x: 900, y: 300 }, NOTES[5]);
    for (const y of [130, 170, 210]) r.frame(hand({ x: 600, y }, 0.9));
    for (let i = 0; i < gap; i++) r.frame();
    for (const y of [390, 430]) r.frame(hand({ x: 600, y: y }, 0.9));
    assert.equal(r.count('pluck'), notes, `${gap} missing frames`);
    assert.equal(r.count('hand-new'), 1);
  }
});

// Pull a string 860 px wide at `speed` px per frame, over three others, then
// open both hands and drop them straight away.
function quickPull({ speed, blurred = [], lost = [] }) {
  const r = rig();
  for (const y of [360, 420, 480]) r.inst.add({ x: 100, y }, { x: 1200, y }, NOTES[5]);
  const both = (x, y, gap) => [hand({ x: 560 - x, y }, gap), hand({ x: 660 + x, y }, gap)];
  for (let i = 0; i < 12; i++) r.frame(...both(0, 300, 0.1));
  for (let x = 0, i = 1; x < 380; i++) {
    x = Math.min(380, x + speed);
    r.frame(...both(x, 300, blurred.includes(i) ? 0.36 : 0.1).slice(0, lost.includes(i) ? 1 : 2));
  }
  for (let k = 1; k <= 14; k++) r.frame(...both(380, 300 + k * 25, 0.9));
  return r;
}

test('pulling a string fast gives the note you pulled, and no others', () => {
  const cases = {
    slow: { speed: 15 }, fast: { speed: 60 }, 'very fast': { speed: 95 },
    'pinch blurs open': { speed: 60, blurred: [2, 3, 4] },
    'one hand vanishes': { speed: 40, lost: [2, 3, 4, 5, 6, 7, 8] },
  };
  for (const [name, options] of Object.entries(cases)) {
    const r = quickPull(options);
    assert.equal(r.inst.strings.length, 4, `${name}: one new string`);
    assert.ok(Math.abs(r.inst.strings[3].length - 860) < 12, `${name}: ${r.inst.strings[3].length} px`);
    assert.equal(r.count('pluck'), 0, `${name}: silent while the hands leave`);
  }
});

test('the hands can play again soon after drawing', () => {
  const r = quickPull({ speed: 95 });
  const at = (y) => [hand({ x: 180, y }, 0.9), hand({ x: 1040, y }, 0.9)];
  for (let i = 0; i < 6; i++) r.frame(...at(650));
  r.frame(...at(650)); r.frame(...at(560)); r.frame(...at(450)); r.frame(...at(340));
  assert.ok(r.count('pluck') > 0);
});

// Same hand with one fingertip misread, 60 px (0.6 of a hand) away.
function misread(p, gap, tip) {
  const lm = hand(p, gap);
  lm[tip] = { x: lm[tip].x + 45, y: lm[tip].y - 40 };
  return lm;
}

test('one misread finger does not break a held pinch or move the string', () => {
  for (const [tip, frames] of [[8, 30], [12, 30], [4, 3]]) { // a lost thumb is only doubted for a moment
    const r = rig(), both = f => [f({ x: 300, y: 300 }), f({ x: 900, y: 300 })];
    for (let i = 0; i < 12; i++) r.frame(...both(p => hand(p, 0.1)));
    for (let i = 0; i < frames; i++) r.frame(...both(p => misread(p, 0.1, tip)));
    assert.equal(r.count('pinch-open'), 0, `tip ${tip}`);
    assert.ok(Math.abs(r.inst.pull.length - 600) < 12, `tip ${tip}: ${r.inst.pull.length} px`);
    for (let i = 0; i < 6; i++) r.frame(...both(p => hand(p, 0.9)));
    assert.equal(r.inst.strings.length, 1);
  }
});

// Thumb and index together, the middle finger well away from both.
const twoFingers = (p, gap) => { const lm = hand(p, gap); lm[12] = { x: p.x + 80, y: p.y + 20 }; return lm; };

test('one hand draws a string with thumb and index, from pinch to release', () => {
  const r = rig();
  for (let i = 0; i < 10; i++) r.frame(twoFingers({ x: 300, y: 300 }, 0.1));
  for (let i = 0; i <= 20; i++) r.frame(twoFingers({ x: 300 + i * 25, y: 300 }, 0.1));
  for (let i = 0; i < 8; i++) r.frame(twoFingers({ x: 800, y: 300 }, 0.1));
  for (let i = 0; i < 20; i++) r.frame(twoFingers({ x: 800, y: 300 }, 0.9));
  assert.equal(r.count('string'), 1);
  assert.equal(r.count('pluck'), 0);
  assert.ok(Math.abs(r.inst.strings[0].length - 500) < 30, String(r.inst.strings[0].length));
});

test('one hand still draws at 12 frames a second', () => {
  const tracker = new HandTracker(), inst = new Instrument(); let t = 0;
  const frame = lm => { t += 83; tracker.update([lm], t); inst.update(tracker.hands, t); };
  for (let i = 0; i < 5; i++) frame(twoFingers({ x: 300, y: 300 }, 0.1));
  for (let i = 0; i <= 8; i++) frame(twoFingers({ x: 300 + i * 50, y: 300 }, 0.1));
  for (let i = 0; i < 6; i++) frame(twoFingers({ x: 700, y: 300 }, 0.9));
  assert.equal(inst.strings.length, 1);
});

test('a pinch that goes nowhere makes nothing, and the other hand can play meanwhile', () => {
  const r = rig();
  r.inst.add({ x: 700, y: 300 }, { x: 1200, y: 300 }, NOTES[5]);
  for (let i = 0; i < 12; i++) r.frame(twoFingers({ x: 200, y: 600 }, 0.1), hand({ x: 950, y: 150 }, 0.9));
  for (let i = 0; i < 12; i++) r.frame(twoFingers({ x: 200, y: 600 }, 0.1), hand({ x: 950, y: 150 + i * 30 }, 0.9));
  assert.ok(r.count('pluck') >= 1);
  for (let i = 0; i < 10; i++) r.frame(twoFingers({ x: 200, y: 600 }, 0.9), hand({ x: 950, y: 480 }, 0.9));
  assert.equal(r.inst.strings.length, 1);
  assert.equal(r.count('too-short'), 0);
});

test('opening the hand with index and middle together still lets go', () => {
  const r = rig(), open = p => { const lm = hand(p, 0.5); lm[12] = { x: lm[8].x, y: lm[8].y + 8 }; return lm; };
  for (let i = 0; i < 12; i++) r.frame(hand({ x: 300, y: 300 }, 0.1), hand({ x: 900, y: 300 }, 0.1));
  for (let i = 0; i < 6; i++) r.frame(open({ x: 300, y: 300 }), open({ x: 900, y: 300 }));
  assert.equal(r.inst.strings.length, 1);
  assert.ok(Math.abs(r.inst.strings[0].length - 600) < 12);
});

test('range slider: one pinched hand moves it, strings follow by octaves, the other hand plays', async () => {
  const { SLIDER } = await import('../web/src/instrument.js');
  const { RUNAWAY } = await import('../web/src/songs.js');
  const r = rig(), mid = (SLIDER.x0 + SLIDER.x1) / 2, free = { x: 1100, y: 200 };
  const s = r.inst.add({ x: 200, y: 400 }, { x: 1200, y: 400 }, RUNAWAY.melody[0]);
  const chord = r.inst.add({ x: 200, y: 600 }, { x: 500, y: 600 }, RUNAWAY.chords[0]);
  r.inst.scale = RUNAWAY.scale;
  r.inst.locked = true; // works with the song loaded too
  const step = (x, gap = 0.1, other = free) => r.frame(hand({ x, y: SLIDER.y }, gap), hand(other, 0.9));
  for (let i = 0; i < 12; i++) step(mid);
  assert.ok(r.inst.slider.held);
  for (let i = 0; i < 12; i++) step(Math.min(SLIDER.x1, mid + i * 12));
  assert.equal(r.inst.octave, 1);
  assert.equal(r.inst.sounding(s).note.name, 'E6');
  assert.ok(Math.abs(r.inst.sounding(s).note.freq - 1318.51) < 0.1);
  assert.deepEqual(r.inst.sounding(chord).note.freqs, RUNAWAY.chords[0].freqs.map(f => f * 2));
  assert.equal(r.inst.sounding(chord).note.name, 'E');
  assert.deepEqual(r.inst.range, ['E3', 'E6']);
  step(SLIDER.x1, 0.1, { x: 1100, y: 350 }); step(SLIDER.x1, 0.1, { x: 1100, y: 480 });
  assert.equal(r.count('pluck'), 1, 'plays while the slider is held');
  for (let i = 0; i < 20; i++) step(mid + 60 + (i % 2 ? 8 : -8));
  assert.equal(r.count('range'), 1, 'a shaky hand between two stops does not flip it');
  for (let i = 0; i < 5; i++) step(mid + 60, 0.9);
  assert.deepEqual(r.inst.slider, { at: 1, held: false }, 'settles on the stop');
  assert.equal(s.note.name, 'E5', 'the string itself is unchanged');
});

test('an open hand or a pinch elsewhere does not move the slider', () => {
  const r = rig();
  for (let x = 480; x <= 800; x += 10) r.frame(hand({ x, y: 64 }, 0.9));
  for (let i = 0; i < 12; i++) r.frame(hand({ x: 640, y: 300 }, 0.1));
  for (let y = 300; y >= 64; y -= 20) r.frame(hand({ x: 760, y }, 0.1));
  assert.equal(r.inst.octave, 0);
  assert.equal(r.inst.slider.held, false);
});

test('a hidden slider cannot be moved, and hiding it keeps the range', () => {
  const r = rig();
  r.inst.octave = 1; r.inst.dropSlider();
  r.inst.sliderShown = false;
  for (let i = 0; i < 12; i++) r.frame(hand({ x: 530, y: 64 }, 0.1));
  assert.equal(r.inst.octave, 1);
  assert.equal(r.inst.slider.held, false);
});

test('strums count at 4 and 8 frames a second, both ways, as in the Android app', async () => {
  const { TUNING } = await import('../web/src/instrument.js');
  TUNING.silentReturn = false;
  for (const ms of [250, 125]) {
    const tracker = new HandTracker(), inst = new Instrument(), plucks = [];
    let t = 0;
    inst.add({ x: 200, y: 360 }, { x: 900, y: 360 }, NOTES[8]);
    for (let i = 0; i < 24; i++) {
      t += ms;
      tracker.update([hand({ x: 500, y: 330 + 190 * Math.sin((t / 1600) * 2 * Math.PI) }, 0.9)], t);
      plucks.push(...inst.update(tracker.hands, t).filter(e => e.type === 'pluck'));
    }
    const crossings = (24 * ms) / 800;
    assert.ok(plucks.length >= crossings - 2, `${plucks.length} of ${crossings} at ${ms} ms`);
    assert.ok(plucks.every(p => p.velocity >= 0.5));
  }
  TUNING.silentReturn = true;
});
