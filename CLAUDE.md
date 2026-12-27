# CLAUDE.md

Two products share this repository:

- **Pet fit** (`pet-fit/`), the owner's goal: photos or video of a dog or cat → body sizes and a 3D model → harness and clothes size advice, corrected for fur. TypeScript, React, Python/FastAPI.
- **OOOSplat 0.9.2** (everything else), the upstream desktop app: media → FFmpeg → COLMAP → Brush → 3D Gaussian splat. Tauri 2, Rust, React. This is a fork; change it as little as possible.

Unless told otherwise, work is about pet fit. If `pet-fit/` is missing, you are on `main` before PR 1, 2 and 3 were merged.

**New here? Read [docs/agent_handover/00_START_HERE.md](docs/agent_handover/00_START_HERE.md), then [CURRENT_STATE.md](CURRENT_STATE.md) and [NEXT_ACTIONS.md](NEXT_ACTIONS.md).**

## Where things are

| Path | What |
| --- | --- |
| `pet-fit/core/` | Measuring and sizing logic, no UI. `cli.ts` is called from Python through Node |
| `pet-fit/app/` | Try-on web page |
| `pet-fit/studio/` | Data platform UI |
| `pet-fit/server/petfit/` | Reconstruction service, port 8000 |
| `pet-fit/server/petfit/studio/` | Data platform server, port 8010 |
| `pet-fit/reference/` | Breed, size and reference data |
| `src/`, `src-tauri/src/` | Desktop app UI and Rust backend |
| `engines/`, `scripts/` | Pinned native engines and tooling |

## Commands

```bash
npm ci
npx vitest run pet-fit                    # pet fit front-end tests
python3 -m venv .cache/dev-venv && .cache/dev-venv/bin/pip install -r pet-fit/server/requirements-dev.txt
(cd pet-fit/server && ../../.cache/dev-venv/bin/python -m pytest -q)

npm run dev:pet-fit                       # try-on page, port 1430
npm run build:pet-studio                  # needed before the platform runs, and after any core/ change
PYTHONPATH=pet-fit/server .cache/dev-venv/bin/python -m petfit.studio
./pet-fit/studio.command                  # the same on a Mac, installs everything

npm test && npm run build                 # whole front end
npm run setup:engines                     # once, before any cargo or Tauri command
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run verify:docs                       # after editing Markdown
```

Models, engines, settings and traps: [05_ENVIRONMENT.md](docs/agent_handover/05_ENVIRONMENT.md).

## Rules

- Reply to the owner in Chinese. Interface text, comments and `pet-fit` READMEs are Chinese.
- Generated or guessed views never feed measurements. Only real frames plus a real length do.
- The platform database stores ratios. Centimetres are computed on read.
- Fur, ease and error constants are mostly judgement. Do not tune them to one animal or to the mannequins.
- Never claim real-animal accuracy: none has been measured. Never report a check you did not run.
- `pet-fit/reference/sizes.json` and `core/samples.ts` are placeholders, not products.
- New models and data must allow commercial use; record them in `licenses/THIRD_PARTY_NOTICES.txt`.
- The repository is public: no keys, owner photos, animal records or third-party reference images.
- `/docs/` is git-ignored: use `git add -f` for new files there.
- Match the compact `pet-fit` style. No unrelated refactoring. Behaviour fixes need a test.
- Ask the owner before renting a GPU, installing on the Mac, or contacting anyone outside.

## Priorities and risks

1. Get PR 1, 2 and 3 reviewed and merged, in that order.
2. Validate on 3 real taped dogs and load the owner's own size chart. Both wait on the owner.
3. Meanwhile: put pet fit tests in CI, and fix the size boundary and per-species threshold issues.

Main risks: no real-animal validation, never run on a Mac or GPU, no CI for pet fit, and the desktop app reports to the upstream author's server by default.

## Handover documents

[Architecture](docs/agent_handover/01_ARCHITECTURE.md) ·
[Codebase map](docs/agent_handover/02_CODEBASE_MAP.md) ·
[Status and known issues](docs/agent_handover/03_DEVELOPMENT_STATUS.md) ·
[Decisions](docs/agent_handover/04_TECHNICAL_DECISIONS.md) ·
[Environment](docs/agent_handover/05_ENVIRONMENT.md) ·
[Data and validation](docs/agent_handover/06_DATA_AND_VALIDATION.md) ·
[Roadmap](docs/agent_handover/07_ROADMAP.md) ·
[Agent context](docs/agent_handover/08_AGENT_CONTEXT.md)
