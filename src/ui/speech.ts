/** Browser speech synthesis (local voices; no network). One utterance at a time. */
let voice: SpeechSynthesisVoice | null = null;

function pickVoice(): SpeechSynthesisVoice | null {
  const vs = globalThis.speechSynthesis?.getVoices?.() ?? [];
  return vs.find((v) => v.lang.startsWith('en') && v.localService) ?? vs.find((v) => v.lang.startsWith('en')) ?? vs[0] ?? null;
}

export function speechAvailable(): boolean {
  return typeof globalThis.speechSynthesis !== 'undefined';
}

export function speak(text: string): void {
  if (!speechAvailable()) return;
  const s = globalThis.speechSynthesis;
  voice ??= pickVoice();
  s.cancel();
  const u = new SpeechSynthesisUtterance(text);
  if (voice) u.voice = voice;
  u.rate = 1.05;
  u.pitch = 1;
  s.speak(u);
}

export function stopSpeaking(): void {
  if (speechAvailable()) globalThis.speechSynthesis.cancel();
}

if (speechAvailable()) globalThis.speechSynthesis.addEventListener?.('voiceschanged', () => (voice = pickVoice()));
