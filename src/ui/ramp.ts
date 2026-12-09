/** Shared sequential score ramp (one hue; validated against the paper surface: monotone L, ≥2:1 at the dark end). */
import { h } from './dom';

export const RAMP = ['#2a6b98', '#3389bd', '#45a8db', '#7bd3fb', '#c8efff'];
export const RAMP_EDGES = [50, 65, 80, 90]; // bins: <50, 50–65, 65–80, 80–90, ≥90
export const RAMP_LABELS = ['< 50', '50–65', '65–80', '80–90', '≥ 90'];

export function rampColor(x: number): string {
  let i = 0;
  while (i < RAMP_EDGES.length && x >= RAMP_EDGES[i]) i++;
  return RAMP[i];
}

/** Text colour that stays legible on a ramp cell. */
export function rampInk(x: number): string {
  return x >= RAMP_EDGES[1] ? '#0b2540' : '#e7f0fa';
}

export function rampLegend(): HTMLElement {
  return h('span', { class: 'hi-ramp' }, ...RAMP.map((c, i) => h('span', {}, h('i', { style: `background:${c}` }), RAMP_LABELS[i])));
}
