import type {Browser, Tracks} from 'igv';
import type {Interval} from './featureQueries';
import {polyAGroups, polyAGroupBy, polyATailLength, tailDisplayRead,
  type PolyALocus, type TailAlignment, type TailView} from './polyA';

type Track = Tracks.Track;
type AlignmentConfig = Parameters<Browser['loadTrack']>[0];

interface AlignmentContainer extends Interval {
  constructor: new (chr: string, start: number, end: number,
    options: {samplingDepth: number}) => AlignmentContainer;
  coverageMap: {refSeq?: string};
  sequence?: string;
  alignments: TailAlignment[];
  packedGroups?: Map<string, {rows: {alignments: TailAlignment[]}[]}>;
  pack(settings: AlignmentDisplay): void;
  sortRows(options: unknown): void;
  allAlignments(): TailAlignment[];
  push(read: TailAlignment): void;
  finish(): void;
}

type GetAlignments = (chr: string, start: number, end: number) => Promise<AlignmentContainer>;

interface AlignmentDisplay {
  viewAsPairs?: boolean;
  expectedPairOrientation?: string;
  groupBy?: string;
  displayMode: string;
  showSoftClips: boolean;
}

interface BamTrack extends Track {
  alignmentTrack: AlignmentDisplay & {
    browser: {
      on(event: 'locuschange', handler: () => void): void;
      off(event: 'locuschange', handler: () => void): void;
      isTrackPanning(): boolean;
    };
    _locusChange(): void;
    repackAlignments(): void;
  };
  featureSource: {
    getAlignments: GetAlignments;
    bamReader: {getHeader?(): Promise<{chrNames: string[]}>; header?: {chrNames: string[]}};
  };
  trackView: {updateViews(): Promise<void>; clearCachedFeatures(): void};
  getCachedAlignmentContainers(): unknown[];
}

interface TrackBuilder {
  createTrack(config: AlignmentConfig): Promise<BamTrack | undefined>;
  addTrack(track: BamTrack): Promise<BamTrack>;
}

export type LocalBamConfig = Omit<Tracks.TrackCommonOptions, 'indexURL'> & Tracks.AlignmentTrackOptions & {
  type: 'alignment'; format: 'bam'; url: string | File; indexURL: string | File;
};

export function localBamConfig(config: LocalBamConfig) {
  // IGV reads selected File objects directly, using Blob slices for indexed BAM ranges.
  return config as unknown as AlignmentConfig;
}

export async function bamChromosomes(track: Track) {
  const reader = (track as BamTrack).featureSource.bamReader;
  return (await reader.getHeader?.() ?? reader.header)?.chrNames ?? [];
}

export function countLoadedAlignments(track: Track) {
  const [cached] = (track as BamTrack).getCachedAlignmentContainers();
  // IGV returns an empty feature array when a viewport has no alignment cache.
  if (cached && typeof cached === 'object' && 'allAlignments' in cached
      && typeof cached.allAlignments === 'function') {
    return (cached as AlignmentContainer).allAlignments().length;
  }
}

// IGV 3.8.10 has no public BAM predicate. Install one on each comparison
// track before adding it, so IGV renders only matching reads from the start.
export function createComparisonTrackAdder(browser: Browser, originalTrack: Track) {
  const builder = browser as unknown as TrackBuilder;
  const source = (originalTrack as BamTrack).featureSource;
  const readAlignments = source.getAlignments.bind(source);
  let lastRequest: {key: string; result: Promise<AlignmentContainer>} | undefined;

  return async (config: AlignmentConfig, matches: (read: TailAlignment) => boolean,
    prepare: (track: Track) => void) => {
    const track = await builder.createTrack(config);
    if (!track) throw new Error('Could not create the read comparison track.');

    let counts: {shown: number; total: number} | undefined;
    track.featureSource.getAlignments = async (chr, start, end) => {
      const key = `${chr}:${start}-${end}`;
      if (lastRequest?.key !== key) {
        const result = readAlignments(chr, start, end);
        lastRequest = {key, result};
        void result.catch(() => {
          if (lastRequest?.result === result) lastRequest = undefined;
        });
      }

      const original = await lastRequest.result;
      const reads = original.allAlignments();
      const filtered = new original.constructor(original.chr, original.start, original.end,
        {samplingDepth: 1000});
      let shown = 0;
      for (const read of reads) {
        if (matches(read)) {
          filtered.push(read);
          shown++;
        }
      }

      filtered.finish();
      filtered.sequence = original.sequence;
      filtered.coverageMap.refSeq = original.coverageMap.refSeq;
      counts = {shown, total: reads.length};
      return filtered;
    };

    try {
      prepare(track);
      await builder.addTrack(track);
      await track.trackView.updateViews();
    } catch (error) {
      browser.removeTrack(track);
      throw error;
    }

    return {track, counts};
  };
}

function sortByTailLength(container: AlignmentContainer, view: TailView, groups?: string[]) {
  if (!container.packedGroups || view.order === 'position') return;
  if (view.order === 'pas' && groups) {
    container.packedGroups = new Map(groups.flatMap(name => {
      const group = container.packedGroups?.get(name);
      return group ? [[name, group]] : [];
    }));
  }
  for (const group of container.packedGroups.values()) {
    group.rows.sort((a, b) =>
      (polyATailLength(b.alignments[0]) ?? -1) - (polyATailLength(a.alignments[0]) ?? -1));
  }
}

export function addTailView(track: Track, locus: PolyALocus, getView: () => TailView, fixedPas = false) {
  const {featureSource, alignmentTrack} = track as BamTrack;
  const {browser, _locusChange: nativeLocusChange} = alignmentTrack;
  const groups = fixedPas ? undefined : polyAGroups(locus);
  const load = featureSource.getAlignments.bind(featureSource);
  let previousOrder: Pick<AlignmentDisplay, 'groupBy'> | undefined;
  let previousClips: boolean | undefined;

  const configure = ({order, showTailClips}: TailView) => {
    if (order !== 'position') {
      previousOrder ??= {groupBy: alignmentTrack.groupBy};
      alignmentTrack.groupBy = order === 'pas' && !fixedPas ? polyAGroupBy : undefined;
    } else if (previousOrder) {
      Object.assign(alignmentTrack, previousOrder);
      previousOrder = undefined;
    }

    if (showTailClips) {
      previousClips ??= alignmentTrack.showSoftClips;
      alignmentTrack.showSoftClips = true;
    } else if (previousClips !== undefined) {
      alignmentTrack.showSoftClips = previousClips;
      previousClips = undefined;
    }
  };
  configure(getView());

  // IGV normally repacks on a locus change only in Full mode. Sorted
  // tracks also need that refresh when their rows are displayed squished.
  browser.off('locuschange', nativeLocusChange);
  alignmentTrack._locusChange = () => {
    if (getView().order !== 'position' && alignmentTrack.displayMode !== 'FULL' && !browser.isTrackPanning()) {
      alignmentTrack.repackAlignments();
    } else {
      nativeLocusChange();
    }
  };
  browser.on('locuschange', alignmentTrack._locusChange);

  featureSource.getAlignments = async (chr, start, end) => {
    const container = await load(chr, start, end);
    const view = getView();
    configure(view);
    container.alignments = container.allAlignments().map(read => tailDisplayRead(read, locus, view));
    // IGV's soft-clip drawing expects a string even without a reference FASTA.
    container.sequence ??= '';
    const pack = container.pack.bind(container);
    if (view.order !== 'position' || view.showTailClips) {
      container.pack = () => {
        configure(view);
        // Sorting needs one read per row. Use that packing without changing
        // the display mode IGV uses to size and paint the rows.
        if (view.order === 'position') {
          pack(alignmentTrack);
        } else {
          const {viewAsPairs, showSoftClips, expectedPairOrientation, groupBy} = alignmentTrack;
          pack({viewAsPairs, showSoftClips, expectedPairOrientation, groupBy, displayMode: 'FULL'});
        }
        sortByTailLength(container, view, groups);
      };
    }
    if (view.order !== 'position') container.sortRows = () => {};
    return container;
  };
}

export async function refreshReadTracks(browser: Browser, tracks: Iterable<Track>) {
  for (const track of tracks) (track as BamTrack).trackView.clearCachedFeatures();
  await (browser as unknown as {updateViews(): Promise<void>}).updateViews();
}
