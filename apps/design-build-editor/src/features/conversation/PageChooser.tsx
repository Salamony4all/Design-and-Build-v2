// features/conversation/PageChooser.tsx
// Which sheet of a multi-page drawing set to build. The app used to guess by reading the walls
// of up to six sheets (a minute or two on a large set, and sometimes the wrong sheet); picking
// one reads that sheet only. "Find it for me" keeps the old search.
'use client';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface SheetSummary { page: number; title: string; likely: boolean; thumbnail: string }
export interface SheetList { pageCount: number; shown: number; suggested: number; pages: SheetSummary[] }

export interface PageChooserProps {
  fileName: string;
  sheets: SheetList;
  findLabel?: string;
  /** page: 1-based sheet, 0 = let the app find the plan */
  onPick: (page: number) => void;
  onCancel: () => void;
}

export function PageChooser({ fileName, sheets, findLabel, onPick, onCancel }: PageChooserProps) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Choose the sheet to build"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(2,6,23,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(920px, 100%)', maxHeight: '90vh', overflow: 'auto', background: '#0f172a', color: '#e2e8f0', borderRadius: 16, border: '1px solid rgba(148,163,184,0.25)', padding: 20, boxShadow: '0 24px 64px rgba(0,0,0,0.5)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>Which sheet is the floor plan?</div>
            <div style={{ fontSize: 13, color: '#94a3b8', marginTop: 4 }}>
              {fileName} has {sheets.pageCount} sheets{sheets.shown < sheets.pageCount ? ` (the first ${sheets.shown} are shown)` : ''}. Pick the one to build; only that sheet is read.
            </div>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" style={{ background: 'none', border: 0, color: '#94a3b8', fontSize: 22, cursor: 'pointer', lineHeight: 1 }}>×</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12, marginTop: 16 }}>
          {sheets.pages.map((s) => (
            <button key={s.page} type="button" onClick={() => onPick(s.page)}
              style={{ textAlign: 'left', background: s.page === sheets.suggested ? 'rgba(37,99,235,0.18)' : 'rgba(30,41,59,0.7)', border: s.page === sheets.suggested ? '2px solid #3b82f6' : '1px solid rgba(148,163,184,0.2)', borderRadius: 12, padding: 8, cursor: 'pointer', color: 'inherit' }}>
              <div style={{ background: '#fff', borderRadius: 8, height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                <img src={s.thumbnail} alt={`Sheet ${s.page}`} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
              </div>
              <div style={{ fontSize: 12, fontWeight: 700, marginTop: 6 }}>
                Sheet {s.page}
                {s.page === sheets.suggested ? <span style={{ marginLeft: 6, color: '#60a5fa' }}>· suggested</span> : s.likely ? <span style={{ marginLeft: 6, color: '#93c5fd' }}>· plan?</span> : null}
              </div>
              {s.title && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.title}>{s.title}</div>}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
          <button type="button" onClick={onCancel} style={{ background: 'transparent', border: '1px solid rgba(148,163,184,0.35)', color: '#cbd5e1', borderRadius: 10, padding: '8px 14px', cursor: 'pointer' }}>Cancel</button>
          <button type="button" onClick={() => onPick(0)} style={{ background: '#334155', border: 0, color: '#fff', borderRadius: 10, padding: '8px 14px', cursor: 'pointer' }}>{findLabel ?? 'Find it for me (slower)'}</button>
          <button type="button" onClick={() => onPick(sheets.suggested)} style={{ background: '#2563eb', border: 0, color: '#fff', borderRadius: 10, padding: '8px 14px', cursor: 'pointer', fontWeight: 600 }}>Build sheet {sheets.suggested}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Pages in a PDF by its page objects; 0 when it cannot tell (compressed object streams). */
export function roughPdfPageCount(bytes: Uint8Array): number {
  const text = new TextDecoder('latin1').decode(bytes.length > 8_000_000 ? bytes.subarray(0, 8_000_000) : bytes);
  const m = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  return m ? m.length : 0;
}
