import type {PolyALocus, PolyASite} from './polyA';

export function catalogChromosomeKey(chr: string) {
  const name = chr.replace(/^chr/i, '');
  return name === 'MT' ? 'M' : name;
}
export function parseCatalog(text: string): PolyALocus {
  const sites: PolyASite[] = [];
  const byChromosome = new Map<string, {position: number; site: PolyASite}[]>();
  for (const line of text.trimEnd().split(/\r?\n/).slice(1)) {
    const [id, chr, strand, position, members, label = ''] = line.split('\t');
    const site = {id, label, position: Number(position), memberPositions: members.split(',').map(Number)};
    if (label) sites.push(site);
    const key = `${catalogChromosomeKey(chr)}:${strand}`;
    const peaks = byChromosome.get(key) ?? [];
    for (const member of site.memberPositions) peaks.push({position: member, site});
    byChromosome.set(key, peaks);
  }
  for (const peaks of byChromosome.values()) peaks.sort((a, b) => a.position - b.position);

  return {
    sites,
    candidates(chr, strand, position, tolerance) {
      const peaks = byChromosome.get(`${catalogChromosomeKey(chr)}:${strand}`);
      if (!peaks) return [];
      let first = 0;
      let end = peaks.length;
      while (first < end) {
        const middle = (first + end) >>> 1;
        if (peaks[middle].position < position - tolerance) first = middle + 1;
        else end = middle;
      }
      if (first === peaks.length || peaks[first].position > position + tolerance) return [];
      const nearby = new Set<PolyASite>();
      for (let i = first; i < peaks.length && peaks[i].position <= position + tolerance; i++) {
        nearby.add(peaks[i].site);
      }
      return nearby;
    },
  };
}

export async function readUtrFiles(bedFile: File, pasFile: File) {
  const [bedText, metadataText] = await Promise.all([bedFile.text(), pasFile.text()]);
  const rows = (text: string) => text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  const models = rows(bedText).filter(line => !/^(?:#|(?:browser|track)(?:\s|$))/.test(line));
  if (!models.length) throw new Error('The BED12 contains no 3′ UTR models.');

  const metadata = rows(metadataText);
  const [header, ...sites] = metadata;
  const columns = ['id', 'chrom', 'strand', 'pas_1based', 'member_positions_1based'];
  if (!header || columns.some((column, i) => header.split('\t')[i] !== column)) {
    throw new Error(`The PAS TSV must begin with these columns: ${columns.join(', ')}.`);
  }
  const positiveInteger = (value?: string) => /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) && Number(value) > 0;
  const byId = new Map<string, string[]>();
  sites.forEach((row, index) => {
    const parts = row.split('\t');
    const [id, chr, strand, position, peaks] = parts;
    if (!id || byId.has(id) || !chr || !['+', '-'].includes(strand) || !positiveInteger(position)
        || !peaks?.split(',').every(positiveInteger)) {
      throw new Error(`Invalid or duplicate PAS entry on TSV data row ${index + 1}.`);
    }
    byId.set(id, parts);
  });

  models.forEach((row, index) => {
    const parts = row.split('\t');
    const [chr, start, end, id, , strand, , , , blocks, sizes, offsets] = parts;
    const sizesList = sizes?.replace(/,$/, '').split(',') ?? [];
    const offsetsList = offsets?.replace(/,$/, '').split(',') ?? [];
    if (parts.length < 12 || !chr || !id || !['+', '-'].includes(strand) || !/^\d+$/.test(start)
        || !positiveInteger(end) || Number(start) >= Number(end) || !positiveInteger(blocks)
        || sizesList.length !== Number(blocks) || offsetsList.length !== Number(blocks)
        || !sizesList.every(positiveInteger) || !offsetsList.every(offset => /^\d+$/.test(offset))
        || sizesList.some((size, i) => Number(offsetsList[i]) + Number(size) > Number(end) - Number(start))) {
      throw new Error(`Invalid 3′ UTR on BED12 data row ${index + 1}.`);
    }
    const site = byId.get(id);
    if (!site || catalogChromosomeKey(site[1]) !== catalogChromosomeKey(chr) || site[2] !== strand
        || Number(site[3]) <= Number(start) || Number(site[3]) > Number(end)) {
      throw new Error(`BED12 model ${id} needs a matching PAS TSV entry on the same chromosome and strand, within the model.`);
    }
    site[5] ||= id;
  });

  const labeledHeader = header.split('\t').length === columns.length ? `${header}\tlabel` : header;
  const pas = [labeledHeader, ...Array.from(byId.values(), values => values.join('\t'))].join('\n') + '\n';
  return {bed: models.join('\n') + '\n', pas, catalog: parseCatalog(pas)};
}
