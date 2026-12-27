# Start here

Handover for a new agent or developer. Audit date: 2026-12-27. Code audited: commit `a227303`, the head of PR 3.

## Read in this order

1. [CLAUDE.md](../../CLAUDE.md): rules, commands, priorities.
2. This file.
3. [CURRENT_STATE.md](../../CURRENT_STATE.md) and [NEXT_ACTIONS.md](../../NEXT_ACTIONS.md): what is true today, what to do next.
4. The numbered files below, when the task needs them.

| File | Use it for |
| --- | --- |
| [01_ARCHITECTURE.md](01_ARCHITECTURE.md) | How the parts fit and how data flows |
| [02_CODEBASE_MAP.md](02_CODEBASE_MAP.md) | Which file does what |
| [03_DEVELOPMENT_STATUS.md](03_DEVELOPMENT_STATUS.md) | Done, partial, planned, known issues |
| [04_TECHNICAL_DECISIONS.md](04_TECHNICAL_DECISIONS.md) | Why it is built this way, what was rejected |
| [05_ENVIRONMENT.md](05_ENVIRONMENT.md) | Setup, run, test, reproduce |
| [06_DATA_AND_VALIDATION.md](06_DATA_AND_VALIDATION.md) | Data, schemas, sources, measured accuracy |
| [07_ROADMAP.md](07_ROADMAP.md) | Priorities, dependencies, open questions |
| [08_AGENT_CONTEXT.md](08_AGENT_CONTEXT.md) | Context that the code does not show |

## What this repository is

It holds two products that share a repository and little else.

- **OOOSplat 0.9.2**, the upstream desktop app (Tauri, Rust, React). It turns photos or video into a 3D Gaussian splat. This fork has made almost no change to it.
- **Pet fit**, in [pet-fit/](../../pet-fit/README.md). This is the owner's actual goal: photograph a dog or cat, get body measurements and a 3D model, and recommend a harness or clothes size, with fur taken into account. It has a try-on web page, a video reconstruction service, and a local data platform.

Unless a task names the desktop app, assume it is about pet fit.

## Status labels

| Label | Meaning in these files |
| --- | --- |
| IMPLEMENTED | The code exists and automated tests or a run cover its main path. It does **not** mean accurate on real animals. |
| PARTIAL | The code exists, but an important part is missing or has not been validated. |
| PLANNED | Agreed or proposed; no code. |
| UNKNOWN | The audit could not establish it. |

## Where things stand

- `main` is plain upstream v0.9.2. **All pet fit code is in three open, stacked pull requests**: PR 1, PR 2 and PR 3. If `pet-fit/` is missing from your checkout, you are on `main`.
- The pet fit software works end to end on synthetic and public material. Nothing has been measured against a real animal with a tape, run on a Mac, or trained on a GPU.
- The bottleneck is data from the owner: real taped animals and the owner's own size chart. More features will not remove it.

## Your first 15 minutes

```bash
git fetch origin
git branch --show-current            # must contain pet-fit/, see CURRENT_STATE.md for branches
npm ci
npx vitest run pet-fit               # 81 tests at audit time
python3 -m venv .cache/dev-venv
.cache/dev-venv/bin/pip install -r pet-fit/server/requirements-dev.txt
(cd pet-fit/server && ../../.cache/dev-venv/bin/python -m pytest -q)   # 64 tests at audit time
```

Then check whether the three pull requests have merged, because that changes your base branch. Then take the first open item in [NEXT_ACTIONS.md](../../NEXT_ACTIONS.md) that is not waiting on the owner.

## Instructions for the next agent

- Code is the primary truth. If these files disagree with it, trust the code and fix the file.
- Do not raise accuracy claims without real tape data. See [06_DATA_AND_VALIDATION.md](06_DATA_AND_VALIDATION.md).
- `/docs/` is in `.gitignore`. A **new** file here needs `git add -f`, or it silently stays out of the commit.
- After a piece of work, update `CURRENT_STATE.md` and `NEXT_ACTIONS.md` in the same pull request.
- The owner writes Chinese. Reply in Chinese. App text and the `pet-fit` READMEs are Chinese too.

## How this audit was done

The `pet-fit` Python and TypeScript was read in most part. The 3D scene, parts of `geometry.py`, `outline.py` and `silhouette.ts`, and test bodies were only skimmed. The upstream Rust and React code was mapped by structure, documents and targeted reads, not line by line. Commands marked as passing were run on Linux; the list is in [CURRENT_STATE.md](../../CURRENT_STATE.md).
