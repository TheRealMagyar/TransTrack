// Distance maths, shared by the server and the page.
const RAD = Math.PI / 180;

/** Metres between two [lat, lon] points. Flat-earth is accurate enough at the size of Hungary. */
export function metres(a, b) {
  const x = (b[1] - a[1]) * RAD * Math.cos(((a[0] + b[0]) / 2) * RAD), y = (b[0] - a[0]) * RAD;
  return Math.hypot(x, y) * 6371000;
}

/**
 * A route a vehicle could really drive. Published lines often dart sideways to the stop sign and back, or turn
 * on the spot; such spurs of a few metres are cut off and sharp corners become short bends.
 */
export function tidy(raw) {
  const line = raw.filter((p, i) => !i || metres(raw[i - 1], p) > 0.5);
  const cum = cumulative(line), cut = [];
  for (let i = 0; i < line.length; i++) {
    cut.push(line[i]);
    // The farthest point soon after this one that lies nearly back at the same place.
    let to = i;
    for (let k = i + 2; k < line.length - 1 && cum[k] - cum[i] <= 60; k++) if (metres(line[i], line[k]) < (cum[k] - cum[i]) * 0.35) to = k;
    if (to > i) i = metres(line[i], line[to]) < 1 ? to : to - 1;
  }
  const out = [cut[0]], mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  for (let i = 1; i < cut.length - 1; i++) {
    const [a, p, b] = [cut[i - 1], cut[i], cut[i + 1]], la = metres(a, p), lb = metres(p, b);
    if (la + lb - metres(a, b) < (la + lb) * 0.02) { out.push(p); continue; }
    const from = mix(p, a, Math.min(0.5, 14 / la)), to = mix(p, b, Math.min(0.5, 14 / lb));
    for (const k of [0, 0.25, 0.5, 0.75, 1]) out.push(mix(mix(from, p, k), mix(p, to, k), k));
  }
  if (cut.length > 1) out.push(cut.at(-1));
  return out;
}

/** Running distance in metres at every point of a line. */
export function cumulative(line) {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + metres(line[i - 1], line[i]));
  return out;
}

/** Where a point falls on a line: { at: metres from the start, off: metres from the line }. Looks only from `min` onwards. */
export function project(line, cum, p, min = 0) {
  let best = { at: min, off: Infinity };
  const kx = Math.cos(p[0] * RAD);
  for (let i = 1; i < line.length; i++) {
    if (cum[i] < min) continue;
    const [a, b] = [line[i - 1], line[i]];
    const dx = (b[1] - a[1]) * kx, dy = b[0] - a[0], len = dx * dx + dy * dy;
    const k = len ? Math.max(0, Math.min(1, ((p[1] - a[1]) * kx * dx + (p[0] - a[0]) * dy) / len)) : 0;
    const off = metres(p, [a[0] + dy * k, a[1] + (b[1] - a[1]) * k]);
    const at = cum[i - 1] + (cum[i] - cum[i - 1]) * k;
    if (off < best.off - 0.5 && at >= min) best = { at, off };
  }
  return best;
}

/**
 * Distances of the stops along the line, always in travel order. A route may use a street twice, so a stop
 * belongs to the first pass that comes about as close to it as any later one.
 */
export function stopDistances(line, cum, stops) {
  let min = 0;
  return stops.map((s) => {
    const p = [s.lat, s.lon], best = project(line, cum, p, min);
    if (best.off >= 500) return min;
    const kx = Math.cos(p[0] * RAD);
    let found = null;
    for (let i = 1; i < line.length && cum[i - 1] <= best.at; i++) {
      if (cum[i] < min) continue;
      const a = line[i - 1], b = line[i], dx = (b[1] - a[1]) * kx, dy = b[0] - a[0], len = dx * dx + dy * dy;
      const k = len ? Math.max(0, Math.min(1, ((p[1] - a[1]) * kx * dx + (p[0] - a[0]) * dy) / len)) : 0;
      const at = Math.max(min, cum[i - 1] + (cum[i] - cum[i - 1]) * k), off = metres(p, [a[0] + dy * k, a[1] + (b[1] - a[1]) * k]);
      if (off <= best.off + 20 && (!found || off < found.off)) found = { at, off };
      else if (found && at > found.at + 60) break;
    }
    min = (found || best).at;
    return min;
  });
}

/**
 * Finds a vehicle on its route. Looks ahead of `from` first; timetables often count a stop as passed a little
 * early, so a clearly closer place shortly before it wins, and the whole route is the last resort.
 */
export function locate(line, cum, p, from) {
  let hit = project(line, cum, p, from);
  for (const start of [from - 1500, 0]) {
    if (hit.off < (start ? 25 : 150)) break;
    const other = project(line, cum, p, Math.max(0, start));
    if (other.off < hit.off - 15) hit = other;
  }
  return hit;
}

/**
 * Finds a vehicle that was at `at` a moment ago. Where the route uses the same street twice, out and back, both
 * passes fit the position equally well; the one that takes the least travelling is meant, forwards rather than back.
 */
export function relocate(line, cum, p, at) {
  const min = Math.max(0, at - 400), best = project(line, cum, p, min);
  if (best.off >= 25) return locate(line, cum, p, min);
  const effort = (h) => (h.at < at ? 2 * (at - h.at) : h.at - at);
  let found = best, pass = null;
  for (let i = 1; i <= line.length; i++) {
    const hit = i < line.length && cum[i] >= min ? project([line[i - 1], line[i]], [cum[i - 1], cum[i]], p, min) : null;
    if (hit && hit.off <= best.off + 15) { if (!pass || hit.off < pass.off) pass = hit; }
    else if (pass) { if (effort(pass) < effort(found)) found = pass; pass = null; }
  }
  return found;
}

/** The point at a distance along the line, with the direction of travel in degrees. */
export function pointAt(line, cum, at) {
  let lo = 1, hi = line.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < at) lo = mid + 1; else hi = mid; }
  const a = line[lo - 1], b = line[lo], span = cum[lo] - cum[lo - 1];
  const k = span ? Math.max(0, Math.min(1, (at - cum[lo - 1]) / span)) : 0;
  const heading = (Math.atan2((b[1] - a[1]) * Math.cos(a[0] * RAD), b[0] - a[0]) / RAD + 360) % 360;
  return { lat: a[0] + (b[0] - a[0]) * k, lon: a[1] + (b[1] - a[1]) * k, heading: Math.round(heading) };
}

/** Seconds after which a position is old enough that the stop data is the better guide. */
export const OLD = 60;
/**
 * Whether the operator's stop data and the measured position tell different stories. `trip` has the route
 * (line, cum), its stops with their distances (dist) and roughly which stop is next by the clock (about).
 * Returns null, or { stop, kind, gap } with the gap in metres: 'at' = said to stand at a stop it is not at,
 * 'behind' = said to have left a stop it has not reached, 'ahead' = already past the stop said to be next.
 */
export function disagreement(v, { line, cum, stops, dist, about }) {
  // Stations are long, and a train's position may be measured at either end of it.
  const p = [v.lat, v.lon], near = /train|hev/.test(v.mode) ? 300 : 120;
  if (v.atStop) {
    const gaps = stops.filter((s) => s.lat && s.name === v.atStop).map((s) => metres(p, [s.lat, s.lon])), gap = Math.min(...gaps);
    return gaps.length && gap > near ? { stop: v.atStop, kind: 'at', gap } : null;
  }
  // The stop named as next; if the route calls there twice, the one closer to where the clock says it is.
  const next = stops.reduce((best, s, i) => (s.name === v.next && (best < 0 || Math.abs(i - about) < Math.abs(best - about)) ? i : best), -1);
  if (next < 1 || line.length < 2) return null;
  const hit = locate(line, cum, p, dist[next - 1]);
  if (hit.off > near) return null; // Off its route; the distance along it would mean nothing.
  const behind = dist[next - 1] - hit.at, ahead = hit.at - dist[next];
  // Also as the crow flies, so that a loop in the route cannot be mistaken for a contradiction.
  const far = (s) => metres(p, [s.lat, s.lon]) > near;
  if (behind > near && far(stops[next - 1])) return { stop: stops[next - 1].name, kind: 'behind', gap: behind };
  if (ahead > near && far(stops[next])) return { stop: stops[next].name, kind: 'ahead', gap: ahead };
  return null;
}
