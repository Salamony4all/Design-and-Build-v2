'use client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import {
  installScultaWallAddon,
  resizeReferenceImageFile,
  extractHostWallContext,
} from './compile-sculta-client';
import { SCULTA_TEMPLATE_CATALOG, type ScultaTemplateId } from './sculta-templates';
import { WallDesignCanvas } from './WallDesignCanvas';
import { WALL_IMAGE_ACCEPT } from './wall-image';
import type { FitMode } from './fit-traces';
import { PhotoWallCrop } from './PhotoWallCrop';
import { photoWallCad } from './photo-wall-cad';
import type { PhotoWall } from './photo-wall-fit';
import { decodeReferenceRgb } from './decode-reference-rgb';
import { selectNodes } from '../viewer-interaction/selection-context';
import { useWallDone, type WallDoneRef } from './wall-edit-session';
import styles from './FeatureWallStudio.module.css';

type Method = 'cad' | 'deterministic' | 'relief' | 'ai' | 'template';
type Side = 'front' | 'back';
type Reference = { dataUrl: string; title: string; file?: File };
type Cad = ReturnType<typeof photoWallCad>;
const templates = SCULTA_TEMPLATE_CATALOG.filter((t) => t.placement === 'wall-side');
const photoMethods = new Set<Method>(['cad', 'deterministic']);
const hints = {
  cad: 'Trace outlines and slats, then estimate projection with Depth Anything. No AI Studio key needed.',
  deterministic:
    'Recover closed outlines from colour, with optional local depth. No AI. Fails if the subject cannot be separated.',
  relief: 'Carve a continuous surface from estimated depth. No AI Studio key needed.',
  ai: 'Describe a design or add a photo. This method uses your AI Studio provider.',
  template: 'Choose a preset to fit this wall. No photo needed.',
};
export function FeatureWallStudio({
  wallId,
  done,
  wallPaint,
  nodes,
  initialSide,
  onInvalidate,
  edit,
  active,
  shortcut,
}: {
  wallId: string;
  done?: WallDoneRef;
  wallPaint?: string;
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
  const [fitMode, setFitMode] = useState<FitMode>('auto');
  const [keepAspect, setKeepAspect] = useState(true);
  const [revision, setRevision] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const job = useRef<AbortController | null>(null);
  const busy = !!status;
  useLayoutEffect(() => () => job.current?.abort(), []);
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
  const draft = useMemo(
    () => (photoMethods.has(method) && fit ? { photo: fit, params } : undefined),
    [method, fit, params],
  );
  const recipe = draft?.photo;
  let cad: Cad | undefined,
    warning = '';
  if (host && recipe) {
    try {
      cad = photoWallCad(recipe, host.context, params, true);
    } catch (e) {
      warning = e instanceof Error ? e.message : 'Try a tighter crop.';
    }
  }
  function replace(next?: Reference) {
    setReference(next);
    setFit(undefined);
    setError('');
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
      const resized = await resizeReferenceImageFile(image, 1600, 0.9);
      if (!signal.aborted) replace(resized);
    });
  }
  useWallDone(
    done,
    active &&
      host &&
      (busy || draft || reference || (method === 'ai' && prompt.trim()) || method === 'template')
      ? async () => {
          if (busy) return;
          if (photoMethods.has(method) && !draft) {
            if (reference) await preview();
            return;
          }
          if (canApply) await apply();
          else setError('Check the design and confirm the fit before saving.');
        }
      : undefined,
  );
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
    run(method === 'deterministic' ? 'Recovering closed outlines…' : 'Tracing outlines and reading depth…', async (signal) => {
      const deterministic = method === 'deterministic';
      const rgb = deterministic && reference?.dataUrl ? await decodeReferenceRgb(reference.dataUrl) : undefined;
      const res = await fetch(deterministic ? '/api/models/sculta/deterministic' : '/api/models/sculta/photo-wall', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          deterministic
            ? {
                mode: 'wall',
                hostWall: context,
                referenceImageDataUrl: reference?.dataUrl,
                rgb,
                previewOnly: true,
                keepAspect,
              }
            : {
                assemblyId: 'preview',
                hostWall: context,
                referenceImageDataUrl: reference?.dataUrl,
                previewOnly: true,
                fitMode,
                keepAspect,
              },
        ),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok || !data.photoWall)
        throw new Error(
          data?.error ||
            (deterministic
              ? 'Could not recover a closed outline. Crop closer and leave a little background.'
              : 'Preview failed. Check the Depth worker or try a smaller crop.'),
        );
      if (!signal.aborted) {
        setFit({ ...data.photoWall, preservePaint: true });
        setParams({});
        setConfirmed(false);
        setRevision((v) => v + 1);
      }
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
        photoCad: photoMethods.has(method),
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
  const canApply =
    photoMethods.has(method)
      ? cad && !cad.empty && (!recipe?.relief || confirmed)
      : method === 'ai'
        ? reference || prompt.trim()
        : method === 'template' || reference;
  return (
    <div className={draft ? styles.wide + ' db-feature-expanded' : styles.compact}>
      {draft && (
        <WallDesignCanvas
          key={revision}
          reference={reference?.dataUrl}
          host={context}
          wallPaint={wallPaint}
          value={draft}
          disabled={busy}
          onChange={(next) => {
            setFit(next.photo);
            setParams(next.params);
            setError('');
          }}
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
                setFit(undefined);
                setParams({});
                setConfirmed(false);
                setPrompt('');
                setMethod(e.target.value as Method);
                setError('');
              }}
            >
              <option value="cad">Photo-to-Parametric CAD</option>
              <option value="deterministic">Deterministic outlines</option>
              <option value="relief">3D Carved Relief</option>
              <option value="ai">AI Studio match</option>
              <option value="template">Templates</option>
            </select>
          </label>
          {!draft && <p className={styles.hint}>{hints[method]}</p>}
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
                accept={WALL_IMAGE_ACCEPT}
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
              {!reference && (
                <small>JPEG, PNG, WebP, AVIF, GIF or BMP up to 25 MB · Simple SVG up to 2 MB</small>
              )}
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
          {photoMethods.has(method) && reference && (
            <details key={revision} open={!fit}>
              <summary>{fit ? 'Refit from photo' : 'Photo fit'}</summary>
              {method === 'cad' && (
                <label>
                  Detection
                  <select value={fitMode} onChange={(e) => setFitMode(e.target.value as FitMode)}>
                    <option value="auto">Auto fit (Standard)</option>
                    <option value="fine">Fine organic / botanical</option>
                    <option value="ultra">Ultra fine organic / botanical</option>
                    <option value="trace">Trace artwork outlines</option>
                    <option value="panels">Wall panels and slats</option>
                  </select>
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={keepAspect}
                  onChange={(e) => setKeepAspect(e.target.checked)}
                />{' '}
                Keep photo proportions
              </label>
              <small>
                {method === 'deterministic'
                  ? 'Leave a little background around the decoration so the outline can close.'
                  : 'Auto fit looks for a frame. Crop manually to exclude labels or furniture.'}
              </small>
              {fit && (
                <button type="button" onClick={preview}>
                  Replace edits with new fit
                </button>
              )}
            </details>
          )}
          {recipe?.sourceCrop && (
            <small>
              Frame detected. Use the photo overlay to check alignment. The wall paint stays visible.
            </small>
          )}
          {recipe?.relief && (
            <label>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />{' '}
              No distinct shapes found. Use the estimated relief shown above.
            </label>
          )}
          {!!sliders?.length && (
            <details>
              <summary>Fine-tune dimensions</summary>
              {sliders}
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
        {photoMethods.has(method) && !fit ? (
          <button className={styles.primary} type="button" disabled={!reference || busy} onClick={preview}>
            {status || (method === 'deterministic' ? 'Preview deterministic outlines' : 'Preview photo wall')}
          </button>
        ) : (
          <button className={styles.primary} type="button" disabled={!canApply || busy} onClick={apply}>
            {status || `Apply to ${side} face`}
          </button>
        )}
        {(busy || reference || prompt || method !== 'cad') && (
          <button
            type="button"
            onClick={() => {
              job.current?.abort();
              job.current = null;
              setStatus('');
              replace();
              setPrompt('');
              setMethod('cad');
              setSide(initialSide);
              setFitMode('auto');
              setKeepAspect(true);
              setTemplate(templates[0].id);
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
