import type {PolyALocus, PolyASite} from './polyA';

function chromosomeKey(chr: string) {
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
    const key = `${chromosomeKey(chr)}:${strand}`;
    const peaks = byChromosome.get(key) ?? [];
    for (const member of site.memberPositions) peaks.push({position: member, site});
    byChromosome.set(key, peaks);
  }
  for (const peaks of byChromosome.values()) peaks.sort((a, b) => a.position - b.position);

  return {
    sites,
    candidates(chr, strand, position, tolerance) {
      const peaks = byChromosome.get(`${chromosomeKey(chr)}:${strand}`);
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
