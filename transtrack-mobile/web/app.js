// The map inside the phone apps. It draws the map and the vehicles, and works out what the native screens show:
// Swift and Kotlin call `TT.ask` and get back plain, ready-to-print data. Both apps share every rule in here.
import * as focus3d from './focus.js';
import { drive, EXACT, hear } from './motion.js';
import { headFor, mercator, place, VehicleLayer } from './vehicles.js';
import { blank, transformRequest } from './tiles.js';
import { clock, collator, dateFmt, day as dayFmt, num, said, say, speak } from './words.js';
import { cumulative, disagreement, locate, metres, OLD, pointAt, project, stopDistances, tidy } from './geo.js';

const MODES = {
  train: ['Vonat', '#1b4f9c'], hev: ['HÉV', '#2e7d4f'], metro: ['Metró', '#7a3fa0'], tram: ['Villamos', '#ffd400'],
  trolley: ['Troli', '#d6291e'], bus: ['Busz', '#0091d5'], coach: ['Távolsági', '#e07a00'], ferry: ['Hajó', '#0f7c8a'],
};
const $ = (s) => document.querySelector(s);
const now = () => Date.now() / 1000;

/** Sends a message to the app around the page. */
function post(message) {
  const text = JSON.stringify(message);
  if (window.webkit?.messageHandlers?.tt) window.webkit.messageHandlers.tt.postMessage(text);
  else if (window.TTHost) window.TTHost.post(text);
  else window.onHostMessage?.(message);
}

// ---- Words and numbers
const hm = (t) => (t == null ? '' : clock.format(t * 1000));
const ink = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#14202b' : '#ffffff';
};
const colorOf = (v) => (v.color && !/^#(ffffff|000000)$/i.test(v.color) ? v.color : MODES[v.mode][1]);
const km = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${num(m / 1000, 1)} km`);
const mins = (sec) => { const m = Math.round(sec / 60); return m < 1 ? say('1 percen belül') : m < 60 ? say('{} perc', m) : m % 60 ? say('{} óra {} perc', Math.floor(m / 60), m % 60) : say('{} óra', m / 60); };
/** The time, with the date when it is not today's. */
const when = (at) => (dayFmt.format(at * 1000) === dayFmt.format(Date.now()) ? hm(at) : dateFmt.format(at * 1000));
/** The operator's own speed when it reports one, otherwise the one worked out from the last two positions. */
const speedOf = (v) => v.speed ?? v.calcSpeed;
function delayOf(sec) {
  if (sec == null) return null;
  const m = Math.trunc(sec / 60);
  return m >= 1 ? { text: say('+{} perc', m), tone: m >= 5 ? 'late' : 'warn' } : m <= -2 ? { text: say('{} perccel előbb', -m), tone: 'ok' } : { text: say('pontos'), tone: 'ok' };
}
const modeName = (m) => say(MODES[m][0]);
const badge = (v) => ({ text: v.line || modeName(v.mode), color: colorOf(v), ink: ink(colorOf(v)), mode: v.mode });
const modeBadge = (m) => ({ text: modeName(m), color: MODES[m][1], ink: ink(MODES[m][1]), mode: m });

// ---- State
const vehicles = new Map(), byNumber = new Map(), byTrip = new Map(); // by id, by the feed's short number, by trip
const off = new Set(JSON.parse(localStorage.getItem('off') || '[]'));
let feedStatus = {};
let open = null; // what the sheet shows: { kind: 'trip' | 'board', id, vehicle }
let current = null; // the trip on the map: { t, veh, info }
let planned = null; // the journeys on the map: { trips, chosen, ends }
const shown = (v) => (planned ? planned.trips.has(v.tripId) : !off.has(v.mode));

// ---- Map
const saved = JSON.parse(localStorage.getItem('pos') || 'null'), dark = matchMedia('(prefers-color-scheme:dark)');
const nothing = { type: 'FeatureCollection', features: [] };
const styleUrl = () => `https://tiles.openfreemap.org/styles/${dark.matches ? 'dark' : 'positron'}`;
const map = new maplibregl.Map({
  container: 'map', style: styleUrl(), center: saved ? [saved.c.lng, saved.c.lat] : [19.0702, 47.4979], zoom: saved?.z ?? 11, minZoom: 5, maxZoom: 18, maxPitch: 0,
  dragRotate: false, pitchWithRotate: false, touchPitch: false, renderWorldCopies: false, transformRequest, fadeDuration: 0, attributionControl: false, pixelRatio: Math.min(2.5, devicePixelRatio),
});
// MapLibre shifts a resting map picture to whole pixels, but not the lines drawn over it. While the map creeps
// along under a followed vehicle it counts as moving, or the route would jitter against the streets.
const inMotion = map.isMoving.bind(map);
map.isMoving = () => inMotion() || !!(focused?.flat && focused.follow);
map.touchZoomRotate.disableRotation();
map.addControl(focus3d.credits('<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">© OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a> · MÁVPlusz'));
dark.addEventListener('change', () => map.setStyle(styleUrl(), { diff: false }));

const layer = new VehicleLayer();
let routeData = nothing, dressed = false;
/** Puts our own layers on the map; again after every change of style, and when the phone took the graphics card away. */
function dress() {
  if (map.getLayer(layer.id)) return;
  const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = c.height = 32;
  g.lineCap = g.lineJoin = 'round';
  for (const [w, color] of [[10, '#0b1a33'], [5, '#fff']]) { g.lineWidth = w; g.strokeStyle = color; g.beginPath(); g.moveTo(11, 7); g.lineTo(21, 16); g.lineTo(11, 25); g.stroke(); }
  if (!map.hasImage('way')) map.addImage('way', g.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
  if (!map.getSource('route')) map.addSource('route', { type: 'geojson', data: routeData, tolerance: 0.1 });
  const kind = (k) => ['==', ['get', 'kind'], k], round = { 'line-cap': 'round', 'line-join': 'round' };
  map.addLayer({ id: 'route-edge', type: 'line', source: 'route', filter: kind('ride'), layout: round, paint: { 'line-color': '#fff', 'line-width': 8, 'line-opacity': 0.85 } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', filter: kind('ride'), layout: round, paint: { 'line-color': ['get', 'color'], 'line-width': 4.5 } });
  map.addLayer({ id: 'route-walk', type: 'line', source: 'route', filter: kind('walk'), paint: { 'line-color': dark.matches ? '#a3afc6' : '#5b6a77', 'line-width': 3, 'line-dasharray': [1, 2] } });
  map.addLayer({ id: 'route-way', type: 'symbol', source: 'route', filter: kind('ride'), layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': 'way', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  map.addLayer({ id: 'route-stops', type: 'circle', source: 'route', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['get', 'r'], 'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 2.5 } });
  map.addLayer(layer);
  dressed = true;
  schedule();
}
map.on('style.load', () => {
  // Three-dimensional houses would only cost battery on a map that is never tilted.
  for (const l of map.getStyle().layers) {
    if (l.type === 'fill-extrusion') map.setLayoutProperty(l.id, 'visibility', 'none');
    if (l.type === 'symbol' && /name/.test(JSON.stringify(l.layout?.['text-field'] ?? ''))) map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:hu'], ['get', 'name']]);
    // The ready-made night map is nearly black; a deep blue leaves the streets and the river readable.
    if (dark.matches && l.type === 'background') map.setPaintProperty(l.id, 'background-color', '#121a2b');
    if (dark.matches && l.id === 'water') map.setPaintProperty(l.id, 'fill-color', '#0a2545');
    if (dark.matches && l.type === 'line' && /highway|road|rail/.test(l.id)) map.setPaintProperty(l.id, 'line-color', /motorway|major/.test(l.id) ? '#3a4763' : '#27324a');
    if (dark.matches && l.type === 'fill' && l.id !== 'water') map.setPaintProperty(l.id, 'fill-color', '#162034');
  }
  dress();
});
map.on('webglcontextrestored', () => map.once('styledata', () => dress()));
/** Without its real style the map would stay empty, vehicles and all; a plain ground stands in until it can be had. */
let bare = false, holes = false;
map.on('error', (e) => {
  console.warn(e.error?.message);
  holes = true;
  if (dressed || bare || map.isStyleLoaded()) return;
  bare = true;
  map.setStyle(blank(dark.matches ? '#121a2b' : '#eceff3'), { diff: false });
  setTimeout(() => { if (bare && !feedStatus.error) mend(); }, 15000);
});
/** Asks again for the pieces of the map that did not come. */
function mend() {
  if (!holes) return;
  holes = bare = dressed = false;
  map.setStyle(styleUrl(), { diff: false });
}

function setRoute(features) { routeData = { type: 'FeatureCollection', features }; map.getSource('route')?.setData(routeData); }
const lineOf = (pts, properties) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: pts.map(([a, b]) => [b, a]) } });
const pointOf = (p, properties) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });

// Rail on top of road, the chosen vehicle on top of everything.
const RANK = { bus: 0, coach: 0, trolley: 0, ferry: 0, metro: 1, hev: 1, tram: 1, train: 2 };
let queued = 0;
function redraw() {
  queued = 0;
  if (focused?.flat) return showAlone(focused);
  const layers = [[], [], [], []], chosen = open?.vehicle;
  for (const v of vehicles.values()) {
    const top = v.id === chosen;
    if (!shown(v) && !top) continue;
    // The zoom level from which the vehicle shows its line number.
    v.look.from = top || planned ? 0 : v.mode === 'train' ? 9.5 : RANK[v.mode] ? 13 : 14.5;
    layers[top ? 3 : RANK[v.mode]].push(v);
  }
  layer.set(layers.flat(), chosen);
}
const schedule = () => { queued ||= setTimeout(redraw, 0); };
document.fonts.load('700 12px "Red Hat Text"', 'AŐ1').finally(() => { layer.resetLabels(); schedule(); });

map.on('moveend', () => { if (!focused) localStorage.setItem('pos', JSON.stringify({ c: map.getCenter(), z: map.getZoom() })); });
map.on('click', (e) => {
  if (focused) return;
  const v = layer.hit(e.point);
  if (v?.tripId) return post({ type: 'vehicle', id: v.tripId, day: v.day, vehicle: v.id });
  const { x, y } = e.point, near = dressed ? map.queryRenderedFeatures([[x - 16, y - 16], [x + 16, y + 16]], { layers: ['route-stops'] }).find((f) => f.properties.id) : null;
  post(near ? { type: 'stop', id: near.properties.id } : { type: 'empty' });
});

/** Takes over new values for a vehicle, and lets it glide on from where it is drawn now. */
function put(old, next) {
  const v = old || {};
  if (old && next.tripId && next.tripId !== old.tripId && byTrip.get(old.tripId) === old) byTrip.delete(old.tripId);
  if (next.lat != null) headFor(v, next, performance.now() / 1000, (feedStatus.every || 20000) / 1000);
  Object.assign(v, next);
  if (next.mode) {
    const c = colorOf(v);
    v.look = { color: parseInt(c.slice(1), 16), dark: ink(c) !== '#ffffff', text: (v.line || '•').slice(0, 9), from: 14 };
  }
  vehicles.set(v.id, v); byNumber.set(v.n, v); byTrip.set(v.tripId, v);
}

// ---- Framing: bars and sheets float over the map, so what matters is centred in the part left free.
let inset = { top: 0, bottom: 0 };
const free = () => ({ top: inset.top, bottom: Math.min(inset.bottom, map.getContainer().clientHeight * 0.6) });
function fit(points) {
  if (!points.length) return;
  const f = free(), box = new maplibregl.LngLatBounds();
  for (const [lat, lon] of points) box.extend([lon, lat]);
  map.fitBounds(box, { padding: { left: 36, right: 36, top: f.top + 24, bottom: f.bottom + 24 }, maxZoom: 14, linear: true, duration: 500 });
}
function focus(lat, lon, zoom) {
  const f = free();
  map.easeTo({ center: [lon, lat], zoom, offset: [0, (f.top - f.bottom) / 2], duration: 500 });
}

// ---- Focus: one vehicle alone, seen from above or in 3D over a tilted map
let focused = null; // { id, trip, route, flat, follow } while the view is open
const tellFocus = (more) => post({ type: 'focus', mode: !focused ? '' : focused.flat ? 'flat' : 'deep', following: true, loading: false, ...more });
const railOf = ({ line, from, halts }) => (line.length > 1 ? { line, cum: cumulative(line), from, halts } : null);
const driveOf = (info) => { const track = railOf(info); return track && { track, from: track.from }; };
async function openDeep(v, t, info) {
  closeFocus(true);
  const mine = (focused = { id: v.id, trip: t.id, route: t.id, path: railOf(info) });
  layer.pause(true);
  $('#deep').hidden = false;
  tellFocus({ loading: true });
  try {
    await focus3d.open($('#deep'), { vehicle: v, color: colorOf(v), ink: ink(colorOf(v)), stops: t.stops, every: (feedStatus.every || 20000) / 1000, onFollow: (on) => tellFocus({ following: on }), padding: () => ({ left: 0, right: 0, ...free() }), ...info });
    if (focused === mine) tellFocus();
  } catch (e) {
    console.error(e);
    if (focused !== mine) return;
    closeFocus();
    throw new Error(say('A 3D nézet nem indult el. Ellenőrizd az internetkapcsolatot.'));
  }
}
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
  post({ type: 'vehicle', id: v.tripId, day: v.day, vehicle: v.id });
}
/** From above: the map stays flat with north up, and moves along under the vehicle. */
function openFlat(v, t, info) {
  closeFocus(true);
  focused = { id: v.id, trip: t.id, flat: true, follow: true, last: performance.now(), route: t.id, drive: driveOf(info), path: railOf(info) };
  // Zooming keeps the vehicle in place instead of the point between the fingers.
  map.touchZoomRotate.disable(); map.touchZoomRotate.enable({ around: 'center' }); map.touchZoomRotate.disableRotation();
  focus(v.lat, v.lon, v.mode === 'train' ? 14 : 15);
  showAlone(focused); showSigns(t, info.nextI); tellFocus();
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
  if (o.x === undefined || Math.hypot(x - o.x, y - o.y) * scale > 0.1) showAlone(o);
  if (!o.follow || held || inMotion()) return;
  const f = free(), at = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
  const dx = o.x - at.x, dy = o.y + (f.bottom - f.top) / 2 / scale - at.y, gap = Math.hypot(dx, dy) * scale;
  if (gap < 0.05) return;
  const k = gap < 2 ? 1 : 1 - Math.exp(-dt / 0.25);
  map.jumpTo({ center: new maplibregl.MercatorCoordinate(at.x + dx * k, at.y + dy * k).toLngLat() });
}
map.on('dragstart', (e) => { if (focused?.flat && e.originalEvent) { focused.follow = false; tellFocus({ following: false }); } });
// Re-centring would cancel a drag before it begins, so it pauses while a finger or button is down.
let held = false;
map.getCanvasContainer().addEventListener('pointerdown', () => { held = true; });
for (const kind of ['pointerup', 'pointercancel', 'blur']) addEventListener(kind, () => { held = false; });

let signs = [];
/** Names the ends of the route and the next stop on the map. */
function showSigns(t, nextI) {
  const end = t.stops.length - 1, wanted = [[0, say('Innen indult')], [end, say('Ide tart')], ...(nextI > 0 && nextI < end ? [[nextI, say('Következő')]] : [])].filter(([i]) => t.stops[i]?.lat);
  signs.forEach((m) => m.remove());
  signs = wanted.map(([i, text]) => {
    const element = document.createElement('div'), small = document.createElement('small');
    element.className = 'sign-tag'; small.textContent = text; element.append(small, t.stops[i].name);
    return new maplibregl.Marker({ element, anchor: 'bottom', offset: [0, -12], subpixelPositioning: true }).setLngLat([t.stops[i].lon, t.stops[i].lat]).addTo(map);
  });
}
function closeFocus(quiet) {
  if (!focused) return;
  const was = focused;
  focused = null;
  if (!was.flat) focus3d.close();
  signs.forEach((m) => m.remove()); signs = [];
  map.touchZoomRotate.disable(); map.touchZoomRotate.enable(); map.touchZoomRotate.disableRotation();
  $('#deep').hidden = true;
  layer.pause(false);
  schedule();
  if (!quiet) tellFocus();
}

// ---- What the native screens show
async function get(path, params) {
  const r = await fetch(`/api/${path}?${new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v != null && v !== ''))}`);
  const body = await r.json().catch(() => ({ error: 'Belső hiba történt' }));
  if (!r.ok) throw new Error(said(body.error));
  return body;
}
const listed = (...parts) => parts.filter(Boolean).join(', ');
const joined = (...parts) => parts.filter(Boolean).join(' · ');
/** Says so when an answer is an older one from the phone's storage. */
const keptNote = ({ saved }) => (saved ? [{ title: say(feedStatus.offline ? 'Offline mód, mentett adat: {}' : 'Mentett adat: {}', when(saved)), text: '', url: '', tone: 'warn' }] : []);
const alertOf = (a) => ({ title: a.title, text: a.text || '', url: a.url || '', tone: 'warn' });
const byDelay = (x, y) => (y.delay ?? -1e9) - (x.delay ?? -1e9) || collator.compare(x.line, y.line);

function rowOf(v) {
  return {
    key: v.id, id: v.tripId, day: v.day || '', vehicle: v.id, badge: badge(v), title: v.to || say('Ismeretlen cél'), flag: v.cancelled ? say('nem közlekedik') : v.replacement ? say('pótlóbusz') : '',
    sub: joined(v.name !== v.line && v.name, v.atStop ? say('Itt áll: {}', v.atStop) : v.next && (v.nextPlatform ? say('Következő: {}, {}. vágány', v.next, v.nextPlatform) : say('Következő: {}', v.next)), v.reason) || modeName(v.mode),
    delay: delayOf(v.delay), end: speedOf(v) != null ? `${speedOf(v)} km/h` : v.estimated === 'timetable' ? say('menetrendből') : '',
  };
}
function list() {
  const box = map.getContainer(), f = free(), nw = map.unproject([0, f.top]), se = map.unproject([box.clientWidth, box.clientHeight - f.bottom]);
  const all = [...vehicles.values()].filter((v) => shown(v) && v.lat > se.lat && v.lat < nw.lat && v.lon > nw.lng && v.lon < se.lng).sort(byDelay);
  return { rows: all.slice(0, 100).map(rowOf), total: all.length,
    note: !vehicles.size ? (feedStatus.error ? said(feedStatus.error) : say('Járművek betöltése…')) : !all.length ? say('Ezen a területen most nincs jármű. Mozgasd a térképet, vagy kapcsolj be több járműtípust.') : all.length > 100 ? say('Még {} jármű. Nagyíts rá a térképre a szűkítéshez.', all.length - 100) : '' };
}

async function alerts() {
  const items = (await get('alerts')).filter((a) => !a.end || a.end > now()), later = (a) => a.start > now();
  return { groups: [['replacement', 'Pótlás most'], ['cancelled', 'Kimaradó járatok'], ['info', 'Forgalmi hírek'], ['delay', 'Késések oka'], ['later', 'Később várható']].map(([kind, title]) => ({
    kind, title: say(title), items: items.filter((a) => (later(a) ? 'later' : a.kind) === kind).sort((a, b) => (kind === 'later' ? a.start - b.start : 0)).map((a, i) => ({
      key: `${kind}${a.id}${i}`, title: a.title, text: a.text || '', url: a.url || '',
      sub: joined(a.routes.length > 0 && say(a.routes.length > 1 ? 'Járatok: {}' : 'Járat: {}', a.routes.slice(0, 20).join(', ')), later(a) && say('Kezdete: {}', dateFmt.format(a.start * 1000))),
      trips: a.trips.slice(0, 4).map((t) => ({ id: t.id, text: `${t.name} → ${t.to}` })) })),
  })).filter((g) => g.items.length) };
}

function stats() {
  const all = [...vehicles.values()], real = all.filter((v) => v.estimated !== 'timetable');
  const known = real.filter((v) => v.delay != null), share = (l) => (l.length ? Math.round((l.filter((v) => v.delay < 300).length / l.length) * 100) : -1);
  const modes = Object.keys(MODES).map((m) => {
    const l = all.filter((v) => v.mode === m), late = l.filter((v) => v.delay != null), speeds = l.map(speedOf).filter((s) => s > 0), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    return { badge: modeBadge(m), count: num(l.length), share: share(late),
      sub: joined(late.length && say('átl. késés {} perc', num(mean(late.map((v) => v.delay)) / 60, 1)), speeds.length && `${Math.round(mean(speeds))} km/h`) || say('helye a menetrendből'), any: l.length > 0 };
  }).filter((m) => m.any);
  const reasons = {};
  for (const v of real) if (v.reason) reasons[v.reason] = (reasons[v.reason] || 0) + 1;
  return { total: num(all.length), share: Math.max(0, share(known)), modes, reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([text, n]) => ({ name: text, value: num(n) })),
    fastest: real.filter((v) => v.speed != null).sort((a, b) => b.speed - a.speed).slice(0, 8).map(rowOf), latest: [...known].sort((a, b) => b.delay - a.delay).slice(0, 8).map(rowOf) };
}

const placeOf = (s) => ({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, modes: s.modes.slice(0, 3).map(modeBadge) });
const places = async ({ q }) => ({ stops: (await get('search', { q })).slice(0, 30).map(placeOf) });
async function search({ q }) {
  const items = await get('search', { q }).catch((e) => { if (!vehicles.size) throw e; return []; });
  const low = q.toLocaleLowerCase('hu'), starts = (x) => x?.toLocaleLowerCase('hu').startsWith(low);
  const found = [...vehicles.values()].filter((v) => [v.line, v.name, v.plate].some(starts) || (low.length > 2 && v.name?.toLocaleLowerCase('hu').includes(low)))
    .sort((a, b) => (b.line.toLocaleLowerCase('hu') === low) - (a.line.toLocaleLowerCase('hu') === low) || a.line.length - b.line.length);
  return { stops: items.slice(0, 30).map(placeOf), rows: found.slice(0, 40).map(rowOf), stopsFirst: items.length > 0 && /^[^\d]{3}/.test(q) };
}

const times = (sched, real) => {
  const moved = real != null && sched != null && Math.abs(real - sched) >= 60;
  return { time: hm(moved ? real : sched ?? real), was: moved ? hm(sched) : '', late: !!moved && real > sched };
};
async function board({ id, fresh }) {
  const b = await get('board', { id });
  if (fresh) {
    closeFocus(); current = null; open = { kind: 'board', id };
    setRoute(b.lat != null ? [pointOf(b, { name: b.name, color: '#0a3fa8', r: 8 })] : []);
    if (b.lat != null) focus(b.lat, b.lon, 14.5);
    schedule();
  }
  return { name: b.name, alerts: [...keptNote(b), ...b.alerts.map(alertOf)], rows: b.rows.map((r, i) => ({
    key: `${r.tripId}${r.sched}${i}`, id: r.tripId, day: r.day || '', badge: badge(r), title: r.to, flag: r.cancelled ? say('nem közlekedik') : r.replacement ? say('pótlóbusz') : '',
    sub: joined(r.name !== r.line && r.name, !r.live && !r.cancelled && say('menetrend szerint'), r.reason), delay: r.live && !r.cancelled ? delayOf(r.real - r.sched) : null, ...times(r.sched, r.cancelled ? null : r.real), platform: r.platform || '' })) };
}

// ---- Route planner
/** Where the vehicle of a leg is right now, seen from the stop where you would board it. */
function whereabouts(l) {
  const v = byTrip.get(l.tripId);
  if (!v) return l.start > now() ? say('Még nem látszik a térképen') : say('Nem küld élő helyzetet');
  if (v.estimated === 'timetable') return say('Most (menetrend szerint): {} felé', v.next);
  return (v.atStop ? say('Most: {}', v.atStop) : say('Most: {} felé', v.next || v.to)) + (l.start > now() ? say(', {} légvonalban a felszállástól', km(metres([v.lat, v.lon], [l.from.lat, l.from.lon]))) : '');
}
const idOf = (i) => i.legs.map((l) => l.tripId || '').join('|');
function drawPlan(fresh) {
  const all = [], out = [];
  for (const l of planned.chosen?.legs || []) if (l.shape.length) {
    all.push(...l.shape);
    out.push(lineOf(l.shape, { kind: l.transit ? 'ride' : 'walk', color: l.transit ? colorOf(l) : '' }));
  }
  setRoute([...out, ...planned.ends.map((p) => pointOf(p, { name: p.name, color: '#14202b', r: 7 }))]);
  if (fresh) fit(all);
}
const journeyOf = (i) => {
  const rides = i.legs.filter((l) => l.transit).length;
  return { key: idOf(i), time: `${hm(i.legs[0].start)} – ${hm(i.legs.at(-1).end)}`, duration: mins(i.duration), changes: rides > 2 ? say('{} átszállás', rides - 1) : rides > 1 ? say('1 átszállás') : say('közvetlen'),
    legs: i.legs.filter((l) => l.transit || l.distance > 60).map((l, k) => (l.transit ? {
      key: `${k}${l.tripId}`, id: l.tripId, day: l.day || '', badge: badge(l), start: hm(l.start), end: hm(l.end), from: l.from.name, to: l.to.name, fromPlatform: l.from.platform || '', toPlatform: l.to.platform || '',
      sub: joined(l.name !== l.line && l.name, say('{} felé', l.dest)), delay: l.cancelled ? { text: say('nem közlekedik'), tone: 'late' } : l.live ? delayOf(l.start - l.schedStart) : { text: say('menetrend szerint'), tone: 'plain' },
      flag: l.replacement ? say('pótlóbusz') : '', where: whereabouts(l) } : { key: `${k}walk`, id: '', walk: say('Séta {}, {} perc', km(l.distance), Math.max(1, Math.round((l.end - l.start) / 60))) })) };
};
async function plan({ from, to, at, direct }) {
  const found = await get('plan', { from: `${from.lat},${from.lon}`, to: `${to.lat},${to.lon}`, at });
  // Of a kept answer only what has not left yet is of use.
  const ok = (i) => (!direct || i.legs.filter((l) => l.transit).length === 1) && (!found.saved || i.legs.at(-1).end > now()), items = found.items.filter(ok), underway = found.underway.filter(ok);
  lastPlan = { every: [...items, ...underway], ends: [from, to] };
  if (planned) onMap({ key: planned.chosen && idOf(planned.chosen) }); // Keeps what is on the map up to date.
  const seen = new Set(lastPlan.every.flatMap((i) => i.legs.map((l) => l.tripId)).filter((id) => byTrip.has(id))).size;
  return { items: items.map(journeyOf), underway: underway.map(journeyOf), hint: joined(...keptNote(found).map((n) => n.title), say('{} odavezető jármű van most úton.', seen)), empty: found.saved ? say('Nincs internet, és a mentett utak már elmentek.') : direct ? say('Nincs közvetlen járat a következő órákban. Kapcsold ki a szűrőt az átszállásos utakért.') : say('Nem találtam járatot erre az útra.') };
}
let lastPlan = null;
/** Leaves only the vehicles on the map that take you there. */
function onMap({ key, fresh }) {
  if (!lastPlan) return {};
  planned = { trips: new Set(lastPlan.every.flatMap((i) => i.legs.filter((l) => l.transit).map((l) => l.tripId))), chosen: lastPlan.every.find((i) => idOf(i) === key) || lastPlan.every[0], ends: lastPlan.ends };
  if (fresh) { closeFocus(); open = current = null; }
  if (!open) drawPlan(fresh);
  schedule();
  return {};
}
function endPlan() { planned = null; if (!open) setRoute([]); schedule(); return {}; }

// ---- One trip
const paths = new Map();
function pathOf(t) {
  const key = `${t.id}|${t.shape.length}`;
  let p = paths.get(key);
  if (!p) {
    const pts = t.shape.length > 1 ? tidy(t.shape) : t.stops.filter((s) => s.lat).map((s) => [s.lat, s.lon]), cum = cumulative(pts);
    p = { pts, cum, dist: pts.length > 1 ? stopDistances(pts, cum, t.stops) : [] };
    if (paths.size > 8) paths.clear();
    paths.set(key, p);
  }
  return p;
}
/** Says plainly when the stop data and the position do not match, and which of the two is the better guide. */
function clashOf(v, clash) {
  const far = km(clash.gap), old = now() - v.ts > OLD;
  const says = { at: 'A megállóadat szerint itt áll: {}. A GPS szerint ettől {}-re van.', behind: 'A megállóadat szerint már elhagyta ezt a megállót: {}. A GPS szerint még {}-re van előtte.', ahead: 'A megállóadat szerint ez a következő megálló: {}. A GPS szerint már {}-rel túlment rajta.' }[clash.kind];
  const trust = v.estimated ? 'A helyzet is csak becslés, ezért egyik sem biztos.' : old ? 'A GPS-helyzet régi, ezért inkább a megállóadat a jó támpont.' : 'A GPS-helyzet friss, ezért inkább annak higgy.';
  return { title: say('A GPS és a megállóadat eltér'), url: '', tone: 'warn', text: `${say(says, clash.stop, far)} ${say(trust)}` };
}
/** What the map alone knows of a trip, for when its timetable can neither be asked for nor is kept on the phone. */
function outline(v, id, error) {
  if (!feedStatus.offline || v?.tripId !== id) throw error;
  return { ...v, id, from: '', services: [], shape: [], stops: [], alerts: [{ title: say('Offline mód: ennek a járatnak nincs mentett menetrendje, csak az utolsó ismert helyzete látszik.') }] };
}
async function trip({ id, day, vehicle, fresh }) {
  if (fresh) {
    if (focused && focused.trip !== id) closeFocus();
    open = { kind: 'trip', id, vehicle: vehicle || byTrip.get(id)?.id };
    schedule();
  }
  const mine = open;
  const [t, track] = await Promise.all([get('trip', { id, day }).catch((e) => outline(vehicles.get(vehicle) || byTrip.get(id), id, e)), vehicle ? get('track', { id: vehicle }) : []]);
  // Once it has gone on to its next trip, the vehicle no longer belongs to this one.
  const same = vehicles.get(vehicle), veh = same && (same.tripId === id || focused?.id === same.id) ? same : byTrip.get(id);
  const best = (s) => s.rd ?? s.ra ?? s.sd ?? s.sa;
  const nextI = t.stops.findIndex((s) => !s.cancelled && best(s) > now()), next = t.stops[nextI];
  const planTime = next && (next.sa ?? next.sd), real = next && (next.ra ?? next.rd);
  const delay = veh?.delay ?? (next?.live ? real - planTime : null);
  const { pts, cum, dist } = pathOf(t), total = dist.at(-1) || 0;
  // The stretch already covered is searched only from the previous stop on, so loops and shared tracks do not confuse it.
  const here = veh && next && total ? project(pts, cum, [veh.lat, veh.lon], dist[Math.max(0, nextI - 1)]) : null;
  const onRoute = here && here.off < 400 && here.at <= dist[nextI] + 50;
  const clash = veh?.ts && !t.cancelled && veh.tripId === t.id ? disagreement(veh, { line: pts, cum, stops: t.stops, dist, about: nextI }) : null;
  const info = { line: pts, from: dist[Math.max(0, nextI - 1)] || 0, halts: dist, nextI };
  // The map may have moved on to something else while the answer was on its way.
  if (open && open === mine && open.id === id) {
    current = { t, veh, info };
    if (veh && open.vehicle !== veh.id) { open.vehicle = veh.id; schedule(); }
    drawTrip(t, pts, veh, fresh);
    if (focused && focused.id === veh?.id) {
      if (focused.route !== t.id) {
        // The focus has come along to the vehicle's next trip.
        focused.route = t.id; focused.path = railOf(info);
        if (focused.flat) { focused.drive = driveOf(info); showAlone(focused); } else focus3d.reroute({ vehicle: veh, color: colorOf(veh), ink: ink(colorOf(veh)), stops: t.stops, ...info });
      } else if (!focused.flat) focus3d.update(veh);
      if (focused.flat) showSigns(t, nextI);
    }
  }
  const first = t.stops[0], last = t.stops.at(-1), start = first?.sd ?? first?.sa, end = last?.sa ?? last?.sd, arrival = last?.ra ?? end;
  const recent = track.filter((p) => p[0] > now() - 300), peak = Math.max(0, ...track.map((p) => p[3] ?? 0));
  const mean = recent.length > 2 ? recent.reduce((s, p) => s + (p[3] ?? 0), 0) / recent.length : null;
  const seats = { EMPTY: say('üres'), MANY_SEATS_AVAILABLE: say('sok a szabad hely'), FEW_SEATS_AVAILABLE: say('kevés a szabad hely'), STANDING_ROOM_ONLY: say('csak állóhely'), CRUSHED_STANDING_ROOM_ONLY: say('zsúfolt'), FULL: say('tele') }[t.occupancy];
  const done = onRoute ? here.at / total : start && end ? (now() - start) / (end - start) : 0, late = delay == null ? null : Math.trunc(delay / 60);
  const facts = [
    next && nextI > 0 && ['Következő megálló', listed(`${next.name}, ${hm(real ?? planTime)}`, onRoute && say('még {}', km(Math.max(0, dist[nextI] - here.at))))],
    next && ['Végállomás', listed(hm(arrival), say('még {}', mins(arrival - now())), onRoute && km(total - here.at))],
    total > 0 && end > start && ['Teljes út', say('{}, {}, átlag {} km/h', km(total), mins(end - start), Math.round((total / (end - start)) * 3.6))],
    veh?.calcSpeed != null && ['Számított sebesség', say('{} km/h az utolsó két helyzetből', veh.calcSpeed)],
    mean != null && ['Elmúlt 5 perc', say('átlag {} km/h', Math.round(mean))], peak > 0 && ['Legnagyobb mért', say('{} km/h, amióta figyeled', peak)],
    veh && ['Jármű', [veh.model, veh.plate].filter(Boolean).join(', ')], ['Üzemeltető', t.operator], ['Vonal', t.desc], ['Zsúfoltság', seats],
    ['Szolgáltatások', [...t.services, t.wheelchair && say('akadálymentes'), t.bikes && say('kerékpár vihető')].filter(Boolean).join(', ')],
  ].filter((f) => f && f[1]).map(([name, value]) => ({ name: say(name), value }));
  const word = t.mode === 'train' || t.mode === 'hev' ? '{}. vágány' : '{}. állás';
  return {
    id: t.id, vehicle: veh?.id || '', badge: badge(t), kind: t.name && t.name !== t.line ? t.name : modeName(t.mode), from: t.from, to: t.to, replacement: t.replacement, cancelled: t.cancelled,
    big: t.cancelled ? [] : [
      { value: late == null ? '–' : late >= 1 ? `+${late}` : late <= -2 ? `${late}` : '0', name: say(late == null ? 'nincs késési adat' : late >= 1 ? 'perc késés' : late <= -2 ? 'perc, siet' : 'pontos'), tone: late >= 5 ? 'late' : late >= 1 ? 'warn' : late == null ? 'plain' : 'ok' },
      { value: veh && speedOf(veh) != null ? `${speedOf(veh)}` : '–', name: 'km/h', tone: 'plain' }, ...(last ? [{ value: hm(arrival), name: say(next ? 'érkezés' : 'megérkezett'), tone: 'plain' }] : [])],
    done: t.cancelled ? 0 : Math.max(0, Math.min(1, done || 0)), live: !!veh, deep: !!veh && pts.length > 1,
    ts: veh?.ts && veh.estimated !== 'timetable' ? veh.ts : 0, age: !veh ? (t.cancelled ? '' : say('Ez a járat most nem küld élő helyzetet.')) : say(veh.estimated === 'timetable' || !veh.ts ? 'Menetrendből számított hely, nem élő mérés' : veh.estimated ? 'Becsült helyzet' : 'GPS-helyzet'),
    atStop: (!clash && veh?.atStop) || '', alerts: [...keptNote(t), clash && clashOf(veh, clash), ...t.alerts.map(alertOf)].filter(Boolean), facts,
    stops: t.stops.map((s, i) => ({ key: `${i}`, id: s.id || '', name: s.name, ...(i === t.stops.length - 1 ? times(s.sa ?? s.sd, s.ra ?? s.rd) : times(s.sd ?? s.sa, s.rd ?? s.ra)),
      past: nextI < 0 || i < nextI, next: i === nextI, gone: !!s.cancelled, platform: s.platform ? say(word, s.platform) : '' })),
  };
}
function drawTrip(t, pts, veh, fresh) {
  const c = colorOf(t);
  // The line stays the same between refreshes, so it is handed over once.
  if (fresh || routeData.trip !== t.id) {
    setRoute(pts.length ? [lineOf(pts, { kind: 'ride', color: c }), ...t.stops.filter((s) => s.lat).map((s) => pointOf(s, { name: s.name, id: s.id || '', color: c, r: 4.5 }))] : []);
    routeData.trip = t.id;
  }
  if (fresh && !focused) veh ? focus(veh.lat, veh.lon, t.mode === 'train' ? 10.5 : 13.5) : fit(pts);
}
async function setFocus({ mode }) {
  if (!mode) return closeFocus(), {};
  if (!current?.veh) throw new Error(say('Ez a járat most nem küld élő helyzetet.'));
  const { t, veh, info } = current;
  if (mode === 'flat') openFlat(veh, t, info); else await openDeep(veh, t, info);
  return {};
}

let me = null;
const commands = {
  /** Another language: whatever is on screen is asked for again by the apps, the map puts its own words right. */
  language({ name }) { speak(name); told = ''; showStatus(); if (focused?.flat && current) showSigns(current.t, current.info.nextI); return {}; },
  list, alerts, stats, places, search, board, trip, plan, onMap, endPlan, focus: setFocus,
  /** The sheet is closed: the map shows everything again, or the planned journey. */
  clear() { closeFocus(); open = current = null; planned ? drawPlan(false) : setRoute([]); schedule(); return {}; },
  refollow() { focused?.flat ? (focused.follow = true) : focus3d.follow(); tellFocus(); return {}; },
  modes: () => ({ modes: Object.keys(MODES).map((m) => ({ badge: modeBadge(m), on: !off.has(m) })) }),
  setMode({ mode, on }) { on ? off.delete(mode) : off.add(mode); localStorage.setItem('off', JSON.stringify([...off])); schedule(); return commands.modes(); },
  inset(size) {
    inset = size;
    document.documentElement.style.setProperty('--bottom', `${free().bottom}px`);
    focus3d.remeasure();
    return {};
  },
  show({ lat, lon, zoom }) { focus(lat, lon, zoom); return {}; },
  /** Where the person is; the phone measures it. */
  me({ lat, lon, center }) {
    if (!me) { const element = document.createElement('div'); element.className = 'me'; me = new maplibregl.Marker({ element }).setLngLat([lon, lat]).addTo(map); } else me.setLngLat([lon, lat]);
    if (center) focus(lat, lon, Math.max(14, map.getZoom()));
    return {};
  },
  sleep() { asleep = true; return {}; },
  wake() { if (asleep) { asleep = false; fresh = true; listen(); } return {}; },
};
window.TT = {
  /** Runs a command and sends its result back under the same number. */
  async ask(n, name, args) {
    try { post({ type: 'reply', n, data: await commands[name](args || {}) }); } catch (e) { post({ type: 'reply', n, error: e.message || say('Belső hiba történt') }); }
  },
};

// ---- Live feed
let asleep = false, fresh = true, timer = 0, told = '';
function showStatus() {
  const age = feedStatus.updated ? Math.round((Date.now() - feedStatus.updated) / 1000) : 0;
  const count = num(vehicles.size), offline = !!feedStatus.offline;
  const text = offline ? (vehicles.size ? say('Offline mód · {} jármű', count) : say('Offline mód')) : feedStatus.error ? (vehicles.size ? say('{} jármű, nem friss', count) : say('Nincs élő adat')) : vehicles.size ? say('{} jármű élőben', count) : say('Betöltés…');
  const since = vehicles.size && feedStatus.updated ? say('Az utolsó ismert helyzet látszik: {}.', when(feedStatus.updated / 1000)) : '';
  const note = offline ? `${say('Offline mód: nincs internet.')} ${since || say('Még nincs mentett adat.')}` : feedStatus.error ? `${said(feedStatus.error)}. ${since}`.trim() : age > 60 ? say('{} perce nem jött új adat.', Math.round(age / 60)) : '';
  const status = { type: 'status', text, note, offline };
  const key = JSON.stringify(status);
  if (key !== told) { told = key; post(status); }
}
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
  schedule();
  if (focused) nextTrip(vehicles.get(focused.id));
  if (focused && !focused.flat && focused.route === focused.trip) focus3d.update(vehicles.get(focused.id));
}
async function listen() {
  clearTimeout(timer);
  try {
    const events = await get('events', fresh ? { fresh: 1 } : {});
    fresh = false;
    for (const [name, data] of events) {
      if (name === 'status') { if (feedStatus.error && !data.error && data.updated) mend(); feedStatus = data; }
      else {
        // After a pause, everything starts from the new picture.
        if (name === 'snapshot') { vehicles.clear(); byNumber.clear(); byTrip.clear(); }
        take(data);
      }
    }
    showStatus();
  } catch (e) { console.error(e); }
  clearTimeout(timer);
  if (!asleep) timer = setTimeout(listen, 1000);
}
addEventListener('unhandledrejection', (e) => console.error(e.reason));
listen();
post({ type: 'ready' });
