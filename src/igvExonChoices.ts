import type {Browser, Tracks} from 'igv';
import type {Exon} from './featureQueries';
import {exonId, type ExonQuery} from './session';

interface ChoiceFeature {
  chr: string;
  start: number;
  end: number;
  name: string;
  exonId: string;
}

interface ChoiceTrack extends Tracks.Track {
  featureSource: {updateFeatures(features: ChoiceFeature[]): void};
  trackView: {clearCachedFeatures(): void; updateViews(): Promise<void>};
  repaintViews(): void;
}

function featuresForExons(exons: Exon[]): ChoiceFeature[] {
  return exons.map(exon => ({
    chr: exon.chr,
    start: exon.start,
    end: exon.end,
    name: exon.exonNumber ? `Exon ${exon.exonNumber}` : 'Exon',
    exonId: exonId(exon),
  }));
}

export function loadExonChoices(
  browser: Browser, exons: Exon[], ruleFor: (id: string) => ExonQuery | undefined, isDark: () => boolean,
) {
  const features = featuresForExons(exons);
  const config = {
    name: 'Exon choices',
    type: 'annotation',
    format: 'bed',
    order: 0.5,
    displayMode: 'EXPANDED',
    autoHeight: true,
    removable: false,
    searchable: false,
    color: (feature: {chr: string; exonId?: string}) => {
      const rule = feature.exonId && ruleFor(feature.exonId);
      if (isDark()) {
        if (rule === 'included') return '#78c5b8';
        if (rule === 'skipped') return '#efae70';
        return '#747b84';
      }
      if (rule === 'included') return '#0a685a';
      if (rule === 'skipped') return '#a44a12';
      return '#a0a6ac';
    },
    features,
    margin: 27,
    featureHeight: 13,
  } as const;
  // IGV accepts in-memory annotation features, though its types require a URL.
  const loadTrack = browser.loadTrack as unknown as (options: typeof config) => Promise<Tracks.Track>;
  return loadTrack.call(browser, config);
}

export async function updateExonChoices(track: Tracks.Track, exons: Exon[]) {
  const {featureSource, trackView} = track as ChoiceTrack;
  featureSource.updateFeatures(featuresForExons(exons));
  trackView.clearCachedFeatures();
  await trackView.updateViews();
}

export function repaintExonChoices(track: Tracks.Track) {
  (track as ChoiceTrack).repaintViews();
}
