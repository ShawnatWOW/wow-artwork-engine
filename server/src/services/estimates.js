// What the NEXT design or video will cost, from the live configuration
// (review 2026-11-27).
//
// The dashboard's buttons said "~$0.03" per design and "~$0.30" per batch —
// the flat Seedream price, hard-coded — long after the painter became GPT
// Image 2.5 (2026-09-15). Batch 51's nine designs actually cost $1.36. The
// ledger (cost_usd on every row) was always right; only the labels a
// reviewer reads BEFORE clicking were wrong. These figures are derived from
// the same price book and the same painter/size rules generation uses, so a
// change of painter, quality or size moves the labels with it.
//
// Pure given config — no I/O. Fixture mode costs nothing.

import config from '../config/index.js';
import falPricing from './generation/falPricing.js';
import { fitDimsGpt } from './generation/gptimage.js';
import { SURFACES, SPECS, POST } from './generation/catalog.js';

const round4 = (n) => Math.round(n * 1e4) / 1e4;
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Which painter paints (surface, option) — mirrors generateStill /
 * generation/index.js: GPT Image for everything it fits, Seedream for the
 * FRAMED spectacular track (option 1) and for everything when
 * STILL_PROVIDER=seedream.
 */
export function painterFor(surface, option, { stillProvider = config.stillProvider } = {}) {
  if (stillProvider !== 'gptimage') return 'seedream';
  return surface.style === 'frame_break' && option === 1 ? 'seedream' : 'gptimage';
}

/** USD for ONE still of this surface/option at the current settings. */
export function stillCostUsd(surface, option, opts = {}) {
  if (painterFor(surface, option, opts) === 'seedream') return falPricing.seedreamCostUsd({ count: 1 });
  const d = fitDimsGpt(surface.gen.width, surface.gen.height);
  return falPricing.gptImageCostUsd({ width: d.width, height: d.height, quality: opts.quality ?? config.fal.gptImageQuality });
}

/**
 * USD for ONE video of this surface — the same arithmetic as the ledger in
 * orchestrator.animateStill: Seedance on the requested resolution's render
 * dims for the delivery aspect, plus Topaz on its upscaled output when the
 * pass runs (never for EON).
 */
export function videoCostUsd(surface, { fps = config.generation.fps } = {}) {
  const seconds = surface.durationS ?? config.generation.durationS;
  // The ledger prices the DELIVERY aspect (orchestrator.animateStill).
  const spec = SPECS[surface.specKey];
  const aspect = spec.width / spec.height;
  const tier = falPricing.seedanceTier(config.fal.seedanceModel);
  const render = falPricing.renderDimsForResolution(aspect, config.fal.resolution);
  const seedance = falPricing.seedanceCostUsd({ ...render, durationS: seconds, tier });
  const up = config.fal.upscale;
  const topaz = up?.enabled && surface.post !== POST.EON_SLICE
    ? falPricing.topazCostUsd({ width: render.width * (up.factor || 1), height: render.height * (up.factor || 1), durationS: seconds, fps })
    : 0;
  return { seconds, usd: round4(seedance + topaz) };
}

/** The style PREVIEW's size — one still at half the spectacular's gen size (styles/ingest.js PREVIEW). */
export const STYLE_PREVIEW_DIMS = { width: 2048, height: 566 };
/** Roughly what the style analyst's vision call costs per analysis (ARTWORK_FLOW.md). */
export const STYLE_ANALYSIS_USD = 0.02;

/** USD for one "on the sign" style preview: painted by the main still painter. */
export function stylePreviewCostUsd({ stillProvider = config.stillProvider, quality = config.fal.gptImageQuality } = {}) {
  if (stillProvider !== 'gptimage') return falPricing.seedreamCostUsd({ count: 1 });
  const d = fitDimsGpt(STYLE_PREVIEW_DIMS.width, STYLE_PREVIEW_DIMS.height);
  return falPricing.gptImageCostUsd({ width: d.width, height: d.height, quality });
}

/**
 * The estimates the dashboard labels read.
 * @returns {{ live: boolean, optionsPerSurface: number, designs: Record<string, { options: number[], typical: number }>, batchUsd: number, videos: Record<string, { seconds: number, usd: number }>, styles: { previewUsd: number, analyzeUsd: number } }}
 *   designs[key].options[i] = option i+1; `typical` = an added/extra option
 *   (never the framed slot).
 */
export function estimateCosts({ mode = config.generationMode, surfaces = SURFACES, optionsPerSurface = config.optionsPerSurface } = {}) {
  const live = mode === 'live';
  const designs = {};
  const videos = {};
  let batch = 0;
  for (const s of surfaces) {
    const options = [];
    for (let o = 1; o <= optionsPerSurface; o += 1) options.push(live ? round4(stillCostUsd(s, o)) : 0);
    // "Add another design" appends option N+1 — never the framed slot.
    const typical = live ? round4(stillCostUsd(s, optionsPerSurface + 1)) : 0;
    designs[s.key] = { options, typical };
    batch += options.reduce((a, b) => a + b, 0);
    const v = videoCostUsd(s);
    videos[s.key] = { seconds: v.seconds, usd: live ? round2(v.usd) : 0 };
  }
  const preview = live ? round4(stylePreviewCostUsd()) : 0;
  return {
    live, optionsPerSurface, designs, batchUsd: round2(batch), videos,
    // Style Library: painting a preview, and a full add / re-analyze
    // (the analyst's vision call plus the preview).
    styles: { previewUsd: preview, analyzeUsd: live ? round4(STYLE_ANALYSIS_USD + preview) : 0 },
  };
}

export default { estimateCosts, stillCostUsd, videoCostUsd, stylePreviewCostUsd, painterFor };
