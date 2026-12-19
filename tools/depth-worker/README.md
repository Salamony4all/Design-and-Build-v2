# Depth Anything V2 Small — Photo-to-3D Bas-Relief Sidecar Worker

Isolated HTTP/1.1 microservice wrapping [`onnx-community/depth-anything-v2-small`](https://huggingface.co/onnx-community/depth-anything-v2-small) (`vits`, **Apache-2.0** — commercial-safe).

Turns any uploaded decorative gypsum, carved stone, CNC timber, or mashrabiya wall photo into:
- **Deterministic 16-bit plane-detrended heightfield (`u16-le`)** for exact 3D sculpted mesh displacement on straight or curved walls (with door/window cutouts).
- **Ready-to-mill grayscale CNC Heightmap PNG** bundled automatically into Export Suite (`Drawings/CNC_Relief_Heightmap_*.png`).

## Photo-to-Parametric CAD

Deploy the updated Depth worker before enabling the new editor build. The editor needs both `DEPTH_WORKER_URL` and `SCULTA_WORKER_URL` with their matching tokens when authentication is enabled. This mode uses the local Depth Anything model and deterministic geometry fitting. It does not call AI Studio.

Select a wall, upload a reference and choose **Photo-to-Parametric CAD**. For an angled photo, use **Crop & straighten** and select the four corners clockwise from the top left. Keep furniture and other obstructions outside the crop. Select **Build photo wall**, then check the result in **Adjust Dimensions**.

The editor sends `photoCad: true` to `POST /v1/extract-relief`. The response includes a plane-detrended relative depth grid (long edge 320) and a matching `photo` object with `width`, `height` and row-major RGB8 `rgbBase64` (long edge up to 768). The worker skips relief-specific luminance blending, foreground suppression and response caching for this mode. Standard relief requests keep their previous behavior.

The editor stores the fit in `scultaAssembly.photoWall`. Edits and reloads require Sculta only. **Rebuild from photo** fits the image again and resets the dimension controls. The fitter supports straight panel seams, repeated vertical slats, one dominant sweep and one disc. If no primitive is found, it uses the depth grid for a continuous relief. Review all estimates and material choices before fabrication. Bent and sculpted meshes omit STEP because the CAD worker exports before mesh deformation.

## Deploy Directly on Vercel (Container Image)

`Dockerfile.vercel` pre-bakes the Apache-2.0 `q8` ONNX weights (~25 MB) into `/app/.cache` with `DEPTH_OFFLINE_ONLY=1` and runs on **Vercel Functions (Container Images / VCR)** on port `80` with scale-to-zero:

1. In Vercel Dashboard → **Add New Project** → set **Root Directory** to `tools/depth-worker` (or run `vercel deploy` inside `tools/depth-worker`).
2. Set `DEPTH_WORKER_TOKEN=<long-random-secret>` on BOTH the worker project and the **Design & Build Editor** project, alongside:
   ```bash
   DEPTH_WORKER_URL=https://<your-depth-worker>.vercel.app
   ```
3. Verify readiness: `GET https://<your-depth-worker>.vercel.app/health`.

## Alternative: Generic Docker (Railway / Cloud Run / Fly.io)

```bash
docker build -t design-build-depth-worker ./tools/depth-worker
docker run -p 8790:8790 -e DEPTH_WORKER_TOKEN=<secret> design-build-depth-worker
```

Then configure the **Design & Build Editor** Vercel environment variables:

```bash
DEPTH_WORKER_URL=https://<your-depth-worker-host>
DEPTH_WORKER_TOKEN=<same-secret>
```

## Local Development

```bash
cd tools/depth-worker
npm install
npm start
```

Then set `DEPTH_WORKER_URL=http://127.0.0.1:8790`.
