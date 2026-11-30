import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 前端位于 web/，构建产物输出到 web/dist，由 server/index.js 静态托管
export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: 5183,
    proxy: {
      '/api': { target: 'http://127.0.0.1:5182', changeOrigin: true }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
