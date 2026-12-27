# Roadmap

Concrete tasks with files and acceptance criteria are in [NEXT_ACTIONS.md](../../NEXT_ACTIONS.md). This file gives the order and the reasons.

## Principle

Validate before adding features. Benchmark before changing a constant. Keep merges small.

## Phases

| Phase | Goal | Depends on | Status |
| --- | --- | --- | --- |
| 0. Land the code | PR 1, 2, 3 in `main`, pet fit tests in CI | Owner review | PARTIAL: code ready, not merged, no CI |
| 1. First real check | 3 real dogs through the platform, errors recorded | Owner's photos and tape sizes; platform installed on the Mac | PLANNED |
| 2. Real sizing | Owner's charts loaded, boundary advice fixed, one sizing rule | Owner's size chart | PLANNED |
| 3. Correction | 10 or more animals, correction adopted if better on held-out animals | Phase 1 | PLANNED; the code exists |
| 4. Go or no-go | 20 to 30 dogs, pass marks in [06_DATA_AND_VALIDATION.md](06_DATA_AND_VALIDATION.md) | Phase 3, access to dogs | PLANNED |
| 5. First product | Harness size advice for customers, with 3D display | Phase 4, hosting and app decisions | PLANNED |
| 6. Extensions | Own product models for try-on, clothes, cats, then motion | Phase 5 | PLANNED |

If phase 4 fails, a smaller product is still possible: the user tapes three places and gets 3D display and size advice.

Phase 0 items inside the code (CI, the species threshold, the sizing boundary) need nothing from the owner except review, so they can be done now.

## Later engineering

- Accounts, per-user limits, HTTPS and GPU workers, before any customer uses the reconstruction service.
- New name, icon and telemetry endpoint, before releasing any modified desktop app.
- Merge or rebase onto newer upstream, after the pull requests land.
- Model training only after hundreds of taped animals. The dataset export already exists for it.

## Open questions for the owner

1. Which harness and clothes products, and what are their size charts or pattern files?
2. Will several people use the data platform, and on one Mac or a server?
3. Which sales regions? This decides which generative models may be used.
4. Is there an existing iOS or Android app, or does it start from nothing?
5. Can 20 to 30 dogs be reached for testing?
6. What will the product be called?
7. Are the proposed pass marks acceptable?
