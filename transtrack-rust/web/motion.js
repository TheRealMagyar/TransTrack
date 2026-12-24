// How a vehicle in focus moves along its route. Reports come every 10 to 60 seconds and are already old when they
// arrive, so what is drawn is a drive of its own: an even speed between stops, steered gently towards the reports.
import { locate, relocate } from './geo.js';

// Usual and highest speed of each kind between two stops, in metres a second.
const PACE = { train: [20, 45], hev: [12, 23], metro: [13, 25], tram: [7, 15], trolley: [7, 15], bus: [8, 20], coach: [14, 29], ferry: [4, 8] };

/**
 * Two ways to drive. `tau`: seconds over which a difference from the real place is made up; `low` and `high`: how far
 * the speed may leave the usual one for that; `slack`: how many seconds' road it may be ahead before it slows right
 * down; `dwell`: how long it stops at every stop, also when the real vehicle has already left.
 */
export const EVEN = { tau: 40, low: 0.6, high: 1.45, slack: 30, dwell: 5 };
export const EXACT = { tau: 14, low: 0.35, high: 1.9, slack: 12, dwell: 0 };

/** Takes a position report for the drive `m` on `m.track` ({ line, cum, halts }). Returns false when it is off its route. */
export function hear(m, v, every) {
  const { line, cum, halts = [] } = m.track, t = Date.now() / 1000, timetable = v.estimated === 'timetable', place = [v.lat, v.lon];
  const key = `${v.ts}|${v.lat}|${v.lon}`;
  if (key === m.key) return m.on;
  m.key = key;
  const first = m.target == null, hit = first ? locate(line, cum, place, m.from || 0) : relocate(line, cum, place, m.target);
  m.on = hit.off < 200;
  if (!m.on) { m.target = m.at = null; return false; }
  // Only a second report in a row from far behind is believed, and then the vehicle is put there at once.
  if (!first && m.target - hit.at > 250 && !m.back) { m.back = true; return true; }
  const again = m.back && m.target - hit.at > 250;
  m.back = false;
  const sent = timetable ? t + every : v.ts || t, gone = first ? 0 : sent - m.ts, [usual] = PACE[v.mode] ?? PACE.bus;
  // The average over the last minute or two, waits included.
  m.flow ??= usual * 0.8;
  if (gone > 0 && !again) m.flow += (Math.max(0, hit.at - m.target) / gone - m.flow) * (1 - Math.exp(-gone / 75));
  m.moving = timetable || (v.speed != null ? v.speed > 3 : !v.atStop);
  m.speed = !m.moving ? 0 : timetable ? m.flow : (v.speed ?? v.calcSpeed ?? 0) / 3.6;
  m.target = first || again || hit.at > m.target || m.target - hit.at > 30 ? hit.at : m.target;
  m.ts = sent; m.mode = v.mode;
  if (m.at == null || again) {
    m.at = hit.at; m.vel = m.moving ? m.flow : 0;
    m.halt = halts.findIndex((d) => d > m.at - (m.moving ? -5 : 40));
    m.waited = 0;
  }
  return true;
}

/** Moves the drive on by `dt` seconds. */
export function drive(m, dt, how) {
  if (m.target == null) return;
  const { cum, halts = [] } = m.track, [usual, top] = PACE[m.mode] ?? PACE.bus, since = Date.now() / 1000 - m.ts;
  // Where it probably is by now. The older the report, the less its speed is worth.
  let real = Math.min(cum.at(-1), m.target + m.speed * (since < 0 ? Math.max(-60, since) : 20 * (1 - Math.exp(-since / 20))));
  const following = halts.find((d) => d > m.target + 5);
  if (following != null) real = Math.min(real, following);
  const gap = real - m.at, cruise = Math.max(usual * 0.5, Math.min(top, m.flow * 1.2));
  if (gap > top * 70) { m.at = real; m.vel = cruise; m.halt = halts.findIndex((d) => d > m.at + 5); m.waited = 0; return; }

  let want = Math.max(cruise * how.low, Math.min(cruise * how.high, top, cruise + gap / how.tau));
  // Too far ahead of the real one, it eases off; mostly it reaches the next stop first and waits there.
  const ahead = -gap / (cruise * how.slack);
  if (ahead > 1) want *= Math.max(0, 2 - ahead);
  const stop = m.halt >= 0 ? halts[m.halt] : null, left = stop == null ? Infinity : stop - m.at;
  const passed = m.target > stop + 10;
  // Far behind, or with no waiting at stops it has left, it drives on through.
  if (stop != null && !(passed && (!how.dwell || gap > cruise * 45))) {
    want = Math.min(want, Math.sqrt(1.6 * Math.max(0, left - 0.2)));
    if (left < 1) {
      want = 0;
      m.waited += dt;
      if (passed && m.waited >= how.dwell && m.halt < halts.length - 1) next();
    }
  } else if (left < 0) next();
  function next() { const from = halts[m.halt]; m.halt = halts.findIndex((d) => d > from + 5); m.waited = 0; }
  m.vel += Math.max(-1.6 * dt, Math.min(0.9 * dt, want - m.vel));
  m.vel = Math.max(0, m.vel);
  if (left > 0) m.at = Math.min(cum.at(-1), m.at + Math.min(m.vel * dt, stop != null && !passed ? left : Infinity));
  else m.at = Math.min(cum.at(-1), m.at + m.vel * dt);
}
