# Photo wall tracing and editing

## Using a reference

Open a wall in **Edit → Feature wall → Photo-to-Parametric CAD**. Upload a photo and use **Crop & straighten** to exclude captions, furniture, sample insets and neighboring walls. The crop determines what the detector can see. Keep **Keep photo proportions** enabled for a standalone piece. Clear it to fit a full elevation across the wall.

- **Auto fit** combines evidence for panels, fluting, contours and discs. A low-detail image can fall back to a continuous carved relief, which requires confirmation.
- **Trace artwork outlines** looks for closed color regions and localized fluting. This works best on isolated artwork and drawings with clear boundaries.
- **Wall panels and slats** favors long seams, repeated grooves, a continuous sweep and a medallion.

Use **Overlay reference** to compare the detected geometry with the source. Zoom with an element selected to inspect it, or clear the selection to zoom to the photo. Drag handles to resize. In **Edit points**, drag a vertex, use a plus sign to insert a point, and switch a point between smooth and corner. **Delete** removes the selected component. The Delete key removes a selected vertex in point mode. Undo reverses a change. **Draw outline** lets you trace a missing closed face over the reference.

The first point change on a panel, disc or sweep makes it a custom face. It keeps its finish and any slat pattern. The custom face uses relative depth and replaces the original primitive's diameter, curve and LED controls. Undo restores the original. A heightmap relief has a rectangular extent and can be moved, resized or removed. Its individual pixels are not vector points.

**Apply** builds the edited design. Select a saved photo wall and use **Edit → Edit on canvas** to revise the stored geometry. Choosing **Replace edits with new fit** explicitly starts over from the photo.

## Why the fitted designs looked alike

The original fitter measured long lines, one 17-sample boundary and one circular feature. An unrelated shadow or piece of furniture could win the boundary search. The depth network supplies relative distance, so it cannot determine which objects belong in the user's design on its own. The updated fitter checks edge direction consistency and measures horizontal and vertical fluting in separate regions.

## Tracing research and implementation

[VisionCortex VTracer](https://github.com/visioncortex/vtracer) demonstrates color clustering and polygon or spline output. [ImageTracerJS](https://github.com/jankovicsandras/imagetracerjs) offers a JavaScript route from pixels to vector paths. [OpenCV's contour guide](https://docs.opencv.org/4.x/dd/d49/tutorial_py_contour_features.html) describes simplifying boundaries with an explicit error tolerance. A general SVG export would still require converting paths into bounded, editable, closed faces with depths and opening cuts.

The Depth worker implements a small, deterministic contour pass in [trace-photo.mjs](../tools/depth-worker/trace-photo.mjs). It traces connected regions from luminance and color differences, removes small or weakly supported fragments, simplifies boundaries and returns up to 12 candidate rings with interior sample locations. [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2) separately estimates relative depth from the same original crop. Passing the original photograph to the model preserves shading and texture. The editor aligns each outline with the depth grid, takes a median depth over its samples and assembles the editable recipe. No external tracing service or extra AI key is involved.

The canvas and Sculta compiler sample the same closed outlines, constrain coordinates to the wall and cut around openings. Each outline allows up to 48 control points. Straight walls can produce GLB and STEP, subject to export limits. Bent walls and displaced reliefs use mesh output. A single image cannot establish true thickness, occluded edges or construction dimensions. Inspect the fit and verify dimensions before fabrication.

## Image input

The browser decodes JPEG/JFIF, PNG, WebP, AVIF, GIF and BMP, plus supported HEIC/HEIF and TIFF files. Animated formats use a still frame. Self-contained SVG is validated and rasterized in an isolated image. The maximum file size is 25 MB for raster images and 2 MB for SVG. The photo endpoint receives a normalized still. Saving point edits reuses the fitted geometry without re-running the depth model.
