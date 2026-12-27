// apps/design-build-editor/src/features/sculta/booth-sculta-helpers.ts
// Shared pure formatting and identifier sanitization helpers reused across
// booth reconstruction engines (`hybrid-sculta-booth`, `staged-clay-booth`,
// `clean-cad-booth`, `measured-geometry-to-sculta`).

export function fmtPolyRound(pts: [number, number][]): string {
  return `[${pts.map(([x, y]) => `(${Math.round(x)}, ${Math.round(y)})`).join(', ')}]`;
}

export function fmtPts3Round(pts: [number, number, number][]): string {
  return `[${pts.map(([x, y, z]) => `(${Math.round(x)}, ${Math.round(y)}, ${Math.round(z)})`).join(', ')}]`;
}

export function sanitizeScultaId(raw: string, fallbackPrefix = 'p'): string {
  const s = raw.replace(/[^a-zA-Z0-9_]/g, '_');
  return /^[a-zA-Z]/.test(s) ? s : `${fallbackPrefix}_${s}`;
}
