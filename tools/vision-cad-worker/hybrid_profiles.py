"""Evidence-based prism fitting in Sculta Z-up millimetres.

The raster is used to find connected regions and through-openings only. Edges
are then fitted back to the input coordinates, so a larger booth does not
acquire grid-sized notches or offsets. Unsupported solids remain meshes.
"""
from __future__ import annotations

import math
import cv2
import numpy as np


def _area(poly):
    return float(cv2.contourArea(np.asarray(poly, np.float32), oriented=True))


def _ccw(poly, outer=True):
    return poly if (_area(poly) > 0) == outer else poly[::-1]


def _simple(poly):
    """Reject intersections and collapsed edges after Sculta's mm rounding."""
    p = np.round(poly)
    q = np.roll(p, -1, axis=0)
    d = q - p
    if np.any(np.linalg.norm(d, axis=1) < 2) or abs(_area(p)) < 50:
        return False
    # Cross products against every non-adjacent segment, including collinear touches.
    a = p[None, :, :] - p[:, None, :]
    cross = d[:, None, 0] * a[:, :, 1] - d[:, None, 1] * a[:, :, 0]
    opp = cross * np.roll(cross, -1, axis=1) <= 0
    left = np.minimum(p, q)
    right = np.maximum(p, q)
    overlaps = np.all(left[:, None, :] <= right[None, :, :], axis=2)
    hit = opp & opp.T & overlaps & overlaps.T
    i = np.arange(len(p))
    hit[i, (i+1) % len(p)] = hit[i, (i-1) % len(p)] = hit[i, i] = False
    return not hit.any()


def _refit_edges(poly, points, tol):
    """Intersect supporting lines. Snap an axis only when samples support it."""
    if len(points) < 3 or len(poly) < 3:
        return poly
    direction = np.roll(poly, -1, axis=0) - poly
    lengths = np.linalg.norm(direction, axis=1)
    if np.any(lengths < 1e-6):
        return poly
    direction /= lengths[:, None]
    normals = np.column_stack((-direction[:, 1], direction[:, 0]))
    offsets = np.sum(normals * poly, axis=1)
    for i, p in enumerate(poly):
        delta = points - p
        rel = delta @ direction[i]
        nearby = ((rel >= -tol) & (rel <= lengths[i] + tol)
                  & (np.abs(delta @ normals[i]) <= tol))
        evidence = points[nearby]
        if len(evidence) < 2 or np.ptp(rel[nearby]) < 0.50 * lengths[i]:
            continue
        # A trimmed covariance fit is stable even for irregular triangulations.
        if len(evidence) > 12:
            r = evidence @ normals[i]
            evidence = evidence[np.abs(r - np.median(r)) <= max(0.4 * tol, np.std(r) * 1.6)]
            if len(evidence) < 2:
                continue
        centered = evidence - evidence.mean(0)
        normal = np.linalg.eigh(centered.T @ centered)[1][:, 0]
        if abs(float(normal @ normals[i])) < 0.985:
            continue
        if min(abs(normal)) < 0.014 and lengths[i] > 4 * tol:
            axis = np.eye(2)[np.argmax(abs(normal))]
            if np.std(evidence @ axis) <= max(0.3, 0.22 * tol):
                normal = axis
        normals[i] = normal
        offsets[i] = np.median(evidence @ normal)
    out = poly.copy()
    for i in range(len(poly)):
        mat = normals[[i-1, i]]
        if abs(np.linalg.det(mat)) < 0.15:
            continue
        pt = np.linalg.solve(mat, offsets[[i-1, i]])
        if np.linalg.norm(pt - poly[i]) <= tol * 2.0:
            out[i] = pt
    return out if _simple(out) else poly


def fit_ring(contour, origin, cell, samples, *, outer=True, limit=96):
    ring = contour.reshape(-1, 2) * cell + origin
    if len(ring) < 3:
        return None
    ring32 = ring.astype(np.float32)
    rect = cv2.minAreaRect(ring32)
    area = float(rect[1][0] * rect[1][1])
    if area < 100:
        return None
    # Preserve cut-outs even when their area is small relative to the floor.
    box = cv2.boxPoints(rect).astype(float)
    normals = np.roll(box, 1, axis=0) - box
    normals /= np.maximum(1e-8, np.linalg.norm(normals, axis=1))[:, None]
    normals = normals[:, ::-1] * [1, -1]
    residual = np.abs(ring @ normals.T - np.sum(box * normals, axis=1)).min(axis=1)
    if abs(_area(ring32)) / area >= 0.975 and residual.max() <= 2.1 * cell:
        initial = box
    else:
        epsilon = max(1.3 * cell, 0.0012 * max(rect[1]))
        initial = cv2.approxPolyDP(ring32, epsilon, True).reshape(-1, 2).astype(float)
        while len(initial) > limit and epsilon < 0.008 * max(rect[1]):
            epsilon *= 1.25
            initial = cv2.approxPolyDP(ring32, epsilon, True).reshape(-1, 2).astype(float)
    if not 3 <= len(initial) <= limit:
        return None
    out = _refit_edges(initial, samples, 2.1 * cell)
    if not _simple(out):
        return None
    return _ccw(out, outer)


def _mask(triangles, origin, cell, shape):
    mask = np.zeros(shape, np.uint8)
    # fillPoly interprets multiple overlapping contours as alternating holes.
    # Fill each triangle independently for a union of the projected surfaces.
    for t in np.rint((triangles - origin) / cell).astype(np.int32):
        cv2.fillConvexPoly(mask, t, 1)
    return mask


def _as_points(p):
    return np.round(p, 1).tolist()


def regularize_post_rows(parts):
    """Share a measured section across equally spaced, aligned slender posts.

    Require four fitted convex sections. Preserve every ID and vertical
    extent, and never fill an unobserved gap in a row.
    """
    posts = [p for p in parts if p["role"] == "column" and p["floorSeated"]
             and p.get("profilePlane") == "xy" and not p.get("holesMm")]
    if len(posts) < 4:
        return
    bounds = np.array([p["bboxMm"] for p in posts])
    centers = (bounds[:, :2] + bounds[:, 3:5]) / 2
    sizes = bounds[:, 3:] - bounds[:, :3]
    used = set()
    for axis in (0, 1):
        for i in range(len(posts)):
            if i in used or sizes[i, 2] < 6 * sizes[i, :2].max():
                continue
            cross = 1 - axis
            row = [j for j in range(len(posts)) if j not in used
                   and abs(centers[j, cross] - centers[i, cross]) <= .12 * sizes[i, cross]
                   and np.all(np.abs(sizes[j] - sizes[i]) <= [.22, .22, .05] * sizes[i])]
            if len(row) < 4:
                continue
            row.sort(key=lambda j: centers[j, axis])
            pitch = np.diff(centers[row, axis])
            if np.max(np.abs(pitch - np.median(pitch))) > .14 * np.median(pitch):
                continue
            sections = [np.asarray(posts[j]["profileMm"]) - centers[j] for j in row]
            # Median support in each direction suppresses isolated surface bumps.
            angles = np.arange(32) * (2 * np.pi / 32)
            directions = np.stack((np.cos(angles), np.sin(angles)), axis=1)
            supports = np.stack([(p @ directions.T).max(0) for p in sections])
            median = np.median(supports, axis=0)
            if np.any(median <= 0) or np.max(abs(supports / median - 1)) > .32:
                continue
            section = sections[np.argmin(np.mean(abs(supports - median), axis=1))]
            shape = cv2.approxPolyDP(section.astype(np.float32), .025 * median.mean(), True).reshape(-1, 2)
            if not cv2.isContourConvex(shape) or np.ptp(shape[:,axis]) >= pitch.min():
                continue
            positions = centers[row].copy()
            positions[:, cross] = np.median(positions[:, cross])
            indices = np.arange(len(row))
            positions[:, axis] = np.polyval(np.polyfit(indices, positions[:, axis], 1), indices)
            if np.max(abs(positions - centers[row])) > .12 * pitch.min():
                continue
            for j, pos in zip(row, positions):
                p = posts[j]
                profile = shape + pos
                p["profileMm"] = _as_points(profile)
                p["bboxMm"] = [*_as_points(profile.min(0)), p["zBottomMm"],
                               *_as_points(profile.max(0)), p["zTopMm"]]
            used.update(row)


def _cylinder(outer, support):
    if len(outer) < 12:
        return None
    # Free centre and radius, followed by a residual test on the full rim.
    mat = np.column_stack((2 * outer, np.ones(len(outer))))
    cx, cy, c = np.linalg.lstsq(mat, np.sum(outer ** 2, axis=1), rcond=None)[0]
    radius = math.sqrt(max(0, c + cx * cx + cy * cy))
    err = np.abs(np.linalg.norm(support - [cx, cy], axis=1) - radius)
    if radius < 24 or np.quantile(err, 0.95) > max(1.0, 0.015 * radius):
        return None
    return [round(float(cx), 1), round(float(cy), 1)], round(radius, 1)


def _normal_frames(normal, area):
    """Prefer opposing planes with the most measured area, including rotated walls."""
    z = np.array([0., 0., 1.])
    xy = np.eye(3)[:2]
    yield xy, z
    vertical = np.abs(normal[:, 2]) < 0.2
    if not vertical.any():
        return
    angles = np.arctan2(normal[:, 1], normal[:, 0]) % math.pi
    bins = np.rint(angles[vertical] * 90 / math.pi).astype(int) % 90
    scores = np.bincount(bins, weights=area[vertical], minlength=90)
    for _ in range(2):
        peak = int(scores.argmax())
        if scores[peak] < 0.06 * np.sum(area):
            break
        v = np.array([math.cos(peak * math.pi / 90), math.sin(peak * math.pi / 90), 0.])
        dots = normal @ v
        use = vertical & (abs(dots) > 0.994)
        axis = (normal[use] * (area[use] * np.sign(dots[use]))[:, None]).sum(0)
        axis[2] = 0.
        axis /= max(1e-10, np.linalg.norm(axis))
        u = np.cross(axis, z)
        if u[0] < -1e-8:
            axis, u = -axis, -u
        yield np.stack([u, z]), axis
        scores[(np.arange(peak-6, peak+7) % 90)] = 0


def fit_prism(tri, floor_z=None, *, z_limits=None):
    """Fit a constant-section solid. Distinct contour loops are never filled in.

    Each fitted cap needs independent evidence. A missing base is allowed only
    on a known clipping plane (e.g. where the slab was removed).
    """
    if len(tri) < 4:
        return None
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = np.linalg.norm(cross, axis=1)
    normal = cross / np.maximum(1e-9, area[:, None])
    total = max(1e-6, area.sum())
    for frame, axis in _normal_frames(normal, area):
        horizontal = axis[2] == 1
        d = tri @ axis
        lo, hi = float(d.min()), float(d.max())
        thickness = hi - lo
        if thickness < 15:
            continue
        agreement = np.abs(normal @ axis)
        centroid = d.mean(1)
        tol = min(30, max(2, thickness * 0.06))
        caps = agreement >= 0.94
        low = caps & (centroid <= lo + tol)
        high = caps & (centroid >= hi - tol)
        sides = agreement <= 0.18
        if area[sides | low | high].sum() < 0.94 * total:
            continue
        open_base = horizontal and floor_z is not None
        if not high.any() or (not low.any() and not open_base):
            continue
        # A horizontal roof cannot establish the footprint of an entire pavilion.
        # Require boundaries to run along the proposed extrusion as well.
        projected = tri @ frame.T
        pmin = projected.min(axis=(0, 1))
        pmax = projected.max(axis=(0, 1))
        span = pmax - pmin
        if min(span) < 16:
            continue
        cell = max(0.5, float(max(span)) / 760)
        origin = pmin - 6 * cell
        shape = tuple((np.ceil(span / cell).astype(int) + 14)[::-1])
        cap2 = _mask(projected[high], origin, cell, shape)
        cap1 = _mask(projected[low], origin, cell, shape)
        union = cap2 | cap1
        area_px = int(union.sum())
        if not area_px:
            continue
        if not open_base or cap1.sum() > 0.12 * area_px:
            if (cap1 & cap2).sum() < 0.93 * area_px:
                continue
        # Check that the sides land on cap boundaries instead of the interior,
        # and that the measured lateral area supports a full extrusion.
        edge = cv2.morphologyEx(union, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8))
        distance = cv2.distanceTransform(1-edge, cv2.DIST_L2, 3)
        xy = np.rint((projected.mean(1)-origin) / cell).astype(int)
        bad = sides & (distance[xy[:, 1], xy[:, 0]] > 3.0)
        if area[bad].sum() > 0.035 * area[sides].sum():
            continue
        contours, hierarchy = cv2.findContours(union, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
        if hierarchy is None or not sides.any():
            continue
        outer_idx = [i for i, item in enumerate(hierarchy[0]) if item[3] < 0]
        if len(outer_idx) != 1:
            continue
        samples = np.unique(projected[sides].reshape(-1, 2), axis=0)
        outer = fit_ring(contours[outer_idx[0]], origin, cell, samples)
        if outer is None:
            continue
        holes = []
        valid = True
        for i, item in enumerate(hierarchy[0]):
            if item[3] < 0 or cv2.contourArea(contours[i]) < 5:
                continue
            hole = fit_ring(contours[i], origin, cell, samples, outer=False)
            if hole is None or len(holes) >= 8 or any(
                cv2.pointPolygonTest(outer.astype(np.float32), tuple(p), True) < 2 for p in hole
            ):
                valid = False
                break
            holes.append(hole)
        if not valid:
            continue
        perimeter = sum(cv2.arcLength(p.astype(np.float32), True) for p in [outer] + holes)
        side_ratio = 0.5 * area[sides].sum() / max(1, thickness * perimeter)
        # Vertical profiles often lack only the bottom face after floor clipping.
        if not 0.78 <= side_ratio <= 1.14:
            if horizontal or floor_z is None or not 0.45 <= side_ratio < 0.78:
                continue
        if horizontal:
            if floor_z is not None:
                lo = floor_z
            if z_limits is not None:
                lo, hi = z_limits
            bounds = np.r_[outer.min(0), lo, outer.max(0), hi]
            data = dict(kind='profile', profilePlane='xy', profileMm=_as_points(outer))
            if not holes:
                cylinder = _cylinder(outer, samples)
                if cylinder is not None:
                    center, radius = cylinder
                    data = dict(kind='cylinder', centerMm=center, radiusMm=radius)
                    bounds = np.r_[np.subtract(center, radius), lo, np.add(center, radius), hi]
                elif len(outer) == 4 and abs(_area(outer)) >= np.prod(np.ptp(outer, axis=0)) * 0.99999:
                    data = dict(kind='planar_box', boxMm=_as_points(bounds[[0, 1, 3, 4]]))
        else:
            if floor_z is not None:
                near_floor = outer[:, 1] <= outer[:, 1].min() + max(3, 2*cell)
                outer[near_floor, 1] = floor_z
            if z_limits is not None:
                outer[outer[:, 1] <= outer[:, 1].min() + 2 * cell, 1] = z_limits[0]
                outer[outer[:, 1] >= outer[:, 1].max() - 2 * cell, 1] = z_limits[1]
            if not _simple(outer):
                continue
            origin_u = 0.5 * (outer[:, 0].min() + outer[:, 0].max())
            origin_xy = (frame[0] * origin_u + axis * (lo + hi) / 2)[:2]
            pts = np.vstack([outer @ frame + axis * v for v in (lo, hi)])
            bounds = np.r_[pts.min(0), pts.max(0)]
            for ring in [outer] + holes:
                ring[:, 0] -= origin_u
            yaw = math.degrees(math.atan2(frame[0, 1], frame[0, 0]))
            data = dict(kind='profile', profilePlane='vertical', profileMm=_as_points(outer),
                        originMm=_as_points(origin_xy), thicknessMm=round(thickness, 1), yawDeg=round(yaw, 4))
        if holes:
            data['holesMm'] = [_as_points(hole) for hole in holes]
        data.update(bboxMm=_as_points(bounds), zBottomMm=round(float(bounds[2]), 1),
                    zTopMm=round(float(bounds[5]), 1))
        return data
    return None


def _section_segments(tri, z):
    """Intersect triangles and a horizontal plane, independent of winding."""
    pos = tri[:, :, 2] > z
    crossing = pos != np.roll(pos, -1, axis=1)
    fi, j = np.nonzero(crossing)
    if len(fi) < 6:
        return None
    a = tri[fi, j]
    b = tri[fi, (j+1) % 3]
    t = (z - a[:, 2]) / (b[:, 2] - a[:, 2])
    return (a[:, :2] + t[:, None] * (b[:, :2] - a[:, :2])).reshape(-1, 2, 2)


def _section_mask(segments, shape, origin, cell):
    """Even/odd scan conversion retains nested openings and thin slats."""
    buf = np.zeros(shape, np.uint8)
    a, b = ((segments - origin) / cell).transpose(1, 0, 2)
    bottom = np.ceil(np.minimum(a[:, 1], b[:, 1])).astype(int)
    top = np.ceil(np.maximum(a[:, 1], b[:, 1])).astype(int)
    count = top - bottom
    if count.sum() > 250000:
        return None
    idx = np.repeat(np.arange(len(count)), count)
    y = bottom[idx] + np.arange(len(idx)) - (np.cumsum(count)-count)[idx]
    x = a[idx, 0] + (y-a[idx, 1]) * (b[idx, 0]-a[idx, 0]) / (b[idx, 1]-a[idx, 1])
    np.bitwise_xor.at(buf, (y, np.ceil(x).astype(int)), 1)
    buf = np.bitwise_xor.accumulate(buf, axis=1)
    # Reject open cross-sections rather than creating artificial faces.
    if buf[:, -1].any():
        return None
    return buf


def fit_band(tri, bottom, top, *, max_parts=16):
    """Promote a slab of a noisy mesh only if its interior sections agree.

    Independent sections bound the end-to-end variation. A tapered pedestal,
    changing arch, staircase, relief or freeform canopy stays a mesh.
    """
    if top - bottom < 48:
        return None
    cuts = [_section_segments(tri, bottom+(top-bottom)*f)
            for f in (0.091, 0.23, 0.37, 0.503, 0.64, 0.77, 0.91)]
    if any(cut is None for cut in cuts):
        return None
    samples = np.vstack(cuts).reshape(-1, 2)
    span = np.ptp(samples, axis=0)
    cell = max(0.65, float(max(span))/780)
    origin = samples.min(0) - 8*cell
    shape = tuple((np.ceil(span/cell).astype(int)+18)[::-1])
    masks = [_section_mask(cut, shape, origin, cell) for cut in cuts]
    if any(m is None for m in masks):
        return None
    masks = np.stack(masks)
    stable = (masks.sum(0) >= 4).astype(np.uint8)
    score = np.sum(masks & stable, axis=(1, 2)) / np.maximum(np.sum(masks | stable, axis=(1, 2)), 1)
    slim = max(span) < 550 and (top-bottom) > 4*max(span)
    if np.median(score) < (0.76 if slim else 0.86) or score.min() < (0.61 if slim else 0.70):
        return None
    contours, hierarchy = cv2.findContours(stable, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        return None
    components = []
    verified = np.zeros(shape, np.uint8)
    for i, link in enumerate(hierarchy[0]):
        if link[3] >= 0 or cv2.contourArea(contours[i]) < 5:
            continue
        if len(components) >= max_parts:
            return None
        outer = fit_ring(contours[i], origin, cell, samples)
        if outer is None:
            return None
        holes = []
        child = link[2]
        while child != -1:
            if cv2.contourArea(contours[child]) >= 5:
                hole = fit_ring(contours[child], origin, cell, samples, outer=False)
                if hole is None or len(holes) >= 8 or any(
                    cv2.pointPolygonTest(outer.astype(np.float32), tuple(p), True) < 2 for p in hole
                ):
                    return None
                holes.append(hole)
            child = hierarchy[0][child][0]
        # Reject merging independently supported solids when regularizing.
        candidate = np.zeros(shape, np.uint8)
        for j, poly in enumerate([outer] + holes):
            cv2.fillPoly(candidate, [np.rint((poly-origin)/cell).astype(np.int32)], int(j == 0))
        if (candidate & verified).any() or not candidate.any():
            return None
        verified |= candidate
        bounds = np.r_[outer.min(0), bottom, outer.max(0), top]
        data = dict(kind='profile', profilePlane='xy', profileMm=_as_points(outer))
        if holes:
            data['holesMm'] = [_as_points(h) for h in holes]
        elif len(outer) == 4 and abs(_area(outer)) >= np.prod(np.ptp(outer, axis=0)) * 0.99999:
            data = dict(kind='planar_box', boxMm=_as_points(bounds[[0, 1, 3, 4]]))
        elif len(contours) == 1:
            cylinder = _cylinder(outer, samples)
            if cylinder is not None:
                center, radius = cylinder
                data = dict(kind='cylinder', centerMm=center, radiusMm=radius)
                bounds = np.r_[np.subtract(center, radius), bottom, np.add(center, radius), top]
        data.update(bboxMm=_as_points(bounds), zBottomMm=round(float(bottom), 1),
                    zTopMm=round(float(top), 1))
        components.append(data)
    if (verified & stable).sum() < 0.945 * (verified | stable).sum():
        return None
    return components or None


def fit_canopy(tri, bottom, top, estimated_underside):
    """Split an attached roof only when both cap planes and side sections agree.

    A full-height wall has no downward facing ledge. A wave canopy, stepped
    fascia or curved arch may have thin horizontal bands but no matching pair of
    broad level caps. Leave those solids to the freeform path.
    """
    height = top - bottom
    if height < 1200:
        return None
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = np.linalg.norm(cross, axis=1) * 0.5
    up = cross[:, 2] / np.maximum(1e-8, 2 * area)
    z = tri[:, :, 2].mean(1)
    # The coarse occupancy histogram places a datum at the start of a bin.
    # Refit it to actual face heights, excluding tiny decorative projections.
    tolerance = min(35., 0.008 * height)
    above = z >= estimated_underside - height * 0.04
    under = above & (up < -0.97)
    upper = above & (up > 0.97) & (z >= top - tolerance)
    if not under.any() or not upper.any():
        return None
    weights = area[under]
    levels = z[under]
    order = np.argsort(levels)
    underside = round(float(levels[order[np.searchsorted(np.cumsum(weights[order]), 0.5 * weights.sum())]]))
    if top - underside < 48 or underside - bottom < 800:
        return None
    underside_area = area[under & (abs(z - underside) < tolerance)].sum()
    upper_area = area[upper].sum()
    if (underside_area < 0.50 * upper_area
            or underside_area < 0.78 * area[above & (up < -0.65)].sum()
            or upper_area < 0.78 * area[above & (up > 0.65)].sum()):
        return None
    roof = fit_band(tri, underside, top, max_parts=8)
    if not roof:
        return None
    # Reject sections missing parts of the upper cap, including large holes.
    net_area = 0.0
    for part in roof:
        if part['kind'] == 'profile':
            net_area += _area(part['profileMm']) + sum(_area(h) for h in part.get('holesMm', []))
        elif part['kind'] == 'planar_box':
            x0, y0, x1, y1 = part['boxMm']
            net_area += (x1-x0)*(y1-y0)
        else:
            net_area += math.pi * part['radiusMm']**2
    if not 0.87 * upper_area <= net_area <= 1.13 * upper_area:
        return None
    return underside, roof


def _radial_samples(segments, center, directions):
    """Intersect radial rays with both skins of a thin curved fascia."""
    a = segments[:, 0] - center
    vec = segments[:, 1] - segments[:, 0]
    cross = directions[:, 0:1] * vec[:, 1] - directions[:, 1:2] * vec[:, 0]
    with np.errstate(divide='ignore', invalid='ignore'):
        r = (a[:, 0] * vec[:, 1] - a[:, 1] * vec[:, 0]) / cross
        u = (a[:, 0]*directions[:, 1:2] - a[:, 1]*directions[:, 0:1]) / cross
    r[~((r > 0) & (u >= 0) & (u < 1))] = np.inf
    pair = np.partition(r, 1, axis=1)[:, :2]
    pair.sort(axis=1)
    pair[~np.isfinite(pair)] = np.nan
    return pair


def fit_fascia(tri):
    """Reconstruct thin, near-elliptical suspended signs, including open arcs.

    A continuous sweep needs evidence for both radii. When different levels
    have different sweep angles, fit the two measured arcs separately.
    """
    points = tri.reshape(-1, 3)
    lo, hi = points.min(0), points.max(0)
    size = hi - lo
    if min(size[:2]) < 0.65 * max(size[:2]) or size[2] >= 0.8 * min(size[:2]):
        return None
    center = (lo[:2] + hi[:2]) * 0.5
    scale = np.mean(size[:2]) / 2
    if np.quantile(np.linalg.norm(points[:, :2] - center, axis=1), 0.1) < 0.64 * scale:
        return None
    t = np.arange(144) * (math.pi/72)
    directions = np.column_stack([np.cos(t), np.sin(t)])
    cuts = [_section_segments(tri, lo[2] + size[2]*(j+0.5)/12) for j in range(12)]
    if any(cut is None or len(cut) > 5000 for cut in cuts):
        return None
    rays = np.stack([_radial_samples(cut, center, directions) for cut in cuts])
    thickness = rays[:, :, 1] - rays[:, :, 0]
    supported = (thickness >= 8) & (thickness <= 0.18*scale)
    if np.median(supported.mean(1)) < 0.56 or supported.any(axis=0).mean() < 0.86:
        return None
    # Largest measured change in sweep extent, with at least two observations
    # on each side. Avoid splitting constant full rings on minor fluctuations.
    scores = [np.mean(abs(supported[:j].mean(0)-supported[j:].mean(0))) for j in range(2, 11)]
    breaks = [0, int(np.argmax(scores))+2, 12] if max(scores) > 0.20 else [0, 12]
    out = []
    for i, j in zip(breaks, breaks[1:]):
        valid = supported[i:j]
        rows, cols = np.nonzero(valid)
        if not len(rows):
            return None
        widths = thickness[i:j][valid]
        r = rays[i:j][valid].mean(1)
        sample = center + r[:, None] * directions[cols]
        c, diameters, angle = cv2.fitEllipse(sample.astype(np.float32))
        a, b = np.array(diameters) / 2
        theta = math.radians(angle)
        rotation = np.array([[math.cos(theta), math.sin(theta)], [-math.sin(theta), math.cos(theta)]])
        if not (0.63*scale <= a <= b <= 1.28*scale) or np.linalg.norm(center-c) > 0.20*scale:
            return None
        normalized = (sample-c) @ rotation.T / [a, b]
        if np.quantile(np.abs(np.linalg.norm(normalized, axis=1)-1), 0.90) > 0.09:
            return None
        # Find long unsupported runs on a circular domain. A large missing arc
        # must remain open even when the outer footprint looks circular.
        seen = valid.mean(0) >= 0.45
        if seen.mean() < 0.48:
            return None
        start = int(np.argmax(seen))
        empty = np.r_[False, ~np.roll(seen, -start), False]
        gaps = np.diff(empty.astype(np.int8))
        runs = [(l, h) for l, h in zip(np.flatnonzero(gaps == 1), np.flatnonzero(gaps == -1)) if h-l > 6]
        if len(runs) > 1:
            return None
        if runs:
            l, h = runs[0]
            endpoints = center + scale*directions[[(h+start) % 144, (l+start) % 144]]
            xy = (endpoints-c) @ rotation.T / [a, b]
            u, v = np.arctan2(xy[:, 1], xy[:, 0])
            phi = np.linspace(u, u+(v-u) % (2*math.pi), 48)
        else:
            phi = np.arange(80)*(math.pi/40)
        w = np.median(widths) * 0.5
        curve = np.column_stack((np.cos(phi), np.sin(phi)))
        outer = c + curve * [a+w, b+w] @ rotation
        inner = c + curve[::-1] * [a-w, b-w] @ rotation
        if runs:
            outer = np.vstack([outer, inner])
        if not _simple(outer):
            return None
        zb, zt = np.round(lo[2] + size[2] * np.array([i, j])/12, 1)
        shape = dict(kind='profile', profilePlane='xy', profileMm=_as_points(outer),
                     zBottomMm=float(zb), zTopMm=float(zt),
                     bboxMm=_as_points(np.r_[outer.min(0), zb, outer.max(0), zt]))
        if not runs:
            shape['holesMm'] = [_as_points(inner)]
        out.append(shape)
    return out
