'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import type { PlanFurniture } from './plan-furniture';
import type { FurnitureCheckNoteInput } from './furniture-check-note';
import { auditPlacement, type Placement } from './placement-audit';
import styles from './PlacementReview.module.css';

const groupId = (r: Placement) => r.piece.roomId || r.piece.room || 'Other';
const points = (ps: Placement['footprint']) => ps.map((p) => p.x + ',' + p.y).join(' ');

export function PlacementReview({
  plan,
  revision,
}: {
  plan: PlanFurniture & { check?: FurnitureCheckNoteInput };
  revision: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [audit, setAudit] = useState<ReturnType<typeof auditPlacement>>();
  const [room, setRoom] = useState('');
  const [selected, setSelected] = useState('');
  const measure = useCallback(() => {
    const stores = getPascalStores() as unknown as {
      useScene: { getState(): { nodes: Parameters<typeof auditPlacement>[1] } };
      sceneRegistry: { nodes: Parameters<typeof auditPlacement>[2] };
    };
    const next = auditPlacement(plan, stores.useScene.getState().nodes, stores.sceneRegistry.nodes);
    setAudit(next);
    return next.rows.some((r) => r.status === 'Unverified' || r.status === 'Missing');
  }, [plan]);
  useEffect(() => {
    let attempts = 0;
    function run() {
      if (measure() && ++attempts < 4) timer = setTimeout(run, attempts * 1800);
    }
    let timer = setTimeout(run, 1500);
    return () => clearTimeout(timer);
  }, [measure, revision]);
  const all = audit?.rows ?? [];
  const groups = new Map(all.map((r) => [groupId(r), r.piece.roomLabel || groupId(r)]));
  const rows = room ? all.filter((r) => groupId(r) === room) : all;
  const ps = rows.flatMap((r) => [...r.piece.outlineM, ...r.footprint]);
  const x = ps.map((p) => p.x),
    y = ps.map((p) => p.y);
  const left = Math.min(...x),
    top = Math.min(...y);
  const view = [left - 0.4, top - 0.4, Math.max(...x) - left + 0.8, Math.max(...y) - top + 0.8];
  const check = plan.check;
  const issues = all.filter((r) => r.status !== 'Fits').length + (audit?.extras ?? 0);
  const backed = check?.answers?.filter((a) => a.label && !['unsure', 'not-furniture'].includes(a.label)).length;
  return (
    <>
      <button
        className="db-gemini-export-btn"
        type="button"
        onClick={() => {
          measure();
          dialog.current?.showModal();
        }}
        aria-label="Review furniture placement"
        title="Compare drawing outlines with loaded 3D models"
      >
        <ScanLine size={15} />
        <span>Check{issues ? ' · ' + issues : ''}</span>
      </button>
      <dialog
        ref={dialog}
        aria-label="Furniture placement"
        className={styles.dialog}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header>
          <h2>Furniture placement</h2>
          <button type="button" onClick={measure}>
            Recheck
          </button>
          <button type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </header>
        {check && (
          <p>
            {check.model} · {check.inventoryViews ?? 0} of {check.roomViews ?? 0} room views read · {backed ?? 0}{' '}
            supported labels from {check.asked} symbols · {check.unmatchedDetections ?? 0} unmatched observations across views
            {check.refused || check.skipped || check.partial
              ? ' · ' + (check.refused || check.skipped || check.partial)
              : ''}
          </p>
        )}
        <header>
          <select
            aria-label="Room"
            value={room}
            onChange={(e) => {
              setRoom(e.target.value);
              setSelected('');
            }}
          >
            <option value="">All rooms</option>
            {Array.from(groups, ([id, name]) => (
              <option key={id} value={id}>
                {name} · {all.filter((r) => groupId(r) === id).length}
              </option>
            ))}
          </select>
          <strong>
            {rows.filter((r) => r.status === 'Fits').length} of {rows.length} fit
          </strong>
          {rows.some((r) => r.substitute) && <span>Includes substitute models</span>}
          {!!audit?.extras && <span>{audit.extras} extra across the plan</span>}
        </header>
        <section>
          <div>
            {ps.length > 0 && (
              <svg role="img" aria-label="Drawing and model footprints" viewBox={view.join(' ')}>
                {rows.map((r) => (
                  <g key={r.piece.id} opacity={selected && selected !== r.piece.id ? 0.32 : 1}>
                    <polygon
                      points={points(r.piece.outlineM)}
                      fill="#e2e8f0"
                      stroke="#475569"
                      strokeWidth="1.5"
                      vectorEffect="non-scaling-stroke"
                    />
                    {r.footprint.length >= 3 && (
                      <polygon
                        points={points(r.footprint)}
                        fillOpacity=".19"
                        fill={r.status === 'Fits' ? '#04786b' : '#c2410c'}
                        stroke={r.status === 'Fits' ? '#04786b' : '#c2410c'}
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {r.status !== 'Fits' && (
                      <circle cx={r.piece.centerM.x} cy={r.piece.centerM.y} r=".09" fill="#c2410c" />
                    )}
                  </g>
                ))}
              </svg>
            )}
            <p>
              Grey · Drawing &nbsp; <b style={{ color: '#04786b' }}>Teal · 3D fit</b> &nbsp;{' '}
              <b style={{ color: '#c2410c' }}>Orange · Review</b>
            </p>
          </div>
          <div className={styles.list}>
            {rows.map((r) => (
              <button
                key={r.piece.id}
                type="button"
                aria-pressed={selected === r.piece.id}
                onClick={() => setSelected(selected === r.piece.id ? '' : r.piece.id)}
              >
                <span>
                  <b>{(r.piece.subtype || r.piece.kind).replaceAll('-', ' ')}</b> · {r.piece.id}
                  <small>{r.model}</small>
                </span>
                <strong style={{ color: r.status === 'Fits' ? '#04786b' : '#c2410c' }}>
                  {r.status}
                  {r.status === 'Offset' ? ' ' + Math.round((r.offset ?? 0) * 100) + ' cm' : ''}
                </strong>
              </button>
            ))}
          </div>
        </section>
        <p>
          Checks the position and size of each loaded model against the plan. A matching footprint cannot confirm
          the product or which way it faces.
        </p>
      </dialog>
    </>
  );
}
