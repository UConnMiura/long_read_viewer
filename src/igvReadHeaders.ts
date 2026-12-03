import type {Browser, Tracks} from 'igv';
import headerCSS from './igvReadHeaders.css?inline';

interface ReadViewport {
  viewportElement: HTMLElement;
  trackLabelElement: HTMLElement;
  getContentTop(): number;
}

interface ReadTrackView {
  axis?: HTMLElement;
  viewports: ReadViewport[];
  sampleInfoViewport: {viewport: HTMLElement};
  sampleNameViewport: {viewport: HTMLElement};
  outerScroll: HTMLElement;
  innerScroll?: HTMLElement;
  dragHandle: HTMLElement;
  gearContainer: HTMLElement;
  maxViewportContentHeight(): number;
  setTop(top: number): void;
  updateScrollbar(): void;
  moveScroller(delta: number): void;
  scrollByPixels(delta: number): void;
}

function installScrollbar(view: ReadTrackView) {
  const rail = view.outerScroll;
  const thumb = view.innerScroll;
  if (!thumb) return;
  thumb.title = 'Drag to scroll reads';

  function dimensions() {
    const viewport = view.viewports[0];
    const height = viewport.viewportElement.clientHeight;
    const content = view.maxViewportContentHeight();
    const extent = Math.max(0, content - height);
    const thumbHeight = extent && height > 1
      ? Math.min(height - 1, Math.max(28, Math.round(height * height / content))) : 0;
    return {height, extent, thumbHeight, travel: thumbHeight ? height - thumbHeight : 0};
  }

  function setOffset(offset: number, {extent, travel}: ReturnType<typeof dimensions>) {
    const top = Math.round(Math.max(0, Math.min(extent, offset)));
    if (view.viewports[0].getContentTop() !== top) view.setTop(top);
    thumb!.style.top = `${extent ? top * travel / extent : 0}px`;
  }

  view.updateScrollbar = () => {
    const size = dimensions();
    rail.style.height = `${size.height}px`;
    rail.classList.toggle('read-track-scrollbar', Boolean(size.thumbHeight));
    thumb.style.display = size.thumbHeight ? 'block' : 'none';
    thumb.style.height = `${size.thumbHeight}px`;
    setOffset(view.viewports[0].getContentTop(), size);
  };
  view.moveScroller = delta => {
    const size = dimensions();
    if (delta && size.travel) {
      setOffset(view.viewports[0].getContentTop() + delta * size.extent / size.travel, size);
    }
  };
  view.scrollByPixels = delta => {
    setOffset(view.viewports[0].getContentTop() + delta, dimensions());
  };
  view.updateScrollbar();
}

export function installReadTrackHeaders(browser: Browser) {
  const {columnContainer} = browser as unknown as {columnContainer: HTMLElement};
  // IGV renders in its own shadow root, including its native label styles.
  const root = columnContainer.getRootNode();
  const style = document.createElement('style');
  style.textContent = headerCSS;
  (root instanceof ShadowRoot ? root : document.head).append(style);
  const headers = new Map<HTMLElement, HTMLDivElement>();
  const styledScrollbars = new WeakSet<ReadTrackView>();

  function syncHeaders() {
    const liveCells = new Set<HTMLElement>();

    function placeHeader(cell: HTMLElement | undefined, hidden: boolean, label?: HTMLElement) {
      if (!cell || !columnContainer.contains(cell)) return;
      liveCells.add(cell);
      let header = headers.get(cell);
      if (!header) {
        header = document.createElement('div');
        header.className = label ? 'read-track-header read-track-title' : 'read-track-header';
        headers.set(cell, header);
      }
      header.hidden = hidden;
      if (header.nextElementSibling !== cell) cell.before(header);
      if (label && label.parentElement !== header) header.append(label);
    }

    for (const track of browser.findTracks('type', 'alignment')) {
      const {trackView} = track as Tracks.Track & {trackView?: ReadTrackView};
      if (!trackView?.viewports.length) continue;
      if (!styledScrollbars.has(trackView)) {
        installScrollbar(trackView);
        styledScrollbars.add(trackView);
      }
      const label = trackView.viewports[0].trackLabelElement;
      const hidden = !label || label.style.display === 'none';

      // IGV lays out each track across separate columns. Match the title row
      // in those columns so the axes and controls stay lined up with the data.
      for (const cell of [
        trackView.axis, trackView.sampleInfoViewport.viewport, trackView.sampleNameViewport.viewport,
        trackView.outerScroll, trackView.dragHandle, trackView.gearContainer,
      ]) {
        placeHeader(cell, hidden);
      }
      for (const viewport of trackView.viewports) {
        placeHeader(viewport.viewportElement, hidden, viewport.trackLabelElement);
      }
    }

    for (const [cell, header] of headers) {
      if (!liveCells.has(cell)) {
        header.remove();
        headers.delete(cell);
      }
    }
  }

  // Track insertion, removal, ordering and locus changes can rebuild the
  // native viewport cells. Move the original label with its viewport.
  const observer = new MutationObserver(records => {
    if (records.some(({target, type}) => type === 'childList'
      ? target === columnContainer || target.parentNode === columnContainer
      : target instanceof HTMLElement && target.classList.contains('igv-track-label'))) {
      syncHeaders();
    }
  });
  observer.observe(columnContainer, {subtree: true, childList: true, attributes: true, attributeFilter: ['style']});
  syncHeaders();
  return () => {
    observer.disconnect();
    style.remove();
  };
}
