# Agent context

What the code alone does not tell you.

## Goal in the owner's terms

A pet owner takes photos and a video. The app builds a 3D model of the pet that can be shown and adjusted, works out the key body sizes, and matches them to the shop's own clothes, harnesses and straps, taking fur into account. Cloud or on-device computing are both acceptable.

## Working with the owner

- Writes Chinese and expects answers in Chinese. Uses a Mac.
- Prefers automation over manual entry, and progress over waiting for perfect data.
- Standing decisions are in [04_TECHNICAL_DECISIONS.md](04_TECHNICAL_DECISIONS.md). Ask before reversing one. In particular, do not rent a GPU, install on the Mac, or email anyone without a new go-ahead.

## Assumptions in force

| Assumption | If wrong |
| --- | --- |
| The animal stands still, sideways, head forward | Points and sizes are off |
| Marker or card is at the same distance from the camera as the body | Scale error |
| Chest section is close to an ellipse | Girth error for unusual shapes |
| Loft is even around the body and typical for the coat type | About 6.3 cm of girth per cm |
| Weight predicts chest alike across breeds | Holds within 6% on the tested breeds only |
| A snug tape equals what a harness strap touches | Wrong harness size |

## Conventions

- **Language**: interface text, error messages, code comments and `pet-fit` READMEs are in Chinese. Identifiers are English. These handover files are English.
- **Units**: centimetres and kilograms. Name anything that is a ratio as such.
- **Uncertainty**: sizes carry one standard deviation (`sigma`). The interface shows two.
- **Constants**: state the source, or say it is judgement.
- **Shared constants**: `core/coat.ts` and `studio/names.py` must match; a test checks it.
- **User errors** in Python raise `UserError` with a Chinese sentence the user can act on.
- **Commits**: `feat(pet-fit): …`, `fix(pet-fit): …`, `docs(pet-fit): …`. One subject per pull request.
- **Style**: `pet-fit` code is compact, with long lines. Match it; do not reformat.
- **Upstream files**: change as few as possible, to keep future merges easy.
- **Tests**: every behaviour fix comes with a test. State only checks that were really run.

## Mistakes to avoid

- Working from a checkout older than 2026-12-27 and concluding that pet fit does not exist.
- Letting generated views or splat appearance feed measurements.
- Storing centimetres in `runs.result`.
- Using the measured part's own tape value for its scale, then calling the result accurate. `outer_sizes()` removes it; keep that.
- Tuning to the 23 mannequins or to one animal.
- Treating `sizes.json` or `samples.ts` as real products.
- Adding a model or dataset without checking that commercial use is allowed.
- Copying reference images into the repository.
- Forgetting `git add -f` for new files in `docs/`.

## Glossary

| Term | Meaning |
| --- | --- |
| Tape / 软尺 | Snug tape measurement, over compressed fur |
| Loft / 蓬松毛层 | Fur thickness from the compressed surface to the visible outline |
| Outer / 外轮廓 | Girth of the visible outline, before the fur correction |
| Raw ratios | Sizes in units without a real length |
| Scale / 比例 | The real length that turns ratios into centimetres |
| Side lane, scan lane | Photo and frame queue, 3D reconstruction queue |
| Correction / 修正 | The fitted formula from outline to tape |
| Splat, SOG, PLY | 3D Gaussian model and its file formats |

## Unknown

- How far upstream has moved since this fork's `main`, and whether merging conflicts.
- Whether GitHub Actions is enabled on the fork.
- Behaviour on macOS, on GPUs and on real phones.
- Exact origin of several fur and error constants.
- Full detail of upstream Rust internals; they were mapped, not reviewed.
