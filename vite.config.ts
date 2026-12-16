import { defineConfig } from 'vite';

// Relative paths let GitHub Pages serve the build from a sub-folder.
export default defineConfig({ root: 'src/web', base: './', build: { outDir: '../../dist-web', emptyOutDir: true, target: 'es2024', rollupOptions: { input: ['src/web/index.html', 'src/web/pay.html'] } } });
