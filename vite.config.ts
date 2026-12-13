import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Capacitor 下用相对路径最稳
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    watch: {
      // 忽略打包产物与原生工程，否则每次 cap sync 都会触发页面重载
      ignored: ['**/android/**', '**/dist/**', '**/.shots/**', '**/content/**', '**/node_modules/**'],
    },
  },
});
