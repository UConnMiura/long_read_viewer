import {defineConfig} from 'vite';

export default defineConfig({
  optimizeDeps: {include: ['@biowasm/aioli', 'fflate', 'pdfjs-dist']},
  build: {rollupOptions: {output: {inlineDynamicImports: true}}},
});
