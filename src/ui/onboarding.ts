/**
 * First-run flow: what Mimic is → who is learning (name, hands, consent) → how to start
 * (calibrate the camera, watch the demo, or look around). Shown once; reopen from the index sheet.
 */
import { ensureSampleClass } from '../demo';
import type { Handedness } from '../core/handedCoach';
import { currentLearner, getPrefs, hasConsent, saveLearner, setConsent, setCurrentLearnerId, setPrefs } from '../store/db';
import { h, segButtons, toast } from './dom';

const KEY = 'mimic.onboarded';

export function isOnboarded(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return true;
  }
}

function markOnboarded(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* private mode */
  }
}

export async function openOnboarding(): Promise<void> {
  if (document.querySelector('.ob-dialog')) return;
  const learner = await currentLearner();
  let hands: Handedness = getPrefs().handedness;
  let page = 0;

  const nameIn = h('input', { type: 'text', value: learner.name === 'You' ? '' : learner.name, placeholder: 'You', maxlength: 60, 'aria-label': 'Your name' });
  const handSeg = segButtons(['auto', 'right', 'left'], hands, (v) => (hands = v as Handedness));
  const consent = h('input', { type: 'checkbox', checked: hasConsent() });
  const stepNo = h('span', { class: 'mono ob-no' }, '');
  const body = h('div', { class: 'ob-body' });
  const back = h('button', { class: 'btn' }, 'Back');
  const next = h('button', { class: 'btn primary' }, 'Next');
  const skip = h('button', { class: 'linkish ob-skip' }, 'Skip intro');
  const dlg = h(
    'dialog',
    { class: 'ob-dialog', 'aria-label': 'Welcome to Mimic' },
    h('div', { class: 'ob-head' }, h('span', { class: 'label' }, 'MIMIC · ', h('b', {}, 'FIRST RUN')), stepNo, h('span', { style: 'flex:1' }), skip),
    body,
    h('div', { class: 'row ob-foot' }, back, h('span', { style: 'flex:1' }), next),
  );

  // the fastest way in: camera on, 3-second calibration, coaching (defaults for the rest)
  const quickBtn = h('button', { class: 'btn primary' }, 'Start practising now');
  quickBtn.addEventListener('click', () => {
    quickBtn.disabled = true;
    finish('#/coach?start=calibrate');
  });
  const tourBtn = h('button', { class: 'btn' }, '▶ 60-second demo');
  tourBtn.addEventListener('click', async () => {
    tourBtn.disabled = true;
    try {
      await ensureSampleClass();
    } catch {
      /* storage unavailable: the demo still runs */
    }
    finish('#/coach?demo=tour');
  });
  const quick = h(
    'div',
    { class: 'row ob-quick' },
    quickBtn,
    tourBtn,
    h('span', { class: 'dim', style: 'font-size:12px' }, 'Camera on, 3 s to measure your hands, then the square knot. No camera? The demo runs by itself. Next sets your name and hands first.'),
  );

  const pages: (() => HTMLElement[])[] = [
    () => [
      h('h2', { class: 'ob-title' }, 'Learn a hand skill from one expert video.'),
      h(
        'ol',
        { class: 'ob-steps' },
        h('li', {}, h('b', {}, 'Extract. '), 'Mimic watches a tutorial once and turns it into a skill pack: the expert’s hand motion, split into named steps.'),
        h('li', {}, h('b', {}, 'Practise. '), 'Your webcam (or phone) shows the expert as cyan ghost hands. Each step is scored as you finish it, and a short spoken tip helps when you drift.'),
        h('li', {}, h('b', {}, 'Review. '), 'See your progress rep by rep. Instructors see the whole class, replay any rep and export the data.'),
      ),
      h('p', { class: 'ob-note' }, h('span', { class: 'label' }, 'PRIVACY ▸ '), 'Everything runs on this device. Camera frames are never uploaded; nothing is saved unless you say so on the next page.'),
      quick,
    ],
    () => [
      h('h2', { class: 'ob-title' }, 'Who is practising?'),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'Name (stays in this browser)'), nameIn),
      h('div', { class: 'field', style: 'margin-top:14px' }, h('span', { class: 'label' }, 'Hands'), handSeg.el, h('span', { class: 'dim', style: 'font-size:12px' }, 'Auto works out from your first step whether you mirror the expert (left-handers usually do).')),
      h('label', { class: 'check', style: 'margin-top:16px' }, consent, h('span', {}, 'Save my reps on this device (hand landmarks and scores, in this browser’s storage) so I can see my progress. You can change this on the coach sheet.')),
    ],
    () => [
      h('h2', { class: 'ob-title' }, 'How do you want to start?'),
      h(
        'div',
        { class: 'ob-choices' },
        choice('A', 'Calibrate and practise', 'Turns on your camera, measures your hands for 3 seconds, then coaches the square knot.', 'Calibrate', () => finish('#/coach?start=calibrate')),
        choice('B', 'Watch the 60-second demo', 'No camera needed: a simulated learner ties the knot and makes mistakes; the coach names each one, points at the fix, and the learner gets it right. Then a rod bend measured live. Also loads a sample class for the instructor sheet.', 'Start demo', async () => {
          try {
            await ensureSampleClass();
          } catch {
            /* storage unavailable: the demo still runs */
          }
          // a left-hander's demo learner ties the mirror image, so the demo fits their setting
          finish(hands === 'left' ? '#/coach?demo=lefty' : '#/coach?demo=tour');
        }),
        choice('C', 'Look around first', 'Go to the index sheet. Everything is reachable from the tabs at the top.', 'Close', () => finish(null)),
      ),
    ],
  ];

  function choice(tagText: string, title: string, text: string, btn: string, on: () => void): HTMLElement {
    const b = h('button', { class: `btn ${tagText === 'A' ? 'primary' : ''}` }, btn);
    b.addEventListener('click', () => {
      b.disabled = true;
      on();
    });
    return h('div', { class: 'ob-choice' }, h('span', { class: 'mono ob-tag' }, tagText), h('div', {}, h('b', {}, title), h('p', {}, text)), b);
  }

  async function saveProfile(): Promise<void> {
    setPrefs({ handedness: hands });
    setConsent(consent.checked);
    const name = nameIn.value.trim();
    if (name && name !== learner.name) {
      try {
        await saveLearner({ ...learner, name });
        setCurrentLearnerId(learner.id);
      } catch {
        toast('Could not save your name (browser storage unavailable).', 'err');
      }
    }
  }

  function render(): void {
    body.replaceChildren(...pages[page]());
    stepNo.textContent = `${String(page + 1).padStart(2, '0')} / ${String(pages.length).padStart(2, '0')}`;
    back.hidden = page === 0;
    next.hidden = page === pages.length - 1;
    // one primary action per page: on the first page that is "Start practising now"
    next.classList.toggle('primary', page !== 0);
    (page === 0 ? quickBtn : page === 1 ? nameIn : next.hidden ? (body.querySelector('.btn.primary') as HTMLElement) : next)?.focus();
  }

  function finish(hash: string | null): void {
    markOnboarded();
    dlg.close();
    if (hash) {
      if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
      else location.hash = hash;
    }
  }

  back.addEventListener('click', () => {
    page = Math.max(0, page - 1);
    render();
  });
  next.addEventListener('click', async () => {
    if (page === 1) await saveProfile();
    page = Math.min(pages.length - 1, page + 1);
    render();
  });
  skip.addEventListener('click', () => finish(null));
  dlg.addEventListener('cancel', () => markOnboarded());
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  render();
}
