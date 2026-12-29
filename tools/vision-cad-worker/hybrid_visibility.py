"""Visibility-aware evidence and late refinements on the calibrated scene."""
import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter
from scipy.interpolate import make_smoothing_spline


def instances(evidence, depth, valid, people):
    """Give each visible sample one owner. Split only across a supported depth gap."""
    foreground = valid & ~people & np.isfinite(depth)
    taken = np.zeros_like(foreground)
    groups = []
    # Small nested masks (such as seats in front of counters) claim pixels first.
    for index, (obj, mask) in sorted(enumerate(evidence), key=lambda p: p[1][1].sum()):
        if obj['label'] == 'person':
            continue
        visible = mask & foreground & ~taken
        count = visible.sum()
        if count < max(60, .18*mask.sum()):
            continue
        taken |= visible
        segments = [visible]
        if obj['label'] in ('chair','table','plant','counter','sofa') and count >= 300:
            values = np.sort(depth[visible])
            i = np.argmax(np.diff(values))
            if values[i+1]-values[i] > max(280, .06*values[i]) and .18*count <= i < .82*count:
                pair = [visible & (depth <= values[i]), visible & (depth > values[i])]
                # Discard speckle hypotheses and avoid turning a backrest into a chair.
                def core(region):
                    n, labels, stats, _ = cv2.connectedComponentsWithStats(region.astype('uint8'))
                    if n < 2:
                        return None
                    j = 1 + stats[1:,4].argmax()
                    if stats[j,4] >= max(100, .78*region.sum()):
                        return labels == j
                a,b = map(core, pair)
                if a is not None and b is not None:
                    xa, xb = np.where(a)[1], np.where(b)[1]
                    if abs(xa.mean()-xb.mean()) > .65*max(np.ptp(xa),np.ptp(xb)):
                        segments = [a,b]
        groups.extend((index,obj,m) for m in segments)
    return [(obj,m) for _,obj,m in sorted(groups,key=lambda t:t[0])]


def fit_radius(radius, good):
    """Robust cubic fit in angular sample units, without extrapolating missing ends."""
    x = np.arange(len(radius), dtype=float)
    r = np.interp(x,x[good],radius[good])
    residual = np.abs(r-median_filter(r,5,mode='nearest'))
    scale = max(2., np.median(r)*.015)
    weights = np.where(good, 1/(1+(residual/scale)**2), .03)
    return make_smoothing_spline(x,r,w=weights,lam=.85)(x)


def neck(grid, origin, pitch):
    """Require a narrow joint between two connected volumes with broad shoulders."""
    from hybrid_seams import coherent
    best = None
    for axis in (0,1,2):
        sections = grid.swapaxes(0,axis)
        area = gaussian_filter1d(sections.sum((1,2)).astype(float),1)
        extent = max(4,round(250/pitch))
        for i in range(extent,len(area)-extent):
            if area[i] < 5 or area[i] != min(area[i-2:i+3]):
                continue
            shoulder = min(max(area[:i]),max(area[i+1:]))
            ratio = area[i]/max(1,shoulder)
            if ratio > .36 or min(area[:i].sum(),area[i:].sum()) < .12*area.sum():
                continue
            if not coherent(sections[i]) or not coherent(sections[:i]) or not coherent(sections[i:]):
                continue
            # A vertical joint must leave both sides standing on the same datum.
            if axis != 2:
                heights = [np.flatnonzero(side.any((0,1))) for side in (sections[:i],sections[i:])]
                if any(not len(z) for z in heights) or abs(heights[0][0]-heights[1][0])*pitch>60:
                    continue
            candidate = (1-ratio,axis,round(origin[axis]+pitch*i))
            if best is None or candidate>best:
                best = candidate
    return best


def refine_visibility(cad, camera, rgb, alpha, people):
    from hybrid_seams import field_from_photo, occupied
    from hybrid_finish import decode
    from hybrid_contours import fit_shells, clean_export
    parts, assets, slab = cad['parts'], cad['assets'], cad['slab']
    meshes = {name:decode(data) for name,data in assets.items()}
    def field(v,f,pose,ref):
        return field_from_photo(v,f,pose,ref,people)
    changed = fit_shells(parts,meshes,slab,camera,rgb,alpha,cad['overallMm']['H'],
                         field_fn=field, include_walls=True)
    for name in changed:
        assets[name] = clean_export(assets[name],meshes[name])
        meshes[name] = decode(assets[name])
    for p in parts:
        if (not p.get('preserveMesh') or p['kind']!='sculpted_mesh'
                or p['role'] not in ('pavilion_shell','pavilion_walls','wall_panel','overhead_canopy')):
            continue
        m = meshes[p['assetName']]
        if not m.is_volume or min(m.extents)<150 or max(m.extents)<1700:
            continue
        primary = p.get('divisionMm')
        existing = {cut['upper'] for cut in p.get('returns',[])}
        sides = ({False, True} if primary else {False}) - existing
        if not sides:
            continue
        grid, origin, pitch = occupied(m,p,slab['heightMm'])
        for upper in sorted(sides):
            region = grid.copy()
            if primary:
                axis, offset = primary
                high = origin[axis]+pitch*np.arange(grid.shape[axis]) > offset
                region.swapaxes(0,axis)[high != upper] = False
            joint = neck(region,origin,pitch)
            if joint:
                p.setdefault('returns',[]).append(dict(upper=upper,axis=joint[1],
                    offset=int(joint[2]),confidence=round(float(joint[0]),4)))
