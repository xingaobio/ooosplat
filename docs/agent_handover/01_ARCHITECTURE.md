# Architecture

Labels are defined in [00_START_HERE.md](00_START_HERE.md).

## Overview

```text
Repository
├── OOOSplat desktop app (upstream)          pet-fit (this fork)
│   React UI  src/                           core/    measuring and sizing, TypeScript, no UI
│     │ Tauri commands                         ├── app/     try-on web page (browser)
│   Rust backend  src-tauri/src/               ├── studio/  data platform UI (browser)
│     │ child processes                        └── server/petfit/
│   FFmpeg → COLMAP → (MoGe-2) → Brush              ├── reconstruction service, port 8000
│                                                   └── studio/  data platform, port 8010
└── shared: pinned engines (engines/, scripts/) and src/components/GaussianViewer/PreviewBackend
```

`pet-fit` does not call the Rust backend. It runs the same COLMAP and Brush binaries directly from Python, and its 3D page imports one renderer helper from `src/components/GaussianViewer/`. It sends no telemetry.

## Pet fit

### Two separate lines

This is the central design rule.

- **Measurement line**: real frames, a real length for scale, and a parametric body give centimetres. Generated or guessed views must never enter it.
- **Display line**: the Gaussian splat and the photo texture only need to look right.

### Surfaces and fur

A furry animal has three surfaces: skin, compressed fur (what a tape or strap touches) and loft (what a camera sees).

- Harness: compare the snug tape chest girth with the chart. Add nothing for fur.
- Clothes: tape chest, plus ease (the larger of 2.5 cm and 6%), plus 30% of the loft thickness as girth.
- Photo or scan: subtract the loft effect to get a tape-equivalent girth.

One centimetre of thickness error is about 6.3 cm of girth error (2π).

### Try-on page: `pet-fit/app/` — IMPLEMENTED as a prototype

```text
photo ─ DeepLab in the browser (LiteRT.js) ─ core/silhouette.ts landmarks ─ core/photo.ts
point cloud ─ core/scan.ts, core/align.ts ───────────────────────────────┐        │
tape or manual input ────────────────────────────────────────── core/measure.ts (tape > photo/scan > manual > example)
                                                                         │
                                            core/sizing.ts (probability per size) ─ scene.ts (PlayCanvas)
```

State is kept in the browser's `localStorage` under `pet-fit-state-v1`. Products and body presets are samples from `core/samples.ts`. Garments are schematic patches, not cloth simulation.

### Reconstruction service: `pet-fit/server/petfit/` — PARTIAL

FastAPI, one worker thread, SQLite job table. Job states: `uploading`, `queued`, `running`, then `done`, `failed` or `cancelled`.

```text
video or 20+ photos
 → FFmpeg candidate frames, keep the sharp ones (pipeline.py)
 → COLMAP feature_extractor, exhaustive_matcher, mapper, model_converter
 → DeepLab + GrabCut masks (segment.py)
 → filter points, add visual-hull points (geometry.py)
 → Brush training → crop, turn upright → SOG file
```

Originals and intermediate files are deleted when a job ends; the model is kept 7 days by default. PARTIAL because it has only run on a synthetic video on a CPU, has one shared key for all users, and is not deployed.

### Data platform: `pet-fit/server/petfit/studio/` and `pet-fit/studio/` — PARTIAL

A local, single-machine library of animals. PARTIAL because its accuracy has not been checked on real taped animals and it has never run on its target, a Mac.

```text
drop photos/videos → PUT /api/records/{id}/media → files + `media` row → `runs` row (queued)
  side lane:  recognise (SigLIP 2) → cut out + joints (BiRefNet, RTMPose; DeepLab fallback)
              → node measure.mjs (core/analyse.ts) → raw ratios saved in runs.result
  scan lane:  the reconstruction pipeline above → raw ratios from the 3D model
on every read:
  raw ratios + scale + chest width + fur + active correction → centimetres → size advice
```

Consequences to know before changing anything:

- **The database stores ratios, not centimetres.** Adding a tape size or changing the correction updates all results without reprocessing media. Do not cache centimetres.
- **Scale priority** (`scale_of()` in `studio/measure.py`): taped back, taped height, ID-1 card, 10 cm marker, taped chest, chest inferred from weight.
- **Chest width** (class `Width`): top-down photo, then the breed ratio, then the species default (dog 0.78, cat 0.84).
- **Best estimate** (`estimates()`): the method with the smallest sigma. For chest this is currently almost always weight.
- **Size advice** (`studio/sizing.py`): a taped value wins and is treated as exact.
- **Correction** (`studio/calibrate.py`): a Bayesian linear fit, `tape = k × outer − fur effect`, by species, method and body part. It is not a neural network. Only human-confirmed points, or scans with landmarks, feed it. It can be used from 3 animals and is adopted automatically from 10, then after every 3 new ones, if held-out error improves.

Python calls TypeScript through a bundled Node program, `.cache/pet-studio-cli/measure.mjs`, built from `pet-fit/core/cli.ts` with JSON on stdin and stdout. **After changing `pet-fit/core`, run `npm run build:pet-studio`** or the server keeps using the old code.

### Security model

Without `PETFIT_KEY` both servers accept local requests only; the platform refuses `--host 0.0.0.0` without a key. Platform writes need the header `x-petfit: 1`. Traffic is plain HTTP, so public use needs HTTPS in front. There are no user accounts.

## Desktop app (upstream) — IMPLEMENTED

```text
media → FFprobe/FFmpeg → COLMAP 4.2.1 → optional MoGe-2 geometry help (Beta, off by default)
      → Brush (OOOBrush ooo-v1.3.0) → final.ply → preview, edit, export
```

- The frontend (`src/app/App.tsx`, `src/lib/backend.ts`) calls Tauri commands in `src-tauri/src/commands/`.
- `src-tauri/src/pipeline/runner.rs` drives the stages, checkpoints and recovery.
- Each project folder has `project.json`, `state.json`, `final.ply`, `work/` and `logs/`.
- An optional local MCP server listens on `127.0.0.1:39877`; see [mcp-v1.md](../mcp-v1.md).
- **Telemetry**: `config/telemetry-endpoint.txt` and `config/diagnostics-endpoint.txt` point to the upstream author's server, and anonymous statistics are on by default. See item 8 in [03_DEVELOPMENT_STATUS.md](03_DEVELOPMENT_STATUS.md).

## External dependencies

| Dependency | Used by | Pinned in |
| --- | --- | --- |
| COLMAP 4.2.1 runtime, Brush, FFmpeg | both | `engines/*.json` |
| React 19, Vite 8, PlayCanvas, LiteRT.js | both UIs | `package-lock.json` |
| FastAPI, NumPy, OpenCV, LiteRT, ONNX Runtime | `pet-fit/server` | `pet-fit/server/requirements.txt` |
| SigLIP 2, RTMPose, BiRefNet lite | data platform | hashes in `pet-fit/studio/fetch-model.mjs` |
| DeepLab v3 | try-on page, service, fallback | hash in `pet-fit/prepare.mjs` |
