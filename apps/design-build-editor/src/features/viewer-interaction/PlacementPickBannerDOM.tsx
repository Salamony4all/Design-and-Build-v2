// features/viewer-interaction/PlacementPickBannerDOM.tsx
// Non-blocking floating instruction banner rendered over the 3D viewer while
// placement point picking is active (+ New Model or Standard-mode Move).

'use client';

import React from 'react';
import { Crosshair, RotateCw, X } from 'lucide-react';
import { usePlacementPickStore } from './placement-pick-store';

export function PlacementPickBannerDOM() {
  const active = usePlacementPickStore((s) => s.active);
  const target = usePlacementPickStore((s) => s.target);
  const hoverPoint = usePlacementPickStore((s) => s.hoverPoint);
  const rotationDeg = usePlacementPickStore((s) => s.rotationDeg);
  const rotateStep = usePlacementPickStore((s) => s.rotateStep);
  const cancelPick = usePlacementPickStore((s) => s.cancelPick);

  if (!active || !target) return null;

  const promptLabel =
    target.kind === 'library-item'
      ? `Click floor to place "${target.item.shortLabel}"`
      : target.kind === 'booth-anchor'
        ? 'Click any floor spot or wall to place AI Booth'
        : `Click floor to move "${target.label}"`;

  return (
    <div
      role="status"
      aria-live="polite"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: 66,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9998,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 14px',
        borderRadius: 999,
        background: 'rgba(15, 23, 42, 0.92)',
        color: '#f8fafc',
        border: '1px solid rgba(59, 130, 246, 0.55)',
        boxShadow: '0 10px 28px rgba(15, 23, 42, 0.28)',
        backdropFilter: 'blur(10px)',
        fontSize: 12,
        fontWeight: 600,
        pointerEvents: 'auto',
      }}
    >
      <Crosshair size={15} color="#60a5fa" style={{ flexShrink: 0 }} />
      <span>{promptLabel}</span>
      {hoverPoint && (
        <span style={{ fontSize: 11, fontWeight: 500, color: '#93c5fd', fontFamily: 'monospace' }}>
          {hoverPoint.wallId
            ? hoverPoint.label
            : `(${hoverPoint.xM.toFixed(2)}m, ${hoverPoint.zM.toFixed(2)}m)`}
        </span>
      )}
      {target.kind === 'library-item' && (
        <button
          type="button"
          onClick={() => rotateStep(90)}
          title="Rotate 90° (R)"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '3px 8px',
            borderRadius: 999,
            border: '1px solid rgba(148, 163, 184, 0.35)',
            background: 'rgba(255,255,255,0.1)',
            color: '#e2e8f0',
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <RotateCw size={11} /> {rotationDeg}°
        </button>
      )}
      <button
        type="button"
        onClick={cancelPick}
        title="Cancel placement (Esc)"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          padding: '3px 8px',
          borderRadius: 999,
          border: '1px solid rgba(248, 113, 113, 0.45)',
          background: 'rgba(239, 68, 68, 0.18)',
          color: '#fecaca',
          fontSize: 11,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        <X size={11} /> Cancel
      </button>
    </div>
  );
}
