'use client';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './PageChooser.module.css';

export interface SheetSummary { page: number; title: string; likely: boolean; thumbnail: string }
export interface SheetList {
  pageCount: number;
  shown: number;
  suggested: number;
  pages: SheetSummary[];
  detail?: (page: number, show: (image: Blob) => void) => () => void;
}

export interface PageChooserProps {
  fileName: string;
  sheets: SheetList;
  findLabel?: string;
  onBuild?: (pages: number[]) => void;
  onPick: (page: number) => void;
  onCancel: () => void;
}

type Hover = { sheet: SheetSummary; side: 'left' | 'right' };

function Preview({hover, detail}: {hover: Hover; detail: SheetList['detail']}) {
  const [image, setImage] = useState('');
  useEffect(() => {
    let url = '';
    const cancel = detail?.(hover.sheet.page, blob => {
      url = URL.createObjectURL(blob);
      setImage(url);
    });
    return () => {
      cancel?.();
      if (url) URL.revokeObjectURL(url);
    };
  }, [hover.sheet.page, detail]);
  return (
    <aside className={styles.preview} data-side={hover.side} aria-label="Sheet preview">
      <div><strong>Sheet {hover.sheet.page}</strong> {hover.sheet.title}</div>
      <img src={image || hover.sheet.thumbnail} alt={`Preview of sheet ${hover.sheet.page}`} />
    </aside>
  );
}

export function PageChooser({ fileName, sheets, findLabel, onBuild, onPick, onCancel }: PageChooserProps) {
  const [selected, select] = useState<number[]>([]);
  const [target, setTarget] = useState<Hover | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  function hide() { setTarget(null); setHover(null); }
  function inspect(sheet: SheetSummary, element: HTMLElement) {
    if (!sheet.thumbnail) return;
    const rect = element.getBoundingClientRect();
    setTarget({sheet, side: rect.left + rect.width / 2 < window.innerWidth / 2 ? 'right' : 'left'});
  }
  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => setHover(target), 320);
    return () => window.clearTimeout(timer);
  }, [target]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (hover) hide(); else onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hover, onCancel]);
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Choose the sheet to build" className={styles.backdrop}
      onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className={styles.panel}>
        <div className={styles.header}>
          <div>
            <h2>{onBuild ? 'Select floor plans' : 'Choose a floor plan'}</h2>
            <p>{fileName} · {sheets.shown < sheets.pageCount ? `First ${sheets.shown} of ` : ''}{sheets.pageCount} sheets</p>
            <p>Hover to preview. {onBuild ? 'Select sheets in the order you want them built.' : 'Choose one sheet to build.'}</p>
          </div>
          <button type="button" onClick={onCancel} aria-label="Close" className={styles.close}>×</button>
        </div>
        <div className={styles.grid} onScroll={hide}>
          {sheets.pages.map(s => {
            const active = onBuild ? selected.includes(s.page) : s.page === sheets.suggested;
            return (
              <button key={s.page} type="button" className={styles.card} data-active={active}
                aria-pressed={onBuild ? active : undefined}
                onPointerEnter={e => { if (e.pointerType === 'mouse') inspect(s, e.currentTarget); }}
                onPointerLeave={hide} onBlur={hide}
                onFocus={e => { if (e.currentTarget.matches(':focus-visible')) inspect(s, e.currentTarget); }}
                onClick={() => {
                  hide();
                  if (!onBuild) return onPick(s.page);
                  select(prev => prev.includes(s.page) ? prev.filter(i => i !== s.page) : [...prev, s.page]);
                }}>
                <span className={styles.paper}>
                  {s.thumbnail ? <img src={s.thumbnail} alt={`Sheet ${s.page}`} /> : 'No preview'}
                </span>
                <strong>Sheet {s.page}
                  {active ? <span>{onBuild ? '✓ Selected' : 'Suggested'}</span> : s.likely && <span>Plan</span>}
                </strong>
                {s.title && <small>{s.title}</small>}
              </button>
            );
          })}
        </div>
        <div className={styles.footer}>
          {onBuild && <small>Switching sheets discards unsaved edits. Dense sheets may omit imported graphics and patterns.</small>}
          <button type="button" onClick={onCancel}>Cancel</button>
          {onBuild ? <>
            <button type="button" onClick={() => select(selected.length ? [] : sheets.pages.map(p => p.page))}>{selected.length ? 'Clear' : 'Select all'}</button>
            <button type="button" className={styles.primary} disabled={!selected.length} onClick={() => onBuild(selected)}>Build selected ({selected.length})</button>
          </> : <>
            <button type="button" onClick={() => onPick(0)}>{findLabel ?? 'Find it for me (slower)'}</button>
            <button type="button" className={styles.primary} onClick={() => onPick(sheets.suggested)}>Build sheet {sheets.suggested}</button>
          </>}
        </div>
      </div>
      {hover && <Preview key={hover.sheet.page} hover={hover} detail={sheets.detail} />}
    </div>,
    document.body,
  );
}
