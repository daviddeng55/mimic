import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vitest/config';
import { signalPlugin } from './server/signalPlugin.ts';

// `--mode phone` serves HTTPS (self-signed) so a phone on the same Wi-Fi may use its camera.
export default defineConfig(({ mode }) => ({
  plugins: [signalPlugin(), ...(mode === 'phone' ? [basicSsl({ name: 'mimic-local' })] : [])],
  server: { port: 5173 },
  preview: { port: 5174 },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // some tests run whole simulated reps through the real coach; under a loaded machine 5 s is tight
    testTimeout: 20_000,
  },
}));
