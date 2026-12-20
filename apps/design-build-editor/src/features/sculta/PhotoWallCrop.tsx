'use client';

import { useEffect, useRef, useState } from 'react';
import type { Corner } from './photo-wall-crop';
import { rectifyAsync } from './rectify-async';

const names = ['top left', 'top right', 'bottom right', 'bottom left'];
const startingPoints = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export function PhotoWallCrop({
  src,
  file,
  disabled,
  onApply,
}: {
  src: string;
  file?: File;
  disabled: boolean;
  onApply: (url: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const image = useRef<HTMLImageElement>(null);
  // Preserve narrow grooves by cropping the original upload before resizing.
  const [original, setOriginal] = useState<string>();
  useEffect(() => {
    if (!file) {
      setOriginal(undefined);
      return;
    }
    const url = URL.createObjectURL(file);
    setOriginal(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setBusy(false);
    return () => pending.current?.abort();
  }, [src, file]);
  const [points, setPoints] = useState<Corner[]>([]);
  const [error, setError] = useState('');
  const [cursor, setCursor] = useState<Corner | null>(null);
  const reset = (next: Corner[]) => {
    setPoints(next);
    setError('');
    setCursor(null);
  };
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return (
    <>
      <button
        type="button"
        className="db-btn-quiet"
        disabled={disabled}
        onClick={() => {
          reset([]);
          dialog.current?.showModal();
        }}
      >
        Crop &amp; straighten
      </button>
      <dialog
        ref={dialog}
        onClose={() => {
          pending.current?.abort();
          setBusy(false);
        }}
        aria-label="Straighten reference wall"
        style={{
          margin: 'auto',
          padding: 16,
          border: 0,
          borderRadius: 12,
          maxWidth: '96vw',
          color: '#0f172a',
        }}
      >
        <p aria-live="polite" style={{ fontSize: 13, marginBottom: 8 }}>
          {points.length < 4
            ? `Select the ${names[points.length]} corner of the wall (${points.length + 1}/4).`
            : 'Check the outline and apply the crop.'}
        </p>
        <button
          type="button"
          disabled={busy}
          aria-label={points.length === 4 ? 'Wall outline' : `Select ${names[points.length]}. Use arrow keys to move, Shift for larger steps, Enter to confirm.`}
          onFocus={() => setCursor(c => c ?? startingPoints[points.length] ?? null)}
          style={{
            position: 'relative',
            display: 'block',
            margin: 'auto',
            padding: 0,
            border: 0,
            cursor: 'crosshair',
          }}
          onKeyDown={(e) => {
            if (!e.key.startsWith('Arrow') || points.length === 4) return;
            e.preventDefault();
            const pos = cursor ?? startingPoints[points.length];
            const step = e.shiftKey ? 0.05 : 0.005;
            setCursor({
              x: clamp(pos.x + step * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'))),
              y: clamp(pos.y + step * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'))),
            });
          }}
          onClick={(e) => {
            if (points.length === 4) return;
            const r = e.currentTarget.getBoundingClientRect();
            const point =
              e.detail === 0
                ? (cursor ?? startingPoints[points.length])
                : { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
            reset([...points, point]);
            if (e.detail === 0) setCursor(startingPoints[points.length + 1] ?? null);
          }}
        >
          <img
            ref={image}
            src={original ?? src}
            alt="Wall reference"
            draggable={false}
            style={{ display: 'block', width: 'auto', height: 'auto', maxWidth: '84vw', maxHeight: '63vh' }}
          />
          <svg
            aria-hidden="true"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
          >
            <polyline
              points={(points.length === 4 ? [...points, points[0]] : points)
                .map((p) => `${p.x * 100},${p.y * 100}`)
                .join(' ')}
              fill={points.length === 4 ? '#2dd4bf26' : 'none'}
              stroke="#2dd4bf"
              strokeWidth="3"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {(cursor ? [...points, cursor] : points).map((p, i) => (
            <span
              key={names[i]}
              style={{
                position: 'absolute',
                left: `${p.x * 100}%`,
                top: `${p.y * 100}%`,
                background: i === points.length ? '#f59e0b' : '#0f766e',
                border: '2px solid white',
                width: 14,
                height: 14,
                borderRadius: 8,
                transform: 'translate(-50%, -50%)',
              }}
            />
          ))}
        </button>
        {error && (
          <p role="alert" style={{ color: '#b45309' }}>
            {error}
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="db-btn-quiet" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button
            type="button"
            className="db-btn-quiet"
            disabled={busy || !points.length}
            onClick={() => reset(points.slice(0, -1))}
          >
            Undo corner
          </button>
          <button
            type="button"
            className="db-wall-btn"
            disabled={disabled || busy || points.length !== 4}
            onClick={async () => {
              if (!image.current || busy) return;
              const job = new AbortController();
              pending.current = job;
              setBusy(true);
              setError('');
              try {
                const url = await rectifyAsync(image.current, points, job.signal);
                if (job.signal.aborted || !dialog.current?.open) return;
                onApply(url);
                dialog.current?.close();
              } catch (err) {
                if (!job.signal.aborted) setError(err instanceof Error ? err.message : 'Could not crop this image.');
              } finally {
                if (pending.current === job) {
                  pending.current = null;
                  setBusy(false);
                }
              }
            }}
          >
            {busy ? 'Straightening...' : 'Apply crop'}
          </button>
        </div>
      </dialog>
    </>
  );
}
