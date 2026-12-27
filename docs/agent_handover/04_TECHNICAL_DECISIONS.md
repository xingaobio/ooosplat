# Technical decisions

Source key: **O** = decided by the owner, **E** = engineering decision found in code, documents or pull requests. Dates are in 2026.

## Decisions in force

| Decision | Why | Source |
| --- | --- | --- |
| Build 3D display, harness sizing and clothes try-on, all three | Product goal | O, 12-24 |
| Do not rent a GPU server for now | Do first what needs no server | O, 12-24 |
| Get sizing right before training any fur model. Correct from 10 animals; consider training after hundreds | Data is the bottleneck | O, 12-25 |
| Include cats | Product scope | O, 12-25 |
| Do not install on the Mac until photos and tape sizes are ready | Avoid setup without data | O, 12-25 |
| Use a provisional benchmark from web sources and judgement for now | Do not wait for real data | O, 12-26 |
| Automate the platform flow as far as possible | Less manual entry | O, 12-26 |
| Do not email paper authors for data | Owner's instruction | O, 12-27 |
| Keep the display and measurement lines apart | A generated view looks plausible but is not that animal's girth | E |
| Keep `pet-fit` independent of the Rust app | Runs on a server or Mac, no telemetry, small conflict surface with upstream | E |
| Own parametric body from ellipse rings | No commercial-safe animal body model was found | E |
| Store raw ratios, compute centimetres on read | New tape data or corrections need no reprocessing | E |
| Bayesian linear correction, not a neural network | Stable with 3 to 10 animals, stays near its starting values | E |
| Only confirmed points feed the correction | Wrong automatic points would teach errors | E |
| Judge accuracy by leaving one animal out | Honest with little data | E |
| SQLite and one folder, `~/PetStudio` | Copying the folder is a full backup | E |
| Share `core/` between browser and Python through a Node program | One measuring implementation | E |
| Models are downloaded, pinned by hash, and run locally | Privacy, licence clarity, reproducibility | E |
| Harness from snug tape; clothes add ease and 30% of loft | Follows how each product touches fur; the 30% is judgement | E |

## Constraints

- **Licences**: the product is commercial, so models and data must allow commercial use. Record each new one in `licenses/THIRD_PARTY_NOTICES.txt`.
- **Name**: upstream code is Apache-2.0, but a modified release must not use the OOOSplat name, logo or icons.
- **Images**: third-party reference pictures are for internal comparison only. The repository stores links, never the pictures.
- **Physics**: ordinary video has no scale. Some real length is always required.
- **Subject**: COLMAP assumes a still subject. A walking animal fails, and the user is asked to film again.

## Rejected or postponed

| Option | Reason |
| --- | --- |
| VGGT-Ω | Licence allows non-commercial research only |
| SMAL and models built on it, such as BITE | Non-commercial |
| MiniMax H3 image-to-orbit video | Weights need separate permission in some regions, and generated views cannot be measured |
| `@mediapipe/tasks-vision` | Sends usage metrics to Google; LiteRT.js is used instead |
| SigLIP 2 int8 files | Results badly degraded; the 4-bit file is used |
| Fur models PatchLocks, AnimalLift, NeuralFur | Non-commercial or no licence |
| PAWS dog model (arXiv 2611.27720) | No code, data or licence found |
| Published goat model (arXiv 2602.19896) | Its repository had no code when checked on 12-26 |
| Korean AI Hub pet dataset | Good fit, but only Korean nationals can apply |
| Cloth simulation in the first version | Highest cost, least help for choosing a size |

Licences and availability were checked in late December 2026. Check again before relying on them.

## Reasoning not found

- Why each fur, ease and sigma constant has its exact value: most are commented as judgement, without a derivation.
- Upstream's reasons for its pipeline design: only what [GENERATION_POLICY.md](../GENERATION_POLICY.md) and its neighbours say.
