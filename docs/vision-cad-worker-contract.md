# Vision-CAD & Neural 3D Worker API Contract

The Next.js editor (`apps/design-build-editor/`) calls the local GPU worker over HTTP. The repository tracks the Python source, tests and dependency list in `tools/vision-cad-worker/`. Virtual environments, local images, downloaded model weights and generated outputs stay outside Git. The editor does not install the worker on Vercel.

Run the sidecar with `python server.py` from its directory in a dedicated environment. The reconstruction path additionally needs the Hunyuan3D-2 `hy3dgen` package and compatible CUDA dependencies. The default bind address is loopback. Keep it on a trusted machine. Run the CPU geometry tests with `python -m unittest discover -p "test_hybrid*.py"`.

## Hybrid geometry refinement

The worker fits the visible outline and structural edges at a fixed camera. The worker constrains displacement near contacts and openings, checks for crossing triangles and moves connected roof profiles together. Optional `divisionMm` contains an axis index and a signed plane coordinate in Sculta millimetres. The editor tries complementary cuts, keeping the original script on failed validation. Optional `bearingMm` contains X, Y, top and bottom in millimetres. Inferred supports need physical review. Image overlap cannot certify fabrication dimensions, hidden geometry or structural safety.

When worker environment variables are unset or unreachable (for example on Vercel serverless deployments), every client helper returns `null` cleanly instead of failing the build.

---

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SCULTA_WORKER_URL` | *(none)* | HTTP endpoint for the Sculta v0.4.6 CAD compiler (`POST /v1/compile-assembly`). |
| `SCULTA_WORKER_TOKEN` | *(none)* | Optional bearer token sent as `Authorization: Bearer <token>` to `SCULTA_WORKER_URL`. |
| `DEPTH_WORKER_URL` | *(none)* | Optional Depth Anything V2 heightmap sidecar used for wall bas-relief and raw booth depth. |
| `VISION_CAD_WORKER_URL` | *(none)* | Base URL for the local CUDA Vision-CAD worker (e.g. `http://127.0.0.1:8791`). |
| `NEURAL_3D_WORKER_URL` | falls back to `VISION_CAD_WORKER_URL` | Optional separate host for `/v1/reconstruct-3d` and `/v1/skin-cad-glb` (e.g. remote GPU). |
| `OLLAMA_URL` | `http://127.0.0.1:11434` (skipped on `VERCEL=1` unless set) | Optional local Ollama endpoint for fallback blueprint survey. |
| `OLLAMA_VISION_MODEL` | `qwen3-vl:8b-instruct` | Vision model tag used with `OLLAMA_URL`. |

---

## Worker Endpoints (`VISION_CAD_WORKER_URL` / `NEURAL_3D_WORKER_URL`)

### `GET /health`
Returns `200 OK` JSON when the worker is ready to serve requests.

### `POST /v1/extract-geometry`
Lightweight zero-template MoGe-2 3D point-cloud and normal extraction (used for optional `overallMm` scale hints, `cudaName`, and lazy fallback / `parametric` mode).
- **Client:** `requestMeasuredGeometryExtraction()` in `apps/design-build-editor/src/features/sculta/measured-geometry-to-sculta.ts`
- **Timeout:** `30_000 ms`
- **Request JSON:**
  ```json
  {
    "imageDataUrl": "data:image/jpeg;base64,...",
    "maxSide": 640
  }
  ```
- **Response JSON:** Validated against `MeasuredBoothGeometrySchema` (`overallMm`, `cudaName`, `overhead`, `structures`, `ledTubes`). All floating-point fields must be finite (`NaN`/`Infinity` rejected).

### `POST /v1/reconstruct-3d`
Single-pass 360° neural reconstruction (`Hunyuan3D-2.0-Turbo` + background removal + optional CAD/hybrid decomposition).
- **Client:** `requestNeural3DBoothReconstruction()` in `apps/design-build-editor/src/features/sculta/reconstruct-3d-client.ts`
- **Timeout:** `120_000 ms`
- **Request JSON:**
  ```json
  {
    "imageDataUrl": "data:image/jpeg;base64,...",
    "maxSide": 768,
    "targetFaces": 30000,
    "extractCad": true,
    "extractHybrid": true,
    "overallMm": { "W": 4000, "D": 3000, "H": 2800 },
    "lockedMm": { "W": 4000, "D": 3000, "H": 2800 },
    "cameraHint": { "fovHDeg": 58, "cameraPitchDeg": 7, "cameraYawDeg": 0 }
  }
  ```
- **Response JSON:** Validated against `Neural3DBoothResultSchema`:
  - `ok: true`
  - `engine`: string (default `"hunyuan3d-2.0-turbo"`)
  - `glbBase64`: base64 GLB payload
  - `previewPngBase64?`: optional preview PNG
  - `overallMm`: `{ W, D, H }` (`W/D` in `[800, 20000]`, `H` in `[1200, 8000]`)
  - `triangleCount`, `vertexCount`, `silhouetteIoU?`, `bestYawDeg?`, `textured?`, `elapsedMs?`
  - `cadAssembly?`: `CleanCadAssemblySchema` (`clean-cad` mode)
  - `stagedClayCad?`: `StagedClayCadSchema` (`staged-clay` mode)
  - `hybridScultaCad?`: `HybridScultaCadSchema` (`hybrid-1to1` mode — supports `planar_box`, fitted `profile` with `holesMm`, `cylinder`, and `sculpted_mesh` with optional `preserveMesh`)
  - `hybridFitReference?`: compact fitted perspective camera + foreground/line masks for `/v1/evaluate-hybrid`

### Hybrid photo evidence

The local worker can use Ollama visual grounding and SAM 2.1 masks on the calibrated crop. A proposed object box alone does not authorize removal of scan faces. The worker checks mask shape and visibility in the calibrated view. It can replace a low fused component with individual Pascal chairs when multiple distinct seat masks project onto it and the estimated footprints fit on the deck. Placement and mounting dimensions remain estimates.

The optional fields below live in `hybridScultaCad.stats`. Older workers can omit them.

| Field | Meaning |
| --- | --- |
| `detectedBoxes` | Candidate detections before mask filtering, including color-based proposals |
| `photoMasks` | Number of masks retained for matching, including objects that do not result in edits |
| `photoLabels` | One classification per retained mask |
| `blockedPlacements` | Inferred table placements skipped because retained structure crosses the proposed tabletop |

Use `strippedObjects` to audit removed surfaces and `furniture` for the actual Pascal placements. An empty mask result can indicate unavailable inference or rejected detections. It does not establish that the scene has no furniture. Assembly validation covers Sculta solids. Check combined exports separately for collisions with catalog geometry.

### `POST /v1/evaluate-hybrid`
Scores a compiled untextured world-space GLB against the fitted perspective camera and source photo masks (`hybridFitReference`) without re-framing it to hide geometric error.
- **Client:** `requestHybridFit()` in `apps/design-build-editor/src/features/sculta/reconstruct-3d-client.ts`
- **Timeout:** `12_000 ms`
- **Request JSON:** `{ "glbBase64": "...", "hybridFitReference": { ... } }`
- **Response JSON:** Validated against `hybridFitSchema`:
  `{ "ok": true, "score": 0..1, "silhouetteIoU": 0..1, "edgeErrorPx": number, "blockedOpeningFraction": 0..1, "openingCount": int, "overallMm": { W, D, H }, "dimensionErrorMm"?: { W, D, H } }`

### `POST /v1/measure-scene`
Metric 3D bounding-box and material measurement for symbolic blueprint modules (`MoGe-2 + SAM 2.1`).
- **Client:** `requestMetric3DMeasurements()` in `apps/design-build-editor/src/features/sculta/cad-constraint-solver.ts`
- **Timeout:** `60_000 ms`
- **Request JSON:**
  ```json
  {
    "imageDataUrl": "data:image/jpeg;base64,...",
    "parts": [{ "id": "__floor__", "bbox2d": [0.1, 0.7, 0.9, 0.95] }],
    "maxSide": 768
  }
  ```
- **Response JSON:** `{ ok: true, cudaName?, ... }` (`Metric3DSceneResponse`).

### `POST /v1/skin-cad-glb`
Applies procedural studio wood/parquet PBR materials and perspective-rectified flat signage/screen decals to a compiled Sculta B-Rep GLB.
- **Client:** `requestSkinCadGlb()` in `apps/design-build-editor/src/features/sculta/reconstruct-3d-client.ts`
- **Timeout:** `45_000 ms`
- **Request JSON:** `{ "glbBase64": "...", "decals": [...] }`
- **Response JSON:** `{ "ok": true, "glbBase64": "...", "previewPngBase64": "...", "decalsApplied": 0 }`

---

## Vercel-Safe Offline & Cloud Fallback Behavior

- `POST /api/models/sculta/deterministic` declares `export const maxDuration = 180` to accommodate `120_000 ms` upstream GPU timeouts and 4-way side-by-side comparison.
- When `VISION_CAD_WORKER_URL` and `NEURAL_3D_WORKER_URL` are unset or offline, the route skips local neural passes and falls back to `extractCadBlueprintFromPhoto` (local Ollama if reachable) and then deterministic heuristic geometry analysis.
- **Paid cloud AI fallback is strictly opt-in:** `allowCloudFallback` defaults to `false`. Cloud provider headers are only sent by `BoothDeterministicStudio` and only honored by `/api/models/sculta/deterministic` when the user explicitly enables *"Allow cloud AI fallback if local GPU worker is offline"*.
- Mesh-backed assemblies (`load(...)` binary assets in `hybrid-1to1`, or `overrideGlbBase64` in `1to1` / skinned `clean-cad`) set `deformedMeshOnly: true` and `meshOverrideHash`, disable flat `.STEP`/`.SVG` exports, and persist their exact binary GLB in browser IndexedDB (`sculta-glb-cache.ts`) keyed by `geometryRevision`.
