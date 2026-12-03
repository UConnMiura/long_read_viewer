# CSNK1D demo bundle

- Genome assembly is human GRCh38 (hg38), chr-prefixed. The 1-based inclusive window is `chr17:82239023-82273700` on the minus strand.
- The Miura lab direct RNA-seq sample is the D7 NGN2 neuron run `D7_1A` (`D7_rep1`) from the Zhang et al. dataset. The BAM contains 122 original alignments overlapping the annotated gene span. The demo copy omits the program header and per-read source filenames and uses a demo read group. The reads, alignments, and `pt` values are retained. The BAI was rebuilt for this copy.
- The GTF contains 257 CSNK1D feature records from GENCODE v43 (GRCh38.p13). GENCODE retains its own terms. [GENCODE Release 43](https://www.gencodegenes.org/human/release_43.html)
- The bundled hg38 PAS TSV and UTR BED are a separate lab-derived catalog based on D0/D7 data and GENCODE v43. See the [viewer README](../../../README.md#select-reads-by-3-utr) for the generation method.
