# CADCraft Shop-Drawing & DWG Sidecar Worker

Isolated HTTP/1.1 microservice wrapping [`storytold/cadcraft`](https://github.com/storytold/cadcraft) (`cadcraft-cli`, **Apache-2.0 / MIT**).

Takes the Model-Space DXF + structured Paper Space layout commands from `packages/export-services` and produces:
- **Native binary AutoCAD R2018 `.dwg` (`AC1032`)** with A3 Paper Space layouts, locked scaled viewports, per-viewport frozen layers, and ISO Title Blocks
- **Paper-Space upgraded AutoCAD R2018 `.dxf`**
- **Optional merged multi-page vector `.pdf`** plotted directly from CADCraft's monochrome CTB Paper Space sheets

## Deploy Directly on Vercel (Container Image)

`Dockerfile.vercel` runs `cadcraft-cli` on **Vercel Functions (Container Images / VCR)** with port `80`, scale-to-zero, and Active CPU pricing:

1. In Vercel Dashboard → **Add New Project** → set **Root Directory** to `tools/cadcraft-worker` (or run `vercel deploy` inside `tools/cadcraft-worker`).
2. Set `CADCRAFT_WORKER_TOKEN=<long-random-secret>` on BOTH the worker project and the **Design & Build Editor** project, alongside:
   ```bash
   CADCRAFT_WORKER_URL=https://<your-cadcraft-worker>.vercel.app
   ```
3. Verify readiness: `GET https://<your-cadcraft-worker>.vercel.app/health`.

## Alternative: Generic Docker (Railway / Cloud Run / Fly.io)

```bash
docker build -t design-build-cadcraft-worker ./tools/cadcraft-worker
docker run -p 8789:8789 -e CADCRAFT_WORKER_TOKEN=<secret> design-build-cadcraft-worker
```

Then configure the **Design & Build Editor** Vercel environment variables:

```bash
CADCRAFT_WORKER_URL=https://<your-cadcraft-worker-host>
CADCRAFT_WORKER_TOKEN=<same-secret>
```

Verify readiness: `GET https://<your-cadcraft-worker-host>/health`.

## Local Development

1. Ensure `cadcraft-cli` (v0.21.0+) is on `PATH` (e.g. `~/.cargo/bin/cadcraft-cli.exe`) or set `CADCRAFT_CLI_PATH`.
2. Install dependencies & start:

```bash
cd tools/cadcraft-worker
npm install
npm start
```

3. Set `CADCRAFT_WORKER_URL=http://127.0.0.1:8789` for `apps/design-build-editor`.

## Endpoints

| Method & Path | Purpose |
| --- | --- |
| `GET /health` | Readiness probe (`{ status: "ok", engine: "cadcraft-worker", cadcraftVersion }`) |
| `POST /compile` | Runs Paper Space layout commands on `{ dxfText, commands, includeDxf?, includePdf?, version? }` and returns `{ ok, dwgBase64, dxfText, pdfBase64, info }` |
