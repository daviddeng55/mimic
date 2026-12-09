// Copies the MediaPipe wasm runtime out of node_modules and downloads the
// (free, key-less) hand landmarker model into public/mediapipe so the app
// works fully offline afterwards. Idempotent.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'mediapipe');
const wasmSrc = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

mkdirSync(join(out, 'wasm'), { recursive: true });
// only the classic (non-ES-module) build is used by FilesetResolver.forVisionTasks(path)
for (const f of readdirSync(wasmSrc)) {
  const dest = join(out, 'wasm', f);
  if (f.includes('_module_')) rmSync(dest, { force: true });
  else copyFileSync(join(wasmSrc, f), dest);
}
console.log(`[setup] copied wasm runtime -> public/mediapipe/wasm`);

const modelPath = join(out, 'hand_landmarker.task');
if (existsSync(modelPath) && statSync(modelPath).size > 1_000_000) {
  console.log('[setup] model already present');
} else {
  console.log(`[setup] downloading hand_landmarker.task ...`);
  try {
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(modelPath, Buffer.from(await res.arrayBuffer()));
    console.log(`[setup] model saved (${statSync(modelPath).size} bytes)`);
  } catch (err) {
    console.warn(`[setup] model download failed (${err.message}). The app will fall back to loading it from the MediaPipe CDN at runtime.`);
  }
}
