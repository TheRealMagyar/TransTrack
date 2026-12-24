// Focus view: one vehicle, its own route, a tilted map and a 3D model that follows the track.
import { cumulative, locate, pointAt, relocate } from './geo.js';

const RAD = Math.PI / 180, EARTH = 6371000;
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
let libs = null;

/** The 3D library is large, so it loads the first time someone opens this view. */
const load = () => (libs ||= import('./vendor/three.module.min.js').catch((e) => { libs = null; throw e; }));

// ---- Vehicle shapes: how many cars, and their size in metres.
function shapeOf(v) {
  const long = /csukl|articul|\b18\b|citaro g|trollino 18/i.test(v.model);
  switch (v.mode) {
    case 'train': return /IC|InterCity|EuroCity|railjet|InterR|gyors|sebes/i.test(`${v.line} ${v.name}`) ? { cars: 6, l: 24, w: 2.9, h: 4, nose: 1.1, rail: true, gap: 0.7 } : { cars: 4, l: 19, w: 2.9, h: 4, nose: 1.2, rail: true, gap: 0.5 };
    case 'hev': return { cars: 6, l: 17, w: 2.7, h: 3.7, nose: 0.6, rail: true, gap: 0.6 };
    case 'metro': return v.line === 'M1' ? { cars: 3, l: 10, w: 2.3, h: 2.8, nose: 0.4, rail: true, gap: 0.3 } : { cars: 4, l: 19.5, w: 2.7, h: 3.6, nose: 0.7, rail: true, gap: 0.5 };
    case 'tram': return /tatra|T5C5|KT4/i.test(v.model) ? { cars: 2, l: 14.5, w: 2.5, h: 3.3, nose: 0.7, rail: true, gap: 0.7 } : { cars: 5, l: 6.8, w: 2.4, h: 3.5, nose: 1, rail: true, gap: 0.35 };
    case 'ferry': return { cars: 1, l: 28, w: 6, h: 5, nose: 2.9, gap: 0 };
    default: return long ? { cars: 2, l: 8.8, w: 2.55, h: 3.1, nose: 0.4, gap: 0.5 } : { cars: 1, l: 12, w: 2.55, h: 3.1, nose: 0.4, gap: 0 };
  }
}

/** Joins all parts of a car that share a material, so that a car takes a handful of draw calls instead of a hundred. */
function merge(T, group) {
  const parts = new Map();
  for (const m of [...group.children]) {
    if (m.material.map) continue; // line number signs
    m.updateMatrix();
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    g.applyMatrix4(m.matrix);
    if (!parts.has(m.material)) parts.set(m.material, []);
    parts.get(m.material).push(g);
    group.remove(m);
  }
  for (const [material, list] of parts) {
    const out = new T.BufferGeometry();
    for (const name of ['position', 'normal']) {
      const all = new Float32Array(list.reduce((n, g) => n + g.attributes[name].array.length, 0));
      let at = 0;
      for (const g of list) { all.set(g.attributes[name].array, at); at += g.attributes[name].array.length; }
      out.setAttribute(name, new T.BufferAttribute(all, 3));
    }
    group.add(new T.Mesh(out, material));
  }
}

function buildVehicle(T, v, bodyColor, inkColor) {
  const s = shapeOf(v), root = new T.Group();
  const mat = (color, extra) => new T.MeshLambertMaterial({ color, ...extra });
  const body = mat(bodyColor), glass = mat('#16202e', { emissive: '#0c1826' }), dark = mat('#23272e'), pale = mat('#f3f5f8'), roof = mat('#c9d0d9');
  const lamp = new T.MeshBasicMaterial({ color: '#fff6cf' }), red = new T.MeshBasicMaterial({ color: '#ff2b20' }), shade = new T.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.2, depthWrite: false });

  // A level slice of a car: rounded corners, a rounder nose where the vehicle ends.
  const slab = (l, w, z0, z1, front, rear, m) => {
    const x = w / 2, y = l / 2, f = Math.min(front, x - 0.02), r = Math.min(rear, x - 0.02), p = new T.Shape();
    p.moveTo(-x, -y + r); p.lineTo(-x, y - f * 1.5); p.quadraticCurveTo(-x, y, -x + f, y); p.lineTo(x - f, y); p.quadraticCurveTo(x, y, x, y - f * 1.5);
    p.lineTo(x, -y + r * 1.5); p.quadraticCurveTo(x, -y, x - r, -y); p.lineTo(-x + r, -y); p.quadraticCurveTo(-x, -y, -x, -y + r * 1.5);
    const mesh = new T.Mesh(new T.ExtrudeGeometry(p, { depth: z1 - z0, bevelEnabled: false, curveSegments: 6 }), m);
    mesh.position.z = z0;
    return mesh;
  };
  const box = (w, l, h, x, y, z, m) => { const b = new T.Mesh(new T.BoxGeometry(w, l, h), m); b.position.set(x, y, z); return b; };
  const sign = (text, w, l) => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 128;
    const g = c.getContext('2d'); g.fillStyle = bodyColor; g.fillRect(0, 0, 256, 128); g.fillStyle = inkColor; g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = 104; do g.font = `800 ${size}px "Red Hat Display", system-ui`; while (g.measureText(text).width > 236 && (size -= 6) > 20);
    g.fillText(text, 128, 70);
    const map = new T.CanvasTexture(c); map.colorSpace = T.SRGBColorSpace; map.anisotropy = 8;
    return new T.Mesh(new T.PlaneGeometry(w, l), new T.MeshBasicMaterial({ map }));
  };

  const cars = [];
  for (let i = 0; i < s.cars; i++) {
    const g = new T.Group(), first = i === 0, last = i === s.cars - 1, { l, w, h } = s;
    const f = first ? s.nose : 0.12, r = last ? (s.rail ? s.nose : 0.25) : 0.12, sill = h * 0.44, top = h * 0.8;
    const ground = slab(l + 0.9, w + 1.1, 0.03, 0.05, f, r, shade);
    g.add(ground, slab(l - 0.1, w - 0.2, 0.35, 0.75, f, r, dark), slab(l, w, 0.7, sill, f, r, body), slab(l + 0.02, w + 0.03, sill * 0.62, sill * 0.7, f, r, pale),
      slab(l - 0.05, w - 0.08, sill, top, f, r, glass), slab(l, w, top, h - 0.18, f, r, body), slab(l - 0.35, w - 0.4, h - 0.18, h, f, r, roof));
    // Window posts and doors.
    const start = first ? -l / 2 + 0.5 : -l / 2 + 0.2, stop = l / 2 - (first ? Math.max(1.8, s.nose * 1.6) : 0.2), posts = Math.max(2, Math.round((stop - start) / 1.9));
    for (let k = 0; k <= posts; k++) for (const side of [-1, 1]) g.add(box(0.06, 0.2, top - sill, (side * (w - 0.04)) / 2, start + ((stop - start) * k) / posts, (sill + top) / 2, body));
    const doors = Math.max(1, Math.round(l / 7));
    for (let k = 0; k < doors; k++) for (const side of s.rail ? [-1, 1] : [1]) {
      const y = start + ((stop - start) * (k + 0.5)) / doors;
      g.add(box(0.07, 1.35, top - 0.85, (side * (w + 0.02)) / 2, y, (top + 0.85) / 2, pale), box(0.09, 0.52, top - 1.35, (side * (w + 0.03)) / 2, y - 0.31, (top + 1.35) / 2, glass), box(0.09, 0.52, top - 1.35, (side * (w + 0.03)) / 2, y + 0.31, (top + 1.35) / 2, glass));
    }
    // Wheels, or bogies under rail cars.
    if (s.rail) for (const y of [-l * 0.32, l * 0.32]) g.add(box(w - 0.5, Math.min(2.6, l * 0.3), 0.5, 0, y, 0.33, dark));
    else if (v.mode !== 'ferry') for (const y of [-l * 0.27, ...(first ? [l * 0.3] : [])]) for (const side of [-1, 1]) {
      const wheel = new T.Mesh(new T.CylinderGeometry(0.48, 0.48, 0.3, 18), dark), hub = new T.Mesh(new T.CylinderGeometry(0.22, 0.22, 0.32, 12), roof);
      for (const m of [wheel, hub]) { m.rotation.z = Math.PI / 2; m.position.set(side * (w / 2 - 0.12), y, 0.48); g.add(m); }
    }
    // Roof equipment, with the line number readable from above.
    g.add(box(w * 0.55, l * 0.16, 0.28, 0, -l * 0.3, h + 0.12, pale), box(w * 0.55, l * 0.12, 0.24, 0, l * 0.33, h + 0.1, pale));
    if (first || s.cars > 3 && i === Math.floor(s.cars / 2)) { const p = sign(v.line, Math.min(w * 0.86, 3), Math.min(w * 0.43, 1.5)); p.position.set(0, 0, h + 0.03); g.add(p); }
    if (first) {
      for (const side of [-1, 1]) g.add(box(0.36, 0.1, 0.2, side * (w / 2 - s.nose * 0.75 - 0.3), l / 2 + 0.02, 0.98, lamp));
    }
    if (last) {
      for (const side of [-1, 1]) g.add(box(0.3, 0.1, 0.2, side * (w / 2 - r * 0.75 - 0.25), -l / 2 - 0.02, 1.05, red));
      const back = sign(v.line, 1.1, 0.55); back.rotation.x = Math.PI / 2; back.position.set(0, -l / 2 - 0.03, h * 0.88 - 0.22); g.add(back);
    }
    if (!last) g.add(box(w * 0.72, s.gap + 0.5, h * 0.72, 0, -l / 2 - s.gap / 2, h * 0.5, dark));
    merge(T, g);
    root.add(g);
    cars.push({ group: g, head: i * (l + s.gap), l, gap: s.gap });
  }
  return { root, cars };
}

// ---- The view
let now = null; // the open view, if any

/** Position `d` metres along the route; continues straight on past either end. */
function along(r, d) {
  const total = r.cum.at(-1), over = d < 0 ? d : d > total ? d - total : 0, p = pointAt(r.line, r.cum, Math.max(0, Math.min(total, d)));
  if (!over) return p;
  return { ...p, lat: p.lat + (Math.cos(p.heading * RAD) * over) / EARTH / RAD, lon: p.lon + (Math.sin(p.heading * RAD) * over) / (EARTH * Math.cos(p.lat * RAD)) / RAD };
}

/** Takes a fresh position report. Between reports the model rolls on at the reported speed, but never past the next stop. */
function report(o, v, next) {
  o.home ||= o.route;
  if (next != null) o.limit = next;
  const key = `${v.ts}|${v.lat}|${v.lon}`;
  if (key === o.key) return;
  o.settled = false;
  o.key = key;
  const t = Date.now() / 1000, timetable = v.estimated === 'timetable';
  // After a diversion it goes back to its own route as soon as it is there again.
  const place = [v.lat, v.lon], hit = o.loose || o.at == null ? locate(o.home.line, o.home.cum, place, o.from) : relocate(o.home.line, o.home.cum, place, o.at);
  if (!(hit.off < 250)) {
    // Off its published route (a diversion): show it where it says it is, on a short straight line of its own.
    const a = (v.heading ?? 0) * RAD, step = (m) => [v.lat + (Math.cos(a) * m) / EARTH / RAD, v.lon + (Math.sin(a) * m) / (EARTH * Math.cos(v.lat * RAD)) / RAD];
    o.route = { line: [step(-400), step(400)] }; o.route.cum = cumulative(o.route.line); o.loose = true;
    o.at = o.target = 400; o.speed = 0; o.ts = t; o.limit = null;
    return;
  }
  const sent = timetable ? t + o.every : v.ts || t;
  o.speed = v.atStop && !(v.speed > 10) ? 0 : timetable ? (o.target != null && sent > o.ts ? Math.max(0, Math.min(25, (hit.at - o.target) / (sent - o.ts))) : 0) : (v.speed ?? v.calcSpeed ?? 0) / 3.6;
  o.target = hit.at; o.ts = sent;
  if (o.loose) { o.at = null; o.route = o.home; o.loose = false; }
  o.at ??= hit.at;
  // Only a second report in a row from far behind is believed, and then it is put there at once.
  o.behind = o.at - hit.at > 300 ? (o.behind || 0) + 1 : 0;
}

function step(o, dt) {
  // The older the report, the less its speed is worth: it carries the model on for 20 seconds' worth of road at the most.
  const since = Date.now() / 1000 - o.ts;
  let goal = o.target + o.speed * (since < 0 ? Math.max(-o.every, since) : 20 * (1 - Math.exp(-since / 20)));
  if (o.limit != null && o.target <= o.limit) goal = Math.min(goal, o.limit);
  const gap = goal - o.at;
  if (gap > 1500 || o.behind > 1) { o.at = goal; o.behind = 0; }
  // Having gone too far is waited out; it never rolls backwards.
  else if (gap > 0) o.at += gap * (1 - Math.exp(-dt / 1.4));
}

const local = (at, p) => [(p.lon - at.lon) * RAD * EARTH * Math.cos(at.lat * RAD), (p.lat - at.lat) * RAD * EARTH];

/** The shorter way from one direction to another, in radians. */
const between = (a, b) => { const d = (b - a) % (2 * Math.PI); return d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d; };

/**
 * Where each car stands, in metres from the front of the vehicle, and which way it points. Every car hangs on the
 * end of the one before it and aims at the track behind; like a real coupling, it can only bend so far.
 * With the angles of the frame before (`was`) it turns towards the new ones by the share `ease`, never at once.
 */
export function carLine(route, at, cars, k, was, ease = 1) {
  const head = along(route, at), out = [];
  let front = [0, 0], d = at, before = null;
  for (const car of cars) {
    const length = car.l * k;
    // The first point of the track that lies a whole car length behind.
    let back = d - length, rear = local(head, along(route, back));
    for (let i = 0; i < 40 && Math.hypot(front[0] - rear[0], front[1] - rear[1]) < length * 0.98; i++) rear = local(head, along(route, (back -= length * 0.05)));
    let angle = Math.atan2(front[0] - rear[0], front[1] - rear[1]);
    if (was) angle = was[out.length] + between(was[out.length], angle) * ease;
    if (before != null) angle = before + Math.max(-0.8, Math.min(0.8, between(before, angle)));
    const [sx, sy] = [Math.sin(angle), Math.cos(angle)];
    out.push({ car, angle, x: front[0] - (sx * length) / 2, y: front[1] - (sy * length) / 2 });
    const joint = car.gap * k;
    front = [front[0] - sx * (length + joint), front[1] - sy * (length + joint)];
    d = back - joint; before = angle;
  }
  return out;
}

function placeCars(o, dt) {
  const zoom = o.map.getZoom(), k = Math.max(1.2, Math.min(25, o.size * 2 ** (17.8 - zoom)));
  // At the first stop the whole vehicle stands on its route, with its tail at the start of it.
  const last = o.model.cars.at(-1), lead = Math.max(o.at, Math.min(o.route.cum.at(-1), (last.head + last.l) * k)), head = along(o.route, lead);
  o.anchor = head; o.scale = k; o.lead = lead;
  const line = carLine(o.route, lead, o.model.cars, k, o.angles, 1 - Math.exp(-dt / 0.35));
  o.turning = !!o.angles && line.some((c, i) => Math.abs(c.angle - o.angles[i]) > 1e-3);
  o.angles = line.map((c) => c.angle);
  // From the last stop of one trip it rolls over to the first stop of the next.
  let shift = [0, 0];
  if (o.cross) {
    const left = 1 - Math.min(1, (performance.now() - o.cross.t) / 5000), s = left * left * (3 - 2 * left), [x, y] = local(head, o.cross.from);
    if (left > 0) { shift = [x * s, y * s]; o.turning = true; } else o.cross = null;
  }
  for (const c of line) {
    c.car.group.position.set(c.x + shift[0], c.y + shift[1], 0);
    c.car.group.rotation.z = -c.angle;
    c.car.group.scale.setScalar(k);
  }
  const [x, y] = local(along(o.route, lead - 45), along(o.route, lead + 70));
  return (Math.atan2(x, y) / RAD + 360) % 360;
}

function loop(o) {
  if (now !== o) return;
  requestAnimationFrame(() => loop(o));
  const t = performance.now(), dt = Math.min(0.25, (t - o.last) / 1000);
  o.last = t;
  const before = o.at;
  step(o, dt);
  const heading = placeCars(o, dt);
  const turn = ((heading - o.bearing + 540) % 360) - 180;
  o.bearing = (o.bearing + turn * (1 - Math.exp(-dt / 0.9)) + 360) % 360;
  const still = Math.abs(o.at - before) < 1e-3 && Math.abs(turn) < 0.02 && !o.turning && o.settled;
  o.settled = o.follow && !o.held;
  if (o.settled && !still) {
    const p = along(o.route, o.lead - o.model.cars.at(-1).head * o.scale * 0.35);
    o.map.jumpTo({ center: [p.lon, p.lat], ...(o.chase ? { bearing: o.bearing + 24 } : {}), padding: o.pad });
  }
  // A vehicle waiting at a stop needs no new pictures.
  if (o.at !== before || o.turning) o.map.triggerRepaint();
}

function vehicleLayer(T, o) {
  let renderer, scene, camera;
  return {
    id: 'vehicle', type: 'custom', renderingMode: '3d',
    onAdd(map, gl) {
      camera = new T.Camera(); scene = o.scene = new T.Scene();
      const sun = new T.DirectionalLight('#fff', 2.1); sun.position.set(-60, -40, 90);
      scene.add(new T.HemisphereLight('#fff', '#8793a8', 2), sun, o.model.root);
      renderer = new T.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
    },
    render(gl, args) {
      if (!o.anchor) return;
      const m = maplibregl.MercatorCoordinate.fromLngLat([o.anchor.lon, o.anchor.lat], 0), s = m.meterInMercatorCoordinateUnits();
      const place = new T.Matrix4().makeTranslation(m.x, m.y, 0).scale(new T.Vector3(s, -s, s));
      camera.projectionMatrix = new T.Matrix4().fromArray(args.defaultProjectionData.mainMatrix).multiply(place);
      renderer.resetState();
      gl.clear(gl.DEPTH_BUFFER_BIT); // The vehicle stays visible even behind a house.
      renderer.render(scene, camera);
      renderer.resetState();
    },
    onRemove() { scene.traverse((x) => { x.geometry?.dispose(); x.material?.map?.dispose(); x.material?.dispose?.(); }); renderer.dispose(); },
  };
}

const lineData = (line) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line.map(([a, b]) => [b, a]) } });
const stopData = (stops) => ({ type: 'FeatureCollection', features: stops.filter((s) => s.lat).map((s) => ({ type: 'Feature', properties: { name: s.name + (s.platform ? ` (${s.platform}.)` : '') }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) });

/** The map's sources, which OpenStreetMap asks to have on the map itself: a small button that opens them on demand. */
export const credits = (html) => ({
  getDefaultPosition: () => 'bottom-left',
  onAdd() {
    const box = this.box = document.createElement('details');
    box.className = 'maplibregl-ctrl credits';
    box.innerHTML = `<summary aria-label="A térkép forrásai" title="A térkép forrásai"><b>i</b></summary><span>${html}</span>`;
    return box;
  },
  onRemove() { this.box.remove(); },
});

/** The sheet over the map has changed its height. */
export const remeasure = () => now?.measure?.();

/** Opens the view inside `box`. `onFollow(false)` tells the page that the person has moved the map away from the vehicle. */
export async function open(box, { vehicle, color, ink, line, stops, from, next, every, padding, onFollow }) {
  close();
  const o = { id: vehicle.id, every, padding, follow: true, chase: true, held: false, from: from || 0, last: performance.now(), route: { line, cum: cumulative(line) } };
  now = o;
  const T = await load();
  await document.fonts.ready;
  if (now !== o) return;
  report(o, vehicle, next);
  o.model = buildVehicle(T, vehicle, color, ink);
  o.look = color + vehicle.line; o.rails = /train|hev|metro|tram/.test(vehicle.mode);
  const at = along(o.route, o.at);
  o.bearing = at.heading;
  // A long train gets a wider view, a bus a closer one.
  const last = o.model.cars.at(-1), length = last.head + last.l;
  o.size = length < 40 ? 1.9 : length < 70 ? 1.1 : 0.7;
  o.zoom = length < 40 ? 17.9 : length < 70 ? 17.6 : 17.1;
  const map = (o.map = new maplibregl.Map({ container: box, style: STYLE, center: [at.lon, at.lat], zoom: o.zoom, pitch: 64, bearing: at.heading + 24, maxPitch: 75, minZoom: 10, attributionControl: false, canvasContextAttributes: { antialias: devicePixelRatio < 2 }, pixelRatio: Math.min(2, devicePixelRatio), fadeDuration: 0 }));
  map.addControl(credits('<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>'));
  // Measuring the page forces a layout, so it happens when sizes change and not in every frame.
  const measure = () => { o.pad = padding(); o.settled = false; };
  measure(); o.measure = measure; o.watch = new ResizeObserver(measure); o.watch.observe(box);
  map.on('style.load', () => {
    // Shop and sight names would only distract here.
    for (const l of map.getStyle().layers) if (/poi/i.test(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
    const labels = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    if (!map.getStyle().layers.some((l) => l.type === 'fill-extrusion') && map.getSource('openmaptiles')) {
      map.addLayer({ id: 'houses', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 14, paint: { 'fill-extrusion-color': '#dfe3ea', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0] } }, labels);
    }
    for (const l of map.getStyle().layers) if (l.type === 'fill-extrusion') map.setPaintProperty(l.id, 'fill-extrusion-opacity', 0.72);
    const below = map.getStyle().layers.find((l) => l.type === 'fill-extrusion')?.id;
    map.addSource('route', { type: 'geojson', data: lineData(line) });
    map.addSource('stops', { type: 'geojson', data: stopData(stops) });
    const width = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 18, b], round = { 'line-cap': 'round', 'line-join': 'round' };
    map.addLayer({ id: 'route-edge', type: 'line', source: 'route', layout: round, paint: { 'line-color': '#fff', 'line-width': width(6, 20) } }, below);
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: round, paint: { 'line-color': color, 'line-width': width(3.5, 13), 'line-opacity': 0.9 } }, below);
    map.addLayer({ id: 'stops', type: 'circle', source: 'stops', paint: { 'circle-radius': width(3, 9), 'circle-color': '#fff', 'circle-stroke-color': '#0b1a33', 'circle-stroke-width': width(1.5, 3.5), 'circle-pitch-alignment': 'map' } }, below);
    map.addLayer({ id: 'stop-names', type: 'symbol', source: 'stops', minzoom: 12, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-anchor': 'bottom', 'text-offset': [0, -1] }, paint: { 'text-color': '#0b1a33', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    map.addLayer(vehicleLayer(T, o));
    o.last = performance.now();
    loop(o);
  });
  // Dragging lets go of the vehicle; zooming and turning keep it in the middle.
  // Re-centring would cancel a gesture, so it pauses while a finger or button is down, and briefly after the wheel.
  const surface = map.getCanvasContainer(), hold = () => { clearTimeout(o.release); o.held = true; }, free = (ms) => { clearTimeout(o.release); o.release = setTimeout(() => { o.held = false; }, ms); };
  surface.addEventListener('pointerdown', hold);
  for (const kind of ['pointerup', 'pointercancel', 'pointerleave']) surface.addEventListener(kind, () => free(60));
  surface.addEventListener('wheel', () => { hold(); free(250); }, { passive: true });
  map.on('dragstart', (e) => { if (e.originalEvent) { o.follow = false; onFollow(false); } });
  map.on('rotatestart', (e) => { if (e.originalEvent) o.chase = false; });
  await new Promise((ok, fail) => { map.once('load', ok); map.once('error', (e) => { if (!map.isStyleLoaded() && !map.getSource('route')) fail(e.error); }); });
}

export const update = (vehicle, next) => { if (now?.model && vehicle?.id === now.id) report(now, vehicle, next); };
/** The vehicle has started its next trip, usually back the other way: the view stays with it on the new route. */
export async function reroute({ vehicle, color, ink, line, stops, from, next }) {
  const o = now;
  if (!o?.model || vehicle.id !== o.id) return;
  const old = o.anchor;
  o.home = o.route = { line, cum: cumulative(line) };
  Object.assign(o, { from: from || 0, at: null, target: null, loose: false, limit: null, key: null });
  report(o, vehicle, next);
  if (old && !o.loose) {
    // Back along the same street it simply carries on from where it is drawn; otherwise it rolls across to the new start.
    const spot = locate(o.route.line, o.route.cum, [old.lat, old.lon], 0);
    if (spot.off < 40 && Math.abs(spot.at - o.at) < 400) o.at = spot.at;
    else if (Math.hypot(...local(old, along(o.route, o.at))) < 400) o.cross = { from: old, t: performance.now() };
  }
  // Rail vehicles change ends; a road vehicle turns round, which placeCars does by easing its angles.
  if (o.rails) o.angles = null;
  if (o.scene && (o.look !== color + vehicle.line)) {
    const T = await load(), fresh = buildVehicle(T, vehicle, color, ink);
    if (now !== o) return;
    o.scene.remove(o.model.root); o.scene.add(fresh.root);
    o.model = fresh; o.look = color + vehicle.line;
  }
  o.map.getSource('route')?.setData(lineData(line));
  o.map.getSource('stops')?.setData(stopData(stops));
  if (o.map.getLayer('route')) o.map.setPaintProperty('route', 'line-color', color);
}
export function follow() { if (now) { now.follow = now.chase = true; now.settled = false; now.map.easeTo({ pitch: 64, zoom: now.zoom, duration: 0 }); } }
export function close() { const o = now; now = null; o?.watch?.disconnect(); o?.map?.remove(); }
