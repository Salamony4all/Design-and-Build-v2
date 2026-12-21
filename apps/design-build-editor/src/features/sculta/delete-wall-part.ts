import type { Part, WallDraft } from './wall-transform';

export function deletePart(draft: WallDraft, part: Part): WallDraft {
  const photo = { ...draft.photo };
  const params = { ...draft.params };
  if (part.members && photo.shapes) {
    photo.shapes = photo.shapes.filter((_, i) => !part.members!.includes(i));
    if (!photo.shapes.some((s) => s.kind)) delete params.motifDepth;
  } else if (part.id === 'disc' && photo.circle) {
    delete photo.circle;
    delete params.diameter;
    delete params.discDepth;
  } else if (part.id === 'sweep' && photo.sweep) {
    delete photo.sweep;
    delete photo.sweepBox;
    delete photo.sweepEnds;
    delete params.sweepDepth;
    delete params.curve;
    delete params.led;
    delete params.side;
  } else if (part.id === 'relief' && photo.relief) {
    delete photo.relief;
    delete photo.reliefBox;
    delete params.reliefDepth;
  } else {
    const match = /^(shape|panel)-(\d+)$/.exec(part.id);
    if (!match) return draft;
    const index = Number(match[2]);
    if (match[1] === 'shape') {
      if (!photo.shapes?.[index]) return draft;
      photo.shapes = photo.shapes.filter((_, i) => i !== index);
      if (!photo.shapes.some((s) => s.kind)) delete params.motifDepth;
    } else {
      if (!photo.panels[index]) return draft;
      photo.panels = photo.panels.filter((_, i) => i !== index);
      if (photo.panelOrder) {
        photo.panelOrder = photo.panelOrder.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));
      }
      // Only fluted panels consume a bay number. Preserve sparse overrides.
      for (const key of Object.keys(params)) {
        if (/^slats\d+$/.test(key)) delete params[key];
      }
      let oldBay = 0;
      let newBay = 0;
      draft.photo.panels.forEach((panel, i) => {
        if (!panel.slats) return;
        const count = draft.params['slats' + ++oldBay];
        if (i === index) return;
        newBay++;
        if (count !== undefined) params['slats' + newBay] = count;
      });
      if (!newBay) delete params.slatDepth;
      if (!photo.panels.length) {
        delete params.gap;
        delete params.projection;
      }
    }
  }
  return { photo, params };
}
