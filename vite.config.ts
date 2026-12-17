import { defineConfig } from 'vite';

export default defineConfig({ root: 'src/web', base: './', build: { outDir: '../../dist-web', emptyOutDir: true, target: 'es2024', rollupOptions: { input: ['src/web/index.html', 'src/web/pay.html', 'src/web/404.html'] } } });
