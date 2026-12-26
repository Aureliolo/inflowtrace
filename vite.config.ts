import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { MERCHANT_NAME } from './src/web/config.ts';

const docsAssets: Plugin = {
  name: 'docs-assets',
  generateBundle() {
    for (const fileName of ['inflowtrace-demo.mp4', 'desk.png'])
      this.emitFile({ type: 'asset', fileName, source: readFileSync(`docs/${fileName}`) });
  },
};

export const merchantName = {
  name: 'merchant-name',
  transformIndexHtml: (html: string) => html.replaceAll('%MERCHANT_NAME%', MERCHANT_NAME),
};

export default defineConfig({
  test: { restoreMocks: true, unstubGlobals: true },
  root: 'src/web',
  base: './',
  plugins: [docsAssets, merchantName],
  build: {
    outDir: '../../dist-web',
    emptyOutDir: true,
    target: 'es2024',
    rolldownOptions: { input: ['src/web/index.html', 'src/web/pay.html', 'src/web/deposit.html', 'src/web/404.html'] },
  },
});
