import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const demoVideo: Plugin = {
  name: 'demo-video',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'inflowtrace-demo.mp4', source: readFileSync('docs/inflowtrace-demo.mp4') });
  },
};

export default defineConfig({ root: 'src/web', base: './', plugins: [demoVideo], build: { outDir: '../../dist-web', emptyOutDir: true, target: 'es2024', rolldownOptions: { input: ['src/web/index.html', 'src/web/pay.html', 'src/web/404.html'] } } });
