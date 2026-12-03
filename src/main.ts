import igv, {type Browser, type ReferenceGenome, type Tracks} from 'igv';
import {bundledData} from './bundledData';
import {includesExon, skipsExon, type Exon} from './featureQueries';
import {addTailView, bamChromosomes as getBamChromosomes, countLoadedAlignments, createComparisonTrackAdder,
  localBamConfig, refreshReadTracks, type LocalBamConfig} from './igvAlignment';
import {polyAEvidence, type PolyALocus, type PolyASite, type ReadOrder, type TailAlignment, type TailView} from './polyA';
import {bamIndexNames, customDataset, type Assembly, type BamFiles, type Dataset} from './dataset';
import {makeUtrBed} from './utr';
import {parseCatalog} from './utrCatalog';
import {embeddedDataset, limitSharedNavigation, locusString, parseLocus} from './locusPackage';
import {styleUtrTrack} from './igvUtr';
import {loadExonChoices, repaintExonChoices, updateExonChoices} from './igvExonChoices';
import {captureLoci, exonId, exonIntervalId, parseSession, sessionTrackKey, sessionVersion,
  type ComparisonRecipe, type ComparisonTrack, type ExonRule, type SessionTrack, type ViewerSession} from './session';
import {installReadTrackHeaders} from './igvReadHeaders';
import {installOrientation} from './igvOrientation';
import {setupAppearance, installTrackAppearance, trackColors} from './appearance';
import {describeFile, filePicker, forgetRecovery, mapSources, pickRememberedFiles, readRecovery, rememberHandles,
  reopenSources, sameFile, saveRecovery, sourceFiles, type DatasetSources, type RecoverySession} from './sessionRecovery';
import './style.css';

const status = document.querySelector<HTMLParagraphElement>('#status')!;
const exonBuilder = document.querySelector<HTMLDetailsElement>('#exon-combination')!;
const exonChoiceTranscript = document.querySelector<HTMLSelectElement>('#exon-choice-transcript')!;
const exonRuleList = document.querySelector<HTMLUListElement>('#exon-rules')!;
const addCombinationButton = document.querySelector<HTMLButtonElement>('#add-exon-combination')!;
const clearCombinationRules = document.querySelector<HTMLButtonElement>('#clear-exon-rules')!;
const order = document.querySelector<HTMLSelectElement>('#read-order')!;
const clips = document.querySelector<HTMLInputElement>('#tail-clips')!;
const utrToggle = document.querySelector<HTMLButtonElement>('#show-utrs')!;
const reverseView = document.querySelector<HTMLButtonElement>('#reverse-view')!;
const utrDownload = document.querySelector<HTMLAnchorElement>('#utr-bed')!;
const utrHelp = document.querySelector<HTMLParagraphElement>('#utr-help')!;
const saveSessionButton = document.querySelector<HTMLButtonElement>('#save-session')!;
const openSessionButton = document.querySelector<HTMLButtonElement>('#open-session')!;
const shareButton = document.querySelector<HTMLButtonElement>('#share-locus')!;
const sessionFile = document.querySelector<HTMLInputElement>('#session-file')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const datasetForm = document.querySelector<HTMLFormElement>('#dataset-form')!;
const datasetPicker = document.querySelector<HTMLDetailsElement>('#dataset-picker')!;
const datasetView = document.querySelector<HTMLElement>('#dataset-view')!;
const datasetFields = document.querySelector<HTMLFieldSetElement>('#dataset-fields')!;
const datasetStatus = document.querySelector<HTMLParagraphElement>('#dataset-status')!;
const rememberSession = document.querySelector<HTMLInputElement>('#remember-session')!;
const resumeButton = document.querySelector<HTMLButtonElement>('#resume-session')!;
const recoveryStatus = document.querySelector<HTMLParagraphElement>('#recovery-status')!;
const bamInput = document.querySelector<HTMLInputElement>('#dataset-bam-files')!;
const chooseBam = document.querySelector<HTMLButtonElement>('#choose-bam')!;
const bamSummary = document.querySelector<HTMLParagraphElement>('#dataset-bam-summary')!;
const bamList = document.querySelector<HTMLUListElement>('#dataset-bam-list')!;
const gtfInput = document.querySelector<HTMLInputElement>('#dataset-gtf')!;
const utrBedInput = document.querySelector<HTMLInputElement>('#dataset-utr-bed')!;
const pasTsvInput = document.querySelector<HTMLInputElement>('#dataset-pas-tsv')!;
const browserHost = document.querySelector<HTMLDivElement>('#browser')!;
const notification = document.querySelector<HTMLElement>('#viewer-notification')!;
const notificationMessage = document.querySelector('#notification-message')!;
const appearance = setupAppearance(browserHost);
document.querySelector('#dismiss-notification')!.addEventListener('click', () => { notification.hidden = true; });

function notify(message: string) {
  notification.hidden = false;
  notificationMessage.textContent = message;
}

interface IgvReference {
  loadChromosome(chr: string): Promise<{name?: string; bpLength: number} | undefined>;
  getChromosome(chr: string): {bpLength: number} | undefined;
  getAliasRecord(chr: string): Promise<Record<string, string | number> | undefined>;
  getSequence(chr: string, start: number, end: number): Promise<string | undefined>;
}

let active: {dispose(): void; isBusy(): boolean; remember?(): void} | undefined;
let lastRecovery = readRecovery();
let pendingRecovery: RecoverySession | undefined;
rememberSession.checked = Boolean(lastRecovery);
resumeButton.hidden = !lastRecovery;
const annotationId = 'gene-models';

const queries = {
  included: {label: 'Included', matches: includesExon},
  skipped: {label: 'Skipped', matches: skipsExon},
};

function exonLabel(exon: Exon) {
  return exon.exonNumber ? `Exon ${exon.exonNumber}` : 'Exon';
}

function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error);
  status.classList.add('error');
}

async function start(dataset: Dataset, sources?: DatasetSources<File>, resume?: RecoverySession) {
  const {locus, geneName, exonsByTranscript} = dataset.model;
  const transcripts = Array.from(exonsByTranscript, ([id, exons]) => {
    const {transcriptName, geneName} = exons[0];
    const label = transcriptName ? `${transcriptName} · ${id}` : id;
    const inView = exons.some(exon => exon.start < locus.end && exon.end > locus.start);
    return {id, inView, label: dataset.region ? `${geneName} · ${label}` : label};
  }).sort((a, b) => a.label.localeCompare(b.label, undefined, {numeric: true}));
  const defaultTranscript = dataset.defaultTranscript ?? transcripts.find(transcript => transcript.inView)?.id
    ?? transcripts[0]?.id ?? '';
  const hg38Catalog = !dataset.demo && !dataset.shared && !dataset.localUtrs && dataset.reference.id === 'hg38'
    ? bundledData.hg38 : undefined;
  const demoCatalog = dataset.demo || dataset.shared?.demoPas ? bundledData.demo : undefined;
  const pasCatalog = dataset.localUtrs?.catalog ?? demoCatalog?.polyA
    ?? (dataset.shared?.pas ? parseCatalog(dataset.shared.pas) : await hg38Catalog?.load());
  const demoBed = demoCatalog && makeUtrBed(demoCatalog.annotation, demoCatalog.dataset.defaultTranscript!, demoCatalog.polyA);
  const knownExons = new Map(Array.from(exonsByTranscript.values()).flat().map(exon => [exonId(exon), exon]));
  const knownSites = new Map((pasCatalog?.sites ?? []).map(site => [site.id, site]));
  const exonIds = new Set(knownExons.keys());
  const pasIds = new Set(knownSites.keys());
  const region = `${locus.chr}:${locus.start + 1}-${locus.end}`;
  const mount = document.createElement('div');
  mount.className = 'browser-loading';
  browserHost.append(mount);
  const geneConfig = {
    id: annotationId,
    name: dataset.region ? 'Gene models' : `${geneName} gene models`,
    order: 0,
    type: 'annotation',
    format: 'gtf',
    indexed: false,
    displayMode: 'SQUISHED',
    height: 220,
    color: trackColors.genes.light,
    nameField: dataset.featureLabelField,
    squishedRowHeight: 8,
    margin: 28,
    featureHeight: 12,
    removable: false,
    // IGV accepts a File here, while the published type only declares URLs.
    url: dataset.annotation as string,
  } as const;
  let openedBrowser: Browser | undefined;
  let catalogChromosome = locus.chr;
  const originals: {name: string; track: Tracks.Track; config: LocalBamConfig; chr: string}[] = [];
  try {
    openedBrowser = await igv.createBrowser(mount, {
      reference: dataset.reference as ReferenceGenome,
      locus: region,
      ...{showIdeogram: false, showSequence: !dataset.demo, loadDefaultGenomes: false, showCircularView: false},
      tracks: [geneConfig],
    }).catch(error => {
      if (dataset.demo) throw error;
      throw new Error(`Could not open the ${dataset.reference.id} reference. Check your internet connection and the GTF coordinates.`,
        {cause: error});
    });
    const reference = (openedBrowser as unknown as {genome: IgvReference}).genome;
    if (dataset.shared) limitSharedNavigation(openedBrowser, locus);
    if (!dataset.demo) {
      const chromosome = await reference.loadChromosome(locus.chr);
      if (!chromosome || locus.end > chromosome.bpLength) {
        throw new Error(`${region} is outside the selected reference assembly.`);
      }
      catalogChromosome = chromosome.name ?? locus.chr;
    }
    const aliases = new Set([locus.chr, ...Object.values(await reference.getAliasRecord(locus.chr) ?? {})]);
    for (const [sample, data] of dataset.samples.entries()) {
      const config: LocalBamConfig = {
        name: data.name,
        type: 'alignment',
        format: 'bam',
        url: data.bam,
        indexURL: data.index,
        indexed: data.empty ? false : undefined,
        visibilityWindow: 100_000,
        samplingDepth: 1000,
        height: 340,
        color: '#527da4',
        viewAsPairs: false,
        filter: {vendorFailed: false, duplicates: false},
        showMismatches: false,
      };
      const track = await openedBrowser.loadTrack(localBamConfig({...config, order: sample + 2, removable: false}))
        .catch(error => {
          throw new Error(`Could not read ${data.name}. Check that the BAM is coordinate-sorted and its .bai matches.`,
            {cause: error});
        });
      if (!track) throw new Error(`Could not open the BAM track for ${data.name}.`);
      let chr = locus.chr;
      if (!dataset.demo) {
        const chromosomes = await getBamChromosomes(track);
        const match = chromosomes.includes(locus.chr) ? locus.chr : chromosomes.find(name => aliases.has(name));
        if (!match) throw new Error(`${data.name} has no reference sequence matching chromosome ${locus.chr}.`);
        chr = match;
      }
      originals.push({name: data.name, track, config, chr});
    }
  } catch (error) {
    if (openedBrowser) igv.removeBrowser(openedBrowser);
    mount.remove();
    throw error;
  }

  const browser = openedBrowser;
  const reference = (browser as unknown as {genome: IgvReference}).genome;
  const sessionContext = {
    dataset: dataset.id,
    genome: dataset.demo ? 'GRCh38' : dataset.reference.id!,
    hasPas: Boolean(pasCatalog),
    chromosomeLength: (chr: string) => reference.getChromosome(chr)?.bpLength ?? 0,
    transcriptIds: new Set(exonsByTranscript.keys()),
    sampleCount: originals.length,
  };
  const removeHeaders = installReadTrackHeaders(browser);
  const orientation = installOrientation(browser);
  const [geneTrack] = browser.findTracks('id', annotationId);
  const trackAppearance = installTrackAppearance(browser, appearance);
  trackAppearance.styleTrack(geneTrack, trackColors.genes);
  const comparisonTracks = new Map<string, {track: Tracks.Track; recipe: ComparisonTrack}>();
  let utrTrack: Tracks.Track | undefined;
  let utrBedUrl: string | undefined;
  let selectedPas: PolyASite | undefined;
  let repaintUtrs: (() => void) | undefined;
  let exonRules: ExonRule[] = [];
  let exonChoiceTrack: Tracks.Track | undefined;
  let displayedChoiceTranscript: string | undefined;
  let updatingExonChoices = false;
  let adding = false;
  let updatingTailView = false;
  let updatingUtrs = false;
  let restoringSession = false;
  let sharing = false;
  let recoveryId: string | undefined;
  let ready = false;
  let recoveryTimer: number | undefined;
  let tailView: TailView = {order: 'position', showTailClips: false};
  const samples = originals.map(original => {
    const polyALocus: PolyALocus = pasCatalog?.candidates ? {
      sites: pasCatalog.sites,
      candidates: (chr, strand, position, tolerance) => pasCatalog.candidates!(
        chr === original.chr ? catalogChromosome : chr, strand, position, tolerance,
      ),
    } : pasCatalog ?? {chr: original.chr, strand: locus.strand, sites: []};
    const prepareReadTrack = (track: Tracks.Track, fixedPas = false) => addTailView(track, polyALocus, () => tailView, fixedPas);
    const addReadTrack = createComparisonTrackAdder(browser, original.track);
    prepareReadTrack(original.track);
    trackAppearance.styleTrack(original.track, trackColors.original);
    return {...original, polyALocus, prepareReadTrack, addReadTrack};
  });

  function setStatus(message: string) {
    status.classList.remove('error');
    status.textContent = message;
  }

  function showOriginal() {
    if (samples.length > 1) {
      const counts = samples.map(({track, name}) => {
        const count = countLoadedAlignments(track);
        return count === undefined ? undefined : `${name}: ${count}`;
      });
      setStatus(counts.every(count => count !== undefined)
        ? `Loaded alignments · ${counts.join(' · ')}`
        : `Showing ${samples.length} original BAM tracks. Zoom in if the view is wider than 100 kb.`);
      return;
    }
    const originalCount = countLoadedAlignments(samples[0].track);
    setStatus(originalCount === undefined
      ? 'Showing the original read track. Zoom in if the view is wider than 100 kb.'
      : `Showing all ${originalCount} alignments in the original track.`);
  }

  function comparisonPresent(recipe: ComparisonRecipe) {
    return samples.every((_, sample) => comparisonTracks.has(sessionTrackKey({...recipe, sample})));
  }

  function isBusy() {
    return adding || updatingTailView || updatingUtrs || updatingExonChoices || restoringSession || sharing;
  }

  function draftedCombination(): ComparisonRecipe | undefined {
    const pas = selectedPas?.id;
    if (exonRules.length >= 2) return {kind: 'exon-combination', rules: exonRules, pas};
    if (exonRules.length === 1) return {kind: 'exon', ...exonRules[0], pas};
    if (pas) return {kind: 'pas', pas};
  }

  function updateButtons() {
    const busy = isBusy();
    order.disabled = clips.disabled = reverseView.disabled = busy;
    utrToggle.disabled = busy || !pasCatalog;
    saveSessionButton.disabled = openSessionButton.disabled = busy;
    shareButton.disabled = busy;
    reset.disabled = busy || (!selectedPas && exonRules.length === 0 && comparisonTracks.size === 0);

    exonChoiceTranscript.disabled = busy;
    const draft = draftedCombination();
    clearCombinationRules.disabled = busy || (exonRules.length === 0 && !selectedPas);
    addCombinationButton.disabled = busy || !draft || comparisonPresent(draft);
    for (const button of exonRuleList.querySelectorAll('button')) button.disabled = busy;
    scheduleRecovery();
  }

  function renderCombinationRules() {
    exonRuleList.replaceChildren();
    exonRuleList.hidden = exonRules.length === 0 && !selectedPas;

    function addRule(label: string, className: string, removeRule: () => void) {
      const item = document.createElement('li');
      item.textContent = label;
      item.className = className;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${label}`);
      remove.addEventListener('click', () => {
        removeRule();
        renderCombinationRules();
      });
      item.append(remove);
      exonRuleList.append(item);
    }

    for (const rule of exonRules) {
      const exon = knownExons.get(rule.exon)!;
      addRule(`${exonLabel(exon)} ${rule.query} · ${exon.transcriptId}`, `rule-${rule.query}`, () => {
        exonRules = exonRules.filter(candidate => candidate !== rule);
      });
    }
    if (selectedPas) {
      addRule(selectedPas.label, 'rule-pas', () => {
        selectedPas = undefined;
        renderPasSelection();
      });
    }
    if (exonChoiceTrack) repaintExonChoices(exonChoiceTrack);
    updateButtons();
  }

  function currentExonRule(id: string) {
    const interval = exonIntervalId(id);
    return exonRules.find(rule => exonIntervalId(rule.exon) === interval);
  }

  function cycleExonRule(exon: string) {
    const rule = currentExonRule(exon);
    if (!rule) exonRules = [...exonRules, {exon, query: 'included'}];
    else if (rule.query === 'included') {
      exonRules = exonRules.map(item => item === rule ? {exon, query: 'skipped'} : item);
    } else exonRules = exonRules.filter(item => item !== rule);
    renderCombinationRules();
  }

  async function showExonChoices() {
    const transcript = exonChoiceTranscript.value;
    const exons = exonsByTranscript.get(transcript)!;
    if (!exonChoiceTrack) {
      exonChoiceTrack = await loadExonChoices(browser, exons, id => currentExonRule(id)?.query, () => appearance.dark);
      trackAppearance.styleTrack(exonChoiceTrack);
      repaintExonChoices(exonChoiceTrack);
    } else if (displayedChoiceTranscript !== transcript) {
      await updateExonChoices(exonChoiceTrack, exons);
    }
    displayedChoiceTranscript = transcript;
    return exonChoiceTrack;
  }

  function removeExonChoices() {
    const track = exonChoiceTrack;
    exonChoiceTrack = undefined;
    displayedChoiceTranscript = undefined;
    if (track) browser.removeTrack(track);
  }

  async function syncExonChoices(showUtrs = false) {
    if (restoringSession || updatingExonChoices) return;
    updatingExonChoices = true;
    updateButtons();
    try {
      if (exonBuilder.open) await showExonChoices();
      if (pasCatalog && exonBuilder.open && showUtrs && !utrTrack) await loadUtrs();
      if (!exonBuilder.open) removeExonChoices();
    } catch (error) {
      showError(error);
    } finally {
      updatingExonChoices = false;
      renderPasSelection();
      updateButtons();
    }
  }

  function comparisonQuery(recipe: ComparisonRecipe, sample = 0) {
    const {chr, polyALocus} = samples[sample];
    const site = recipe.pas ? knownSites.get(recipe.pas) : undefined;
    const matchesPas = (read: TailAlignment) => !site || polyAEvidence(read, polyALocus).site === site;
    const matchExon = (id: string) => {
      const exon = knownExons.get(id)!;
      return exon.chr === locus.chr ? {...exon, chr} : exon;
    };
    if (recipe.kind === 'exon-combination') {
      const rules = recipe.rules.map(rule => ({
        exon: matchExon(rule.exon),
        query: rule.query,
        matches: queries[rule.query].matches,
      }));
      const sameTranscript = rules.every(rule => rule.exon.transcriptId === rules[0].exon.transcriptId);
      const labels = rules.map(({exon, query}, index) => {
        const name = index === 0 ? exonLabel(exon) : exonLabel(exon).toLowerCase();
        return sameTranscript ? `${name} ${query}` : `${name} ${query} (${exon.transcriptId})`;
      });
      const exonPattern = labels.join(' + ');
      const label = sameTranscript ? `${exonPattern} · ${rules[0].exon.transcriptId}` : exonPattern;
      return {
        label: site ? `${label} · ${site.label}` : label,
        colors: trackColors.combined,
        matches: (read: TailAlignment) => rules.every(rule => rule.matches(read, rule.exon)) && matchesPas(read),
      };
    }

    if (recipe.kind === 'pas') {
      return {label: site!.label, colors: trackColors.pas, matches: matchesPas};
    }

    const exon = matchExon(recipe.exon);
    const {label, matches} = queries[recipe.query];
    const exonTrackLabel = `${label} ${exonLabel(exon).toLowerCase()} · ${exon.transcriptId}`;
    return {
      label: site ? `${exonTrackLabel} · ${site.label}` : exonTrackLabel,
      colors: trackColors[recipe.query],
      matches: (read: TailAlignment) => matches(read, exon) && matchesPas(read),
    };
  }

  async function loadComparison(recipe: ComparisonTrack) {
    const {name, config, addReadTrack, prepareReadTrack} = samples[recipe.sample];
    const {label, colors, matches} = comparisonQuery(recipe, recipe.sample);
    const result = await addReadTrack(localBamConfig({
      ...config,
      name: `${name} · ${label}`,
      height: 220,
      color: colors.light,
    }), matches, track => {
      prepareReadTrack(track, Boolean(recipe.pas));
      trackAppearance.styleTrack(track, colors);
    });
    comparisonTracks.set(sessionTrackKey(recipe), {track: result.track, recipe});
    return {...result, label};
  }

  async function addComparison(recipe: ComparisonRecipe, reportEmpty = false) {
    if (isBusy() || comparisonPresent(recipe)) return;

    adding = true;
    notification.hidden = true;
    updateButtons();
    const added: Tracks.Track[] = [];
    try {
      const {label} = comparisonQuery(recipe);
      setStatus(`Adding ${label}…`);
      const results: string[] = [];
      const emptySamples: string[] = [];
      for (const [sample, {name}] of samples.entries()) {
        const description = {...recipe, sample};
        if (comparisonTracks.has(sessionTrackKey(description))) continue;
        const {track, counts} = await loadComparison(description);
        added.push(track);
        if (counts?.shown === 0) emptySamples.push(name);
        if (samples.length === 1) {
          setStatus(counts
            ? `${label} added with ${counts.shown} of ${counts.total} loaded alignments.`
            : `${label} added.`);
        } else {
          results.push(counts ? `${name}: ${counts.shown} of ${counts.total}` : name);
        }
      }
      if (results.length) setStatus(`${label} added · ${results.join(' · ')}`);
      if (reportEmpty && emptySamples.length) {
        notify(emptySamples.length === samples.length ? 'No loaded reads match this combination.'
          : `No loaded reads match this combination in ${emptySamples.join(', ')}.`);
      }
    } catch (error) {
      for (const track of added) browser.removeTrack(track);
      showError(error);
    } finally {
      adding = false;
      updateButtons();
    }
  }

  function updateUtrControls() {
    utrToggle.hidden = !pasCatalog;
    utrToggle.textContent = utrTrack ? 'Hide 3′ UTRs' : 'Show 3′ UTRs';
    utrToggle.setAttribute('aria-pressed', String(Boolean(utrTrack)));
    utrDownload.hidden = utrHelp.hidden = !utrTrack;
  }

  function renderPasSelection() {
    utrHelp.textContent = selectedPas
      ? `Selected ${selectedPas.label}`
      : exonBuilder.open ? 'Click a PAS in the 3′ UTR track to add it to the combination.'
        : 'Click a PAS in the 3′ UTR track to open its reads.';
    utrHelp.toggleAttribute('data-selected', Boolean(selectedPas));
    repaintUtrs?.();
  }

  async function loadUtrs() {
    let url = hg38Catalog?.bed;
    const bed = dataset.localUtrs?.bed ?? dataset.shared?.bed ?? demoBed;
    if (bed !== undefined) {
      utrBedUrl ??= URL.createObjectURL(new Blob([bed], {type: 'text/plain'}));
      url = utrBedUrl;
    }
    if (!url) throw new Error('The 3′ UTR annotation is unavailable.');
    utrTrack = await browser.loadTrack({
      name: demoCatalog ? `${geneName} 3′ UTRs` : '3′ UTRs',
      type: 'annotation',
      format: 'bed',
      url,
      indexed: false,
      visibilityWindow: 100_000,
      order: 1,
      displayMode: 'EXPANDED',
      expandedRowHeight: 35,
      autoHeight: true,
      color: '#5b4b99',
      ...{margin: 28, featureHeight: 12},
    });
    if (!utrTrack) throw new Error('Could not open the 3′ UTR track.');
    trackAppearance.styleTrack(utrTrack, trackColors.pas);
    utrDownload.href = url;
    utrDownload.download = demoCatalog ? `${geneName}.3utr.bed` : '3utr-models.bed';
    repaintUtrs = styleUtrTrack(utrTrack, () => selectedPas?.id, id => knownSites.get(id)?.label, () => appearance.dark);
    updateUtrControls();
    renderPasSelection();
    return utrTrack;
  }

  async function toggleUtrs() {
    if (isBusy()) return;
    if (utrTrack) {
      browser.removeTrack(utrTrack);
      return;
    }

    updatingUtrs = true;
    updateButtons();
    try {
      await loadUtrs();
    } catch (error) {
      showError(error);
    } finally {
      updatingUtrs = false;
      updateButtons();
    }
  }

  function removeComparisons() {
    for (const {track} of comparisonTracks.values()) browser.removeTrack(track);
  }

  function showAllReads() {
    selectedPas = undefined;
    exonRules = [];
    renderCombinationRules();
    renderPasSelection();
    removeComparisons();
    notification.hidden = true;
    showOriginal();
  }

  function selectFeature(
    track: Tracks.Track, _popover?: unknown, position?: number,
    features?: {name?: string; exonId?: string}[],
  ) {
    if (restoringSession) return false;
    if (track === exonChoiceTrack) {
      if (!isBusy() && features?.length && position !== undefined) {
        const exons = features.flatMap(feature => {
          const exon = feature.exonId && knownExons.get(feature.exonId);
          return exon ? [exon] : [];
        });
        const exon = exons.find(item => item.start <= position && position < item.end)
          ?? (exons.length === 1 ? exons[0] : undefined);
        if (exon) cycleExonRule(exonId(exon));
      }
      return false;
    }
    if (track === utrTrack) {
      const site = features?.map(feature => knownSites.get(feature.name ?? '')).find(Boolean);
      if (site) {
        if (isBusy()) return false;
        selectedPas = exonBuilder.open && selectedPas === site ? undefined : site;
        renderPasSelection();
        renderCombinationRules();
        if (exonBuilder.open) return false;
        const recipe = {kind: 'pas', pas: site.id} as const;
        if (comparisonPresent(recipe)) setStatus(`${site.label} is already open.`);
        else void addComparison(recipe);
        return false;
      }
    }
  }

  browser.on('trackclick', selectFeature);
  browser.on('trackremoved', () => {
    const tracks = new Set(browser.findTracks(() => true));
    if (utrTrack && !tracks.has(utrTrack)) {
      utrTrack = repaintUtrs = undefined;
      updateUtrControls();
    }
    for (const [key, {track, recipe}] of comparisonTracks) {
      if (tracks.has(track)) continue;
      comparisonTracks.delete(key);
      if (!exonBuilder.open && recipe.kind === 'pas' && selectedPas?.id === recipe.pas) {
        selectedPas = undefined;
        renderPasSelection();
        renderCombinationRules();
      }
      if (restoringSession) continue;
      if (comparisonTracks.size === 0) showOriginal();
      else setStatus(`${comparisonTracks.size} comparison ${comparisonTracks.size === 1 ? 'track' : 'tracks'} open.`);
    }
    updateButtons();
  });
  const ui = new AbortController();
  const events = {signal: ui.signal};
  exonBuilder.addEventListener('toggle', () => void syncExonChoices(true), events);
  exonChoiceTranscript.addEventListener('change', () => void syncExonChoices(), events);
  clearCombinationRules.addEventListener('click', () => {
    exonRules = [];
    selectedPas = undefined;
    renderPasSelection();
    renderCombinationRules();
  }, events);
  addCombinationButton.addEventListener('click', () => {
    const draft = draftedCombination();
    if (draft) void addComparison(draft, true);
  }, events);
  reset.addEventListener('click', showAllReads, events);
  utrToggle.addEventListener('click', () => void toggleUtrs(), events);

  async function updateTailView() {
    updatingTailView = true;
    updateButtons();
    try {
      tailView = {order: order.value as ReadOrder, showTailClips: clips.checked};
      await refreshReadTracks(browser, [...samples.map(({track}) => track),
        ...Array.from(comparisonTracks.values(), ({track}) => track)]);
    } catch (error) {
      showError(error);
    } finally {
      updatingTailView = false;
      updateButtons();
    }
  }

  function captureSession(): ViewerSession {
    const descriptions = new Map<Tracks.Track, SessionTrack>([[geneTrack, {kind: 'genes'}]]);
    for (const [sample, {track}] of samples.entries()) descriptions.set(track, {kind: 'original', sample});
    if (utrTrack) descriptions.set(utrTrack, {kind: 'utrs'});
    if (exonChoiceTrack) descriptions.set(exonChoiceTrack, {kind: 'exon-choices'});
    for (const {track, recipe} of comparisonTracks.values()) descriptions.set(track, recipe);

    return {
      version: sessionVersion,
      dataset: sessionContext.dataset,
      genome: sessionContext.genome,
      loci: captureLoci(browser.currentLoci()),
      reversed: orientation.reversed,
      tailView,
      selectedPas: selectedPas?.id,
      exonRules,
      exonChoiceTranscript: exonChoiceTranscript.value || undefined,
      tracks: browser.findTracks(track => descriptions.has(track)).map(track => descriptions.get(track)!),
    };
  }

  function saveLastView() {
    if (!sources || !recoveryId || !ready || !rememberSession.checked || isBusy()) return false;
    const recovery = {id: recoveryId, sources: mapSources(sources, describeFile), view: captureSession()};
    if (!recovery.view.loci.every(locus => parseLocus(locus))) return false;
    if (!saveRecovery(recovery)) {
      setRecoveryStatus('Browser storage is unavailable. Use Save Session to download the current view.');
      return false;
    }
    lastRecovery = recovery;
    return true;
  }

  function scheduleRecovery() {
    if (!recoveryId || !ready || !rememberSession.checked || isBusy()) return;
    window.clearTimeout(recoveryTimer);
    recoveryTimer = window.setTimeout(saveLastView, 150);
  }

  function rememberCurrent() {
    if (!sources || !rememberSession.checked) return;
    recoveryId ??= crypto.randomUUID();
    if (!saveLastView()) return;
    const message = (saved: boolean) => {
      if (!rememberSession.checked || !ready) return;
      setRecoveryStatus(saved ? 'This view and its local file references are saved in this browser.'
        : 'This view is saved. Resume will ask you to select the same files again.');
    };
    void rememberHandles(recoveryId, sources).then(message, () => message(false));
    resumeButton.hidden = true;
  }

  function saveSession() {
    try {
      const data = JSON.stringify(captureSession(), null, 2);
      parseSession(data, exonIds, pasIds, sessionContext);
      const url = URL.createObjectURL(new Blob([data + '\n'], {type: 'application/json'}));
      const download = document.createElement('a');
      download.href = url;
      download.download = `${geneName.replaceAll(':', '_')}.session.json`;
      download.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Saved ${download.download}.`);
    } catch (error) {
      showError(error);
    }
  }

  async function exportLocus() {
    if (isBusy() || dataset.shared) return;
    sharing = true;
    updateButtons();
    try {
      setStatus('Preparing the shared locus…');
      const session = captureSession();
      const interval = session.loci.length === 1 && parseLocus(session.loci[0]);
      if (!interval || interval.end - interval.start > 1_000_000) {
        throw new Error('Open a single window of 1 Mb or less to share a locus.');
      }
      const chromosome = await reference.loadChromosome(interval.chr);
      if (!chromosome) throw new Error('Could not find the chromosome for this window.');
      const bamChromosomes = await Promise.all(samples.map(async sample => {
        if (interval.chr === locus.chr || interval.chr === catalogChromosome) return sample.chr;
        const aliases = new Set([interval.chr, ...Object.values(await reference.getAliasRecord(interval.chr) ?? {})]);
        const chr = (await getBamChromosomes(sample.track)).find(name => aliases.has(name));
        if (!chr) throw new Error(`${sample.name} does not contain ${interval.chr}.`);
        return chr;
      }));
      let sequence = await reference.getSequence(interval.chr, interval.start, interval.end);
      if (!sequence && dataset.demo) {
        const params = new URLSearchParams({genome: 'hg38', chrom: interval.chr,
          start: String(interval.start), end: String(interval.end)});
        const response = await fetch(`https://api.genome.ucsc.edu/getData/sequence?${params}`);
        if (response.ok) sequence = (await response.json()).dna;
      }
      if (sequence?.length !== interval.end - interval.start) {
        throw new Error('Could not retrieve the complete reference sequence for this window.');
      }
      const getText = async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error('Could not read the 3′ UTR catalog for export.');
        return response.text();
      };
      const [bed, pas] = dataset.localUtrs ? [dataset.localUtrs.bed, dataset.localUtrs.pas] : hg38Catalog
        ? await Promise.all([getText(hg38Catalog.bed), getText(hg38Catalog.metadata)]) : [demoBed, undefined];
      const {createLocusZip} = await import('./shareExport');
      const zip = await createLocusZip({
        dataset, session, locus: interval, chromosomeLength: chromosome.bpLength,
        sequence, bamChromosomes, bed, pas, onStatus: setStatus,
      });
      const url = URL.createObjectURL(new Blob([new Uint8Array(zip)], {type: 'application/zip'}));
      const download = document.createElement('a');
      download.href = url;
      download.download = `${locusString(interval).replace(':', '_')}.long-read-viewer.zip`;
      download.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Saved ${download.download}.`);
    } catch (error) {
      showError(error);
    } finally {
      sharing = false;
      updateButtons();
    }
  }

  async function restoreSession(session: ViewerSession) {
    removeComparisons();
    // Sessions from the separate gene-model picker can have a selected exon without a draft rule.
    const legacyExon = session.selectedExon && !session.exonRules.length ? knownExons.get(session.selectedExon) : undefined;
    exonChoiceTranscript.value = legacyExon?.transcriptId ?? session.exonChoiceTranscript ?? defaultTranscript;
    const hasChoiceTrack = session.tracks.some(track => track.kind === 'exon-choices');
    exonBuilder.open = hasChoiceTrack || Boolean(legacyExon);
    if (!exonBuilder.open) removeExonChoices();
    if (utrTrack && !session.tracks.some(track => track.kind === 'utrs')) browser.removeTrack(utrTrack);
    tailView = session.tailView;
    order.value = tailView.order;
    clips.checked = tailView.showTailClips;
    const search = browser.search as unknown as (loci: string) => Promise<boolean>;
    if (!await search.call(browser, session.loci.join(' '))) {
      throw new Error('The saved genomic location could not be opened.');
    }
    setOrientation(session.reversed);

    for (const [index, description] of session.tracks.entries()) {
      let track: Tracks.Track;
      switch (description.kind) {
        case 'genes': track = geneTrack; break;
        case 'original': track = samples[description.sample].track; break;
        case 'utrs': track = utrTrack ?? await loadUtrs(); break;
        case 'exon-choices': track = await showExonChoices(); break;
        case 'pas':
        case 'exon':
        case 'exon-combination':
          ({track} = await loadComparison(description));
          break;
      }
      Object.assign(track, {order: index});
    }
    if (legacyExon && !hasChoiceTrack) await showExonChoices();
    (browser as unknown as {reorderTracks(): void}).reorderTracks();
    selectedPas = session.selectedPas ? knownSites.get(session.selectedPas) : undefined;
    exonRules = legacyExon ? [{exon: exonId(legacyExon), query: 'included'}] : session.exonRules;
    renderCombinationRules();
    renderPasSelection();
    await refreshReadTracks(browser, samples.map(({track}) => track));
  }

  async function openSession(file: File) {
    if (isBusy()) return;
    restoringSession = true;
    updateButtons();
    try {
      const session = parseSession(await file.text(), exonIds, pasIds, sessionContext);
      const previous = captureSession();
      setStatus('Opening session…');
      try {
        await restoreSession(session);
      } catch (error) {
        await restoreSession(previous);
        throw error;
      }
      setStatus(`Opened ${file.name}.`);
    } catch (error) {
      showError(error);
    } finally {
      restoringSession = false;
      updateButtons();
    }
  }

  saveSessionButton.addEventListener('click', saveSession, events);
  shareButton.addEventListener('click', () => void exportLocus(), events);
  openSessionButton.addEventListener('click', () => sessionFile.click(), events);
  sessionFile.addEventListener('change', () => {
    const file = sessionFile.files?.[0];
    sessionFile.value = '';
    if (file) void openSession(file);
  }, events);

  order.addEventListener('change', () => void updateTailView(), events);
  clips.addEventListener('change', () => void updateTailView(), events);
  function setOrientation(reversed: boolean) {
    orientation.setReversed(reversed);
    reverseView.setAttribute('aria-pressed', String(reversed));
    scheduleRecovery();
  }
  reverseView.addEventListener('click', () => setOrientation(!orientation.reversed), events);

  active?.dispose();
  active = {
    isBusy,
    remember: sources ? rememberCurrent : undefined,
    dispose() {
      ready = false;
      window.clearTimeout(recoveryTimer);
      ui.abort();
      removeHeaders();
      orientation.dispose();
      trackAppearance.dispose();
      igv.removeBrowser(browser);
      mount.remove();
      if (utrBedUrl) URL.revokeObjectURL(utrBedUrl);
    },
  };
  if (sources) {
    browser.on('locuschange', scheduleRecovery);
    browser.on('trackorderchanged', scheduleRecovery);
    window.addEventListener('beforeunload', event => {
      saveLastView();
      event.preventDefault();
      event.returnValue = true;
    }, events);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveLastView();
    }, events);
  }
  mount.classList.remove('browser-loading');
  notification.hidden = true;
  shareButton.hidden = Boolean(dataset.shared);
  document.getElementById('tutorial-link')!.hidden = Boolean(dataset.shared);
  datasetPicker.hidden = Boolean(dataset.shared);
  datasetView.hidden = false;
  document.querySelector<HTMLElement>('header .actions')!.hidden = false;
  document.querySelector('#dataset-gene')!.textContent = geneName;
  document.querySelector('#dataset-source')!.textContent = dataset.description;
  document.querySelector<HTMLElement>('#pas-choice-help')!.hidden = !pasCatalog;
  exonBuilder.querySelector('summary')!.textContent = pasCatalog
    ? 'Build an exon–UTR combination' : 'Build an exon combination';
  exonBuilder.hidden = !transcripts.length;
  exonBuilder.open = false;
  exonChoiceTranscript.replaceChildren(...transcripts.map(({id, label}) => new Option(label, id)));
  exonChoiceTranscript.value = defaultTranscript;
  const pasOrder = order.querySelector<HTMLOptionElement>('option[value="pas"]')!;
  pasOrder.hidden = pasOrder.disabled = !pasCatalog;
  order.value = 'position';
  clips.checked = false;
  setOrientation(false);
  utrDownload.removeAttribute('href');
  updateUtrControls();
  renderCombinationRules();
  showOriginal();
  if (hg38Catalog || dataset.localUtrs) await loadUtrs();
  trackAppearance.repaint();
  await updateTailView();
  const storedView = dataset.shared?.session ?? resume?.view;
  if (storedView) {
    const session = parseSession(JSON.stringify(storedView), exonIds, pasIds, sessionContext);
    restoringSession = true;
    try {
      await restoreSession(session);
      setStatus(dataset.shared ? `Shared window · ${region}` : 'Resumed last session.');
    } finally {
      restoringSession = false;
      updateButtons();
    }
  }
  ready = true;
  rememberCurrent();
}

let changingDataset = false;
let resuming = false;
let useStandardPicker = false;

function setRecoveryStatus(message: string) {
  recoveryStatus.textContent = message;
  recoveryStatus.hidden = !message;
}

async function loadDataset(prepare: () => Dataset | Promise<Dataset>, initialLoad = false,
  sources?: DatasetSources<File>, resume?: RecoverySession,
) {
  if (changingDataset) return;
  datasetStatus.classList.remove('error');
  if (active?.isBusy()) {
    datasetStatus.textContent = 'Wait for the current track operation to finish, then load the dataset.';
    return;
  }
  changingDataset = true;
  datasetFields.disabled = true;
  const viewerControls = document.querySelectorAll<HTMLElement>('header .actions, .query, #read-customizations, #reverse-view, #browser');
  viewerControls.forEach(element => { element.inert = true; });
  datasetStatus.textContent = initialLoad ? 'Opening viewer…' : 'Reading the selected GTF…';
  try {
    const dataset = await prepare();
    if (!dataset.demo) datasetStatus.textContent = 'Opening the reference and BAM tracks…';
    await start(dataset, sources, resume);
    datasetStatus.textContent = dataset.demo
      ? '' : `Loaded ${dataset.model.geneName}.`;
    return true;
  } catch (error) {
    datasetStatus.textContent = error instanceof Error ? error.message : String(error);
    datasetStatus.classList.add('error');
    if (!active) datasetPicker.open = true;
  } finally {
    viewerControls.forEach(element => { element.inert = false; });
    datasetFields.disabled = false;
    changingDataset = false;
  }
}

const selectedBams = new Map<string, {bam: File; index?: File}>();
const rememberedInputs = new WeakMap<HTMLInputElement, File>();

function setInputFile(input: HTMLInputElement, file?: File) {
  input.value = '';
  if (!file) {
    rememberedInputs.delete(input);
    return;
  }
  rememberedInputs.set(input, file);
  const selected = new DataTransfer();
  selected.items.add(file);
  input.files = selected.files;
}

function fillSourceFields(sources: DatasetSources<unknown>) {
  datasetForm.querySelector<HTMLSelectElement>('#dataset-assembly')!.value = sources.assembly;
  datasetForm.querySelector<HTMLInputElement>('#dataset-focus')!.value = sources.focus;
  datasetForm.querySelector<HTMLInputElement>('#dataset-feature-label')!.value = sources.featureLabelField;
}

function useReopenedFiles(sources: DatasetSources<File>) {
  fillSourceFields(sources);
  selectedBams.clear();
  for (const pair of sources.bams) selectedBams.set(pair.bam.name, pair);
  renderBamSelection();
  setInputFile(gtfInput, sources.gtf);
  setInputFile(utrBedInput, sources.utrs?.bed);
  setInputFile(pasTsvInput, sources.utrs?.pas);
}

function loadSources(sources: DatasetSources<File>, resume?: RecoverySession) {
  return loadDataset(() => customDataset(sources.assembly, sources.bams, sources.gtf, sources.focus,
    sources.featureLabelField, sources.utrs), false, sources, resume);
}

rememberSession.addEventListener('change', () => {
  if (rememberSession.checked) {
    setRecoveryStatus(filePicker && !useStandardPicker ? 'Choose files with this option on to remember read-only access on this browser.'
      : 'The view will be saved in this browser. Resume will ask you to select the files again.');
    active?.remember?.();
  } else {
    forgetRecovery();
    lastRecovery = pendingRecovery = undefined;
    resumeButton.hidden = true;
    setRecoveryStatus('');
  }
});

resumeButton.addEventListener('click', async () => {
  const recovery = lastRecovery;
  if (!recovery || resuming || changingDataset || active?.isBusy()) return;
  resuming = resumeButton.disabled = true;
  try {
    const sources = await reopenSources(recovery).catch(() => undefined);
    if (!rememberSession.checked) return;
    if (sources === 'more-permissions') {
      setRecoveryStatus('Click Resume last session again to grant access to the remaining files.');
      return;
    }
    if (sources) {
      useReopenedFiles(sources);
      if (await loadSources(sources, recovery)) pendingRecovery = undefined;
      return;
    }
    pendingRecovery = recovery;
    fillSourceFields(recovery.sources);
    setRecoveryStatus(`Select the same files, then click Load files to restore the view: ${sourceFiles(recovery.sources).map(file => file.name).join(', ')}.`);
  } finally {
    resuming = resumeButton.disabled = false;
  }
});

async function pickLocal(description: string, extensions: string[], multiple: boolean, apply: (files: File[]) => void) {
  try {
    apply(await pickRememberedFiles(description, extensions, multiple));
    clearDatasetError();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    useStandardPicker = true;
    setRecoveryStatus('The browser could not remember file access. Choose the files again with the standard picker. The view can still be saved.');
  }
}

function watchFileInput(input: HTMLInputElement, description: string, extensions: string[]) {
  input.addEventListener('click', event => {
    if (!rememberSession.checked || !filePicker || pendingRecovery || useStandardPicker) return;
    event.preventDefault();
    void pickLocal(description, extensions, false, ([file]) => setInputFile(input, file));
  });
  input.addEventListener('change', () => {
    rememberedInputs.delete(input);
    clearDatasetError();
  });
}

const inputFile = (input: HTMLInputElement) => rememberedInputs.get(input) ?? input.files?.[0];
function clearDatasetError() {
  if (datasetStatus.classList.contains('error')) {
    datasetStatus.classList.remove('error');
    datasetStatus.textContent = '';
  }
}

function renderBamSelection() {
  bamList.hidden = selectedBams.size === 0;
  bamSummary.textContent = selectedBams.size
    ? `${selectedBams.size} BAM ${selectedBams.size === 1 ? 'file' : 'files'} selected.`
    : 'Select BAM files and their matching .bai files.';
  bamList.replaceChildren(...[...selectedBams.values()].map(({bam, index}) => {
    const row = document.createElement('li');
    const description = document.createElement('div');
    const bamName = document.createElement('span');
    bamName.className = 'selected-file-name';
    bamName.textContent = bamName.title = bam.name;
    const indexName = document.createElement('span');
    indexName.className = 'selected-file-name selected-index-name';
    indexName.textContent = index?.name ?? 'Needs its .bai';
    if (index) indexName.title = index.name;
    description.append(bamName, indexName);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${bam.name}`);
    remove.addEventListener('click', () => {
      selectedBams.delete(bam.name);
      clearDatasetError();
      chooseBam.focus();
      renderBamSelection();
    });
    row.append(description, remove);
    return row;
  }));
}

watchFileInput(gtfInput, 'GTF annotation', ['.gtf', '.gtf.gz', '.gz']);
watchFileInput(utrBedInput, '3′ UTR models', ['.bed', '.bed12']);
watchFileInput(pasTsvInput, 'PAS catalog', ['.tsv', '.txt']);
chooseBam.addEventListener('click', () => {
  if (rememberSession.checked && filePicker && !pendingRecovery && !useStandardPicker) {
    void pickLocal('BAMs and indexes', ['.bam', '.bai'], true, addBamFiles);
  }
  else bamInput.click();
});
bamInput.addEventListener('change', () => {
  const files = Array.from(bamInput.files ?? []);
  bamInput.value = '';
  addBamFiles(files);
});

function addBamFiles(files: File[]) {
  if (!files.length) return;
  clearDatasetError();

  const bams = files.filter(file => /\.bam$/i.test(file.name));
  const nameConflict = bams.some(bam => {
    const previous = selectedBams.get(bam.name)?.bam;
    return previous && (previous.size !== bam.size || previous.lastModified !== bam.lastModified);
  });
  if (nameConflict || new Set(files.map(file => file.name)).size !== files.length) {
    bamSummary.textContent = 'Choose files with distinct filenames so each BAM can be paired with its index.';
    return;
  }
  for (const bam of bams) {
    selectedBams.set(bam.name, {bam, index: selectedBams.get(bam.name)?.index});
  }
  const byName = new Map(files.map(file => [file.name, file]));
  let matched = false;
  for (const entry of selectedBams.values()) {
    const [fullName, shortName] = bamIndexNames(entry.bam);
    const index = byName.get(fullName) ?? byName.get(shortName);
    if (index) {
      entry.index = index;
      matched = true;
    }
  }
  renderBamSelection();
  if (!bams.length && !matched) bamSummary.textContent = 'No selected index matched a BAM in the list.';
}

datasetForm.addEventListener('submit', event => {
  event.preventDefault();
  if (changingDataset || resuming) return;
  const assembly = datasetForm.querySelector<HTMLSelectElement>('#dataset-assembly')!.value as Assembly;
  const focus = datasetForm.querySelector<HTMLInputElement>('#dataset-focus')!.value.trim();
  const featureLabelField = datasetForm.querySelector<HTMLInputElement>('#dataset-feature-label')!.value.trim()
    || 'transcript_name';
  const gtf = inputFile(gtfInput);
  const bed = inputFile(utrBedInput);
  const pas = inputFile(pasTsvInput);
  if (Boolean(bed) !== Boolean(pas)) {
    datasetStatus.classList.add('error');
    datasetStatus.textContent = 'Select both the 3′ UTR BED12 and the matching PAS TSV.';
    (bed ? pasTsvInput : utrBedInput).focus();
    return;
  }
  const pairs: BamFiles[] = [];
  const missing: string[] = [];
  for (const {bam, index} of selectedBams.values()) {
    if (index) pairs.push({bam, index});
    else missing.push(bam.name);
  }
  if (pairs.length && !missing.length) {
    const sources: DatasetSources<File> = {assembly, focus, featureLabelField, bams: pairs, gtf,
      utrs: bed && pas ? {bed, pas} : undefined};
    const recovery = pendingRecovery;
    if (!recovery) {
      void loadSources(sources);
      return;
    }
    const files = sourceFiles(sources);
    const expected = sourceFiles(recovery.sources);
    const matches = expected.map(item => files.find(file => sameFile(file, item)));
    if (files.length !== expected.length || !matches.every((file): file is File => Boolean(file))) {
      setRecoveryStatus(`These files do not match the saved session. Select ${expected.map(file => file.name).join(', ')}.`);
      return;
    }
    let i = 0;
    const recovered = mapSources(recovery.sources, () => matches[i++]);
    void loadSources(recovered, recovery).then(loaded => { if (loaded) pendingRecovery = undefined; });
    return;
  }
  datasetStatus.classList.add('error');
  datasetStatus.textContent = missing.length
    ? `Add the matching .bai for ${missing.join(', ')}.`
    : 'Add at least one BAM and its matching .bai to load the reads.';
  chooseBam.focus();
});
if (document.querySelector('#locus-package') || bundledData.demo) {
  void loadDataset(() => embeddedDataset() ?? bundledData.demo!.dataset, true);
} else {
  datasetPicker.open = true;
}
