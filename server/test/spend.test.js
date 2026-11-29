import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeSpend, monthKey } from '../src/services/spend.js';
import { createMemoryRepo } from '../src/db/memoryRepo.js';
import {
  seedreamCostUsd, seedanceCostUsd, topazCostUsd, renderDimsForTier,
} from '../src/services/generation/falPricing.js';

const STILL_USD = seedreamCostUsd({ count: 1 });
const THIS_MONTH = monthKey(new Date());

async function seed(repo, { weekOf }) {
  const run = await repo.createRun({ weekOf, triggeredBy: 'test' });
  return run;
}

test('spend: live stills billed flat, fixture and blocked rows free', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  const base = { runId: run.id, surface: 'eon', style: 'eon_single', mediaType: 'still', stage: 'still', specKey: 'eon_face' };
  await repo.insertArtwork({ ...base, model: 'seedream-v4', status: 'ready' });        // billed
  await repo.insertArtwork({ ...base, model: 'seedream-v4', status: 'failed', error: 'qa: too dark' }); // spent then gated → billed
  await repo.insertArtwork({ ...base, model: 'fixture-still', status: 'ready' });      // free
  await repo.insertArtwork({ ...base, status: 'failed', error: 'guardrail: nope' });   // blocked pre-spend → free

  const s = await computeSpend({ repo });
  assert.equal(s.stills.count, 2);
  assert.equal(s.totalUsd, Math.round(2 * STILL_USD * 100) / 100);
});

test('spend: stills prefer the immutable cost_usd ledger over the flat estimate', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  const base = { runId: run.id, surface: 'eon', style: 'eon_single', mediaType: 'still', stage: 'still', specKey: 'eon_face', model: 'seedream-v4', status: 'ready' };
  await repo.insertArtwork({ ...base, costUsd: 0.05 }); // ledgered at a (hypothetical) different price
  await repo.insertArtwork({ ...base }); // no ledger → flat $0.03 estimate
  const s = await computeSpend({ repo });
  assert.equal(s.stills.count, 2);
  assert.equal(s.stills.usd, Math.round((0.05 + STILL_USD) * 100) / 100);
});

test('spend: EON connected set bills ONE Seedance call; grouped by raw key (estimate path)', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  // Old-style rows: no cost_usd → priced by the canonical token formula.
  const motion = { runId: run.id, mediaType: 'video', stage: 'motion', model: 'seedance-2.0-fast', width: 1280, height: 1920 };
  for (let pod = 1; pod <= 3; pod += 1) {
    await repo.insertArtwork({
      ...motion, surface: 'eon', style: 'eon_connected', specKey: 'eon_face',
      s3KeyRaw: 'runs/1/motion/still9/raw.mp4', durationS: 15,
    });
  }
  await repo.insertArtwork({
    ...motion, surface: 'eon', style: 'eon_single', specKey: 'eon_face',
    s3KeyRaw: 'runs/1/motion/still10/raw.mp4', durationS: 15,
  });

  // Expected: 2 fast-tier calls, 15s each, priced on the 720p render dims.
  const render = renderDimsForTier(1280 / 1920, 'fast');
  const perCall = seedanceCostUsd({ ...render, durationS: 15, tier: 'fast' });

  const s = await computeSpend({ repo });
  assert.equal(s.videos.count, 2, 'two Seedance calls, not four rows');
  assert.equal(s.videos.seconds, 30);
  assert.equal(s.breakdown.seedance.usd, Math.round(2 * perCall * 100) / 100);
  assert.equal(s.breakdown.topaz.usd, 0);
});

test('spend: standard-tier video with Topaz bills gen + upscale itemized (estimate path)', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  await repo.insertArtwork({
    runId: run.id, surface: 'spectacular', style: 'frame_break', mediaType: 'video', stage: 'motion',
    specKey: 'spectacular_wow1_8', model: 'seedance-2.0@fal+topaz2x',
    s3KeyRaw: 'runs/1/motion/still1/raw.mp4', durationS: 15, width: 3840, height: 1062,
  });

  const render = renderDimsForTier(3840 / 1062, 'standard');
  const seedance = seedanceCostUsd({ ...render, durationS: 15, tier: 'standard' });
  const topaz = topazCostUsd({ width: 3840, height: 1062, durationS: 15 });

  const s = await computeSpend({ repo });
  assert.equal(s.videos.count, 1);
  assert.equal(s.breakdown.seedance.usd, Math.round(seedance * 100) / 100);
  assert.equal(s.breakdown.topaz.usd, Math.round(topaz * 100) / 100);
  assert.equal(s.videos.usd, Math.round((seedance + topaz) * 100) / 100);
});

test('spend: EON ledger rows (cost_usd split across 3 faces) sum to the exact call cost', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  // Generation-time ledger: one $9.00 call recorded as 3 faces of $3.00 each.
  for (let pod = 1; pod <= 3; pod += 1) {
    await repo.insertArtwork({
      runId: run.id, surface: 'eon', style: 'eon_connected', specKey: 'eon_face',
      mediaType: 'video', stage: 'motion', model: 'seedance-2.0@fal+topaz2x',
      s3KeyRaw: 'runs/1/motion/still9/raw.mp4', durationS: 15, width: 1280, height: 1920,
      costUsd: 3.0,
    });
  }
  const s = await computeSpend({ repo });
  assert.equal(s.videos.count, 1, 'one call, not three');
  assert.equal(s.videos.usd, 9.0, 'exact ledger sum, not re-estimated');
});

test('spend: a motion row with no raw output never bills (Seedance never completed)', async () => {
  const repo = createMemoryRepo();
  const run = await seed(repo, { weekOf: `${THIS_MONTH}-03` });
  await repo.insertArtwork({
    runId: run.id, surface: 'spectacular', style: 'frame_break', mediaType: 'video', stage: 'motion',
    specKey: 'spectacular_wow1_8', model: 'seedance-2.0@fal', status: 'failed', durationS: 15,
    // no s3KeyRaw → generation never produced billable output
  });
  const s = await computeSpend({ repo });
  assert.equal(s.videos.count, 0);
  assert.equal(s.totalUsd, 0);
});

test('spend: only the requested month counts (week_of fallback for old rows)', async () => {
  const repo = createMemoryRepo();
  const past = await seed(repo, { weekOf: '2025-12-01' });
  const artPast = await repo.insertArtwork({
    runId: past.id, surface: 'eon', style: 'eon_single', mediaType: 'still', stage: 'still',
    specKey: 'eon_face', model: 'seedream-v4', status: 'ready',
  });
  // Simulate a pre-timestamp row (hydrated from an old snapshot).
  await repo.updateArtwork(artPast.id, {});
  const rowsMonth = await computeSpend({ repo, month: '2025-12' });
  // created_at is stamped NOW (this month), so the past-month query must use
  // week_of fallback only for null created_at — this row has created_at, so:
  assert.equal(rowsMonth.stills.count, 0);
  const cur = await computeSpend({ repo });
  assert.equal(cur.stills.count, 1);
});

// --- Cost estimates for the dashboard's buttons (review 2026-11-27) ----------
// The buttons quoted "~$0.03" a design and "~$0.30" a batch — the retired
// Seedream price — while batch 51's nine designs cost $1.36 on the ledger.
test('estimateCosts: live figures match what batch 51 actually cost on the ledger', async () => {
  const { estimateCosts } = await import('../src/services/estimates.js');
  const { default: cfg } = await import('../src/config/index.js');
  const prev = { provider: cfg.stillProvider, quality: cfg.fal.gptImageQuality, up: { ...cfg.fal.upscale }, res: cfg.fal.resolution, model: cfg.fal.seedanceModel };
  cfg.stillProvider = 'gptimage'; cfg.fal.gptImageQuality = 'xhigh';
  cfg.fal.upscale.enabled = true; cfg.fal.upscale.factor = 4; cfg.fal.resolution = '720p';
  cfg.fal.seedanceModel = 'bytedance/seedance-2.5/image-to-video';
  try {
    const e = estimateCosts({ mode: 'live' });
    assert.equal(e.live, true);
    // Ledger rows of batch 51 (2026-11-25): 662 = $0.03 (framed, Seedream),
    // 663/664 = $0.1345, 665-667 = $0.1525, 668-670 = $0.20.
    assert.deepEqual(e.designs.spectacular.options, [0.03, 0.1345, 0.1345]);
    assert.deepEqual(e.designs.eon_connected.options, [0.1525, 0.1525, 0.1525]);
    assert.deepEqual(e.designs.eon_single.options, [0.2, 0.2, 0.2]);
    // "Add another design" never lands on the framed slot.
    assert.equal(e.designs.spectacular.typical, 0.1345);
    assert.equal(e.batchUsd, 1.36);
    // EON ledger: 3x$0.4635 + 3x$1.8541 = $6.95 a set; single pillar $6.93.
    assert.equal(e.videos.eon_connected.usd, 6.95);
    assert.equal(e.videos.eon_single.usd, 6.93);
    assert.equal(e.videos.eon_connected.seconds, 15);
    // A style preview is painted by GPT Image at 2048x688 (the legal size
    // nearest the sign's 2048x566) — not the old flat $0.03.
    assert.ok(e.styles.previewUsd > 0.05 && e.styles.previewUsd < 0.15, `preview ${e.styles.previewUsd}`);
    assert.equal(e.styles.analyzeUsd, Math.round((e.styles.previewUsd + 0.02) * 1e4) / 1e4);
  } finally {
    cfg.stillProvider = prev.provider; cfg.fal.gptImageQuality = prev.quality; Object.assign(cfg.fal.upscale, prev.up); cfg.fal.resolution = prev.res; cfg.fal.seedanceModel = prev.model;
  }
});

test('estimateCosts: fixture mode is free; STILL_PROVIDER=seedream prices every design at the flat Seedream rate', async () => {
  const { estimateCosts, stillCostUsd, painterFor } = await import('../src/services/estimates.js');
  const { SURFACES } = await import('../src/services/generation/catalog.js');
  const free = estimateCosts({ mode: 'fixture' });
  assert.equal(free.live, false);
  assert.equal(free.batchUsd, 0);
  for (const d of Object.values(free.designs)) assert.deepEqual([...d.options, d.typical], [0, 0, 0, 0]);
  for (const v of Object.values(free.videos)) assert.equal(v.usd, 0);
  assert.deepEqual(free.styles, { previewUsd: 0, analyzeUsd: 0 });
  const spectacular = SURFACES.find((s) => s.key === 'spectacular');
  assert.equal(painterFor(spectacular, 1, { stillProvider: 'gptimage' }), 'seedream');
  assert.equal(painterFor(spectacular, 2, { stillProvider: 'gptimage' }), 'gptimage');
  for (const s of SURFACES) for (const o of [1, 2, 3]) assert.equal(stillCostUsd(s, o, { stillProvider: 'seedream' }), 0.03);
});

test('computeSpend carries the estimates the dashboard labels read', async () => {
  const { computeSpend } = await import('../src/services/spend.js');
  const { createMemoryRepo } = await import('../src/db/memoryRepo.js');
  const out = await computeSpend({ repo: createMemoryRepo(), month: '2026-11' });
  assert.ok(out.estimates && out.estimates.designs.spectacular && typeof out.estimates.batchUsd === 'number');
  assert.equal(out.estimates.optionsPerSurface, 3);
});
