import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: 'src',
  publicDir: resolve(__dirname, 'public'),
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        'background/sw': resolve(__dirname, 'src/background/sw.ts'),
        'pages/manage/manage': resolve(__dirname, 'src/pages/manage/manage.html'),
        'pages/popup/popup': resolve(__dirname, 'src/pages/popup/popup.html'),
        'pages/inject/sku-collector': resolve(__dirname, 'src/pages/inject/sku-collector.ts'),
        'pages/inject/claim-finder': resolve(__dirname, 'src/pages/inject/claim-finder.ts'),
        'pages/inject/claim-collector': resolve(__dirname, 'src/pages/inject/claim-collector.ts'),
        'pages/inject/claim-apply-probe': resolve(__dirname, 'src/pages/inject/claim-apply-probe.ts'),
        'pages/inject/claim-result-list': resolve(__dirname, 'src/pages/inject/claim-result-list.ts'),
        'pages/inject/collect-regions': resolve(__dirname, 'src/pages/inject/collect-regions.ts'),
        'pages/inject/collect-gift-search': resolve(__dirname, 'src/pages/inject/collect-gift-search.ts'),
        'pages/inject/collect-gift-detail': resolve(__dirname, 'src/pages/inject/collect-gift-detail.ts'),
        'pages/inject/collect-image-upload': resolve(__dirname, 'src/pages/inject/collect-image-upload.ts'),
        'pages/inject/collect-image-search': resolve(__dirname, 'src/pages/inject/collect-image-search.ts'),
        'pages/inject/download-images': resolve(__dirname, 'src/pages/inject/download-images.ts'),
        'pages/offscreen/offscreen': resolve(__dirname, 'src/offscreen/offscreen.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
});
