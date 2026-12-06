// Style Library (2026-09-14): the pool as a table, the reviewer's picks, and
// the ingest pipeline that turns a reference Scott liked into a style card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createMemoryRepo } from '../src/db/memoryRepo.js';
import { createLocalStore } from '../src/services/storage/local.js';
import { motionProvider, stillProvider } from '../src/services/generation/fixture.js';
import { STYLE_POOL, styleFor, buildStillPrompt, buildMotionPrompt } from '../src/services/generation/prompts.js';
import {
  ensureBuiltins, loadLibrary, parsePicks, resolveLook, excludeFor, toLook, isComplete,
} from '../src/services/styles/library.js';
import { normalizeCard, scrub } from '../src/services/styles/analyze.js';
import { canonicalInstagramUrl, pickInstagramMedia, fetchReference, isInstagramUrl } from '../src/services/styles/links.js';
import { motionSignature, buildSampleArgs, extractReference } from '../src/services/styles/frames.js';
import { ingestStyle, previewStyle, slugify } from '../src/services/styles/ingest.js';
import { runWeek, regenerateStill, addStills, regenerateStills } from '../src/services/orchestrator.js';
import { computeSpend } from '../src/services/spend.js';
import { SURFACES } from '../src/services/generation/catalog.js';
import config from '../src/config/index.js';

const execFileP = promisify(execFile);
async function hasFfmpeg() {
  try { await execFileP('ffmpeg', ['-version']); return true; } catch { return false; }
}
const providers = { mode: 'fixture', motion: motionProvider, still: stillProvider };

const DOMAIN_TERMS = /\b(pod|pods|eon|eons|spectacular|spectaculars|billboard|billboards|sign|signs|panel|panels)\b/i;
const META_TERMS = /\b(artwork|poster|framed|canvas|display)\b/i;

// A complete, guardrail-clean card the way the analyst returns it.
const CARD = {
  label: 'Riso Jungle',
  style: 'risograph-print jungle digital art — grainy two-ink overprints of hot coral and teal, halftone shadows and flat cut-paper foliage',
  medium: 'risograph', era: 'contemporary', palette: ['#ff6b6b', '#1fb4a5', '#ffe66d'],
  lighting: 'flat, high-key', linework: 'chunky cut-paper edges', texture: 'ink grain and misregistration',
  composition: 'dense layered foliage, shallow depth', motion_signature: 'gentle looping sway',
  cast: {
    keeper: 'a colossal halftone jaguar sprawled across a tangle of paper vines',
    hero: 'a swift two-ink toucan trailing coral overprint',
    companion: 'a tiny teal tree frog leaping between leaves',
  },
  avoid: ['photorealism', 'gradients'], confidence: 0.8,
};

async function harness() {
  const base = await mkdtemp(path.join(os.tmpdir(), 'wae-styles-'));
  return { base, repo: createMemoryRepo(), store: createLocalStore({ baseDir: base }) };
}
async function makePng(dir, name = 'ref.png', w = 640, h = 480) {
  const out = path.join(dir, name);
  await execFileP('ffmpeg', ['-y', '-f', 'lavfi', '-i', `testsrc=s=${w}x${h}`, '-frames:v', '1', out]);
  return out;
}
async function makeMp4(dir, name = 'ref.mp4', seconds = 4) {
  const out = path.join(dir, name);
  await execFileP('ffmpeg', ['-y', '-f', 'lavfi', '-i', `testsrc=s=320x240:r=12:d=${seconds}`, '-pix_fmt', 'yuv420p', out]);
  return out;
}

// --- library -----------------------------------------------------------------

test('ensureBuiltins seeds every code style once and never overwrites an edit', async () => {
  const repo = createMemoryRepo();
  assert.equal(await ensureBuiltins(repo), STYLE_POOL.length);
  assert.equal(await ensureBuiltins(repo), 0, 'second seed is a no-op');
  const row = await repo.getStyleByKey('cyberpunk');
  await repo.updateStyle(row.id, { label: 'Neon Rain', favorite: true, enabled: false });
  await ensureBuiltins(repo);
  const again = await repo.getStyleByKey('cyberpunk');
  assert.equal(again.label, 'Neon Rain');
  assert.equal(again.favorite, true);
  assert.equal(again.enabled, false);
  assert.equal((await repo.listStyles()).length, STYLE_POOL.length);
});

test('loadLibrary: pool = enabled + complete, byKey = every complete style (disabled included)', async () => {
  const repo = createMemoryRepo();
  await ensureBuiltins(repo);
  const cyber = await repo.getStyleByKey('cyberpunk');
  await repo.updateStyle(cyber.id, { enabled: false });
  // An analyzing row with no card can't roll.
  await repo.insertStyle({ key: 'half', label: 'Half', style: '', cast: {}, sourceType: 'upload', status: 'analyzing' });
  const lib = await loadLibrary(repo);
  assert.equal(lib.pool.length, STYLE_POOL.length - 1);
  assert.ok(!lib.pool.some((l) => l.key === 'cyberpunk'));
  assert.ok(lib.byKey.has('cyberpunk'), 'a disabled style can still be picked by name');
  assert.ok(!lib.byKey.has('half'));
  // Pool order = table order = code order, so the roll is unchanged for a
  // fresh library (the same seed rolls the same world as the code pool).
  const look = resolveLook({ library: lib, specKey: 'eon_face', option: 2, weekOf: 'w' });
  const pure = styleFor({ specKey: 'eon_face', option: 2, weekOf: 'w', pool: lib.pool });
  assert.equal(look.key, pure.key);
});

test('parsePicks normalizes the composer payload and drops junk', () => {
  assert.deepEqual(parsePicks({ spectacular: { 1: 'cyberpunk', '2': 'random', x: 'a', 3: '' }, eon_single: null, junk: 'x' }),
    { spectacular: { 1: 'cyberpunk', 2: 'random' } });
  assert.deepEqual(parsePicks(undefined), {});
  assert.deepEqual(parsePicks('nope'), {});
});

test('resolveLook: explicit key wins (even disabled), favorites roll over favorites, random skips exclusions', async () => {
  const repo = createMemoryRepo();
  await ensureBuiltins(repo);
  const cyber = await repo.getStyleByKey('cyberpunk');
  await repo.updateStyle(cyber.id, { enabled: false });
  const west = await repo.getStyleByKey('wild_west');
  const deco = await repo.getStyleByKey('art_deco');
  await repo.updateStyle(west.id, { favorite: true });
  await repo.updateStyle(deco.id, { favorite: true });
  const lib = await loadLibrary(repo);

  assert.equal(resolveLook({ library: lib, specKey: 's', option: 1, weekOf: 'w', pick: 'cyberpunk' }).key, 'cyberpunk');
  for (let option = 1; option <= 6; option += 1) {
    const fav = resolveLook({ library: lib, specKey: 's', option, weekOf: 'w', pick: 'favorites' });
    assert.ok(['wild_west', 'art_deco'].includes(fav.key), `favorites roll stays inside the favorites (got ${fav.key})`);
  }
  // Unknown key → a normal roll, never a crash.
  assert.ok(resolveLook({ library: lib, specKey: 's', option: 1, weekOf: 'w', pick: 'deleted_since' }));
  // Exclusions: whatever random would give, excluding it gives something else.
  const first = resolveLook({ library: lib, specKey: 's', option: 1, weekOf: 'w' });
  const next = resolveLook({ library: lib, specKey: 's', option: 1, weekOf: 'w', exclude: new Set([first.key]) });
  assert.notEqual(next.key, first.key);
  // Pool weighting: a favourite is in the ring twice, a plain style once.
  const ring = [...lib.pool, ...lib.pool.filter((l) => l.favorite)];
  assert.equal(ring.filter((l) => l.key === 'wild_west').length, 2);
  assert.equal(ring.filter((l) => l.key === 'synthwave').length, 1);
});

test('excludeFor: "not last batch" only when the pool still has room for every slot', () => {
  const taken = ['a'];
  const previous = ['b', 'c'];
  assert.deepEqual([...excludeFor({ poolSize: 6, taken, previous, slots: 3 })].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...excludeFor({ poolSize: 4, taken, previous, slots: 3 })], ['a'], 'too small a pool drops the previous-batch rule');
});

test('styleFor with a custom pool: three consecutive options are three worlds; favourites do not break it', () => {
  const pool = STYLE_POOL.slice(0, 6).map((s, i) => ({ ...s, favorite: i === 1 }));
  const seen = new Set();
  const taken = new Set();
  for (const option of [1, 2, 3]) {
    const s = styleFor({ specKey: 'x', option, weekOf: 'w', pool, exclude: taken });
    taken.add(s.key); seen.add(s.key);
  }
  assert.equal(seen.size, 3);
  assert.equal(styleFor({ specKey: 'x', option: 1, weekOf: 'w', pool: [] }), null);
});

test('toLook / isComplete: a row needs a sentence and a full cast', () => {
  assert.equal(isComplete({ style: 'x', cast: { keeper: 'a', hero: 'b', companion: 'c' } }), true);
  assert.equal(isComplete({ style: 'x', cast: { keeper: 'a', hero: 'b' } }), false);
  assert.equal(isComplete({ style: '', cast: { keeper: 'a', hero: 'b', companion: 'c' } }), false);
  const l = toLook({ id: 3, key: 'k', label: 'L', style: 's', cast: { hero: 'h' }, favorite: 1, weight: '2', source_type: 'upload' });
  assert.deepEqual(l, { id: 3, key: 'k', label: 'L', style: 's', cast: { keeper: '', hero: 'h', companion: '' }, favorite: true, weight: 2, sourceType: 'upload', signature: [], backdrop: '', colorRule: '', palette: [], subjectCount: null, sceneMode: 'subject', material: '', motionSignature: '', movement: '' });
  // The style lock rides along from the analysis (2026-09-15).
  const locked = toLook({ key: 'k', label: 'L', style: 's', cast: CARD.cast, analysis: { signature: ['coated in paint', ''], backdrop: 'a pale wall', color_rule: 'two colours', palette: ['#ff0000'] } });
  assert.deepEqual(locked.signature, ['coated in paint']);
  assert.equal(locked.backdrop, 'a pale wall');
  assert.equal(locked.colorRule, 'two colours');
  assert.deepEqual(locked.palette, ['#ff0000']);
});

// --- analyst -------------------------------------------------------------------

test('normalizeCard: guarantees "digital art", scrubs placement/meta words, rejects an incomplete cast', () => {
  const card = normalizeCard({
    ...CARD,
    style: 'moody billboard poster art of a framed canvas city',
    cast: { keeper: 'a colossal sign-eating whale', hero: 'a panel-winged moth', companion: 'a pod of tiny lanterns' },
    palette: ['ff0000', '#00ff00', 'nope', '#0000ff'],
    confidence: 7,
  });
  assert.match(card.style, /digital art/);
  assert.doesNotMatch(card.style, DOMAIN_TERMS);
  assert.doesNotMatch(card.style, META_TERMS);
  for (const v of Object.values(card.cast)) { assert.doesNotMatch(v, DOMAIN_TERMS); assert.doesNotMatch(v, META_TERMS); }
  assert.deepEqual(card.analysis.palette, ['#ff0000', '#00ff00', '#0000ff']);
  assert.equal(card.analysis.confidence, 1);
  assert.equal(normalizeCard({ ...CARD, cast: { keeper: 'a', hero: 'b' } }), null);
  assert.equal(normalizeCard({ ...CARD, style: '' }), null);
  assert.equal(normalizeCard(null), null);
  assert.equal(scrub('a poster of a sign  on a billboard'), 'a print of a scene on a scene');
});

// --- links ---------------------------------------------------------------------

test('instagram links: canonical form, media choice, and the honest refusal without a token', async () => {
  assert.equal(canonicalInstagramUrl('https://instagram.com/reels/AbC-12_/?igsh=xyz'), 'https://www.instagram.com/reel/AbC-12_/');
  assert.equal(canonicalInstagramUrl('https://www.instagram.com/p/XYZ/'), 'https://www.instagram.com/p/XYZ/');
  assert.equal(canonicalInstagramUrl('https://example.com/p/XYZ/'), null);
  assert.equal(isInstagramUrl('https://www.instagram.com/tv/abc'), true);

  assert.deepEqual(pickInstagramMedia({ videoUrl: 'v.mp4', displayUrl: 'd.jpg', caption: 'c' }), { url: 'v.mp4', kind: 'video', caption: 'c' });
  assert.deepEqual(pickInstagramMedia({ displayUrl: 'd.jpg' }), { url: 'd.jpg', kind: 'image', caption: '' });
  assert.deepEqual(pickInstagramMedia({ childPosts: [{ displayUrl: 'c1.jpg' }, { videoUrl: 'c2.mp4' }] }), { url: 'c1.jpg', kind: 'image', caption: '' });
  assert.equal(pickInstagramMedia({}), null);

  const prev = config.styles.apifyToken;
  config.styles.apifyToken = '';
  try {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'wae-link-'));
    await assert.rejects(
      fetchReference({ url: 'https://www.instagram.com/reel/AbC/', outDir: dir }),
      (e) => e.code === 'link_unsupported' && /screenshot/i.test(e.message),
    );
    await assert.rejects(fetchReference({ url: 'not a link', outDir: dir }), (e) => e.code === 'bad_link');
    await rm(dir, { recursive: true, force: true });
  } finally { config.styles.apifyToken = prev; }
});

test('instagram links with a token: the scraper is asked for the post and its media is downloaded', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wae-link-'));
  const png = await readFile(await makePng(dir));
  const prev = config.styles.apifyToken;
  config.styles.apifyToken = 'test-token';
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('api.apify.com')) {
      return new Response(JSON.stringify([{ displayUrl: 'https://cdn.example/x.jpg', caption: 'riso print #risograph' }]), { status: 200 });
    }
    return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
  };
  try {
    const got = await fetchReference({ url: 'https://instagram.com/p/AbC/', outDir: dir, fetchImpl });
    assert.equal(got.kind, 'image');
    assert.equal(got.caption, 'riso print #risograph');
    assert.equal(got.sourceUrl, 'https://www.instagram.com/p/AbC/');
    assert.match(got.filename, /\.png$/);
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.directUrls, ['https://www.instagram.com/p/AbC/']);
    assert.ok(!calls[0].url.includes('test-token=') && calls[0].url.includes('token=test-token'));
  } finally {
    config.styles.apifyToken = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a plain web page link is refused with the "save the picture" hint', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wae-link-'));
  const fetchImpl = async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await assert.rejects(fetchReference({ url: 'https://example.com/page', outDir: dir, fetchImpl }), (e) => e.code === 'link_unsupported');
  await rm(dir, { recursive: true, force: true });
});

// --- frames --------------------------------------------------------------------

test('motionSignature classifies scene-score streams', () => {
  assert.equal(motionSignature([]).energy, 'unknown');
  assert.equal(motionSignature([0.001, 0.002, 0.003]).energy, 'slow');
  assert.equal(motionSignature([0.03, 0.04, 0.05]).energy, 'lively');
  assert.equal(motionSignature([0.2, 0.3, 0.4, 0.5, 0.35]).energy, 'kinetic');
  assert.match(motionSignature([0.2, 0.3, 0.4, 0.5, 0.35]).description, /cut-heavy/);
  const args = buildSampleArgs({ input: 'in.mp4', outPattern: 'f%02d.jpg', count: 6, durationS: 12 });
  assert.ok(args.join(' ').includes('fps=6/12'));
  assert.ok(args.includes('6'));
  const one = buildSampleArgs({ input: 'in.png', outPattern: 'f%02d.jpg', count: 1, durationS: null });
  assert.ok(one.includes('-frames:v') && one.includes('1'));
});

test('extractReference: a still yields one frame; a 4s clip yields 4 frames + a measured motion signature', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wae-frames-'));
  try {
    const png = await makePng(dir);
    const still = await extractReference({ input: png, outDir: path.join(dir, 'a'), filename: 'ref.png' });
    assert.equal(still.frames.length, 1);
    assert.equal(still.isVideo, false);
    assert.equal(still.motion.energy, 'unknown');
    assert.ok(still.thumbnail.endsWith('thumb.jpg'));

    const mp4 = await makeMp4(dir, 'ref.mp4', 4);
    const clip = await extractReference({ input: mp4, outDir: path.join(dir, 'b'), filename: 'ref.mp4', maxFrames: 12 });
    assert.equal(clip.isVideo, true);
    assert.equal(clip.frames.length, 4);
    assert.ok(['slow', 'lively', 'kinetic'].includes(clip.motion.energy), clip.motion.energy);
    assert.equal(clip.width, 320);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// --- ingest --------------------------------------------------------------------

test('slugify makes a stable key', () => {
  assert.equal(slugify('Riso Jungle!! (Scott)'), 'riso_jungle_scott');
  assert.equal(slugify(''), '');
});

test('ingest from an upload: row is analyzing immediately, then ready with card, frames, thumbnail and a preview', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const png = await makePng(base, 'scott.png');
    let hints;
    const analyze = async ({ frames, hints: h }) => { hints = { frames: frames.length, ...h }; return normalizeCard(CARD); };
    const { style, done } = await ingestStyle({
      name: 'Riso Jungle', source: { kind: 'file', path: png, filename: 'scott.png' }, createdBy: 'scott@wow',
      deps: { repo, store, providers, analyze },
    });
    assert.equal(style.status, 'analyzing');
    assert.equal(style.key, 'riso_jungle');
    assert.equal(style.source_type, 'upload');
    assert.equal(style.enabled, true, 'a new style joins the pool automatically');

    const final = await done;
    assert.equal(final.status, 'ready');
    assert.equal(final.label, 'Riso Jungle', "the reviewer's name wins over the analyst's");
    assert.equal(final.style, CARD.style);
    assert.deepEqual(final.cast, CARD.cast);
    assert.equal(final.frame_keys.length, 1);
    assert.ok(final.thumbnail_key && final.source_key && final.preview_key && final.preview_thumb_key);
    assert.equal(final.analysis.stage, 'done');
    assert.equal(final.analysis.medium, 'risograph');
    assert.equal(final.analysis.preview_cost_usd, 0, 'fixture previews are free');
    assert.equal(hints.frames, 1);
    assert.equal(hints.name, 'Riso Jungle');
    // Files really landed in the store.
    assert.ok((await store.getBuffer(final.preview_key)).length > 0);
    assert.ok((await store.getBuffer(final.thumbnail_key)).length > 0);

    // The preview prompt is a real still prompt in this style with this cast.
    assert.match(final.analysis.preview_prompt, /risograph-print jungle/);
    assert.match(final.analysis.preview_prompt, /halftone jaguar/);
    assert.doesNotMatch(final.analysis.preview_prompt, DOMAIN_TERMS);

    // A second style with the same name gets a distinct key.
    const again = await ingestStyle({ name: 'Riso Jungle', source: { kind: 'file', path: png, filename: 'scott.png' }, deps: { repo, store, providers, analyze } });
    assert.equal(again.style.key, 'riso_jungle_2');
    await again.done;

    // It now rolls in the pool alongside the built-ins.
    const lib = await loadLibrary(repo);
    assert.equal(lib.pool.length, STYLE_POOL.length + 2);
    assert.ok(lib.byKey.has('riso_jungle'));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('ingest without an analyst: a failed row that keeps its frames, completed by hand, then previewable', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const mp4 = await makeMp4(base, 'reel.mp4', 3);
    const { done } = await ingestStyle({
      name: 'Mystery Reel', source: { kind: 'file', path: mp4, filename: 'reel.mp4' },
      deps: { repo, store, providers, analyze: async () => null },
    });
    const failed = await done;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /by hand/);
    assert.equal(failed.frame_keys.length, 3);
    assert.ok(failed.thumbnail_key);
    assert.equal(failed.analysis.source.isVideo, true);
    assert.ok(!(await loadLibrary(repo)).byKey.has('mystery_reel'), 'a failed style never rolls');

    await assert.rejects(previewStyle({ styleId: failed.id, deps: { repo, store, providers } }), /needs a style sentence/);
    await repo.updateStyle(failed.id, { style: CARD.style, cast: CARD.cast, status: 'ready', error: null });
    const previewed = await previewStyle({ styleId: failed.id, deps: { repo, store, providers } });
    assert.ok(previewed.preview_key);
    assert.ok((await loadLibrary(repo)).byKey.has('mystery_reel'));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('ingest from a link: the fetched reference is analyzed and the canonical URL is stored', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const png = await makePng(base, 'ig.png');
    const fetchReferenceStub = async ({ outDir }) => {
      const dest = path.join(outDir, 'source.png');
      await execFileP('cp', [png, dest]);
      return { path: dest, filename: 'source.png', kind: 'image', caption: 'risograph', sourceUrl: 'https://www.instagram.com/p/AbC/' };
    };
    const { style, done } = await ingestStyle({
      name: '', source: { kind: 'link', url: 'https://instagram.com/p/AbC/?igsh=1' },
      deps: { repo, store, providers, analyze: async () => normalizeCard(CARD), fetchReference: fetchReferenceStub },
    });
    assert.equal(style.source_type, 'link');
    const final = await done;
    assert.equal(final.status, 'ready');
    assert.equal(final.label, 'Riso Jungle', "no name given → the analyst's label");
    assert.equal(final.source_url, 'https://www.instagram.com/p/AbC/');
    assert.equal(final.analysis.caption, 'risograph');
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('ingest: a bad link or empty source is refused before any row exists', async () => {
  const repo = createMemoryRepo();
  await assert.rejects(ingestStyle({ name: 'x', source: { kind: 'link', url: 'nope' }, deps: { repo } }), (e) => e.code === 'bad_link');
  await assert.rejects(ingestStyle({ name: 'x', source: null, deps: { repo } }), (e) => e.code === 'bad_source');
  assert.equal((await repo.listStyles()).length, 0);
});

// --- generation with picks ----------------------------------------------------

test('runWeek with picks: a named style is worn by its slot, "favorites" stays inside favourites, random fills the rest — all rows carry style_key', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    await ensureBuiltins(repo);
    const deco = await repo.getStyleByKey('art_deco');
    await repo.updateStyle(deco.id, { favorite: true });
    const spectacularOnly = SURFACES.filter((s) => s.key === 'spectacular');
    const { runId } = await runWeek({
      weekOf: '2026-09-14', triggeredBy: 'test',
      styles: { spectacular: { 1: 'cyberpunk', 2: 'favorites', 3: 'random' } },
      deps: { repo, store, providers, surfaces: spectacularOnly, optionsPerSurface: 3, duration: 1 },
    });
    const stills = await repo.listArtworks(runId);
    assert.equal(stills.length, 3);
    assert.equal(stills.filter((a) => a.style_key).length, 3, 'every design records its style key');
    const framed = stills.find((a) => /matte-black frame/.test(a.prompt));
    assert.equal(framed.style_key, 'cyberpunk');
    assert.equal(framed.theme_label, 'Cyberpunk');
    assert.match(framed.prompt, /cyberpunk digital art/);
    assert.ok(stills.some((a) => a.style_key === 'art_deco'), 'the favourites slot wore the only favourite');
    assert.equal(new Set(stills.map((a) => a.style_key)).size, 3, 'three worlds');
    // Usage stats see it.
    const usage = await repo.styleUsage();
    assert.equal(usage.cyberpunk.used, 1);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('a style Scott added from a reference is generated exactly like a built-in: still + motion name its cast', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const png = await makePng(base, 'scott.png');
    const { done } = await ingestStyle({ name: 'Riso Jungle', source: { kind: 'file', path: png, filename: 'scott.png' }, deps: { repo, store, providers, analyze: async () => normalizeCard(CARD) } });
    await done;
    const single = SURFACES.filter((s) => s.key === 'eon_single');
    const { runId } = await runWeek({
      weekOf: '2026-09-14', triggeredBy: 'test', styles: { eon_single: { 1: 'riso_jungle' } },
      deps: { repo, store, providers, surfaces: single, optionsPerSurface: 1, duration: 1 },
    });
    const [row] = await repo.listArtworks(runId);
    assert.equal(row.style_key, 'riso_jungle');
    assert.equal(row.theme_label, 'Riso Jungle');
    assert.match(row.prompt, /two-ink toucan/);
    assert.match(row.motion_prompt, /two-ink toucan/);
    assert.doesNotMatch(row.prompt, DOMAIN_TERMS);
    assert.doesNotMatch(row.motion_prompt, META_TERMS);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('replace / add / replace-one honour a picked style and otherwise avoid what the sign already wears', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const single = SURFACES.filter((s) => s.key === 'eon_single');
    const deps = { repo, store, providers, surfaces: single, optionsPerSurface: 3, duration: 1 };
    const { runId } = await runWeek({ weekOf: '2026-09-14', triggeredBy: 'test', deps });
    const before = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still');
    const worn = new Set(before.map((a) => a.style_key));
    assert.equal(worn.size, 3);

    // Add one with a pick.
    await addStills({ runId, surfaceKey: 'eon_single', count: 1, styleKey: 'papercraft', deps });
    let rows = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still' && a.status !== 'superseded');
    assert.equal(rows.length, 4);
    assert.equal(rows.at(-1).style_key, 'papercraft');

    // Add one at random: never repeats a sibling.
    await addStills({ runId, surfaceKey: 'eon_single', count: 1, deps });
    rows = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still' && a.status !== 'superseded');
    assert.equal(new Set(rows.map((a) => a.style_key)).size, 5, 'five designs, five worlds');

    // Replace ONE with a pick, then one at random (which must avoid its own old look and siblings).
    const target = rows[0];
    await regenerateStill({ artworkId: target.id, styleKey: 'nordic_myth', deps });
    rows = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still' && a.status !== 'superseded');
    assert.ok(rows.some((a) => a.style_key === 'nordic_myth'));
    const victim = rows.find((a) => a.style_key === 'nordic_myth');
    await regenerateStill({ artworkId: victim.id, deps });
    rows = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still' && a.status !== 'superseded');
    assert.equal(new Set(rows.map((a) => a.style_key)).size, rows.length, 'still all distinct');
    assert.ok(!rows.some((a) => a.style_key === 'nordic_myth'), 'the replaced look is not handed straight back');

    // Replace-unsaved with one key for every slot is allowed (explicit choice).
    await regenerateStills({ runId, surfaceKey: 'eon_single', styleKey: 'solarpunk', deps });
    rows = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still' && a.status !== 'superseded');
    assert.ok(rows.every((a) => a.style_key === 'solarpunk'));
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('next batch avoids last batch\'s looks for the same sign (pool permitting)', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { base, repo, store } = await harness();
  try {
    const single = SURFACES.filter((s) => s.key === 'eon_single');
    const deps = { repo, store, providers, surfaces: single, optionsPerSurface: 3, duration: 1 };
    const a = await runWeek({ weekOf: '2026-09-14', triggeredBy: 'test', deps });
    const b = await runWeek({ weekOf: '2026-09-14', triggeredBy: 'test', deps });
    const wornA = new Set((await repo.listArtworks(a.runId)).map((r) => r.style_key));
    const wornB = (await repo.listArtworks(b.runId)).map((r) => r.style_key);
    assert.equal(wornB.length, 3);
    for (const k of wornB) assert.ok(!wornA.has(k), `${k} came straight back`);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('spend counts live style previews (and ignores fixture ones)', async () => {
  const repo = createMemoryRepo();
  const now = new Date().toISOString();
  await repo.insertStyle({ key: 'p1', label: 'P1', style: 's', cast: {}, analysis: { preview_costs_usd: [{ at: now, usd: 0.03 }, { at: now, usd: 0 }, { at: '2020-01-01T00:00:00Z', usd: 0.03 }] } });
  const spend = await computeSpend({ repo });
  assert.deepEqual(spend.stylePreviews, { count: 1, usd: 0.03 });
  assert.equal(spend.totalUsd, 0.03);
});

test('buildStillPrompt/buildMotionPrompt accept a resolved look and ignore the roll', () => {
  const look = toLook({ key: 'k', label: 'K', style: 'papercut storybook digital art — layered paper', cast: CARD.cast });
  for (const style of ['frame_break', 'eon_connected', 'eon_single']) {
    for (const option of [1, 2, 3]) {
      const p = buildStillPrompt({ style, specKey: 'x', option, weekOf: 'w', look });
      assert.match(p, /papercut storybook digital art/);
      const m = buildMotionPrompt({ style, specKey: 'x', option, weekOf: 'w', look });
      assert.match(m, /toucan|jaguar|tree frog/);
    }
  }
});

// --- the style lock (2026-09-15) ------------------------------------------------

test('style lock: a card with a signature writes its rules, backdrop and colour count into every still; built-ins are untouched', () => {
  const locked = toLook({
    key: 'clash', label: 'Explosive Color Clash', style: 'high-speed studio photography of liquid paint — digital art',
    cast: { keeper: 'a colossal paint-dipped bison', hero: 'a paint-coated hare mid-leap', companion: 'a tiny paint-dipped beetle' },
    analysis: {
      signature: ['every object is coated in thick drippy paint', 'macro close-up: subjects dominate the frame'],
      backdrop: 'plain pastel lavender studio wall',
      color_rule: 'two saturated colours collide per scene',
      palette: ['#0052A4', '#F2B134', '#F23005', '#84C441', '#F25294'],
    },
  });
  for (const style of ['frame_break', 'eon_connected', 'eon_single']) {
    for (const option of [1, 2, 3]) {
      const p = buildStillPrompt({ style, specKey: 'x', option, weekOf: 'w', look: locked });
      assert.match(p, /These rules define the look and override any other direction here: every object is coated in thick drippy paint; macro close-up/);
      assert.match(p, /the backdrop is plain pastel lavender studio wall/);
      // The colour rule says TWO, so exactly two palette colours are named — and the dark-background demand yields.
      assert.match(p, /this scene uses only [a-z -]+ and [a-z -]+, nothing else/);
      assert.doesNotMatch(p, /deep, dark background/);
      assert.match(p, /readable from far away/);
      // "creatures, people" creative freedom gives way to freedom of subject only.
      assert.doesNotMatch(p, /creatures, people, living objects/);
      assert.doesNotMatch(p, DOMAIN_TERMS);
      assert.doesNotMatch(p, META_TERMS);
    }
  }
  // Siblings get different colour pairs (rotated by option).
  const pair = (o) => /uses only ([a-z -]+) and ([a-z -]+), nothing else/.exec(buildStillPrompt({ style: 'eon_single', specKey: 'x', option: o, weekOf: 'w', look: locked })).slice(1);
  assert.notDeepEqual(pair(1), pair(2));
  // A built-in has no lock: the classic clauses stay exactly as they were.
  const plain = toLook({ key: 'k', label: 'K', style: 'papercut storybook digital art', cast: CARD.cast });
  const p = buildStillPrompt({ style: 'frame_break', specKey: 'x', option: 2, weekOf: 'w', look: plain });
  assert.doesNotMatch(p, /These rules define the look/);
  assert.match(p, /deep, dark background/);
  assert.match(p, /full creative freedom/);
});

test('colorCountOf / paletteFor: the rule\'s count wins, otherwise up to five', async () => {
  const { colorCountOf, paletteFor } = await import('../src/services/generation/prompts.js');
  assert.equal(colorCountOf('two saturated colours per scene'), 2);
  assert.equal(colorCountOf('3 flat inks'), 3);
  assert.equal(colorCountOf('full rainbow spectrum everywhere'), null);
  const pal = ['#1', '#2', '#3', '#4', '#5', '#6'];
  assert.deepEqual(paletteFor({ palette: pal, colorRule: 'two colours' }, 1), ['#1', '#2']);
  assert.deepEqual(paletteFor({ palette: pal, colorRule: 'two colours' }, 2), ['#2', '#3']);
  assert.deepEqual(paletteFor({ palette: pal, colorRule: 'rainbow' }, 1), ['#1', '#2', '#3', '#4', '#5']);
  assert.deepEqual(paletteFor({ palette: [], colorRule: 'two' }, 1), []);
});

test('normalizeCard keeps the signature, backdrop and colour rule (scrubbed)', () => {
  const card = normalizeCard({ ...CARD, signature: ['coated in paint like a poster', '', 'two colours'], backdrop: 'a plain sign wall', color_rule: 'two flat colours on a canvas' });
  assert.deepEqual(card.analysis.signature, ['coated in paint like a print', 'two colours']);
  assert.equal(card.analysis.backdrop, 'a plain scene wall');
  assert.equal(card.analysis.color_rule, 'two flat colours on a surface');
  assert.deepEqual(normalizeCard(CARD).analysis.signature, []);
});

test('reanalyzeStyle: rewrites the card from the stored frames, keeps the name, paints a new preview; refuses built-ins', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const { reanalyzeStyle } = await import('../src/services/styles/ingest.js');
  const { base, repo, store } = await harness();
  try {
    const mp4 = await makeMp4(base, 'reel.mp4', 3);
    const first = normalizeCard(CARD);
    const { done } = await ingestStyle({ name: 'Scott Reel', source: { kind: 'file', path: mp4, filename: 'reel.mp4' }, deps: { repo, store, providers, analyze: async () => first } });
    const v1 = await done;
    assert.equal(v1.status, 'ready');
    const previewBefore = v1.preview_key;

    let seenFrames = 0;
    const second = normalizeCard({ ...CARD, label: 'Analyst Name', style: 'paint-dipped studio digital art — two flat colours', signature: ['coated in thick paint'], backdrop: 'a pale wall', color_rule: 'two colours' });
    const v2 = await reanalyzeStyle({ styleId: v1.id, deps: { repo, store, providers, analyze: async ({ frames, hints }) => { seenFrames = frames.length; assert.equal(hints.name, 'Scott Reel'); assert.equal(hints.isVideo, true); return second; } } });
    assert.equal(seenFrames, 3, 'the stored frames were handed to the analyst');
    assert.equal(v2.status, 'ready');
    assert.equal(v2.label, 'Scott Reel', 'the reviewer\'s name survives');
    assert.match(v2.style, /paint-dipped/);
    assert.deepEqual(v2.analysis.signature, ['coated in thick paint']);
    assert.ok(v2.analysis.reanalyzed_at);
    assert.notEqual(v2.preview_key, previewBefore, 'a fresh preview was painted');
    assert.match(v2.analysis.preview_prompt, /These rules define the look/);
    assert.equal(v2.frame_keys.length, 3, 'frames kept');

    // A failed re-analysis leaves a usable card usable.
    const v3 = await reanalyzeStyle({ styleId: v1.id, deps: { repo, store, providers, analyze: async () => null } });
    assert.equal(v3.status, 'ready');
    assert.match(v3.error, /by hand/);
    assert.match(v3.style, /paint-dipped/);

    await ensureBuiltins(repo);
    const cyber = await repo.getStyleByKey('cyberpunk');
    await assert.rejects(reanalyzeStyle({ styleId: cyber.id, deps: { repo, store, providers } }), (e) => e.code === 'builtin');
  } finally { await rm(base, { recursive: true, force: true }); }
});

test('missingFields names exactly what an incomplete analyst answer lacks', async () => {
  const { missingFields } = await import('../src/services/styles/analyze.js');
  assert.deepEqual(missingFields(null), ['everything']);
  assert.deepEqual(missingFields({ style: 'x', cast: { keeper: 'a', hero: 'b', companion: 'c' } }), []);
  assert.deepEqual(missingFields({ style: '', cast: { keeper: 'a', hero: '', companion: 'c' } }), ['style', 'cast.hero']);
  assert.deepEqual(missingFields({}), ['style', 'cast.keeper', 'cast.hero', 'cast.companion']);
});

test('colorName turns palette hex into the plain names the painter obeys', async () => {
  const { colorName } = await import('../src/services/generation/prompts.js');
  assert.equal(colorName('#F2B134'), 'golden yellow');
  assert.equal(colorName('#F23005'), 'vermilion orange-red');
  assert.equal(colorName('#0052A4'), 'cobalt blue');
  assert.equal(colorName('#84C441'), 'lime green');
  assert.equal(colorName('#F25294'), 'crimson pink');
  assert.equal(colorName('#ffffff'), 'white');
  assert.equal(colorName('#101010'), 'black');
  assert.equal(colorName('nope'), 'nope');
});

test('subject count: a one- or two-subject look trims the spectacular ensemble; the crowd clauses are gone', async () => {
  const { subjectsFor, buildSpectacularArcPrompt, buildClosingStillPrompt } = await import('../src/services/generation/prompts.js');
  const base = {
    key: 'clash', label: 'Explosive Color Clash', style: 'liquid paint digital art',
    cast: { keeper: 'a colossal paint-dipped bison', hero: 'a paint-coated hare mid-leap', companion: 'a tiny paint-dipped beetle' },
  };
  const one = toLook({ ...base, analysis: { signature: ['coated in paint'], backdrop: 'a pale wall', subject_count: 1 } });
  const two = toLook({ ...base, analysis: { signature: ['coated in paint'], backdrop: 'a pale wall', subject_count: 2 } });
  const many = toLook({ ...base, analysis: { signature: ['coated in paint'], backdrop: 'a pale wall', subject_count: 'many' } });
  const plain = toLook(base);
  assert.equal(one.subjectCount, 1); assert.equal(two.subjectCount, 2); assert.equal(many.subjectCount, null); assert.equal(plain.subjectCount, null);
  assert.deepEqual(subjectsFor(one), ['a paint-coated hare mid-leap']);
  assert.deepEqual(subjectsFor(two), ['a colossal paint-dipped bison', 'a paint-coated hare mid-leap']);
  assert.equal(subjectsFor(many).length, 3);
  assert.equal(subjectsFor(plain).length, 3);

  for (const option of [1, 2, 3]) {
    const p1 = buildStillPrompt({ style: 'frame_break', specKey: 'x', option, weekOf: 'w', look: one });
    assert.match(p1, /exactly one living subject: a paint-coated hare mid-leap — colossal in frame/);
    assert.match(p1, /exactly one living subject in the frame, never a crowd/);
    assert.doesNotMatch(p1, /bison|beetle/, 'the other two creatures never appear');
    assert.doesNotMatch(p1, /ensemble|creative freedom|every character distinct/);
    assert.doesNotMatch(p1, DOMAIN_TERMS); assert.doesNotMatch(p1, META_TERMS);
    if (option === 1) assert.match(p1, /matte-black frame/, 'the framed track keeps its border');

    const p2 = buildStillPrompt({ style: 'frame_break', specKey: 'x', option, weekOf: 'w', look: two });
    assert.match(p2, /exactly two living subjects: a colossal paint-dipped bison and a paint-coated hare mid-leap/);
    assert.doesNotMatch(p2, /beetle|ensemble|creative freedom/);
    assert.match(p2, /about to collide/);

    // The full ensemble is untouched for a many-subject or unlocked look.
    for (const l of [many, plain]) {
      const p3 = buildStillPrompt({ style: 'frame_break', specKey: 'x', option, weekOf: 'w', look: l });
      assert.match(p3, /ensemble of characters: a colossal paint-dipped bison, a paint-coated hare mid-leap and a tiny paint-dipped beetle/);
    }
  }
  // Template story and closing still follow the count too.
  const s1 = buildSpectacularArcPrompt({ specKey: 'x', option: 2, weekOf: 'w', framed: false, look: one });
  assert.match(s1, /One journey with real stakes/); assert.doesNotMatch(s1, /bison|beetle/);
  const s2 = buildSpectacularArcPrompt({ specKey: 'x', option: 2, weekOf: 'w', framed: false, look: two });
  assert.match(s2, /A collision with real stakes/); assert.doesNotMatch(s2, /beetle/);
  const s3 = buildSpectacularArcPrompt({ specKey: 'x', option: 2, weekOf: 'w', framed: false, look: plain });
  assert.match(s3, /A chase with real stakes/); assert.match(s3, /beetle/);
  const c1 = buildClosingStillPrompt({ style: 'frame_break', specKey: 'x', option: 1, weekOf: 'w', look: one });
  assert.doesNotMatch(c1, /bison|beetle/);
  // The motion prompt for the spectacular reads the same count.
  const m1 = buildMotionPrompt({ style: 'frame_break', specKey: 'x', option: 2, weekOf: 'w', look: one });
  assert.doesNotMatch(m1, /bison|beetle/);
  // normalizeCard accepts 1/2/3/"many".
  assert.equal(normalizeCard({ ...CARD, subject_count: 2 }).analysis.subject_count, 2);
  assert.equal(normalizeCard({ ...CARD, subject_count: 'many' }).analysis.subject_count, 'many');
  assert.equal(normalizeCard(CARD).analysis.subject_count, null);
});

test('material looks: the substance leads the prompt, subjects are formed of it, built-ins untouched', async () => {
  const { isMaterial } = await import('../src/services/generation/prompts.js');
  const base = { key: 'clash', label: 'Explosive Color Clash', style: 'liquid paint digital art', cast: { keeper: 'a colossal octopus of blue paint', hero: 'a cheetah of orange paint', companion: 'a hummingbird of cyan paint' } };
  const mat = toLook({ ...base, analysis: { signature: ['thick glossy paint coats every surface'], backdrop: 'a pale wall', scene_mode: 'material', material: 'thick glossy wet acrylic paint', subject_count: 2 } });
  const sub = toLook({ ...base, analysis: { signature: ['cel-shaded'], backdrop: 'a pale wall', scene_mode: 'subject', material: '', subject_count: 2 } });
  assert.equal(mat.sceneMode, 'material'); assert.equal(mat.material, 'thick glossy wet acrylic paint');
  assert.equal(sub.sceneMode, 'subject'); assert.equal(sub.material, '');
  assert.equal(isMaterial(mat), true); assert.equal(isMaterial(sub), false); assert.equal(isMaterial(toLook(base)), false);
  for (const style of ['frame_break', 'eon_connected', 'eon_single']) {
    for (const option of [1, 2, 3]) {
      const p = buildStillPrompt({ style, specKey: 'x', option, weekOf: 'w', look: mat });
      assert.match(p, /The entire picture is thick glossy wet acrylic paint, edge to edge/);
      assert.match(p, /SURFACE of the thick glossy wet acrylic paint is the subject/);
      assert.match(p, /formed entirely out of thick glossy wet acrylic paint, not wearing it/);
      assert.doesNotMatch(p, DOMAIN_TERMS); assert.doesNotMatch(p, META_TERMS);
      if (style === 'frame_break') {
        assert.match(p, /Rising out of the thick glossy wet acrylic paint are two forms, themselves made of it: a colossal octopus of blue paint and a cheetah of orange paint/);
        assert.doesNotMatch(p, /hummingbird|ensemble/);
        assert.match(p, /the thick glossy wet acrylic paint itself heaves, flows, splashes/);
        if (option === 1) assert.match(p, /matte-black frame/);
      }
      const q = buildStillPrompt({ style, specKey: 'x', option, weekOf: 'w', look: sub });
      assert.doesNotMatch(q, /entire picture is|formed entirely out of/);
    }
  }
  const plain = buildStillPrompt({ style: 'frame_break', specKey: 'x', option: 2, weekOf: 'w', look: toLook(base) });
  assert.doesNotMatch(plain, /entire picture is|Rising out of/);
  assert.match(plain, /ensemble of characters/);
  // normalizeCard: mode + material; material is dropped for subject looks.
  assert.equal(normalizeCard({ ...CARD, scene_mode: 'material', material: 'coloured smoke' }).analysis.material, 'coloured smoke');
  assert.equal(normalizeCard({ ...CARD, scene_mode: 'subject', material: 'coloured smoke' }).analysis.material, '');
  assert.equal(normalizeCard(CARD).analysis.scene_mode, 'subject');
});

// --- GPT Image 2.5 painter (2026-09-15) --------------------------------------

test('fitDimsGpt: aspect capped at 3:1, long edge 3840, pixel budget, multiples of 16', async () => {
  const { fitDimsGpt } = await import('../src/services/generation/gptimage.js');
  const spec = fitDimsGpt(4096, 1132); // the spectacular: 3.62:1 → 3:1
  assert.equal(spec.aspectCapped, true);
  assert.ok(spec.width / spec.height <= 3.0001, `aspect ${spec.width / spec.height}`);
  assert.ok(spec.width <= 3840 && spec.width % 16 === 0 && spec.height % 16 === 0);
  const con = fitDimsGpt(4096, 1638); // EON connected 2.5:1 → fits, scaled to the edge cap
  assert.equal(con.aspectCapped, false);
  assert.ok(Math.abs(con.width / con.height - 2.5) < 0.05);
  assert.ok(con.width <= 3840 && con.width * con.height <= 8294400);
  const single = fitDimsGpt(3200, 3840); // EON single: over the pixel budget → scaled down, aspect kept
  assert.equal(single.aspectCapped, false);
  assert.ok(single.width * single.height <= 8294400 && single.width * single.height >= 655360);
  assert.ok(Math.abs(single.width / single.height - 3200 / 3840) < 0.02);
  const tiny = fitDimsGpt(200, 100);
  assert.ok(tiny.width * tiny.height >= 655360, 'tiny requests are lifted to the pixel floor');
  assert.ok(tiny.width % 16 === 0 && tiny.height % 16 === 0);
});

// The style PREVIEW asks for 2048x566 (3.62:1). Capped to 3:1 that is
// 2048x682.7, and snapping the height DOWN to a multiple of 16 gave 2048x672 =
// 3.05:1 — over the cap, rejected by the API. No style added after the
// painter switch got its "on the sign" preview (19 of 20 by 2026-11-27).
test('fitDimsGpt: snapping never pushes a capped size back over 3:1 (the style preview bug)', async () => {
  const { fitDimsGpt, GPT_IMAGE_LIMITS: L } = await import('../src/services/generation/gptimage.js');
  const preview = fitDimsGpt(2048, 566);
  assert.equal(preview.aspectCapped, true);
  assert.ok(preview.width / preview.height <= L.maxAspect, `preview ${preview.width}x${preview.height} = ${(preview.width / preview.height).toFixed(3)}:1`);
  assert.deepEqual([preview.width, preview.height], [2048, 688]);
  // Every size the engine could plausibly ask for, wide and tall.
  for (let w = 640; w <= 4096; w += 112) {
    for (const ratio of [3.01, 3.2, 3.62, 4, 6]) {
      for (const [ww, hh] of [[w, Math.round(w / ratio)], [Math.round(w / ratio), w]]) {
        const d = fitDimsGpt(ww, hh);
        const aspect = Math.max(d.width / d.height, d.height / d.width);
        assert.ok(aspect <= L.maxAspect, `${ww}x${hh} -> ${d.width}x${d.height} is ${aspect.toFixed(3)}:1`);
        assert.ok(d.width % L.step === 0 && d.height % L.step === 0);
        assert.ok(Math.max(d.width, d.height) <= L.maxEdge + L.step, `${ww}x${hh} -> ${d.width}x${d.height} long edge`);
        assert.ok(d.width * d.height >= L.minPixels && d.width * d.height <= L.maxPixels, `${ww}x${hh} -> ${d.width}x${d.height} pixel budget`);
      }
    }
  }
});

test('gptImageCostUsd tracks fal\'s published high-quality points and scales by quality', async () => {
  const { gptImageCostUsd } = await import('../src/services/generation/falPricing.js');
  assert.ok(Math.abs(gptImageCostUsd({ width: 3840, height: 2160, quality: 'high' }) - 0.1002) < 0.005);
  assert.ok(Math.abs(gptImageCostUsd({ width: 1920, height: 1080, quality: 'high' }) - 0.0395) < 0.003);
  assert.ok(gptImageCostUsd({ width: 1024, height: 768, quality: 'high' }) >= 0.036);
  assert.ok(Math.abs(gptImageCostUsd({ width: 3840, height: 2160, quality: 'xhigh' }) - gptImageCostUsd({ width: 3840, height: 2160, quality: 'high' }) * 2) < 0.001);
  assert.ok(gptImageCostUsd({ width: 3840, height: 1280, quality: 'xhigh' }) < 0.2, 'a spectacular still at xhigh stays well under a quarter');
});

test('live providers: GPT Image paints the stills, Seedream keeps the framed track; STILL_PROVIDER=seedream restores Seedream everywhere', async () => {
  const { getProviders } = await import('../src/services/generation/index.js');
  const prevKey = config.fal.key; const prevProv = config.stillProvider;
  config.fal.key = 'test-key';
  try {
    config.stillProvider = 'gptimage';
    const p = getProviders('live');
    assert.equal(p.still.model, 'gpt-image-2.5@fal');
    assert.equal(p.stillFramed.model, 'seedream-v4@fal');
    config.stillProvider = 'seedream';
    const q = getProviders('live');
    assert.equal(q.still.model, 'seedream-v4@fal');
    assert.equal(q.stillFramed.model, 'seedream-v4@fal');
  } finally { config.fal.key = prevKey; config.stillProvider = prevProv; }
});

test('a painter that returns a 3:1 canvas is centre-cropped to the sign\'s 3.62:1; the framed track uses stillFramed', async (t) => {
  if (!(await hasFfmpeg())) return t.skip('ffmpeg not installed');
  const ffmpeg = (await import('../src/services/ffmpeg.js')).default;
  const { fitDimsGpt } = await import('../src/services/generation/gptimage.js');
  const { base, repo, store } = await harness();
  try {
    const used = [];
    // A stand-in for GPT Image: honours the 3:1 cap like the real one.
    const capped = {
      model: 'gpt-image-2.5@fal',
      async generate({ width, height, output, prompt }) {
        const d = fitDimsGpt(width, height);
        used.push('gpt');
        const r = await stillProvider.generate({ width: d.width, height: d.height, output, prompt });
        return { ...r, model: 'fixture-gpt', width: d.width, height: d.height, costUsd: 0.12 };
      },
    };
    const framedPainter = { model: 'seedream-v4@fal', async generate(o) { used.push('seedream'); return stillProvider.generate(o); } };
    const spectacularOnly = SURFACES.filter((s) => s.key === 'spectacular');
    const { runId } = await runWeek({
      weekOf: '2026-09-15', triggeredBy: 'test',
      deps: { repo, store, providers: { mode: 'fixture', still: capped, stillFramed: framedPainter, motion: motionProvider }, surfaces: spectacularOnly, optionsPerSurface: 3, duration: 1 },
    });
    const stills = (await repo.listArtworks(runId)).filter((a) => a.stage === 'still');
    assert.equal(stills.length, 3);
    assert.deepEqual(used.sort(), ['gpt', 'gpt', 'seedream'], 'option 1 painted by the framed painter, 2 and 3 by GPT Image');
    for (const a of stills) {
      assert.equal(a.status, 'ready', a.error || '');
      const dims = await ffmpeg.probe(store.localPath(a.s3_key_final));
      const aspect = dims.width / dims.height;
      assert.ok(Math.abs(aspect - 4096 / 1132) < 0.02, `stored still is the sign's aspect (got ${aspect.toFixed(3)} from ${dims.width}x${dims.height})`);
    }
  } finally { await rm(base, { recursive: true, force: true }); }
});

// --- Style accuracy fixes (2026-11-29) ----------------------------------------
// A comparison of 11 Instagram-sourced styles against the designs painted from
// them found four faults between the style card and the painter. The cards
// below are the live ones' colour rules, palettes, materials and movement.

const accLook = (analysis, extra = {}) => toLook({
  key: 'acc', label: 'Acc', style: 'reference digital art',
  cast: { keeper: 'a colossal serpent', hero: 'a mid-sized falcon', companion: 'a small hare' },
  analysis: { signature: ['the treatment covers everything'], backdrop: 'a plain wall', ...analysis }, ...extra,
});
const SURFACES3 = [['frame_break', 'spectacular_wow1_8'], ['eon_connected', 'eon_connected_3pod'], ['eon_single', 'eon_single_pod']];

test('colorName: dull warm colours get earth names, vivid colours keep theirs', async () => {
  const { colorName } = await import('../src/services/generation/prompts.js');
  // "Organic tree demons": told to the painter as orange and scarlet, painted fiery orange.
  assert.deepEqual(['#A3574E', '#D9C4AA', '#735F4D', '#8B6651', '#4B302F'].map(colorName),
    ['muted brick red', 'beige', 'taupe', 'brown', 'dark brown']);
  assert.equal(colorName('#f1e1d0'), 'cream');
  assert.equal(colorName('#e8c5a4'), 'pale peach');
  assert.equal(colorName('#d7b8a3'), 'tan');
  assert.equal(colorName('#d6c385'), 'sand');
  assert.equal(colorName('#a13f24'), 'rust brown');
  assert.equal(colorName('#FFB6C1'), 'blush pink');
  assert.equal(colorName('#819b9a'), 'greyish cyan');
  for (const hex of ['#A3574E', '#D9C4AA', '#735F4D', '#8B6651', '#4B302F', '#f1e1d0', '#d7b8a3']) {
    assert.doesNotMatch(colorName(hex), /orange|scarlet|yellow/, `${hex} is not a bright colour`);
  }
  // Vivid colours are named exactly as before.
  assert.equal(colorName('#D98438'), 'bright orange');
  assert.equal(colorName('#F4A261'), 'bright orange');
  assert.equal(colorName('#E76F51'), 'vermilion orange-red');
  assert.equal(colorName('#7D1111'), 'deep scarlet red');
  assert.equal(colorName('#D62828'), 'scarlet red');
  assert.equal(colorName('#F4D35E'), 'golden yellow');
});

test('colorCountOf: only a count that LEADS the rule is the count', async () => {
  const { colorCountOf } = await import('../src/services/generation/prompts.js');
  assert.equal(colorCountOf('muted and grayscale tones with one accent color'), null);      // was 1
  assert.equal(colorCountOf('many vivid colors shared in one frame, swirling and interwoven'), null); // was 1
  assert.equal(colorCountOf('one accent colour over black and white'), null);
  assert.equal(colorCountOf('two to three saturated colors per scene, clashing fiercely'), 2);
  assert.equal(colorCountOf('two colors: black and white only'), 2);
  assert.equal(colorCountOf('exactly two flat colours, one per body'), 2);
  assert.equal(colorCountOf('Four dominant hues: copper and red with turquoise and gold accents'), 4);
  assert.equal(colorCountOf('five muted pastels and earthy tones per scene'), null);
});

test('sceneColours: accent, named, limited and free rules each tell the painter the right thing', async () => {
  const { sceneColours } = await import('../src/services/generation/prompts.js');
  const lock = (look, option = 1) => /colour: (.*?)\. Every character, surface/.exec(buildStillPrompt({ style: 'eon_connected', specKey: 'eon_connected_3pod', option, weekOf: 'w', look }))[1];

  // Greyscale with one accent: every design gets the greys AND the accent.
  const collage = accLook({ color_rule: 'muted and grayscale tones with one accent color', palette: ['#3A3A3A', '#B03060', '#F5F5F5', '#000000', '#878787'] });
  for (const option of [1, 2, 3]) {
    assert.deepEqual(sceneColours(collage, option), { mode: 'accent', names: ['dark grey', 'white', 'black'], accent: 'crimson pink' });
    assert.match(lock(collage, option), /the picture is dark grey, white and black, with crimson pink as its one accent colour/);
    assert.doesNotMatch(lock(collage, option), /this scene uses only/);
  }
  // A rule that names its colours is the whole instruction: no rotation under it.
  const bw = accLook({ color_rule: 'two colors: black and white only', palette: ['#000000', '#FFFFFF', '#E0E0E0', '#C0C0C0', '#A0A0A0'] });
  const red = accLook({ color_rule: 'two colors: deep rich red and stark white', palette: ['#D90429', '#E0E0E0', '#AB021C', '#FF0000', '#FFFFFF'] });
  const lacquer = accLook({ color_rule: 'Four dominant hues: copper and red with turquoise and gold accents', palette: ['#D65A1E', '#C71612', '#26AAB5', '#E6A72F', '#21100D'] });
  for (const look of [bw, red, lacquer]) for (const option of [1, 2, 3]) {
    assert.equal(sceneColours(look, option).mode, 'named');
    assert.match(lock(look, option), /only the colours this rule names, nothing else$/);
    assert.doesNotMatch(lock(look, option), /light grey/, 'no palette entry is substituted for a named colour');
  }
  // A count with no colours named still rotates the palette, exactly as before.
  const clash = accLook({ color_rule: 'two to three saturated colors per scene, clashing fiercely', palette: ['#0051ba', '#ffd700', '#ff5733', '#32cd32', '#ff69b4'] });
  assert.deepEqual(sceneColours(clash, 1), { mode: 'limited', names: ['cobalt blue', 'golden yellow'] });
  assert.deepEqual(sceneColours(clash, 2).names, ['golden yellow', 'vermilion orange-red']);
  assert.match(lock(clash, 1), /this scene uses only cobalt blue and golden yellow, nothing else$/);
  // "many … in one frame" is a free palette, never one colour.
  const many = accLook({ color_rule: 'many vivid colors shared in one frame, swirling and interwoven', palette: ['#FF4569', '#FFD700', '#8A2BE2', '#40E0D0', '#FF6347'] });
  assert.equal(sceneColours(many, 1).mode, 'free'); assert.equal(sceneColours(many, 1).names.length, 5); assert.equal(sceneColours(many, 1).muted, false);
  // Two palette entries with one name are one colour to the painter.
  const dup = accLook({ color_rule: 'many saturated, bright colors', palette: ['#FF6347', '#FFB6C1', '#FF4500', '#00CED1', '#F0E68C'] });
  assert.deepEqual(sceneColours(dup, 1).names, ['vermilion orange-red', 'blush pink', 'cyan', 'lemon yellow']);
});

test('a muted palette is told muted, and the energy boilerplate stops asking for saturated colour', async () => {
  const { buildClosingStillPrompt } = await import('../src/services/generation/prompts.js');
  const roots = accLook({ color_rule: 'limited muted colors, emphasizing reds and earth tones', palette: ['#A3574E', '#D9C4AA', '#735F4D', '#8B6651', '#4B302F'], subject_count: 'many' });
  const vivid = accLook({ color_rule: 'many saturated, bright colors', palette: ['#FF6347', '#00CED1', '#F0E68C'], subject_count: 'many' });
  for (const [style, specKey] of SURFACES3) for (const option of [1, 2, 3]) {
    const p = buildStillPrompt({ style, specKey, option, weekOf: 'w', look: roots });
    assert.match(p, /muted brick red, beige, taupe, brown, dark brown — a soft, low-saturation palette: nothing vivid, neon or glowing/);
    assert.doesNotMatch(p, /saturated color|orange|scarlet|kaleidoscopic/, `${style} ${option}`);
    assert.doesNotMatch(buildStillPrompt({ style, specKey, option, weekOf: 'w', look: vivid }), /low-saturation palette/);
  }
  const closing = buildClosingStillPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 1, weekOf: 'w', look: roots });
  assert.doesNotMatch(closing, /saturated color/);
  // The video prompt holds the muted colours instead of maxing them.
  const m = buildMotionPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 2, weekOf: 'w', look: roots });
  assert.match(m, /soft and muted, never brightening, never turning vivid/);
  assert.doesNotMatch(m, /Saturation stays rich and maxed/);
  assert.match(buildMotionPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 2, weekOf: 'w', look: vivid }), /Saturation stays rich and maxed/);
});

test('material looks get the words of their own substance; only liquids splash and drip', async () => {
  const { materialKind } = await import('../src/services/generation/prompts.js');
  const kinds = {
    'thick, glossy liquid paint': 'liquid', 'thick glossy wet acrylic paint': 'liquid', 'molten chrome': 'liquid',
    'matte marble white serpentine sculptures': 'stone', 'intricately woven twisted roots and bark': 'growth',
    'sheer flowing red fabric': 'cloth', 'glossy, flowing fabric and vibrant flowers': 'cloth',
    'coloured smoke': 'vapour', 'golden sand': 'grain', 'faceted glass flowers': 'hard', 'woven starlight': 'any',
  };
  for (const [material, kind] of Object.entries(kinds)) assert.equal(materialKind(material).kind, kind, material);

  const WET = /splash|dripping|droplets|viscous|wet glossy|half-dissolved/;
  const mat = (material, n = 1) => accLook({ scene_mode: 'material', material, subject_count: n });
  for (const material of ['matte marble white serpentine sculptures', 'intricately woven twisted roots and bark', 'sheer flowing red fabric', 'coloured smoke', 'golden sand', 'faceted glass flowers', 'woven starlight']) {
    for (const [style, specKey] of SURFACES3) for (const option of [1, 2, 3]) {
      const p = buildStillPrompt({ style, specKey, option, weekOf: 'w', look: mat(material) });
      assert.match(p, new RegExp(`The entire picture is ${material}, edge to edge`));
      assert.doesNotMatch(p, WET, `${material} / ${style} ${option}`);
    }
  }
  const stone = buildStillPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 2, weekOf: 'w', look: mat('matte marble white serpentine sculptures') });
  assert.match(stone, /carved, coiled, stacked, interlocked and massed/);
  assert.match(stone, /carved contours, crisp chiselled edges/);
  assert.match(stone, /still half-embedded in the substance/);
  assert.match(stone, /itself shifts, uncoils, slides and turns everywhere/);
  const cloth = buildStillPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 2, weekOf: 'w', look: mat('sheer flowing red fabric') });
  assert.match(cloth, /draped, folded, gathered, billowing and unfurling/);
  assert.match(cloth, /with no fur, skin, scales or feathers anywhere/, 'a fabric creature is not told "no fabric"');
  // Liquid is the original wording, word for word.
  const paint = buildStillPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option: 2, weekOf: 'w', look: mat('thick, glossy liquid paint', 2) });
  assert.match(paint, /sculpted, heaped, colliding, splashing and dripping — and the SURFACE of the thick, glossy liquid paint is the subject of the picture: thick viscous ridges, wet glossy sheen, deep folds, heavy strands and fine splash tendrils frozen mid-air, in ultra-macro detail/);
  assert.match(paint, /with no fur, skin, scales, feathers or fabric anywhere/);
  assert.match(paint, /huge in frame and half-dissolved back into the substance/);
  assert.match(paint, /itself heaves, flows, splashes and churns everywhere — thick surges, whipping strands, airborne droplets — with unmistakable momentum/);
  // A one-subject look that is NOT a material look carries no paint words of the engine's own.
  const gloss = accLook({ subject_count: 1 });
  for (const option of [1, 2, 3]) {
    const p = buildStillPrompt({ style: 'frame_break', specKey: 'spectacular_wow1_8', option, weekOf: 'w', look: gloss });
    assert.match(p, /the rest of the frame is the backdrop and this look's own treatment/);
    assert.doesNotMatch(p, /the paint\b|splash/);
  }
});

test('the reference\'s movement reaches the video prompt; editing words never do', async () => {
  const { movementFor, composeSpectacularMotionPrompt } = await import('../src/services/generation/prompts.js');
  const fabric = accLook({ motion_signature: 'Fabric appears to gently ripple and flow.' });
  assert.equal(fabric.motionSignature, 'Fabric appears to gently ripple and flow.');
  assert.equal(movementFor(fabric), 'The movement has this look\'s own character — fabric appears to gently ripple and flow — carried at this piece\'s full energy: the same kind of motion, larger and never still. ');
  for (const [style, specKey] of SURFACES3) for (const option of [1, 2, 3]) {
    const m = buildMotionPrompt({ style, specKey, option, weekOf: 'w', look: fabric });
    assert.match(m, /this look's own character — fabric appears to gently ripple and flow —/, `${style} ${option}`);
    assert.match(m, /^Fixed camera, locked-off shot/, 'the camera lock still leads');
  }
  // The director-written story is wrapped with the look too.
  assert.match(composeSpectacularMotionPrompt('The falcon dives.', { framed: false, look: fabric }), /The falcon dives\. The movement has this look's own character/);
  // A phrase about how the reel was CUT is dropped whole — those words make the video model cut.
  for (const sig of ['rapid cuts with high-energy shifts', 'Rapid hard cuts, punchy zooms and sweeping foreground leaves', 'brisk transitions and rhythmic energy', 'constant flowing movement in one unbroken shot']) {
    const look = accLook({ motion_signature: sig });
    assert.equal(movementFor(look), '', sig);
    for (const [style, specKey] of SURFACES3) {
      assert.doesNotMatch(buildMotionPrompt({ style, specKey, option: 2, weekOf: 'w', look }), /own character|punchy zooms|rapid cuts|transitions and rhythmic/i);
    }
  }
  // No movement on the card, a built-in look, or no look at all: nothing is added.
  assert.equal(movementFor(accLook({})), '');
  assert.equal(movementFor({ style: 'cyberpunk digital art', cast: {}, motionSignature: 'drifting' }), '', 'an unlocked look has no reference to follow');
  assert.equal(movementFor(null), '');
  assert.doesNotMatch(composeSpectacularMotionPrompt('The falcon dives.', { framed: true }), /own character/);
  // The analyst is told to describe movement, not editing.
  const { default: analyzeSrc } = await import('node:fs').then((fs) => ({ default: fs.readFileSync(new URL('../src/services/styles/analyze.js', import.meta.url), 'utf8') }));
  assert.match(analyzeSrc, /never the editing: no cuts, transitions, zooms or camera moves/);
});


// ---------------------------------------------------------------------------
// The reference's movement, in full (2026-11-30)
// ---------------------------------------------------------------------------
const COILS = 'Pale stone bodies coil and uncoil over one another, sliding through the gaps between them. The whole mass turns as one, travelling from the edges in toward the centre in a single unbroken flow.';

test('a described movement is the rule for everything that moves, and the stock lines stand down', async () => {
  const { movementFor, movementBrief, composeSpectacularMotionPrompt } = await import('../src/services/generation/prompts.js');
  const look = accLook({ motion_signature: 'slow and drifting, serene yet ominous', movement: COILS });
  assert.equal(look.movement, COILS);
  assert.equal(movementBrief(look), COILS.replace(/\.$/, ''));
  // The sentences replace the one-phrase mood.
  const line = movementFor(look);
  assert.match(line, /^Everything that moves, moves the way this look moves: Pale stone bodies coil and uncoil/);
  assert.match(line, /same direction of flow and the same rhythm, played large and never still\. /);
  assert.doesNotMatch(line, /slow and drifting/);
  for (const [style, specKey] of SURFACES3) for (const option of [1, 2, 3]) {
    const m = buildMotionPrompt({ style, specKey, option, weekOf: 'w', look });
    assert.match(m, /moves the way this look moves: Pale stone bodies coil/, `${style} ${option}`);
    assert.match(m, /^Fixed camera, locked-off shot/, 'the camera lock still leads');
  }
  // The wrapped story: the movement is stated, and the lines describing some other movement are gone.
  for (const framed of [true, false]) {
    const p = composeSpectacularMotionPrompt('The great serpent hunts.', { framed, look });
    assert.match(p, /The great serpent hunts\. Everything that moves, moves the way this look moves/);
    assert.match(p, /in constant motion at all times, in this look's own movement/);
    assert.match(p, /Full energy for the whole clip, all of it in this look's own movement/);
    assert.doesNotMatch(p, /water flows and ripples|Maximum intensity|explosive turns|Rapid, exciting/);
    assert.match(p, /One single continuous take/, 'the fixed contract is untouched');
  }
  // A style with no described movement keeps the house lines exactly as before.
  const plain = composeSpectacularMotionPrompt('The falcon dives.', { framed: false, look: accLook({ motion_signature: 'gently ripples' }) });
  assert.match(plain, /water flows and ripples/);
  assert.match(plain, /Maximum intensity/);
  assert.match(plain, /Rapid, exciting, high-energy movement/);
  assert.match(plain, /this look's own character — gently ripples —/);
});

test('a sentence about editing is dropped from the movement; a built-in has none', async () => {
  const { movementFor, movementBrief } = await import('../src/services/generation/prompts.js');
  const mixed = accLook({ movement: 'Ribbons of cloth unfurl upward in waves. The camera zooms through rapid cuts. Petals swarm outward from the centre.' });
  assert.equal(movementBrief(mixed), 'Ribbons of cloth unfurl upward in waves. Petals swarm outward from the centre');
  assert.doesNotMatch(movementFor(mixed), /camera|cuts|zoom/i);
  // Nothing but editing: falls back to the phrase, or to nothing.
  assert.equal(movementBrief(accLook({ movement: 'Rapid cuts and zooms.' })), '');
  assert.equal(movementFor(accLook({ movement: 'Rapid cuts and zooms.' })), '');
  assert.equal(movementBrief({ style: 'cyberpunk digital art', cast: {}, movement: COILS }), '', 'an unlocked look has no reference to follow');
  assert.equal(movementBrief(null), '');
});

test('the analyst card carries the movement, and it is scrubbed and capped', () => {
  const card = normalizeCard({ style: 'carved stone digital art', cast: { keeper: 'a', hero: 'b', companion: 'c' }, movement: `${COILS} It fills the billboard.` });
  assert.match(card.analysis.movement, /^Pale stone bodies coil/);
  assert.doesNotMatch(card.analysis.movement, /billboard/);
  assert.equal(normalizeCard({ style: 'x digital art', cast: { keeper: 'a', hero: 'b', companion: 'c' }, movement: 'm'.repeat(900) }).analysis.movement.length, 420);
  assert.equal(normalizeCard({ style: 'x digital art', cast: { keeper: 'a', hero: 'b', companion: 'c' } }).analysis.movement, '');
});

test('the story director is briefed with the movement only when there is one', async () => {
  const { movementLine } = await import('../src/services/generation/director.js');
  assert.equal(movementLine(''), '');
  assert.equal(movementLine(undefined), '');
  const line = movementLine(COILS);
  assert.match(line, /^THE MOVEMENT IS GIVEN\./);
  assert.match(line, /it moves like this: "Pale stone bodies coil .* unbroken flow\."/);
  assert.match(line, /Write the whole story IN that movement/);
  assert.doesNotMatch(line, /\bcamera\b|\bcut\b|\bshot\b/i, 'no shot-list words in the brief');
});

test('a reel style gets its movement read once, from stored frames, and the look is left alone', async () => {
  const { ensureMovement, fillMovement, needsMovement } = await import('../src/services/styles/movement.js');
  const rows = new Map();
  const repo = {
    getStyle: async (id) => rows.get(id),
    updateStyle: async (id, patch) => { rows.set(id, { ...rows.get(id), ...patch }); },
  };
  const store = { getBuffer: async (key) => Buffer.from(key) };
  const row = (id, analysis, extra = {}) => ({ id, key: `k${id}`, label: `L${id}`, style: 's digital art', cast: { keeper: 'a', hero: 'b', companion: 'c' }, source_type: 'link', frame_keys: ['f1', 'f2', 'f3'], analysis: { signature: ['one rule'], source: { isVideo: true, durationS: 12 }, ...analysis }, ...extra });
  rows.set(1, row(1, {}));
  let calls = 0;
  const read = async ({ images, hints }) => { calls += 1; assert.equal(images.length, 3); assert.equal(hints.name, 'L1'); return COILS; };
  const before = toLook(rows.get(1));
  assert.equal(needsMovement(before, rows.get(1)), true);
  const after = await ensureMovement({ look: before, repo, store, read });
  assert.equal(after.movement, COILS);
  assert.equal(after.style, before.style, 'the look itself is untouched');
  assert.equal(rows.get(1).analysis.movement, COILS);
  assert.ok(rows.get(1).analysis.movement_at);
  assert.deepEqual(rows.get(1).analysis.signature, ['one rule'], 'the rest of the card is kept');
  // Second use: already on the card, no second read.
  await ensureMovement({ look: toLook(rows.get(1)), repo, store, read });
  assert.equal(calls, 1);
  // One read per style across a whole batch.
  rows.set(2, row(2, {}));
  const looks = new Map([['j1', toLook(rows.get(2))], ['j2', toLook(rows.get(2))], ['j3', null]]);
  const read2 = async () => { calls += 1; return COILS; };
  await fillMovement(looks, { repo, store, read: read2 });
  assert.equal(calls, 2);
  assert.equal(looks.get('j1').movement, COILS);
  assert.equal(looks.get('j2').movement, COILS);
  assert.equal(looks.get('j3'), null);
  // Never read: a still reference, a built-in, a style with one frame.
  rows.set(3, row(3, { source: { isVideo: false } }));
  rows.set(4, row(4, {}, { source_type: 'builtin' }));
  rows.set(5, row(5, {}, { frame_keys: ['f1'] }));
  for (const id of [3, 4, 5]) {
    const l = await ensureMovement({ look: toLook(rows.get(id)), repo, store, read: async () => { throw new Error('must not be called'); } });
    assert.equal(l.movement, '', `style ${id}`);
  }
  // A failed read changes nothing and is tried again next time; an empty answer is remembered.
  rows.set(6, row(6, {}));
  assert.equal((await ensureMovement({ look: toLook(rows.get(6)), repo, store, read: async () => null })).movement, '');
  assert.equal(rows.get(6).analysis.movement_at, undefined);
  await ensureMovement({ look: toLook(rows.get(6)), repo, store, read: async () => '' });
  assert.ok(rows.get(6).analysis.movement_at);
  assert.equal(needsMovement(toLook(rows.get(6)), rows.get(6)), false);
  // A store that throws never breaks the batch.
  rows.set(7, row(7, {}));
  const l7 = toLook(rows.get(7));
  assert.equal(await ensureMovement({ look: l7, repo, store: { getBuffer: async () => { throw new Error('gone'); } }, read }), l7);
});

test('EON videos move in the reference\'s movement; the stock motion lines stand down', () => {
  const look = {
    signature: ['sculptures in matte marble white'], backdrop: 'a labyrinth of coils',
    colorRule: 'two colors per frame: white and one muted red', palette: ['#FFFFFF', '#7D1111'],
    movement: 'Pale coils uncoil from the tangle, heads dipping and weaving inward. They converge in waves.',
    cast: { hero: 'a marble serpent' },
  };
  const job = { specKey: 'eon_master_pod', option: 1, weekOf: '2026-11-30' };
  const single = buildMotionPrompt({ ...job, style: 'eon_single', look });
  assert.match(single, /heads dipping and weaving inward/);
  assert.match(single, /in this look's own movement/);
  assert.doesNotMatch(single, /Relentless, high-velocity|swirl|vortex|light trails|kaleidoscopic|fractals|ricochet/i);
  const connected = buildMotionPrompt({ ...job, style: 'eon_connected', look });
  assert.match(connected, /heads dipping and weaving inward/);
  assert.match(connected, /The journey starts in the/);
  assert.doesNotMatch(connected, /swirls, ripples|accelerates in surges|barrel-roll|detonat|figure-eight/i);
  // A look with no movement of its own keeps the house lines exactly.
  const plain = { ...look, movement: '' };
  assert.match(buildMotionPrompt({ ...job, style: 'eon_single', look: plain }), /Relentless, high-velocity/);
  assert.match(buildMotionPrompt({ ...job, style: 'eon_connected', look: plain }), /accelerates in surges/);
});

test('a counted colour rule that singles one colour out makes it a small accent', async () => {
  const { sceneColours } = await import('../src/services/generation/prompts.js');
  assert.deepEqual(sceneColours({ colorRule: 'two colors per frame: white and one muted red', palette: ['#FFFFFF', '#7D1111'] }),
    { mode: 'named', names: [], accent: 'muted red' });
  assert.equal(sceneColours({ colorRule: 'three colours: black, white and a single gold', palette: ['#000000', '#ffffff', '#d4af37'] }).accent, 'gold');
  // Rules that single nothing out are read as before.
  assert.deepEqual(sceneColours({ colorRule: 'two colors: black and white only', palette: ['#000000', '#ffffff'] }), { mode: 'named', names: [] });
  assert.equal(sceneColours({ colorRule: 'one flat colour', palette: ['#000000', '#ffffff'] }).mode, 'limited');
  const still = buildStillPrompt({
    style: 'eon_single', specKey: 'eon_master_pod', option: 1, weekOf: '2026-11-30',
    look: { signature: ['sculptures in matte marble white'], backdrop: 'a labyrinth of coils', colorRule: 'two colors per frame: white and one muted red', palette: ['#FFFFFF', '#7D1111'], cast: { hero: 'a marble serpent' } },
  });
  assert.match(still, /muted red is the one accent: it appears once, on a single small element/);
  assert.match(still, /never the background/);
});

test('the movement is a way of moving, not a cast list; older notes are read again once', async () => {
  const { movementFor } = await import('../src/services/generation/prompts.js');
  const { MOVEMENT_VERSION } = await import('../src/services/styles/analyze.js');
  const { movementLine } = await import('../src/services/generation/director.js');
  const { ensureMovement } = await import('../src/services/styles/movement.js');
  const look = { signature: ['x'], movement: 'The forms uncoil and converge on the centre in waves.' };
  assert.match(movementFor(look), /performed only by what is already in the first frame\. Nothing new enters the scene/);
  assert.match(movementLine(look.movement), /never add it to the story/);
  assert.equal(normalizeCard({ style: 's', movement: look.movement, cast: { keeper: 'a', hero: 'b', companion: 'c' } }).analysis.movement_v, MOVEMENT_VERSION);

  const rows = new Map();
  const repo = {
    getStyle: async (id) => rows.get(id),
    updateStyle: async (id, patch) => { rows.set(id, { ...rows.get(id), ...patch }); },
  };
  const store = { getBuffer: async () => Buffer.from('f') };
  const mk = (id, analysis) => ({ id, key: `k${id}`, label: 'L', source_type: 'instagram', frame_keys: ['a', 'b'], analysis: { source: { isVideo: true }, ...analysis } });
  // A note in the old wording is read again, replaced and stamped.
  rows.set(1, mk(1, { movement: 'A red-draped form remains near the center.', movement_at: '2026-12-01T00:00:00Z' }));
  let calls = 0;
  const read = async () => { calls += 1; return 'The forms uncoil and converge in waves.'; };
  const l1 = await ensureMovement({ look: { id: 1, key: 'k1', movement: 'A red-draped form remains near the center.' }, repo, store, read });
  assert.equal(calls, 1);
  assert.equal(l1.movement, 'The forms uncoil and converge in waves.');
  assert.equal(rows.get(1).analysis.movement_v, MOVEMENT_VERSION);
  // Then never again.
  await ensureMovement({ look: l1, repo, store, read });
  assert.equal(calls, 1);
  // A failed re-read keeps the old note and tries again next time.
  rows.set(2, mk(2, { movement: 'Old note about a figure.', movement_at: '2026-12-01T00:00:00Z' }));
  const l2 = await ensureMovement({ look: { id: 2, key: 'k2', movement: 'Old note about a figure.' }, repo, store, read: async () => null });
  assert.equal(l2.movement, 'Old note about a figure.');
  assert.equal(rows.get(2).analysis.movement_v, undefined);
});

test('movement: the video keeps the still\'s main subject and adds no second one', async () => {
  const { movementFor } = await import('../src/services/generation/prompts.js');
  const { movementLine } = await import('../src/services/generation/director.js');
  const { MOVEMENT_VERSION } = await import('../src/services/styles/analyze.js');
  assert.ok(MOVEMENT_VERSION >= 3);
  const line = movementFor(accLook({ movement: 'Everything coils and weaves inward in one unbroken flow, rippling in overlapping waves.' }));
  assert.match(line, /main subject of the first frame stays the main subject/);
  assert.match(line, /no second creature, head, face or figure appears/);
  assert.match(movementLine('Everything coils inward in one unbroken flow.'), /no new creature, head or figure appears/);
});

test('movement: every EON video demands real travel and a payoff, whatever the reference\'s pace', async () => {
  const { buildMotionPrompt, realMovementFor } = await import('../src/services/generation/prompts.js');
  assert.match(realMovementFor('a serpent'), /a serpent physically travels/);
  const own = accLook({ movement: 'Everything coils and weaves inward in one unbroken flow, rippling in overlapping waves.' });
  for (const look of [own, undefined]) {
    const single = buildMotionPrompt({ style: 'eon_single', specKey: 'eon_master_pod', option: 1, weekOf: '2026-12-07', look });
    assert.match(single, /Real movement, not movement in place/);
    assert.match(single, /builds to one clear payoff/);
    assert.match(single, /on the spot does not count as movement/);
  }
});
