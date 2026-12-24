import * as focus3d from './focus.js';
import { drive, EXACT, hear } from './motion.js';
import { headFor, mercator, place, VehicleLayer } from './vehicles.js';
import { cumulative, disagreement, locate, metres, OLD, pointAt, project, stopDistances, tidy } from './geo.js';

const MODES = {
  train: ['Vonat', '#1b4f9c'], hev: ['HÉV', '#2e7d4f'], metro: ['Metró', '#7a3fa0'], tram: ['Villamos', '#ffd400'],
  trolley: ['Troli', '#d6291e'], bus: ['Busz', '#0091d5'], coach: ['Távolsági busz', '#e07a00'], ferry: ['Hajó', '#0f7c8a'],
};
const $ = (s) => document.querySelector(s);
const now = () => Date.now() / 1000;

// Every text from a feed goes in as a text node, never as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', '#i-' + name); svg.append(use);
  return svg;
}
const modeDot = (m) => h('span', { class: 'mode', style: `--c:${MODES[m][1]};--on:${ink(MODES[m][1])}`, title: MODES[m][0] }, icon(m));
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const hm = (t) => (t == null ? '' : clock.format(t * 1000));
const ink = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#14202b' : '#fff';
};
const colorOf = (v) => (v.color && !/^#(ffffff|000000)$/i.test(v.color) ? v.color : MODES[v.mode][1]);
const paint = (v) => `--c:${colorOf(v)};--on:${ink(colorOf(v))}`;
const num = (x, d = 0) => x.toLocaleString('hu-HU', { maximumFractionDigits: d, minimumFractionDigits: d });
const km = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${num(m / 1000, 1)} km`);
const mins = (sec) => (sec < 60 ? '1 percen belül' : sec < 3600 ? `${Math.round(sec / 60)} perc` : `${Math.floor(sec / 3600)} óra ${Math.round((sec % 3600) / 60)} perc`);
/** The operator's own speed when it reports one, otherwise the one worked out from the last two positions. */
const speedOf = (v) => v.speed ?? v.calcSpeed;
const badge = (v) => h('span', { class: 'badge', style: paint(v), title: v.line }, v.line || MODES[v.mode][0]);
function delayText(sec) {
  if (sec == null) return null;
  const m = Math.trunc(sec / 60);
  if (m >= 1) return h('span', { class: m >= 5 ? 'late' : 'warn' }, `+${m} perc`);
  if (m <= -2) return h('span', { class: 'ok' }, `${-m} perccel előbb`);
  return h('span', { class: 'ok' }, 'pontos');
}
const replacementTag = (v) => v.replacement && h('span', { class: 'tag warn' }, 'pótlóbusz');

// ---- State
const vehicles = new Map(), byNumber = new Map(), byTrip = new Map(); // by id, by the feed's short number, by trip
let off = new Set(JSON.parse(localStorage.getItem('off') || '[]'));
let view = { type: 'list' }, feedStatus = {}, renderToken = 0;

// ---- Route planner state. While it is on, the map shows only the vehicles that take you there.
const plan = { on: false, from: null, to: null, at: null, direct: false, trips: new Set(), ...JSON.parse(localStorage.getItem('plan') || '{}') };
const shown = (v) => (plan.on && plan.from && plan.to ? plan.trips.has(v.tripId) : !off.has(v.mode));

// ---- Map
const saved = JSON.parse(localStorage.getItem('pos') || 'null'), dark = matchMedia('(prefers-color-scheme:dark)');
// The map picture is toned down on the graphics card, and turned into a night map by swapping its light and dark ends.
const tone = () => (dark.matches ? { 'raster-saturation': -0.6, 'raster-hue-rotate': 180, 'raster-brightness-min': 0.86, 'raster-brightness-max': 0.07 } : { 'raster-saturation': -0.5, 'raster-hue-rotate': 0, 'raster-brightness-min': 0.03, 'raster-brightness-max': 1 });
const nothing = { type: 'FeatureCollection', features: [] };
const map = new maplibregl.Map({
  container: 'map', center: saved ? [saved.c.lng, saved.c.lat] : [19.0702, 47.4979], zoom: (saved?.z || 12) - 1, minZoom: 5, maxZoom: 18, maxPitch: 0,
  dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, fadeDuration: 0, attributionControl: false,
  style: {
    version: 8,
    sources: {
      osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19 },
      route: { type: 'geojson', data: nothing, tolerance: 0.1 },
    },
    layers: [
      { id: 'osm', type: 'raster', source: 'osm', paint: { ...tone(), 'raster-fade-duration': 120 } },
      { id: 'route-edge', type: 'line', source: 'route', filter: ['==', ['get', 'kind'], 'ride'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#fff', 'line-width': 8, 'line-opacity': 0.8 } },
      { id: 'route-line', type: 'line', source: 'route', filter: ['==', ['get', 'kind'], 'ride'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4.5 } },
      { id: 'route-walk', type: 'line', source: 'route', filter: ['==', ['get', 'kind'], 'walk'], paint: { 'line-color': '#5b6a77', 'line-width': 3, 'line-dasharray': [1, 2] } },
      { id: 'route-stops', type: 'circle', source: 'route', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['get', 'r'], 'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2.5 } },
    ],
  },
});
// MapLibre shifts a resting map picture to whole pixels, but not the lines drawn over it. While the map creeps
// along under a followed vehicle it counts as moving, or the route would jitter against the streets.
const inMotion = map.isMoving.bind(map);
map.isMoving = () => inMotion() || !!(focused?.flat && focused.follow);
map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right').addControl(focus3d.credits('<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a> · Adatok: MÁVPlusz'));
dark.addEventListener('change', () => { for (const [k, v] of Object.entries(tone())) map.setPaintProperty('osm', k, v); });

const ready = new Promise((ok) => map.once('style.load', ok));
const layer = new VehicleLayer();
const addLayer = () => {
  if (!map.hasImage('way')) {
    // A chevron along the route shows which way it runs.
    const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = c.height = 32;
    g.lineCap = g.lineJoin = 'round';
    for (const [w, color] of [[10, '#0b1a33'], [5, '#fff']]) { g.lineWidth = w; g.strokeStyle = color; g.beginPath(); g.moveTo(11, 7); g.lineTo(21, 16); g.lineTo(11, 25); g.stroke(); }
    map.addImage('way', g.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
  }
  if (!map.getLayer('route-way')) map.addLayer({ id: 'route-way', type: 'symbol', source: 'route', filter: ['==', ['get', 'kind'], 'ride'], layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': 'way', 'icon-allow-overlap': true, 'icon-ignore-placement': true } }, 'route-stops');
  if (!map.getLayer(layer.id)) map.addLayer(layer);
};
ready.then(addLayer);
// The browser may take the graphics card away, for example after sleep.
map.on('webglcontextrestored', () => map.once('styledata', () => { addLayer(); showRoute(); }));

let routeData = nothing;
const showRoute = () => ready.then(() => map.getSource('route')?.setData(routeData));
function setRoute(features) { routeData = { type: 'FeatureCollection', features }; showRoute(); }
const lineOf = (pts, properties) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: pts.map(([a, b]) => [b, a]) } });
const pointOf = (p, properties) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });

// Rail on top of road, the chosen vehicle on top of everything.
const RANK = { bus: 0, coach: 0, trolley: 0, ferry: 0, metro: 1, hev: 1, tram: 1, train: 2 };
let queued = 0;
function redraw() {
  queued = 0;
  if (focused?.flat) return showAlone(focused);
  const layers = [[], [], [], []], chosen = view.vehicle, planned = plan.on && plan.from && plan.to;
  for (const v of vehicles.values()) {
    if (!shown(v)) continue;
    const top = v.id === chosen;
    // The zoom level from which the vehicle shows its line number.
    v.look.from = top || planned ? 0 : v.mode === 'train' ? 9 : RANK[v.mode] ? 12 : 14;
    layers[top ? 3 : RANK[v.mode]].push(v);
  }
  layer.set(layers.flat(), chosen);
}
const schedule = () => { queued ||= requestAnimationFrame(redraw); };

const under = (e) => layer.hit(e.point);
map.on('moveend', () => {
  if (focused) return;
  localStorage.setItem('pos', JSON.stringify({ c: map.getCenter(), z: map.getZoom() + 1 }));
  if (view.type === 'list') render();
});
const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: 'tip' });
map.on('mousemove', (e) => {
  if (inMotion() || focused) return;
  const v = under(e), stop = !v && routeData !== nothing && map.getLayer('route-stops') && map.queryRenderedFeatures(e.point, { layers: ['route-stops'] })[0];
  map.getCanvas().style.cursor = v ? 'pointer' : '';
  stop ? tip.setLngLat(stop.geometry.coordinates).setText(stop.properties.name).addTo(map) : tip.remove();
});
map.on('click', (e) => { if (!focused) openVehicle(under(e)); });

/** Takes over new values for a vehicle, and lets it glide on from where it is drawn now. */
function put(old, next) {
  const v = old || {};
  if (old && next.tripId && next.tripId !== old.tripId && byTrip.get(old.tripId) === old) byTrip.delete(old.tripId);
  if (next.lat != null) headFor(v, next, performance.now() / 1000, (feedStatus.every || 10000) / 1000);
  Object.assign(v, next);
  if (next.mode) {
    const c = colorOf(v);
    v.look = { color: parseInt(c.slice(1), 16), dark: ink(c) !== '#fff', text: (v.line || '•').slice(0, 9), from: 14 };
  }
  vehicles.set(v.id, v); byNumber.set(v.n, v); byTrip.set(v.tripId, v);
}

// ---- Framing: the panel floats over the map, so what matters is centred in the part left free.
const wide = matchMedia('(min-width: 761px)');
function free() {
  const p = $('#panel').getBoundingClientRect(), height = map.getContainer().clientHeight;
  return wide.matches ? { left: p.right, bottom: 0 } : { left: 0, bottom: Math.min(height - p.top, height * 0.7) };
}
const move = { duration: 500 };
function fit(points) {
  if (!points.length) return;
  const f = free(), box = new maplibregl.LngLatBounds();
  for (const [lat, lon] of points) box.extend([lon, lat]);
  map.fitBounds(box, { padding: { left: f.left + 50, top: Math.min(90, map.getContainer().clientHeight * 0.12), right: 50, bottom: f.bottom + 40 }, maxZoom: 14, linear: true, ...move });
}
function focus(lat, lon, zoom) {
  const f = free();
  map.easeTo({ center: [lon, lat], zoom: zoom - 1, offset: [f.left / 2, -f.bottom / 2], ...move });
}

// ---- Focus: one vehicle alone, seen from above or in 3D over a tilted map
let focused = null; // { id, trip, flat, follow } while the view is open
const setFollow = (on) => { $('#refollow').hidden = on; };
async function openFocus(v, t, info) {
  closeFocus();
  focused = { id: v.id, trip: t.id, route: t.id, path: railOf(info) };
  document.body.classList.add('focus', 'deep');
  layer.pause(true);
  $('#panel').dataset.size = 'half';
  $('#focus').hidden = false; setFollow(true);
  $('#focus').classList.add('loading');
  render();
  try {
    await focus3d.open($('#focusmap'), { vehicle: v, color: colorOf(v), ink: ink(colorOf(v)), stops: t.stops, every: (feedStatus.every || 10000) / 1000, onFollow: setFollow,
      padding: () => { const f = free(); return { left: f.left, bottom: f.bottom, top: 0, right: 0 }; }, ...info });
    $('#focus').classList.remove('loading');
  } catch (e) {
    console.error(e);
    if (focused?.id !== v.id) return;
    closeFocus();
    $('#content').prepend(h('p', { class: 'empty late' }, 'A 3D nézet nem indult el. Ellenőrizd az internetkapcsolatot, és hogy a böngészőben be van-e kapcsolva a hardveres gyorsítás.'));
  }
}
const railOf = ({ line, from, halts }) => (line.length > 1 ? { line, cum: cumulative(line), from, halts } : null);
const driveOf = (info) => { const track = railOf(info); return track && { track, from: track.from }; };
/** Operators sometimes announce the next trip early: judging by its position and direction, is it still on its way to the last stop? */
function finishing(v, path) {
  if (!path || v.heading == null) return false;
  const hit = locate(path.line, path.cum, [v.lat, v.lon], 0), left = path.cum.at(-1) - hit.at;
  if (hit.off > 60 || left < 150) return false;
  return Math.abs(((v.heading - pointAt(path.line, path.cum, hit.at).heading + 540) % 360) - 180) < 90;
}
/** At the end of the line the vehicle sets off on another trip, mostly back again; the open focus goes with it. */
function nextTrip(v) {
  if (!v?.tripId || v.tripId === focused.trip || finishing(v, focused.path)) return;
  if (!focused.flat && !focus3d.finish()) return;
  focused.trip = v.tripId;
  view = { type: 'trip', id: v.tripId, day: v.day, vehicle: v.id };
  render();
}
/** From above: the map stays flat with north up, and moves along under the vehicle. */
function openFlat(v, t, info) {
  closeFocus();
  focused = { id: v.id, trip: t.id, flat: true, follow: true, last: performance.now(), route: t.id, drive: driveOf(info), path: railOf(info) };
  document.body.classList.add('focus');
  $('#panel').dataset.size = 'half';
  $('#focus').hidden = false; setFollow(true);
  // Zooming keeps the vehicle in place instead of the pointer.
  map.scrollZoom.disable(); map.scrollZoom.enable({ around: 'center' });
  focus(v.lat, v.lon, v.mode === 'train' ? 15 : 16);
  showAlone(focused); render();
  trail(focused);
}
/** The place and direction of the vehicle: on its route, or as reported when it has left it. */
function spot(o, v, t, dt = 0) {
  if (!o.drive || !hear(o.drive, v, (feedStatus.every || 10000) / 1000)) return [...place(v, t), v.heading];
  drive(o.drive, dt, EXACT);
  const p = pointAt(o.drive.track.line, o.drive.track.cum, o.drive.at);
  return [...mercator(p.lat, p.lon), p.heading];
}
function showAlone(o) {
  const v = vehicles.get(o.id);
  if (!v) return; // Between two trips it may be silent for a while; it stays where it was last seen.
  const [x, y, heading] = spot(o, v, performance.now() / 1000);
  v.look.from = 0;
  o.x = x; o.y = y;
  layer.set([Object.assign(Object.create(v), { fromX: x, fromY: y, mx: x, my: y, heading })], v.id);
}
function trail(o) {
  if (focused !== o) return;
  requestAnimationFrame(() => trail(o));
  const t = performance.now(), dt = Math.min(0.25, (t - o.last) / 1000), v = vehicles.get(o.id), scale = 512 * 2 ** map.getZoom();
  o.last = t;
  if (!v) return;
  // Steps too small to see are saved up, so a vehicle standing still costs nothing.
  const [x, y] = spot(o, v, t / 1000, dt);
  if (Math.hypot(x - o.x, y - o.y) * scale > 0.1) showAlone(o);
  if (!o.follow || held || inMotion()) return;
  o.free ||= free();
  const at = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
  const dx = o.x - o.free.left / 2 / scale - at.x, dy = o.y + o.free.bottom / 2 / scale - at.y, gap = Math.hypot(dx, dy) * scale;
  if (gap < 0.05) return;
  const k = gap < 2 ? 1 : 1 - Math.exp(-dt / 0.25);
  map.jumpTo({ center: new maplibregl.MercatorCoordinate(at.x + dx * k, at.y + dy * k).toLngLat() });
}
// Re-centring would cancel a drag before it begins, so it pauses while a finger or button is down.
let held = false;
map.getCanvasContainer().addEventListener('pointerdown', () => { held = true; });
for (const kind of ['pointerup', 'pointercancel', 'blur']) addEventListener(kind, () => { held = false; });
map.on('dragstart', (e) => { if (focused?.flat && e.originalEvent) { focused.follow = false; setFollow(false); } });
new ResizeObserver(() => { if (focused) focused.free = null; }).observe($('#panel'));
addEventListener('resize', () => { if (focused) focused.free = null; });

let signs = [];
/** Names the ends of the route and the next stop on the map. */
function showSigns(t, nextI) {
  const end = t.stops.length - 1, wanted = [[0, 'Innen indult'], [end, 'Ide tart'], ...(nextI > 0 && nextI < end ? [[nextI, 'Következő']] : [])].filter(([i]) => t.stops[i]?.lat);
  signs.forEach((m) => m.remove());
  signs = wanted.map(([i, text]) => new maplibregl.Marker({ element: h('div', { class: 'sign-tag' }, h('small', {}, text), t.stops[i].name), anchor: 'bottom', offset: [0, -12], subpixelPositioning: true }).setLngLat([t.stops[i].lon, t.stops[i].lat]).addTo(map));
}
function closeFocus() {
  if (!focused) return;
  const was = focused;
  focused = null;
  if (!was.flat) focus3d.close();
  document.body.classList.remove('focus', 'deep');
  signs.forEach((m) => m.remove()); signs = [];
  map.scrollZoom.disable(); map.scrollZoom.enable();
  layer.pause(false);
  $('#focus').hidden = true;
  schedule(); render();
}

// ---- Navigation
const history_ = [];
function go(next, push = true) {
  if (push && view.type !== next.type || view.id !== next.id) history_.push(view);
  if (['list', 'alerts', 'stats', 'plan'].includes(next.type)) history_.length = 0;
  if (['list', 'alerts', 'stats', 'search'].includes(next.type)) plan.on = false;
  if (next.type === 'plan') plan.on = true;
  if (focused && next.id !== focused.trip) closeFocus();
  view = next;
  // On a phone, give the map back its room once there is something on it to see.
  if (next.type === 'trip' || next.type === 'board' || (next.type === 'plan' && plan.from && plan.to)) { document.activeElement?.blur(); $('#panel').dataset.size = 'half'; }
  setRoute([]);
  $('#content').scrollTop = 0;
  render(true);
  schedule();
}
function back() { closeFocus(); const prev = history_.pop() || { type: 'list' }; view = prev; if (prev.type === 'plan') plan.on = true; setRoute([]); render(true); schedule(); }
const openTrip = (id, day, vehicle) => go({ type: 'trip', id, day, vehicle });
function openVehicle(v) {
  if (!v) return;
  if (v.tripId) openTrip(v.tripId, v.day, v.id);
}
const backButton = () => h('button', { class: 'back', onclick: back }, icon('back'), 'Vissza');

// ---- Views
async function get(path, params) {
  const r = await fetch(`${path}?${new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v != null))}`);
  const body = await r.json().catch(() => ({ error: 'Nincs kapcsolat a szerverrel' }));
  if (!r.ok) throw new Error(body.error);
  return body;
}
const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
function alertBox(a) {
  const extra = [a.text && h('p', {}, a.text), a.url && link(a.url, 'Részletek')].filter(Boolean);
  return extra.length ? h('details', { class: 'alert' }, h('summary', {}, a.title), extra) : h('p', { class: 'alert' }, a.title);
}

// Rows of the list are kept, and rebuilt only when what they show has changed.
let rows = new Map();
function listRow(v, kept) {
  const key = [v.line, v.color, v.to, v.replacement, v.name, v.atStop, v.next, v.nextPlatform, v.reason, v.delay == null ? null : Math.trunc(v.delay / 60), speedOf(v)].join('|'), old = rows.get(v.id);
  const row = old?.key === key ? old : { key, el: vehicleRow(v) };
  kept.set(v.id, row);
  return row.el;
}
const collator = new Intl.Collator('hu', { numeric: true });
const byDelay = (x, y) => (y.delay ?? -1e9) - (x.delay ?? -1e9) || collator.compare(x.line, y.line);

function vehicleRow(v) {
  return h('button', { class: 'row', onclick: () => openVehicle(vehicles.get(v.id)) }, badge(v),
    h('span', { class: 'main' }, v.to || 'Ismeretlen cél', ' ', replacementTag(v), h('br'),
      h('small', {}, [v.name && v.name !== v.line ? v.name : null, v.atStop ? `Itt áll: ${v.atStop}` : v.next && `Következő: ${v.next}${v.nextPlatform ? `, ${v.nextPlatform}. vágány` : ''}`, v.reason].filter(Boolean).join(' · ') || MODES[v.mode][0])),
    h('span', { class: 'end' }, delayText(v.delay), h('br'), h('small', {}, speedOf(v) != null ? `${speedOf(v)} km/h` : v.estimated === 'timetable' ? 'menetrendből' : '')));
}

function listView() {
  const b = map.getBounds();
  const inView = [...vehicles.values()].filter((v) => !off.has(v.mode) && v.lat > b.getSouth() && v.lat < b.getNorth() && v.lon > b.getWest() && v.lon < b.getEast()).sort(byDelay);
  if (!inView.length) return [h('p', { class: 'empty' }, vehicles.size ? 'Ezen a területen most nincs jármű. Mozgasd a térképet, vagy kapcsolj be több járműtípust.' : 'Járművek betöltése…')];
  const kept = new Map(), list = inView.slice(0, 150).map((v) => listRow(v, kept));
  rows = kept;
  return [...list, inView.length > 150 && h('p', { class: 'empty' }, `Még ${inView.length - 150} jármű. Nagyíts rá a térképre a szűkítéshez.`)];
}

async function alertsView() {
  const items = (await get('/api/alerts')).filter((a) => !a.end || a.end > now());
  const groups = [['replacement', 'Pótlás most'], ['cancelled', 'Kimaradó járatok'], ['info', 'Forgalmi hírek'], ['delay', 'Késések oka'], ['later', 'Később várható']];
  const later = (a) => a.start > now();
  return groups.map(([kind, title]) => {
    const list = items.filter((a) => (later(a) ? 'later' : a.kind) === kind).sort((a, b) => (kind === 'later' ? a.start - b.start : 0));
    if (!list.length) return null;
    return h('section', { class: 'alerts' }, h('h2', {}, `${title} (${list.length})`), list.map((a) => h('div', {},
      a.trips.length > 0 && h('div', { class: 'links' }, a.trips.slice(0, 4).map((t) => h('button', { onclick: () => openTrip(t.id) }, `${t.name} → ${t.to}`))),
      a.routes.length > 0 && h('div', { class: 'sub' }, `${a.routes.length > 1 ? 'Járatok' : 'Járat'}: ${a.routes.slice(0, 20).join(', ')}`),
      later(a) && h('div', { class: 'sub' }, `Kezdete: ${dateFmt.format(a.start * 1000)}`), alertBox(a))));
  }).concat(!items.length && h('p', { class: 'empty' }, 'Jelenleg nincs közzétett zavar.'));
}

function statsView() {
  const all = [...vehicles.values()], real = all.filter((v) => v.estimated !== 'timetable');
  const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x))))));
  const byMode = Object.entries(MODES).map(([m, [name]]) => {
    const list = all.filter((v) => v.mode === m), late = list.filter((v) => v.delay != null), speeds = list.filter((v) => speedOf(v) > 0);
    const pct = late.length && Math.round((late.filter((v) => v.delay < 300).length / late.length) * 100);
    const share = late.length ? h('span', { class: 'meter' }, `${pct}%`, h('i', { style: `--w:${pct}%` })) : '–';
    return list.length && [h('span', { class: 'name' }, modeDot(m), name), num(list.length), late.length ? `${num(late.reduce((s, v) => s + v.delay, 0) / late.length / 60, 1)} perc` : '–', share, speeds.length ? `${Math.round(speeds.reduce((s, v) => s + speedOf(v), 0) / speeds.length)} km/h` : '–'];
  }).filter(Boolean);
  const reasons = {};
  for (const v of real) if (v.reason) reasons[v.reason] = (reasons[v.reason] || 0) + 1;
  const top = (list) => list.slice(0, 10).map(vehicleRow);
  return [h('section', { class: 'alerts' }, h('h2', {}, 'Az ország most'), h('div', { class: 'total' }, h('b', {}, num(all.length)), h('span', {}, 'jármű úton'), h('b', {}, `${Math.round((real.filter((v) => v.delay != null && v.delay < 300).length / Math.max(1, real.filter((v) => v.delay != null).length)) * 100)}%`), h('span', {}, '5 percen belül pontos')), table(['', 'Jármű', 'Átl. késés', 'Pontos', 'Sebesség'], byMode),
    h('p', { class: 'sub' }, 'Az átlagsebesség csak a mozgó járművekre vonatkozik. A metrók helyét a menetrend adja.'),
    Object.keys(reasons).length > 0 && [h('h2', {}, 'Miért késnek a vonatok?'), table(['Ok', 'Vonat'], Object.entries(reasons).sort((a, b) => b[1] - a[1]))],
    h('p', {}, 'Minden adat letöltése: ', link('/api/vehicles.csv', 'CSV (Excel)'), ' · ', link('/api/vehicles.json', 'JSON'))),
  h('h2', { class: 'pad' }, 'Leggyorsabb'), ...top(real.filter((v) => v.speed != null).sort((a, b) => b.speed - a.speed)),
  h('h2', { class: 'pad' }, 'Legtöbbet késik'), ...top(real.filter((v) => v.delay != null).sort((a, b) => b.delay - a.delay))];
}

async function searchView(q) {
  const items = await get('/api/search', { q });
  const low = q.toLocaleLowerCase('hu'), starts = (x) => x?.toLocaleLowerCase('hu').startsWith(low);
  const found = [...vehicles.values()].filter((v) => [v.line, v.name, v.plate].some(starts) || (low.length > 2 && v.name?.toLocaleLowerCase('hu').includes(low)))
    .sort((a, b) => (b.line.toLocaleLowerCase('hu') === low) - (a.line.toLocaleLowerCase('hu') === low) || a.line.length - b.line.length);
  const stops = items.map((s) => h('button', { class: 'row', onclick: () => { focus(s.lat, s.lon, 15); go({ type: 'board', id: s.id }); } },
    h('span', { class: 'dots' }, s.modes.slice(0, 3).map(modeDot)),
    h('span', { class: 'main' }, s.name), h('span', { class: 'end' }, icon('right'))));
  const cars = found.slice(0, 40).map(vehicleRow), stations = items.length && /^[^\d]{3}/.test(q);
  const all = stations ? [...stops, ...cars] : [...cars, ...stops];
  return all.length ? all : [h('p', { class: 'empty' }, `Nincs találat erre: „${q}”.`)];
}

// ---- Route planner
const savePlan = () => localStorage.setItem('plan', JSON.stringify({ from: plan.from, to: plan.to, direct: plan.direct }));
function fillPlanner() {
  $('#from').value = plan.from?.name || ''; $('#to').value = plan.to?.name || ''; $('#direct').checked = plan.direct;
}
function setPlace(which, place) {
  plan[which] = place;
  plan.trips = new Set();
  savePlan(); fillPlanner();
  if (which === 'from' && place && !plan.to) $('#to').focus();
  go({ type: 'plan' }, false);
}
async function suggestView({ which, q }) {
  const items = await get('/api/search', { q });
  return items.length ? items.map((s) => h('button', { class: 'row', onclick: () => setPlace(which, { name: s.name, lat: s.lat, lon: s.lon }) },
    h('span', { class: 'dots' }, s.modes.slice(0, 3).map(modeDot)), h('span', { class: 'main' }, s.name)))
    : [h('p', { class: 'empty' }, `Nincs ilyen megálló: „${q}”.`)];
}

/** Where the vehicle of a leg is right now, seen from the stop where you would board it. */
function whereabouts(l) {
  const v = byTrip.get(l.tripId);
  if (!v) return l.start > now() ? 'Még nem látszik a térképen' : 'Nem küld élő helyzetet';
  if (v.estimated === 'timetable') return `Most (menetrend szerint): ${v.next} felé`;
  const away = l.start > now() ? `, ${km(metres([v.lat, v.lon], [l.from.lat, l.from.lon]))} légvonalban a felszállástól` : '';
  return `Most: ${v.atStop || `${v.next || v.to} felé`}${away}`;
}
function legRow(l) {
  if (!l.transit) return l.distance > 60 && h('div', { class: 'walk sub' }, icon('walk'), `Séta ${km(l.distance)}, ${Math.max(1, Math.round((l.end - l.start) / 60))} perc`);
  return h('button', { class: 'leg', onclick: () => openTrip(l.tripId, l.day) }, badge(l),
    h('span', { class: 'main' }, h('span', { class: 'end-row' }, h('b', {}, hm(l.start)), h('span', {}, l.from.name), l.from.platform && h('span', { class: 'platform' }, l.from.platform)),
      h('span', { class: 'end-row' }, h('b', {}, hm(l.end)), h('span', {}, l.to.name), l.to.platform && h('span', { class: 'platform' }, l.to.platform)),
      h('small', {}, [l.name !== l.line && l.name, `${l.dest} felé`].filter(Boolean).join(' · '), ' ',
        l.cancelled ? h('span', { class: 'late' }, 'nem közlekedik') : l.live ? delayText(l.start - l.schedStart) : 'menetrend szerint', ' ', replacementTag(l), h('br'), whereabouts(l))));
}
function drawPlan(i) {
  const all = [], out = [];
  for (const l of i.legs) if (l.shape.length) {
    all.push(...l.shape);
    out.push(lineOf(l.shape, { kind: l.transit ? 'ride' : 'walk', color: l.transit ? colorOf(l) : '' }));
  }
  setRoute([...out, ...[plan.from, plan.to].map((p) => pointOf(p, { name: p.name, color: '#14202b', r: 7 }))]);
  return all;
}
const planParams = () => ({ from: `${plan.from.lat},${plan.from.lon}`, to: `${plan.to.lat},${plan.to.lon}`, at: plan.at });
async function planView(v, fresh) {
  if (!plan.from || !plan.to) return [h('p', { class: 'empty' }, 'Add meg, honnan hová mennél. A térképen csak azok a járművek maradnak, amelyek odavisznek.')];
  const wanted = JSON.stringify(planParams());
  const found = await get('/api/plan', planParams());
  if (!plan.on || !plan.from || !plan.to || wanted !== JSON.stringify(planParams())) return null;
  const ok = (i) => !plan.direct || i.legs.filter((l) => l.transit).length === 1;
  const items = found.items.filter(ok), underway = found.underway;
  const every = [...items, ...underway];
  plan.trips = new Set(every.flatMap((i) => i.legs.filter((l) => l.transit).map((l) => l.tripId)));
  schedule();
  const chosen = every.find((i) => idOf(i) === v.pick) || every[0];
  if (chosen && view === v) {
    const line = drawPlan(chosen);
    if (fresh) fit(line);
  }
  const seen = [...plan.trips].filter((id) => byTrip.has(id)).length;
  const card = (i) => h('section', { class: `trip${i === chosen ? ' chosen' : ''}`, 'aria-current': i === chosen ? 'true' : null },
    h('button', { class: 'sum', onclick: () => { v.pick = idOf(i); fit(drawPlan(i)); render(); } },
      h('b', {}, `${hm(i.legs[0].start)} – ${hm(i.legs.at(-1).end)}`), h('span', {}, mins(i.duration)), h('span', { class: 'sub' }, i.legs.filter((l) => l.transit).length > 1 ? `${i.legs.filter((l) => l.transit).length - 1} átszállás` : 'közvetlen')),
    i.legs.map(legRow));
  return [h('p', { class: 'hint sub' }, `${seen} odavezető jármű látszik most a térképen.`), ...items.map(card),
    !items.length && h('p', { class: 'empty' }, plan.direct ? 'Nincs közvetlen járat a következő órákban. Kapcsold ki a szűrőt az átszállásos utakért.' : 'Nem találtam járatot erre az útra.'),
    underway.length > 0 && h('h2', { class: 'pad' }, 'Már úton vannak oda'), ...underway.map(card)];
}
const idOf = (i) => i.legs.map((l) => l.tripId || '').join('|');

for (const which of ['from', 'to']) {
  let wait;
  $('#' + which).addEventListener('input', (e) => {
    clearTimeout(wait);
    plan[which] = null; plan.trips = new Set(); savePlan(); schedule();
    const q = e.target.value.trim();
    wait = setTimeout(() => { if (view.type === 'plan' || view.type === 'suggest') go(q.length < 2 ? { type: 'plan' } : { type: 'suggest', which, q, id: which + q }, false); }, 300);
  });
  $('#' + which).addEventListener('focus', (e) => e.target.select());
}
// Enter takes the first suggestion.
$('#planner').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('#from, #to')) { e.preventDefault(); if (view.type === 'suggest') $('#content .row')?.click(); } });
$('#swap').addEventListener('click', () => { [plan.from, plan.to] = [plan.to, plan.from]; plan.trips = new Set(); savePlan(); fillPlanner(); go({ type: 'plan' }, false); });
$('#direct').addEventListener('change', (e) => { plan.direct = e.target.checked; savePlan(); go({ type: 'plan' }, false); });
$('#at').addEventListener('change', (e) => { plan.at = e.target.value ? Math.floor(new Date(e.target.value) / 1000) : null; showWhen(); go({ type: 'plan' }, false); });
const showWhen = () => $('#nowbtn').setAttribute('aria-pressed', !plan.at);
$('#nowbtn').addEventListener('click', () => { $('#at').value = ''; plan.at = null; showWhen(); go({ type: 'plan' }, false); });
$('#here').addEventListener('click', () => {
  $('#from').value = 'Helymeghatározás…';
  navigator.geolocation.getCurrentPosition((p) => setPlace('from', { name: 'Jelenlegi helyem', lat: p.coords.latitude, lon: p.coords.longitude }),
    () => { fillPlanner(); $('#content').replaceChildren(h('p', { class: 'empty' }, 'Nem sikerült meghatározni a helyedet. Engedélyezd a böngészőben, vagy írd be a megállót.')); }, { timeout: 10000 });
});
fillPlanner();

const times = (sched, real) => {
  const moved = real != null && Math.abs(real - sched) >= 60;
  return [h('b', { class: moved && real > sched ? 'late' : '' }, hm(moved ? real : sched)), moved && h('br'), moved && h('s', {}, hm(sched))];
};

async function boardView({ id }) {
  const b = await get('/api/board', { id });
  return [h('div', { class: 'hero sign' }, backButton(), h('h2', {}, b.name), h('p', { class: 'origin' }, 'Következő indulások')), b.alerts.length > 0 && h('div', { class: 'detail' }, b.alerts.map(alertBox)),
    ...b.rows.map((r) => h('button', { class: 'row', onclick: () => openTrip(r.tripId, r.day) }, badge(r),
      h('span', { class: 'main' }, r.to, ' ', replacementTag(r), h('br'),
        h('small', {}, r.name && r.name !== r.line ? r.name + ' · ' : '', r.cancelled ? h('span', { class: 'late' }, 'nem közlekedik') : r.live ? delayText(r.real - r.sched) : 'menetrend szerint', r.reason && ` · ${r.reason}`)),
      h('span', { class: 'end dep' }, h('span', {}, times(r.sched, r.cancelled ? null : r.real)), r.platform && h('span', { class: 'platform', title: 'Vágány vagy kocsiállás' }, r.platform)))),
    !b.rows.length && h('p', { class: 'empty' }, 'A következő órákban nincs indulás.')];
}

const age = (ts) => { const s = Math.max(0, Math.round(now() - ts)); return s < 120 ? `${s} másodperces` : s < 7200 ? `${Math.round(s / 60)} perces` : `${Math.round(s / 3600)} órás`; };
/** How old the position is; counted on every second by showAges. */
function ageLine(v) {
  if (v.estimated === 'timetable' || !v.ts) return h('p', { class: 'age' }, 'Menetrendből számított hely, nem élő mérés');
  return h('p', { class: 'age', 'data-ts': v.ts }, h('span', {}, v.estimated ? 'Becsült helyzet: ' : 'GPS-helyzet: '), h('b', {}, age(v.ts)));
}
function showAges() {
  for (const p of document.querySelectorAll('.age[data-ts]')) {
    const ts = +p.dataset.ts, text = age(ts), b = p.querySelector('b');
    if (b.textContent !== text) b.textContent = text;
    p.classList.toggle('old', now() - ts > OLD);
  }
}
/** Says plainly when the stop data and the position do not match, and which of the two is the better guide. */
function clashBox(v, clash) {
  const far = km(clash.gap), old = now() - v.ts > OLD;
  const says = { at: `A megállóadat szerint itt áll: ${clash.stop}. A GPS szerint ettől ${far}-re van.`, behind: `A megállóadat szerint már elhagyta ezt a megállót: ${clash.stop}. A GPS szerint még ${far}-re van előtte.`, ahead: `A megállóadat szerint ez a következő megálló: ${clash.stop}. A GPS szerint már ${far}-rel túlment rajta.` }[clash.kind];
  return h('div', { class: 'alert clash' }, h('b', {}, 'A GPS és a megállóadat eltér'), h('p', {}, says),
    h('p', {}, v.estimated ? 'A helyzet is csak becslés, ezért egyik sem biztos.' : old ? 'A GPS-helyzet régi, ezért inkább a megállóadat a jó támpont.' : 'A GPS-helyzet friss, ezért inkább annak higgy.'));
}

async function tripView(v, fresh) {
  const t = await get('/api/trip', { id: v.id, day: v.day });
  // Once it has gone on to its next trip, the vehicle no longer belongs to this one.
  const same = vehicles.get(v.vehicle), veh = same && (same.tripId === v.id || focused?.id === same.id) ? same : byTrip.get(v.id);
  if (veh && view === v && v.vehicle !== veh.id) { v.vehicle = veh.id; schedule(); }
  const best = (s) => s.rd ?? s.ra ?? s.sd ?? s.sa;
  const nextI = t.stops.findIndex((s) => !s.cancelled && best(s) > now());
  const next = t.stops[nextI];
  const planned = next && (next.sa ?? next.sd), real = next && (next.ra ?? next.rd);
  const delay = veh?.delay ?? (next?.live ? real - planned : null);
  const pts = pathOf(t);
  const cum = cumulative(pts), dist = pts.length > 1 ? stopDistances(pts, cum, t.stops) : [], total = dist.at(-1) || 0;
  // The stretch already covered is searched only from the previous stop on, so loops and shared tracks do not confuse it.
  const here = veh && next && total ? project(pts, cum, [veh.lat, veh.lon], dist[Math.max(0, nextI - 1)]) : null;
  const onRoute = here && here.off < 400 && here.at <= dist[nextI] + 50;
  if (view === v) drawRoute(t, fresh, veh);
  const clash = veh?.ts && !t.cancelled && veh.tripId === t.id ? disagreement(veh, { line: pts, cum, stops: t.stops, dist, about: nextI }) : null;
  const info = { line: pts, from: dist[Math.max(0, nextI - 1)] || 0, halts: dist };
  const inFocus = focused && focused.id === veh?.id;
  if (inFocus && focused.route !== t.id && view === v) {
    // The focus has come along to the vehicle's next trip.
    focused.route = t.id;
    focused.path = railOf(info);
    if (focused.flat) { focused.drive = driveOf(info); showAlone(focused); } else focus3d.reroute({ vehicle: veh, color: colorOf(veh), ink: ink(colorOf(veh)), stops: t.stops, ...info });
  } else if (inFocus && !focused.flat) focus3d.update(veh);
  if (inFocus && focused.flat) showSigns(t, nextI);
  const start = t.stops[0]?.sd ?? t.stops[0]?.sa, end = t.stops.at(-1)?.sa ?? t.stops.at(-1)?.sd;
  const arrival = t.stops.at(-1)?.ra ?? end;
  const track = v.vehicle ? await get('/api/track', { id: v.vehicle }) : [];
  const recent = track.filter((p) => p[0] > now() - 300), peak = Math.max(...track.map((p) => p[3] ?? 0));
  const meanRecent = recent.length > 2 ? recent.reduce((s, p) => s + (p[3] ?? 0), 0) / recent.length : null;
  const fact = (name, value) => value != null && value !== false && value !== '' && [h('dt', {}, name), h('dd', {}, value)];
  const seats = { EMPTY: 'üres', MANY_SEATS_AVAILABLE: 'sok a szabad hely', FEW_SEATS_AVAILABLE: 'kevés a szabad hely', STANDING_ROOM_ONLY: 'csak állóhely', CRUSHED_STANDING_ROOM_ONLY: 'zsúfolt', FULL: 'tele' }[t.occupancy];
  const word = t.mode === 'train' || t.mode === 'hev' ? 'vágány' : 'kocsiállás';
  const done = onRoute ? here.at / total : t.stops.length && start && end ? Math.max(0, Math.min(1, (now() - start) / (end - start))) : 0;
  const big = (value, label, cls) => h('div', {}, h('b', { class: cls }, value), h('span', {}, label));
  const late = delay == null ? null : Math.trunc(delay / 60);
  return [h('div', { class: 'hero', style: paint(t) },
    h('div', { class: 'acts' }, backButton(), veh && h('span', { class: 'views' },
      h('button', { class: 'focusbtn', id: 'flatbtn', 'aria-pressed': inFocus && focused.flat ? 'true' : 'false', onclick: () => (inFocus && focused.flat ? closeFocus() : openFlat(veh, t, info)) }, icon('here'), 'Fókusz'),
      pts.length > 1 && h('button', { class: 'focusbtn', id: 'focusbtn', 'aria-pressed': inFocus && !focused.flat ? 'true' : 'false', onclick: () => (inFocus && !focused.flat ? closeFocus() : openFocus(veh, t, info)) }, icon('cube'), '3D fókusz'))),
    h('div', { class: 'kind' }, h('b', {}, t.line || MODES[t.mode][0]), h('span', {}, t.name && t.name !== t.line ? t.name : MODES[t.mode][0]), t.replacement && h('span', { class: 'flag' }, 'Pótlóbusz'), t.cancelled && h('span', { class: 'flag' }, 'Nem közlekedik')),
    h('p', { class: 'origin' }, t.from), h('h2', {}, t.to),
    !t.cancelled && h('div', { class: 'big' },
      big(late == null ? '–' : late >= 1 ? `+${late}` : late <= -2 ? `${late}` : '0', late == null ? 'nincs késési adat' : late >= 1 ? 'perc késés' : late <= -2 ? 'perc, siet' : 'pontos'),
      big(veh && speedOf(veh) != null ? speedOf(veh) : '–', 'km/h'),
      next ? big(hm(arrival), 'érkezik a végállomásra') : big(hm(arrival), 'megérkezett')),
    !t.cancelled && h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(done * 100)}%` }))),
  h('div', { class: 'detail' },
    !veh && !t.cancelled && h('p', { class: 'sub' }, 'Ez a járat most nem küld élő helyzetet.'), veh && ageLine(veh), clash && clashBox(veh, clash), veh?.atStop && !clash && h('p', {}, `Megállóban: ${veh.atStop}`),
    t.alerts.map(alertBox),
    h('dl', {},
      next && nextI > 0 && fact('Következő megálló', `${next.name}, ${hm(real ?? planned)}${onRoute ? `, még ${km(Math.max(0, dist[nextI] - here.at))}` : ''}`),
      next && fact('Végállomás', `${hm(arrival)}, még ${mins(arrival - now())}${onRoute ? ` és ${km(total - here.at)}` : ''}`),
      total > 0 && end > start && fact('Teljes út', `${km(total)}, ${mins(end - start)}, átlag ${Math.round((total / (end - start)) * 3.6)} km/h`),
      veh?.calcSpeed != null && fact('Számított sebesség', `${veh.calcSpeed} km/h az utolsó két helyzetből`),
      meanRecent != null && fact('Elmúlt 5 perc', `átlag ${Math.round(meanRecent)} km/h`),
      peak > 0 && fact('Legnagyobb mért', `${peak} km/h, amióta figyeled`),
      veh && fact('Jármű', [veh.model, veh.plate].filter(Boolean).join(', ')),
      fact('Üzemeltető', t.operator), fact('Vonal', t.desc), fact('Zsúfoltság', seats),
      fact('Szolgáltatások', [...t.services, t.wheelchair && 'akadálymentes', t.bikes && 'kerékpár vihető'].filter(Boolean).join(', ')))),
  h('ol', { class: 'stops' }, t.stops.map((s, i) => {
    const last = i === t.stops.length - 1;
    const cls = [nextI < 0 || i < nextI ? 'past' : i === nextI && 'next', s.cancelled && 'gone'].filter(Boolean).join(' ');
    return h('li', { class: cls }, h('span', { class: 'time' }, times(last ? s.sa ?? s.sd : s.sd ?? s.sa, last ? s.ra ?? s.rd : s.rd ?? s.ra)), h('span', { class: 'dot' }),
      h('span', {}, h('button', { class: 'name', onclick: () => s.id && go({ type: 'board', id: s.id }) }, s.name), s.cancelled && !t.cancelled && h('span', { class: 'late' }, ' kimarad')),
      s.platform ? h('span', { class: 'platform' }, `${s.platform}. ${word}`) : h('span'));
  }))];
}

const pathOf = (t) => (t.shape.length > 1 ? tidy(t.shape) : t.stops.filter((s) => s.lat).map((s) => [s.lat, s.lon]));
function drawRoute(t, fresh, veh) {
  const c = colorOf(t), pts = pathOf(t);
  if (!pts.length) return setRoute([]);
  // The line stays the same between refreshes, so it is handed over once.
  if (fresh || routeData.trip !== t.id) {
    setRoute([lineOf(pts, { kind: 'ride', color: c }), ...t.stops.filter((s) => s.lat).map((s) => pointOf(s, { name: s.name + (s.platform ? ` (${s.platform}.)` : ''), color: c, r: 4 }))]);
    routeData.trip = t.id;
  }
  if (fresh && !focused) veh ? focus(veh.lat, veh.lon, t.mode === 'train' ? 11 : 14) : fit(pts);
}

async function render(fresh = false) {
  const token = ++renderToken, v = view, box = $('#content');
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', b.dataset.view === (v.type === 'suggest' ? 'plan' : v.type));
  document.body.dataset.view = v.type;
  $('#planner').hidden = !['plan', 'suggest'].includes(v.type);

  if (fresh && v.type !== 'list') box.replaceChildren(h('p', { class: 'empty' }, 'Betöltés…'));
  let nodes;
  try {
    nodes = v.type === 'list' ? listView() : v.type === 'alerts' ? await alertsView() : v.type === 'stats' ? statsView() : v.type === 'plan' ? await planView(v, fresh) : v.type === 'suggest' ? await suggestView(v) : v.type === 'search' ? await searchView(v.id) : v.type === 'board' ? await boardView(v) : await tripView(v, fresh);
  } catch (e) {
    if (!fresh) return; // A failed refresh keeps what is on screen; the status line shows the source error.
    nodes = [h('div', { class: 'detail' }, !['alerts', 'stats', 'plan', 'suggest'].includes(v.type) && backButton(), h('p', {}, e.message))];
  }
  if (token !== renderToken || !nodes) return;
  const open = new Set([...box.querySelectorAll('details[open] summary')].map((s) => s.textContent)), top = box.scrollTop;
  // Nodes already in place are left alone; the browser then has nothing to lay out again.
  nodes = nodes.filter(Boolean);
  nodes.forEach((n, i) => { if (box.childNodes[i] !== n) box.insertBefore(n, box.childNodes[i] || null); });
  while (box.childNodes.length > nodes.length) box.lastChild.remove();
  for (const s of box.querySelectorAll('summary')) if (open.has(s.textContent)) s.parentElement.open = true;
  box.scrollTop = fresh ? 0 : top;
}

// ---- Controls
$('#refollow').addEventListener('click', () => { focused?.flat ? (focused.follow = true) : focus3d.follow(); setFollow(true); });
$('#unfocus').addEventListener('click', closeFocus);
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFocus(); });
// On a phone the panel is a sheet: tap the grip to step through low, half and tall.
const SIZES = ['low', 'half', 'tall'];
$('#panel').dataset.size = 'half';
$('#grip').addEventListener('click', () => { const p = $('#panel'); p.dataset.size = SIZES[(SIZES.indexOf(p.dataset.size) + 1) % 3]; });
$('#panel').addEventListener('focusin', (e) => { if (e.target.matches('input')) $('#panel').dataset.size = 'tall'; });
document.fonts.load('700 12px "Red Hat Text"', 'AŐ1').finally(() => { layer.resetLabels(); schedule(); });
for (const [m, [name, c]] of Object.entries(MODES)) {
  const b = h('button', { 'aria-pressed': !off.has(m) ? 'true' : 'false', style: `--c:${c};--on:${ink(c)}`, onclick: () => {
    off.has(m) ? off.delete(m) : off.add(m);
    b.setAttribute('aria-pressed', off.has(m) ? 'false' : 'true');
    localStorage.setItem('off', JSON.stringify([...off]));
    schedule(); if (view.type === 'list') render();
  } }, icon(m), name);
  $('#modes').append(b);
}
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => { $('#q').value = ''; go({ type: b.dataset.view }); });
let typing;
$('#q').addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => { const q = $('#q').value.trim(); q.length < 2 ? go({ type: 'list' }) : go({ type: 'search', id: q }, false); }, 350);
});

// ---- Live feed
let connected = false;
function showStatus() {
  const age = feedStatus.updated ? Math.round((Date.now() - feedStatus.updated) / 1000) : null;
  $('#status').textContent = !connected ? 'Kapcsolódás…' : vehicles.size ? `${num(vehicles.size)} jármű élőben, ${age} mp-e` : 'Betöltés…';
  $('#notice').textContent = !connected && vehicles.size ? 'Megszakadt a kapcsolat a TransTrack szerverével. Újrapróbálom.' : feedStatus.error ? `${feedStatus.error}. A térkép az utolsó ismert helyzetet mutatja.` : '';
  $('#notice').hidden = !$('#notice').textContent;
}
setInterval(() => { showStatus(); showAges(); }, 1000);
const feed = new EventSource('/api/stream');
const changed = () => {
  schedule(); showStatus();
  if (!document.hidden && ['list', 'stats'].includes(view.type)) render();
  if (focused) nextTrip(vehicles.get(focused.id));
  if (focused && !focused.flat && focused.route === focused.trip) focus3d.update(vehicles.get(focused.id));
};
/** Texts arrive only when they change; positions as rows of bare numbers. */
function take({ about, moving, gone }) {
  const texts = new Map(about.map((a) => [a.n, a]));
  for (const n of gone) {
    const v = byNumber.get(n);
    if (!v) continue;
    byNumber.delete(n); vehicles.delete(v.id);
    if (byTrip.get(v.tripId) === v) byTrip.delete(v.tripId);
  }
  for (const [n, lat, lon, heading, speed, calcSpeed, delay, nextAt, ts] of moving) {
    put(byNumber.get(n), { ...texts.get(n), n, lat, lon, heading, speed, calcSpeed, delay, nextAt, ts });
    texts.delete(n);
  }
  for (const [n, a] of texts) if (byNumber.has(n)) put(byNumber.get(n), a);
  changed();
}
feed.addEventListener('open', () => { connected = true; showStatus(); });
feed.addEventListener('error', () => { connected = false; showStatus(); });
feed.addEventListener('snapshot', (e) => {
  // After a dropped connection, everything starts from the new picture.
  vehicles.clear(); byNumber.clear(); byTrip.clear();
  take(JSON.parse(e.data));
});
feed.addEventListener('update', (e) => take(JSON.parse(e.data)));
feed.addEventListener('status', (e) => { feedStatus = JSON.parse(e.data); showStatus(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { schedule(); render(); } });
setInterval(() => { if (!document.hidden && ['trip', 'board', 'plan'].includes(view.type)) render(); }, 20000);

render();
