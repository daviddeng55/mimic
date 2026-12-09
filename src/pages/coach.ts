import { h } from '../ui/dom';

export function mount(root: HTMLElement): void {
  root.append(h('p', { class: 'lede' }, 'Coming in the next milestone.'));
}
