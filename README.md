# Long Read Viewer

A browser-based long-read viewer that uses IGV.js to compare alignments by exon inclusion and skipping. 

This browser provides functionality that IGV distributions and the UCSC Genome Browser lack by default. Some of the functionality is very general, such as being able to provide a functional, browsable snapshot of a locus of interest (including .bam read information) that can be easily sent to a collaborator in a .zip file. Other functions are very useful for long-read RNA-seq data in particular, such as being able to show reads that have a specific combination of exons and alternative 3'UTRs. 

It opens with a small bundled direct RNA-seq demo at one gene locus.

## Acknowledgments

Long Read Viewer uses IGV.js for genome navigation, track rendering, and interaction with aligned reads and annotations. We thank the Integrative Genomics Viewer team and contributors for developing and maintaining the library. [Integrative Genomics Viewer project](https://igv.org/)

Robinson JT, Thorvaldsdottir H, Turner D, Mesirov JP. “igv.js: an embeddable JavaScript implementation of the Integrative Genomics Viewer (IGV).” *Bioinformatics*. 2023, 39(1), btac830. [doi:10.1093/bioinformatics/btac830](https://doi.org/10.1093/bioinformatics/btac830)

## GitHub Pages

Follow the [CALM1 screenshot tutorial](https://uconnmiura.github.io/long_read_viewer/tutorial.html) to load an indexed BAM and annotations, combine exon and 3′ UTR choices, inspect poly(A) tails, and share a browsable locus.

The [hosted viewer](https://uconnmiura.github.io/long_read_viewer/) opens at **Load Data**. Select your BAM, its index, and an optional GTF. For clickable 3′ UTRs, also select a matching [BED12 and PAS TSV](#3-utr-catalog-downloads-and-format). The lab demo and catalog are available in the private repository. Custom hg38 and dm6 datasets use the online UCSC reference.

The manually triggered **Deploy Long Read Viewer to GitHub Pages** workflow runs `npm run build:pages`. This writes the verified public files to `dist-pages/`. The standard `npm run build` includes the lab assets and writes to `dist/`.

## Run locally

```sh
npm ci
npm run dev
```

Open the printed local URL. Directly opening `index.html` shows launch instructions. The viewer starts at the CSNK1D interval from the GTF. Open **Build an exon–UTR combination** to filter the reads. Use the IGV track menu to remove an individual comparison, or **Show all reads** to clear the selection and close all exon and PAS comparison tracks.

Use `npm run build` to type-check and build the app and `npm run preview` to serve the build locally. The [demo bundle notes](src/assets/csnk1d-demo/README.md) record the sample, genome build, and provenance. The bundled demo uses local assets and GRCh38 chr17 length metadata for offline navigation.

## Five-minute beta check

1. Open the viewer. Expand **Build an exon–UTR combination** and select **Exon 9** in the **Exon choices** track. Click the **PAS1 · proximal** block in the **CSNK1D 3′ UTRs** track, then click **Add combination track**. At the starting locus, the demo should report 7 matching alignments out of 122.
2. Click **Share this locus**, extract the downloaded ZIP, and open **Open Long Read Viewer.html** from the extracted folder. Check that the original and comparison tracks are present and that you can still change exon or PAS filters. Creating the ZIP uses online reference and tool resources. The extracted HTML opens offline.
3. Try a dataset of your own under **Load Data**. In feedback, include your operating system, browser version, genome assembly, and the step that failed. Share locus ZIPs only with people authorized to receive the data. The ZIP contains reads, annotations, and reference sequence for the shared locus.

## Load Data

1. Open **Load Data** and choose **Human (hg38 / GRCh38)** or **Drosophila melanogaster (dm6)**.
2. Click **Add BAMs and indexes** to select one or more coordinate-sorted BAMs and their matching `sample.bam.bai` or `sample.bai` files. Use distinct BAM filenames for pairing. You can add files in several passes. Use **Remove** to take a BAM off the list before loading. Each BAM opens in a separate track at the same locus.
3. Enter a gene name, gene ID, or 1-based chromosome interval such as `chr5:140671872-140672328`. Select a matching `.gtf` or `.gtf.gz` for gene searches and exon tools. With a GTF, leaving the field blank opens the first gene with transcript exons. Intervals can also open with just the BAM and its index. Click **Load files**.

**Feature label field** controls the labels in the GTF track. The default is `transcript_name`. Enter another GTF attribute, such as `transcript_id` or `gene_name`, and click **Load files** to apply it. Transcripts missing the chosen attribute use their ID.

The BAM, BAI, and GTF are read locally in the browser. IGV.js retrieves reference sequence and chromosome metadata from [UCSC](https://hgdownload.soe.ucsc.edu/downloads.html). The viewer scans the GTF for a matching gene or gene models that overlap the requested interval. Allow extra time for a whole-genome GTF. To change the focus, enter a new gene or interval and click **Load files** again. For an initial view over 100 kb, zoom in to see alignments.

Custom datasets support exon include/skip comparisons, combinations of exon rules, and poly(A) length sorting when a BAM carries `pt` tags. An exon filter creates a separate comparison track for each loaded BAM. The local build opens custom hg38 datasets with the bundled D0/D7 3′ UTR track unless you select your own catalog files.

## Exon filtering

- GTF coordinates are converted to 0-based half-open intervals. The **Exon choices** track uses the selected transcript's exon numbers.
- Inclusion is a prototype overlap rule. A record passes if its aligned blocks cover at least 10 exon bases, or the entire exon if it is shorter than 10 bases. Soft clips, deletions, and splice skips contribute zero bases. Records are classified individually and retained with their full alignments. The viewer reports matching alignments.
- Skipping requires a splice junction whose skipped interval covers the entire selected exon, with aligned sequence on both sides. A larger junction can bypass several exons, including the selected one. Deletions, partial junction overlaps, and alignments that end before the exon do not qualify.
- IGV.js 3.8.10 exposes annotation clicks publicly. Its BAM track can highlight reads, but its documented BAM filters are load-time options and it exposes no public dynamic predicate. [IGV.js release notes](https://github.com/igvteam/igv.js/releases/tag/v3.8.0) · [Alignment track documentation](https://igv.org/doc/igvjs/tracks/Alignment-Track/)
- The local adapter reuses the original track's BAM source, shares the most recent interval request across comparisons, and builds each comparison track's display container and coverage from matching records. Stock IGV.js still packs and renders reads. The adapter depends on internal methods in the pinned version. No BAM rewrite or IGV.js fork is required.

## Poly(A) ends and tail estimates

- **Read order** applies to the original and exon comparison tracks. Choose **3′ end, then tail length** for PAS groups with longest estimated tails first within each group, or **Poly(A) tail length** to sort without groups. Click a read to inspect its Oxford Nanopore `pt` estimate, endpoint group, and observed terminal A run.
- The reviewed CSNK1D SE_24930 catalog supplies two GRCh38 sites. PAS1 is proximal at chr17:82,244,362 and PAS2 is distal at chr17:82,242,672 on the minus strand. The site representatives come from the project’s bounded 75-nt meta-PAS catalog. The local source-peak sample counts reconcile with the reviewed meta-PAS counts. PAS1 contains peaks at 82,244,299 and 82,244,362. PAS2 contains peaks at 82,242,672 and 82,242,701.

  For primary, same-strand alignments with MAPQ ≥10 and `pt` ≥10 nt, the viewer assigns the aligned 3′ end to the cluster with the nearest member peak within 20 nt. Ties between clusters stay ambiguous. Other endpoints, ambiguous ends, reads below the tail-support threshold, and ineligible alignments appear in their own groups.
- **Show poly(A) soft clips** shows an observed terminal run of at least three As at the read’s 3′ end when the alignment passes the same tail-support rule. On the reverse strand the BAM stores these bases as Ts. The viewer renders the observed bases only. The length of the visible run can differ from the signal-based `pt` estimate, and an estimated tail can have no visible clipped bases.

## Select reads by 3′ UTR

**Show 3′ UTRs** opens a BED track with one clickable row per reviewed PAS. Click a UTR block to add the full alignments assigned to that PAS. When the exon–UTR builder is open, clicking a UTR block selects its PAS for the draft. The original reads, exon comparisons, and other PAS tracks stay visible. **Download BED** saves the displayed models. Closing the annotation with **Hide 3′ UTRs** keeps open read tracks available for comparison.

## 3′ UTR catalog downloads and format

| File | What it supplies |
| --- | --- |
| [Download the hg38 BED12](src/assets/hg38-tandem-utrs.bed?raw=1) | 22,962 spliced 3′ UTR models drawn as clickable blocks. Each model ends at a polyadenylation site (PAS). |
| [Download the matching hg38 PAS TSV](src/assets/hg38-pas.tsv?raw=1) | 35,239 PAS records with representative coordinates and member peaks for assigning reads. |

Sign in to GitHub with repository access to download both files. In the [hosted viewer](https://uconnmiura.github.io/long_read_viewer/), select **Human (hg38 / GRCh38)** and your BAM, BAI, and optional GTF under **Load Data**. Choose the downloaded files under **3′ UTR models (BED12)** and **PAS catalog (TSV)**, then click **Load files**. The 3′ UTR track opens automatically. The browser reads the files locally.

### BED12 models

The BED is a tab-delimited file with 12 columns and no column header. `chromStart` is zero-based and `chromEnd` is exclusive. `blockSizes` gives exonic block lengths and `blockStarts` gives their offsets from `chromStart`. The fourth field, `name`, holds the PAS ID and must match `id` in the TSV. The lab BED sets `thickStart` and `thickEnd` to the same coordinate for its noncoding models. [UCSC BED specification](https://genome.ucsc.edu/FAQ/FAQformat.html#format1)

```text
chrom  chromStart  chromEnd  name  score  strand  thickStart  thickEnd  itemRgb  blockCount  blockSizes  blockStarts
```

### PAS metadata TSV

The TSV has a header and one row per PAS. The first five columns are required in this order. Separate columns with tabs and member positions with commas.

| Column | Meaning |
| --- | --- |
| `id` | Unique site ID. Match this to the BED12 `name` field. |
| `chrom` | Reference chromosome or contig. |
| `strand` | `+` or `-`, matching the BED model. |
| `pas_1based` | Representative PAS position, within the model when the PAS has a BED row. |
| `member_positions_1based` | One or more 1-based source peak positions used for read assignment. |
| `label` | Optional display label in column 6, such as `CSNK1D PAS3`. A model with a blank label uses the site ID. |
| `transcript_id` | Optional source transcript identifier in column 7. |

The viewer uses the aligned, strand-aware 3′ end to find the nearest same-strand member peak within 20 nt. Eligible alignments are primary with MAPQ ≥10 and an ONT `pt` estimate ≥10 nt. Sites with no BED model still compete for assignment. Keep those TSV rows when using the supplied pair. A tie between sites stays ambiguous.

### Catalog scope and provenance

The PAS calls were derived from direct RNA sequencing of human embryonic stem cells (D0 hESCs) and their NGN2-induced neuronal derivatives (D7). The sequencing data were published in *Nature Communications* in 2026. [Zhang et al., “Leveraging long read RNA-seq to decipher neuronal regulation of alternative polyadenylation”](https://www.nature.com/articles/s41467-026-76377-8)

The default hg38 track uses the D0/D7 bounded 75-nt meta-PAS catalog and the GENCODE v43 primary-assembly GTF. It contains 22,962 BED12 models across 6,976 gene loci. Each shared UTR path must contain at least two catalog endpoints in its terminal 3′ UTR block. Paths are chosen by the number of uncovered sites they represent, with MANE Select preferred on a tie. Sites are numbered 5′→3′ within each gene. The BED uses stable cluster IDs, and the [PAS metadata TSV](src/assets/hg38-pas.tsv) gives each site its display label and source peaks. The generator is [build_hg38_utrs.py](scripts/build_hg38_utrs.py).

The source peak membership was reconstructed using the project's v43 terminal-exon assignment and bounded 75-nt consolidation, with the existing peak20 clusters and sample counts. All 35,239 frozen sites and their per-sample `pt >= 10` counts reconciled. The catalog covers PAS supported in the project's human D0/D7 dataset. For dm6, use a catalog built on dm6 coordinates.

The CSNK1D demo keeps its two reviewed tandem sites. Its BED uses the post-stop UTR of GENCODE v43 MANE Select transcript `ENST00000314028.11`, clipped to each PAS representative. The BED spans are 419 nt for PAS1 and 2,109 nt for PAS2.

## Combine exon and UTR choices

Open **Build an exon–UTR combination** to show **Exon choices** and **CSNK1D 3′ UTRs** together. Choose a transcript and click exon blocks to cycle through **included** (green), **skipped** (orange), and cleared. Click a UTR block to require that PAS, or click the selected block again to clear it. Use one exon, several exons, a PAS alone, or exons and a PAS together. Use the IGV zoom controls to pick narrow exons.

Click **Add combination track** to display alignments that satisfy every rule on the same read. Remove or clear draft rules to build another pattern while keeping existing tracks.

The comparison header ends with the selected PAS when the combination includes one. If no loaded reads match, a notification names the affected BAMs when some samples have matches.

## Appearance

Use **Dark mode** for a black track background. The browser remembers the theme.

Choose a local JPEG, PNG, WebP, or PDF under **Track background**. The viewer uses the first page of a PDF and tones down the background behind the tracks. A background file is used for the current page and remains local.

## Reverse the display

Open **Appearance** and click **Reverse** to display the locus with descending genomic coordinates. This puts minus-strand genes in 5′ to 3′ order from left to right. The ruler, reads, exons, and 3′ UTR tracks flip together. Base letters and colors follow their original reference orientation. Click **Reverse** again to return to ascending coordinates. The direction is saved with sessions and shared loci.

## Save and reopen a session

**Save Session** downloads a versioned JSON file for the current gene. **Open Session** restores the genomic view, track order, read display settings, selections, draft rules, and open comparison tracks. The file stores comparison recipes and the dataset identifier. For custom data, select the same BAMs in the same order and load the same GTF, assembly, and gene before opening the session. Earlier CSNK1D demo sessions can still be opened.

### Resume after refreshing or leaving

The browser can show a confirmation before leaving a page with local data loaded. Under **Load Data**, turn on **Remember last session in this browser** before choosing your files. The browser saves the view and the list of input files. Where the browser supports read-only file handles, it can also remember access to those files. On the next visit, choose **Resume last session** and grant read access if prompted. If read access is unavailable, select the listed files and click **Load files** to restore the view. Turning off the checkbox clears the saved session for this browser. The viewer stores file references and settings locally without copying the BAM, GTF, or catalog contents into browser storage.

## Share a locus

Open a single window of up to 1 Mb and click **Share this locus**. The export uses each BAM's index to extract records overlapping the visible interval and rebuilds the index for each extracted BAM. It includes the overlapping annotation and features referenced by saved filters, the local reference bases, and the saved track state. A read crossing an interval edge keeps its full alignment record.

Extract the downloaded ZIP and open **Open Long Read Viewer.html** in a browser. The recipient can open the file offline, zoom within the shared interval, and add exon or PAS filters. The `data` folder contains copies of the BAM, BAI, GTF, FASTA, saved session, and available PAS data for use outside the viewer. Creating an export uses browser-side [Biowasm samtools](https://biowasm.com/cdn/v3/samtools/1.17) and the installed viewer build. If you are running a development server that was already open before the export code changed, run `npm run build` again to refresh the share template.
