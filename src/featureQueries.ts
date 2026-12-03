// All intervals here use zero-based, half-open coordinates.
export interface Interval {
  chr: string;
  start: number;
  end: number;
}

export interface Exon extends Interval {
  geneName: string;
  transcriptId: string;
  transcriptName?: string;
  exonNumber?: string;
}

export interface AlignmentBlock {
  start: number;
  len: number;
  type: string;
}

export interface ReadAlignment {
  chr: string;
  blocks: AlignmentBlock[];
  gaps?: AlignmentBlock[];
}

export function gtfAttribute(fields: string, key: string): string | undefined {
  const attribute = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = fields.match(new RegExp(`(?:^|;\\s*)${attribute}\\s+(?:"([^"]+)"|([^;\\s]+))`));
  return match?.[1] ?? match?.[2];
}

export function parseGeneModel(gtf: string, gene: string) {
  let locus: (Interval & {strand: '+' | '-'}) | undefined;
  let geneName = gene;
  const exonsByTranscript = new Map<string, Exon[]>();

  for (const line of gtf.split(/\r?\n/)) {
    if (line.startsWith('#')) continue;
    const [chr, , type, start, end, , strand, , attributes] = line.split('\t');
    if (!attributes || (type !== 'gene' && type !== 'exon')) continue;
    const name = gtfAttribute(attributes, 'gene_name');
    if (gtfAttribute(attributes, 'gene_id') !== gene && name !== gene) continue;
    if (name) geneName = name;

    const interval = {chr, start: Number(start) - 1, end: Number(end)};
    if (!Number.isSafeInteger(interval.start) || !Number.isSafeInteger(interval.end)
        || interval.start < 0 || interval.end <= interval.start || (strand !== '+' && strand !== '-')) {
      throw new Error(`The GTF has a malformed interval for ${gene}.`);
    }
    if (locus && (locus.chr !== chr || locus.strand !== strand)) {
      throw new Error(`The GTF contains models on more than one chromosome or strand for ${gene}.`);
    }
    locus = {...interval, strand,
      start: Math.min(locus?.start ?? interval.start, interval.start),
      end: Math.max(locus?.end ?? interval.end, interval.end)};
    if (type !== 'exon') continue;

    const transcriptId = gtfAttribute(attributes, 'transcript_id');
    if (!transcriptId) continue;
    const exons = exonsByTranscript.get(transcriptId) ?? [];
    exons.push({
      ...interval,
      geneName,
      transcriptId,
      transcriptName: gtfAttribute(attributes, 'transcript_name'),
      exonNumber: gtfAttribute(attributes, 'exon_number'),
    });
    exonsByTranscript.set(transcriptId, exons);
  }

  if (!locus || exonsByTranscript.size === 0) {
    throw new Error(`The GTF has no transcript exons for ${gene}.`);
  }
  for (const exons of exonsByTranscript.values()) {
    exons.sort((a, b) => locus!.strand === '+' ? a.start - b.start : b.start - a.start);
    for (const [index, exon] of exons.entries()) {
      exon.geneName = geneName;
      exon.exonNumber ??= String(index + 1);
    }
  }
  return {locus, geneName, exonsByTranscript};
}

export function includesExon(read: ReadAlignment, exon: Interval): boolean {
  if (read.chr !== exon.chr) return false;

  // IGV normalizes M, =, and X operations to M blocks and keeps soft clips separate.
  // A small bounded threshold avoids calling a one-base touch inclusion.
  const minimumOverlap = Math.min(10, exon.end - exon.start);
  let overlap = 0;
  for (const block of read.blocks) {
    if (block.type === 'M') {
      overlap += Math.max(0,
        Math.min(block.start + block.len, exon.end) - Math.max(block.start, exon.start));
      if (overlap >= minimumOverlap) return true;
    }
  }
  return false;
}

export function skipsExon(read: ReadAlignment, exon: Interval): boolean {
  if (read.chr !== exon.chr) return false;

  return read.gaps?.some(gap => {
    const end = gap.start + gap.len;
    if (gap.type !== 'N' || gap.start > exon.start || end < exon.end) return false;

    // Require aligned sequence on each side of the bypass junction.
    return read.blocks.some(block => block.type === 'M' && block.start + block.len <= gap.start)
      && read.blocks.some(block => block.type === 'M' && block.start >= end);
  }) ?? false;
}
