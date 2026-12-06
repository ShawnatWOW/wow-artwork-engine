# Artwork Automation — Exact Criteria & Flow

**As deployed 2026-08-18** (full 30-second pieces + 4K upscale · split tracks). This is the
complete, honest map of what happens between "New batch" and a file landing in Jeff's Drive
folder — every step, every rule, and the exact text sent to the AI models.

## Style accuracy fixes (2026-11-29)

A reference never reaches the painter as a picture: up to 12 frames become a style CARD
(one sentence, 3–6 rules, a palette, a cast) and the painter gets only those words. A
side-by-side of 11 Instagram-sourced styles against the designs painted from them found
3 close, 6 partly right and 2 off. Four faults sat between the card and the painter; each
is fixed here with tests. The 28 built-in looks have no card rules, and every prompt for
them is byte-identical to before (776 prompts compared against the deployed code).

1. **Dull colours were named as bright ones** (`colorName`). Hex is turned into a plain
   name because the painter obeys names, but the names were hue buckets only: beige
   `#D9C4AA` was "pale bright orange", bark brown `#735F4D` "muted bright orange", dark
   brown `#4B302F` "deep scarlet red". "Organic tree demons" (dusty pink, bark, beige) was
   painted fiery orange. Dark, pale and low-chroma warm colours now get earth names (beige,
   cream, tan, taupe, brown, rust brown, brick red, dusty rose, sand…); vivid colours keep
   their names exactly. A palette with nothing vivid in it also says so in the lock ("a
   soft, low-saturation palette"), and for such a look the energy boilerplate stops asking
   for "blooms of saturated color" (stills) and "saturation rich and maxed" (video).
2. **The colour rule was misread** (`colorCountOf`, `sceneColours`). The count was the
   first number word anywhere in the rule. "Muted and grayscale tones with **one** accent
   color" became one colour per design — "Surreal Collage" came out all grey or all pink,
   never grey with a red accent. "Many vivid colors shared in **one** frame" became one
   colour too. Only a count that LEADS the rule counts now. Three more cases follow from it:
   - *accent* — a base with one accent: the strongest palette colour is named as the
     accent ("a small, deliberate touch, never the background"), the rest are the picture;
   - *named* — a rule that counts AND names its colours ("two colors: black and white
     only") is the whole instruction. The palette used to be rotated under it by option,
     which gave B&W a design with no black ("only light grey and light grey") and the red
     fabric look "scarlet red and light grey";
   - duplicates — two palette entries with one name are one colour.
   A count with no colours named ("two to three saturated colors per scene") still rotates
   the palette per option, unchanged.
3. **Every material look was described as wet paint** (`materialKind`). The material
   clauses were written for the first one, liquid paint: "splashing and dripping", "wet
   glossy sheen", "airborne droplets". Matte marble serpents came out as splashing milk.
   The substance is now sorted into a kind — liquid, cloth, stone, hard (glass, metal),
   growth (roots, bark, flowers), grain, vapour — and gets that kind's words for how it is
   formed, what its surface is and how it moves. Liquid is the original wording, word for
   word. The same paint words ("the backdrop and the paint", "flows, splashes and churns")
   also reached one- and two-subject looks that are not material looks at all; those now
   carry no substance words.
4. **The reel's movement never reached the video** (`movementFor`). The card records how
   the reference moves ("fabric appears to gently ripple and flow") and nothing read it.
   It is now one sentence in the motion prompt of all three surfaces, including the
   director-written spectacular story. Two limits, both deliberate: tempo stays the
   house's (a slow reel sets the KIND of motion, not the speed), and a phrase about editing
   ("rapid cuts", "zooms", "transitions") is dropped whole, because those words make the
   video model cut. Six of the 17 live cards describe editing and so add nothing until
   they are re-analyzed; the analyst is now told to describe movement, never editing.

**Not changed.** People in a reference are still swapped for creatures (likeness rules),
so a look built on faces keeps losing its subject. The same reel analyzed twice still
gives two different cards. Designs already painted keep their stored prompts.

**Not verified.** No design has been painted and no video rendered on this code: the
prompts are tested, the pictures are not. "Paint a preview" on a style card runs the new
wording for about $0.07 and is the cheapest real check.

## Review fixes (2026-11-27)

A live review of wowautomation.ai found six defects; each is fixed here with tests.

1. **The letterbox was built off-centre for every GPT-painted design** — the root of the
   black bars on borderless and pillar pieces. The reference handed to the video model was
   padded to 16:9 using the ROW's nominal size (4096 wide), but GPT Image paints 3840 wide
   (3840×1060, 3840×1520). The 3840-wide picture landed at x=0 of a 4096-wide canvas: a
   **256 px black column down the right (6.25%)** and 72–116 px more black below than above.
   That is Jeff's "L shape black box" (2026-10-21) and the bottom/right lines of 2026-10-27;
   the bar-stripping passes were chasing it after every render, and each strip changed the
   aspect (the "center-cropping" flag on every EON set). The canvas is now measured off the
   FILE (`ffmpeg.letterboxReference`), and the extraction geometry uses the file's aspect.
   Framed designs (Seedream, 4096 wide) were never affected.
2. **Frame check before the video spend** (`frameCheck.js`, `qa.frameGate`). A framed design
   whose border was painted as a picture hanging on a wall, or as a deep shadow box, is
   flagged on its card at design time (`frame: …`) and refused at animate time — nothing is
   rendered, nothing is charged. Calibrated on the 40 framed stills produced to date: it
   flags 7 (six wall, one shadow box), none of the 30 healthy ones. It is deliberately
   conservative: a dark interior with no crisp inner line is not judged.
3. **Style previews never painted** after the painter switch (2026-09-15): the preview's
   2048×566 capped to 3:1 is 2048×682.7, and snapping DOWN to a multiple of 16 gave
   2048×672 = 3.05:1 — over the cap. `fitDimsGpt` now grows the short edge until it fits
   (2048×688). 19 of 20 team styles had no preview; "Paint a preview" on a card fills them in.
4. **Cost labels.** The dashboard quoted "~$0.03" a design and "~$0.30" a batch (the retired
   Seedream price). `GET /api/spend` now returns `estimates` — per-design, per-batch,
   per-video and style-preview figures from the live painter/size settings (`estimates.js`);
   they reproduce batch 51's ledger exactly ($0.03 / $0.1345 / $0.1525 / $0.20; batch $1.36).
5. **A healthy painted frame was being cut off as a "black bar"** (still 628 → video 637:
   "center-cropped… BLACK BARS remain", frame gone, picture zoomed; $16.22). `bars.js`
   excuses the black it measures on the approved still — and measured it with the pure-black
   run (`cropdetect` at 24). Painters LIGHT the frame like an object: on the 40 real framed
   stills that run read the top strip as zero on 30 and the sides as zero on most. The video
   then shows the same frame a shade darker (and smaller, which smooths the lit bevel away),
   the whole strip reads as a bar, nothing is excused, and it is cut. Four changes, all of
   which only ever cut LESS on a framed design:
   - `measureFrameFractions` now combines three readings of the still
     (`resolveFrameFractions`): the pure-black run, the straight line where the frame meets
     the scene (the frame check's boundary — it does not care how the frame is lit), and
     the near-black run (a dark scene that melts into the frame is the design's black too).
     An edge with no line borrows its opposite's; a blind axis borrows in pixels; capped at
     the frame check's "this is a box" limit.
   - **Tolerance** (`frameSlack`): the frame is measured on the still and the run on the
     video — two rulers at two sizes — so black counts as padding only once it passes the
     frame by 20% of the frame's thickness.
   - **Typical frame, not worst frame** (`FRAMED_MODE = 'median'`): beside a black frame,
     one dark moment in the scene runs black from the frame into the picture. Borderless
     pieces keep the per-frame worst case.
   - **Too deep to be padding** (`FRAMED_RESIDUE_MAX_FRAC`, 5% of the axis): once the
     letterbox geometry is stripped only slivers can be left, so deeper black beside the
     frame is the scene. It is left alone — cutting from the outside in would take the frame
     with it — and the card says *"black runs past the painted frame… check the video before
     sending: it is either leftover padding (re-animate) or a dark scene beside the frame
     (fine)"* instead of "do not send".

   Verified on the 33 framed stills the frame check passes, run through the whole production pipeline with
   a stand-in render (the still letterboxed at 720p and upscaled 4x — a perfect locked
   camera; `scripts/frame_harness.js`, free and offline). The stand-in reproduces 628's
   production failure exactly on the deployed code. The 40 stills and all four result
   files are in `bench-results/framed-frame-fix-2026-11-28/` (kept out of git).

   | 33 framed stills that pass the frame check | deployed code | this fix |
   |---|---|---|
   | render as painted — picture cut or zoomed | 7 | 0 |
   | render as painted — flagged "do not send" | 6 | 0 |
   | render a shade darker — picture cut or zoomed | 26 | 0 |
   | render a shade darker — flagged | 22 | 5 (the advisory note, very dark designs) |

   *Not verified:* a fresh Seedance render of a framed design ($16.22). The real delivered
   662 (frame held in production) measures clean under the new rules. *Known limit:* a lit
   frame with a few px of real padding outside it keeps that padding (it reads as a slightly
   thicker frame) — the price of never cutting a frame.
6. **The motion prompt named colours the design was not painted in** (design 667: a
   red-and-green hawk whose motion prompt said "red and blue paint", twice). A style card's
   cast phrases carry the analyst's example colours, but a look with a colour rule paints
   each design in only some of its palette, rotated per option, and the painter obeys that
   lock. `castForScene` now writes the cast into the MOTION prompt in the scene's own
   colours — the same ones `styleLock` gave the painter. The still prompt is byte-identical
   (the lock already wins there). Stored motion prompts of designs made before this are not
   rewritten; Seedance follows the picture, so they render correctly anyway.

**WAN 3.0 was tested as a replacement video model and not adopted (2026-11-27, $24.00, five
approved stills, same motion prompts as their Seedance renders, 1080p, thinking on, prompt
expansion off, one take each).** It was cheaper ($24.00 against $62.54 for the same five),
sharper (higher spatial detail in 4 of 5), started on the approved still more faithfully,
and its three unframed renders came back with zero edge flags. But in all five it left the
approved design in ways Seedance did not:

| Still | Seedance | WAN |
|---|---|---|
| 560 borderless spectacular | keeps the glossy look and palette | backdrop turns grey-green, glass falcon becomes a feathered bird, saturation −21% |
| 662 framed spectacular | painted frame held for 30 s | frame gone within seconds; camera inside the scene |
| 628 framed spectacular (monochrome) | stays monochrome, one shot | adds colour, then becomes a blue cartoon scene |
| 667 EON 3-pillar | red + green on lavender, follows the choreography | red + BLUE, lavender buried, pale vertical streaks |
| 670 EON single pillar | dancer twirls in the same setting | camera pulls back; a literal pink heart appears |

The cause is consistent: **WAN weights the words over the picture; Seedance weights the
picture.** Several WAN departures are the prompt taken literally — "pulses like a massive
beating heart" (670), "a hawk cast in swirling red and blue paint" when the approved still
is red and green (667, fix 6 above), "races away into a new, churning expanse of stars"
(628). Decision (Shawn, 2026-11-28): stay on Seedance. The WAN provider is not in the
codebase; the provider code, the bench script, every render, the side-by-side sheets and
the measurements are kept in `bench-results/wan-vs-seedance-2026-11-27/` (out of git) should
it ever be revisited — untested idea: short, literal prompts that say only what is in the
still (720p is $0.10/s, so a 10 s clip is $1.00).

---

## Split tracks (Shawn, 2026-08-18 — shipping to WOW)

The three spectacular options are no longer three tries at the same thing:

- **Option 1 — the FRAMED track (mastery)**: the signature trompe-l'oeil painted black
  border, all the frame rules below. This is where the border illusion keeps being
  perfected.
- **Options 2 & 3 — the BORDERLESS tracks (shipping)**: full-bleed cinematic scenes with
  no frame at all — the scene owns every pixel, edge to edge. Built to go out to WOW now:
  the director and the motion contract both switch to a maximum-intensity variant focused
  on relentless speed and a genuinely exciting story. Frame rules don't apply; characters
  may sweep in and out across the picture's edges like any cinematic shot, and the only
  ban is a single character filling the whole screen and blotting out the scene.

Everything below that mentions the frame applies to option 1 only; everything else
(one take, camera lock, departure, living environment, letterbox handling, QA, color
constancy) applies to all three.

## Every style is randomized (Shawn, 2026-09-08)

**All nine designs in a batch roll their own style.** No surface has a default look
any more — one pool, one picker, every slot:

- **Spectacular option 1** keeps the painted trompe-l'oeil 3D border; only the world it
  wears is rolled.
- **Spectacular options 2 & 3** stay borderless full-bleed, each in its own rolled world.
- **All three EON options** (3-pillar and single) star their rolled style's hero, with the
  wrap/seam and travel rules untouched.

**The pool (28 styles).** 20 era/world themes — Cyberpunk, Roaring Twenties, Steampunk,
Synthwave, Wild West, Feudal Japan, Ancient Egypt, Deep Space, Medieval Fantasy, Lost
Atlantis, Prehistoric, Masquerade Carnival, Art Deco Metropolis, Nordic Myth,
Bioluminescent Rainforest, Retro Space Race, Silk Road Bazaar, Arctic Aurora, Solarpunk
Garden City, Papercraft Storybook — plus the 8 house psychedelic families (Liquid Chrome,
Neon Botanical, Cosmic Candy, Stained Glass, Wet Paint, Deep Sea, Ultraviolet, Cosmic
Tie-Dye), which are now simply entries in the pool: the WOW signature look still comes up
often, it just no longer owns any slot.

Each style ships a matching cast in three roles (keeper / hero / companion). The
spectacular uses the whole ensemble; the EON surfaces star the hero. Because the still
and its motion prompt read the SAME roll, they can never describe different creatures.

**Guarantees.** The pick is seeded by the batch id, so every "New batch" rolls fresh while
a given run always rebuilds identically. The three options of one sign are **always three
different styles** — they are what Scott compares side by side. Each design's style name
is stored on the row (`theme_label`, plus `style_key` since 2026-09-14) and shown as a
**🎨 <name>** badge on its card. Variations and tweaks inherit their source design's style.

---

## The Style Library (Shawn, 2026-09-14)

**The pool is a table now, and Scott fills it himself.** Scott kept sending Instagram
links of artwork he liked and asking for those styles; each one was a code change. The
**Styles** tab on the Artwork Engine page replaces that loop:

1. **Add a style** — upload a screenshot / saved image / screen recording (PNG, JPG, MP4,
   MOV, up to 250 MB; the phone's photo picker works), or paste a link — and name it.
2. **The engine watches it.** ffmpeg samples up to 12 frames evenly across a clip, keeps a
   thumbnail, and measures motion (scene-change scores → slow / lively / kinetic).
3. **The style analyst writes the card** (`services/styles/analyze.js`, GPT-4o vision):
   one prompt-ready sentence in the pool's own voice (always says "digital art"), a
   three-creature cast native to that world (keeper / hero / companion), palette, medium,
   era, lighting, linework, texture, composition, motion signature. Hard rules: never a
   real artist, brand or franchise; never people or faces; placement/meta words are
   scrubbed. The still guardrail runs on the card before it can ever reach a spend.
4. **One preview still ($0.03)** of the look on the wide sign — the borderless spectacular
   composition with the card's own cast — so Scott judges the *result*, not a description.
5. **It joins the random pool immediately** (switch it off on its card to keep it for
   picking by name). ★ Favourites roll twice as often and are what "Random favourite"
   draws from.

**Picking a style.** "New batch" opens the composer: one choice per slot (3 signs × 3
options) — 🎲 Random (the default), ★ Random favourite, or any style by name — with "All
random", "All favourites" and "Same style everywhere" shortcuts; the last choice is
remembered per browser. Each sign's header has the same choice for **Add another design**
/ **Replace unsaved designs** / a card's **Replace this design**. Every design's 🎨 badge
opens **Add to favourites** and **Another design in this style**.

**The roll.** `styleFor` now indexes into whatever is enabled + complete in the table
(favourites appended once more), and the orchestrator resolves every design's look up
front (`services/styles/library.js` → `assignLooks`): a named pick wins (even a switched-
off style); random rolls skip the sign's other options in this batch and, pool permitting,
what that sign wore in the *previous* batch. Still, motion, closing frame and story all
read that one resolved look.

**Links.** Instagram serves no media to an API — oEmbed (tokenless again since June 2026)
returns embed HTML only. Pasted post/reel URLs go through **Apify's Instagram scraper**
(public posts, no login, ~$0.003/post) when `APIFY_TOKEN` is set; without it the link path
refuses with the honest fallback ("screenshot or screen-record it and upload"). Direct
image/video URLs download as-is. **No analyst key** → the row is saved as *Needs details*
with its frames; Scott (or Shawn) writes the sentence and cast by hand on the card.

**Cost.** ≈ $0.05 per new style (analysis ≈ $0.02, preview $0.03). Previews are counted
in the spend strip.

**The style lock (2026-09-15 — "Explosive Color Clash").** The first live style from an
Instagram reel (bodies dipped in thick glossy paint, two flat colours per shot, a plain
lavender studio backdrop, macro close-up) came out as a rainbow paint vortex over a
black-sky beach with tiny people. Two causes, both fixed:

1. *The card was generic.* The analyst wrote "an eruption of vividly colored paint
   splashes" — the subject, not the treatment. It now works like a matte painter copying
   a technique and returns a **`signature`** (3–6 non-negotiable rules: surface treatment,
   colour count, backdrop, scale), a **`backdrop`** and a **`color_rule`**, and when the
   reference shows people it describes the treatment applied to them and gives it to the
   (clearly non-humanoid) cast.
2. *Only the one sentence reached the prompt*, and the scene boilerplate overruled it:
   "deep, dark background", "one continuous deep living world edge to edge", "full
   creative freedom — creatures, people". Every still prompt now writes the lock right
   after `Style:` — *"These rules define the look and override any other direction here:
   …; the backdrop is …; colour: … — in this scene exactly #A and #B"* — and for a locked
   look the dark-background clause and the "creatures, people" freedom yield to it. The
   colour rule's count picks that many palette colours per design (rotated by option so
   siblings differ). `SAFE` now reads "painted, illustrated, sculpted or rendered" so a
   glossy 3D treatment isn't fought by "painterly". Built-ins carry no lock → unchanged.

   Verified live (same reel, same slot, $0.03 each): before = rainbow creature on a black
   field; after = paint-coated creatures under studio lights on a lavender wall in the
   card's colours.

**Subject count (2026-09-15, same day).** Even with the lock, the design still showed a
crowd — cheetah, hummingbird, snake, lions, cats. That crowd is Scott's own **2026-08-05
"ensemble casts"** requirement, baked into the spectacular prompt in five places: the
three-creature cast line, the "creative freedom — more creatures welcome" invitation, the
three-position opening, "every character distinct at its own depth", and the template
chase story that needs all three. Right for the house looks; wrong for a portrait. The
analyst now returns **`subject_count`** (1, 2, 3 or "many"); for a look with one or two
subjects the ensemble yields: the cast is trimmed to that many, the picture says *"exactly
two living subjects: … — they are the only creatures anywhere in the picture"*, the
invitation is dropped, and the opening, poise, closing frame and template story are
written for that many. Verified live: two paint-coated subjects on a pale wall, nothing
else. Looks with 3/"many" and every built-in keep the full ensemble.

**Material looks (2026-09-15, same day).** Shawn: "It doesn't even need to be two subjects.
It just needs to be an all paint scene. It's focusing too hard on making the subjects and
not enough on making the texture of the paint thick and beautiful." Every clause of the
spectacular prompt is about *subjects* — who stands where, doing what — and the treatment
is their coating. The analyst now returns **`scene_mode`** (`material` when the substance
IS the picture — paint, liquid, smoke, fabric, glass — vs `subject` when the treatment is a
rendering style applied to characters and places) and the **`material`** itself. For a
material look the prompt leads, right after the lock, with *"The entire picture is thick
glossy wet paint, edge to edge: every form in it is the paint itself … the SURFACE of the
paint is the subject: thick viscous ridges, wet glossy sheen … any creature is formed
entirely out of it, not wearing it"*, the cast is introduced as forms *rising out of* the
material, and the poise clause is the material heaving and splashing. The cast is written
as creatures *sculpted from* the material. Mode, material and subject count are editable
on the card (Edit) so the analyst's call can be overridden by hand. Verified live: a whale
of thick yellow paint in a wave of blue and red paint on a lavender wall.

**Re-analyze.** A style keeps its frames, so `POST /styles/:id/reanalyze` (the card's
*Re-analyze* button) rewrites the card with the current analyst and paints a fresh
preview — no re-upload. The reviewer's name is kept; a failed re-analysis leaves a
usable card usable.

---

## The flow, end to end

### Phase 1 — Designs (stills) · ~$0.03 each, ~20–40s each

1. **Plan.** A batch = 3 signs (spectacular, EON 3-pillar, EON single) × 3 options = 9 designs.
2. **Build prompts.** Deterministic templates (seeded by week + option, so runs are
   reproducible) produce TWO prompts per design: the still prompt (what the picture is)
   and the motion prompt (stored now, used later in Phase 2).
3. **Guardrail.** The still prompt is checked (no nudity + configured deny-terms) BEFORE spend.
4. **Generate.** Seedream v4 renders the still (spectacular: 4096×1132).
5. **No frame plate — anywhere** *(2026-08-14)*. Nothing is ever composited. The frame
   exists only because Seedream paints it (the still prompt demands it) and Seedance
   maintains it. What Scott reviews and what Seedance animates from is the raw model still.
6. **Story director** *(2026-08-14, round 3 — "the movement keeps most of the creatures
   still… need story")*. A vision LLM is shown the ACTUAL generated still and scripts one
   story paragraph from what is really in it — the real characters, the real painted
   scenery used as cover and props (the shark hunts the fish through the seaweed *it
   generated*), constant travel between the deep distance and the frame plane, and a
   decisive payoff (the catch, the escape, the transformation). The engine wraps that
   paragraph in the fixed motion contract; the LLM writes story, never rules. Any
   shot-list vocabulary in its output is rejected. Fallback (no key / failure): a
   template chase story with the design's cast. ~$0.01/design (`ARTWORK_DIRECTOR_MODEL`,
   default gpt-4o-mini).
7. **QA.** A luma check catches black/blank renders.
8. The design lands on the dashboard for review (approve / pass / keep & explore / tweak).

### Phase 2 — Videos · one Seedance call per design, only on APPROVED designs

8. **Guardrail again** on the stored motion prompt, before the expensive spend.
9. **One Seedance 2.5 call.** Inputs, exactly:
   - `image_url` — the approved still, **pre-letterboxed by us to 16:9** *(2026-08-15:
     fed the raw 3.62:1 art, Seedance sometimes re-staged it as a tiny picture floating
     in its own canvas — the aspect decision is now OURS: pure black margins we add,
     art spanning full width, a canvas the model natively produces; extraction strips
     exactly the bars we added)*
   - `prompt` — the stored motion prompt (full text below)
   - `duration` — **30s** (the full piece; env `GEN_SPECTACULAR_DURATION_S=10` drops back
     to cheap iteration rounds). EON pieces: 15s.
   - `resolution: 720p` · `aspect_ratio: auto` · `generate_audio: false`
   - **No end frame.** Nothing else. No stitching exists anywhere.
10. **Topaz 4K upscale — ON** *(re-enabled 2026-08-18)*. The 720p Seedance render is
    upscaled 4× by Topaz before download (billboards need it at street scale). Best-effort:
    a failed upscale delivers the un-upscaled clip rather than losing the paid generation.
    `FAL_UPSCALE=0` turns it back off for fast/cheap visual iteration.
11. **Letterbox extraction: geometry + measured edges, never-pad, never-stretch**
    *(2026-08-14 rounds 2+4; 2026-10-21 Jeff: "letterboxed or with an L shape black box")*.
    Seedance can't output the extreme 3.6:1, so it letterboxes the art in a taller canvas.
    Three steps, each the next one's safety net (`bars.js`):
    1. **Geometry** — the bars' position is computed from the design aspect vs the raw
       canvas — never cropdetect alone, which couldn't tell padding from the artwork's own
       painted black frame and ate the frame on the cheetah render. The crop happens only
       after PROOF that the stripped regions measure near-black.
    2. **Measured residue** — Seedance drifts (a slow zoom or pan), so step 1 could leave a
       sliver of padding on one or two edges (the L shape), or fail its proof and ship the
       whole padded canvas (the letterbox). The clip's real content box is now measured
       over its full length and every edge that is proven flat black (mean luma ≤ 28, no
       pixel above 80) is removed. A framed design (option 1) keeps its uniform painted
       border — only the excess over it is stripped; a borderless design keeps no black
       edge at all.
    3. **Fit** — content is never stretched and never padded: if the aspect still mismatches
       the spec it is center-cropped to fill edge to edge, with a loud flag on the card.
    *(2026-10-27, Shawn: "still a long black line along the bottom and a thin black line
    across the right side")* — three tightenings: every stripped edge now **overshoots** a few
    pixels into the art (the model and the upscaler blend art into the bar, so the measured
    boundary is a dark fade, not a line); no sliver is too thin to count; and a framed
    design's allowance is **measured on the approved still** (where the frame is painted)
    instead of guessed from the video. Then a **last pass at the delivered size** *(rebuilt
    2026-10-27 on Shawn's two real files)*: every black edge is measured **frame by frame** at a
    pure-black threshold (per-row mean ≤ 24 — real padding measures 16-17, the darkest night
    scenery 37+) and the **worst case per edge over the whole clip** is cut in one stable crop,
    plus the fade overshoot and a 2px safety margin on every edge, never more than 10% of an
    axis; then scaled straight back to spec (center-cropped if the cut changed the aspect by
    more than 5%). Frame-by-frame matters: on the Masquerade file the picture drifted inside
    its canvas, so pure-black bottom/right edges were there in a third of the frames and gone
    in the rest — every whole-clip average saw "dark grey" and kept them. The painted frame is
    excused by the still's measurement. 3-second excerpts of both real files live in
    `server/test/fixtures/` and must ship clean in every test run.
    Finally the **delivered file itself is audited**: any proven-black edge or dark edge
    line left on it raises a red "do not send" flag on the row.
12. **QA.** Saturation-drift measurement (warning only — Seedance colors can drain), and
    **frame-order fidelity** *(2026-08-15)*: SSIM of the clip's first and last frames vs
    the approved still, logged on every render — a card flag fires whenever the END
    resembles the still more than the start ("the model animated toward the input"), so
    the first-frame-vs-last-frame question is answered with data, not eyeballing.
13. **Conform.** Exact-fit scale to delivery spec — spectacular **1692×468** *(Jeff's
    2026-10-21 email: "final renders should be: Spectaculars - 1692w x 468h"; was 4K-class
    3840×1062, identical aspect)*; EON at
    **Jeff's panel-native sizes** *(2026-08-21 email: spine 64×384, face 256×384,
    3-pillar master 960×384)*. **Nothing is composited onto the video** — the file
    ships exactly as the model made it. EON masters are still sliced into per-panel
    files for the review screen, but **delivery to Jeff is the ONE master file** —
    spines + faces side by side in a single 960×384 strip (320×384 for a single
    pillar), which he asked for to speed up his turnaround. EON also skips the Topaz
    pass (720p already exceeds 384px output — pure savings); the spectacular keeps it.
14. **Ledger.** Exact cost recorded per row from fal's token formula + the real model string.

### Phase 3 — Ship

15. Scott approves videos → **Send to Jeff** → Google Drive upload — the spectacular as
    its own file, each EON set as ONE wrapped master strip — + Gmail notification +
    Sent-history log.

---

## The exact prompts (live now)

### Still prompt — spectacular (example: option 1, week of 2026-08-17)

> An ultra-wide trompe-l'oeil deep-relief composition in perfectly frontal, dead-centered, symmetrical one-point perspective. Style: *[family style — rotates per batch]*. Composition: the picture's border IS a thick matte-black frame — flat matte-black strips run along the top edge, bottom edge, left edge and right edge of the picture, meeting at the four corners, flush with the picture's edges on all sides. Just inside those black strips the image darkens into pure matte-black depth on all four sides — a soft black inner shadow, as if the scene sits deep behind the black border — and through the opening the scene recedes into deep vivid distance. The frame is never shown as an object […] The black frame is perfectly plain and flat: uniform width on all four sides, sharp square corners, a smooth matte surface — no molding, no ornament. The scene is home to an ensemble of characters: *[cast — rotates per batch]*. **Beyond that cast there is full creative freedom — any characters and scenery that serve the scene are welcome: creatures, people, living objects, anything with personality.** This is how the story opens: *[opening tableau]*. **Whatever moves onto the frame's inner edge is rendered IN FRONT of the black strips**, partially covering them and casting soft shadows onto them — unmistakably closer to the viewer than the frame plane. Every element stays well inside the picture's borders: nothing but the black frame itself ever touches the picture's edge, and nothing is cropped by the picture's boundary […] High-contrast lighting: a bright, saturated hero subject against a deep, dark background […] Ultra high detail. **No text, no logos, no watermarks.**

*(Style family + cast + opening tableau now rotate per BATCH — every "New batch" gets fresh
subjects and environments; the frame and containment language is identical every time.)*

### Still prompt — spectacular options 2 & 3 (borderless, 2026-08-18)

> An ultra-wide cinematic full-bleed composition with sweeping 3D depth. Style: *[family
> style]*. The scene fills the ENTIRE picture edge to edge and corner to corner — one
> continuous, deep, living world with no border, no frame, no vignette, no dark edges:
> pure immersive scenery everywhere. *[cast + creative freedom + opening tableau: keeper
> dominating one third mid-motion, hero streaking in from the far edge trailing light,
> companion sweeping through the deep middle distance — the whole scene already surging]*
> […mid-motion, contrast and no-text clauses as above.]

*(Options 2 and 3 mirror which side the keeper holds, so they don't read as clones.)*

### Motion prompt — spectacular (per-design: the story is written FROM the design's still)

> Fixed camera, locked-off shot […] **One single continuous take — no cuts, no shot changes, no new angles, no transitions, ever.** ***[STORY — written by the vision director from the actual still: a hunt/chase/journey using the real characters and real painted scenery as cover, traveling between the deep distance and the frame plane, ending in a decisive payoff. Template fallback: "A chase with real stakes plays out across this one take: [hero] flees across the full width of the scene with [companion] in relentless pursuit — weaving through the painted scenery, ducking behind it, breaking cover, diving from the deep distance up to the frame itself and back — until the chase peaks at [keeper], where the pursuit ends in one decisive dramatic payoff and the whole world erupts with light."]*** **The clip begins exactly on the picture's frozen moment and immediately moves AWAY from it — the story never returns to, recreates, or ends on the arrangement shown at the start (arrival-shaped stories made the model animate TOWARD the still, turning the preview into the last frame).** **Every character is in motion at every single moment of the clip — none of them ever stands still, poses, hovers or waits. The environment is a character too: the ENTIRE scene is in constant vigorous motion — water flows, plants whip, drips run, mist churns, light pulses — the scenery visibly reacts to every character passing through it; no region of the picture is ever calm; every pixel is alive.** **The action travels in depth the whole time — from the deep distance up to the frame plane at the very front and back again.** The characters interact with the frame — climbing onto the black border, sliding along its strips, leaning over its inner edge, casting light and moving shadows onto it — with their entire form inside the picture at all times. The matte-black frame stays perfectly fixed […] The viewpoint never travels into the scene. **Rapid, exciting, high-energy movement — never static, never jittery.** Saturation stays rich and maxed for the entire duration.

The **minimal contract**, tuned per your 2026-08-14 notes: framing locked (the
first-frame=last-frame line is gone), one take, characters work ONTO the frame with their
whole form always inside the picture, rapid + exciting motion welcomed, colors held —
everything else is the model's choice.

### Motion prompt — spectacular options 2 & 3 (borderless variant)

Same contract minus every frame rule, plus a maximum-intensity clause. The story is still
written by the vision director from the actual still (its brief switches to the borderless
edition: full-bleed, free edge entries/exits, "the most exciting ten seconds of a great
film"). The wrapper keeps: camera lock, one take, departure, every-character motion,
living environment, letterbox-margin dead space, anti-drift. It swaps in:

> The scene is full-bleed with no frame or border: characters may sweep in and out across
> the picture's edges freely, entering and exiting the shot like living things crossing a
> window. No single character ever fills the whole screen or blots out the scene — even at
> its closest and largest, the world around it stays visible. […] Maximum intensity: this
> is the most kinetic, most breathtaking version of this scene possible — relentless
> speed, dramatic near-misses, explosive turns, the whole world surging with the story.

---

## The criteria (what "correct" means)

| # | Criterion | Enforced by |
|---|---|---|
| 1 | **Option 1 only:** black frame flush at the perimeter, all 4 sides, the whole clip. **Options 2–3:** NO frame anywhere — pure full-bleed scenery to every edge | Still prompt paints it (or bans it); motion prompt maintains it — no compositing anywhere |
| 2 | One continuous take — zero cuts | Motion prompt (no timestamps/beats anywhere — they read as a shot list) |
| 3 | Camera never moves, never enters the scene | CAMERA_LOCK + viewpoint rule in motion prompt |
| 4 | **Option 1:** anything may pass IN FRONT of the frame — wingtips over the strips, paint bursting across it, even briefly covering it (that IS the pop-out). The ONE boundary is the picture's outer edge: nothing is ever clipped by the image edge or fills the whole screen. **Options 2–3:** edges are free crossings (normal cinematography); only a character filling the whole screen stays banned | Motion prompt + director brief (clarified 2026-08-15: frame = playground, image edge = law; split 2026-08-18) |
| 5 | Nothing composited over the still OR the video, ever | Pipeline: frame plate fully removed 2026-08-14 |
| 6 | Colors never wash out / drift grey | Constancy clause + post-hoc saturation QA warning |
| 7 | Any characters welcome — creatures, people, living objects; no text/logos/watermarks | Still prompt creative-freedom clause; nudity guardrail before every spend |
| 8 | Fresh subjects + environments every batch | Prompt seed now salts with the batch id — no weekly repetition |
| 9 | Failures are visible, never masked, never stretched, **never padded** | Geometry + measured edge strip (`bars.js`); a true aspect mismatch → center-cropped to fill + flagged; the delivered file is audited for leftover black edges |
| 11 | The motion has a story — beginning, journey, payoff — with zero timestamps | One untimed story sentence naming the design's own cast |
| 10 | Delivery: exact pixels (spectacular 1692×468 per Jeff 2026-10-21; EON one master 960×384 — spine 64 + face 256 per pillar, per Jeff 2026-08-21) | Conform exact-fit; EON ships the single wrapped master and skips Topaz |

## The painter: GPT Image 2.5 (Shawn, 2026-09-15)

Shawn: "the image generation is a problem. It generates almost instantly, which is weird
for an allegedly high quality image. Let's use gpt image 2.5 so it's crazy quality and
more prompt adherent." Stills now come from **GPT Image 2.5 Flare** on fal
(`openai/gpt-image-2.5/flare/text-to-image`, quality `xhigh`) instead of Seedream v4.
Same interface: the output URL is the first frame Seedance animates.

- **Sizes.** GPT Image caps custom sizes at 3:1 (multiples of 16, long edge ≤ 3840, 0.66–8.3
  MP). The spectacular is 3.62:1, so the borderless tracks are painted at 3:1 and the centre
  is **cropped to the sign's aspect** before review, storage and the video (the cropped
  file is re-hosted on fal so Seedance starts from exactly what was approved). The
  **framed track (option 1) keeps Seedream**, whose native 3.62:1 keeps the painted border
  at the true edges — a border cropped from a 3:1 canvas loses its top and bottom strips.
  EON sizes fit GPT Image as-is (the single pillar is scaled to the pixel budget).
- **Cost.** Estimated from fal's published points (4K high ≈ $0.10): a 3:1 spectacular
  still ≈ $0.07 at high / **≈ $0.14 at xhigh**; EON similar. Was $0.03 flat. Each row
  carries the painter's own figure in `cost_usd`.
- **Switch back** with `STILL_PROVIDER=seedream`; pick Sunburst (slower, finer) with
  `FAL_GPTIMAGE_MODEL=openai/gpt-image-2.5/sunburst/text-to-image`.

## Current knobs & numbers

| Setting | Value now | Change via |
|---|---|---|
| Spectacular length | **30s** (full piece) | `GEN_SPECTACULAR_DURATION_S` (10 = iteration mode) |
| EON length | 15s | `GEN_EON_DURATION_S` |
| Motion model | Seedance 2.5 @720p | `FAL_SEEDANCE_MODEL` / `FAL_RESOLUTION` |
| Upscale | **ON** — Topaz 4× to 4K-class | `FAL_UPSCALE=0` turns it off for iteration |
| Cost per spectacular render | **~$16.20** at 30s + Topaz (~$4.60 at 10s, no upscale) | — |
| Time per video | ~10–20 min at 30s + Topaz | — |
| Still / design | GPT Image 2.5 Flare xhigh ≈ $0.14, ~30–90s (framed track: Seedream $0.03) | `STILL_PROVIDER`, `FAL_GPTIMAGE_QUALITY` |

## Iteration log (why things are the way they are)

- **08-10:** Seedance 2.5 adopted (native long take). Stitching deleted. End-frame anchor
  removed (motion felt obligated). Story arcs attempted.
- **08-11:** Geography/role-based arcs attempted; video frame plate turned off (it stamped
  a band + gradient OVER characters).
- **08-14 (Test Art review):** hard cut found at t=9.67s — exactly a prompt "movement"
  boundary → **all beat/timestamp structure removed; prompt reduced to the minimal
  contract**. Remaining plate gradient killed for good.
- **08-14 (now):** movement still minimal, cuts still appearing → **10s iteration mode**
  for ~$5.40/round. Next levers if cuts persist at 10s: reference-to-video endpoint,
  first-frame-weight parameters, or an automated cut-detector QA gate that auto-rejects
  and re-rolls a clip containing a scene change (scdet — the same detector used to find
  the 9.67s cut — costs nothing and could save a bad $5 render from reaching review).
- **08-18 (split tracks):** "it's already late — I wanna get this out and running to WOW"
  → option 1 stays the framed mastery track; options 2 & 3 go borderless full-bleed,
  tuned for maximum intensity and story, ready to ship while the border keeps being
  mastered on option 1.
- **10-21 (Jeff: "letterboxed or with an L shape black box"):** the week-of-10-19 files
  reached Jeff with padding on them. Root cause: the post-render bar strip trusted
  geometry alone — when Seedance drifted the art a few percent, the strip left a sliver
  (the L shape), and when the drift failed the proof step the fallback delivered the whole
  padded canvas (the letterbox). Now the real edges are measured over the whole clip and
  stripped after proof, the final fit never pads (center-crop instead), and the delivered
  file is audited for leftover black. Same email: spectacular delivery size is now his
  native **1692×468** (was 4K-class 3840×1062, same aspect).
- **08-18 (production mode):** iteration mode over — spectaculars back to the full 30s
  piece and Topaz 4K upscale re-enabled for real deliveries (~$16.20/render).
  `GEN_SPECTACULAR_DURATION_S=10` + `FAL_UPSCALE=0` bring back cheap iteration rounds.

## The reference's movement (2026-11-30)

The first video made from a reel style (the serpent Spectacular) came back with the note: "there's a lack of motion… it should also take inspo from the movement and motion of the style references." The style had carried over the reel's colours and subject, and almost nothing of how it moved.

What was wrong:

- The style card held one short phrase about movement. For that reel it read "slow and drifting, serene yet ominous": a mood, with nothing about what moves, which way, or in what rhythm.
- That phrase was one clause in a 3,000-character video prompt. Every other line asked for the house chase at maximum intensity, so the video was told "slow and drifting" and "explosive, relentless" at once.
- The story writer, which scripts the action from the finished still, was never told how the reference moves.

What changed:

1. **The card describes the movement.** The analyst writes a new `movement` field: two or three sentences on what moves, how, in which direction, and in what rhythm. It describes the kind of movement and leaves speed out, so it no longer argues with the house tempo. Editing and camera words stay banned, as before.
2. **The story is written in that movement.** `directStory` receives it (`movementLine`) and builds the plot out of it.
3. **The video prompt states it as the rule** for every character and the scenery (`movementFor`), and the stock lines that describe some other movement (water, plants, near-misses, explosive turns, "maximum intensity") stand down for that style (`composeSpectacularMotionPrompt`). The camera lock, the one-take rule, the frame rules and the colour rules are unchanged.
4. **Older styles fill themselves in.** A reel style read before this date has no `movement`. The first batch that uses it reads the movement from the frames already stored (`styles/movement.js`), saves it on the card and carries on. That is one small vision call per style, once, about two cents. It asks only that one question, so the style's look is not rewritten. A still-image style, a built-in style, and a failed read are all left exactly as they were.

Not changed, deliberately: the camera stays locked, so a reel whose appeal is the camera travelling does not carry that over; tempo stays the house's; built-in styles and styles made from a still image produce the same prompts as before.

A design made before this date keeps its stored video prompt. To get the new movement on an existing design, make a new design in that style.

## EON movement and the single accent colour (2026-12-03)

Two gaps seen on the first design made after the movement change (a single EON design in a reel style):

1. **EON video prompts carried two movements.** Only the Spectacular composer stood its stock lines down. The EON prompts (`buildMotionPrompt`, single and connected) kept theirs ("rippling and swirling", "light trails", "Relentless, high-velocity", the stock choreography) right next to the reference's movement. Now, for a style that has a `movement`, the EON prompts describe the scene moving "in this look's own movement" and the stock lines are left out. The structure is unchanged: the locked camera, the journey from one side of the frame to the other on the connected format, the always-moving rule, the seam and colour-constancy rules.
2. **A singled-out colour was painted as half the picture.** A colour rule such as "two colors per frame: white and one muted red" counts and names its colours, so the painter was told only "use these colours". The red came out as the background, as ribbons and as splatter, where the reference has one small red figure. A counted rule that singles one colour out ("one muted red", "a single gold") now marks that colour as the accent (`sceneColours` → `accent`): it appears once, on one small element, never as the background or as streaks.

Looks with no `movement`, built-in looks, and colour rules that single nothing out produce the same prompts as before. Designs made before this date keep their stored prompts.

## The movement is a way of moving, not a cast list (2026-12-05)

The first video made in a reel's own movement (a single EON design in a serpent style) moved like the reel, and also turned into the reel: a draped figure and a floor appeared and the design's main subject was replaced. The style's movement note had described what was in the reference as well as how it moved, and the video model staged it.

1. **The note is written in generic terms.** The analyst is told to describe "the forms", "the main form", "the surroundings" and never the reference's own objects, colours, setting or story.
2. **The video prompt and the story writer say so too.** The movement is performed only by what is already in the first frame; nothing new enters and nothing is replaced (`movementFor`, `movementLine`).
3. **Older notes are read again once.** Notes carry a version (`movement_v`). A note in the earlier wording is re-read from the stored frames the next time the style is used, about two cents, the same way a missing note is filled in. A failed read keeps the old note and tries again next time.

Designs made before this date keep their stored video prompts.

## The movement has no cast (2026-12-06)

Video 711 (serpent style, single EON) no longer added the reference's objects, but it invented a small second head in the centre and let it take over from the approved design's subject. Cause: the generic movement note still gave the forms roles ("converge around a smaller central form"), and the video supplied a form to fill the role.

- The movement note is now written with no cast: it never singles one form out from the rest and gives directions relative to the picture (inward, downward, toward the centre), not relative to another form. `MOVEMENT_VERSION` is 3, so older notes are re-read once on next use.
- The video prompt and the story writer now say the first frame's main subject stays the main subject, in view, to the last frame, and no second creature, head, face or figure appears.

## Real movement, not movement in place (2026-12-06)

Video 714 held the approved design but barely moved: the subject slid from side to side on the spot, its head was never revealed and nothing happened. The rule from that review: movement is always noticeable. A slower reference sets the character of the motion, never its size.

- Every single EON video prompt now carries a travel-and-payoff rule (`realMovementFor`): the main subject physically travels across at least half the picture, the surroundings stream in one direction, and the clip builds to one payoff in its final third where the subject turns and reveals itself fully. Parts of the subject that start outside the frame may come into view; that is the same subject, not something new.
- Both EON formats state that swaying, rippling or sliding on the spot does not count as movement.
- The story writer is told the same for looks taken from a moving reference.
