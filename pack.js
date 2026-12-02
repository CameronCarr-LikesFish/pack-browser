// Reads the mod's export (see PackFile.java) one entry at a time, without loading the whole file into
// memory: a start mark, the entries, a JSON index, its length in four bytes and an end mark.
async function openPack(blob) {
  const incomplete = () => new Error('This is not a complete export file.');
  const text = async (start, end) => new TextDecoder().decode(await blob.slice(start, end).arrayBuffer());

  if (await text(0, 8) !== 'TLPACK1\n') {
    throw new Error('This is not an export from the mod. Choose the .tlpack file.');
  }
  if (blob.size < 20 || await text(blob.size - 8, blob.size) !== 'TLPEND1\n') throw incomplete();
  const length = new DataView(await blob.slice(blob.size - 12, blob.size - 8).arrayBuffer()).getUint32(0, true);
  const from = blob.size - 12 - length;
  if (from < 8) throw incomplete();
  let index;
  try {
    index = JSON.parse(await text(from, from + length));
  } catch (e) {
    throw incomplete();
  }
  const entries = new Map(Object.entries(index));
  for (const [place, size] of entries.values()) {
    if (place < 8 || place + size > from) throw incomplete();
  }

  async function read(name, type) {
    const entry = entries.get(name);
    if (!entry) throw new Error('The export is missing ' + name + '.');
    const [place, size, compressed] = entry;
    const packed = blob.slice(place, place + size);
    if (!compressed) return new Blob([packed], { type });
    const stream = packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Blob([await new Response(stream).arrayBuffer()], { type });
  }

  return {
    has: name => entries.has(name),
    names: () => [...entries.keys()],
    blob: read,
    json: async name => JSON.parse(await (await read(name)).text()),
  };
}
