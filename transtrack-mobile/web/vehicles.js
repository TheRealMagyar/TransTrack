// Draws every vehicle on the graphics card. Positions, glides and label sizes are worked out in the shader,
// so a frame costs one draw call however many vehicles there are; the buffer is rebuilt only when data changes.
import { locate, relocate } from './geo.js';

const FLOATS = 16, FONT = '700 12px "Red Hat Text", system-ui, sans-serif', WIDE = 2048, TALL = 4096;
const CHOSEN = 1, LATE = 2, ESTIMATED = 4, DARK_INK = 8;

export const mercator = (lat, lon) => [lon / 360 + 0.5, 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)];
// Coordinates are kept relative to a point in the country: 32-bit floats are then exact to centimetres.
const HOME = [47.2, 19.5], [HX, HY] = mercator(...HOME);

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 path; layout(location=1) in vec4 motion; layout(location=2) in vec4 label; layout(location=3) in vec4 look;
uniform vec2 origin, size; uniform float scale, zoom, now;
out vec2 p; out vec2 uv; flat out vec4 shape; flat out vec3 color; flat out vec2 aim; flat out int flags; flat out float textHalf;
void main() {
  flags = int(look.y);
  float s = clamp((now - motion.x) / motion.y, 0., 1.);
  float k = s * (look.z + s * (3. - 2. * look.z - look.w + s * (look.z + look.w - 2.)));
  vec2 at = origin + mix(path.xy, path.zw, k) * scale;
  bool named = zoom >= motion.w;
  float r = named ? 10. : mix(3.5, 5.5, smoothstep(9., 11., zoom)), w = named ? label.x : r;
  bool arrow = zoom >= 11. && motion.z < 9.;
  shape = vec4(w, r, named ? 7. : r, named ? 1. : 0.);
  aim = arrow ? vec2(sin(motion.z), -cos(motion.z)) : vec2(0.);
  int c = int(look.x);
  color = vec3(c >> 16, (c >> 8) & 255, c & 255) / 255.;
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  p = corner * (vec2(w, r) + (arrow ? 9. : 7.));
  uv = (label.yz + vec2(label.w * .5, 8.) + p) / vec2(${(WIDE / 2).toFixed(1)}, ${(TALL / 2).toFixed(1)});
  textHalf = label.w * .5;
  gl_Position = vec4((at + p) / size * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 p; in vec2 uv; flat in vec4 shape; flat in vec3 color; flat in vec2 aim; flat in int flags; flat in float textHalf;
uniform sampler2D atlas; uniform float dpr;
out vec4 result;
float box(vec2 q, vec2 b, float r) { vec2 d = abs(q) - b + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
float cover(float d) { return clamp(.5 - d * dpr, 0., 1.); }
void over(vec3 c, float a) { result = vec4(c * a, a) + result * (1. - a); }
void main() {
  bool named = shape.w > 0., chosen = (flags & ${CHOSEN}) != 0, late = (flags & ${LATE}) != 0;
  float d = box(p, shape.xy, shape.z), line = chosen ? 3.5 : late ? 2.5 : 1.5;
  result = vec4(0.);
  if (named) over(vec3(.03, .08, .18), .32 * (1. - smoothstep(-3., 5., box(p - vec2(0., 1.), shape.xy, shape.z))));
  if (aim != vec2(0.)) {
    vec2 a = abs(aim), reach = shape.xy / max(a, vec2(.01));
    vec2 q = p - aim * (min(reach.x, reach.y) + 6.);
    float along = -dot(q, aim), across = abs(dot(q, vec2(-aim.y, aim.x)));
    over(color, cover(max(max(across * .95 - along * .32, along - 10.8), -along)));
  }
  over(color, cover(d) * ((flags & ${ESTIMATED}) != 0 ? .75 : 1.));
  if (named) over((flags & ${DARK_INK}) != 0 ? vec3(.08, .13, .17) : vec3(1.), cover(d) * texture(atlas, uv).r * step(abs(p.y), 7.5) * step(abs(p.x), textHalf));
  over(chosen ? vec3(.04, .1, .2) : late ? vec3(.88, .145, .106) : vec3(1.), cover(abs(d) - line * .5));
}`;

/** Text labels, each drawn once and then reused from a texture. */
class Atlas {
  constructor() {
    this.known = new Map(); this.fresh = []; this.x = this.y = 0; this.row = 18;
    // Sizes are in atlas units of half a texel, so text stays sharp on dense screens.
    const c = document.createElement('canvas'); c.width = WIDE; c.height = TALL;
    this.g = c.getContext('2d', { alpha: false, willReadFrequently: true });
    this.g.scale(2, 2); this.g.fillStyle = '#fff'; this.g.font = FONT; this.g.textBaseline = 'middle';
  }
  get(text) {
    let e = this.known.get(text);
    if (e) return e;
    const w = Math.ceil(this.g.measureText(text).width) + 2;
    if (this.x + w > WIDE / 2) { this.x = 0; this.y += this.row; }
    if (this.y + this.row > TALL / 2) return null;
    this.g.fillText(text, this.x + 1, this.y + 8.5);
    e = { x: this.x, y: this.y, w };
    this.x += w + 1;
    this.known.set(text, e); this.fresh.push(e);
    return e;
  }
}

export class VehicleLayer {
  id = 'vehicles'; type = 'custom'; renderingMode = '2d';
  list = []; count = 0; data = new Float32Array(0); dirty = true; paused = false;

  onAdd(map, gl) {
    this.map = map; this.gl = gl; this.atlas ||= new Atlas();
    const part = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    const prog = (this.program = gl.createProgram());
    gl.attachShader(prog, part(gl.VERTEX_SHADER, VERTEX)); gl.attachShader(prog, part(gl.FRAGMENT_SHADER, FRAGMENT)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(prog) + gl.getAttachedShaders(prog).map((s) => gl.getShaderInfoLog(s)).join('\n'));
    this.at = Object.fromEntries(['origin', 'size', 'scale', 'zoom', 'now', 'atlas', 'dpr'].map((n) => [n, gl.getUniformLocation(prog, n)]));
    this.vao = gl.createVertexArray(); this.buffer = gl.createBuffer(); this.texture = gl.createTexture();
    gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    [4, 4, 4, 4].forEach((n, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, FLOATS * 4, i * 16); gl.vertexAttribDivisor(i, 1); });
    gl.bindVertexArray(null);
    this.capacity = 0; this.whole = true; this.dirty = true;
  }

  /** `list` in drawing order; each vehicle carries what headFor() sets, and `look` { color, text, dark, from }. */
  set(list, chosen, again = false) {
    if (this.data.length < list.length * FLOATS) this.data = new Float32Array(Math.ceil(list.length * 1.3) * FLOATS);
    this.list = list; this.count = list.length;
    const d = this.data;
    let i = 0;
    for (const v of list) {
      const { look } = v;
      let t = this.atlas.get(look.text);
      // Full of labels from earlier hours: start a clean one. If even that is not enough, the last few go without text.
      if (!t && !again) { this.resetLabels(); return this.set(list, chosen, true); }
      t ||= { x: 0, y: 0, w: 0 };
      v.half = Math.max(10, (t.w + 10) / 2);
      d[i] = v.fromX - HX; d[i + 1] = v.fromY - HY; d[i + 2] = v.mx - HX; d[i + 3] = v.my - HY;
      d[i + 4] = v.t0; d[i + 5] = v.span; d[i + 6] = v.heading == null ? 9 : (v.heading * Math.PI) / 180; d[i + 7] = look.from;
      d[i + 8] = v.half; d[i + 9] = t.x; d[i + 10] = t.y; d[i + 11] = t.w;
      d[i + 12] = look.color;
      d[i + 13] = (v.id === chosen ? CHOSEN : 0) | (v.delay >= 300 ? LATE : 0) | (v.estimated ? ESTIMATED : 0) | (look.dark ? DARK_INK : 0);
      d[i + 14] = v.pull; d[i + 15] = v.ease;
      i += FLOATS;
    }
    this.dirty = true;
    this.map?.triggerRepaint();
  }

  /** Forget the drawn labels, for example once the web font has arrived. */
  resetLabels() { this.atlas = new Atlas(); this.whole = true; }

  upload(gl) {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const { g, fresh } = this.atlas;
    if (this.whole) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, g.canvas);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    } else for (const e of fresh) gl.texSubImage2D(gl.TEXTURE_2D, 0, e.x * 2, e.y * 2, gl.RED, gl.UNSIGNED_BYTE, g.getImageData(e.x * 2, e.y * 2, e.w * 2, 36));
    fresh.length = 0; this.whole = false;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  view() {
    const { x, y } = this.map.project([HOME[1], HOME[0]]), box = this.map.getContainer();
    return { x, y, scale: 512 * 2 ** this.map.getZoom(), zoom: this.map.getZoom() + 1, w: box.clientWidth, h: box.clientHeight };
  }

  render(gl) {
    if (this.paused || !this.count) return;
    const { x, y, scale, zoom, w, h } = this.view(), t = performance.now() / 1000;
    gl.useProgram(this.program); gl.bindVertexArray(this.vao);
    if (this.whole || this.atlas.fresh.length) this.upload(gl);
    else { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texture); }
    if (this.dirty) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      if (this.capacity < this.data.length) { gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW); this.capacity = this.data.length; }
      else gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.count * FLOATS);
      this.dirty = false;
    }
    gl.uniform2f(this.at.origin, x, y); gl.uniform2f(this.at.size, w, h); gl.uniform1f(this.at.scale, scale);
    gl.uniform1f(this.at.zoom, zoom); gl.uniform1f(this.at.now, t); gl.uniform1i(this.at.atlas, 0); gl.uniform1f(this.at.dpr, gl.drawingBufferWidth / w);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.bindVertexArray(null);
    this.plan(t, x, y, scale, w, h);
  }

  /** Books the next frame only if something on screen is moving, and no sooner than it would move a visible amount. */
  plan(t, x, y, scale, w, h) {
    if (this.timer) return;
    const moving = this.list.some((v) => {
      if (t > v.t0 + v.span || v.fromX === v.mx && v.fromY === v.my) return false;
      const px = x + (v.mx - HX) * scale, py = y + (v.my - HY) * scale;
      return px > -99 && py > -99 && px < w + 99 && py < h + 99;
    });
    if (!moving) return;
    const metresPerPixel = 27.2e6 / scale, wait = Math.min(500, (metresPerPixel / 100) * 1000);
    if (wait < 16) this.map.triggerRepaint();
    else this.timer = setTimeout(() => { this.timer = 0; if (!this.paused) this.map.triggerRepaint(); }, wait);
  }

  pause(on) { this.paused = on; if (!on) this.map?.triggerRepaint(); }

  /** The vehicle nearest to a fingertip, or the topmost one when it is right on several. */
  hit(p) {
    const { x, y, scale, zoom } = this.view(), t = performance.now() / 1000;
    let best = null, near = 22;
    for (let i = this.count - 1; i >= 0; i--) {
      const v = this.list[i], [mx, my] = place(v, t), w = zoom >= v.look.from ? v.half : 5;
      const off = Math.hypot(Math.max(0, Math.abs(p.x - x - (mx - HX) * scale) - w), Math.max(0, Math.abs(p.y - y - (my - HY) * scale) - 10));
      if (off < near) { near = off; best = v; }
    }
    return best;
  }
}

/** Where a vehicle is drawn at a moment, the same way the shader works it out. */
export function place(v, t) {
  const s = Math.max(0, Math.min(1, (t - v.t0) / v.span)), k = s * (v.pull + s * (3 - 2 * v.pull - v.ease + s * (v.pull + v.ease - 2)));
  return [v.fromX + (v.mx - v.fromX) * k, v.fromY + (v.my - v.fromY) * k];
}

/** The speed it is drawn with at a moment, in map units a second. */
function pace(v, t) {
  const s = (t - v.t0) / v.span;
  if (!(s < 1)) return 0;
  return (Math.hypot(v.mx - v.fromX, v.my - v.fromY) / v.span) * (v.pull + s * (2 * (3 - 2 * v.pull - v.ease) + 3 * s * (v.pull + v.ease - 2)));
}

// How much longer a glide lasts than the gap between reports, and the fastest each kind is drawn, in metres a second, unless it reports more itself.
const STRETCH = 1.6, TOP = { train: 40, hev: 22, tram: 14, trolley: 14, bus: 18, coach: 28, ferry: 8, metro: 25 };

/**
 * Sends a vehicle on its way to a newly reported place. Trains report about once a minute and buses every
 * 10 to 30 seconds. The glide starts with the speed it is being drawn with (`pull`) and would come to a gentle
 * stop at the reported place; while the vehicle keeps moving, the next report arrives before that and carries it on.
 */
export function headFor(v, next, t, every) {
  const [mx, my] = mercator(next.lat, next.lon), fresh = v.mx === undefined;
  const timetable = (next.estimated ?? v.estimated) === 'timetable';
  if (!fresh && mx === v.mx && my === v.my) return;
  const metres = 4.0075e7 * Math.cos((next.lat * Math.PI) / 180), moved = fresh ? 0 : Math.hypot(mx - v.mx, my - v.my) * metres;
  if (!fresh && !timetable && moved < 30 && next.heading != null) {
    // A small step against the direction of travel is the position wavering, not the vehicle reversing.
    const a = (next.heading * Math.PI) / 180;
    if ((mx - v.mx) * Math.sin(a) - (my - v.my) * Math.cos(a) < 0) return;
  }
  // Time since the last report from another place; reports repeating a place say nothing about the pace.
  const gap = Math.max(every, next.ts && v.left ? next.ts - v.left : every);
  if (next.ts) v.left = next.ts;
  const speed = fresh ? 0 : pace(v, t), top = Math.max(TOP[next.mode ?? v.mode] ?? 25, ((next.speed ?? 0) / 3.6) * 1.2);
  let [x, y] = fresh ? [mx, my] : place(v, t);
  const way = Math.hypot(mx - x, my - y);
  // In the middle of a glide the pace is up to one and a half times its average.
  const span = timetable ? every + 0.5 : Math.max(STRETCH * Math.min(gap, 70), (1.5 * way * metres) / top);
  // After a long silence, or a step no vehicle could make, it appears at the new place instead of flying there.
  const jump = fresh || gap > 240 || span > 150 || (timetable && moved > 1000);
  if (jump) [x, y] = [mx, my];
  v.fromX = x; v.fromY = y; v.mx = mx; v.my = my; v.t0 = t; v.span = span;
  v.pull = timetable ? 1 : jump || !way ? 0 : Math.min(3, (speed * span) / way);
  v.ease = timetable ? 1 : 0;
}

/**
 * Metres along its own route at which a vehicle is drawn, or null while it reports from somewhere else.
 * Follows the same timing as headFor(), but along the bends of the line instead of straight across them.
 */
export function onRail(r, v, t) {
  const at = (time) => {
    const s = Math.max(0, Math.min(1, (time - r.t0) / r.span));
    return r.a + (r.b - r.a) * s * (r.pull + s * (3 - 2 * r.pull - r.ease + s * (r.pull + r.ease - 2)));
  };
  if (r.seen === v.t0) return r.off ? null : at(t);
  const first = r.seen === undefined || r.off, now = first ? null : at(t), speed = first ? 0 : Math.max(0, (now - at(t - 0.05)) / 0.05);
  r.seen = v.t0;
  // Only the stretch ahead is searched, so that loops and shared streets do not confuse it.
  const hit = first ? locate(r.line, r.cum, [v.lat, v.lon], r.from) : relocate(r.line, r.cum, [v.lat, v.lon], now);
  r.off = !(hit.off < 150);
  if (r.off) return null;
  if (first) {
    // Joins where it is drawn at that moment, a little behind the latest report.
    const [x, y] = place(v, t), back = Math.hypot(v.mx - x, v.my - y) * 4.0075e7 * Math.cos((v.lat * Math.PI) / 180);
    r.a = Math.max(0, hit.at - back);
  } else r.a = now;
  // A report from behind is waited out instead of rolling backwards; only a second one in a row from far behind is believed.
  r.behind = r.a - hit.at < 250 ? 0 : (r.behind || 0) + 1;
  if (hit.at < r.a) { if (r.behind < 2) hit.at = r.a; else { r.a = hit.at; r.behind = 0; } }
  const way = hit.at - r.a, top = (Math.max(TOP[v.mode] ?? 25, ((v.speed ?? 0) / 3.6) * 1.2)) / 1.5;
  r.b = hit.at; r.t0 = t; r.span = Math.max(v.span - (first ? t - v.t0 : 0), way / top, 1);
  if (r.span > 150) r.a = r.b;
  r.pull = v.estimated === 'timetable' ? 1 : way > 0 ? Math.min(3, (speed * r.span) / way) : 0;
  r.ease = v.ease;
  return r.a;
}
