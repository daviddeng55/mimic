/**
 * The 60-second demo's caption strip: a numbered chapter, one sentence about what is on screen,
 * a time rule that fills over the minute, and an end card. The coach sheet drives it.
 */
import { h } from './dom';

export const TOUR_SEC = 60;

export interface TourAction {
  label: string;
  primary?: boolean;
  on: () => void;
}

export class TourBar {
  readonly el: HTMLElement;
  private readonly no = h('span', { class: 'mono co-tour-no' }, '');
  private readonly title = h('b', { class: 'co-tour-title' }, '');
  private readonly text = h('p', { class: 'co-tour-text' }, '');
  private readonly fill = h('i', {});
  private readonly clock = h('span', { class: 'mono co-tour-clock' }, '0:00');
  private readonly actions = h('div', { class: 'row co-tour-actions', hidden: true });

  constructor(onStop: () => void) {
    const stop = h('button', { class: 'linkish co-tour-stop', 'aria-label': 'Stop the demo' }, 'Stop demo ✕');
    stop.addEventListener('click', onStop);
    this.el = h(
      'div',
      { class: 'co-tour', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'co-tour-head' }, h('span', { class: 'label' }, '60-SECOND DEMO'), this.no, h('span', { style: 'flex:1' }), this.clock, stop),
      h('div', { class: 'co-tour-body' }, this.title, this.text),
      this.actions,
      h('div', { class: 'co-tour-rule' }, this.fill),
    );
  }

  show(chapter: string, title: string, text: string): void {
    this.no.textContent = chapter;
    this.title.textContent = title;
    this.text.textContent = text;
    this.el.classList.remove('flash');
    void this.el.offsetWidth; // restart the highlight
    this.el.classList.add('flash');
  }

  /** elapsed seconds of the minute */
  tick(sec: number): void {
    const s = Math.max(0, Math.min(TOUR_SEC, sec));
    this.fill.style.width = `${(s / TOUR_SEC) * 100}%`;
    this.clock.textContent = `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  }

  end(title: string, text: string, actions: TourAction[]): void {
    this.show('END', title, text);
    this.el.classList.add('done');
    this.actions.replaceChildren(
      ...actions.map((a) => {
        const b = h('button', { class: `btn ${a.primary ? 'primary' : ''}` }, a.label);
        b.addEventListener('click', a.on);
        return b;
      }),
    );
    this.actions.hidden = false;
    (this.actions.querySelector('.btn.primary') as HTMLElement | null)?.focus();
  }
}
