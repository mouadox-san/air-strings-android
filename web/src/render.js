// Light on a dim camera picture. Nothing here is permanent: every mark is
// additive light that fades within a second or two, so the player stays visible.
import { WIDTH, NOTES, SLIDER } from './instrument.js';

const FONT = 'Fraunces, Georgia, serif';
const TIPS = [4, 8, 12, 16, 20];
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
const rand = Math.random;

// A look is a palette (low notes first), a way to draw hands, and how sparks fly.
export const LOOKS = [
  { name: 'Aurora', shade: 'rgba(6,8,26,.52)', hands: 'comets', rings: true, gravity: 0,
    palette: [[255, 140, 70], [255, 90, 160], [170, 120, 255], [90, 210, 255], [170, 255, 230]] },
  { name: 'Ember', shade: 'rgba(18,8,2,.6)', hands: 'constellation', rings: false, gravity: 620,
    palette: [[255, 84, 36], [255, 160, 50], [255, 226, 150]] },
  { name: 'Silver', shade: 'rgba(0,0,0,.5)', hands: 'comets', rings: true, gravity: 0, grey: true,
    palette: [[235, 240, 255], [255, 255, 255]] },
];

function blend(palette, u) {
  const x = Math.min(0.9999, Math.max(0, u)) * (palette.length - 1), i = Math.floor(x), k = x - i;
  return palette[i].map((v, c) => Math.round(v + (palette[i + 1][c] - v) * k)).join(',');
}

export class Renderer {
  height = 720;
  showCamera = true;
  debug = false;
  fps = 0;
  timing = ''; // where the tracking time goes, for the info lines
  cpu = '';
  look = LOOKS[0];
  next = null; // label of the string a song guide wants played next
  #trails = [];       // fingertip light: short segments that fade in half a second
  #tips = new Map();  // fingertip -> last position
  #waves = new Map(); // string id -> recent plucks
  #sparks = [];
  #rings = [];
  #marks = [];        // notes played, drawn as a small score
  #caption = null;
  #last = 0;

  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  resize(aspect) {
    this.height = Math.round(WIDTH / aspect);
    const box = this.canvas.parentElement; // the screen minus the button column
    const fit = Math.min(box.clientWidth, box.clientHeight * aspect);
    this.canvas.style.width = `${fit}px`;
    this.canvas.style.height = `${fit / aspect}px`;
    this.video = this.canvas.parentElement.querySelector('video');
    if (this.video) Object.assign(this.video.style, { width: `${fit}px`, height: `${fit / aspect}px` });
    // Coarser over the camera, where the phone is busy with the hands.
    this.scale = Math.min(this.video ? 0.8 : 1.25, Math.max(0.8, (fit * devicePixelRatio) / WIDTH));
    this.canvas.width = Math.round(WIDTH * this.scale);
    this.canvas.height = Math.round(this.height * this.scale);
  }

  // What is on screen, camera included, as a PNG data URL.
  picture(video) {
    const { width, height } = this.canvas, copy = Object.assign(document.createElement('canvas'), { width, height }), ctx = copy.getContext('2d');
    if (video && this.showCamera) {
      ctx.save();
      if (this.look.grey) ctx.filter = 'grayscale(1)';
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, width, height);
      ctx.restore();
    }
    ctx.drawImage(this.canvas, 0, 0);
    return copy.toDataURL('image/png');
  }

  say(text) { this.#caption = { text, t: performance.now() }; }

  nextLook() {
    this.look = LOOKS[(LOOKS.indexOf(this.look) + 1) % LOOKS.length];
    this.say(this.look.name);
  }

  clear() { this.#trails = []; this.#sparks = []; this.#rings = []; this.#marks = []; }

  color(note) { return blend(this.look.palette, note.index / (NOTES.length - 1)); }

  // The pluck shapes the light: pitch sets colour and ring size, speed the
  // brightness, and sparks fly the way the finger was moving.
  pluck({ string, at, point, velocity, direction }, t) {
    const waves = (this.#waves.get(string.id) ?? []).slice(-2);
    waves.push({ t, at, amp: (6 + 26 * velocity) * direction });
    this.#waves.set(string.id, waves);

    const { note } = string, color = this.color(note);
    const low = 1 - note.index / (NOTES.length - 1);
    this.#rings.push({ ...point, t, color, velocity, r: 40 + 110 * low + 60 * velocity });
    if (this.#rings.length > 24) this.#rings.shift();

    const dx = (-(string.b.y - string.a.y) / string.length) * direction;
    const dy = ((string.b.x - string.a.x) / string.length) * direction;
    const aim = Math.atan2(dy, dx), count = 8 + Math.round(30 * velocity);
    for (let i = 0; i < count; i++) {
      const angle = aim + (rand() - 0.5) * 2.4, speed = (80 + rand() * 480) * (0.35 + velocity);
      this.#sparks.push({
        x: point.x + (rand() - 0.5) * 20, y: point.y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        life: 0.3 + rand() * 0.7, age: 0, color: rand() < 0.35 ? '255,255,255' : color,
      });
    }
    if (this.#sparks.length > 500) this.#sparks.splice(0, this.#sparks.length - 500);
    this.#marks.push({ t, index: note.index, color, velocity });
    if (this.#marks.length > 120) this.#marks.shift();
  }

  draw({ video, hands, instrument, cursor, t }) {
    const { ctx, height, look } = this;
    const dt = Math.min(0.05, (t - this.#last) / 1000);
    this.#last = t;
    if (video) {
      const show = this.showCamera ? 'visible' : 'hidden', filter = look.grey ? 'grayscale(1)' : 'none';
      if (video.style.visibility !== show) video.style.visibility = show;
      if (video.style.filter !== filter) video.style.filter = filter;
    }
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    if (video && this.showCamera) {
      ctx.clearRect(0, 0, WIDTH, height); // the camera shows through from behind
      ctx.fillStyle = look.shade; // dimmed so the light reads in a bright room
    } else ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, WIDTH, height);

    ctx.globalCompositeOperation = 'lighter';
    this.#hands(hands, cursor, instrument.pull, dt, t);
    const live = new Set(instrument.strings.map(s => s.id));
    for (const id of this.#waves.keys()) if (!live.has(id)) this.#waves.delete(id);
    for (const s of instrument.strings) this.#string(instrument.sounding(s), t);
    if (instrument.sliderShown) this.#slider(instrument);
    this.#drawRings(t);
    this.#drawSparks(dt);
    this.#score(t);
    if (instrument.pull) this.#pull(instrument.sounding(instrument.pull));
    ctx.globalCompositeOperation = 'source-over';
    this.#words(t);
    if (this.debug) this.#debug(hands);
  }

  #light(x, y, r, color, alpha) {
    const { ctx } = this;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${color},${alpha})`);
    g.addColorStop(1, `rgba(${color},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  }

  #glow(path, color, strength, core) {
    const { ctx } = this;
    for (const [width, alpha] of [[26, 0.06], [12, 0.15], [5, 0.45]]) {
      ctx.strokeStyle = `rgba(${color},${Math.min(1, alpha * strength)})`;
      ctx.lineWidth = width + core;
      ctx.stroke(path);
    }
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = core;
    ctx.stroke(path);
  }

  #hands(hands, cursor, pull, dt, t) {
    const { ctx, look } = this;
    const fingerColor = i => (look.hands === 'comets' ? blend(look.palette, i / 4) : blend(look.palette, 0.6));
    const tips = new Map();
    for (const h of hands) {
      if (!h.visible) continue;
      if (look.hands === 'constellation') {
        ctx.strokeStyle = `rgba(${fingerColor(0)},.5)`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (const [a, b] of BONES) { ctx.moveTo(h.lm[a].x, h.lm[a].y); ctx.lineTo(h.lm[b].x, h.lm[b].y); }
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,.8)';
        ctx.beginPath();
        for (const p of h.lm) { ctx.moveTo(p.x + 2, p.y); ctx.arc(p.x, p.y, 2, 0, 7); }
        ctx.fill();
      }
      TIPS.forEach((tip, i) => tips.set(`${h.id}:${tip}`, { p: h.lm[tip], color: fingerColor(i) }));
      if (h.pinching) {
        const p = h.pinchPoint, color = pull ? this.color(pull.note) : '255,255,255';
        this.#light(p.x, p.y, 30, color, 0.7);
        ctx.strokeStyle = `rgba(${color},.9)`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 13, 0, 7);
        ctx.stroke();
      }
    }
    if (cursor) tips.set('mouse', { p: cursor, color: blend(look.palette, 0.5) });

    for (const key of this.#tips.keys()) if (!tips.has(key)) this.#tips.delete(key);
    for (const [key, { p, color }] of tips) {
      const last = this.#tips.get(key);
      this.#tips.set(key, p);
      const d = last ? Math.hypot(p.x - last.x, p.y - last.y) : 0;
      if (d > 2 && d < 450) {
        this.#trails.push({ a: last, b: p, t, color, alpha: Math.min(0.9, 0.2 + d * 0.02), width: Math.min(8, 1.5 + d * 0.12) });
      }
      this.#light(p.x, p.y, 14, color, 0.55);
      this.#light(p.x, p.y, 4, '255,255,255', 0.95);
    }
    this.#trails = this.#trails.filter(s => t - s.t < 500).slice(-600);
    for (const s of this.#trails) {
      ctx.strokeStyle = `rgba(${s.color},${s.alpha * (1 - (t - s.t) / 500) ** 1.5})`;
      ctx.lineWidth = s.width;
      ctx.beginPath();
      ctx.moveTo(s.a.x, s.a.y);
      ctx.lineTo(s.b.x, s.b.y);
      ctx.stroke();
    }
  }

  #string(s, t) {
    const { ctx } = this;
    const color = this.color(s.note);
    const nx = -(s.b.y - s.a.y) / s.length, ny = (s.b.x - s.a.x) / s.length;
    const waves = (this.#waves.get(s.id) ?? []).filter(w => t - w.t < 2600);
    this.#waves.set(s.id, waves);
    const energy = Math.min(1, waves.reduce((e, w) => e + (Math.abs(w.amp) / 32) * Math.exp(-(t - w.t) / 600), 0));

    // Sum of the first five harmonics, weighted by where it was plucked.
    const shape = (lag, boost) => {
      const path = new Path2D();
      const steps = waves.length ? 40 : 1;
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        let d = 0;
        for (const w of waves) {
          const age = (t - w.t) / 1000 + lag;
          for (let n = 1; n <= 5; n++)
            d += w.amp * boost * ((1.6 * Math.sin(n * Math.PI * w.at)) / n ** 1.5) * Math.sin(n * Math.PI * u)
              * Math.cos(2 * Math.PI * 8.3 * n * age) * Math.exp(-age * (1.5 + n));
        }
        path.lineTo(s.a.x + (s.b.x - s.a.x) * u + nx * d, s.a.y + (s.b.y - s.a.y) * u + ny * d);
      }
      return path;
    };
    if (energy > 0.02) {
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(${color},${0.6 * energy})`;
      for (let g = 1; g <= 4; g++) ctx.stroke(shape(g * 0.021, 1.25));
    }
    // Lower strings are heavier; all of them breathe slightly at rest.
    const core = 1.5 + 2.5 * (1 - s.note.index / (NOTES.length - 1));
    this.#glow(shape(0, 1), color, 0.85 + 0.12 * Math.sin(t / 900 + s.id) + 1.4 * energy, core);
    for (const p of [s.a, s.b]) {
      this.#light(p.x, p.y, 12, color, 0.8);
      this.#light(p.x, p.y, 4, '255,255,255', 1);
    }
    if (s.held) this.#name(s.note.name, (s.a.x + s.b.x) / 2, (s.a.y + s.b.y) / 2 - 22); // being retuned
    else { // a small label at the left (or top) end says what the string plays
      const flat = Math.abs(s.b.x - s.a.x) > Math.abs(s.b.y - s.a.y), isNext = s.label && s.label === this.next;
      const [p, q] = (flat ? s.a.x < s.b.x : s.a.y < s.b.y) ? [s.a, s.b] : [s.b, s.a];
      const k = Math.min(1, 26 / s.length); // just inside the end, following the slope
      this.#name(s.note.name, p.x + (q.x - p.x) * k + (flat ? 0 : isNext ? 44 : 30), p.y + (q.y - p.y) * k - (flat ? (isNext ? 24 : 12) : 0),
        isNext ? 32 : 24, isNext ? 600 : 400, this.next && !isNext ? 0.7 : 1);
      if (isNext) { // the string to play next pulses
        const pulse = 0.5 + 0.5 * Math.sin(t / 160);
        ctx.strokeStyle = `rgba(${color},${0.25 + 0.3 * pulse})`;
        ctx.lineWidth = 18 + 14 * pulse;
        ctx.beginPath();
        ctx.moveTo(s.a.x, s.a.y);
        ctx.lineTo(s.b.x, s.b.y);
        ctx.stroke();
      }
    }
  }

  #pull({ a, b, note }) {
    const { ctx } = this;
    const path = new Path2D();
    path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
    this.#glow(path, this.color(note), 1, 1.5);
    this.#name(note.name, (a.x + b.x) / 2, (a.y + b.y) / 2 - 22);
  }

  // Range slider: three stops, an octave apart, with the notes you get.
  #slider({ slider, range }) {
    const { ctx } = this, { x0, x1, y, lowest, highest } = SLIDER;
    const color = blend(this.look.palette, 0.5), strength = slider.held ? 1 : 0.55;
    const xOf = at => x0 + ((at - lowest) / (highest - lowest)) * (x1 - x0), x = xOf(slider.at);
    ctx.strokeStyle = `rgba(${color},${strength})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    for (let stop = lowest; stop <= highest; stop++) { ctx.moveTo(xOf(stop), y - 6); ctx.lineTo(xOf(stop), y + 6); }
    ctx.stroke();
    this.#light(x, y, slider.held ? 36 : 24, color, 0.9);
    this.#light(x, y, 9, '255,255,255', 1);
    this.#name('Low', x0 - 40, y + 8, 24);
    this.#name('High', x1 + 44, y + 8, 24);
    this.#name(range.join(' to '), (x0 + x1) / 2, y + 42, 24);
  }

  #name(text, x, y, size = 34, weight = 300, alpha = 1) {
    const { ctx } = this;
    const mode = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'source-over';
    ctx.font = `italic ${weight} ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.lineWidth = size > 24 ? 5 : 3;
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.fillText(text, x, y);
    ctx.textAlign = 'left';
    ctx.globalCompositeOperation = mode;
  }

  #drawRings(t) {
    const { ctx } = this;
    this.#rings = this.#rings.filter(r => t - r.t < 800);
    for (const r of this.#rings) {
      const k = (t - r.t) / 800, fade = (1 - k) ** 2;
      this.#light(r.x, r.y, 50 + 70 * r.velocity, r.color, 0.4 * r.velocity * Math.max(0, 1 - k * 2.5));
      if (!this.look.rings) continue;
      ctx.strokeStyle = `rgba(${r.color},${(0.25 + 0.5 * r.velocity) * fade})`;
      ctx.lineWidth = 1 + 2.5 * fade;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r * (1 - (1 - k) ** 3), 0, 7);
      ctx.stroke();
    }
  }

  #drawSparks(dt) {
    const { ctx } = this;
    ctx.lineWidth = 2;
    this.#sparks = this.#sparks.filter(p => (p.age += dt) < p.life);
    for (const p of this.#sparks) {
      p.vy += this.look.gravity * dt;
      p.vx *= 1 - 1.8 * dt;
      p.vy *= 1 - 1.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      ctx.strokeStyle = `rgba(${p.color},${1 - p.age / p.life})`;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.02, p.y - p.vy * 0.02);
      ctx.stroke();
    }
  }

  // The notes just played, drifting left from the bottom right corner:
  // higher on the screen is higher in pitch.
  #score(t) {
    this.#marks = this.#marks.filter(m => t - m.t < 8000);
    for (const m of this.#marks) {
      const age = (t - m.t) / 1000;
      this.#light(WIDTH - 30 - age * 55, this.height - 22 - m.index * 2.6, 4 + 7 * m.velocity, m.color, 1 - age / 8);
    }
  }

  #words(t) {
    const { ctx } = this;
    const age = this.#caption ? (t - this.#caption.t) / 2600 : 1;
    if (age >= 1) return;
    ctx.font = `italic 300 34px ${FONT}`;
    ctx.fillStyle = `rgba(255,255,255,${Math.min(1, 3 * (1 - age))})`;
    ctx.fillText(this.#caption.text, 32, 52);
  }

  #debug(hands) {
    const { ctx } = this;
    ctx.strokeStyle = 'rgba(255,255,255,.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const h of hands) if (h.visible) for (const [a, b] of BONES) { ctx.moveTo(h.lm[a].x, h.lm[a].y); ctx.lineTo(h.lm[b].x, h.lm[b].y); }
    ctx.stroke();
    ctx.font = '22px monospace';
    ctx.fillStyle = '#fff';
    const gaps = hands.filter(h => h.visible).map(h => `${h.gaps.index.toFixed(2)}/${h.gaps.middle.toFixed(2)}`).join('  ');
    ctx.fillText(`${this.fps} fps   ${this.timing}`, 32, 126);
    ctx.fillText(this.cpu, 32, 156);
    ctx.fillText(`pinch gap ${gaps || 'no hands'}`, 32, 96);
  }
}
