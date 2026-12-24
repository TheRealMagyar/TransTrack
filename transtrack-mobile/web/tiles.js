// The base map comes through the Rust library, which keeps every piece on the phone for a time without the internet.
const SOURCE = 'https://tiles.openfreemap.org/';

maplibregl.addProtocol('kept', async ({ url, type }, stop) => {
  const r = await fetch(`/map/${url.slice('kept://'.length)}`, { signal: stop.signal });
  if (!r.ok) throw new Error(`Térkép: ${r.status}`);
  return { data: type === 'json' ? await r.json() : await r.arrayBuffer() };
});
export const transformRequest = (url) => ({ url: url.startsWith(SOURCE) ? `kept://${url.slice(SOURCE.length)}` : url });
/** Shown when the phone has never seen the real map: the vehicles still need something to stand on. */
export const blank = (color) => ({ version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': color } }] });
