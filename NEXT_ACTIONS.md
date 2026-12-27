# Next actions

In priority order, as of 2026-12-27. Status labels: [docs/agent_handover/00_START_HERE.md](docs/agent_handover/00_START_HERE.md). Issue numbers refer to [03_DEVELOPMENT_STATUS.md](docs/agent_handover/03_DEVELOPMENT_STATUS.md).

Until PR 1 to 3 are merged, branch from the head of the last open pull request in the stack.

| # | Action | Who | Status |
| --- | --- | --- | --- |
| 1 | Merge PR 1, 2, 3 | Owner | Waiting |
| 2 | Provide 3 taped dogs and a size chart | Owner | Waiting |
| 3 | Run pet fit tests in CI | Agent | PLANNED, ready |
| 4 | Two-size advice for taped sizes near a boundary | Agent | PLANNED, ready |
| 5 | Count correction thresholds per species | Agent | PLANNED, ready |
| 6 | First run on a Mac | Owner and agent | Waiting on 2 |
| 7 | Validate on real dogs | Agent | Waiting on 2 and 6 |
| 8 | One sizing rule and chart format | Agent | PLANNED, best after the chart in 2 |
| 9 | Combine estimates, review the bulldog ratio | Agent | Waiting on 7 |
| 10 | Smaller fixes | Agent | PLANNED, ready |

## 1. Merge the stacked pull requests

- **Depends on**: the owner's review. An agent must not merge.
- **Order**: 1, 2, 3, then the handover documents. Retarget each next pull request to `main` after the one below it merges, and check that its diff still shows only its own work.
- **Done when**: `main` contains `pet-fit/studio/`, and the vitest and pytest commands in [CLAUDE.md](CLAUDE.md) pass there.

## 2. Collect the first real data

- **Needed from the owner**: one short-haired, one long-haired and one small dog. For each: standing side photo, photo from straight above, weight, tape back, neck, chest measured twice, and fur thickness. Also one real harness or clothes size chart.
- **Done when**: files are available locally. Do not commit them; the repository is public.

## 3. Run pet fit tests in CI

- **Files**: a new workflow in `.github/workflows/`; read `docs.yml` there for the style.
- **Work**: on changes to `pet-fit/**`, `package*.json`, `src/components/GaussianViewer/**` and the workflow itself, run `npx vitest run pet-fit`, `npm run build:pet-fit`, `npm run build:pet-studio`, and `pytest` in `pet-fit/server`.
- **Depends on**: Actions being enabled on the fork, which is UNKNOWN. Stacked pull requests do not target `main`, so do not limit the trigger to `main`.
- **Done when**: a pull request that touches only `pet-fit/` shows the check, and a deliberately broken test turns it red on a trial commit.

## 4. Two-size advice near a boundary

- **Issue**: 3. A taped chest is given a sigma of 0.
- **Files**: `pet-fit/server/petfit/studio/library.py` (`record()`), `studio/sizing.py` (`recommend()`), `pet-fit/server/tests/test_studio.py`.
- **Work**: give tape values a realistic uncertainty. `tapeEstimate` in `pet-fit/core/coat.ts` uses the larger of 0.5 cm and 1.5%; public data shows about 4% between two people. Compare a few values on `weight-chest.csv` before choosing, and report how often two sizes would be shown.
- **Done when**: a tape value next to a boundary gives two sizes, one in the middle gives one, the page shows both clearly, and the choice of sigma is explained in `pet-fit/studio/README.md`.

## 5. Count correction thresholds per species

- **Issue**: 6. The code counts all animals; the README promises 3 per species.
- **Files**: `studio/library.py` (`adopt()`, `refresh_fit()`, `calibration()`), `studio/calibrate.py`, `pet-fit/studio/AccuracyPage.tsx`, `pet-fit/server/tests/test_studio.py`.
- **Done when**: 9 dogs and 1 cat do not trigger automatic adoption, 10 dogs do, a species below 3 keeps its starting values, and the page and README say the same as the code.

## 6. First run on a Mac

- **Files**: `pet-fit/studio.command`, `pet-fit/studio/README.md`.
- **Depends on**: action 2 and the owner's go-ahead.
- **Done when**: a clean Apple silicon Mac with macOS 15+ starts the platform, a photo is measured, a short video finishes 3D reconstruction, and a second start skips the installed parts. Record the times.

## 7. Validate on real dogs

- **Files**: no code first. Record results in [06_DATA_AND_VALIDATION.md](docs/agent_handover/06_DATA_AND_VALIDATION.md), without identifying details.
- **Work**: enter the data, confirm the points, and compare photo, weight and scan with tape for each part.
- **Done when**: the error per dog, part and method is recorded, and the README's accuracy section separates real from synthetic results. Do not tune constants to these three dogs.

## 8. One sizing rule and chart format

- **Issue**: 5.
- **Files**: `pet-fit/core/sizing.ts`, `pet-fit/core/samples.ts`, `pet-fit/server/petfit/studio/sizing.py`, `pet-fit/studio/ChartPage.tsx`, `pet-fit/reference/sizes.json`.
- **Work**: agree one definition of body size and garment size, then use one implementation, for example through the existing `pet-fit/core/cli.ts`.
- **Done when**: the same chart and animal give the same size on both pages, proved by a shared test case.

## 9. Combine estimates and review the bulldog ratio

- **Issues**: 4 and 7.
- **Files**: `studio/measure.py` (`estimates()`), `pet-fit/reference/breeds.csv`.
- **Done when**: held-out error on real animals is lower than with the current rule. Without that evidence, leave both as they are.

## 10. Smaller fixes

| Fix | File | Done when |
| --- | --- | --- |
| Count failed sign-ins per address (issue 9) | `studio/app.py` `sign_in()` | One device's failures do not block another; tested |
| Download models behind a proxy (issue 11) | `pet-fit/studio/fetch-model.mjs` | Works with `HTTPS_PROXY` set, or the README names the setting |
| Unused `compressed` values (issue 10) | `pet-fit/core/coat.ts` | Removed, or used with a source |

## Not now

New product features, model training, renting a GPU, cloth simulation, and refactoring upstream Rust. Reasons are in [04_TECHNICAL_DECISIONS.md](docs/agent_handover/04_TECHNICAL_DECISIONS.md).
