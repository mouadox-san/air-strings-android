// Gesture + instrument logic. No DOM, no audio: landmarks in, events out.
// Coordinates are canvas pixels in a 1280-wide space, already mirrored.

export const WIDTH = 1280;

export const TUNING = {
  // A pinch is thumb and index fingertips together, with or without the middle one.
  // Gaps are / hand size.
  pinchTwo: 0.2,        // thumb to index alone
  pinchClose: 0.22,     // to start, one finger must be this close to the thumb
  pinchCloseBoth: 0.32, // and the other at least this close
  pinchOpen: 0.3,        // gap that ends it (wider, so a pinch doesn't flicker)
  pinchOpenSlow: 0.4,   // the same at few frames a second, when points are less exact
  pinchOpenMs: 50,      // must stay open this long to count as letting go
  fastHand: 700,        // px/s; above this, motion blur makes the pinch reading unreliable
  fastOpenMs: 130,      // so a held pinch must read open this long when in doubt,
  surelyOpen: 0.65,     // unless the gap is wider than blur alone can make it
  quietMs: 400,         // after letting go of a string, the hand plays nothing this long,
  quietMaxMs: 1200,     // or longer (up to this) while it is still moving fast
  pullHoldMs: 250,      // both pinches must be held this long before a string starts
  minLength: 90,        // shorter strings are discarded
  shortest: 110,        // length (px) of the highest note
  longest: 960,         // length (px) of the lowest note
  minSpeed: 180,        // px/s; slower crossings are ignored as jitter
  maxSpeed: 3200,       // px/s; full volume and brightness
  newStringGraceMs: 400,// a fresh string can't be plucked by the hands leaving it
  rearmDistance: 16,    // px a fingertip must get clear of a string before it can play it (again)
  stringCooldownMs: 45,
  silentReturn: true,   // bringing a hand back across a string it just played is silent
  strokeMs: 250,        // fingers of one hand following each other within this are one stroke
  returnMs: 800,        // after this long, a firm stroke the other way is a new stroke
  returnFirmness: 0.6,  // "firm": at least this share of the last stroke's speed
  grabRadius: 48,       // px from a string end within which a held pinch takes hold of it
  noteMargin: 8,        // px past a note boundary before a held string changes note
  bridgeMs: 120,        // a stroke carries on across a tracking gap up to this long
  lostPinchMs: 500,     // a hand holding a string is waited for longer
  lostHandMs: 200,      // keep a hand through tracking dropouts this long
  maxStrings: 12,
};

// 24 notes of C D Eb G Ab, from C2 to G6
const STEPS = [0, 2, 3, 7, 8];
const NAMES = ['C', 'D', 'E♭', 'G', 'A♭'];
export const NOTES = Array.from({ length: 24 }, (_, i) => {
  const octave = 2 + Math.floor(i / 5);
  const midi = 12 * (octave + 1) + STEPS[i % 5];
  return {
    index: i,
    pitchClass: i % 5,
    name: NAMES[i % 5] + octave,
    freq: 440 * 2 ** ((midi - 69) / 12),
  };
});

// The range slider, top centre: moves every string down or up an octave.
export const SLIDER = { x0: 520, x1: 760, y: 64, reach: 45, lowest: -1, highest: 1 };

// A note (or chord) moved by whole octaves. Its index, and so its colour, stays.
export function shift(note, octaves) {
  if (!octaves) return note;
  const k = 2 ** octaves;
  return {
    ...note, freq: note.freq * k,
    ...(note.freqs && { freqs: note.freqs.map(f => f * k) }),
    name: note.freqs ? note.name : note.name.replace(/\d+$/, d => +d + octaves), // chords have no octave in their name
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

export function noteForLength(length, scale = NOTES) {
  const { shortest, longest } = TUNING;
  const u = clamp((length - shortest) / (longest - shortest), 0, 1);
  return scale[Math.round((1 - u) * (scale.length - 1))];
}

// The pitch between the notes: what a string of this exact length sounds like
// while it is being tightened or loosened.
export function freqForLength(length, scale = NOTES) {
  const { shortest, longest } = TUNING;
  const x = (1 - clamp((length - shortest) / (longest - shortest), 0, 1)) * (scale.length - 1);
  const lo = scale[Math.floor(x)], hi = scale[Math.ceil(x)];
  return lo.freq * (hi.freq / lo.freq) ** (x - Math.floor(x));
}

export function velocityForSpeed(speed) {
  const { minSpeed, maxSpeed } = TUNING;
  return Math.sqrt(clamp((speed - minSpeed) / (maxSpeed - minSpeed), 0, 1));
}

// Where path p0→p1 crosses segment a→b: position 0..1 along a→b, or null.
export function crossing(p0, p1, a, b) {
  const rx = p1.x - p0.x, ry = p1.y - p0.y;
  const sx = b.x - a.x, sy = b.y - a.y;
  const d = rx * sy - ry * sx;
  if (Math.abs(d) < 1e-9) return null;
  const qx = a.x - p0.x, qy = a.y - p0.y;
  const t = (qx * sy - qy * sx) / d;
  const u = (qx * ry - qy * rx) / d;
  // Half-open in t, so a tip that stops exactly on a string counts once.
  return t > 0 && t <= 1 && u >= 0 && u <= 1 ? u : null;
}

const handSize = lm => Math.max(dist(lm[0], lm[9]), dist(lm[5], lm[17]) * 1.4, 1);
// Gaps between the three pinching fingertips. `hold` is what keeps a pinch
// going: the finger nearest the thumb, so one misread finger can't break it.
export function pinchGaps(lm) {
  const size = handSize(lm);
  const index = dist(lm[4], lm[8]) / size, middle = dist(lm[4], lm[12]) / size;
  return { index, middle, fingers: dist(lm[8], lm[12]) / size, hold: Math.min(index, middle), both: Math.max(index, middle) };
}
const median = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
// The middle value of the three tips, which one misplaced tip can't drag away.
const pinchCentre = lm => ({ x: median(lm[4].x, lm[8].x, lm[12].x), y: median(lm[4].y, lm[8].y, lm[12].y) });

export function distToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const u = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
}

// Gives detections a stable identity by wrist position. MediaPipe's left/right
// label can swap between frames, which would cause phantom plucks.
export class HandTracker {
  hands = [];
  #nextId = 1;
  #last = null;
  #every = 33; // ms between updates, smoothed; waiting times stretch with it on slow phones

  update(detections, t) {
    const events = [];
    if (this.#last !== null) this.#every += (Math.min(500, t - this.#last) - this.#every) * 0.2;
    this.#last = t;
    const found = [];
    for (const lm of detections) {
      // The model sometimes reports one hand twice.
      const dup = found.some(o => dist(o[0], lm[0]) + dist(o[9], lm[9]) < handSize(lm) * 0.5);
      if (!dup) found.push(lm);
    }

    const pairs = [];
    for (const hand of this.hands)
      for (const lm of found) pairs.push({ hand, lm, d: dist(hand.lm[0], lm[0]) });
    pairs.sort((a, b) => a.d - b.d);
    const usedHands = new Set(), usedLm = new Set();
    for (const { hand, lm, d } of pairs) {
      // A hand that was out of sight for a while may have got further.
      if (d > (t - hand.seen > 100 ? 700 : 420) || usedHands.has(hand) || usedLm.has(lm)) continue;
      usedHands.add(hand);
      usedLm.add(lm);
      this.#move(hand, lm, t, events);
    }

    this.hands = this.hands.filter(h => {
      if (usedHands.has(h)) return true;
      h.visible = false;
      const holding = h.pinching && h.seen - h.pinchSince >= TUNING.pullHoldMs;
      if (t - h.seen <= (holding ? Math.max(TUNING.lostPinchMs, 3.5 * this.#every) : Math.max(TUNING.lostHandMs, 2.5 * this.#every))) return true;
      events.push({ type: 'hand-lost', id: h.id });
      return false;
    });

    for (const lm of found) {
      if (usedLm.has(lm)) continue;
      const hand = { id: this.#nextId++, lm, prev: null, pinching: false, openSince: null };
      this.hands.push(hand);
      events.push({ type: 'hand-new', id: hand.id });
      this.#move(hand, lm, t, events);
      hand.prev = null;
    }
    return events;
  }

  #move(hand, lm, t, events) {
    // Fast hands blur and vanish for a frame or two, often right on the string.
    // Join up short gaps so the stroke still sounds; after a long one, start over.
    hand.prev = hand.visible || t - hand.seen <= Math.max(TUNING.bridgeMs, 2.2 * this.#every) ? hand.lm : null;
    hand.dt = t - hand.seen;
    hand.lm = lm;
    hand.seen = t;
    hand.visible = true;
    hand.gaps = pinchGaps(lm);
    hand.gap = hand.gaps.hold;

    const point = pinchCentre(lm);
    const speed = hand.point && hand.dt > 0 ? (dist(point, hand.point) / hand.dt) * 1000 : 0;
    hand.point = point;
    if (hand.quietFrom !== undefined) {
      const quiet = t - hand.quietFrom;
      if (quiet >= TUNING.quietMaxMs || (quiet >= Math.max(TUNING.quietMs, 3 * this.#every) && speed < TUNING.fastHand)) hand.quietFrom = undefined;
    }

    if (!hand.pinching) {
      if (hand.gaps.index < TUNING.pinchTwo || (hand.gap < TUNING.pinchClose && hand.gaps.both < TUNING.pinchCloseBoth)) {
        hand.pinching = true;
        hand.pinchSince = t;
        hand.openSince = null;
        hand.pinchPoint = point;
        events.push({ type: 'pinch', id: hand.id, gap: hand.gap });
      }
      return;
    }
    const held = t - hand.pinchSince >= TUNING.pullHoldMs;
    // Doubtful: the hand is blurred, or only the thumb seems to have left (index
    // and middle still together, which an open hand can do too). Wait and see.
    const blurred = held && speed > TUNING.fastHand && hand.gap < TUNING.surelyOpen;
    const doubtful = blurred || (held && hand.gaps.fingers < TUNING.pinchClose && hand.gap < TUNING.surelyOpen);
    if (hand.gap > (this.#every > 70 ? TUNING.pinchOpenSlow : TUNING.pinchOpen)) {
      if (hand.openSince === null) {
        hand.openSince = t;
        hand.openPoint = blurred ? point : hand.pinchPoint;
      }
      if (t - hand.openSince >= (doubtful ? TUNING.fastOpenMs : TUNING.pinchOpenMs)) {
        hand.pinching = false;
        hand.pinchPoint = hand.openPoint; // where it let go, not where it is by now
        if (held) hand.quietFrom = t;
        events.push({ type: 'pinch-open', id: hand.id });
        return;
      }
    } else hand.openSince = null;
    // Follow while closed, or while it may only look open because of blur; so
    // letting go doesn't drag the string. Steady when slow, no lag when fast.
    if (hand.gap < TUNING.pinchClose * 1.25 || blurred)
      hand.pinchPoint = lerp(hand.pinchPoint, point, clamp(0.5 + dist(hand.pinchPoint, point) / 50, 0, 1));
  }
}

const TIPS = [4, 8, 12, 16, 20];

export class Instrument {
  strings = [];
  scale = NOTES; // what hand-drawn strings snap to
  locked = false; // true while a song preset is loaded: no new strings
  pull = null; // { a, b, length, note, ids } while a string is being stretched
  octave = 0; // set by the range slider; strings keep their own note underneath
  sliderShown = true; // hidden, it can't be grabbed either; the octave stays
  slider = { at: 0, held: false }; // at: -1 to 1, between the stops while held
  #nextId = 1;
  #armed = new Set(); // "finger|string" pairs that are ready to play
  #tried = new Map(); // hand id -> the pinch (by start time) that already had its chance to grab
  #pulled = new Set(); // the last pinch (by start time) that drew a string by itself
  #grabs = new Map(); // hand id -> { string, end, offset } while that hand holds a string end

  update(hands, t) {
    const events = [];
    // One hand holding an end retunes that string; the other hand keeps playing.
    for (const [id, grab] of this.#grabs) {
      const h = hands.find(h => h.id === id);
      if (grab.slider) {
        if (!h?.pinching || !this.sliderShown) { this.#grabs.delete(id); this.dropSlider(); }
        else if (h.visible) events.push(...this.slide(h.pinchPoint.x));
        continue;
      }
      if (h?.pinching && this.strings.includes(grab.string)) {
        if (h.visible) events.push(...this.moveEnd(grab.string, grab.end, { x: h.pinchPoint.x + grab.offset.x, y: h.pinchPoint.y + grab.offset.y }));
      } else {
        this.#grabs.delete(id);
        events.push(...this.letGo(grab.string, id, t));
      }
    }
    // Each pinch gets one chance, at the moment it has been held long enough:
    // a pinch left over from drawing a string, or one that wanders onto an end
    // later, never takes hold.
    const free = hands.filter(h => h.pinching && !this.#grabs.has(h.id));
    for (const h of free) {
      if (!h.visible || t - h.pinchSince < TUNING.pullHoldMs || this.#tried.get(h.id) === h.pinchSince) continue;
      this.#tried.set(h.id, h.pinchSince);
      if (this.pull || free.length !== 1) continue;
      const near = !this.locked && this.endNear(h.pinchPoint, TUNING.grabRadius);
      if (!near && this.onSlider(h.pinchPoint) && !this.slider.held) {
        this.#grabs.set(h.id, { slider: true });
        events.push(...this.slide(h.pinchPoint.x));
        continue;
      }
      if (near) {
        const p = near.string[near.end];
        this.#grabs.set(h.id, { ...near, offset: { x: p.x - h.pinchPoint.x, y: p.y - h.pinchPoint.y } });
        events.push(this.hold(near.string));
      }
    }
    if (this.pull?.solo) {
      const { id, from } = this.pull.solo, h = hands.find(h => h.id === id);
      const other = free.find(o => o.id !== id && o.visible && !this.#grabs.has(o.id) && t - o.pinchSince >= TUNING.pullHoldMs);
      if (h?.pinching && other && this.pull.length < TUNING.minLength) this.stretch(h.pinchPoint, other.pinchPoint, [id, other.id]);
      else {
        this.stretch(from, h ? h.pinchPoint : this.pull.b);
        this.pull.solo = { id, from };
        // A pinch that went nowhere wasn't meant as a string.
        if (!h?.pinching) events.push(...(this.pull.length < TUNING.minLength / 2 ? (this.pull = null, []) : this.release(t)));
      }
    } else if (this.pull?.ids) {
      const [h1, h2] = this.pull.ids.map(id => hands.find(h => h.id === id));
      if (h1?.pinching && h2?.pinching) this.stretch(h1.pinchPoint, h2.pinchPoint, this.pull.ids);
      else {
        // The string ends where each hand let go.
        if (h1 && h2) this.stretch(h1.pinchPoint, h2.pinchPoint, this.pull.ids);
        events.push(...this.release(t));
      }
    } else if (!this.pull && !this.locked) {
      // A brief or accidental pinch doesn't start a string; a held one does.
      const pinching = hands.filter(h => h.pinching && h.visible && !this.#grabs.has(h.id) && t - h.pinchSince >= TUNING.pullHoldMs);
      if (pinching.length === 2) {
        const [h1, h2] = pinching;
        this.stretch(h1.pinchPoint, h2.pinchPoint, [h1.id, h2.id]);
        events.push({ type: 'pull' });
      } else if (pinching.length === 1 && !this.#pulled.has(pinching[0].pinchSince)) {
        // One hand is enough: the string runs from where it pinched to where it lets go.
        const [h] = pinching, from = { ...h.pinchPoint };
        this.#pulled = new Set([h.pinchSince]);
        this.stretch(from, from);
        this.pull.solo = { id: h.id, from };
        events.push({ type: 'pull' });
      }
    }

    if (!this.pull || this.pull.solo) { // the other hand can go on playing
      for (const h of hands) {
        if (!h.visible || !h.prev || h.pinching || h.quietFrom !== undefined) continue;
        for (const tip of TIPS)
          events.push(...this.sweep(`${h.id}:${tip}`, h.prev[tip], h.lm[tip], h.dt, t));
      }
    }
    return events;
  }

  stretch(a, b, ids = null) {
    const length = dist(a, b);
    this.pull = { a: { ...a }, b: { ...b }, length, note: noteForLength(length, this.scale), ids };
  }

  release(t) {
    const p = this.pull;
    this.pull = null;
    if (!p) return [];
    if (p.length < TUNING.minLength) return [{ type: 'too-short', length: p.length }];
    const [a, b] = p.a.x <= p.b.x ? [p.a, p.b] : [p.b, p.a];
    const string = { id: this.#nextId++, a, b, length: p.length, note: p.note, born: t, lastPluck: -Infinity };
    this.strings.push(string);
    const events = [{ type: 'string', string, number: this.strings.length }];
    if (this.strings.length > TUNING.maxStrings)
      events.push({ type: 'removed', strings: [this.strings.shift()] });
    return events;
  }

  onSlider(p) {
    const { x0, x1, y, reach } = SLIDER;
    return this.sliderShown && p.x > x0 - reach && p.x < x1 + reach && Math.abs(p.y - y) < reach;
  }

  slide(x) {
    const { x0, x1, lowest, highest } = SLIDER;
    const at = lowest + clamp((x - x0) / (x1 - x0), 0, 1) * (highest - lowest);
    this.slider = { at, held: true };
    // Past the middle between two stops by a little, so a shaky hand doesn't flip it.
    if (Math.abs(at - this.octave) < 0.6) return [];
    this.octave = Math.round(at);
    return [{ type: 'range', octave: this.octave }];
  }

  dropSlider() { this.slider = { at: this.octave, held: false }; }

  // The string as it sounds and reads with the slider where it is.
  sounding(string) {
    if (!this.octave) return string;
    return { ...string, note: shift(string.note, this.octave), pitch: string.pitch && string.pitch * 2 ** this.octave };
  }

  // Lowest and highest note that can be drawn now.
  get range() { return [this.scale[0], this.scale.at(-1)].map(n => shift(n, this.octave).name); }

  // The string end closest to p, if one is within radius.
  endNear(p, radius) {
    let best = null;
    for (const string of this.strings)
      for (const end of ['a', 'b']) {
        const d = dist(p, string[end]);
        if (d <= radius && !(best && best.d <= d)) best = { string, end, d };
      }
    return best && { string: best.string, end: best.end };
  }

  hold(string) {
    string.held = (string.held ?? 0) + 1;
    return { type: 'grab', string };
  }

  // Move one end of a string. Its pitch slides with the length, like turning a
  // tuning peg, and what is ringing bends with it. The string keeps its
  // identity, so it can be played meanwhile.
  moveEnd(string, end, p) {
    const fixed = string[end === 'a' ? 'b' : 'a'];
    let length = dist(fixed, p);
    if (length < TUNING.minLength) { // can't be squeezed away
      p = length < 1 ? string[end] : lerp(fixed, p, TUNING.minLength / length);
      length = dist(fixed, p);
    }
    string[end] = { ...p };
    string.length = length;
    string.pitch = freqForLength(length, this.scale);
    const events = [{ type: 'bend', string }];
    const note = noteForLength(length, this.scale), m = TUNING.noteMargin;
    // The name shown is the nearest note; jitter on a boundary must not flip it.
    if (note === string.note || noteForLength(length - m, this.scale) === string.note || noteForLength(length + m, this.scale) === string.note) return events;
    string.note = note;
    events.push({ type: 'retune', string });
    return events;
  }

  // The hand that held the end can't pluck the string as it opens.
  letGo(string, hand, t) {
    string.held = Math.max(0, (string.held ?? 1) - 1);
    string.mute = { hand, until: t + TUNING.newStringGraceMs };
    if (string.held) return [{ type: 'grab-end', string }];
    // Let go: the string settles into the nearest note of the scale.
    string.pitch = null;
    string.note = noteForLength(string.length, this.scale);
    return [{ type: 'grab-end', string }, { type: 'bend', string }];
  }

  // Place a ready-tuned string, as song presets do.
  add(a, b, note) {
    const string = { id: this.#nextId++, a, b, length: dist(a, b), note, label: note.name, born: -Infinity, lastPluck: -Infinity };
    this.strings.push(string);
    return string;
  }

  // A fingertip moved p0→p1 in dt ms: pluck every string it crossed, in order.
  // Each hand plays a string once per stroke; tracking jitter on a string stays silent.
  sweep(finger, p0, p1, dt, t) {
    const moved = dist(p0, p1);
    // With few frames a second, one step can be a whole stroke: let it be longer,
    // and don't take its averaged-out speed for a gentle touch.
    const slow = dt > 70;
    if (dt <= 0 || dt > 900 || moved > (slow ? 900 : 450)) return [];
    const speed = (moved / dt) * 1000;
    const hits = [], hand = finger.split(':')[0];
    for (const string of this.strings) {
      const key = `${finger}|${string.id}`;
      if (distToSegment(p0, string.a, string.b) > TUNING.rearmDistance) this.#armed.add(key);
      const at = crossing(p0, p1, string.a, string.b);
      if (at === null || !this.#armed.delete(key)) continue;
      if (string.mute && t < string.mute.until && hand === String(string.mute.hand)) continue;
      const side = (string.b.x - string.a.x) * (p1.y - p0.y) - (string.b.y - string.a.y) * (p1.x - p0.x);
      const direction = Math.sign(side) || 1;
      if (t - string.born < TUNING.newStringGraceMs) continue;
      // Each hand has its own stroke direction on each string. Crossing the
      // other way is the hand coming back, and stays silent for all its fingers,
      // unless it comes after a pause and as firmly as a stroke.
      const strokes = (string.strokes ??= new Map()), stroke = strokes.get(hand);
      if (TUNING.silentReturn && stroke && direction !== stroke.direction) {
        const isNew = t - stroke.t > TUNING.returnMs && speed >= stroke.speed * TUNING.returnFirmness;
        if (!isNew) continue;
      }
      if (speed < TUNING.minSpeed * (slow ? 0.5 : 1)) {
        // Too gentle to sound, but its way back must still be silent.
        if (stroke?.direction === direction) stroke.t = t;
        continue;
      }
      // One stroke, one note: the hand's other fingers following through are
      // silent. The same finger crossing again is a new stroke.
      if (stroke?.direction === direction && !stroke.fingers.has(finger) && t - stroke.sounded < TUNING.strokeMs) {
        stroke.fingers.add(finger);
        stroke.t = stroke.sounded = t;
        continue;
      }
      strokes.set(hand, { direction, t, speed, sounded: t, fingers: new Set([finger]) });
      if (t - string.lastPluck < TUNING.stringCooldownMs) continue;
      string.lastPluck = t;
      const point = lerp(string.a, string.b, at);
      hits.push({
        type: 'pluck', string, at, point, speed,
        velocity: Math.max(velocityForSpeed(speed), slow ? Math.min(0.55, dt / 200) : 0),
        direction,
        order: dist(p0, point) / (moved || 1),
      });
    }
    if (this.#armed.size > 2000) this.#armed.clear(); // stale ids; re-arms by itself
    return hits.sort((x, y) => x.order - y.order);
  }

  undo() { return this.strings.pop() ?? null; } // a held end lets go by itself on the next frame
  clear() { this.strings = []; this.locked = false; this.scale = NOTES; this.pull = null; this.#armed.clear(); this.#grabs.clear(); this.#tried.clear(); this.dropSlider(); }
}
