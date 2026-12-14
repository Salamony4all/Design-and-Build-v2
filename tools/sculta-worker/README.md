# Sculta Parametric CAD Sidecar Worker

Isolated HTTP/1.1 & Serverless microservice wrapping [`sculta-3d`](https://github.com/wrong-nebula/sculta) (`v0.4.6`, **GPL-3.0-or-later**) so the main Design & Build Editor application stays strictly separated across an HTTP boundary (`SCULTA_WORKER_URL`), mirroring `CADCRAFT_WORKER_URL`.

## Safe Deployment on Vercel (Recommended)

Because `sculta-3d` ships a pure WebAssembly module (`wasm/sculta.wasm`, ~2 MB, zero native OS binaries), you can deploy `tools/sculta-worker` safely as its **own separate Vercel project** (keeping the GPLv3 code completely outside the main editor repo/bundle):

1. In Vercel Dashboard → **Add New Project** → point **Root Directory** to `tools/sculta-worker` (or host this folder in its own standalone GPLv3 repository).
2. Vercel automatically detects `vercel.json` + `api/index.mjs` and bundles `node_modules/sculta-3d/wasm/**`.
3. Set `SCULTA_WORKER_TOKEN=<long-random-secret>` on BOTH:
   - the **Sculta Worker** Vercel project, and
   - the **Design & Build Editor** Vercel project, alongside:
     ```bash
     SCULTA_WORKER_URL=https://<your-sculta-worker>.vercel.app
     ```
4. Verify readiness: `GET https://<your-sculta-worker>.vercel.app/health`.

## Alternative: Docker / Cloud Run / Railway

```bash
docker build -t design-build-sculta-worker ./tools/sculta-worker
docker run -p 8788:8788 -e SCULTA_WORKER_TOKEN=secret design-build-sculta-worker
```

## Local Development

```bash
cd tools/sculta-worker
npm install
npm start
```

Then set `SCULTA_WORKER_URL=http://127.0.0.1:8788` in `apps/design-build-editor/.env.local`.

## Endpoints

| Method & Path | Purpose |
| --- | --- |
| `GET /health` | Readiness probe (`{ status: "ok", engine: "sculta-worker", scultaVersion: "0.4.6" }`) |
| `GET /spec` | Returns Sculta language specification (`?topic=deform\|curves\|uv\|remesh\|scene`, `?gbnf=1`) |
| `POST /v1/compile-assembly` | Evaluates `{ code, unit?, strict?, includeStep?, includePng?, pngView?, pngSize? }` and returns multi-part GLB/STEP/PNG + invariants + features + contacts |
