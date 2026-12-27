# Environment

Verified on Ubuntu x86_64 with Node 22.24, Python 3.13 and Rust 1.100, without a GPU, on 2026-12-27. Results are in [CURRENT_STATE.md](../../CURRENT_STATE.md). Run commands from the repository root unless noted.

## Requirements

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | 22.12 or newer (docs CI uses 24) | everything |
| Python | 3.12 to 3.14 | `pet-fit/server` |
| FFmpeg, FFprobe | system package | video |
| Rust | 1.100.0, set by `rust-toolchain.toml` | desktop app |
| Tauri system libraries | see Ubuntu steps in [README_EN.md](../../README_EN.md) and `.github/workflows/ubuntu.yml` | desktop app on Linux |
| NVIDIA GPU with Vulkan; driver 580+ for COLMAP CUDA | optional | practical training speed |

## Pet fit

```bash
npm ci

# Try-on page, http://localhost:1430
npm run dev:pet-fit
npm run build:pet-fit            # output .cache/pet-fit

# Python environment
python3 -m venv .cache/dev-venv
.cache/dev-venv/bin/pip install -r pet-fit/server/requirements-dev.txt

# Data platform on any system
npm run build:pet-studio         # output .cache/pet-studio and .cache/pet-studio-cli
node pet-fit/studio/fetch-model.mjs     # about 190 MB
mkdir -p .cache/pet-fit-models && cp .cache/pet-fit-public/vision/deeplab_v3.tflite .cache/pet-fit-models/
PYTHONPATH=pet-fit/server .cache/dev-venv/bin/python -m petfit.studio    # http://localhost:8010

# Data platform on a Mac (Apple silicon, macOS 15+): does all of the above. Never run on a Mac yet.
./pet-fit/studio.command

# Reconstruction service, http://localhost:8000. Needs engines and the DeepLab copy above.
npm run setup:engines
npm run build:pet-fit
(cd pet-fit/server && ../../.cache/dev-venv/bin/python -m petfit)
```

UI development with hot reload for the platform: `npx vite --config pet-fit/studio/vite.config.ts` (port 1431), with the platform server running.

### Settings

All are environment variables, read in `pet-fit/server/petfit/config.py` and `studio/__main__.py`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PETFIT_KEY` | empty | Shared password. Empty means local access only |
| `PETFIT_STUDIO_DATA` | `~/PetStudio` | Platform data |
| `PETFIT_DATA` | `.cache/pet-fit-server` | Service jobs and models |
| `PETFIT_ENGINES` | `engines/linux` or `engines/macos/arm64` | COLMAP and Brush |
| `PETFIT_GPU` | `auto` | `1` or `0` forces COLMAP GPU use |
| `PETFIT_MODEL`, `PETFIT_SPLAT_TRANSFORM`, `PETFIT_WEB` | inside the repository | Path overrides |
| `PETFIT_FRAMES`, `PETFIT_LONG_EDGE`, `PETFIT_STEPS`, `PETFIT_MAX_SPLATS` | 120, 1280, 7000, 200000 | Quality and cost |
| `PETFIT_KEEP_DAYS` | 7 | How long the service keeps models |
| `PETFIT_PORT` | 8010 | Port used by `studio.command` |

Never write a real key into the repository.

## Desktop app

```bash
npm run setup:engines
npm run tauri -- dev             # Vite on port 1420
npm run build                    # front end only
```

Packaging needs `npm run prepare:inference` first; `npm run build:bundle` shows the full sequence. Not run in this audit.

## Tests

| Command | Covers | Time seen |
| --- | --- | --- |
| `npx vitest run pet-fit` | Pet fit TypeScript | 9 s |
| `cd pet-fit/server && python -m pytest -q` | Pet fit Python | 7 to 9 s |
| `npm test` | All front end, diagnostics receiver | about 45 s |
| `npm run test:engine-scripts` | Engine scripts | not recorded |
| `npm run test:inference-bundle` | Inference packaging script | not recorded |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | Rust. Needs `npm run setup:engines` first | long first build |
| `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` | Rust format | seconds |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | Rust lints | 3 min |
| `npm run verify:docs` | Markdown links and format | seconds |
| `npm run verify:engines`, `npm run verify:licenses` | Hashes, notices | seconds |
| `npm run test:e2e` | Native Windows app | Windows only, not run |

There is no lint or format command for TypeScript or Python.

## Traps

- **Rust builds fail without the native engines.** Run `npm run setup:engines` before any `cargo` or Tauri command.
- **`cargo test` stops at the first failing target.** After a library failure, run `--bins` and `--doc` separately.
- **New files under `docs/` are ignored.** Use `git add -f docs/...`.
- **`pet-fit/core` changes do not reach Python** until `npm run build:pet-studio` runs again.
- **Behind an HTTP proxy**, use `NODE_USE_ENV_PROXY=1 node pet-fit/studio/fetch-model.mjs`.
- **Missing models do not stop the platform.** It falls back to manual input. Check `missing` and `recognises` in `/api/options`.
- **Rust tests as root**: `cold_persist_journal_does_not_invalidate_saved_sfm` fails for root and passes for a normal user.
- **After adding rows or changing prompts in `breeds.csv`**, rebuild `breeds.npz` with `pet-fit/server/tools/breed_prompts.py`, or it no longer matches. The script needs `pip install tokenizers` and two files from Hugging Face; its header says which.

## Reproducibility

Pinned: npm and Cargo lock files, Python runtime packages, engine versions and hashes, model hashes. Not pinned: `pytest`, system FFmpeg, Homebrew packages installed by `studio.command`. Training is not guaranteed to give identical splats between runs.
