import {readFile, writeFile} from 'node:fs/promises';

const output = new URL(`../${process.argv[2] ?? 'dist'}/`, import.meta.url);
let html = await readFile(new URL('index.html', output), 'utf8');
const script = /<script type="module"[^>]+src="\/?([^"]+)"[^>]*><\/script>/;
const style = /<link rel="stylesheet"[^>]+href="\/?([^"]+)"[^>]*>/;
const [js, css] = await Promise.all([script, style].map(pattern => {
  const file = pattern.exec(html)?.[1];
  if (!file) throw new Error('The viewer build is missing its script or stylesheet.');
  return readFile(new URL(file, output), 'utf8');
}));
html = html.replace(script, '').replace(style, () => `<style>${css}</style>`);
html = html.replace('<body>', '<body>\n<!-- LRV_LOCUS_DATA -->');
html = html.replace('</body>', () => `<script type="module">\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>\n</body>`);
const license = await readFile(new URL('../node_modules/igv/LICENSE', import.meta.url), 'utf8');
const pdfLicense = await readFile(new URL('../node_modules/pdfjs-dist/LICENSE', import.meta.url), 'utf8');
await writeFile(new URL('share-template.txt', output), html);
await writeFile(new URL('IGV-LICENSE.txt', output), license);
await writeFile(new URL('PDFJS-LICENSE.txt', output), pdfLicense);
