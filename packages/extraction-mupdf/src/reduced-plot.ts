// A reduced architectural print can retain the full-size plot ratio in its
// title block. Use only a strong population of measured swing-and-leaf pairs.
// Supported corrections are standard two- and three-step ISO paper reductions.
export function reducedPlotFactor(widthsMm: number[]): number {
  if (widthsMm.length < 24) return 1;
  const widths = widthsMm.filter(w => Number.isFinite(w) && w > 0).sort((a,b) => a-b);
  if (widths.length < 24 || widths.filter(w => w >= 650 && w <= 1250).length > widths.length * 0.15) return 1;
  const median = widths[Math.floor(widths.length / 2)]!;
  for (const factor of [2, Math.SQRT2 * 2]) {
    const adjusted = median * factor;
    if (adjusted < 800 || adjusted > 1000) continue;
    if (widths.filter(w => w * factor >= 700 && w * factor <= 1200).length >= widths.length * 0.7) return factor;
  }
  return 1;
}
