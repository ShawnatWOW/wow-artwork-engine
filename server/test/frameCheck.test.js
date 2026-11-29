// Frame check for FRAMED designs (review 2026-11-27). The pictures here are
// synthetic, drawn to the shapes measured on 40 real framed stills: a clean
// thin border passes; a frame hung on a wall, a shadow box and a lopsided
// moulding fail; a dark interior (no crisp inner line) is NOT judged; and a
// pop-out crossing part of the border does not fail a healthy frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { analyzeFrame, judgeFrame, measureEdge, checkFrame, RIM_MIN_COVERAGE, MAX_THICKNESS_FRAC } from '../src/services/frameCheck.js';

const W = 960; const H = 266; // the spectacular's 3.62:1 at analysis size

/** A picture: `bg` everywhere, then rectangles painted in order. */
function picture(bg, rects = []) {
  const gray = Buffer.alloc(W * H, bg);
  for (const { x, y, w, h, v } of rects) {
    for (let yy = Math.max(0, y); yy < Math.min(H, y + h); yy += 1) gray.fill(v, yy * W + Math.max(0, x), yy * W + Math.min(W, x + w));
  }
  return { gray, width: W, height: H };
}
/** Black picture with a bright scene inset by the given border widths (px). */
const framed = ({ top, bottom, left, right, scene = 170, frame = 18 }) =>
  picture(frame, [{ x: left, y: top, w: W - left - right, h: H - top - bottom, v: scene }]);

test('a thin, flush, uniform black border passes and is measured', () => {
  const r = analyzeFrame(framed({ top: 16, bottom: 16, left: 26, right: 26 }));
  assert.equal(r.ok, true, r.reason);
  assert.ok(Math.abs(r.thickness.top - 16 / H) < 0.012, `top ${r.thickness.top}`);
  assert.ok(Math.abs(r.thickness.left - 26 / W) < 0.006, `left ${r.thickness.left}`);
  for (const e of ['top', 'bottom', 'left', 'right']) assert.equal(r.edges[e].rim, 1);
});

test('side strips painted wider than top/bottom (the usual case) still pass', () => {
  // Measured on real stills: top/bottom ~6% of the height, sides ~5% of the width (3x the px).
  const r = analyzeFrame(framed({ top: 16, bottom: 15, left: 49, right: 49 }));
  assert.equal(r.ok, true, r.reason);
});

test('a lit, bevelled frame (dark grey faces, a highlight line) passes', () => {
  const p = framed({ top: 30, bottom: 30, left: 40, right: 40, frame: 38 });
  // bevel highlight: a thin brighter line running inside the frame's face
  for (let x = 12; x < W - 12; x += 1) { p.gray[12 * W + x] = 95; p.gray[(H - 13) * W + x] = 95; }
  const r = analyzeFrame(p);
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.thickness.top > 0.09, `the true inner edge is found past the bevel line (got ${r.thickness.top})`);
});

test('a framed picture hanging on a WALL fails: the frame does not reach the edges', () => {
  // light wall; black frame inset 40px; scene inside it
  const p = picture(215, [{ x: 40, y: 26, w: W - 80, h: H - 52, v: 15 }, { x: 60, y: 44, w: W - 120, h: H - 88, v: 160 }]);
  const r = analyzeFrame(p);
  assert.equal(r.ok, false);
  assert.match(r.reason, /does not reach the picture's/);
  assert.match(r.reason, /wall/);
  assert.ok(r.edges.left.rim < RIM_MIN_COVERAGE);
});

test('a wall on two sides only (frame flush top and bottom) still fails, naming the sides', () => {
  const p = picture(15, [{ x: 0, y: 0, w: 110, h: H, v: 120 }, { x: W - 110, y: 0, w: 110, h: H, v: 200 }, { x: 150, y: 30, w: W - 300, h: H - 60, v: 170 }]);
  const r = analyzeFrame(p);
  assert.equal(r.ok, false);
  assert.match(r.reason, /left and right edges/);
  assert.doesNotMatch(r.reason, /top/);
});

test('a SHADOW BOX fails: the art is a small panel deep inside the black', () => {
  const r = analyzeFrame(framed({ top: 82, bottom: 50, left: 160, right: 150 }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /too deep/);
  assert.match(r.reason, /black box/);
  assert.ok(r.thickness.top > MAX_THICKNESS_FRAC.top);
});

test('a thick but legitimate border just under the limit passes', () => {
  // 16% of the height top and bottom — the thickest healthy frames measured.
  const r = analyzeFrame(framed({ top: 42, bottom: 42, left: 50, right: 50 }));
  assert.equal(r.ok, true, r.reason);
});

test('a lopsided moulding fails: one strip several times its opposite', () => {
  const r = analyzeFrame(framed({ top: 12, bottom: 44, left: 30, right: 30 }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /lopsided/);
  assert.match(r.reason, /bottom/);
});

test('a DARK INTERIOR is not judged: no crisp inner line → no thickness, no flag', () => {
  // Black frame melting into a black scene with a few bright subjects in the middle.
  const p = picture(14, [{ x: 200, y: 110, w: 120, h: 90, v: 190 }, { x: 600, y: 90, w: 160, h: 110, v: 170 }]);
  const r = analyzeFrame(p);
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.thickness, { top: null, bottom: null, left: null, right: null });
});

test('pop-outs crossing the border do not fail a healthy frame', () => {
  const p = framed({ top: 16, bottom: 16, left: 26, right: 26 });
  // a wing over the top strip, drips over the bottom strip, a ribbon out the left edge
  for (const r of [{ x: 300, y: 0, w: 220, h: 40, v: 200 }, { x: 100, y: H - 20, w: 180, h: 20, v: 180 }, { x: 0, y: 100, w: 60, h: 50, v: 210 }]) {
    for (let yy = r.y; yy < r.y + r.h; yy += 1) p.gray.fill(r.v, yy * W + r.x, yy * W + r.x + r.w);
  }
  const r = analyzeFrame(p);
  assert.equal(r.ok, true, r.reason);
  assert.ok(r.edges.top.rim < 1 && r.edges.top.rim > RIM_MIN_COVERAGE);
});

test('judgeFrame: thickness is judged against each strip\'s own axis', () => {
  const edge = (rim, thickness) => ({ rim, run: 0, boundary: thickness === null ? null : { pos: 1, strength: 1 }, thickness });
  // sides at 8% of the WIDTH are fine; the same number on top would be fine too; 20% on top is a box
  assert.equal(judgeFrame({ edges: { top: edge(1, 0.06), bottom: edge(1, 0.06), left: edge(1, 0.08), right: edge(1, 0.08) } }).ok, true);
  assert.equal(judgeFrame({ edges: { top: edge(1, 0.2), bottom: edge(1, 0.19), left: edge(1, 0.05), right: edge(1, 0.05) } }).ok, false);
  assert.equal(judgeFrame({ edges: { top: edge(1, 0.06), bottom: edge(1, 0.06), left: edge(1, 0.12), right: edge(1, 0.12) } }).ok, false);
  // a bare edge is reported once, as the wall — not also as a box
  const wall = judgeFrame({ edges: { top: edge(1, 0.3), bottom: edge(1, 0.06), left: edge(0, 0.2), right: edge(0.1, null) } });
  assert.equal(wall.problems.length, 1);
  assert.match(wall.problems[0], /wall/);
});

test('measureEdge reads the right edge of the right picture', () => {
  const p = framed({ top: 10, bottom: 20, left: 30, right: 60 });
  const px = (e) => measureEdge({ ...p, edge: e, unit: H }).boundary.pos;
  assert.ok(Math.abs(px('top') - 10) <= 2 && Math.abs(px('bottom') - 20) <= 2);
  assert.ok(Math.abs(px('left') - 30) <= 2 && Math.abs(px('right') - 60) <= 2);
});

const execFileP = promisify(execFile);
async function hasFfmpeg() { try { await execFileP('ffmpeg', ['-version']); return true; } catch { return false; } }

test('checkFrame: decodes a real image file (ffmpeg) and judges it', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wae-frame-'));
  try {
    const good = path.join(dir, 'good.png');
    const wall = path.join(dir, 'wall.png');
    // 4096x1132 like a real framed still: black, with a bright scene inset.
    await execFileP('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x101010:s=4096x1132', '-vf', 'drawbox=x=110:y=68:w=3876:h=996:color=0xB0A090:t=fill', '-frames:v', '1', good]);
    // the same picture hung on a pale wall
    await execFileP('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xE0E0E0:s=4096x1132', '-vf', 'drawbox=x=200:y=120:w=3696:h=892:color=0x101010:t=fill,drawbox=x=300:y=190:w=3496:h=752:color=0xB0A090:t=fill', '-frames:v', '1', wall]);
    const g = await checkFrame(good);
    assert.equal(g.ok, true, g.reason);
    assert.ok(Math.abs(g.thickness.top - 68 / 1132) < 0.015);
    const w = await checkFrame(wall);
    assert.equal(w.ok, false);
    assert.match(w.reason, /wall/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
