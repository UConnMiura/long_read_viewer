import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';

export default defineConfig(({mode}) => ({
  base: './',
  resolve: {
    alias: mode === 'pages' ? {'./bundledData': fileURLToPath(new URL('./src/noBundledData.ts', import.meta.url))} : {},
  },
  optimizeDeps: {include: ['@biowasm/aioli', 'fflate', 'pdfjs-dist']},
  build: {outDir: mode === 'pages' ? 'dist-pages' : 'dist', rollupOptions: {output: {inlineDynamicImports: true}}},
}));
