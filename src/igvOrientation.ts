import type {Browser} from 'igv';

interface Frame {
  chr: string;
  start: number;
  end: number;
  bpPerPixel: number;
  shiftPixels(pixels: number, width: number, clamp: boolean): boolean;
  clampStart(width: number): void;
}

interface ClickState {
  genomicLocation: number;
  canvasX: number;
}

interface Viewport {
  viewportElement: HTMLElement;
  referenceFrame: Frame;
  canvas?: HTMLCanvasElement & {_data?: {pixelShift: number; pixelWidth: number}};
  draw(options: {context: CanvasRenderingContext2D; pixelWidth: number}, ...features: unknown[]): void;
  repaint(): void;
  shift(): void;
  createClickState(event: MouseEvent): ClickState | undefined;
  rulerSweeper?: {rulerSweeper: HTMLElement};
  tooltip?: HTMLElement;
  mouseMove?(event: Pick<MouseEvent, 'clientX' | 'clientY'>): unknown;
}

interface IgvBrowser {
  trackViews: {viewports: Viewport[]}[];
  addTrack(...args: unknown[]): Promise<unknown>;
  updateViews(...args: unknown[]): Promise<void>;
  repaintViews(): void;
  calculateViewportWidth(columns: number): number;
  referenceFrameList: Frame[];
  minimumBases(): number;
  zoomWithScaleFactor(scale: number, center?: number, frame?: Frame): Promise<void>;
  roiManager: {updateUserDefinedROISet(interval: {chr: string; start: number; end: number}): void};
}

// Reflect geometry but draw each label upright within its original text bounds.
function drawReversed(ctx: CanvasRenderingContext2D, width: number, draw: () => void) {
  const {fillText, strokeText} = ctx;
  function upright(render: typeof fillText): typeof fillText {
    return (text, x, y, maxWidth) => {
      const width = Math.min(maxWidth ?? Infinity, ctx.measureText(text).width);
      const align = ctx.textAlign;
      const rtl = ctx.direction === 'rtl';
      const offset = align === 'center' ? 0
        : align === 'right' || (align === 'start' && rtl) || (align === 'end' && !rtl) ? -width : width;
      ctx.save();
      ctx.translate(2 * x + offset, 0);
      ctx.scale(-1, 1);
      if (maxWidth === undefined) render.call(ctx, text, x, y);
      else render.call(ctx, text, x, y, maxWidth);
      ctx.restore();
    };
  }

  ctx.save();
  ctx.translate(width, 0);
  ctx.scale(-1, 1);
  ctx.fillText = upright(fillText);
  ctx.strokeText = upright(strokeText);
  try {
    draw();
  } finally {
    ctx.fillText = fillText;
    ctx.strokeText = strokeText;
    ctx.restore();
  }
}

// IGV 3.8.10 fetches and packs ascending intervals. Keep those coordinates
// intact and reflect only viewport drawing and pointer-to-genome mapping.
export function installOrientation(browser: Browser) {
  const viewer = browser as unknown as IgvBrowser;
  const viewports = new WeakSet<Viewport>();
  const frames = new WeakSet<Frame>();
  let reversed = false;
  let cancelSweep: (() => void) | undefined;
  const flipped = (frame: Frame) => reversed && frame.chr.toLowerCase() !== 'all';

  function installRuler(viewport: Viewport, indicator: HTMLElement) {
    const element = viewport.viewportElement;
    const mouseMove = viewport.mouseMove?.bind(viewport);
    if (mouseMove) {
      viewport.mouseMove = event => {
        if (!flipped(viewport.referenceFrame)) return mouseMove(event);
        const {left, right, width} = element.getBoundingClientRect();
        const result = mouseMove({clientX: left + right - event.clientX, clientY: event.clientY});
        const tooltip = viewport.tooltip;
        if (tooltip && result) {
          tooltip.style.left = `${Math.max(0, Math.min(event.clientX - left, width - (tooltip.firstElementChild?.clientWidth ?? 0)))}px`;
        }
        return result;
      };
    }

    element.addEventListener('mousedown', event => {
      const {referenceFrame: frame} = viewport;
      if (!flipped(frame) || event.button !== 0 || (event.target as Element).tagName !== 'CANVAS') return;
      event.stopImmediatePropagation();
      cancelSweep?.();
      const drag = new AbortController();
      const {left, width} = element.getBoundingClientRect();
      const anchor = event.clientX - left;
      const x = (event: MouseEvent) => Math.max(0, Math.min(width, event.clientX - left));
      indicator.style.display = 'block';
      indicator.style.backgroundColor = event.shiftKey ? 'rgba(80, 125, 180, .25)' : 'rgba(0, 0, 0, .12)';
      indicator.style.left = `${anchor}px`;
      indicator.style.width = '1px';
      cancelSweep = () => {
        indicator.style.display = 'none';
        drag.abort();
        cancelSweep = undefined;
      };
      const options = {signal: drag.signal};
      document.addEventListener('mousemove', event => {
        const pointer = x(event);
        indicator.style.left = `${Math.min(anchor, pointer)}px`;
        indicator.style.width = `${Math.abs(anchor - pointer)}px`;
      }, options);
      document.addEventListener('mouseup', event => {
        cancelSweep?.();
        const pointer = x(event);
        if (Math.abs(anchor - pointer) <= 1 || !element.isConnected) return;
        const start = Math.floor(frame.start + (width - Math.max(anchor, pointer)) * frame.bpPerPixel);
        const end = Math.floor(frame.start + (width - Math.min(anchor, pointer)) * frame.bpPerPixel);
        if (event.shiftKey) {
          viewer.roiManager.updateUserDefinedROISet({chr: frame.chr, start, end});
        } else {
          const span = Math.max(viewer.minimumBases(), end - start);
          frame.bpPerPixel = span / width;
          frame.start = Math.round((start + end - span) / 2);
          frame.clampStart(width);
          frame.end = frame.start + span;
          void viewer.updateViews(frame);
        }
      }, options);
      window.addEventListener('blur', cancelSweep, options);
    }, true);
  }

  function syncViewports() {
    for (const {viewports: tracks} of viewer.trackViews) {
      for (const viewport of tracks) {
        const {referenceFrame: frame} = viewport;
        if (!frames.has(frame)) {
          frames.add(frame);
          const shiftPixels = frame.shiftPixels.bind(frame);
          frame.shiftPixels = (pixels, width, clamp) => shiftPixels(flipped(frame) ? -pixels : pixels, width, clamp);
        }
        if (viewports.has(viewport)) continue;
        viewports.add(viewport);
        const draw = viewport.draw.bind(viewport);
        const repaint = viewport.repaint.bind(viewport);
        const shift = viewport.shift.bind(viewport);
        const clickState = viewport.createClickState.bind(viewport);
        const isFlipped = () => flipped(viewport.referenceFrame);
        function positionCanvas() {
          const {canvas, viewportElement} = viewport;
          const data = canvas?._data;
          if (canvas && data && isFlipped()) {
            canvas.style.left = `${viewportElement.clientWidth - data.pixelWidth - data.pixelShift}px`;
          }
        }
        viewport.draw = (options, ...features) => {
          if (isFlipped()) drawReversed(options.context, options.pixelWidth, () => draw(options, ...features));
          else draw(options, ...features);
        };
        viewport.repaint = () => { repaint(); positionCanvas(); };
        viewport.shift = () => { shift(); positionCanvas(); };
        viewport.createClickState = event => {
          const state = clickState(event);
          if (state && isFlipped()) {
            const {viewportElement, referenceFrame, canvas} = viewport;
            const offset = event.clientX - viewportElement.getBoundingClientRect().left;
            state.genomicLocation = referenceFrame.start + (viewportElement.clientWidth - offset) * referenceFrame.bpPerPixel;
            state.canvasX = canvas!.getBoundingClientRect().width - state.canvasX;
          }
          return state;
        };
        if (viewport.rulerSweeper) installRuler(viewport, viewport.rulerSweeper.rulerSweeper);
      }
    }
  }

  const addTrack = viewer.addTrack.bind(viewer);
  viewer.addTrack = async (...args) => {
    const track = await addTrack(...args);
    syncViewports();
    return track;
  };
  const updateViews = viewer.updateViews.bind(viewer);
  viewer.updateViews = (...args) => {
    syncViewports();
    return updateViews(...args);
  };
  const zoom = viewer.zoomWithScaleFactor.bind(viewer);
  viewer.zoomWithScaleFactor = (scale, center, frame) => {
    // IGV supplies both a frame and an explicit center for viewport double-clicks.
    if (center !== undefined && frame && flipped(frame)) {
      const width = viewer.calculateViewportWidth(viewer.referenceFrameList.length);
      center = 2 * frame.start + width * frame.bpPerPixel - center;
    }
    return zoom(scale, center, frame);
  };
  syncViewports();

  return {
    get reversed() { return reversed; },
    setReversed(value: boolean) {
      if (reversed === value) return;
      cancelSweep?.();
      reversed = value;
      syncViewports();
      viewer.repaintViews();
    },
    dispose() { cancelSweep?.(); },
  };
}
