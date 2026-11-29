#!/usr/bin/env node
// Framed-design harness: does the video pipeline keep a healthy painted frame?
// (Review 2026-11-27 — still 628's frame was cut off as a "black bar".)
//
// Each framed still in a folder goes through the PRODUCTION animateRun with a
// stand-in for the video model: a perfect locked-camera "render" — the still
// letterboxed into 16:9 at 720p, optionally a shade darker (video models
// crush blacks), then upscaled 4x like Topaz. Everything after that is the
// real code: geometric strip, residual strip, conform, final edge pass, audit.
//
// Free and offline: an in-memory repo, a local folder for storage, and the
// still carries no remote URL so nothing is uploaded. No fal call is made.
//
//   node scripts/frame_harness.js --stills <folder> --out <folder> [--darken 0.04] [--only 628,662]
//
// <folder> holds framed stills as image files (any name containing a number,
// e.g. 628.jpg). Stills the frame check refuses are skipped — production
// refuses them before animation too.
//
// What a good run looks like: every line says "no flags", "frame on final"
// matches "frame on still" to within a point, and the last line counts 0
// changed pictures. With --darken 0.04 a handful of very dark designs get the
// advisory "black runs past the painted frame… check the video" note; none
// should lose its frame.
//
// To compare against another checkout (e.g. a snapshot of the deployed code):
//   ENGINE_ROOT=/path/to/other/checkout node scripts/frame_harness.js …

import { readdirSync } from 'node:fs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const stillsDir = opt('stills');
const outDir = path.resolve(opt('out', 'frame-harness-out'));
const darken = Number(opt('darken', 0));
const only = opt('only') ? new Set(opt('only').split(',').map((s) => s.trim())) : null;
if (!stillsDir) { console.error('usage: frame_harness.js --stills <folder> --out <folder> [--darken 0.04] [--only ids]'); process.exit(2); }

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.env.ENGINE_ROOT || HERE;
process.env.GENERATION_MODE = 'live'; // the frame gate and the bar steps only run for a non-fixture model
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'silent';

const run = promisify(execFile);
const { animateRun } = await import(`${ROOT}/server/src/services/orchestrator.js`);
const { createMemoryRepo } = await import(`${ROOT}/server/src/db/memoryRepo.js`);
const { createLocalStore } = await import(`${ROOT}/server/src/services/storage/local.js`);
const { SURFACES } = await import(`${ROOT}/server/src/services/generation/catalog.js`);
const { default: ffmpeg } = await import(`${ROOT}/server/src/services/ffmpeg.js`);
// The ruler is always THIS checkout's frame check, so two checkouts are measured alike.
const fc = await import(`${HERE}/server/src/services/frameCheck.js`);

const FRAMED_MARK = 'An ultra-wide trompe-l\'oeil composition: the picture\'s border IS a thick matte-black frame.';
const surface = SURFACES.find((s) => s.key === 'spectacular');
const SIZE = { width: 1692, height: 468 };

const motion = {
  model: 'synthetic-locked-camera',
  async generate({ output, referenceImage }) {
    const small = `${output}.720.mp4`;
    const eq = darken ? `,eq=brightness=-${darken}` : '';
    await run('ffmpeg', ['-y', '-v', 'error', '-loop', '1', '-i', referenceImage, '-t', '3', '-r', '10',
      '-vf', `scale=1280:-2:flags=lanczos,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black${eq},format=yuv420p`, '-c:v', 'libx264', '-crf', '20', small]);
    await run('ffmpeg', ['-y', '-v', 'error', '-i', small, '-vf', 'scale=5120:2880:flags=lanczos', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', output]);
    await rm(small, { force: true });
    return { path: output, model: 'synthetic-locked-camera', durationS: 3, jobId: 'synthetic', upscaleJobId: null, url: null };
  },
};

/** SSIM of the delivered first frame against the still at the same size and darkness. */
async function sameness(frame, still) {
  const eq = darken ? `,eq=brightness=-${darken}` : '';
  const filter = `[1:v]scale=${SIZE.width}:${SIZE.height}:force_original_aspect_ratio=increase,crop=${SIZE.width}:${SIZE.height}${eq}[ref];[0:v]scale=${SIZE.width}:${SIZE.height}[a];[a][ref]ssim`;
  try {
    const { stderr } = await run('ffmpeg', ['-hide_banner', '-i', frame, '-i', still, '-filter_complex', filter, '-f', 'null', '-']);
    const m = /All:([\d.]+)/.exec(stderr);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

await mkdir(outDir, { recursive: true });
const files = readdirSync(stillsDir).filter((f) => /\d+/.test(f) && !f.startsWith('.')).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
const pct = (x) => (x == null ? '  - ' : (x * 100).toFixed(1).padStart(4));
const th = (m) => (m ? fc.EDGES.map((e) => pct(m[e])).join(' ') : 'n/a');
const results = [];
for (const f of files) {
  const id = f.match(/\d+/)[0];
  if (only && !only.has(id)) continue;
  const still = path.join(stillsDir, f);
  let judged;
  try { judged = await fc.checkFrame(still); } catch { continue; } // not an image
  if (!judged.ok) { console.log(`${id.padEnd(5)} skipped — the frame check refuses it: ${judged.reason}`.slice(0, 200)); continue; }
  const dims = await ffmpeg.probe(still);
  const repo = createMemoryRepo();
  const storeDir = path.join(outDir, `store_${id}`);
  const store = createLocalStore({ baseDir: storeDir });
  const runRow = await repo.createRun({ weekOf: '2026-11-23', triggeredBy: 'frame-harness' });
  const key = `harness/still_${id}${path.extname(f) || '.jpg'}`;
  await store.put({ key, sourcePath: still });
  const row = await repo.insertArtwork({
    runId: runRow.id, surface: surface.surface, style: surface.style, mediaType: 'still', stage: 'still',
    specKey: surface.specKey, width: dims.width, height: dims.height, prompt: FRAMED_MARK, motionPrompt: 'The scene moves.',
    model: 'harness-still', remoteUrl: null, s3KeyFinal: key, thumbnailKey: key, status: 'approved',
  });
  const entry = { id };
  try {
    await animateRun({ runId: runRow.id, stillIds: [row.id], deps: { repo, store, providers: { mode: 'live', motion } } });
    const after = await repo.getArtwork(row.id);
    const video = (await repo.listArtworks(runRow.id)).find((a) => a.stage === 'motion' && a.source_still_id === row.id);
    if (!video) {
      entry.error = after.error || 'no video row';
    } else {
      const out = path.join(outDir, `final_${id}.mp4`);
      await writeFile(out, await store.getBuffer(video.s3_key_final));
      const first = path.join(outDir, `final_${id}.jpg`);
      await ffmpeg.extractFrameAt({ input: out, output: first, position: 'first' });
      entry.flags = video.error || null;
      entry.sameness = await sameness(first, still);
      entry.frameStill = judged.thickness;
      entry.frameFinal = (await fc.checkFrame(first)).thickness;
    }
  } catch (err) { entry.error = err.message; }
  await rm(storeDir, { recursive: true, force: true });
  results.push(entry);
  console.log(`${id.padEnd(5)} same ${entry.sameness == null ? ' n/a' : entry.sameness.toFixed(2)} | frame on still % ${th(entry.frameStill)} | frame on final % ${th(entry.frameFinal)} | ${entry.error ? `ERROR ${entry.error}` : (entry.flags || 'no flags')}`.slice(0, 260));
}
await writeFile(path.join(outDir, 'results.json'), JSON.stringify({ root: ROOT, darken, results }, null, 2));
// 0.70: a healthy pass through 720p → 4x → conform scores 0.73-0.85; a cut-and-zoomed picture scores 0.45-0.69.
const changed = results.filter((r) => r.sameness != null && r.sameness < 0.7);
const flagged = results.filter((r) => r.flags);
const failed = results.filter((r) => r.error);
console.log(`\n${results.length} framed stills · picture changed ${changed.length}${changed.length ? ` (${changed.map((r) => r.id).join(', ')})` : ''} · flagged ${flagged.length} · errors ${failed.length}`);
process.exit(failed.length ? 1 : 0);
