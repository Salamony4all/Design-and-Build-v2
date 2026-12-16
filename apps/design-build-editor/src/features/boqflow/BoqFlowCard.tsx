// features/boqflow/BoqFlowCard.tsx
// The Furnish panel's "Real products from BOQ Flow" card: the three budgets, each with its brand
// picker (BOQ Flow's multi-budget), and Value Engineered with BOQ Flow's Value Engineer choices
// (1-Click Auto Detect, one brand, a brand per category). The option ticked furnishes the model
// and goes into every export.
'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Sparkles, Zap } from 'lucide-react';
import {
  BUDGET_TIERS,
  manufacturerReference,
  optionLabel,
  VE_CATEGORIES,
  type BrandsByTier,
  type BudgetTier,
  type MatchOption,
  type VeCategory,
  type VeChoice,
  type VeMode,
} from './boqflow-match';
import { loadCatalogueBrands, type CatalogueBrand } from '@/features/project-export/brand-catalogue';

/** One option's last match: lines sent, matched and left out, products for the model. */
export interface BoqFlowOptionResult {
  matched: number;
  total: number;
  /** Matches left out because the product was not the line's item. */
  declined: number;
  /** Products put on the model's pieces when the option is ticked. */
  placed: number;
  linkedModels?: number;
  productReview?: import('../furniture/plan-furniture').FurnishResult['productReview'];
  /** Lines given BOQ Flow's closest alternative (its catalogue has none of the item in the option). */
  near?: number;
  /** Value Engineered: lines whose brand the line names, BOQ Flow's AI detected, BOQ Flow's category partner gave, or the user chose. */
  branded?: number;
  detected?: number;
  partner?: number;
  chosen?: number;
}

/** Where BOQ Flow's matching of this BOQ stands. */
export interface BoqFlowMatchState {
  busy: false | 'budgets' | 've' | 'switching';
  /** The option that furnishes the model and goes into the exports. */
  active: MatchOption;
  veMode?: VeMode;
  done?: number;
  total?: number;
  results: Partial<Record<MatchOption, BoqFlowOptionResult>>;
  error?: string | null;
}

const STORE = 'dbflow-boqflow-brands';

interface Saved {
  tiers: Record<BudgetTier, string>;
  ve: VeChoice;
}

const EMPTY: Saved = { tiers: { budgetary: '', mid: '', high: '' }, ve: { mode: 'auto', brand: '', categoryBrands: {} } };

function loadSaved(): Saved {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORE) : null;
    const s = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
    if (!s) return EMPTY;
    const mode: VeMode = s.ve?.mode === 'brand' || s.ve?.mode === 'category' ? s.ve.mode : 'auto';
    return {
      tiers: { ...EMPTY.tiers, ...(s.tiers ?? {}) },
      ve: { mode, brand: s.ve?.brand ?? '', categoryBrands: { ...(s.ve?.categoryBrands ?? {}) } },
    };
  } catch {
    return EMPTY;
  }
}

const field: React.CSSProperties = {
  width: '100%',
  padding: '3px 5px',
  fontSize: 10.5,
  borderRadius: 6,
  border: '1px solid #cbd5e1',
  background: '#fff',
  color: '#0f172a',
};

const actionButton: React.CSSProperties = {
  width: '100%',
  margin: '6px 0 0',
  padding: '5px 8px',
  fontSize: 11,
  fontWeight: 700,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
};

export interface BoqFlowCardProps {
  anchorId?: string;
  state: BoqFlowMatchState;
  /** Each matched option's BOQ total before VAT. */
  totals: Partial<Record<MatchOption, number>>;
  currency: string;
  disabled?: boolean;
  onMatchBudgets: (brandsByTier: BrandsByTier) => void;
  onValueEngineer: (choice: VeChoice) => void;
  onSelect: (option: MatchOption) => void;
}

export function BoqFlowCard({ anchorId, state, totals, currency, disabled, onMatchBudgets, onValueEngineer, onSelect }: BoqFlowCardProps) {
  const [saved, setSaved] = useState<Saved>(EMPTY);
  const [brands, setBrands] = useState<CatalogueBrand[]>([]);

  useEffect(() => {
    const previous = loadSaved();
    setSaved(state.veMode ? { ...previous, ve: { ...previous.ve, mode: state.veMode } } : previous);
    let live = true;
    void loadCatalogueBrands().then((list) => {
      if (live) setBrands(list);
    });
    return () => {
      live = false;
    };
  }, []);

  const update = (next: Saved) => {
    setSaved(next);
    try {
      window.localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      /* the choice still holds for this visit */
    }
  };

  const byTier = useMemo(() => {
    const m: Record<BudgetTier, string[]> = { budgetary: [], mid: [], high: [] };
    for (const b of brands) m[b.tier].push(b.name);
    return m;
  }, [brands]);

  const busy = !!state.busy;
  const money = (n: number | undefined) => (n == null ? '' : `${currency} ${Math.round(n).toLocaleString('en-US')}`);
  const active = state.results[state.active];

  const radio = (option: MatchOption) => {
    const result = state.results[option];
    const id = `boqflow-option-${option}`;
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 5, alignItems: 'center', marginTop: 6 }}>
        <input
          id={id}
          type="radio"
          name="boqflow-option"
          checked={state.active === option && !!result}
          disabled={!result || busy || disabled}
          onChange={() => onSelect(option)}
          style={{ margin: 0 }}
        />
        <label htmlFor={id} style={{ fontSize: 10.5, fontWeight: 700, color: '#0f172a' }}>
          {optionLabel(option)}
        </label>
        <span style={{ fontSize: 10, color: result ? '#166534' : '#94a3b8', fontWeight: 600 }}>
          {result ? money(totals[option]) : 'not matched'}
        </span>
      </div>
    );
  };

  const brandSelect = (value: string, onChange: (v: string) => void, label: string, any: string, names?: string[]) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={busy || disabled} style={{ ...field, marginTop: 3 }}>
      <option value="">{any}</option>
      {names
        ? names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))
        : BUDGET_TIERS.map((t) =>
            byTier[t.tier].length ? (
              <optgroup key={t.tier} label={`${t.label} brands`}>
                {byTier[t.tier].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </optgroup>
            ) : null,
          )}
    </select>
  );

  const ve = saved.ve;
  const setVe = (patch: Partial<VeChoice>) => update({ ...saved, ve: { ...ve, ...patch } });
  const veReady = ve.mode === 'auto' || (ve.mode === 'brand' ? !!ve.brand : Object.values(ve.categoryBrands ?? {}).some(Boolean));

  const brandsByTier = (): BrandsByTier => {
    const out: BrandsByTier = {};
    for (const t of BUDGET_TIERS) if (saved.tiers[t.tier]) out[t.tier] = [saved.tiers[t.tier]];
    return out;
  };

  const anyBudget = BUDGET_TIERS.some((t) => state.results[t.tier]);

  return (
    <div id={anchorId} style={{ marginBottom: 10, padding: 8, borderRadius: 10, background: 'rgba(240,253,244,0.9)', border: '1px solid rgba(22,163,74,0.25)' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#0f172a' }}>Real products from BOQ Flow</div>
      <div style={{ fontSize: 10.5, color: '#475569', marginTop: 3 }}>
        Your selected option supplies the products and prices for the model and all exports.
      </div>

      {radio('ve')}
      <select
        aria-label="Value Engineered brands"
        value={ve.mode}
        onChange={(e) => setVe({ mode: e.target.value as VeMode })}
        disabled={busy || disabled}
        style={{ ...field, marginTop: 3 }}
      >
        <option value="auto">Auto detect brand and model (1-Click)</option>
        <option value="brand">One brand for all furniture</option>
        <option value="category">A brand per category</option>
      </select>
      {ve.mode === 'brand' && brandSelect(ve.brand ?? '', (v) => setVe({ brand: v }), 'Brand for all furniture', 'Choose the brand…')}
      {ve.mode === 'category' &&
        VE_CATEGORIES.map((c) => (
          <div key={c.key} style={{ marginTop: 4 }}>
            <div style={{ fontSize: 10, color: '#334155', fontWeight: 600 }} title={c.hint}>
              {c.label}
            </div>
            {brandSelect(
              ve.categoryBrands?.[c.key] ?? '',
              (v) => setVe({ categoryBrands: { ...(ve.categoryBrands ?? {}), [c.key as VeCategory]: v } }),
              `${c.label} brand`,
              'Auto detect',
            )}
          </div>
        ))}
      <div style={{ fontSize: 10, color: '#475569', marginTop: 4 }}>
        {ve.mode === 'auto'
          ? "Lines that name a brand keep it and its model; the others take BOQ Flow's partner brand for their category."
          : ve.mode === 'brand'
            ? "The brand's closest model for every furniture line; fit-out and joinery keep BOQ Flow's catalogues."
            : 'Furniture in a category with a brand takes that brand; the rest is auto detected.'}
      </div>
      <button type="button" onClick={() => onValueEngineer(ve)} disabled={disabled || busy || !veReady} style={actionButton}>
        {state.busy === 've' ? <Loader2 size={14} className="db-spin" aria-hidden /> : <Zap size={14} aria-hidden />}
        <span>
          {state.busy === 've'
            ? state.total ? `Matching ${state.done ?? 0} of ${state.total} lines` : 'Preparing furniture matching…'
            : state.results.ve
              ? 'Value engineer again'
              : ve.mode === 'auto'
                ? '1-Click Value Engineer'
                : 'Value engineer with these brands'}
        </span>
      </button>

      {state.busy === 'switching' ? (
        <p role="status" style={{ margin: '5px 0 0', fontSize: 10.5, color: '#166534' }}>
          Furnishing the model with the {optionLabel(state.active)} products…
        </p>
      ) : state.error ? (
        <p role="alert" style={{ margin: '5px 0 0', fontSize: 10.5, color: '#b91c1c' }}>
          {state.error}
        </p>
      ) : active && !busy ? (
        <p role="status" style={{ margin: '5px 0 0', fontSize: 10.5, color: '#166534' }}>
          {optionLabel(state.active)}: {active.matched} of {active.total} lines matched · {active.placed} product{active.placed === 1 ? '' : 's'} on the model
          {active.linkedModels !== undefined && active.placed > 0
            ? ` · ${active.linkedModels} with product-specific 3D models, ${Math.max(0, active.placed - active.linkedModels)} with substitutes`
            : ''}
          {state.active === 've' && (active.branded || active.detected || active.partner || active.chosen)
            ? ` · ${[
                active.branded ? `${active.branded} in the brand the line names` : '',
                active.detected ? `${active.detected} detected by BOQ Flow's AI` : '',
                active.partner ? `${active.partner} by BOQ Flow's category partners` : '',
                active.chosen ? `${active.chosen} in the brands chosen` : '',
              ]
                .filter(Boolean)
                .join(', ')}`
            : ''}
          {active.near ? ` · ${active.near} closest alternative${active.near === 1 ? '' : 's'} (none of the item in the catalogue)` : ''}
          {active.declined ? ` · ${active.declined} left out (not the item; the catalogue proposes one)` : ''}
          {active.total - active.matched - active.declined > 0 ? ` · ${active.total - active.matched - active.declined} with nothing found` : ''}
        </p>
      ) : null}
      {!busy && !!active?.productReview?.length && (
        <details style={{ marginTop: 8, fontSize: 11, lineHeight: 1.5 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
            Review finishes · {active.productReview.filter(p => p.finishes.length).length}/{active.productReview.length} scheduled
          </summary>
          <p>Dots identify products. BOQ defaults are provisional. Check model dimensions and usage rights before linking a GLB via New Model.</p>
          {active.productReview.map(p => (
            <div key={p.id} style={{ borderTop: '1px solid #ccdcd2', paddingBlock: 6, overflowWrap: 'anywhere' }}>
              <strong><span aria-hidden style={{ color: p.colour }}>● </span>{p.label}</strong>
              <div>{p.finishes.join(' · ') || 'Provisional model materials'}</div>
              {p.linked ? 'Linked model' : <>
                Substitute · {manufacturerReference(p.label) && <><a href={manufacturerReference(p.label)} target="_blank" rel="noopener noreferrer">Narbutas reference</a> · </>}<a target="_blank" rel="noopener noreferrer" href={'https://3dwarehouse.sketchup.com/dynamicsearch?q=' + encodeURIComponent(p.label)}>Find on 3D Warehouse</a>
              </>}
            </div>
          ))}
        </details>
      )}
      <div style={{ borderTop: '1px solid rgba(22,163,74,0.2)', marginTop: 10 }} />
      {BUDGET_TIERS.map((t) => (
        <div key={t.tier}>
          {radio(t.tier)}
          {brandSelect(
            saved.tiers[t.tier],
            (v) => update({ ...saved, tiers: { ...saved.tiers, [t.tier]: v } }),
            `${t.label} brand`,
            byTier[t.tier].length ? `Any ${t.label.toLowerCase()} brand (${byTier[t.tier].length})` : `Any ${t.label.toLowerCase()} brand`,
            byTier[t.tier],
          )}
        </div>
      ))}
      <button type="button" onClick={() => onMatchBudgets(brandsByTier())} disabled={disabled || busy} style={actionButton}>
        {state.busy === 'budgets' ? <Loader2 size={14} className="db-spin" aria-hidden /> : <Sparkles size={14} aria-hidden />}
        <span>
          {state.busy === 'budgets'
            ? `Matching ${state.done ?? 0} of ${state.total ?? '…'} lines in three budgets…`
            : anyBudget
              ? 'Match the budgets again'
              : 'Match the three budgets'}
        </span>
      </button>
    </div>
  );
}
