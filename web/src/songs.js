// Song presets: strings placed and tuned for you, instead of drawn by hand.
// To correct a chord or note, edit the lists in RUNAWAY below.
import { WIDTH } from './instrument.js';

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// 'C#5' or 'Eb3' -> frequency in Hz
export function tone(name) {
  const [, letter, accidental, octave] = name.match(/^([A-G])([#b]?)(\d)$/);
  const midi = 12 * (+octave + 1) + SEMITONES[letter] + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0);
  return 440 * 2 ** ((midi - 69) / 12);
}

const pretty = name => name.replace('#', '♯').replace('b', '♭');
// Where a pitch sits in the instrument's range (C2 to G6), for colour and thickness.
const position = freq => Math.min(23, Math.max(0, (23 * Math.log2(freq / 65.41)) / 4.585));

function note(name, label = pretty(name)) {
  const freq = tone(name);
  return { name: label, freq, index: position(freq) };
}

function chord(label, names) {
  const freqs = names.map(tone);
  return { name: label, freq: freqs[0], freqs, index: position(freqs[1]) };
}

export const RUNAWAY = {
  title: 'Runaway',
  key: 'E major',
  // E, G♯m, C♯m, A (I, iii, vi, IV in E major), about 87 beats a minute.
  // Only the opening three bars, enough for a short clip. (The fourth bar is
  // chord('A', ['C#3', 'E3', 'A3']) with the motif ending A4 A4 G#4.)
  // Left side, stacked top to bottom in the order the song plays them:
  // one flick strums the whole chord.
  chords: [
    chord('E', ['E3', 'G#3', 'B3']),
    chord('G♯m', ['D#3', 'G#3', 'B3']), // second inversion, D♯ at the bottom
    chord('C♯m', ['C#3', 'E3', 'G#3']),
  ],
  // Play-along: one chord per bar, then the motif on that bar's string. The
  // motif hits the high note three times and drops an octave on the fourth,
  // so the fourth hit on the same string sounds an octave lower.
  guide: [
    { chord: 'E', string: 'E5', notes: ['E5', 'E5', 'E5', 'E4'] },
    { chord: 'G♯m', string: 'D#5', notes: ['D#5', 'D#5', 'D#5', 'D#4'] },
    { chord: 'C♯m', string: 'C#5', notes: ['C#5', 'C#5', 'C#5', 'C#4'] },
  ].flatMap(bar => [
    { label: bar.chord },
    ...bar.notes.map(n => ({ label: pretty(bar.string), note: n === bar.string ? null : note(n, pretty(bar.string)) })),
  ]),
  // Right side, each level with its chord: the notes of the piano riff.
  melody: ['E5', 'D#5', 'C#5'].map(n => note(n)),
  // Strings you draw yourself snap to the song's scale.
  scale: ['E2', 'F#2', 'G#2', 'A2', 'B2', 'C#3', 'D#3', 'E3', 'F#3', 'G#3', 'A3', 'B3', 'C#4', 'D#4', 'E4',
    'F#4', 'G#4', 'A4', 'B4', 'C#5', 'D#5', 'E5'].map(n => note(n)),
};

// Every string lies flat, so you play them all by flicking up or down.
// Chords are stacked on the left and melody notes on the right, each row one
// bar of the song: its chord, then its note. The middle stays clear for your face.
export function layout(song, height) {
  const stack = (notes, side) => notes.map((n, i) => {
    const k = i / (notes.length - 1), y = height * (0.2 + 0.52 * k), length = WIDTH * (0.2 + 0.08 * k); // lower is longer
    const x = side === 'left' ? WIDTH * 0.04 : WIDTH * 0.96 - length;
    return { a: { x, y }, b: { x: x + length, y: y + (side === 'left' ? 8 : -8) }, note: n };
  });
  return [...stack(song.chords, 'left'), ...stack(song.melody, 'right')];
}
