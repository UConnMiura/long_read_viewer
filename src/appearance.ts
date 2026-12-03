import type {Browser, Tracks} from 'igv';
import themeCSS from './igvAppearance.css?inline';

interface Colors {light: string; dark: string}

export const trackColors = {
  original: {light: '#527da4', dark: '#86b4df'},
  genes: {light: '#666666', dark: '#b3b3b3'},
  combined: {light: '#176b65', dark: '#78c5b8'},
  included: {light: '#218279', dark: '#78c5b8'},
  skipped: {light: '#a26229', dark: '#efae70'},
  pas: {light: '#5b4b99', dark: '#b9a8f0'},
};

export function setupAppearance(host: HTMLElement) {
  const darkMode = document.querySelector<HTMLInputElement>('#dark-mode')!;
  const background = document.querySelector<HTMLInputElement>('#background-file')!;
  const removeBackground = document.querySelector<HTMLButtonElement>('#clear-background')!;
  const status = document.querySelector('#appearance-status')!;
  const changes = new EventTarget();
  const themeKey = 'long-read-viewer.theme';
  let url: string | undefined;
  let revision = 0;

  function readSetting(key: string) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function writeSetting(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* Local-file storage can be unavailable. */ }
  }

  function applyTheme() {
    document.documentElement.dataset.theme = darkMode.checked ? 'dark' : 'light';
    writeSetting(themeKey, document.documentElement.dataset.theme);
    changes.dispatchEvent(new Event('change'));
  }

  function setBackground(next?: string) {
    if (url) URL.revokeObjectURL(url);
    url = next;
    if (next) host.style.setProperty('--lrv-background', `url("${next}")`);
    else host.style.removeProperty('--lrv-background');
    host.toggleAttribute('data-background', Boolean(next));
    removeBackground.hidden = !next;
    changes.dispatchEvent(new Event('change'));
  }

  darkMode.checked = readSetting(themeKey) === 'dark';
  applyTheme();
  darkMode.addEventListener('change', applyTheme);
  removeBackground.addEventListener('click', () => {
    revision++;
    setBackground();
    status.textContent = 'Track background removed.';
  });
  background.addEventListener('change', async () => {
    const file = background.files?.[0];
    background.value = '';
    if (!file) return;
    const current = ++revision;
    status.textContent = 'Preparing track background…';
    let pending: string | undefined;
    try {
      const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const blob = pdf ? await (await import('./pdfBackground')).pdfBackground(file) : file;
      if (!pdf && !/\.(jpe?g|png|webp)$/i.test(file.name)) throw new Error('Unsupported image');
      pending = URL.createObjectURL(blob);
      const image = new Image();
      image.src = pending;
      await image.decode();
      if (current !== revision) return;
      setBackground(pending);
      pending = undefined;
      status.textContent = `Track background set to ${file.name}${pdf ? ' (first page)' : ''}.`;
    } catch {
      if (current === revision) status.textContent = `Could not open ${file.name} as a track background.`;
    } finally {
      if (pending) URL.revokeObjectURL(pending);
    }
  });

  return {
    get dark() { return darkMode.checked; },
    get background() { return Boolean(url); },
    changes,
  };
}

interface TrackDrawing extends Tracks.Track {
  color?: string;
  alignmentTrack?: {color?: string; deletionColor: string; deletionTextColor: string};
  coverageTrack?: {color?: string};
  draw(options: {context: CanvasRenderingContext2D; pixelTop: number; pixelWidth: number; pixelHeight: number}): void;
}

export function installTrackAppearance(browser: Browser, appearance: ReturnType<typeof setupAppearance>) {
  const {columnContainer, repaintViews} = browser as unknown as {
    columnContainer: HTMLElement; repaintViews(): void;
  };
  const style = document.createElement('style');
  style.textContent = themeCSS;
  const root = columnContainer.getRootNode() as ShadowRoot;
  root.append(style);
  const logo = root.querySelector('.igv-logo');
  if (logo) {
    logo.textContent = 'LRV';
    logo.setAttribute('role', 'img');
    logo.setAttribute('aria-label', 'Long Read Viewer');
    logo.setAttribute('title', 'Long Read Viewer');
  }
  const setTheme = () => root.host.toggleAttribute('data-lrv-dark', appearance.dark);
  setTheme();
  const styled = new WeakMap<Tracks.Track, () => void>();

  function apply() {
    setTheme();
    for (const track of browser.findTracks(() => true)) styled.get(track)?.();
    repaintViews.call(browser);
  }
  appearance.changes.addEventListener('change', apply);

  return {
    repaint: apply,
    styleTrack(track: Tracks.Track, colors?: Colors) {
      const drawing = track as TrackDrawing;
      let previousColor = drawing.color;
      const update = () => {
        if (colors && drawing.color === previousColor) {
          previousColor = drawing.color = colors[appearance.dark ? 'dark' : 'light'];
        }
        if (drawing.alignmentTrack) {
          drawing.alignmentTrack.color = drawing.color;
          drawing.alignmentTrack.deletionColor = drawing.alignmentTrack.deletionTextColor = appearance.dark ? '#d8dce1' : 'black';
        }
        if (drawing.coverageTrack) drawing.coverageTrack.color = appearance.dark ? drawing.color : undefined;
      };
      styled.set(track, update);
      update();
      const draw = drawing.draw.bind(drawing);
      drawing.draw = options => {
        const ctx = options.context;
        if ((!appearance.dark && !appearance.background) || !(ctx instanceof CanvasRenderingContext2D)) {
          draw(options);
          return;
        }
        // IGV paints an opaque white rectangle before drawing each BAM or GTF viewport.
        const fillRect = ctx.fillRect;
        ctx.fillRect = (x, y, width, height) => {
          if (x === 0 && y === options.pixelTop && width === options.pixelWidth
              && height === options.pixelHeight && ctx.fillStyle === '#ffffff') return;
          fillRect.call(ctx, x, y, width, height);
        };
        try { draw(options); }
        finally { ctx.fillRect = fillRect; }
      };
    },
    dispose() {
      appearance.changes.removeEventListener('change', apply);
      style.remove();
    },
  };
}
