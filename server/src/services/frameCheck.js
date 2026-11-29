// Is the painted frame of a FRAMED design a border the video pipeline can
// survive? (Review 2026-11-27.)
//
// Spectacular option 1 asks the painter for a thin, flat, matte-black border
// flush with all four edges of the picture. Roughly one framed still in four
// comes back with the frame painted as an OBJECT instead:
//   - a picture frame hanging on a wall — the wall, not the frame, touches
//     the picture's edges;
//   - a shadow box — the art is a small panel deep inside a wide black box;
//   - a lopsided moulding — one side several times thicker than the others.
// Every black-bar video since the 2026-10-27 edge fix (three of six framed
// renders, $16.22 each) started from a still like that: bars.js excuses the
// black it measured on the still, and that measurement means nothing when
// the black is a wall, a box or a moulding the video model is free to relight.
// Nothing looked at the frame before the motion spend. This does.
//
// The measurement is deliberately conservative — it flags only what it can
// see clearly, and stays silent on a dark scene whose frame melts into a
// black interior (the prompt asks for that inner shadow):
//   rim       how much of each outermost edge is actually black
//   boundary  the straight dark→bright line where the frame meets the scene,
//             when there is one (a dark interior has none → not judged)
//
// Pure analysis on a small grayscale buffer; one ffmpeg decode to get it.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import config from '../config/index.js';
import { probe } from './ffmpeg.js';

const execFileP = promisify(execFile);
const FFMPEG = () => config.ffmpeg.ffmpegPath;

export const EDGES = ['top', 'bottom', 'left', 'right'];

/** Analysis width. The spectacular's 3.62:1 becomes ~960x265: 1px ≈ 0.4% of the height. */
export const ANALYSIS_WIDTH = 960;
/** Luma (0-255) at or below which a pixel counts as frame black for the unbroken-run measure. */
export const BLACK_MAX = 44;
/**
 * Luma at or below which the RIM counts as frame rather than wall. Generous on
 * purpose: painters light the frame like an object, so a healthy frame's face
 * measures 10-65 (median, 40 real framed stills) — while a wall behind a
 * hung picture measured 93-232. Nothing real sits between.
 */
export const RIM_DARK_MAX = 90;
/** The rim band, as a fraction of the picture's HEIGHT (the frame is a uniform px width, so every edge uses the same band). */
export const RIM_FRAC = 0.012;
/** An edge whose rim is dark along less than this much of its length is not a frame edge. Pop-outs, drips and ribbons may cross the rest. */
export const RIM_MIN_COVERAGE = 0.4;
/** A boundary is a jump of at least this much luma, dark side outward… */
export const BOUNDARY_STEP = 34;
/** …seen at the same depth along at least this much of the edge. */
export const BOUNDARY_MIN_STRENGTH = 0.45;
/**
 * A frame strip thicker than this fraction of ITS OWN axis is a box, not a
 * border. Measured on 40 real framed stills: healthy top/bottom strips are
 * 5-16% of the height and side strips 2-6% of the width (painters draw the
 * sides wider in px); the shadow boxes measured 19-30% and 13%+.
 */
export const MAX_THICKNESS_FRAC = { top: 0.18, bottom: 0.18, left: 0.09, right: 0.09 };
/** Opposite strips differing by more than this ratio (and by MIN_LOPSIDED_FRAC of the axis) are a moulding, not a border. */
export const MAX_LOPSIDED_RATIO = 2.6;
export const MIN_LOPSIDED_FRAC = 0.05;

/**
 * Read-only view of one edge: get(depth, pos) walks INWARD from the edge
 * (depth 0 = the outermost row/column) at position `pos` along it. Pure.
 */
export function edgeView({ gray, width, height, edge }) {
  switch (edge) {
    case 'top': return { depth: height, length: width, get: (d, p) => gray[d * width + p] };
    case 'bottom': return { depth: height, length: width, get: (d, p) => gray[(height - 1 - d) * width + p] };
    case 'left': return { depth: width, length: height, get: (d, p) => gray[p * width + d] };
    case 'right': return { depth: width, length: height, get: (d, p) => gray[p * width + (width - 1 - d)] };
    default: throw new Error(`unknown edge "${edge}"`);
  }
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Measure one edge of a framed still. Pure.
 * @returns {{ rim: number, run: number, boundary: {pos:number, strength:number}|null }}
 *   rim      — fraction of the edge's length whose outermost band is black
 *   run      — median unbroken black depth from the edge, px
 *   boundary — the deepest clear dark→bright line parallel to the edge, or
 *              null when the frame has no crisp inner line (dark interior)
 */
export function measureEdge({ gray, width, height, edge, unit = height }) {
  const v = edgeView({ gray, width, height, edge });
  const band = Math.max(2, Math.round(unit * RIM_FRAC));
  // Corners belong to two edges; judge the middle 90% so one edge's frame
  // does not vouch for its neighbour's.
  const p0 = Math.floor(v.length * 0.05);
  const p1 = Math.ceil(v.length * 0.95);
  const span = p1 - p0;

  let blackRim = 0;
  const rimLuma = [];
  const runs = [];
  const maxRun = Math.floor(v.depth * 0.5);
  for (let p = p0; p < p1; p += 1) {
    let sum = 0;
    for (let d = 0; d < band; d += 1) sum += v.get(d, p);
    rimLuma.push(sum / band);
    if (sum / band <= RIM_DARK_MAX) blackRim += 1;
    let r = 0;
    while (r < maxRun && v.get(r, p) <= BLACK_MAX) r += 1;
    runs.push(r);
  }

  // Boundary scan. A side this thick or thicker is already a failed design,
  // so the scan stops a little past it: enough to MEASURE a shadow box,
  // not enough to mistake the scene's own horizon for the frame.
  const k = Math.max(2, Math.round(unit * 0.01));
  const maxDepth = Math.min(Math.floor(v.depth * 0.45), Math.round(unit * 0.6));
  let boundary = null;
  for (let d = k; d + k <= maxDepth; d += 1) {
    let hits = 0;
    for (let p = p0; p < p1; p += 1) {
      let outer = 0; let inner = 0;
      for (let i = 0; i < k; i += 1) { outer += v.get(d - 1 - i, p); inner += v.get(d + i, p); }
      outer /= k; inner /= k;
      if (outer <= BLACK_MAX + 16 && inner - outer >= BOUNDARY_STEP) hits += 1;
    }
    const strength = hits / span;
    // Deepest clear line wins: a bevel highlight is a clear line too, but the
    // frame's true inner edge lies beyond it.
    if (strength >= BOUNDARY_MIN_STRENGTH && (!boundary || strength >= boundary.strength * 0.8)) {
      boundary = { pos: d, strength: Number(strength.toFixed(3)) };
    }
  }
  return {
    rim: Number((blackRim / span).toFixed(3)), rimLuma: Math.round(median(rimLuma)), run: median(runs), boundary,
    // The frame strip's thickness as a fraction of ITS OWN axis (height for
    // top/bottom, width for left/right); null when no crisp inner line exists.
    thickness: boundary ? Number((boundary.pos / v.depth).toFixed(3)) : null,
    // The near-black run as a fraction of the same axis: the frame PLUS any
    // dark scene that melts into it (bars.js excuses that much black in the video).
    runFrac: Number((median(runs) / v.depth).toFixed(4)),
  };
}

/**
 * Judge a framed still from its four edge measurements. Pure.
 * @param {{ edges: Record<string, ReturnType<typeof measureEdge>> }} m
 * @returns {{ ok: boolean, problems: string[], reason: string|null, thickness: Record<string, number|null> }}
 *   thickness = each strip as a fraction of its own axis (null = not judged).
 */
export function judgeFrame({ edges }) {
  const problems = [];
  const thickness = Object.fromEntries(EDGES.map((e) => [e, edges[e]?.thickness ?? null]));

  // 1. Flush: the frame, not a wall, must touch the picture's edges.
  const bare = EDGES.filter((e) => (edges[e]?.rim ?? 0) < RIM_MIN_COVERAGE);
  if (bare.length) {
    problems.push(`the black frame does not reach the picture's ${bare.join(' and ')} edge${bare.length > 1 ? 's' : ''} — it was painted as a framed picture hanging on a wall`);
  }

  // 2. Thin: a border, not a box. Only where a crisp inner line exists.
  const known = EDGES.filter((e) => thickness[e] !== null);
  const thick = known.filter((e) => thickness[e] > MAX_THICKNESS_FRAC[e]);
  if (thick.length && !bare.length) {
    const worst = thick.reduce((a, e) => (thickness[e] / MAX_THICKNESS_FRAC[e] > thickness[a] / MAX_THICKNESS_FRAC[a] ? e : a), thick[0]);
    const axis = worst === 'top' || worst === 'bottom' ? 'height' : 'width';
    problems.push(`the ${thick.join(' and ')} of the frame ${thick.length > 1 ? 'are' : 'is'} too deep (${Math.round(thickness[worst] * 100)}% of the picture's ${axis}) — the art sits inside a black box instead of filling the sign`);
  }

  // 3. Uniform: opposite strips the same width.
  if (!problems.length) {
    for (const [a, b] of [['top', 'bottom'], ['left', 'right']]) {
      if (thickness[a] === null || thickness[b] === null) continue;
      const lo = Math.min(thickness[a], thickness[b]); const hi = Math.max(thickness[a], thickness[b]);
      if (lo > 0 && hi / lo > MAX_LOPSIDED_RATIO && hi - lo > MIN_LOPSIDED_FRAC) {
        const fat = thickness[a] === hi ? a : b;
        problems.push(`the frame is lopsided — its ${fat} strip is ${Math.round(hi * 100)}% deep against ${Math.round(lo * 100)}% opposite`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    reason: problems.length ? `the painted frame is not a clean border: ${problems.join('; ')}` : null,
    thickness,
  };
}

/** Analyze a grayscale buffer end to end. Pure. */
export function analyzeFrame({ gray, width, height }) {
  const edges = Object.fromEntries(EDGES.map((e) => [e, measureEdge({ gray, width, height, edge: e, unit: height })]));
  return { width, height, edges, ...judgeFrame({ edges }) };
}

/** Decode any image to an 8-bit gray buffer `width` px wide (aspect kept). */
export async function decodeGray(input, { width = ANALYSIS_WIDTH } = {}) {
  const dims = await probe(input);
  if (!dims.width || !dims.height) throw new Error('frame check: could not read the still\'s dimensions');
  const w = Math.min(width, dims.width);
  const h = Math.max(2, Math.round((w * dims.height) / dims.width));
  const { stdout } = await execFileP(FFMPEG(), [
    '-v', 'error', '-i', input, '-frames:v', '1',
    '-vf', `scale=${w}:${h}:flags=area,format=gray`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], { encoding: 'buffer', maxBuffer: 1024 * 1024 * 16 });
  if (stdout.length < w * h) throw new Error(`frame check: short read (${stdout.length} of ${w * h} bytes)`);
  return { gray: stdout.subarray(0, w * h), width: w, height: h };
}

/**
 * Check the painted frame of a framed still.
 * @returns {Promise<ReturnType<typeof analyzeFrame>>} `ok:false` + `reason` when the frame will not survive animation.
 */
export async function checkFrame(stillPath) {
  return analyzeFrame(await decodeGray(stillPath));
}

export default { checkFrame, analyzeFrame, judgeFrame, measureEdge, edgeView, decodeGray, EDGES };
