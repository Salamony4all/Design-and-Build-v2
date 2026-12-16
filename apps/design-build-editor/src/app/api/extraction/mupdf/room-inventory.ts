import type { CheckCandidate, CheckVerdict, RoomContext } from 'design-build-extraction-mupdf';

export interface InventoryView {
  id: string;
  /** MuPDF points of the clean image the model measures, after padding. */
  rect: [number, number, number, number];
  items: CheckCandidate[];
  /** Include neighboring anchors from other detail crops in the ambiguity check. */
  neighbors: CheckCandidate[];
}

const uses = new Set<RoomContext>([
  'office',
  'meeting',
  'reception',
  'lounge',
  'dining',
  'bedroom',
  'kitchen',
  'commercial-kitchen',
  'storage',
  'retail',
  'wc',
]);

/** The model can name an existing symbol. Its estimated box never enters the scene. */
export function reconcileInventory(
  text: string,
  views: InventoryView[],
  mPerPt: number,
  parse: (text: string, ids: string[]) => CheckVerdict[],
) {
  const verdicts: CheckVerdict[] = [];
  const contexts = new Map<string, string>();
  let unmatched = 0;
  let validViews = 0;
  let rooms: unknown;
  try {
    rooms = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))?.rooms;
  } catch {
    /* A malformed reply cannot authorize a change. */
  }
  if (!Array.isArray(rooms)) return { verdicts, contexts, unmatched, validViews };

  for (const view of views) {
    const replies = rooms.filter((r) => r?.id === view.id);
    if (replies.length !== 1 || !Array.isArray(replies[0].items)) continue;
    validViews++;
    const reply = replies[0];
    const [x, y, right, bottom] = view.rect;
    const matches = new Map<string, CheckVerdict[]>();
    const ids = new Set(view.items.map((c) => c.id));
    const footprints = view.neighbors.map((c) => {
      const { center, outline } = c.views[0];
      const xs = outline.map((p) => p.x),
        ys = outline.map((p) => p.y);
      const width = Math.max(...xs) - Math.min(...xs);
      const height = Math.max(...ys) - Math.min(...ys);
      return { id: c.id, center, width, height };
    });
    for (const item of reply.items.slice(0, 200)) {
      if (!item || typeof item.label !== 'string') continue;
      const { cx, cy, w, h, confidence } = item;
      if (
        ![cx, cy, w, h, confidence].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
        w <= 0 ||
        h <= 0 ||
        confidence < 0.5
      )
        continue;
      const px = x + cx * (right - x),
        py = y + cy * (bottom - y);
      const width = w * (right - x),
        height = h * (bottom - y);
      const hits = footprints.filter((a) => {
        const tolerance = Math.min(0.38 / mPerPt, 0.45 * Math.min(a.width, a.height));
        return (
          Math.hypot(a.center.x - px, a.center.y - py) <= tolerance &&
          Math.abs(width - a.width) <= 0.4 * a.width &&
          Math.abs(height - a.height) <= 0.4 * a.height
        );
      });
      if (hits.length !== 1) {
        unmatched++;
        continue;
      }
      const id = hits[0].id;
      if (!ids.has(id)) continue;
      const [v] = parse(JSON.stringify([{ id, label: item.label, confidence }]), [id]);
      if (!v || v.label === 'unsure' || v.label === 'not-furniture') continue;
      const list = matches.get(id) ?? [];
      list.push(v);
      matches.set(id, list);
    }
    for (const c of view.items) {
      const votes = matches.get(c.id) ?? [];
      if (votes.length === 1) {
        verdicts.push(votes[0]);
        if (uses.has(reply.room)) contexts.set(c.id, reply.room);
      } else {
        unmatched += votes.length;
        verdicts.push({ id: c.id, label: 'unsure', confidence: 0 });
      }
    }
  }
  return { verdicts, contexts, unmatched, validViews };
}
