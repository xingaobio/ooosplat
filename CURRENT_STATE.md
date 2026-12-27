# Current state

Snapshot of 2026-12-27. Checks ran at commit `a227303`; `main` had the same content after PR 3 was merged. Update this file whenever work lands. Labels and background: [docs/agent_handover/00_START_HERE.md](docs/agent_handover/00_START_HERE.md).

## In short

- Pet fit works as software on synthetic and public material. **It has not been validated on a real animal.**
- `main` holds upstream v0.9.2 plus all pet fit code. PR 1 to 4 were merged on 2026-12-27.
- Progress now depends mostly on the owner's taped animals and size chart.

## Implementation

| Part | Status |
| --- | --- |
| Measuring core, `pet-fit/core/` | IMPLEMENTED |
| Try-on page, `pet-fit/app/` | IMPLEMENTED as a prototype with sample products |
| Reconstruction service, `pet-fit/server/petfit/` | PARTIAL: synthetic video on CPU only, not deployed |
| Data platform, `pet-fit/studio/` and `pet-fit/server/petfit/studio/` | PARTIAL: complete flow, accuracy unproven, never run on a Mac |
| Size advice | PARTIAL: provisional charts, no boundary advice for taped sizes |
| Correction from tape data | PARTIAL: tested in code, no real data |
| Phone app, accounts, hosting, model training | PLANNED: no code |
| Desktop app | IMPLEMENTED upstream; not modified here |

Details and known issues: [03_DEVELOPMENT_STATUS.md](docs/agent_handover/03_DEVELOPMENT_STATUS.md).

## Active work

None in progress. Merged on 2026-12-27, in this order:

| PR | Head | Content |
| --- | --- | --- |
| [1](https://github.com/xingaobio/ooosplat/pull/1) | `d994c83` | Try-on page and reconstruction service |
| [2](https://github.com/xingaobio/ooosplat/pull/2) | `d78a799` | Dog and cat data platform |
| [3](https://github.com/xingaobio/ooosplat/pull/3) | `a227303` | Four fixes from the code review |

[PR 4](https://github.com/xingaobio/ooosplat/pull/4) added these handover files and changed documentation only. No CI ran on any of them, nor on `main` after PR 3 was merged.

## Recent changes

- 12-24 to 12-25: try-on page, reconstruction service (PR 1).
- 12-25 to 12-27: data platform, automatic recognition and points, top-down chest width, chest from weight (PR 2).
- 12-27: fixes for stale results, double start, CSV species change and stuck uploads (PR 3).
- 12-27: this audit. No application code changed.

## Verified in this audit

Linux x86_64, no GPU, Node 22.24.0, Python 3.13.18, Rust 1.100.0.

| Check | Result |
| --- | --- |
| `npx vitest run` | 1,283 passed, 1 skipped; 81 of them are `pet-fit` |
| `pytest` in `pet-fit/server` | 64 passed |
| `npm run test:diagnostics` | 8 passed |
| `npm run test:engine-scripts` | 109 passed, 4 skipped |
| `npm run test:inference-bundle` | 12 passed |
| Rust library tests | 1,406 passed, 68 ignored, 1 failed as root. The failing test passes as a normal user, see below |
| Rust binary tests (`--bins`) | 2 passed, 1 ignored |
| Rust documentation tests (`--doc`) | none exist |
| `cargo fmt -- --check` | clean |
| `cargo clippy --all-targets -- -D warnings` | clean |
| `npm run build`, `build:pet-fit`, `build:pet-studio` | succeeded |
| `npm run setup:engines`, `verify:engines`, `verify:colmap-lock`, `verify:licenses`, `verify:telemetry` | succeeded |
| `npm run verify:docs` | passed, including the new files |
| Data platform started, animal added over HTTP | 10 kg dog: chest 52.4 ± 3.1 cm, harness S to M. Chest taped at 53 cm: M, no range |
| Data platform started twice on one folder | Second start refused, as intended |
| Data platform with downloaded models | Species and breed recognition loads |
| Reconstruction service started | Health endpoint and page answer. A job was not run |

`cold_persist_journal_does_not_invalidate_saved_sfm` fails only when tests run as root.

## Not run

- A full video reconstruction. An earlier synthetic CPU run is recorded in PR 2.
- Anything on macOS, Windows, a GPU, a phone, or a real animal.
- `pet-fit/studio.command`, desktop packaging, Playwright tests, inference worker tests, ignored Rust tests.
- Clicking through either web page in a browser.

## Immediate blockers

1. Real photos, weights and tape sizes of at least 3 dogs, from the owner.
2. The owner's own harness and clothes size chart.
3. The owner's go-ahead to install the platform on the Mac, postponed until item 1 is ready.
