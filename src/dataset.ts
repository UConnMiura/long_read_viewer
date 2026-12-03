import type {ReferenceGenome} from 'igv';
import type {ViewerSession} from './session';
import {bgzfChunks, isBgzf} from './bgzf';
import {gtfAttribute, parseGeneModel, type Exon, type Interval} from './featureQueries';
import {readUtrFiles} from './utrCatalog';

export type Assembly = 'hg38' | 'dm6';
export type BamFiles = {bam: File; index: File};

// Reference resources from the IGV genome definitions. The custom GTF supplies the gene track.
const ucsc = 'https://hgdownload.soe.ucsc.edu/goldenPath';
export const assemblies = {
  hg38: {
    id: 'hg38',
    name: 'Human (hg38 / GRCh38)',
    twoBitURL: `${ucsc}/hg38/bigZips/hg38.2bit`,
    chromSizesURL: `${ucsc}/hg38/bigZips/hg38.chrom.sizes`,
    aliasURL: `${ucsc}/hg38/bigZips/hg38.chromAlias.txt`,
  },
  dm6: {
    id: 'dm6',
    name: 'Drosophila melanogaster (dm6)',
    twoBitURL: `${ucsc}/dm6/bigZips/dm6.2bit`,
    chromSizesURL: `${ucsc}/dm6/bigZips/dm6.chrom.sizes`,
    aliasURL: `${ucsc}/dm6/bigZips/dm6.chromAlias.txt`,
  },
};

export interface Dataset {
  id: string;
  reference: ReferenceGenome | Omit<ReferenceGenome, 'fastaURL'> & {twoBitURL: string};
  model: {locus: Interval & {strand?: '+' | '-'}; geneName: string; exonsByTranscript: Map<string, Exon[]>};
  region?: boolean;
  defaultTranscript?: string;
  annotation: string | File;
  featureLabelField: string;
  samples: {bam: string | File; index: string | File; name: string; empty?: boolean}[];
  description: string;
  demo?: boolean;
  localUtrs?: Awaited<ReturnType<typeof readUtrFiles>>;
  shared?: {session: ViewerSession; bed?: string; pas?: string; demoPas: boolean};
}

async function* annotationChunks(file: File, compressed: boolean, blocked: boolean) {
  if (blocked) {
    yield* bgzfChunks(file);
    return;
  }
  const stream = compressed
    ? file.stream().pipeThrough(new DecompressionStream('gzip')) : file.stream();
  const reader = stream.getReader();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      yield value;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

// Stream whole-genome annotations without keeping the entire file in memory.
async function* annotationBatches(file: File, compressed: boolean, blocked: boolean) {
  const decoder = new TextDecoder();
  let remaining = '';
  for await (const chunk of annotationChunks(file, compressed, blocked)) {
    const lines = (remaining + decoder.decode(chunk, {stream: true})).split('\n');
    remaining = lines.pop()!;
    yield lines;
  }
  remaining += decoder.decode();
  if (remaining) yield [remaining];
}

type AnnotationBatches = () => AsyncGenerator<string[]>;

async function readGene(batches: AnnotationBatches, focus: string) {
  const matches = new Set<string>();
  // With no query, find the first gene represented by a transcript exon.
  if (!focus) {
    for await (const batch of batches()) {
      for (const line of batch) {
        const [, , type, , , , , , attributes] = line.split('\t');
        if (type !== 'exon' || !attributes || !gtfAttribute(attributes, 'transcript_id')) continue;
        focus = gtfAttribute(attributes, 'gene_id') ?? '';
        if (focus) break;
      }
      if (focus) break;
    }
    if (!focus) throw new Error('The GTF has no exons with gene_id and transcript_id attributes.');
  }

  // Some GTF producers repeat the gene name only on the gene record.
  findGene: for await (const batch of batches()) {
    for (const line of batch) {
      if (line.startsWith('#') || !line.includes(focus)) continue;
      const attributes = line.split('\t')[8];
      if (!attributes) continue;
      const id = gtfAttribute(attributes, 'gene_id');
      if (!id) continue;
      if (id === focus) {
        matches.clear();
        matches.add(id);
        break findGene;
      }
      if (gtfAttribute(attributes, 'gene_name') === focus) matches.add(id);
    }
  }
  if (matches.size > 1) throw new Error(`More than one GTF gene is named ${focus}. Use its gene ID.`);
  const [id] = matches.keys();
  if (!id) throw new Error(`No gene matches ${focus} in this GTF.`);

  const lines: string[] = [];
  for await (const batch of batches()) {
    for (const line of batch) {
      if (line.startsWith('#') || !line.includes(id)) continue;
      const attributes = line.split('\t')[8];
      if (attributes && gtfAttribute(attributes, 'gene_id') === id) lines.push(line.trimEnd());
    }
  }
  const text = lines.join('\n');
  return {id, text, model: parseGeneModel(text, id)};
}

function parseRegion(focus: string): Interval | undefined {
  const match = /^([^:\s]+)\s*:\s*([\d,]+)\s*-\s*([\d,]+)$/.exec(focus);
  if (!match) {
    if (/^chr[^:]+:/i.test(focus) || /:\s*\d[\d,]*\s*-/.test(focus)) {
      throw new Error('Enter an interval such as chr5:140671872-140672328.');
    }
    return;
  }
  const [, chr, first, last] = match;
  const start = Number(first.replaceAll(',', ''));
  const end = Number(last.replaceAll(',', ''));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new Error('Use a positive start coordinate and an end at or after the start.');
  }
  return {chr, start: start - 1, end};
}

function regionLabel(region: Interval) {
  return `${region.chr}:${region.start + 1}-${region.end}`;
}

async function readRegion(locus: Interval, batches?: AnnotationBatches) {
  const id = regionLabel(locus);
  const model = {locus, geneName: id, exonsByTranscript: new Map<string, Exon[]>()};
  if (!batches) return {id, text: '', model};

  const bareChr = locus.chr.replace(/^chr/, '');
  const prefixes = [bareChr, `chr${bareChr}`].map(chr => `${chr}\t`);
  if (['M', 'MT'].includes(bareChr)) prefixes.push('M\t', 'MT\t', 'chrM\t', 'chrMT\t');
  const onChromosome = (line: string) => prefixes.some(prefix => line.startsWith(prefix));
  const genes = new Map<string, string[]>();
  for await (const batch of batches()) {
    for (const line of batch) {
      if (!onChromosome(line)) continue;
      const [, , type, start, end, , , , attributes] = line.split('\t');
      if (!attributes || (type !== 'gene' && type !== 'transcript' && type !== 'exon')) continue;
      if (!(Number(start) <= locus.end && Number(end) > locus.start)) continue;
      const geneId = gtfAttribute(attributes, 'gene_id');
      if (geneId && !genes.has(geneId)) genes.set(geneId, []);
    }
  }
  if (!genes.size) return {id, text: '', model};

  const genesWithExons = new Set<string>();
  for await (const batch of batches()) {
    for (const line of batch) {
      if (!onChromosome(line)) continue;
      const columns = line.trimEnd().split('\t');
      const geneId = columns[8] && gtfAttribute(columns[8], 'gene_id');
      const rows = geneId ? genes.get(geneId) : undefined;
      if (!rows || !geneId) continue;
      if (columns[2] === 'exon' && gtfAttribute(columns[8], 'transcript_id')) genesWithExons.add(geneId);
      columns[0] = locus.chr;
      rows.push(columns.join('\t'));
    }
  }

  const models: string[] = [];
  for (const [geneId, rows] of genes) {
    if (!genesWithExons.has(geneId)) continue;
    const text = rows.join('\n');
    const gene = parseGeneModel(text, geneId);
    for (const [transcript, exons] of gene.exonsByTranscript) model.exonsByTranscript.set(transcript, exons);
    models.push(text);
  }
  return {id, text: models.join('\n'), model};
}

export function bamIndexNames(bam: File) {
  return [`${bam.name}.bai`, bam.name.replace(/\.bam$/i, '.bai')];
}

function annotationWithLabels(text: string, field: string) {
  if (!text || field === 'transcript_id') return text;
  const labels = new Map<string, string>();
  const rows = text.split('\n').map(line => line.split('\t'));
  for (const columns of rows) {
    const id = gtfAttribute(columns[8], 'transcript_id');
    const label = gtfAttribute(columns[8], field);
    if (id && label && (columns[2] === 'transcript' || !labels.has(id))) labels.set(id, label);
  }
  return rows.map(columns => {
    const id = gtfAttribute(columns[8], 'transcript_id');
    if (id && !gtfAttribute(columns[8], field)) {
      // IGV reads a single label field. Fill missing values in the in-memory copy.
      columns[8] = `${columns[8].replace(/;?$/, ';')} ${field} "${labels.get(id) ?? id}";`;
    }
    return columns.join('\t');
  }).join('\n');
}

export async function customDataset(
  assembly: Assembly, bamFiles: BamFiles[], gtf: File | undefined, focus: string,
  featureLabelField = 'transcript_name',
  utrFiles?: {bed: File; pas: File},
): Promise<Dataset> {
  const region = parseRegion(focus);
  if (!/^[A-Za-z_][\w.:-]*$/.test(featureLabelField)) {
    throw new Error('Enter a GTF attribute such as transcript_name or transcript_id for feature labels.');
  }
  if (gtf && !/\.gtf(\.gz)?$/i.test(gtf.name)) throw new Error('Choose a GTF or GTF.gz annotation.');
  if (!bamFiles.length) throw new Error('Choose at least one BAM and its matching .bai.');
  if (bamFiles.some(({bam, index}) => !bam.size || !index.size) || gtf?.size === 0) {
    throw new Error('One of the selected files is empty.');
  }
  if (!gtf && !region) throw new Error('Choose a GTF annotation or enter a chromosome interval.');
  const localUtrs = utrFiles && await readUtrFiles(utrFiles.bed, utrFiles.pas);

  async function readAnnotation(file: File) {
    const compressed = /\.gz$/i.test(file.name);
    const blocked = compressed && await isBgzf(file);
    const batches = () => annotationBatches(file, compressed, blocked);
    return region ? readRegion(region, batches) : readGene(batches, focus);
  }
  const gene = gtf ? await readAnnotation(gtf).catch(error => {
    throw new Error(`Could not read ${gtf.name}. ${error instanceof Error ? error.message : String(error)}`);
  }) : await readRegion(region!);
  const files = bamFiles.flatMap(({bam, index}) => [bam, index]);
  if (gtf) files.push(gtf);
  if (utrFiles) files.push(utrFiles.bed, utrFiles.pas);
  const reference = assemblies[assembly];
  const samples = bamFiles.map(({bam, index}) => ({bam, index, name: bam.name.replace(/\.bam$/i, '')}));
  return {
    id: JSON.stringify([gene.id, ...files.map(file => [file.name, file.size])]),
    reference: {...reference, wholeGenomeView: false},
    model: gene.model,
    region: Boolean(region),
    annotation: new File([annotationWithLabels(gene.text, featureLabelField) || '##format: gtf\n'],
      'gene.gtf', {type: 'text/plain'}),
    localUtrs,
    featureLabelField,
    samples,
    description: `${reference.name} · ${samples.length === 1 ? bamFiles[0].bam.name : `${samples.length} BAMs`}`,
  };
}
