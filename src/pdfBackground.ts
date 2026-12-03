import {getDocument, PDFWorker} from 'pdfjs-dist';
import RenderWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

export async function pdfBackground(file: File): Promise<Blob> {
  const data = new Uint8Array(await file.arrayBuffer());
  const port = new RenderWorker();
  const worker = PDFWorker.create({port});
  const task = getDocument({data, worker, useWasm: false, enableXfa: false});
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const size = page.getViewport({scale: 1});
    const viewport = page.getViewport({scale: 1600 / Math.max(size.width, size.height)});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({canvas, viewport, annotationMode: 0}).promise;
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render this PDF.')), 'image/png');
    });
  } finally {
    try { await task.destroy(); }
    finally { worker.destroy(); port.terminate(); }
  }
}
