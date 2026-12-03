import type {Dataset} from './dataset';
import type {Interval, Exon} from './featureQueries';
import type {ViewerSession} from './session';

export interface LocusPackage {
  version: 1;
  locus: Interval;
  chromosomeLength: number;
  geneName: string;
  strand?: '+' | '-';
  featureLabelField: string;
  sequence: string;
  annotation: string;
  transcripts: [string, Exon[]][];
  bed?: string;
  pas?: string;
  demoPas?: boolean;
  samples: {name: string; filename: string; bam: string; index: string; empty?: boolean}[];
  session: ViewerSession;
}

export function locusString({chr, start, end}: Interval) {
  return `${chr}:${start + 1}-${end}`;
}

export function parseLocus(locus: string): Interval | undefined {
  const match = /^([^:\s]+):([\d,]+)-([\d,]+)$/.exec(locus);
  if (!match) return;
  const start = Number(match[2].replaceAll(',', '')) - 1;
  const end = Number(match[3].replaceAll(',', ''));
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start) {
    return {chr: match[1], start, end};
  }
}

export function intervalFasta(data: Pick<LocusPackage, 'locus' | 'sequence' | 'chromosomeLength'>) {
  return `>${locusString(data.locus)} @len=${data.chromosomeLength}\n${data.sequence.match(/.{1,60}/g)?.join('\n')}\n`;
}

function decode(text: string) {
  return Uint8Array.from(atob(text), character => character.charCodeAt(0));
}

export function embeddedDataset(): Dataset | undefined {
  const element = document.querySelector('#locus-package');
  if (!element?.textContent) return;
  const data = JSON.parse(element.textContent) as LocusPackage;
  if (data.version !== 1 || !data.samples.length || data.sequence.length !== data.locus.end - data.locus.start) {
    throw new Error('The shared locus package is incomplete.');
  }
  const {locus, strand, geneName, session} = data;
  return {
    id: session.dataset,
    description: `${session.genome} · Shared locus · ${locusString(locus)}`,
    reference: {
      id: session.genome, name: `${session.genome} shared locus`,
      fastaURL: `data:text/plain;base64,${btoa(intervalFasta(data))}`,
      wholeGenomeView: false,
    },
    model: {locus: {...locus, strand}, geneName, exonsByTranscript: new Map(data.transcripts)},
    annotation: new File([data.annotation || '##format: gtf\n'], 'annotation.gtf', {type: 'text/plain'}),
    featureLabelField: data.featureLabelField,
    samples: data.samples.map(sample => ({
      name: sample.name,
      bam: new File([decode(sample.bam)], sample.filename),
      index: new File([decode(sample.index)], `${sample.filename}.bai`),
      empty: sample.empty,
    })),
    shared: {session, bed: data.bed, pas: data.pas, demoPas: Boolean(data.demoPas)},
  };
}

interface SharedBrowser {
  search(input: string | string[]): Promise<boolean>;
  updateViews(...args: unknown[]): Promise<void>;
  calculateViewportWidth(columns: number): number;
  referenceFrameList: {chr: string; start: number; end: number; bpPerPixel: number}[];
}

export function limitSharedNavigation(browser: unknown, bounds: Interval) {
  const viewer = browser as SharedBrowser;
  const search = viewer.search.bind(viewer);
  const update = viewer.updateViews.bind(viewer);
  viewer.search = input => {
    const requested = typeof input === 'string' ? parseLocus(input.trim()) : undefined;
    if (!requested || requested.chr !== bounds.chr) return Promise.resolve(false);
    const start = Math.max(bounds.start, requested.start);
    const end = Math.min(bounds.end, requested.end);
    return start < end ? search(locusString({chr: bounds.chr, start, end})) : Promise.resolve(false);
  };
  viewer.updateViews = (...args) => {
    const width = viewer.calculateViewportWidth(viewer.referenceFrameList.length);
    if (width > 0) {
      for (const frame of viewer.referenceFrameList) {
        const span = Math.min(bounds.end - bounds.start, frame.bpPerPixel * width);
        frame.bpPerPixel = span / width;
        frame.start = Math.min(bounds.end - span, Math.max(bounds.start, frame.start));
        frame.end = frame.start + span;
      }
    }
    return update(...args);
  };
}
