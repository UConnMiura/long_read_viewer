import bam from './assets/csnk1d-demo/CSNK1D.bam?url';
import index from './assets/csnk1d-demo/CSNK1D.bam.bai?url';
import gtf from './assets/csnk1d-demo/CSNK1D.gtf?url';
import annotation from './assets/csnk1d-demo/CSNK1D.gtf?raw';
import reference from './grch38-chr17.sizes?url&no-inline';
import bed from './assets/hg38-tandem-utrs.bed?url&no-inline';
import metadata from './assets/hg38-pas.tsv?url&no-inline';
import type {Dataset} from './dataset';
import {parseGeneModel} from './featureQueries';
import type {PolyALocus} from './polyA';
import {parseCatalog} from './utrCatalog';

export interface BundledData {
  demo?: {dataset: Dataset; annotation: string; polyA: PolyALocus};
  hg38?: {bed: string; metadata: string; load(): Promise<PolyALocus>};
}

const demo: Dataset = {
  id: 'CSNK1D-D7_1A-GRCh38-GENCODE-v43',
  reference: {
    id: 'grch38-chr17', name: 'GRCh38', fastaURL: reference, wholeGenomeView: false,
    ...{format: 'chromsizes'},
  },
  model: parseGeneModel(annotation, 'CSNK1D'),
  defaultTranscript: 'ENST00000314028.11',
  annotation: gtf,
  featureLabelField: 'transcript_name',
  samples: [{bam, index, name: 'D7 direct RNA reads'}],
  description: 'GRCh38 · D7 NGN2 neuron · Direct RNA-seq',
  demo: true,
};

const polyA: PolyALocus = {
  chr: 'chr17', strand: '-',
  sites: [
    // Source peak membership reconciles to the reviewed 75-nt meta-PAS counts.
    {id: 'PAS1', label: 'PAS1 · proximal', position: 82_244_362, memberPositions: [82_244_299, 82_244_362]},
    {id: 'PAS2', label: 'PAS2 · distal', position: 82_242_672, memberPositions: [82_242_672, 82_242_701]},
  ],
};

let pending: Promise<PolyALocus> | undefined;
export const bundledData: BundledData = {
  demo: {dataset: demo, annotation, polyA},
  hg38: {
    bed, metadata,
    load() {
      pending ??= fetch(metadata).then(async response => {
        if (!response.ok) throw new Error('Could not load the hg38 poly(A) site catalog.');
        return parseCatalog(await response.text());
      }).catch(error => {
        pending = undefined;
        throw error;
      });
      return pending;
    },
  },
};
