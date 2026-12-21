'use client';

import React, { useMemo, useRef, useState } from 'react';
import { CheckCircle2, Code2, Download, Loader2, Play, Sparkles, Upload, AlertTriangle } from 'lucide-react';
import type { ExtractionResult } from 'design-build-extraction-contracts';
import {
  BOOTH_PRESETS,
  parseAndNormalizeBoothSpec,
  type BoothSpec,
} from './booth-spec';
import {
  buildBoothFromSpecInScene,
  generateBoothSpecViaApi,
} from './booth-builder-client';
import { resizeReferenceImageFile } from './wall-image';

interface BoothJsonStudioProps {
  onInstallBoothExtraction?: (extraction: ExtractionResult, fileName: string) => Promise<void>;
  onBuilt?: (result: { scultaItemIds: string[] }) => void;
  onInvalidate?: () => void;
}

const PRESET_LIST: { id: keyof typeof BOOTH_PRESETS; label: string }[] = [
  { id: 'sweeping-canopy-corner', label: '6×4m Sweeping Canopy' },
  { id: 'monolithic-shell-pavilion', label: '7×5m Monolithic Shell' },
  { id: 'island-expo-stand', label: '6×6m Island Stand' },
];

export function BoothJsonStudio({
  onInstallBoothExtraction,
  onBuilt,
  onInvalidate,
}: BoothJsonStudioProps) {
  const [prompt, setPrompt] = useState('');
  const [refImg, setRefImg] = useState<{ dataUrl: string; title: string } | null>(null);
  const [jsonText, setJsonText] = useState(() =>
    JSON.stringify(BOOTH_PRESETS['sweeping-canopy-corner'], null, 2),
  );
  const [busy, setBusy] = useState<'generate' | 'build' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const refInput = useRef<HTMLInputElement | null>(null);
  const importJsonInput = useRef<HTMLInputElement | null>(null);

  const parsed = useMemo<{ ok: true; spec: BoothSpec } | { ok: false; message: string }>(() => {
    try {
      const raw = JSON.parse(jsonText);
      return { ok: true, spec: parseAndNormalizeBoothSpec(raw) };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Invalid JSON' };
    }
  }, [jsonText]);

  async function handleGenerateJson(iterative: boolean) {
    if (!prompt.trim() && !refImg) return;
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy('generate');
    setError(null);
    setWarnings([]);
    setStatus(iterative ? 'Refining Booth JSON with AI…' : 'Generating Booth JSON (Pascal + Sculta)…');
    try {
      const res = await generateBoothSpecViaApi({
        prompt: prompt.trim() || undefined,
        referenceImageDataUrl: refImg?.dataUrl,
        currentSpec: iterative && parsed.ok ? parsed.spec : null,
        signal: ac.signal,
      });
      setJsonText(JSON.stringify(res.spec, null, 2));
      setWarnings(res.warnings);
      const via = res.engine === 'ai-json' ? `AI (${res.modelUsed ?? 'JSON'})` : 'Deterministic brief parser';
      setStatus(
        `Ready via ${via}: ${(res.spec.footprintMm.width / 1000).toFixed(1)}×${(res.spec.footprintMm.depth / 1000).toFixed(1)} m · ${res.summary.wallCount} walls · ${res.summary.scultaCount} Sculta assemblies.`,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('Generation cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to generate booth JSON.');
        setStatus(null);
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleBuildIn3D() {
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    const installFn =
      onInstallBoothExtraction ??
      (async (extraction: ExtractionResult, fileName: string) => {
        const w = window as unknown as {
          __pascalReplay?: (res: ExtractionResult, name?: string) => void;
        };
        if (typeof w.__pascalReplay !== 'function') {
          throw new Error('Pascal scene installer is not ready yet.');
        }
        w.__pascalReplay(extraction, fileName);
      });

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy('build');
    setError(null);
    setWarnings([]);
    try {
      const res = await buildBoothFromSpecInScene(parsed.spec, {
        installPascalExtraction: installFn,
        onProgress: (msg) => setStatus(msg),
        onInvalidate,
        signal: ac.signal,
      });
      setWarnings(res.warnings);
      setStatus(
        `Built "${res.spec.title}": ${res.wallCount} walls, ${res.doorCount} doors, ${res.furnitureCount} furniture, ${res.scultaItemIds.length} Sculta CAD assemblies.`,
      );
      onBuilt?.({ scultaItemIds: res.scultaItemIds });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus('Booth build stopped.');
      } else {
        setError(err instanceof Error ? err.message : 'Booth 3D build failed.');
        setStatus(null);
      }
    } finally {
      setBusy(null);
    }
  }

  function handleDownloadJson() {
    if (!parsed.ok) return;
    const blob = new Blob([JSON.stringify(parsed.spec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${parsed.spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'booth-spec'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section aria-label="AI Booth Builder JSON" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 10.5, color: '#475569', lineHeight: 1.4 }}>
        Generate or edit a single <strong>BoothSpec JSON</strong> that compiles deterministically into{' '}
        <strong>Pascal walls/rooms/furniture</strong> + <strong>Sculta CAD canopies, shells &amp; counters</strong>.
      </div>

      {/* Quick Presets */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {PRESET_LIST.map((p) => (
          <button
            key={p.id}
            type="button"
            className="db-wall-chip"
            disabled={busy !== null}
            onClick={() => {
              setJsonText(JSON.stringify(BOOTH_PRESETS[p.id], null, 2));
              setError(null);
              setWarnings([]);
              setStatus(`Loaded preset "${p.label}". Edit JSON or click Build Booth in 3D.`);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* AI Brief + Optional Reference Photo */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <textarea
          aria-label="Booth design brief"
          rows={2}
          value={prompt}
          disabled={busy !== null}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="e.g. 8x5m corner booth with sweeping timber canopy, 100mm backlit platform, back-left storage room, fluted counter..."
          style={{
            width: '100%',
            fontSize: 11,
            padding: '6px 8px',
            borderRadius: 6,
            border: '1px solid #cbd5e1',
            background: '#ffffff',
            color: '#0f172a',
            resize: 'vertical',
            boxSizing: 'border-box',
          }}
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy !== null}
            onClick={() => refInput.current?.click()}
          >
            <Upload size={11} /> {refImg ? 'Replace Photo' : '+ Ref Photo'}
          </button>
          {refImg && (
            <button
              type="button"
              className="db-wall-chip"
              disabled={busy !== null}
              onClick={() => setRefImg(null)}
            >
              Clear ({refImg.title.slice(0, 14)})
            </button>
          )}
          <input
            ref={refInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const r = await resizeReferenceImageFile(f);
                setRefImg(r);
              } catch {
                setError('Could not read reference image.');
              }
            }}
          />
          <button
            type="button"
            className="db-wall-btn"
            disabled={busy !== null || (!prompt.trim() && !refImg)}
            onClick={() => void handleGenerateJson(false)}
          >
            {busy === 'generate' ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />} New JSON
          </button>
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy !== null || !parsed.ok || (!prompt.trim() && !refImg)}
            title="Apply prompt changes to the current Booth JSON below"
            onClick={() => void handleGenerateJson(true)}
          >
            Patch JSON
          </button>
        </div>
      </div>

      {/* Live Validated JSON Editor */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, color: parsed.ok ? '#0f766e' : '#b91c1c' }}>
          {parsed.ok ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
          {parsed.ok
            ? `Valid BoothSpec (${(parsed.spec.footprintMm.width / 1000).toFixed(1)}×${(parsed.spec.footprintMm.depth / 1000).toFixed(1)}m · ${parsed.spec.sculta.length} Sculta)`
            : 'Invalid BoothSpec JSON'}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy !== null || !parsed.ok}
            title="Normalize and format JSON"
            onClick={() => {
              if (parsed.ok) setJsonText(JSON.stringify(parsed.spec, null, 2));
            }}
          >
            <Code2 size={10} /> Format
          </button>
          <button
            type="button"
            className="db-wall-chip"
            disabled={busy !== null}
            onClick={() => importJsonInput.current?.click()}
          >
            Import
          </button>
          <button
            type="button"
            className="db-wall-chip"
            disabled={!parsed.ok}
            onClick={handleDownloadJson}
          >
            <Download size={10} /> Export
          </button>
          <input
            ref={importJsonInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const txt = await f.text();
                const norm = parseAndNormalizeBoothSpec(JSON.parse(txt));
                setJsonText(JSON.stringify(norm, null, 2));
                setError(null);
                setStatus(`Imported "${f.name}".`);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Invalid JSON file.');
              }
            }}
          />
        </div>
      </div>

      <textarea
        aria-label="Editable BoothSpec JSON"
        spellCheck={false}
        rows={9}
        value={jsonText}
        disabled={busy !== null}
        onChange={(e) => setJsonText(e.target.value)}
        style={{
          width: '100%',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          fontSize: 10,
          lineHeight: 1.35,
          padding: '6px 8px',
          borderRadius: 6,
          border: `1px solid ${parsed.ok ? '#cbd5e1' : '#fca5a5'}`,
          background: '#f8fafc',
          color: '#0f172a',
          resize: 'vertical',
          boxSizing: 'border-box',
        }}
      />

      {!parsed.ok && (
        <div role="alert" style={{ fontSize: 10, color: '#b91c1c' }}>
          {parsed.message}
        </div>
      )}
      {error && (
        <div role="alert" style={{ fontSize: 10.5, color: '#b91c1c' }}>
          {error}
        </div>
      )}
      {warnings.map((w, i) => (
        <div key={i} style={{ fontSize: 10, color: '#92400e', background: 'rgba(217,119,6,0.08)', padding: '3px 6px', borderRadius: 4 }}>
          {w}
        </div>
      ))}
      {status && (
        <div role="status" style={{ fontSize: 10.5, color: '#0f766e' }}>
          {status}
        </div>
      )}

      {/* Primary Build Action */}
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          className="db-wall-btn"
          style={{ flex: 1, justifyContent: 'center', padding: '7px 10px' }}
          disabled={busy !== null || !parsed.ok}
          onClick={() => void handleBuildIn3D()}
        >
          {busy === 'build' ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
          {busy === 'build' ? 'Building Booth in 3D…' : 'Build Booth in 3D (Pascal + Sculta)'}
        </button>
        {busy !== null && (
          <button
            type="button"
            className="db-wall-chip"
            onClick={() => abortRef.current?.abort()}
          >
            Stop
          </button>
        )}
      </div>
    </section>
  );
}
