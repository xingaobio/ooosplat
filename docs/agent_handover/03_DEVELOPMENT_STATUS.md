# Development status

As of 2026-12-27, after PR 1 to 4 were merged. Code audited at `a227303`. Labels are defined in [00_START_HERE.md](00_START_HERE.md).

## Pull requests

All were merged into `main` on 2026-12-27, in number order, with merge commits. The branches still exist.

| PR | Branch | Content |
| --- | --- | --- |
| [1](https://github.com/xingaobio/ooosplat/pull/1) | `claude/project-thread-517td4` | Try-on page, reconstruction service |
| [2](https://github.com/xingaobio/ooosplat/pull/2) | `claude/project-thread-yzo6zj` | Dog and cat data platform |
| [3](https://github.com/xingaobio/ooosplat/pull/3) | `claude/project-thread-pi2pen` | Fixes for four review findings |
| [4](https://github.com/xingaobio/ooosplat/pull/4) | `claude/project-thread-jejrpo` | These handover documents |

GitHub reported no check runs on PR 1 to 3, nor on `main` after they were merged, although the changed paths match several workflows. Why is UNKNOWN; Actions may be disabled on the fork.

## Pet fit

| Area | Status | Note |
| --- | --- | --- |
| Parametric dog and cat body, measuring core | IMPLEMENTED | 81 front-end tests cover `pet-fit` |
| Try-on page | IMPLEMENTED | Prototype with sample products |
| Card scale, tape calibration, fur correction | PARTIAL | Constants are judgement values |
| Video reconstruction service | PARTIAL | Synthetic video on CPU only; not deployed |
| Data platform: intake, database, export | IMPLEMENTED | Smoke-tested in this audit |
| Automatic species, breed, coat | IMPLEMENTED | Checked on public photos |
| Automatic points on side photos | PARTIAL | Only clean, standing side views; otherwise mark by hand |
| Chest width from a top-down photo | PARTIAL | Checked on one rendered 3D dog |
| Chest from weight | PARTIAL | Dogs only; no large long-haired dogs or puppies in the data |
| Size advice | PARTIAL | Works, but the shipped charts are provisional |
| Correction from tape data | PARTIAL | Works in tests; no real data has been entered |
| Mac launcher `pet-fit/studio.command` | PARTIAL | Written, never run on a Mac |
| Garment try-on | PARTIAL | Schematic shapes only |
| Phone app, user accounts, cloud hosting | PLANNED | No code |
| Own 3D product models, cloth simulation | PLANNED | No code |
| Fur or body model training | PLANNED | Postponed until there are hundreds of animals |

## Desktop app

IMPLEMENTED upstream at 0.9.2. This fork's only changes outside `pet-fit/` are one dependency and three scripts in `package.json`, test and type-check paths, licence notices, and a `.gitignore` line. Upstream plans are in [ROADMAP_EN.md](../../ROADMAP_EN.md); its open P0 problem is running out of memory when previewing PLY files over 1 GB. How far upstream has moved since the fork is UNKNOWN.

## Fixed in PR 3

- Changing species or photo view during processing kept the old result.
- Starting the platform twice wiped temporary files and restarted a running job.
- A CSV import that changed the species did not measure again.
- Unfinished uploads blocked the video queue.

## Known issues

Severity is about the pet fit goal. "Confirmed" means the code was read in this audit.

| # | Severity | Issue | Where | Evidence |
| --- | --- | --- | --- | --- |
| 1 | High | No real taped animal, real product chart, Mac run or GPU run yet | whole product | Confirmed |
| 2 | Medium | Pet fit Python tests are in no workflow, and no workflow lists `pet-fit/**` as a trigger path | `.github/workflows/` | Confirmed |
| 3 | Medium | A taped chest is treated as exact, so no two-size advice near a boundary. Two people taping the same dog differ by about 4% on average | `library.py` `record()`, `sizing.py` `recommend()` | Confirmed |
| 4 | Medium | Estimates are not combined; the smallest sigma wins, and weight (6%) nearly always beats a photo | `measure.py` `estimates()` | Confirmed. Whether to change it needs real data |
| 5 | Medium | Two different sizing rules and chart formats | `core/sizing.ts`, `studio/sizing.py` | Confirmed |
| 6 | Medium | The 3 and 10 animal thresholds count dogs and cats together. The platform README says 3 **per species** | `library.py` `adopt()`, `refresh_fit()` | Confirmed, code and document disagree |
| 7 | Medium | French bulldog width ratio 0.95 makes mannequin chest error worse (8% to 10% on average) | `reference/breeds.csv` | From the platform README; needs taped dogs |
| 8 | Medium, before any release | The desktop app reports to the upstream author's server by default and carries upstream's name and icon | `config/`, [TRADEMARK_POLICY.md](../../TRADEMARK_POLICY.md) | Confirmed |
| 9 | Low | Failed sign-ins are counted globally, so one device can lock out everyone for a minute | `studio/app.py` `sign_in()` | Confirmed |
| 10 | Low | `compressed` in `core/coat.ts` is not used in any calculation, and its values are probably too high | `core/coat.ts` | Unused: confirmed. Too high: earlier desk estimate |
| 11 | Low | `fetch-model.mjs` ignores `HTTPS_PROXY`; downloads fail behind a proxy unless `NODE_USE_ENV_PROXY=1` is set | `pet-fit/studio/fetch-model.mjs` | Reproduced |

Technical debt upstream: very large files (`runner.rs`, `artifacts.rs`, `commands/mod.rs`, `App.tsx`). Refactoring them would make merging from upstream harder, so leave them.

## Documents that disagree with the code

- `ROADMAP.md` calls `main` 0.9.1; `package.json`, `Cargo.toml` and `tauri.conf.json` say 0.9.2.
- `CONTRIBUTING.md` calls COLMAP "CPU/no-CUDA"; the shipped Windows and Linux runtimes support CUDA, see [engines/README.md](../../engines/README.md).
- `CONTRIBUTING.md` names Windows as the supported development system, while CI also builds Ubuntu and macOS.
- `pet-fit/studio/README.md` and the 3-per-species rule: see issue 6.

## Blockers

| Blocked work | Waiting on |
| --- | --- |
| Accuracy validation and correction | Owner: photos, weight and tape sizes of at least 3 real dogs |
| Real size advice | Owner: own harness and clothes size chart |
| Mac validation | Owner's decision to install; postponed until photos and tape sizes are ready |
| GPU validation | Owner's decision; renting a GPU is postponed |
