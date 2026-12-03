"""Build the viewer BED12 and PAS metadata from the project’s frozen hg38 catalog."""

import argparse
from collections import defaultdict
import csv
from dataclasses import dataclass, field
import gzip
from pathlib import Path
import re


def rows(path):
    with gzip.open(path, "rt") as handle:
        yield from csv.DictReader(handle, delimiter="\t")


def fingerprint(row):
    return tuple(row[key] for key in (
        "gene_id", "chrom", "strand", "pas_1based", "reads_pt_ge_10",
        "terminal_exon_start_1based", "terminal_exon_end_1based",
    ))


@dataclass
class Transcript:
    mane: bool = False
    stops: list = field(default_factory=list)
    utrs: list = field(default_factory=list)

    def three_prime_blocks(self, strand):
        if not self.stops:
            return []
        if strand == "-":
            stop = min(start for start, _ in self.stops)
            clipped = [(start, min(end, stop)) for start, end in self.utrs]
        else:
            stop = max(end for _, end in self.stops)
            clipped = [(max(start, stop), end) for start, end in self.utrs]
        return sorted({(start, end) for start, end in clipped if start < end})


def read_utr_paths(gtf, genes):
    paths = defaultdict(dict)
    attr = re.compile(r'(?:^|;\s*)(gene_id|transcript_id) "([^"]+)"')
    with gzip.open(gtf, "rt") as handle:
        for line in handle:
            if line.startswith("#"):
                continue
            chrom, _, kind, lo, hi, _, strand, _, attributes = line.rstrip("\n").split("\t")
            if kind not in {"transcript", "stop_codon", "UTR", "three_prime_utr"}:
                continue
            fields = dict(attr.findall(attributes))
            gene = (fields.get("gene_id"), chrom, strand)
            if gene not in genes or "transcript_id" not in fields:
                continue
            entry = paths[gene].setdefault(fields["transcript_id"], Transcript())
            if kind == "transcript":
                entry.mane = 'tag "MANE_Select"' in attributes
            else:
                blocks = entry.stops if kind == "stop_codon" else entry.utrs
                blocks.append((int(lo) - 1, int(hi)))
    return paths


def bed_fields(site, blocks):
    chrom, strand = site["chrom"], site["strand"]
    end_base = int(site["pas_1based"])
    clipped = ([(max(start, end_base - 1), end) for start, end in blocks] if strand == "-"
               else [(start, min(end, end_base)) for start, end in blocks])
    clipped = [(start, end) for start, end in clipped if start < end]
    start, end = clipped[0][0], clipped[-1][1]
    return [chrom, start, end, site["cluster_id"], 0, strand, start, start, 0, len(clipped),
            ",".join(str(hi - lo) for lo, hi in clipped),
            ",".join(str(lo - start) for lo, _ in clipped)]


def select_tandem_models(sites, paths, strand):
    candidates = []
    for transcript_id, path in paths.items():
        blocks = path.three_prime_blocks(strand)
        if not blocks:
            continue
        start, end = blocks[0] if strand == "-" else blocks[-1]
        compatible = {site["cluster_id"] for site in sites if start < int(site["pas_1based"]) <= end}
        if len(compatible) >= 2:
            candidates.append((transcript_id, path.mane, blocks, compatible))
    available = {site["cluster_id"] for site in sites}
    models = {}
    while candidates:
        # Maximize coverage of unused PAS. Prefer MANE Select on a tie.
        transcript, _, blocks, compatible = min(
            candidates, key=lambda item: (-len(item[3] & available), not item[1], item[0])
        )
        compatible = compatible & available
        if len(compatible) < 2:
            break
        for site in compatible:
            models[site] = (transcript, blocks)
        available -= compatible
    return models


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("catalog", "reconstructed-catalog", "membership", "gtf", "output-dir"):
        parser.add_argument(f"--{option}", type=Path, required=True)
    args = parser.parse_args()

    reconstructed = defaultdict(list)
    for row in rows(args.reconstructed_catalog):
        reconstructed[fingerprint(row)].append(row["cluster_id"])
    members = defaultdict(set)
    for row in rows(args.membership):
        members[row["meta_cluster_id"]].add(int(row["source_pas_1based"]))

    genes = defaultdict(list)
    catalog = list(rows(args.catalog))
    peaks = {}
    for site in catalog:
        ids = reconstructed[fingerprint(site)]
        source_peaks = members[ids[0]] if len(ids) == 1 else set()
        if int(site["pas_1based"]) not in source_peaks:
            continue
        peaks[site["cluster_id"]] = sorted(source_peaks)
        genes[(site["gene_id"], site["chrom"], site["strand"])].append(site)

    # A partly reconciled gene can lose a competing PAS. Keep its rows out of
    # the BED so it cannot be mistaken for a complete tandem model.
    unreconciled_genes = {
        (site["gene_id"], site["chrom"], site["strand"])
        for site in catalog if site["cluster_id"] not in peaks
    }
    eligible = {gene for gene, sites in genes.items() if len(sites) >= 2 and gene not in unreconciled_genes}
    transcripts = read_utr_paths(args.gtf, eligible)
    display = {}
    bed = []
    for gene, paths in transcripts.items():
        strand = gene[2]
        sites = genes[gene]
        models = select_tandem_models(sites, paths, strand)
        ordered = sorted((site for site in sites if site["cluster_id"] in models),
                         key=lambda site: int(site["pas_1based"]), reverse=strand == "-")
        for number, site in enumerate(ordered, 1):
            site_id = site["cluster_id"]
            transcript, blocks = models[site_id]
            display[site_id] = (f"{site['gene_name']} PAS{number}", transcript)
            bed.append(bed_fields(site, blocks))

    args.output_dir.mkdir(parents=True, exist_ok=True)
    with (args.output_dir / "hg38-tandem-utrs.bed").open("w", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t", lineterminator="\n")
        writer.writerows(sorted(bed, key=lambda row: (row[0], row[1], row[2], row[3])))
    with (args.output_dir / "hg38-pas.tsv").open("w", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t", lineterminator="\n")
        writer.writerow(["id", "chrom", "strand", "pas_1based", "member_positions_1based", "label", "transcript_id"])
        for site in catalog:
            site_id = site["cluster_id"]
            if site_id not in peaks:
                continue
            writer.writerow([site_id, site["chrom"], site["strand"], site["pas_1based"],
                             ",".join(map(str, peaks[site_id])), *display.get(site_id, ("", ""))])
    print(f"{len(peaks):,}/{len(catalog):,} catalog sites reconciled; {len(bed):,} BED rows across "
          f"{len({(site['gene_id'], site['chrom'], site['strand']) for site in catalog if site['cluster_id'] in display}):,} gene loci")


if __name__ == "__main__":
    main()
