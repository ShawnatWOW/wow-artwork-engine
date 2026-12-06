// Filling in a style's MOVEMENT the first time it is needed (2026-11-30).
//
// Styles read before the movement field existed have none, and a video made
// from one moved by the house choreography alone. Rather than ask the
// reviewer to re-read forty styles by hand (which would also rewrite each
// look), a batch reads the movement of the styles it is about to use — once
// per style, from the frames already stored, a couple of cents — and saves
// it on the card. The look itself is never touched.
//
// Best-effort everywhere: no key, no frames, a still reference, a failed
// call or a failed save all leave the look exactly as it was.

import logger from '../../config/logger.js';
import { readMovement, MOVEMENT_VERSION } from './analyze.js';

/** Does this look come from a moving reference that has no movement yet? Pure. */
export function needsMovement(look, row) {
  if (!look?.id || look.sourceType === 'builtin') return false;
  const an = row?.analysis || {};
  // Already read in the current wording (even if it came back empty). A note
  // in an older wording is read again once: it may name the reel's objects.
  const read = Boolean(an.movement || an.movement_at);
  if (read && (an.movement_v || 1) >= MOVEMENT_VERSION) return false;
  return Boolean(an.source?.isVideo) && (row?.frame_keys?.length || 0) >= 2;
}

/**
 * Return the look with its movement, reading and saving it if missing.
 * @param {{ look, repo, store, read?: typeof readMovement }} o
 * @returns {Promise<object>} the same look, or a fresh one carrying `movement`
 */
export async function ensureMovement({ look, repo, store, read = readMovement } = {}) {
  try {
    if (!look?.id || look.sourceType === 'builtin') return look;
    const row = await repo.getStyle(look.id);
    if (!needsMovement(look, row)) return look;
    const images = [];
    for (const key of row.frame_keys) images.push(await store.getBuffer(key));
    const movement = await read({ images, hints: { name: row.label, durationS: row.analysis?.source?.durationS } });
    if (movement == null) return look; // failed: try again next time
    const current = await repo.getStyle(look.id);
    await repo.updateStyle(look.id, {
      analysis: { ...(current?.analysis || {}), movement, movement_at: new Date().toISOString(), movement_v: MOVEMENT_VERSION },
    });
    logger.info({ styleId: look.id, key: look.key, found: Boolean(movement) }, 'Style movement read');
    return { ...look, movement };
  } catch (err) {
    logger.warn({ styleId: look?.id, err: err.message }, 'Could not fill in the style movement');
    return look;
  }
}

/** Fill the movement for every look in a job→look map, once per style. Mutates and returns the map. */
export async function fillMovement(looks, { repo, store, read } = {}) {
  const done = new Map();
  for (const [job, look] of looks) {
    if (!look?.key) continue;
    if (!done.has(look.key)) done.set(look.key, await ensureMovement({ look, repo, store, read }));
    looks.set(job, done.get(look.key));
  }
  return looks;
}

export default { ensureMovement, fillMovement, needsMovement };
