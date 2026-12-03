const chunkSize = 512 * 1024;

// BGZF stores the compressed member size in a gzip BC extra subfield.
function memberSize(bytes: DataView, start: number): number | undefined {
  if (bytes.byteLength - start < 12 || bytes.getUint16(start) !== 0x1f8b
      || !(bytes.getUint8(start + 3) & 4)) return;
  const extraEnd = start + 12 + bytes.getUint16(start + 10, true);
  if (extraEnd > bytes.byteLength) return;
  for (let extra = start + 12; extra + 4 <= extraEnd;) {
    const size = bytes.getUint16(extra + 2, true);
    if (extra + 4 + size > extraEnd) return;
    if (bytes.getUint16(extra) === 0x4243 && size === 2) {
      const length = bytes.getUint16(extra + 4, true) + 1;
      return length >= extraEnd - start + 8 ? length : undefined;
    }
    extra += 4 + size;
  }
}

export async function isBgzf(file: File) {
  return memberSize(new DataView(await file.slice(0, 65_536).arrayBuffer()), 0) !== undefined;
}

function inflate(blob: Blob) {
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

export async function* bgzfChunks(file: File) {
  let concatenate = true;
  for (let start = 0; start < file.size;) {
    const input = await file.slice(start, start + chunkSize).arrayBuffer();
    const bytes = new DataView(input);
    const ends: number[] = [];
    let end = 0;
    let decodedSize = 0;
    while (end < input.byteLength) {
      const size = memberSize(bytes, end);
      if (size === undefined || end + size > input.byteLength) break;
      end += size;
      ends.push(end);
      decodedSize += bytes.getUint32(end - 4, true);
    }
    if (!end || (start + input.byteLength === file.size && end !== input.byteLength)) {
      throw new Error('The BGZF annotation contains an invalid or truncated block.');
    }

    const compressed = new Blob([new Uint8Array(input, 0, end)]);
    let decoded: ArrayBuffer | undefined;
    if (concatenate && ends.length > 1) {
      try {
        const batch = await inflate(compressed);
        if (batch.byteLength === decodedSize) decoded = batch;
      } catch {
        // Some browsers only accept one gzip member per DecompressionStream.
      }
      concatenate = Boolean(decoded);
    }
    if (decoded) {
      yield decoded;
    } else {
      const members = await Promise.all(ends.map((stop, i) => inflate(compressed.slice(ends[i - 1] ?? 0, stop))));
      for (const member of members) yield member;
    }
    start += end;
  }
}
