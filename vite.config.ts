import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const docsAssets: Plugin = {
  name: 'docs-assets',
  generateBundle() {
    for (const fileName of ['inflowtrace-demo.mp4', 'desk.png'])
      this.emitFile({ type: 'asset', fileName, source: readFileSync(`docs/${fileName}`) });
  },
};

export default defineConfig({
  root: 'src/web',
  base: './',
  plugins: [docsAssets],
  build: {
    outDir: '../../dist-web',
    emptyOutDir: true,
    target: 'es2024',
    rolldownOptions: { input: ['src/web/index.html', 'src/web/pay.html', 'src/web/deposit.html', 'src/web/404.html'] },
  },
});
