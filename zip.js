// Reads entries of a zip file one at a time, without loading the whole file into memory.
async function openZip(blob) {
  const incomplete = () => new Error('This is not a complete export file.');
  const view = async (start, end) => new DataView(await blob.slice(start, end).arrayBuffer());

  const tailStart = Math.max(0, blob.size - 65557);
  const tail = await view(tailStart, blob.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw incomplete();
  const count = tail.getUint16(at + 10, true);
  const size = tail.getUint32(at + 12, true);
  const offset = tail.getUint32(at + 16, true);
  if (count === 0xffff || offset === 0xffffffff) throw new Error('This export is too big for this version of the app.');
  if (offset + size > blob.size) throw incomplete();

  const directory = await view(offset, offset + size);
  const names = new TextDecoder();
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > directory.byteLength || directory.getUint32(p, true) !== 0x02014b50) throw incomplete();
    const nameLength = directory.getUint16(p + 28, true);
    const name = names.decode(new Uint8Array(directory.buffer, p + 46, nameLength));
    entries.set(name, {
      method: directory.getUint16(p + 10, true),
      size: directory.getUint32(p + 20, true),
      offset: directory.getUint32(p + 42, true),
    });
    p += 46 + nameLength + directory.getUint16(p + 30, true) + directory.getUint16(p + 32, true);
  }

  async function read(name, type) {
    const entry = entries.get(name);
    if (!entry) throw new Error('The export is missing ' + name + '.');
    const local = await view(entry.offset, entry.offset + 30);
    const start = entry.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const packed = blob.slice(start, start + entry.size);
    if (entry.method === 0) return new Blob([packed], { type });
    const stream = packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Blob([await new Response(stream).arrayBuffer()], { type });
  }

  return {
    has: name => entries.has(name),
    blob: read,
    json: async name => JSON.parse(await (await read(name)).text()),
  };
}
