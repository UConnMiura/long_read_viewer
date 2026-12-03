import {readdir, readFile} from 'node:fs/promises';
import {join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const output = new URL('../dist-pages/', import.meta.url);
const directory = fileURLToPath(output);
const publicFile = /^(?:index\.html|tutorial\.html|share-template\.txt|IGV-LICENSE\.txt|PDFJS-LICENSE\.txt|assets\/index-[\w-]+\.(?:js|css))$/;
const bundledData = /CSNK1D|D7_1A|hg38-pas|hg38-tandem-utrs-[\w-]+\.bed|82244299|82242701/;
for (const file of await readdir(output, {recursive: true, withFileTypes: true})) {
  const path = join(file.parentPath, file.name);
  const name = relative(directory, path).split(sep).join('/');
  if (file.isDirectory() && name === 'assets') continue;
  // The standalone tutorial names the catalog files shown in its screenshots.
  if (!file.isFile() || !publicFile.test(name) || (name !== 'tutorial.html' && bundledData.test(await readFile(path, 'utf8')))) {
    throw new Error(`Unexpected content in the public build: ${name}`);
  }
}
