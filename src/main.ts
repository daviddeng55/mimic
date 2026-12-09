import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-sans-condensed/400.css';
import '@fontsource/ibm-plex-sans-condensed/500.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import './styles.css';
import { activePack } from './packs';
import { h } from './ui/dom';

export type Cleanup = () => void;
export type PageMount = (root: HTMLElement) => Cleanup | void | Promise<Cleanup | void>;

interface Route {
  path: string;
  no: string;
  title: string;
  load: () => Promise<{ mount: PageMount }>;
  /** full-screen page without the drawing sheet (phone camera) */
  bare?: boolean;
}

const ROUTES: Route[] = [
  { path: '', no: '01', title: 'Index', load: () => import('./pages/home') },
  { path: 'extract', no: '02', title: 'Extract', load: () => import('./pages/extract') },
  { path: 'edit', no: '03', title: 'Edit', load: () => import('./pages/edit') },
  { path: 'coach', no: '04', title: 'Coach', load: () => import('./pages/coach') },
  { path: 'history', no: '05', title: 'Rep log', load: () => import('./pages/history') },
  { path: 'instructor', no: '06', title: 'Instructor', load: () => import('./pages/instructor') },
];
const SHEETS = String(ROUTES.length).padStart(2, '0');
const BARE: Route[] = [{ path: 'phone', no: '—', title: 'Phone camera', load: () => import('./pages/phone'), bare: true }];

const markSvg = `<svg class="brand-mark" viewBox="0 0 26 26" aria-hidden="true"><rect x="0.5" y="0.5" width="25" height="25" fill="none" stroke="currentColor" stroke-opacity=".5"/><path d="M5 20V6l8 8 8-8v14" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="13" cy="14" r="1.6" fill="#5fd0ff"/></svg>`;

const app = document.getElementById('app')!;
const bareRoot = h('main', { class: 'bare-page', hidden: true });
const tabs = ROUTES.map((r) =>
  h('a', { class: 'tab', href: `#/${r.path}`, 'data-path': r.path }, h('span', { class: 'no' }, r.no), r.title),
);
const packLabel = h('span', {}, '—');
const page = h('main', { class: 'page', id: 'page' });
const tbSheet = h('span', { class: 'tb-v' }, `01 / ${SHEETS}`);
const tbSkill = h('span', { class: 'tb-v' }, '—');

const sheetEl = h(
    'div',
    { class: 'sheet' },
    h(
      'div',
      { class: 'sheet-border' },
      h('div', { class: 'zones', 'aria-hidden': 'true' }, ...'ABCDEFGH'.split('').map((z) => h('span', {}, z))),
      h(
        'header',
        { class: 'topbar' },
        h('a', { class: 'brand', href: '#/', html: `${markSvg}<span class="brand-name">MIMIC</span>` }),
        h('nav', { class: 'tabs', 'aria-label': 'Sheets' }, ...tabs),
        h('div', { class: 'top-meta' }, h('span', {}, 'ACTIVE PACK ', packLabel), h('span', { title: 'Nothing leaves this browser' }, '● LOCAL ONLY')),
      ),
      page,
      h(
        'footer',
        { class: 'footer' },
        h('div', { class: 'footer-note' }, 'All processing runs on this device · MediaPipe Hands · DTW matching'),
        h(
          'div',
          { class: 'title-block' },
          h('div', {}, h('span', { class: 'tb-k' }, 'Project'), h('span', { class: 'tb-v' }, 'MIMIC')),
          h('div', {}, h('span', { class: 'tb-k' }, 'Sheet'), tbSheet),
          h('div', {}, h('span', { class: 'tb-k' }, 'Skill'), tbSkill),
          h('div', {}, h('span', { class: 'tb-k' }, 'Scale'), h('span', { class: 'tb-v' }, '1 PU = 1 PALM')),
          h('div', {}, h('span', { class: 'tb-k' }, 'Rev'), h('span', { class: 'tb-v' }, 'v0.2')),
        ),
      ),
    ),
  );
app.append(sheetEl, bareRoot);

async function refreshPackLabel(): Promise<void> {
  const p = await activePack();
  packLabel.textContent = p.name.toUpperCase();
  tbSkill.textContent = p.name.replace(/\s*\(.*\)$/, '').toUpperCase();
}
window.addEventListener('mimic:active-pack', () => void refreshPackLabel());

let cleanup: Cleanup | void = undefined;
let navSeq = 0;

async function route(): Promise<void> {
  const seq = ++navSeq;
  const path = location.hash.replace(/^#\/?/, '').split('?')[0];
  const r = BARE.find((x) => x.path === path) ?? ROUTES.find((x) => x.path === path) ?? ROUTES[0];
  if (cleanup) {
    try {
      cleanup();
    } catch (e) {
      console.error(e);
    }
    cleanup = undefined;
  }
  tabs.forEach((t) => t.toggleAttribute('aria-current', false));
  const tab = tabs.find((t) => t.dataset.path === r.path);
  tab?.setAttribute('aria-current', 'page');
  tbSheet.textContent = `${r.no} / ${SHEETS}`;
  document.title = `Mimic — ${r.title}`;
  sheetEl.hidden = !!r.bare;
  bareRoot.hidden = !r.bare;
  const target = r.bare ? bareRoot : page;
  page.replaceChildren();
  bareRoot.replaceChildren();
  const mod = await r.load();
  if (seq !== navSeq) return;
  const c = await mod.mount(target);
  if (seq !== navSeq) {
    if (c) c();
    return;
  }
  cleanup = c;
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => void route());
void refreshPackLabel();
void route().then(async () => {
  // first visit: a short intro (not on the phone camera page)
  const { isOnboarded, openOnboarding } = await import('./ui/onboarding');
  if (!isOnboarded() && !location.hash.startsWith('#/phone')) void openOnboarding();
});

// Installable PWA: the service worker caches the app shell and model so the phone page and the
// coach reload instantly (production builds only; the dev server keeps HMR).
if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}
