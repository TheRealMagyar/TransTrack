// The picture of the front page: every vehicle that is out right now, drawn where it is. Together they show the country.
const MODES = { train: ['vonat', '#ffffff'], hev: ['HÉV', '#7dffb0'], metro: ['metró', '#e3a6ff'], tram: ['villamos', '#ffd400'], trolley: ['troli', '#ff7a6b'], bus: ['busz', '#5ff0ff'], coach: ['távolsági busz', '#ffb046'], ferry: ['hajó', '#9ff0e4'] };
const TOWNS = [['Budapest', 47.498, 19.04], ['Győr', 47.687, 17.65], ['Debrecen', 47.53, 21.63], ['Szeged', 46.253, 20.148], ['Pécs', 46.07, 18.232], ['Miskolc', 48.103, 20.79]];
const WEST = 16.05, EAST = 22.95, SOUTH = 45.72, NORTH = 48.6, SQUEEZE = Math.cos((47.2 * Math.PI) / 180);
const canvas = document.querySelector('#land'), g = canvas.getContext('2d'), live = document.querySelector('#live');
const still = matchMedia('(prefers-reduced-motion:reduce)'), about = new Map(), dots = new Map();
let feed = null, frame = 0, box = null;

/** Where the country goes: beside the words on a wide screen, below them on a narrow one. */
function measure() {
  const w = canvas.clientWidth, h = canvas.clientHeight, sharp = Math.min(2, devicePixelRatio || 1), narrow = innerWidth <= 820;
  canvas.width = w * sharp; canvas.height = h * sharp;
  g.setTransform(sharp, 0, 0, sharp, 0, 0);
  const say = document.querySelector('.say').getBoundingClientRect(), top = canvas.getBoundingClientRect().top;
  const room = narrow ? { x: 14, y: say.bottom - top + 6, w: w - 28, h: h - (say.bottom - top) - 20 } : { x: say.right + 10, y: 90, w: w - say.right - 10 - w * 0.03, h: h - 130 };
  const scale = Math.min(room.w / ((EAST - WEST) * SQUEEZE), room.h / (NORTH - SOUTH));
  box = { w, h, scale, x: room.x + (room.w - (EAST - WEST) * SQUEEZE * scale) / 2, y: room.y + (room.h - (NORTH - SOUTH) * scale) / 2 };
  draw();
}
const at = (lat, lon) => [box.x + (lon - WEST) * SQUEEZE * box.scale, box.y + (NORTH - lat) * box.scale];

function draw() {
  if (!box) return;
  const t = performance.now(), size = Math.max(1.3, box.scale / 75);
  g.clearRect(0, 0, box.w, box.h);
  let busy = false;
  for (const d of dots.values()) {
    const born = Math.min(1, (t - d.born) / 900), k = Math.min(1, (t - d.since) / 20000);
    if (born <= 0) { busy = true; continue; }
    if (born < 1 || k < 1) busy = true;
    const [x, y] = at(d.a[0] + (d.b[0] - d.a[0]) * k, d.a[1] + (d.b[1] - d.a[1]) * k), r = size * d.size;
    g.fillStyle = d.color;
    g.globalAlpha = 0.16 * born; g.beginPath(); g.arc(x, y, r * 2.8, 0, 7); g.fill();
    g.globalAlpha = 0.95 * born; g.beginPath(); g.arc(x, y, r * (2 - born), 0, 7); g.fill();
  }
  g.globalAlpha = 1;
  if (dots.size) {
    g.font = '600 14px "Red Hat Text", system-ui, sans-serif'; g.textAlign = 'center'; g.lineJoin = 'round';
    g.strokeStyle = 'rgb(6 35 130 / .85)'; g.lineWidth = 5; g.fillStyle = '#fff';
    for (const [name, lat, lon] of TOWNS) { const [x, y] = at(lat, lon); g.strokeText(name, x, y - 12); g.fillText(name, x, y - 12); }
  }
  return busy;
}
/** Vehicles creep across a whole country, so a few pictures a second are plenty once they have appeared. */
function run() {
  clearTimeout(frame);
  if (document.hidden || !draw() || still.matches) return;
  const fresh = performance.now() - arrived < 2600;
  frame = setTimeout(() => requestAnimationFrame(run), fresh ? 0 : 200);
}

let arrived = 0;
function take({ about: texts, moving, gone }) {
  const t = performance.now(), first = !dots.size && moving.length;
  if (first) arrived = t;
  for (const a of texts) about.set(a.n, a.mode);
  for (const n of gone) { dots.delete(n); about.delete(n); }
  for (const [n, lat, lon] of moving) {
    const old = dots.get(n), mode = about.get(n), k = old ? Math.min(1, (t - old.since) / 20000) : 0;
    const a = old ? [old.a[0] + (old.b[0] - old.a[0]) * k, old.a[1] + (old.b[1] - old.a[1]) * k] : [lat, lon];
    // At first they light up from west to east.
    const wait = first && !still.matches ? ((lon - WEST) / (EAST - WEST)) * 1500 + Math.random() * 200 : 0;
    dots.set(n, { a: still.matches ? [lat, lon] : a, b: [lat, lon], since: t, born: old ? old.born : still.matches ? -9999 : t + wait, color: MODES[mode]?.[1] ?? '#fff', size: mode === 'train' ? 1.35 : 1 });
  }
  if (dots.size) {
    const count = document.createElement('b');
    count.textContent = dots.size.toLocaleString('hu-HU');
    live.replaceChildren(count, ' jármű van úton ebben a percben. Minden pont egy közülük.');
  }
  run();
}
/** Listens only while the page is looked at, so that the server can rest otherwise. */
function listen() {
  if (document.hidden) { feed?.close(); feed = null; return; }
  if (feed) return;
  feed = new EventSource('/api/stream');
  feed.addEventListener('snapshot', (e) => { const all = JSON.parse(e.data), here = new Set(all.moving.map((m) => m[0])); take({ ...all, gone: [...dots.keys()].filter((n) => !here.has(n)) }); });
  feed.addEventListener('update', (e) => take(JSON.parse(e.data)));
}
document.addEventListener('visibilitychange', () => { listen(); run(); });
new ResizeObserver(measure).observe(canvas);
document.fonts.ready.then(measure);
listen();
