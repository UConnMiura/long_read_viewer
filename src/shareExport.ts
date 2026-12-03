import Aioli from '@biowasm/aioli';
import {strToU8, zipSync, type Zippable} from 'fflate';
import type {Dataset} from './dataset';
import {gtfAttribute, type Interval} from './featureQueries';
import {intervalFasta, locusString, type LocusPackage} from './locusPackage';
import {exonId, type ViewerSession} from './session';
import {catalogChromosomeKey} from './utrCatalog';

const templateBase = import.meta.env.DEV ? '/dist/' : './';

function encode(bytes: Uint8Array) {
  let binary = '';
  for (let cursor = 0; cursor < bytes.length; cursor += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(cursor, cursor + 16_384));
  }
  return btoa(binary);
}

async function fileFrom(input: string | File, name: string) {
  if (input instanceof File) return new File([input], name);
  const response = await fetch(input);
  if (!response.ok) throw new Error(`Could not read ${name}.`);
  return new File([await response.blob()], name);
}

function shareAnnotation(dataset: Dataset, session: ViewerSession, annotation: string, locus: Interval) {
  const required = new Set([session.selectedExon, ...session.exonRules.map(rule => rule.exon)]);
  for (const track of session.tracks) {
    if (track.kind === 'exon') required.add(track.exon);
    if (track.kind === 'exon-combination') for (const rule of track.rules) required.add(rule.exon);
  }
  const overlap = (start: number, end: number) => start < locus.end && end > locus.start;
  const transcripts: LocusPackage['transcripts'] = [];
  const retained = new Set<string>();
  for (const [id, exons] of dataset.model.exonsByTranscript) {
    const relevant = exons.filter(exon => {
      const key = exonId(exon);
      return required.has(key) || (exon.chr === dataset.model.locus.chr && overlap(exon.start, exon.end)
        && dataset.model.locus.chr.replace(/^chr/, '') === locus.chr.replace(/^chr/, ''));
    });
    if (relevant.length) {
      for (const exon of relevant) retained.add(exonId(exon));
      transcripts.push([id, relevant]);
    }
  }
  const ids = new Set(transcripts.map(([id]) => id));
  const sameChr = (chr: string) => chr.replace(/^chr/, '') === locus.chr.replace(/^chr/, '');
  const rows = annotation.split(/\r?\n/).filter(row => {
    const [chr, , kind, start, end, , , , attributes] = row.split('\t');
    if (!attributes || !sameChr(chr)) return false;
    const id = gtfAttribute(attributes, 'transcript_id');
    if (kind === 'exon') return retained.has(`${id}:${chr}:${start}-${end}`);
    return (kind === 'transcript' && id && ids.has(id)) || overlap(Number(start) - 1, Number(end));
  });
  const saved = {
    ...session,
    exonChoiceTranscript: ids.has(session.exonChoiceTranscript ?? '') ? session.exonChoiceTranscript : transcripts[0]?.[0],
    tracks: session.tracks.filter(track => track.kind !== 'exon-choices' || transcripts.length),
  };
  return {annotation: rows.join('\n') + '\n', transcripts, session: saved};
}

export async function createLocusZip(options: {
  dataset: Dataset; session: ViewerSession; locus: Interval; chromosomeLength: number; sequence: string;
  bamChromosomes: string[]; bed?: string; pas?: string; onStatus(message: string): void;
}) {
  const {dataset, locus, sequence, chromosomeLength, bamChromosomes, bed, pas, onStatus} = options;
  const textAsset = async (name: string) => {
    const response = await fetch(templateBase + name);
    if (!response.ok) throw new Error('The share template is missing. Run npm run build in the viewer folder.');
    return response.text();
  };
  const [template, license, pdfLicense] = await Promise.all([
    textAsset('share-template.txt'), textAsset('IGV-LICENSE.txt'), textAsset('PDFJS-LICENSE.txt'),
  ]);
  if (!template.includes('<!-- LRV_LOCUS_DATA -->')) {
    throw new Error('The share template is missing. Run npm run build in the viewer folder.');
  }
  const sourceGtf = await fileFrom(dataset.annotation, 'annotation.gtf');
  const clipped = shareAnnotation(dataset, options.session, await sourceGtf.text(), locus);
  const data: LocusPackage = {
    version: 1, locus, chromosomeLength, sequence, geneName: dataset.model.geneName,
    strand: dataset.model.locus.strand, featureLabelField: dataset.featureLabelField,
    ...clipped, demoPas: dataset.demo, samples: [],
  };
  const archive: Zippable = {'IGV-LICENSE.txt': strToU8(license), 'PDFJS-LICENSE.txt': strToU8(pdfLicense)};
  const cli = await new Aioli(['samtools/1.17'], {printInterleaved: false});
  const run = async (args: string[]) => {
    const result = await cli.exec('samtools', args);
    if (result.stderr.trim()) throw new Error(result.stderr.trim());
    return result.stdout;
  };
  const read = async (path: string) => {
    const file = await cli.downloadBlob(path);
    if (!file) throw new Error(`Could not read the extracted file ${path}.`);
    return new Uint8Array(await file.arrayBuffer());
  };

  let minimum = locus.start;
  let maximum = locus.end;
  for (const [i, sample] of dataset.samples.entries()) {
    onStatus(`Extracting ${sample.name}…`);
    const filename = `sample-${i + 1}.bam`;
    const [input, index] = await cli.mount(await Promise.all([
      fileFrom(sample.bam, `input-${i}.bam`), fileFrom(sample.index, `input-${i}.bam.bai`),
    ]));
    const sam = `/slice-${i}.sam`;
    const bam = `/${filename}`;
    await run(['view', '-h', '--no-PG', '-o', sam, '-X', input, index,
      locusString({...locus, chr: bamChromosomes[i]})]);
    const lines = new TextDecoder().decode(await read(sam)).split('\n');
    await cli.fs.unlink(sam);
    let header = true;
    let records = 0;
    const sanitized = lines.filter(line => {
      if (header && /^@[A-Z]{2}\t/.test(line)) return !/^@(PG|CO)\t/.test(line);
      header = false;
      if (!line) return false;
      records++;
      const fields = line.split('\t', 6);
      const position = Number(fields[3]);
      let span = 0;
      for (const match of fields[5].matchAll(/(\d+)[MDN=X]/g)) span += Number(match[1]);
      minimum = Math.min(minimum, position - 1);
      maximum = Math.max(maximum, position - 1 + span);
      return true;
    });
    const [clean] = await cli.mount([new File([sanitized.join('\n') + '\n'], `clean-${i}.sam`)]);
    await run(['view', '-b', '--no-PG', '-o', bam, clean]);
    await run(['index', '-b', bam]);
    const bamBytes = await read(bam);
    const indexBytes = await read(`${bam}.bai`);
    if (bamBytes[0] !== 0x1f || bamBytes[1] !== 0x8b
        || new TextDecoder().decode(indexBytes.subarray(0, 4)) !== 'BAI\x01') {
      throw new Error(`Could not verify the extracted BAM and BAI for ${sample.name}.`);
    }
    await cli.fs.unlink(bam);
    await cli.fs.unlink(`${bam}.bai`);
    data.samples.push({name: sample.name, filename, bam: encode(bamBytes), index: encode(indexBytes), empty: records === 0});
    archive[`data/${filename}`] = [bamBytes, {level: 0}];
    archive[`data/${filename}.bai`] = indexBytes;
  }

  const requiredPas = new Set([clipped.session.selectedPas]);
  for (const track of clipped.session.tracks) if ('pas' in track) requiredPas.add(track.pas);
  const retainedPas = new Set(requiredPas);
  const catalogChromosome = catalogChromosomeKey(locus.chr);
  if (bed !== undefined) {
    data.bed = bed.split(/\r?\n/).filter(line => {
      const [chr, start, end, id] = line.split('\t');
      const retain = requiredPas.has(id) && Boolean(id)
        || Boolean(chr) && catalogChromosomeKey(chr) === catalogChromosome && Number(start) < locus.end && Number(end) > locus.start;
      if (retain) retainedPas.add(id);
      return retain;
    }).join('\n') + '\n';
    archive['data/utrs.bed'] = strToU8(data.bed);
  }
  if (pas !== undefined) {
    data.pas = pas.split(/\r?\n/).filter((line, index) => {
      if (index === 0) return true;
      const [id, chr, , , peaks] = line.split('\t');
      return retainedPas.has(id) || Boolean(chr) && catalogChromosomeKey(chr) === catalogChromosome && peaks.split(',').map(Number)
        .some(position => position >= minimum - 20 && position <= maximum + 20);
    }).join('\n') + '\n';
    archive['data/pas.tsv'] = strToU8(data.pas);
  }

  onStatus('Building the share package…');
  const embedded = JSON.stringify(data).replaceAll('<', '\\u003c');
  archive['Open Long Read Viewer.html'] = strToU8(template.replace('<!-- LRV_LOCUS_DATA -->', () =>
    `<script type="application/json" id="locus-package">${embedded}</script>`));
  archive['data/annotation.gtf'] = strToU8(data.annotation);
  archive['data/reference.fa'] = strToU8(intervalFasta(data));
  archive['data/session.json'] = strToU8(JSON.stringify(data.session, null, 2) + '\n');
  archive['README.txt'] = strToU8(
    `Long Read Viewer shared locus\n\n${data.session.genome} ${locusString(locus)}\n\n`
    + 'Extract the archive and open Open Long Read Viewer.html in your browser.\n'
    + 'The page includes the reference, alignments, annotation, and saved view, and can open offline.\n'
    + 'The data folder contains separate copies for reuse. BAMs contain records overlapping the window.\n'
    + 'An overlapping read can extend beyond the shared window.\n\n'
    + data.samples.map(sample => `${sample.filename}  ${sample.name}`).join('\n') + '\n',
  );
  return zipSync(archive, {level: 5});
}
