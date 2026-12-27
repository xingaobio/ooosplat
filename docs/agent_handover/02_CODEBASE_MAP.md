# Codebase map

850 tracked files at `a227303`, 92 of them in `pet-fit/`.

## Pet fit

### `pet-fit/core/`: calculations, no UI

| File | Responsibility |
| --- | --- |
| `body.ts` | Parametric body made of ellipse rings, in cm. Own model, not SMAL |
| `species.ts` | Dog and cat template shapes |
| `coat.ts` | Loft constants and tape calibration for the try-on page |
| `silhouette.ts` | Mask to landmarks, with or without 17 joints |
| `photo.ts` | Card scale, side and top photo to sizes |
| `scan.ts`, `align.ts` | Girth from a point cloud, aligning a cloud to the body |
| `measure.ts` | Merge tape, photo, scan and manual sources |
| `sizing.ts` | Size choice by probability, product CSV import (try-on page only) |
| `garment.ts`, `look.ts` | Schematic garment shapes, photo texture |
| `samples.ts` | Sample bodies and products. **Not real products** |
| `analyse.ts`, `cli.ts` | Measuring shared with the Python platform, and its Node entry point |

Tests: `core.test.ts`, `analyse.test.ts`, `silhouette.test.ts`, and `../app/reconstruct.test.ts`.

### `pet-fit/app/`: try-on page

Entry `main.tsx`, then `App.tsx`. `PhotoPanel.tsx`, `ScanPanel.tsx` and `ReconstructPanel.tsx` are the inputs. `scene.ts` is the 3D view, `segment.ts` the in-browser cut-out, `reconstruct.ts` the service client, `state.ts` the saved state.

### `pet-fit/server/petfit/`: reconstruction service

Entry `__main__.py` (`python -m petfit`), then `app.py` (HTTP), `store.py` (jobs in SQLite), `worker.py` (one thread), `pipeline.py` (stages), `geometry.py` and `segment.py`. `config.py` reads every `PETFIT_*` variable.

### `pet-fit/server/petfit/studio/`: data platform server

| File | Responsibility |
| --- | --- |
| `__main__.py`, `app.py` | Entry (`python -m petfit.studio`), all HTTP routes |
| `db.py` | Schema version 4, migrations in `STEPS`, single-instance lock `hold()` |
| `library.py` | Animals, records, results on read, adopting a correction |
| `jobs.py` | Side lane and scan lane |
| `measure.py` | Scale, chest width, estimates, warnings; calls the Node program |
| `calibrate.py` | Correction fit and held-out error |
| `sizing.py` | Size charts and advice (platform only) |
| `weight.py` | Chest girth from weight, dogs only |
| `outline.py`, `recognise.py`, `top.py`, `ruler.py` | Cut-out and joints, species and breed, top-down photo, 10 cm marker |
| `breeds.py`, `names.py` | Breed table, labels, fur constants |
| `references.py`, `exchange.py`, `files.py` | Web reference catalogue, CSV and ZIP exchange, files on disk |

Tests: `pet-fit/server/tests/test_app.py`, `test_geometry.py`, `test_studio.py`.

### `pet-fit/studio/`: data platform UI

Entry `main.tsx`, then `App.tsx`. Pages: `Intake.tsx`, `PetPage.tsx`, `ChartPage.tsx`, `AccuracyPage.tsx`, `ReferencePage.tsx`, `ExchangePage.tsx`. `Marker.tsx` is the point editor, `ModelView.tsx` the 3D view, `api.ts` the client and its types.

### Other

| Path | Responsibility |
| --- | --- |
| `pet-fit/reference/` | Data files, described in [06_DATA_AND_VALIDATION.md](06_DATA_AND_VALIDATION.md) |
| `pet-fit/studio.command` | Mac launcher that installs, builds and starts the platform |
| `pet-fit/prepare.mjs`, `pet-fit/studio/fetch-model.mjs` | Hash-checked model downloads |
| `pet-fit/server/tools/breed_prompts.py` | Rebuilds `breeds.npz` after `breeds.csv` changes |
| `pet-fit/vite.config.ts`, `pet-fit/studio/vite.config.ts`, `pet-fit/cli.vite.config.ts` | Three separate builds |

## Desktop app

| Path | Responsibility |
| --- | --- |
| `src/main.tsx`, `src/app/App.tsx` | UI entry and main screen (2,956 lines) |
| `src/lib/backend.ts` | Typed calls to Rust |
| `src/components/GaussianViewer/` | Splat preview and editing |
| `src/stores/`, `src/workers/`, `src/i18n/` | State, background work, text |
| `html-viewer/` | Offline HTML export viewer |
| `src-tauri/src/main.rs`, `lib.rs` | App entry and modules |
| `src-tauri/src/bin/splatstudio.rs` | Diagnostic CLI: health, probe, plan, extract, generate |
| `src-tauri/src/commands/` | Tauri commands |
| `src-tauri/src/pipeline/` | Pipeline. `runner.rs` has 14,050 lines, `artifacts.rs` 6,504 |
| `src-tauri/src/engines/` | COLMAP, Brush and FFmpeg wrappers, health, GPU choice |
| `src-tauri/src/{project,tasks,video,reconstruction,planner,presets,process}/` | Domain modules |
| `src-tauri/src/{mcp,telemetry,diagnostics}/` | MCP server, statistics, error reports |
| `src-tauri/inference-worker/` | MoGe-2 worker, separate workspace member |
| `server/`, `db/` | Receiving side of telemetry and error reports |
| `engines/` | Version and hash manifests. Binaries are downloaded, not in Git |
| `scripts/` | Engine setup, verification, packaging, experiments |
| `tests/e2e/` | Playwright tests of the native Windows app, run by hand |
| `.github/workflows/` | CI. No workflow runs the pet fit Python tests |

## Generated or ignored

Do not read or commit: `node_modules/`, `dist/`, `target/`, `src-tauri/gen/`, `.cache/`, downloaded files under `engines/`. Also ignored: `/docs/` (see [00_START_HERE.md](00_START_HERE.md)).

Tracked but generated: `pet-fit/reference/breeds.npz`. Avoid opening it, `package-lock.json` or `src-tauri/Cargo.lock` in full.
