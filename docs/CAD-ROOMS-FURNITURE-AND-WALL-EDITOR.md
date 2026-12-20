# From CAD plans to editable rooms, furniture and feature walls

**Design & Build Editor · Integration update · 20 December 2026**

## Using the editor

- **Select one wall → Edit → Feature wall.** Choose the front or back face and a method. Photo-to-Parametric CAD is available immediately. Upload or drop the image, optionally use **Crop & straighten** clockwise from the top left, then choose **Preview photo wall**. The preview and the build use the same fitted geometry. Check the opening masks, slats, sweep and disc before applying to the named face. Relative depth is an estimate. A continuous relief fallback requires confirmation. The AI Studio option is separate.
- **Rooms** shows closed and possible enclosures by level. Select a small gap in the drawing or the list. **Room boundary only** accepts a virtual junction. **Keep open** excludes it. **Reset decision** restores the proposal. Decisions are stored with wall metadata and tied to the two runs and their geometry. They add no physical walls or cut rows. Imported proposals withheld because of missing evidence are listed separately.
- **Check** compares the actual models with the plan. Review footprint, facing, duplicate, clearance and conflicting CAD evidence. A model can fit its footprint while the room or facing remains unverified. Nothing is moved by this check. Geometric import defaults to deterministic furniture recognition and honors a saved AI review preference.

## Integration results and limits

Both extraction modes now finalize one wall set after curve and glass filtering, send column contracts and return consistent geometry hashes and review evidence. Missing protection on an accepted opening or a failed reader withholds completion pieces. CAD block matching uses footprint overlap, preserving a measured cupboard beside a separate bed.

The CODE_06 replay returned **92 walls, 24 windows, 25 doors, 24 columns and 116 furniture pieces**. Both modes agreed. The wardrobe test used real PDF extraction and GLB generation with a simulated scene store. It checked 24 distinct bays and the direction of both leaves on each installation. The browser loaded all 116 furniture items. Installation and verification have separate counts.

The new [room analysis](../apps/design-build-editor/src/features/rooms/room-analysis.ts) found **25 candidate enclosures** in a wall-only regression. The browser showed **eight possible rooms** with installed openings on the sample. These are different inputs. No labeled room count was supplied. The graph splits crossings, removes dangling chains and excludes nested rings from the containing area. Curves use the viewer's sagitta and target a 2 mm chord error with a 512-segment limit. Faces smaller than 0.5 m² are excluded. Uncertain junctions are advisory. The placement check approximates convex footprints and swings. Drawer travel and curved-wall clearance still need separate verification.

The browser component check used a synthetic fluted reference, the local Depth and Sculta workers, and a simulated scene store. It exercised keyboard crop, replacement, clear, preview, slat edits and a back-face build. The 7.061 × 3 m example produced eight cut rows with no reported clashes. The panel fit a 320 px viewport. Three binary DWG integrations depend on external fixtures or workers and were excluded from the focused suite. The earlier LANL door-host rejections remain under review.

## Original research and rollout plan · 19 December 2026

The following baseline predates the integration. Its experiments and proposed release gates document the remaining validation work, including annotated drawings, uncertain scales and unsupported drawing conventions.

One example explains the priority. On CODE_06, the extraction route produced 92 walls and 24 measured wardrobes. Passing those walls to the pinned editor library yielded **zero spaces**. A temporary intersection experiment yielded **21 candidate spaces** with the same source walls. Some could be closets, shafts or accidental enclosures. Only a comparison with labeled rooms can establish how many are correct.

## What was verified

**Production.** During the audit, Vercel showed the [editor](https://design-and-build-v2.vercel.app), `design-build-depth-worker` and `design-build-sculta-worker` ready on [e939fc4](https://github.com/Salamony4all/Design-and-Build-v2/commit/e939fc470fe9601f3f0a9399d829824dca708b54). This establishes build availability. I used local workers for image tests. The production photo workflow was not exercised from upload to rendered result.

**Original path.** The old inspector hid the build method until after file selection. A separate upload for artwork made the wall reference difficult to find.

**Baseline checks** use the local working copy with the proposed furniture correction.

| Check | Result | What it establishes |
|---|---:|---|
| Editor furniture, extraction routes and Sculta | 179/179 | Includes CODE_06 in both response modes, saved photo edits and local worker compilation |
| Extraction furniture and custom furniture | 130/130 | Includes broad and layered vector PDFs, orientation and AI review protection |
| CAD import subset | 4/4 | Format identification, synthetic DXF, block and glazing interpretation, semantic fusion. Three live binary DWG cases were outside this run |
| Wall completion and topology | 24/24 | Deterministic processor tests and frozen graph checks |
| Wall, opening, glass, curve and layer regression subset | 55/56 | LANL rejected two candidate doors with `no-finite-wall-host`. Same result with the three edited package sources loaded from HEAD |

The LANL detector in isolation produced 246 accepted walls and 68 accepted doors. The route performs further filtering. Keep the two rejections visible and inspect their surrounding strokes before changing the expected result. The package type check passed with the editor's Node type declarations supplied explicitly. Its default standalone command cannot resolve those declarations. The existing full editor check has 12 errors outside the furniture diff.

### What the room experiment found

Both streaming and JSON requests used `furniture=on` with AI review off. I reconstructed level geometry from `result.walls`, `curvedWalls` and accepted `completionWalls` in Pascal metres. I then called `detectSpacesForLevel` from the editor's pinned `@pascal-app/core@0.9.2` on that geometry. The before column excludes completion pieces. The after column includes them. The two response modes agreed on the measured counts. These are library results on response geometry, before any subsequent scene edits.

| Drawing and page | Straight + curved + completion | Reported total | Spaces before → after | Trial A | Trial B | Furniture detected |
|---|---:|---:|---:|---:|---:|---:|
| CODE_06, 1 | 70 + 0 + 22 = 92 | 92 | 0 → 0 | 21 | 21 | 116 |
| LANL A1001, 1 | 245 + 7 + 20 = 272 | 269 | 10 → 13 | 15 | 15 | 2 |
| NIST reference building, 11 | 209 + 0 + 13 = 222 | 222 | 6 → 9 | 9 | 10 | 106 |
| Kāpiti dwelling, 1 | 61 + 0 + 5 = 66 | 66 | 0 → 0 | 2 | 0 | 32 |

- **Controls.** A 5 × 4 m rectangle gave one space. Moving just one endpoint 5 mm away gave zero. One full divider gave two spaces. Two crossing dividers gave two until the crossing was made explicit, then four.
- **Endpoint-only trial.** Grouping nearby endpoints around the first point, even at 350 mm, still yielded zero spaces on CODE_06. That same large distance increased LANL from 13 to 33. Increasing the tolerance globally is a poor default.
- **Trial A.** In a disposable copy, intersect straight segment pairs with |sin θ| ≥ 0.5. Allow a crossing up to 100 mm beyond each end, split both runs at the intersection, and omit subsegments under 1 mm. Count spaces again. For CODE_06, 50 mm gave zero, 100 mm gave 21 and 200 mm gave 23.
- **Trial B.** Use half the other wall's thickness divided by |sin θ|, plus 0.01 mm numerical slack, capped at 200 mm. Preserve curves. This recovered the CODE_06 candidates but missed Kāpiti. A 5 mm allowance changed NIST from 10 to 9.
- **Limits.** These are sensitivity experiments without opening vetoes or labeled room matching. They were never applied to the saved model. A higher count can include false splits. LANL's three-wall discrepancy is a separate accounting issue. The fresh PDFs are local samples and should stay outside the repository.

## 1. Wall extraction and room closure

**Reuse the existing pipeline.** CAD is converted to a vector PDF with sheet scale, layer information, glazing and block metadata. The general wall reader already competes with the original one. Both API modes call `completeWalls`. They calculate totals and hashes before removing some glass and curve duplicates. A failed opening pass or a missing host interval can leave an incomplete protection list. The package graph currently has test callers. The live editor pins a newer Pascal library than the preserved workspace core.

**Implementation order**

1. **Normalize once per level and viewport.** Retain original entity and block paths, layer, sheet, units, transform, elevation, source strokes, confidence and scale basis. Resolve nested and mirrored inserts, model versus paper space and independent viewport scales. Convert once to metres and retain the inverse mapping for evidence overlays. Reject ambiguous scale for physical placement. Offer calibration for unitless files. Route scans and flattened raster PDFs to a separately labeled assisted trace. Keep layouts, sections, title borders, hatches and furniture strokes out of the wall pool. See [DXF units](https://ezdxf.readthedocs.io/en/stable/concepts/units.html) and [INSERT transforms](https://ezdxf.readthedocs.io/en/stable/blocks/insert.html).
2. **Finalize one wall set.** Share the finalization function between streaming and JSON. Resolve glass, arcs, columns, duplicates and host remapping before computing stable IDs, counts and geometry hashes. Preserve host intervals and parent IDs when subdividing for analysis. Return per-candidate location, source IDs and reason for review. Currently only the count survives in key paths. Confirm identical physical wall, opening, column and furniture sets across both modes. CAD column fusion also needs parity.
3. **Build a separate room graph.** Split analytical edges at real X and T intersections, resolve overlaps and form shared junctions. Sample curves within a declared error bound and retain original arc parameters. Enumerate bounded faces, holes, dangling ends, cut edges and invalid rings. Keep an explicit mapping to each physical wall and opening. Reconcile the result against Pascal's space polygons. [PostGIS noding](https://postgis.net/docs/ST_Node.html) and [polygonization diagnostics](https://shapely.readthedocs.io/en/stable/reference/shapely.polygonize_full.html) define useful reference behavior. A new database or Python service is unnecessary for the first prototype.
4. **Protect openings first.** Distinguish a continuous host containing a door from a real break in linework. Retain connectivity through confirmed door thresholds as room boundaries only where appropriate. Maintain a separate door adjacency link for passage. Never extrude a threshold separator, include it in a cut list or generate a second wall over a hosted opening. Leave intentional open-plan boundaries open unless a room divider is explicitly supplied. Compare [Autodesk room separation lines](https://help.autodesk.com/cloudhelp/2026/ENU/RevitLT-ArchDes/files/GUID-6B8BDC71-D0A4-4ABA-8561-34F7AD6BAB55.htm).
5. **Propose repairs with evidence.** Search nearby segments with a spatial index. Rank exact intersections first, then supported face contacts, then small collinear gaps corroborated by paired strokes. Treat wall thickness as a search bound. Require compatible direction, shared level, unclaimed evidence and a valid before/after graph. Veto crossing a door, window, void, stair, intentional gap or locked geometry. Where the opening reader fails, the host is ambiguous or the scale is uncertain, withhold physical repair in the affected region. Record alternatives for review. [ST_Snap](https://postgis.net/docs/ST_Snap.html) warns about invalid geometry from excessive snapping. [Liu et al.](https://openaccess.thecvf.com/content_ICCV_2017/papers/Liu_Raster-To-Vector_Revisiting_Floorplan_ICCV_2017_paper.pdf#page=5) illustrates joint constraints across walls and openings.
6. **Expose the evidence.** In **Check → Rooms**, offer filters for open boundaries, unhosted openings, invalid rings and suggested repairs. Zoom to the highlighted gap with the original drawing underneath. Show gap length, source marks and affected rooms. Allow **Join walls**, **Room boundary only**, **Keep open** and **Undo**. Persist decisions by source ID and invalidate them when the underlying drawing changes.

**Release gate.** Mark room polygons and portal relationships on the four drawings before tuning. Include a courtyard, shaft, intentional open plan, a curved divider, split levels, a door gap and a T-junction. Track one-to-one room matches by intersection-over-union, false splits, false merges, area error, unhosted doors and assistant-created blocked openings. Require zero blocked known openings, zero invented physical walls in negative cases, no unexplained parity differences and stable repeat imports. Keep inferred repairs review-only until these gates pass on held-out projects.

## 2. Furniture detection and placement

**Already present.** The editor requests furniture automatically. The extractor combines vector geometry, furniture layers, specialist readers and CAD block fusion. Optional AI review is separate. The editor installs measured pieces and has a placement audit that examines projected meshes. The CODE_06 test confirmed 24 unique wardrobes about 890 × 600 mm, with fronts on opposing sides of the corridor, 24 single beds, 16 armchairs and four coffee tables. No desks or dining tables were returned. One synthetic installed wardrobe was also checked for two correctly oriented leaves. The 116 detections have not all been individually verified in 3D.

**The cupboard failure.** Short strokes were filtered out on dense plans before the broad reader saw the hinged doors. The remaining outline could resemble a table. The pending correction retains those strokes for unlayered furniture, derives the front from the hinge line, protects the measured result from AI relabeling and avoids an oversized sliding-door asset for locked hinged wardrobes.

### Reproduced release blocker in CAD fusion

The final block pass in [cad-semantic-fusion.ts](../apps/design-build-editor/src/features/cad-import/cad-semantic-fusion.ts#L147-L190) currently finds the closest center inside a size-based radius. It allows a bed block to rename a different kind of piece. The AI review guard and the hinge-based facing protection operate at different stages.

| Synthetic test input in plan metres | Center | Width × depth | Y interval |
|---|---|---|---|
| Measured wardrobe, `facingBy = door-swing` | (2.00, 2.00) | 0.894 × 0.600 | 1.70–2.30 |
| Separate `BED_SINGLE` CAD insert, angle 0 | (2.00, 2.86) | 2.000 × 0.900 | 2.41–3.31 |

I used an identity coordinate transform, a 10 × 8 m envelope and those two inputs in `fuseCadBlocksIntoFurniture`. The centers are 0.86 m apart, inside the 0.95 m search radius, but the outlines have 110 mm clear between them. The result was **one** `single-bed`, still 894 × 600 mm with the cupboard's door-swing cue. The function reported one relabel and zero recoveries. This isolated test demonstrates a code path, not its prevalence in real drawings.

**Proposed correction.** Treat proximity as a fast search filter only. For candidates with reliable extents, transform the true footprints and discard disjoint pairs before choosing the best match. Match compatible identities one-to-one. Keep measured and user-locked classifications. When two reliable sources disagree on the same footprint, retain both observations for review without placing two objects on top of each other. For the disjoint case continue to recovery so the bed can be added independently. Simply blocking the rename would still lose the bed.

Add this case to `cad-import.test.ts`. Require two pieces, zero relabels, one recovery, unchanged wardrobe center, size and facing, and the bed at its own center. Reverse input order, include a rotated bed, repeat the same insert, add an overlapping ambiguous symbol, and retain the current positive generic-fixture match. Repeat through both API modes and the placement audit.

### Next changes

- Resolve evidence per region and instance. A single furniture-layer stroke can currently disable full-detail recovery for the page. Cover partially layered CAD, repeated and mirrored inserts, exploded blocks, symbols spanning tiles and hatch-heavy plans. Preserve short strokes in local windows around unclaimed symbols. Bound the work by tile and deduplicate across overlaps. Track class accuracy and object identity separately as in [FloorPlanCAD](https://openaccess.thecvf.com/content/ICCV2021/papers/Fan_FloorPlanCAD_A_Large-Scale_CAD_Drawing_Dataset_for_Panoptic_Symbol_Spotting_ICCV_2021_paper.pdf#page=4).
- Score physical evidence, including block identity, footprint overlap, dimensions, leaf arcs, symmetry, nearby seating and room use. A matched cabinet box plus hinge and leaf is strong evidence. A circle alone is weak. Competing CAD block labels, automated review and manual edits need a single precedence rule. Preserve manual locks. Send conflicts between strong observations to review with original outlines visible. A block matched only by center proximity must not overwrite a measured cupboard.
- Keep the original center, outline, orientation and confidence through import, replacement and reload. Use early placement for responsiveness. Once the final walls, openings and meshes arrive, reconcile expected, installed, verified and unresolved source IDs. A single installation currently suffices for the initial success path. Reuse `auditPlacement` to identify missing, duplicated, incomplete, displaced or differently shaped models. Check facing and the actual leaf sweep separately.
- Validate the mesh against the usable room face, structural columns, nearby furniture and the opening swing. Preserve intended host contact and vertical separation. Test cabinet doors and drawers for operating clearance. Use circulation and relative placement as advisory checks, following [Merrell et al.](https://graphics.stanford.edu/~pmerrell/furnitureLayout2.pdf#page=3). Never silently move source-locked pieces to improve a score. When the room boundary is uncertain, label the check incomplete.

**Release gate.** Replay CODE_06 from API response through 3D installation, reload and swap. Require 24 distinct, correctly faced wardrobes, no table substitutions and no duplicates. Add genuine tables beside cabinets and unrelated door arcs as negative controls. Include rotated and reflected CAD blocks, grouped seats, wall-mounted items and one deliberately missing asset. Every source piece must end as verified, unresolved with a reason, or explicitly excluded.

## 3. Photo wall and simplified editor

**Flow to preserve.** Four-corner rectification straightens a planar crop. The Depth worker returns RGB and relative depth. The fitter finds seams, repeated vertical slats, one dominant sweep and one disc. If it finds no supported primitive, it can generate a continuous relief. Sculta builds editable geometry against the selected wall and its openings. Edits reuse the stored fit. A fresh reference is a refit. [Depth Anything V2](https://github.com/DepthAnything/Depth-Anything-V2) distinguishes relative and metric models. The editor uses relative depth, so projection, material and carving depth are estimates. [Four-point perspective correction](https://docs.opencv.org/4.5.3/dd/d52/tutorial_js_geometric_transformations.html) assumes a plane. A curved wall or an obstructed reference can need a closer crop.

**Proposed wall inspector.** Keep a compact, nonmodal panel beside the scene with a persistent wall name, dimensions and face. Reserve a modal for choosing corners. Keep the camera and selection usable.

| Control | Behavior |
|---|---|
| **Edit** dropdown | Dimensions, Surface & glass, Trim & lighting, Artwork, Feature wall. Always show a direct **Build from photo** shortcut |
| **Mount on** | Highlight the selected face in 3D. Name it Front or Back with room name when known. Keep paint's Both choice separate. For multiple walls require one explicit host for a photo build |
| **Method** dropdown | Show before upload. Offer Photo-to-Parametric CAD, 3D Carved Relief, AI Studio match and Templates. Entering from the photo shortcut selects CAD. Preserve the last explicit choice within the current wall |
| **Photo** | Upload or drop. Show one thumbnail, Replace, Clear and Crop & straighten. Clearing a photo retains method and disables photo builds. Keep previous prompts isolated from CAD |
| **Preview** | Show the front elevation, detected parts, estimated depth and opening masks. Let the user remove a mistaken disc, reverse a sweep, change slat count or choose relief. Show any omissions. A relief fallback requires acknowledgment |
| **Apply to wall** | Show the chosen face and wall size. Check the wall revision on commit. Apply as one undoable operation. On error preserve the previous model and reference. Expose retry and actionable worker errors |
| **Edit existing wall** | Separate Adjust dimensions from Rebuild from photo. Explain that refitting resets overrides. Keep advanced controls, cut list, export limits and diagnostics collapsed |

**Interaction details.** Use native selects for mutually exclusive modes. Keep the main action and face visible. Limit each section to relevant controls. Use an accordion with clearly labeled buttons and expanded state for optional detail. Keep Enter, Escape, Tab, focus return and keyboard corner selection functional. Use accessible targets at least 24 CSS px with adequate separation, aiming for 40 px for primary actions. Test the existing 304 px inspector, a 320 px viewport and 200% zoom. See [GOV.UK select guidance](https://design-system.service.gov.uk/components/select/), [WAI accordion pattern](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/), [dialog focus behavior](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [WCAG target sizes](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).

**Responsiveness.** The screenshot reports a 224 ms image interaction. This is one observation. Record input delay, handler time and paint delay separately on selection, upload, crop, preview and apply. Profile before attributing a cause. Show busy state before expensive work, subscribe only to the host and openings, discard stale results, and use a worker for costly image resampling if traces warrant it. Measure field INP at the 75th percentile by device, targeting ≤200 ms. Record depth and CAD job duration separately. See [web.dev INP guidance](https://web.dev/articles/optimize-inp) and [OffscreenCanvas](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas).

**Release gate.** From a fresh single-wall selection, reach CAD without uploading or scrolling through presets. Test prompt → CAD, clear → re-upload, double click, failed or offline workers, switching walls mid-build, mirrored openings, an intersecting disc and a curved wall with a door. Confirm CAD never requests an AI Studio key. Verify the reference, controls, cut rows and mesh survive reload. Recheck geometry after deformation. Keep STEP withheld for curved or sculpted meshes while the worker exports before deformation. Confirm a test build in a production-equivalent preview before release.

## Delivery sequence and ownership

| Order | Change | Evidence before promotion |
|---|---|---|
| A | Correct disjoint CAD matching and include the real-PDF wardrobe regression in an isolated commit | The new adjacent-bed case and existing furniture suite must pass. Document LANL separately. Revert this commit independently if placement regresses |
| B | Expose Method and host face before upload, distinguish artwork, simplify existing-item controls | Keyboard and narrow-screen tests, state transition tests, no change to the stored assembly format |
| C, alongside B | Share final wall assembly, protect missing openings, correct counts and capture diagnostics | Identical stream and JSON outputs after filtering. Compare per-source geometry and openings, not counts alone |
| D | Add room analysis in observation-only mode and label the four samples. Add held-out DWG, DXF, vector PDF and raster cases | Review every proposed split, merge and portal change. Record failures by drawing type |
| E | Connect verified room faces to placement validation and photo previews | Review-only suggestions, no silent motion of locked objects, reversible commits and stable reloads |
| F | Enable only the classes of automatic repair that pass held-out tests | Independent rollback switches for repair and UI. Track new failures, runtime and memory by sheet density |

Use lower-effort work for fixture inventories, replay matrices, result diffs and accessibility checklists. Reserve detailed review for ambiguous geometry, evidence precedence, calibration and release decisions.

### Code map

- Import and protection — [MuPDF route](../apps/design-build-editor/src/app/api/extraction/mupdf/route.ts), [CAD adapter](../apps/design-build-editor/src/features/cad-import/cad-import.ts), [CAD block fusion](../apps/design-build-editor/src/features/cad-import/cad-semantic-fusion.ts)
- Rooms — [completion processor](../packages/extraction-mupdf/src/wall-completion/core.ts), [endpoint graph](../packages/extraction-mupdf/src/wall-completion/topology-graph.ts), [editor dependency pin](../apps/design-build-editor/next.config.mjs), [scene installation](../apps/design-build-editor/src/app/page.tsx)
- Furniture — [recognition](../packages/extraction-mupdf/src/furniture-blocks.ts), [AI safeguards](../packages/extraction-mupdf/src/furniture-check.ts), [installation](../apps/design-build-editor/src/features/furniture/plan-furniture.ts), [placement audit](../apps/design-build-editor/src/features/furniture/placement-audit.ts)
- Wall editing — [selection inspector](../apps/design-build-editor/src/features/viewer-interaction/SelectionPropertiesPanel.tsx), [client bridge](../apps/design-build-editor/src/features/sculta/compile-sculta-client.ts), [photo API](../apps/design-build-editor/src/app/api/models/sculta/photo-wall/route.ts), [fit](../apps/design-build-editor/src/features/sculta/photo-wall-fit.ts), [CAD builder](../apps/design-build-editor/src/features/sculta/photo-wall-cad.ts), [Depth worker](../tools/depth-worker/server.mjs)
