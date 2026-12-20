'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import {
  installScultaWallAddon,
  resizeReferenceImageFile,
  extractHostWallContext,
} from './compile-sculta-client';
import { SCULTA_TEMPLATE_CATALOG, type ScultaTemplateId } from './sculta-templates';
import { PhotoWallCrop } from './PhotoWallCrop';
import { photoWallCad } from './photo-wall-cad';
import type { PhotoWall } from './photo-wall-fit';
import { selectNodes } from '../viewer-interaction/selection-context';
import styles from './FeatureWallStudio.module.css';

type Method = 'cad' | 'relief' | 'ai' | 'template';
type Side = 'front' | 'back';
type Reference = { dataUrl: string; title: string; file?: File };
type Cad = ReturnType<typeof photoWallCad>;
const templates = SCULTA_TEMPLATE_CATALOG.filter((t) => t.placement === 'wall-side');
const hints = {
  cad: 'Fit editable panels, slats, curves and discs. Depth is estimated. No AI Studio key needed.',
  relief: 'Carve a continuous surface from estimated depth. No AI Studio key needed.',
  ai: 'Describe a design or add a photo. This method uses your AI Studio provider.',
  template: 'Choose a preset to fit this wall. No photo needed.',
};
const paint = (rgb: number[]) => 'rgb(' + rgb.map((v) => Math.round(v * 255)).join(',') + ')';
function Elevation({
  cad,
  width: W,
  height: H,
  side,
  relief,
}: {
  cad: Cad;
  width: number;
  height: number;
  side: Side;
  relief?: string;
}) {
  const { rectangles, profiles, holes, disc } = cad.elevation;
  const margin = Math.max(W, H) * 0.095,
    tick = margin * 0.16;
  const left = -W / 2,
    right = W / 2;
  const top = -H - margin * 0.5;
  return (
    <div className={styles.drawing}>
      <header>
        <strong>Wall elevation</strong>
        <span>Preview</span>
      </header>
      <svg
        role="img"
        aria-label={`${side} elevation, ${W} by ${H} millimetres`}
        viewBox={[left - margin * 0.4, -H - margin * 1.1, W + margin * 1.5, H + margin * 2].join(' ')}
      >
        <g fill="none" stroke="#94a3b8" strokeWidth={tick * 0.1}>
          <path
            d={`M${left} ${top}H${right} M${left} ${top - tick}v${2 * tick} M${right} ${top - tick}v${2 * tick}`}
          />
          <path
            d={`M${right + margin * 0.42} 0V${-H} M${right + margin * 0.42 - tick} 0h${2 * tick} M${right + margin * 0.42 - tick} ${-H}h${2 * tick}`}
          />
        </g>
        <g fill="#475569" fontSize={margin * 0.23} textAnchor="middle">
          <text y={top - tick}>{W.toLocaleString()} mm</text>
          <text transform={`translate(${right + margin * 0.8},${-H / 2}) rotate(-90)`}>
            {H.toLocaleString()} mm
          </text>
          <text x={left} y={margin * 0.6} textAnchor="start">
            {side === 'front' ? 'Front' : 'Back'} face
          </text>
        </g>
        <g transform="scale(1,-1)">
          {rectangles.map((r, i) => (
            <rect
              key={i}
              x={r.x0}
              y={r.z0}
              width={r.x1 - r.x0}
              height={r.z1 - r.z0}
              fill={paint(r.color)}
              stroke="#00000024"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {profiles.map((s, i) => (
            <polygon
              key={i}
              points={s.points.join(' ')}
              fill={paint(s.color)}
              stroke="#44352240"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {disc && (
            <circle
              cx={disc.cx}
              cy={disc.cz}
              r={disc.r}
              stroke="#bd9c69"
              strokeWidth={tick * 0.23}
              fill={paint(disc.color)}
            />
          )}
          {relief && (
            <image
              href={'data:image/png;base64,' + relief}
              x={left}
              y={-H}
              transform="scale(1,-1)"
              width={W}
              height={H}
              preserveAspectRatio="none"
            />
          )}
          {holes.map((r, i) => (
            <rect
              key={i}
              x={r.x0}
              y={r.z0}
              width={r.x1 - r.x0}
              height={r.z1 - r.z0}
              fill="#edf5fc"
              stroke="#627991"
              strokeWidth={tick * 0.08}
              strokeDasharray={tick * 0.5}
            >
              <title>{r.kind} clearance</title>
            </rect>
          ))}
          <rect x={left} width={W} height={H} fill="none" stroke="#3459cf" strokeWidth={tick * 0.09} />
        </g>
      </svg>
      <footer>
        {cad.notes.join(' · ')}
        {holes.length > 0 && ` · ${holes.length} opening masks`}
      </footer>
    </div>
  );
}

export function FeatureWallStudio({
  wallId,
  nodes,
  initialSide,
  onInvalidate,
  edit,
  active,
  shortcut,
}: {
  wallId: string;
  nodes: Record<string, Record<string, unknown>>;
  initialSide: Side;
  onInvalidate?: () => void;
  edit: ReactNode;
  active: boolean;
  shortcut: number;
}) {
  const [method, setMethod] = useState<Method>('cad');
  const [side, setSide] = useState(initialSide);
  const [template, setTemplate] = useState<ScultaTemplateId>(templates[0].id);
  const [reference, setReference] = useState<Reference>();
  const [prompt, setPrompt] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [fit, setFit] = useState<PhotoWall>();
  const [params, setParams] = useState<Record<string, number>>({});
  const [omit, setOmit] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const job = useRef<AbortController | null>(null);
  const busy = !!status;
  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    if (!active) {
      job.current?.abort();
      job.current = null;
      setStatus('');
    }
  }, [active]);
  useEffect(() => {
    if (shortcut) setMethod('cad');
  }, [shortcut]);
  useEffect(() => {
    setSide(initialSide);
  }, [initialSide]);
  const host = extractHostWallContext(wallId, nodes, side);
  const recipe = method === 'cad' && fit ? (omit ? { ...fit, circle: undefined } : fit) : undefined;
  let cad: Cad | undefined,
    warning = '';
  if (host && recipe) {
    try {
      cad = photoWallCad(recipe, host.context, params);
    } catch (e) {
      warning = e instanceof Error ? e.message : 'Try a tighter crop.';
    }
  }
  function replace(next?: Reference) {
    setReference(next);
    setFit(undefined);
    setError('');
    setOmit(false);
    setConfirmed(false);
    setParams({});
  }
  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError('');
    setStatus(label);
    try {
      await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Request failed. Try again.');
    } finally {
      if (job.current === controller) job.current = null;
      if (!controller.signal.aborted) setStatus('');
    }
  }
  function read(image?: File) {
    if (!image) return;
    void run('Preparing photo…', async (signal) => {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type))
        throw new Error('Choose a JPEG, PNG or WebP image.');
      const resized = await resizeReferenceImageFile(image, 1600, 0.9);
      if (!signal.aborted) replace({ ...resized, file: image });
    });
  }
  if (!active) return null;
  if (!host)
    return (
      <>
        {edit}
        <p>Choose one wall at least 400 mm long to build a feature wall.</p>
      </>
    );
  const { context } = host;
  const preview = () =>
    run('Reading depth and fitting shapes…', async (signal) => {
      const res = await fetch('/api/models/sculta/photo-wall', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assemblyId: 'preview',
          hostWall: context,
          referenceImageDataUrl: reference?.dataUrl,
          previewOnly: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.photoWall)
        throw new Error(data?.error || 'Preview failed. Check the Depth worker or try a smaller crop.');
      if (!signal.aborted) setFit(data.photoWall);
    });
  const apply = () =>
    run('Building wall geometry…', async (signal) => {
      const result = await installScultaWallAddon({
        wallId,
        side,
        expectedWall: JSON.stringify(host),
        isCurrent: () => !signal.aborted,
        onInvalidate,
        templateId: method === 'template' ? template : undefined,
        prompt: method === 'ai' ? prompt.trim() || undefined : undefined,
        referenceImageDataUrl: method === 'template' ? undefined : reference?.dataUrl,
        referenceImageTitle: method === 'template' ? undefined : reference?.title,
        forceDepthRelief: method === 'relief',
        photoCad: method === 'cad',
        photoWall: recipe,
        params: cad?.params,
      });
      if (signal.aborted) return;
      if (!result) throw new Error('The wall is unavailable. Select the wall again.');
      selectNodes([result.nodeId]);
    });
  const sliders = cad?.paramSchema.map((p) => {
    const pitch = cad?.elevation.pitches[p.name];
    const change = (v: number) => setParams((prev) => ({ ...prev, [p.name]: v }));
    if (p.name === 'side')
      return (
        <label key={p.name}>
          <input type="checkbox" checked={!!p.value} onChange={(e) => change(+e.target.checked)} /> Reverse
          sweep
        </label>
      );
    return (
      <label key={p.name}>
        {p.label} · {p.value} {p.unit}
        {pitch ? ` · ${Math.round(pitch)} mm pitch` : ''}
        <input
          type="range"
          min={p.min}
          max={p.max}
          step={p.step}
          value={p.value}
          onChange={(e) => {
            const v = Number(e.target.value);
            change(p.name === 'led' && v > 0 && v < 6 ? (p.value >= 6 ? 0 : 6) : v);
          }}
        />
      </label>
    );
  });
  const main = sliders?.filter((_, i) =>
    /^(slats\d+|diameter|side|reliefDepth)$/.test(cad!.paramSchema[i].name),
  );
  const more = sliders?.filter((s) => !main?.includes(s));
  const canApply =
    method === 'cad'
      ? cad && (!recipe?.relief || confirmed)
      : method === 'ai'
        ? reference || prompt.trim()
        : method === 'template' || reference;
  return (
    <div className={cad ? styles.wide + ' db-feature-expanded' : styles.compact}>
      {cad && (
        <Elevation
          cad={cad}
          width={context.wallLengthMm}
          height={context.wallHeightMm}
          side={side}
          relief={recipe?.relief?.cncHeightmapPngBase64}
        />
      )}
      <div className={styles.controls}>
        {edit}
        <fieldset disabled={busy}>
          <label>
            Mount on
            <select value={side} onChange={(e) => setSide(e.target.value as Side)}>
              <option value="front">Front face</option>
              <option value="back">Back face</option>
            </select>
          </label>
          <small>
            {(context.wallLengthMm / 1000).toFixed(3)} × {(context.wallHeightMm / 1000).toFixed(3)} m ·{' '}
            {host.isCurved ? `${host.concave ? 'Concave' : 'Convex'} arc` : 'Straight wall'}
            {context.openingsMm.length > 0 && ` · ${context.openingsMm.length} openings`}
          </small>
          <label>
            Method
            <select
              value={method}
              onChange={(e) => {
                setMethod(e.target.value as Method);
                setError('');
              }}
            >
              <option value="cad">Photo-to-Parametric CAD</option>
              <option value="relief">3D Carved Relief</option>
              <option value="ai">AI Studio match</option>
              <option value="template">Templates</option>
            </select>
          </label>
          <p className={styles.hint}>{hints[method]}</p>
          {method === 'template' ? (
            <label>
              Design
              <select value={template} onChange={(e) => setTemplate(e.target.value as ScultaTemplateId)}>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.shortLabel}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <input
                hidden
                ref={file}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  read(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <div
                className={styles.upload}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!busy) read(e.dataTransfer.files[0]);
                }}
              >
                {reference && <img src={reference.dataUrl} alt={reference.title} />}
                <button type="button" onClick={() => file.current?.click()}>
                  <Upload size={14} /> {reference ? 'Replace' : 'Upload reference or drop a photo'}
                </button>
                {reference && (
                  <button type="button" onClick={() => replace()}>
                    Clear
                  </button>
                )}
              </div>
              {reference && method !== 'ai' && (
                <PhotoWallCrop
                  src={reference.dataUrl}
                  file={reference.file}
                  disabled={busy}
                  onApply={(dataUrl) => replace({ title: reference.title, dataUrl })}
                />
              )}
              {method === 'ai' && (
                <label>
                  Design brief
                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="Describe your design or add a reference"
                  />
                </label>
              )}
            </>
          )}
          {method === 'cad' && fit?.circle && (
            <label>
              <input type="checkbox" checked={!omit} onChange={(e) => setOmit(!e.target.checked)} /> Include
              disc
            </label>
          )}
          {recipe?.relief && (
            <label>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
              No distinct shapes found. Use the estimated relief shown above.
            </label>
          )}
          {main}
          {!!more?.length && (
            <details>
              <summary>More dimensions</summary>
              {more}
            </details>
          )}
          {recipe && Object.keys(params).length > 0 && (
            <button type="button" onClick={() => setParams({})}>
              Reset dimensions
            </button>
          )}
        </fieldset>
        {(error || warning) && (
          <p className={styles.error} role="alert">
            {error || warning}
          </p>
        )}
        {method === 'cad' && !fit ? (
          <button className={styles.primary} type="button" disabled={!reference || busy} onClick={preview}>
            {status || 'Preview photo wall'}
          </button>
        ) : (
          <button className={styles.primary} type="button" disabled={!canApply || busy} onClick={apply}>
            {status || `Apply to ${side} face`}
          </button>
        )}
      </div>
    </div>
  );
}
