import type {Tracks} from 'igv';

interface UtrFeature {
  name?: string;
  pasId?: string;
  row?: number;
  exons?: {start: number; end: number}[];
}

interface AnnotationTrack {
  render(feature: UtrFeature, start: number, scale: number, height: number,
    ctx: CanvasRenderingContext2D, options: {pixelWidth: number}): void;
  getColorForFeature(feature: UtrFeature): string;
  repaintViews(): void;
  displayMode: string;
  margin: number;
  expandedRowHeight: number;
  squishedRowHeight: number;
}

// IGV interprets a zero-width BED12 CDS as a one-pixel coding box. Mark
// every block as UTR for display and leave the downloadable BED intact.
export function styleUtrTrack(track: Tracks.Track, selectedPas: () => string | undefined,
  displayLabel: (id: string) => string | undefined, isDark: () => boolean,
) {
  const annotation = track as unknown as AnnotationTrack;
  const render = annotation.render.bind(annotation);
  const color = annotation.getColorForFeature.bind(annotation);
  const isSelected = (feature: UtrFeature) =>
    feature.name !== undefined && (feature.pasId ?? feature.name) === selectedPas();

  annotation.getColorForFeature = feature => isSelected(feature) ? (isDark() ? '#78c5b8' : '#08685b') : color(feature);
  annotation.render = (feature, start, scale, height, ctx, options) => {
    if (isSelected(feature) && annotation.displayMode !== 'COLLAPSED') {
      const rowHeight = annotation.displayMode === 'SQUISHED'
        ? annotation.squishedRowHeight : annotation.expandedRowHeight;
      const top = annotation.margin + (feature.row ?? 0) * rowHeight - 4;
      ctx.save();
      ctx.fillStyle = isDark() ? '#183833' : '#e0f4ef';
      ctx.fillRect(0, top, options.pixelWidth, rowHeight);
      ctx.restore();
    }

    const display: UtrFeature = Object.create(feature);
    display.exons = feature.exons?.map(exon => ({...exon, utr: true}));
    if (feature.name) {
      display.pasId = feature.name;
      display.name = displayLabel(feature.name) ?? feature.name;
    }
    render(display, start, scale, height, ctx, options);
  };

  annotation.repaintViews();
  return () => annotation.repaintViews();
}
