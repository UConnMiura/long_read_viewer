import {gtfAttribute} from './featureQueries';
import type {PolyALocus} from './polyA';

export function makeUtrBed(gtf: string, transcriptId: string, locus: PolyALocus): string {
  const isReverse = locus.strand === '-';
  const stopCodons: number[] = [];
  const utrs: {start: number; end: number}[] = [];
  for (const line of gtf.split(/\r?\n/)) {
    const [chr, , type, start1, end1, , strand, , attrs] = line.split('\t');
    if (chr !== locus.chr || strand !== locus.strand || !attrs
        || gtfAttribute(attrs, 'transcript_id') !== transcriptId) continue;

    const interval = {start: Number(start1) - 1, end: Number(end1)};
    if (type === 'stop_codon') stopCodons.push(isReverse ? interval.start : interval.end);
    if (type === 'UTR' || type === 'three_prime_utr') utrs.push(interval);
  }
  if (stopCodons.length === 0) throw new Error(`Missing stop codon for ${transcriptId}.`);

  const boundary = isReverse ? Math.min(...stopCodons) : Math.max(...stopCodons);
  const threePrimeUtrs = utrs.map(({start, end}) => isReverse
    ? {start, end: Math.min(end, boundary)}
    : {start: Math.max(start, boundary), end}
  ).filter(({start, end}) => start < end).sort((a, b) => a.start - b.start);
  const terminalUtr = isReverse ? threePrimeUtrs[0] : threePrimeUtrs.at(-1);

  return locus.sites.map(site => {
    if (!terminalUtr || site.position <= terminalUtr.start || site.position > terminalUtr.end) {
      throw new Error(`${site.id} falls outside the 3′ terminal UTR of ${transcriptId}.`);
    }

    const blocks = threePrimeUtrs.map(({start, end}) => isReverse
      ? {start: Math.max(start, site.position - 1), end}
      : {start, end: Math.min(end, site.position)}
    ).filter(({start, end}) => start < end);
    const start = blocks[0].start;
    const end = blocks[blocks.length - 1].end;
    return [locus.chr, start, end, site.id, 0, locus.strand, start, start, 0,
      blocks.length, blocks.map(block => block.end - block.start).join(','),
      blocks.map(block => block.start - start).join(',')].join('\t');
  }).join('\n') + '\n';
}
