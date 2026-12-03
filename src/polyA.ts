import type {AlignmentBlock, ReadAlignment} from './featureQueries';

interface SequenceBlock extends AlignmentBlock {
  seqOffset: number;
}

type PopupEntry = string | {name: string; value: string | number};

export interface TailAlignment extends ReadAlignment {
  start: number;
  end: number;
  lengthOnRef: number;
  scStart: number;
  scLengthOnRef: number;
  mq: number;
  seq: string;
  blocks: SequenceBlock[];
  isNegativeStrand(): boolean;
  isSecondary(): boolean;
  isSupplementary(): boolean;
  getTag(tag: string): unknown;
  getGroupValue(groupBy: string, orientation?: string): string | number | undefined;
  popupData(...args: unknown[]): Promise<PopupEntry[]>;
}

export type ReadOrder = 'position' | 'pas' | 'tail';

export interface TailView {
  order: ReadOrder;
  showTailClips: boolean;
}

export interface PolyASite {
  id: string;
  label: string;
  position: number;
  memberPositions: number[];
}

export interface PolyALocus {
  chr?: string;
  strand?: '+' | '-';
  sites: PolyASite[];
  candidates?(chr: string, strand: '+' | '-', position: number, tolerance: number): Iterable<PolyASite>;
}

const csnk1dPeaks = [
  // Source peak membership reconciles to the reviewed 75-nt meta-PAS counts.
  {position: 82_244_362, memberPositions: [82_244_299, 82_244_362]}, // MPAS000016142
  {position: 82_242_672, memberPositions: [82_242_672, 82_242_701]}, // MPAS000016141
];

export const csnk1dPolyA: PolyALocus = {
  chr: 'chr17',
  strand: '-',
  sites: csnk1dPeaks.sort((a, b) => b.position - a.position).map((peak, i, peaks) => {
    const id = `PAS${i + 1}`;
    const role = i === 0 ? 'proximal' : i === peaks.length - 1 ? 'distal' : 'intermediate';
    return {...peak, id, label: peaks.length === 1 ? id : `${id} · ${role}`};
  }),
};

const otherEnds = 'Other 3′ ends';
const ambiguousEnd = 'Ambiguous 3′ ends';
const noTail = 'No poly(A) support';
const unclassified = 'Other alignments';
const minimumTail = 10;
const tolerance = 20;

export function polyAGroups(locus: PolyALocus): string[] {
  return [...locus.sites.map(site => site.label), otherEnds, ambiguousEnd, noTail, unclassified];
}

export function polyATailLength(read: TailAlignment): number | undefined {
  const value = read.getTag('pt');
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function terminalTailBlock(read: TailAlignment, reverse: boolean): SequenceBlock | undefined {
  const clip = reverse ? read.blocks[0] : read.blocks.at(-1);
  if (clip?.type !== 'S' || !read.seq || read.seq === '*') return;

  const bases = read.seq.slice(clip.seqOffset, clip.seqOffset + clip.len).toUpperCase();
  const run = bases.match(reverse ? /^T{3,}/ : /A{3,}$/)?.[0];
  if (!run) return;

  const offset = reverse ? 0 : clip.len - run.length;
  return {...clip, len: run.length, start: clip.start + offset, seqOffset: clip.seqOffset + offset};
}

export function polyAEvidence(read: TailAlignment, locus: PolyALocus) {
  const estimate = polyATailLength(read);
  const reverse = read.isNegativeStrand();
  if ((locus.chr && read.chr !== locus.chr) || (locus.strand && reverse !== (locus.strand === '-')) || read.mq < 10
      || read.isSecondary() || read.isSupplementary()) {
    return {estimate, group: unclassified};
  }

  const position = reverse ? read.start + 1 : read.end;
  if (estimate === undefined || estimate < minimumTail) return {estimate, position, group: noTail};

  let site: PolyASite | undefined;
  let distance = tolerance + 1;
  let ambiguous = false;
  const candidates = locus.candidates?.(read.chr, reverse ? '-' : '+', position, tolerance) ?? locus.sites;
  for (const candidate of candidates) {
    const offset = Math.min(...candidate.memberPositions.map(member => Math.abs(position - member)));
    if (offset < distance) {
      site = candidate;
      distance = offset;
      ambiguous = false;
    } else if (site && offset === distance) {
      ambiguous = true;
    }
  }
  // Catalog sites without a display model still compete for assignment.
  if (site?.label === '') site = undefined;
  return {
    estimate,
    position,
    site: ambiguous ? undefined : site,
    group: ambiguous ? ambiguousEnd : site?.label ?? otherEnds,
    clip: terminalTailBlock(read, reverse),
  };
}

export const polyAGroupBy = 'polyA-site';

// Each track gets its own display object so clip and grouping changes never
// alter the cached BAM alignments used by another track.
export function tailDisplayRead(read: TailAlignment, locus: PolyALocus, view: TailView): TailAlignment {
  const evidence = polyAEvidence(read, locus);
  const display: TailAlignment = Object.assign(Object.create(Object.getPrototypeOf(read)), read);

  display.getGroupValue = (groupBy, orientation) =>
    groupBy === polyAGroupBy ? evidence.group : read.getGroupValue(groupBy, orientation);

  if (view.showTailClips) {
    const blocks = read.blocks.filter(block => block.type !== 'S');
    const {clip} = evidence;
    if (clip) {
      if (read.isNegativeStrand()) blocks.unshift(clip);
      else blocks.push(clip);
    }
    display.blocks = blocks;
    display.scStart = Math.min(read.start, clip?.start ?? read.start);
    const clipEnd = clip ? clip.start + clip.len : read.end;
    display.scLengthOnRef = Math.max(read.end, clipEnd) - display.scStart;
  }

  display.popupData = async (...args) => {
    const data = await read.popupData(...args);
    if (!data?.length) return data;
    const tailDetails = [
      {name: 'Poly(A) tail estimate', value: evidence.estimate === undefined ? 'Unavailable' : `${evidence.estimate} nt`},
    ];
    if (locus.sites.length) tailDetails.push({name: '3′ end group', value: evidence.group});
    if (evidence.position !== undefined) {
      tailDetails.push({name: 'Aligned 3′ end', value: `${read.chr}:${evidence.position.toLocaleString('en-US')}`});
    }
    if (evidence.clip) {
      tailDetails.push({name: 'Observed terminal A run', value: `${evidence.clip.len} bases (RNA orientation)`});
    }
    return [...tailDetails, '<hr/>', ...data];
  };
  return display;
}
