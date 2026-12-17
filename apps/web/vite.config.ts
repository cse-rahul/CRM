import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') }, dedupe: ['react', 'react-dom'] },
  // The shared packages are CommonJS builds; pre-bundle them so the browser gets ES modules.
  optimizeDeps: { include: ['@crm/money', '@crm/gst'] },
  build: { commonjsOptions: { include: [/packages[\\/]/, /node_modules/] } },
  server: {
    port: 5173,
    host: true, // listen on IPv4 and IPv6, so both localhost and 127.0.0.1 work
    proxy: { '/api': { target: 'http://localhost:3000', changeOrigin: false } },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['src/test/setup.ts'],
    css: false,
  },
});
