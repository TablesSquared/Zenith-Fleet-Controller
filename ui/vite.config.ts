import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

export default defineConfig({
  plugins: [react(), wasm()],
  // [cheesecake] zenoh-ts imports .wasm as ES modules; dev pre-bundling would break that
  optimizeDeps: { exclude: ['@eclipse-zenoh/zenoh-ts'], include: ['@eclipse-zenoh/zenoh-ts > channel-ts', '@eclipse-zenoh/zenoh-ts > typed-duration', '@eclipse-zenoh/zenoh-ts > @thi.ng/leb128', '@eclipse-zenoh/zenoh-ts > uuid', '@eclipse-zenoh/zenoh-ts > tslog', '@eclipse-zenoh/zenoh-ts > base64-arraybuffer'] },
  build: { target: 'esnext' },
  server: { host: '127.0.0.1' },
});
