'use client';
import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { GeometricTakeoff, StandaloneBoqRow } from '@/features/boq/geometric-takeoff';
import type { BrandsByTier, MatchOption, VeChoice } from './boqflow-match';
import { BoqFlowCard, type BoqFlowMatchState } from './BoqFlowCard';

interface FurnishRailProps {
  onClose: () => void;
  disabled?: boolean;
  currency: string;
  takeoff?: GeometricTakeoff | null;
  boqRows?: StandaloneBoqRow[];
  onBoqRowChange?: (id: string, patch: { qty?: number; rate?: number }) => void;
  boqFlow: BoqFlowMatchState;
  /** Each matched option's BOQ total before VAT. */
  boqFlowTotals: Partial<Record<MatchOption, number>>;
  onBoqFlowMatchBudgets: (brandsByTier: BrandsByTier) => void;
  onBoqFlowValueEngineer: (choice: VeChoice) => void;
  onBoqFlowSelect: (option: MatchOption) => void;
}

export function FurnishRail({
  onClose, disabled, currency, takeoff, boqRows = [], onBoqRowChange, boqFlow, boqFlowTotals,
  onBoqFlowMatchBudgets, onBoqFlowValueEngineer, onBoqFlowSelect,
}: FurnishRailProps) {
  const [showTakeoff, setShowTakeoff] = useState(false);
  const netTotal = boqRows.reduce((s, r) => s + Number(r.qty || 0) * Number(r.rate || 0), 0);
  return (
    <aside className={`db-export glass ${showTakeoff ? 'is-wide' : ''}`} aria-label="Furnish">
      <div className="db-export-head">
        <div>
          <h4>Furnish</h4>
          <p className="db-export__sub">Match furniture and compare budgets.</p>
        </div>
        <button type="button" className="db-export__close" onClick={onClose} aria-label="Close Furnish">
          <X size={16} />
        </button>
      </div>
      <BoqFlowCard
        anchorId="db-boqflow-matching"
        state={boqFlow}
        // the ticked option's total is the BOQ shown here, with the user's own edits as they type
        totals={{ ...(boqFlowTotals ?? {}), ...(boqFlow.results[boqFlow.active] ? { [boqFlow.active]: netTotal } : {}) }}
        currency={currency}
        disabled={disabled}
        onMatchBudgets={onBoqFlowMatchBudgets}
        onValueEngineer={onBoqFlowValueEngineer}
        onSelect={onBoqFlowSelect}
      />

      {/* Post-Build 3D Geometric Takeoff Summary & Inline BOQ Editor */}
      {takeoff && (
        <div style={{ marginBottom: 10, padding: 8, borderRadius: 10, background: 'rgba(239,246,255,0.85)', border: '1px solid rgba(37,99,235,0.2)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 700, color: '#0f172a' }}>
            <span>3D Pure Takeoff ({takeoff.netFloorAreaM2.toFixed(1)} m²)</span>
            <button
              type="button"
              onClick={() => setShowTakeoff((v) => !v)}
              style={{ width: 'auto', margin: 0, padding: '2px 7px', fontSize: 10.5 }}
            >
              {showTakeoff ? 'Hide BOQ' : `Edit BOQ (${boqRows.length})`}
            </button>
          </div>
          <div style={{ fontSize: 10.5, color: '#475569', marginTop: 4 }}>
            Wall paint {takeoff.solidWallNetPaintAreaM2.toFixed(1)} m² · Glass {takeoff.glassPartitionAreaM2.toFixed(1)} m² · {takeoff.doors.total} doors · Net {currency} {netTotal.toLocaleString('en-US', { maximumFractionDigits: 0 })}
          </div>
          {showTakeoff && boqRows.length > 0 && (
            <div style={{ maxHeight: 210, overflowY: 'auto', marginTop: 8, background: '#fff', borderRadius: 8, border: '1px solid var(--line)', padding: 6 }}>
              {boqRows.map((row) => (
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: '1fr 54px 64px', gap: 4, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid #f1f5f9', fontSize: 10.5 }}>
                  <div>
                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{row.code} · {row.brand}</div>
                    <div style={{ color: '#64748b', fontSize: 9.5 }}>{row.description.slice(0, 48)}</div>
                  </div>
                  <input
                    type="number"
                    min={0}
                    step="0.5"
                    value={row.qty}
                    onChange={(e) => onBoqRowChange?.(row.id, { qty: Number(e.target.value) || 0 })}
                    title={`Qty (${row.unit})`}
                    style={{ width: '100%', padding: '3px 4px', fontSize: 10.5, borderRadius: 5, border: '1px solid #cbd5e1', textAlign: 'right' }}
                  />
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={row.rate}
                    onChange={(e) => onBoqRowChange?.(row.id, { rate: Number(e.target.value) || 0 })}
                    title={`Rate (${currency})`}
                    style={{ width: '100%', padding: '3px 4px', fontSize: 10.5, borderRadius: 5, border: '1px solid #cbd5e1', textAlign: 'right' }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

    </aside>
  );
}
