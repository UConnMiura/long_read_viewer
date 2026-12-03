import type {Exon} from './featureQueries';
import type {TailView} from './polyA';

export const sessionVersion = 5;
export const sessionDataset = 'CSNK1D-D7_1A-GRCh38-GENCODE-v43';

export type ExonQuery = 'included' | 'skipped';

export interface ExonRule {
  exon: string;
  query: ExonQuery;
}

export type ExonCombination = {kind: 'exon-combination'; rules: ExonRule[]; pas?: string};

export type ComparisonRecipe =
  | {kind: 'pas'; pas: string}
  | ({kind: 'exon'; pas?: string} & ExonRule)
  | ExonCombination;

export type ComparisonTrack = ComparisonRecipe & {sample: number};
export type SessionTrack = {kind: 'genes' | 'utrs' | 'exon-choices'}
  | {kind: 'original'; sample: number} | ComparisonTrack;

export interface ViewerSession {
  version: typeof sessionVersion;
  dataset: string;
  genome: string;
  loci: string[];
  reversed: boolean;
  tailView: TailView;
  selectedExon?: string;
  selectedPas?: string;
  exonRules: ExonRule[];
  exonChoiceTranscript?: string;
  tracks: SessionTrack[];
}

export function exonId(exon: Exon) {
  return `${exon.transcriptId}:${exon.chr}:${exon.start + 1}-${exon.end}`;
}

export function exonIntervalId(id: string) {
  return id.slice(id.lastIndexOf(':', id.lastIndexOf(':') - 1) + 1);
}

export function sessionTrackKey(track: SessionTrack): string {
  if (track.kind === 'original') return `original:${track.sample}`;
  if (track.kind === 'pas') return `pas:${track.sample}:${track.pas}`;
  if (track.kind === 'exon') return `exon:${track.sample}:${track.query}:${track.pas ?? 'all'}:${track.exon}`;
  if (track.kind === 'exon-combination') {
    const rules = track.rules.map(({exon, query}) => `${exonIntervalId(exon)}:${query}`).sort();
    return `exon-combination:${track.sample}:${track.pas ?? 'all'}:${rules.join('|')}`;
  }
  return track.kind;
}

export function captureLoci(loci: string | string[]): string[] {
  // IGV's reference frames can have fractional bounds after panning.
  return (Array.isArray(loci) ? loci : [loci]).map(locus => {
    const [chr, coordinates = ''] = locus.split(':');
    const [start, end] = coordinates.replaceAll(',', '').split('-').map(Number);
    return `${chr}:${Math.floor(start)}-${Math.round(end)}`;
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseSession(
  text: string,
  exonIds: ReadonlySet<string>,
  pasIds: ReadonlySet<string>,
  context: {
    dataset: string; genome: string; hasPas: boolean; chromosomeLength(chr: string): number | undefined;
    transcriptIds: ReadonlySet<string>; sampleCount: number;
  },
): ViewerSession {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('This file is not a valid JSON session.');
  }
  if (!isObject(input) || ![1, 2, 3, 4, sessionVersion].some(version => version === input.version)) {
    throw new Error('This file uses an unsupported viewer session version.');
  }
  if (input.dataset !== context.dataset || input.genome !== context.genome) {
    throw new Error('Load the dataset and gene used to save this session, then reopen it.');
  }

  function validLocus(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const coordinates = /^([^:\s]+):(\d+)-(\d+)$/.exec(value);
    if (!coordinates) return false;
    const [, chr, first, last] = coordinates;
    const start = Number(first);
    const end = Number(last);
    return start >= 1 && Number.isSafeInteger(end) && end >= start
      && end <= (context.chromosomeLength(chr) ?? Infinity);
  }
  if (!Array.isArray(input.loci) || input.loci.length === 0 || !input.loci.every(validLocus)) {
    throw new Error('This session contains an invalid genomic location.');
  }

  const view = input.tailView;
  if (!isObject(view) || (view.order !== 'position' && view.order !== 'pas' && view.order !== 'tail')
      || (view.order === 'pas' && !context.hasPas) || typeof view.showTailClips !== 'boolean') {
    throw new Error('This session contains invalid read display settings.');
  }

  function reference(value: unknown, ids: ReadonlySet<string>, label: string): string {
    if (typeof value !== 'string' || !ids.has(value)) {
      throw new Error(`This session references an unknown ${label}.`);
    }
    return value;
  }
  const selectedExon = input.selectedExon === undefined ? undefined : reference(input.selectedExon, exonIds, 'exon');
  const selectedPas = input.selectedPas === undefined ? undefined : reference(input.selectedPas, pasIds, 'PAS');

  function parseRules(value: unknown, minimum: number): ExonRule[] {
    if (!Array.isArray(value) || value.length < minimum) {
      throw new Error('This session contains an invalid exon combination.');
    }
    const rules = value.map((rule: unknown): ExonRule => {
      if (!isObject(rule) || (rule.query !== 'included' && rule.query !== 'skipped')) {
        throw new Error('This session contains an invalid exon rule.');
      }
      return {exon: reference(rule.exon, exonIds, 'exon'), query: rule.query};
    });
    if (new Set(rules.map(rule => exonIntervalId(rule.exon))).size !== rules.length) {
      throw new Error('This session has multiple rules for the same exon interval.');
    }
    return rules;
  }

  const version = input.version;
  if (version === sessionVersion && typeof input.reversed !== 'boolean') {
    throw new Error('This session contains an invalid display direction.');
  }
  const exonRules = version === 1 ? [] : parseRules(input.exonRules, 0);
  const exonChoiceTranscript = version === 1 || input.exonChoiceTranscript === undefined
    ? undefined : reference(input.exonChoiceTranscript, context.transcriptIds, 'transcript');
  if (!Array.isArray(input.tracks)) throw new Error('This session is missing its track list.');
  function sampleIndex(track: Record<string, unknown>) {
    const sample = version === 4 || version === sessionVersion ? track.sample : 0;
    if (typeof sample !== 'number' || !Number.isInteger(sample) || sample < 0 || sample >= context.sampleCount) {
      throw new Error('This session references an unknown BAM sample.');
    }
    return sample;
  }
  const tracks: SessionTrack[] = input.tracks.map((track: unknown) => {
    if (isObject(track)) {
      switch (track.kind) {
        case 'genes':
          return {kind: track.kind};
        case 'original':
          return {kind: track.kind, sample: sampleIndex(track)};
        case 'utrs':
          if (context.hasPas) return {kind: 'utrs'};
          break;
        case 'exon-choices':
          if (version !== 1 && exonChoiceTranscript) return {kind: 'exon-choices'};
          break;
        case 'pas':
          return {kind: 'pas', pas: reference(track.pas, pasIds, 'PAS'), sample: sampleIndex(track)};
        case 'exon-combination':
          if (version !== 1) {
            const rules = parseRules(track.rules, 2);
            const pas = version !== 2 && track.pas !== undefined
              ? reference(track.pas, pasIds, 'PAS') : undefined;
            return {kind: 'exon-combination', rules, pas, sample: sampleIndex(track)};
          }
          break;
        case 'exon':
          if (track.query === 'included' || track.query === 'skipped') {
            return {kind: 'exon', query: track.query, exon: reference(track.exon, exonIds, 'exon'),
              pas: track.pas === undefined ? undefined : reference(track.pas, pasIds, 'PAS'), sample: sampleIndex(track)};
          }
      }
    }
    throw new Error('This session contains an invalid track recipe.');
  });
  const trackKeys = new Set(tracks.map(sessionTrackKey));
  const originalCount = tracks.filter(track => track.kind === 'original').length;
  if (trackKeys.size !== tracks.length || !trackKeys.has('genes') || originalCount !== context.sampleCount) {
    throw new Error('This session has duplicate tracks or is missing an original track.');
  }

  return {
    version: sessionVersion, dataset: context.dataset, genome: context.genome, loci: input.loci,
    reversed: version === sessionVersion && input.reversed === true,
    tailView: {order: view.order, showTailClips: view.showTailClips},
    selectedExon, selectedPas, exonRules, exonChoiceTranscript, tracks,
  };
}
