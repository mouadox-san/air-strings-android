// Karplus-Strong plucked string (1983): a burst of noise circulating in a delay
// line one period long, losing a little treble on every trip.

export function renderPluck(freq, velocity, at = 0.3, sampleRate = 48000) {
  // Blend of the two-point loop filter. High notes loop more often, so they
  // get a gentler filter or they'd die instantly.
  const s = Math.min(0.5, Math.max(0.1, 220 / freq));
  const seconds = Math.min(5, Math.max(1.6, 5.5 - Math.log2(freq / 65)));
  const loss = 10 ** (-3 / (freq * seconds));

  // Loop delay = whole samples + filter delay (s) + fractional allpass delay.
  const period = sampleRate / freq;
  let n = Math.floor(period - s);
  let frac = period - s - n;
  if (frac < 0.1) { n -= 1; frac += 1; }
  const c = (1 - frac) / (1 + frac);

  // Excitation: noise, darker when soft, with a notch set by where it's plucked.
  const line = new Float32Array(n);
  const cutoff = Math.min(sampleRate * 0.4, freq * 2 + 700 + velocity ** 2 * 11000);
  const k = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  let lp = 0;
  for (let i = 0; i < n * 2; i++) { // second pass settles the filter
    lp += k * (Math.random() * 2 - 1 - lp);
    line[i % n] = lp;
  }
  const notch = Math.max(1, Math.round(n * Math.min(0.5, Math.max(0.08, Math.min(at, 1 - at)))));
  const burst = line.map((v, i) => v - line[(i - notch + n) % n]);
  let mean = 0;
  for (const v of burst) mean += v / n;
  let energy = 0;
  for (let i = 0; i < n; i++) { burst[i] -= mean; energy += burst[i] ** 2; }
  const gain = 0.25 / Math.sqrt(energy / n || 1);
  for (let i = 0; i < n; i++) line[i] = burst[i] * gain;

  const out = new Float32Array(Math.ceil(seconds * sampleRate));
  let pos = 0, last = 0, apIn = 0, apOut = 0;
  for (let i = 0; i < out.length; i++) {
    const x = line[pos];
    out[i] = x;
    const filtered = loss * ((1 - s) * x + s * last);
    last = x;
    apOut = c * filtered + apIn - c * apOut;
    apIn = filtered;
    line[pos] = apOut;
    if (++pos === n) pos = 0;
  }
  const attack = Math.round(sampleRate * 0.0015);
  for (let i = 0; i < attack; i++) out[i] *= i / attack;
  const tail = Math.round(sampleRate * 0.05);
  for (let i = 0; i < tail; i++) out[out.length - 1 - i] *= i / tail;
  return out;
}

// Recorded piano: the Salamander Grand Piano (Alexander Holm, CC BY 3.0), one
// note every minor third. Other pitches are a nearby recording sped up or slowed.
const PIANO_URL = new URL('../vendor/piano/', import.meta.url).href;
const PIANO_NOTES = [];
for (let midi = 21; midi <= 105; midi += 3) // A0 to A7
  PIANO_NOTES.push({ file: `${['C', 0, 0, 'Ds', 0, 0, 'Fs', 0, 0, 'A'][midi % 12]}${Math.floor(midi / 12) - 1}.mp3`, freq: 440 * 2 ** ((midi - 69) / 12) });

// The closest recording to a pitch, and how much to speed it up to match.
export function pianoSample(freq) {
  const note = PIANO_NOTES.reduce((best, n) => (Math.abs(Math.log(freq / n.freq)) < Math.abs(Math.log(freq / best.freq)) ? n : best));
  return { ...note, rate: freq / note.freq };
}

const MAX_RINGING = 8; // strings sounding at once

export class Synth {
  sound = 'piano'; // or 'string'
  pianoReady = false;
  #piano = new Map(); // file -> { buffer, onset }
  #voices = new Map();
  #strings = new Map();

  // Fetches the recordings. Until this finishes (or if it fails), plucks use
  // the synthesized string.
  async loadPiano() {
    await Promise.all(PIANO_NOTES.map(async ({ file }) => {
      const response = await fetch(PIANO_URL + file);
      if (!response.ok) throw new Error(`${file}: ${response.status}`);
      const buffer = await this.ctx.decodeAudioData(await response.arrayBuffer());
      // Skip the silence before the hammer strikes, so notes answer at once.
      const data = buffer.getChannelData(0);
      let i = 0;
      while (i < data.length && Math.abs(data[i]) < 0.004) i++;
      this.#piano.set(file, { buffer, onset: Math.max(0, i / buffer.sampleRate - 0.002) });
    }));
    this.pianoReady = true;
  }

  async start() {
    if (!this.ctx) {
      // On an iPhone, sound even when the ring switch is on silent, as music apps do.
      if (navigator.audioSession) navigator.audioSession.type = 'playback';
      const ctx = (this.ctx = new AudioContext({ latencyHint: 'balanced' /* a little more buffer: a busy phone crackles without it */ }));
      this.master = new GainNode(ctx, { gain: 0.8 });
      const limiter = new DynamicsCompressorNode(ctx, { threshold: -12, ratio: 8, attack: 0.003, release: 0.2 });
      this.master.connect(limiter).connect(ctx.destination);
      const reverb = new ConvolverNode(ctx, { buffer: this.#room(1.6) });
      this.send = new GainNode(ctx, { gain: 0.35 });
      this.send.connect(reverb).connect(this.master);
    }
    await this.ctx.resume();
  }

  pluck({ string, velocity, at, point }, width) {
    const { ctx } = this;
    if (!ctx) return;
    const now = ctx.currentTime;
    // Same string again: damp what's still ringing.
    this.#end(this.#voices.get(string.id), now);

    // A chord string holds several notes, strummed low to high. A string
    // being retuned sounds wherever its length has it right now.
    const freqs = string.pitch ? [string.pitch] : string.note.freqs ?? [string.note.freq];
    const piano = this.sound === 'piano' && this.pianoReady;
    const amp = new GainNode(ctx, { gain: ((piano ? 1.9 : 1) * (0.18 + 0.82 * velocity)) / Math.sqrt(freqs.length) });
    const pan = new StereoPannerNode(ctx, { pan: (point.x / width - 0.5) * 1.2 });
    // A soft touch on a piano is also a duller one.
    const tone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: piano ? 700 + velocity ** 1.5 * 15000 : 20000, Q: 0.3 });
    amp.connect(tone).connect(pan);
    pan.connect(this.master);
    pan.connect(this.send);
    const voice = { amp, freq: freqs[0], sources: [] };
    this.#voices.delete(string.id); // re-insert, so the map stays oldest first
    this.#voices.set(string.id, voice);
    if (this.#voices.size > MAX_RINGING) {
      const [id, oldest] = this.#voices.entries().next().value;
      this.#end(oldest, now);
      this.#voices.delete(id);
    }
    freqs.forEach((freq, i) => {
      let src, onset = 0;
      if (piano) {
        const sample = pianoSample(freq), recording = this.#piano.get(sample.file);
        src = new AudioBufferSourceNode(ctx, { buffer: recording.buffer, playbackRate: sample.rate });
        onset = recording.onset;
      } else {
        const buffer = this.#string(freq, velocity, at);
        src = new AudioBufferSourceNode(ctx, { buffer });
      }
      voice.sources.push({ src, rate: src.playbackRate.value });
      src.connect(amp);
      src.start(now + i * 0.022, onset);
      if (i === freqs.length - 1) src.onended = () => {
        pan.disconnect();
        if (this.#voices.get(string.id) === voice) this.#voices.delete(string.id);
      };
    });
  }

  // Working out a plucked string takes long enough to be heard as a hiccup, so
  // each note is kept, at a few strengths and plucking places.
  #string(freq, velocity, at) {
    const v = Math.max(1, Math.round(velocity * 4)) / 4, a = Math.max(1, Math.round(Math.min(at, 1 - at) * 6)) / 6;
    const key = `${freq.toFixed(1)} ${v} ${a}`, { sampleRate } = this.ctx;
    let buffer = this.#strings.get(key);
    if (!buffer) {
      const data = renderPluck(freq, v, a, sampleRate);
      buffer = new AudioBuffer({ length: data.length, sampleRate });
      buffer.copyToChannel(data, 0);
      this.#strings.set(key, buffer);
      if (this.#strings.size > 60) this.#strings.delete(this.#strings.keys().next().value);
    }
    return buffer;
  }

  // Fade a voice out and really stop it: a silent recording still costs as much
  // as a sounding one for as long as it runs.
  #end(voice, now) {
    if (!voice) return;
    voice.amp.gain.setTargetAtTime(0, now, 0.04);
    for (const { src } of voice.sources) src.stop(now + 0.3);
  }

  // The string's length changed while it rings: slide the sound to the new pitch.
  bend(string) {
    const voice = this.#voices.get(string.id);
    if (!voice || string.note.freqs) return;
    const ratio = (string.pitch ?? string.note.freq) / voice.freq;
    for (const { src, rate } of voice.sources) src.playbackRate.setTargetAtTime(rate * ratio, this.ctx.currentTime, 0.03);
  }

  #room(seconds) {
    const { sampleRate } = this.ctx;
    const buffer = new AudioBuffer({ numberOfChannels: 2, length: seconds * sampleRate, sampleRate });
    for (let ch = 0; ch < 2; ch++) {
      const d = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < d.length; i++) {
        const u = i / d.length;
        lp += (0.6 - 0.5 * u) * (Math.random() * 2 - 1 - lp); // darkens as it fades
        d[i] = lp * (1 - u) ** 4;
      }
    }
    return buffer;
  }
}
