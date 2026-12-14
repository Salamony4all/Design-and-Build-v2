# Depth Anything V2 Small — Photo-to-3D Bas-Relief Sidecar Worker

Isolated HTTP/1.1 microservice wrapping [`onnx-community/depth-anything-v2-small`](https://huggingface.co/onnx-community/depth-anything-v2-small) (`vits`, **Apache-2.0** — commercial-safe).

Turns any uploaded decorative gypsum, carved stone, CNC timber, or mashrabiya wall photo into:
- **Deterministic 16-bit plane-detrended heightfield (`u16-le`)** for exact 3D sculpted mesh displacement on straight or curved walls (with door/window cutouts).
- **Ready-to-mill grayscale CNC Heightmap PNG** bundled automatically into Export Suite (`Drawings/CNC_Relief_Heightmap_*.png`).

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
