"""Finish hybrid assets in the same millimetre frame as the Sculta compiler."""
import math
import base64
import io
import cv2
import numpy as np
import trimesh


def decode(data):
    mesh = trimesh.load_scene(io.BytesIO(base64.b64decode(data)), file_type='glb').to_geometry()
    mesh.vertices = mesh.vertices[:, [0, 2, 1]] * [1000, -1000, 1000]
    return mesh


def encode(body):
    mesh = trimesh.Trimesh(body.vertices[:, [0, 2, 1]] * [.001, .001, -.001],
                           body.faces, process=False)
    return base64.b64encode(mesh.export(file_type='glb')).decode()


def clipped(mesh, bottom, top):
    """Cap both cuts before finding islands. Never bridge separate posts via the plinth."""
    from vtkmodules.vtkCommonCore import vtkPoints
    from vtkmodules.vtkCommonDataModel import vtkPlane, vtkPlaneCollection, vtkPolyData, vtkCellArray
    from vtkmodules.vtkFiltersGeneral import vtkClipClosedSurface
    from vtkmodules.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy
    points, cells = vtkPoints(), vtkCellArray()
    points.SetData(numpy_to_vtk(np.asarray(mesh.vertices), deep=True))
    cells.SetData(3, numpy_to_vtkIdTypeArray(mesh.faces.ravel().astype(np.int64), deep=True))
    poly = vtkPolyData()
    poly.SetPoints(points)
    poly.SetPolys(cells)
    planes = vtkPlaneCollection()
    for z, sign in [(bottom, 1), (top, -1)]:
        if z is None:
            continue
        plane = vtkPlane()
        plane.SetOrigin(0, 0, z)
        plane.SetNormal(0, 0, sign)
        planes.AddItem(plane)
    clip = vtkClipClosedSurface()
    clip.SetInputData(poly)
    clip.SetClippingPlanes(planes)
    clip.GenerateFacesOn()
    clip.Update()
    result = clip.GetOutput()
    if not result.GetNumberOfPoints():
        return None
    faces = vtk_to_numpy(result.GetPolys().GetConnectivityArray()).copy()
    if len(faces) != 3 * result.GetNumberOfPolys():
        return None
    body = trimesh.Trimesh(vtk_to_numpy(result.GetPoints().GetData()).copy(),
                           faces.reshape(-1, 3), process=False)
    body.remove_unreferenced_vertices()
    return body if body.is_volume else None


def split_body(part, mesh, floor):
    bottom = part.get('bisectMinZ') or (floor if part.get('floorSeated') else None)
    top = part.get('bisectMaxZ')
    # Leave stock for Sculta to cut at the exact millimetre datum. A float32
    # glTF round trip can otherwise introduce a gap even on a planar cut.
    body = clipped(mesh, bottom-1 if bottom else None, top+1 if top else None) if bottom or top else mesh
    if body is None:
        return []
    chunks = sorted(body.split(only_watertight=False, repair=False), key=lambda m: -m.volume)
    if len(chunks) < 2:
        return []
    # A scan often contains isolated floating specks. Budget the total volume
    # removed and retain thin but long members regardless of their volume.
    # Closed, inward-wound bubbles are interior cavities, not freestanding
    # objects. Fill only small internal voids away from the cut surface.
    kept = []
    for m in chunks:
        if m.volume < 0 and m.is_watertight and m.is_winding_consistent:
            if (np.all(m.bounds[0] > body.bounds[0]) and np.all(m.bounds[1] < body.bounds[1])
                    and -m.volume < .005 * body.volume):
                continue
        if (m.extents.max() > 360 and m.extents.min() > 25) or m.volume > body.volume * .001:
            kept.append(m)
    if (not kept or not all(m.is_volume for m in kept)
            or sum(abs(m.volume) for m in chunks if m not in kept) > .005 * body.volume):
        return []
    return kept

def height_map(mesh, origin, step, shape, upper):
    from hybrid_fit import _zbuffer
    xy = np.ascontiguousarray((mesh.vertices[:, :2]-origin)/step)
    # Parallel rays: encode height as inverse depth so interpolation stays affine.
    sign = 1 if upper else -1
    inv, ids = _zbuffer(xy, 1. / (30000 + sign * mesh.vertices[:, 2]),
                        np.asarray(mesh.faces, np.int32), *shape)
    return np.where(ids >= 0, sign * (inv-30000), np.nan)


def counter(part, mesh, floor, height):
    if (part['role'] not in ('wall_panel', 'counter', 'kiosk') or not part.get('floorSeated')
            or part.get('planarity', 0) < .78 or min(mesh.extents[:2]) < 550
            or mesh.bounds[1, 2] > min(2150, height*.49)):
        return []
    origin = mesh.bounds[0, :2]-40
    step = max(12, max(mesh.extents[:2])/300)
    shape = tuple((np.ceil((mesh.extents[:2]+80)/step).astype(int)+1)[::-1])
    heights = height_map(mesh, origin, step, shape, True)
    top = round(np.nanpercentile(heights, 85))
    mask = (heights >= top*.85).astype('uint8')
    if mask.sum() < .78 * (heights > floor+200).sum():
        return []
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return []
    path = cv2.approxPolyDP(max(contours, key=cv2.contourArea), .035*min(shape), True)[:, 0]
    if not 4 <= len(path) <= 12:
        return []
    # Snap runs to their common median without forcing an L-shaped desk into a box.
    for axis in [0, 1]:
        for i in range(len(path)):
            if abs(path[i, axis]-path[i-1, axis]) < .07*min(shape):
                path[i, axis] = path[i-1, axis] = round((path[i, axis]+path[i-1, axis])*.5)
    test = cv2.fillPoly(np.zeros_like(mask), [path], 1)
    if (test & mask).sum() < .88 * (test | mask).sum():
        return []
    path = np.rint(origin + path*step)
    a, b = path.min(0), path.max(0)
    return [dict(id=part['id']+suffix, kind='profile', role='counter', group='booth/joinery',
                 profilePlane='xy', profileMm=path.tolist(), zBottomMm=z, zTopMm=t,
                 floorSeated=False, bboxMm=[*a, z, *b, t])
            for suffix, z, t in [('', floor, top-52), ('_top', top-52, top)]]


def organic(mesh, camera, alpha):
    """Relax fine ripples. Pull only the exposed outer rim toward nearby foreground."""
    from hybrid_photo import project
    from scipy.sparse import csr_matrix
    from scipy.spatial import cKDTree
    from hybrid_fit import _boundary
    v = mesh.vertices.copy()
    xy = project(v, camera) * (np.array(alpha.shape[::-1])-1)
    mask = np.zeros(alpha.shape, np.uint8)
    cv2.fillPoly(mask, list(np.rint(xy)[mesh.faces].astype(np.int32)), 1)
    outline = max(cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0],
                  key=cv2.contourArea)[:, 0]
    target = np.column_stack(np.where(_boundary(alpha > 160)))[:, ::-1]
    if not len(target):
        return mesh
    dist, idx = cKDTree(target).query(xy)
    rim = (cKDTree(outline).query(xy)[0] < 2.5) & (dist < .04*max(alpha.shape))
    rim &= v[:, 2] > mesh.bounds[0, 2]+.32*mesh.extents[2]
    d = camera['d_cam']-((v[:, [0, 2, 1]]*[.001, .001, -.001]-camera['center']) @ np.array(camera['R'])[2])
    scale = np.array([camera['rx1']-camera['rx0'], camera['ry0']-camera['ry1']])/(np.array(alpha.shape[::-1])-1)
    shift = (target[idx]-xy)*scale*d[:, None]*1000 @ np.asarray(camera['R'])[:2]
    shift = shift[:, [0, 2, 1]]*[1, -1, 1]
    shift *= np.minimum(1, 135/np.maximum(1, np.linalg.norm(shift, axis=1)))[:, None]
    # Diffuse the constraint along the mesh, never across an air gap.
    x, y = mesh.edges.T
    weights = 1/np.maximum(5, np.linalg.norm(v[x]-v[y],axis=1))
    mat = csr_matrix((weights/np.bincount(x, weights, minlength=len(v))[x], (x, y)), shape=(len(v), len(v)))
    move = np.zeros_like(v)
    for _ in range(24):
        move = mat @ move
        move[rim] = move[rim]*.67+shift[rim]*.33
    smooth = v.copy()
    for _ in range(3):
        smooth += .55*(mat @ smooth-smooth)
    delta = smooth-v
    delta *= np.minimum(1, 65/np.maximum(1, np.linalg.norm(delta, axis=1)))[:, None]
    out = mesh.copy()
    out.vertices = v + .85*move + delta
    if (not out.is_volume or abs(out.volume/mesh.volume-1) > .05
            or np.mean(np.einsum('ij,ij->i', mesh.face_normals, out.face_normals) < 0) > .002):
        return mesh
    return out


def supports(parts, meshes, slab, items):
    """Propose clear vertical bearings. The compiler decides using actual contact paths."""
    floor = slab['heightMm']
    deck = np.asarray(slab['polygonMm'])
    step = max(15, np.ptp(deck, axis=0).max()/600)
    origin = deck.min(0)-step
    shape = tuple((np.ceil(np.ptp(deck, axis=0)/step).astype(int)+3)[::-1])
    def grid(p):
        return np.rint((np.asarray(p)-origin)/step).astype(np.int32)
    free = cv2.fillPoly(np.zeros(shape, np.uint8), [grid(deck)], 1)
    for item in items:
        cv2.circle(free, tuple(grid([item['xMm'], item['yMm']])), int(600/step), 0, -1)
    def surface(part, upper=False):
        if part['kind'] == 'sculpted_mesh':
            m = meshes[part['assetName']]
            if part.get('bisectMaxZ'):
                m = m.submesh([m.triangles_center[:, 2] < part['bisectMaxZ']], append=True)
            if part.get('floorSeated'):
                m = m.submesh([m.triangles_center[:, 2] > floor+15], append=True)
            return height_map(m, origin, step, shape, upper)
        a, b, _, x, y, _ = part['bboxMm']
        poly = part['profileMm'] if part.get('profilePlane') == 'xy' else [[a,b],[x,b],[x,y],[a,y]]
        mask = cv2.fillPoly(np.zeros(shape, np.uint8), [grid(poly)], 1)
        for hole in part.get('holesMm', []):
            cv2.fillPoly(mask, [grid(hole)], 0)
        return np.where(mask, round(part['zTopMm' if upper else 'zBottomMm']), np.nan)
    layers = []
    ceiling = np.full(shape, float(floor))
    owner = np.full(shape, -1)
    for p in sorted(parts, key=lambda x:x['zBottomMm']):
        if 'bboxMm' not in p:
            continue
        elevated = (not p.get('floorSeated') and p['zBottomMm'] > floor+180 and
                    not p.get('sharedAsset') and not p.get('bisectMinZ') and
                    p['role'] in ('wall_panel', 'counter', 'column', 'kiosk', 'overhead_canopy'))
        layer = surface(p)
        if elevated:
            available = np.isfinite(layer) & (free > 0)
            under = np.where(ceiling < layer, ceiling, floor)
            available &= layer > under+25
            distance = cv2.distanceTransform(available.astype('uint8'), cv2.DIST_L2, 5)*step
            lo = np.nan_to_num(layer, nan=30000)
            high = cv2.dilate(lo, np.ones((3,3), np.uint8))
            low = cv2.erode(lo, np.ones((3,3), np.uint8))
            # Prefer a broad, nearly horizontal landing close to the lower edge.
            valid = (distance >= 45) & (high-low < 250)

            if valid.any():
                cost = np.where(valid, low-under+3*(high-low)-np.minimum(distance, 260), np.inf)
                y, x = np.unravel_index(cost.argmin(), shape)
                point = np.rint(origin + np.array([x,y])*step).astype(int)
                top = float(layer[y,x])
                if p['kind'] == 'sculpted_mesh':
                    top = bearing_limit(meshes[p['assetName']], point, False)
                bottom = float(under[y,x])
                if bottom > floor:
                    base = layers[owner[y,x]]
                    if base['kind'] == 'sculpted_mesh':
                        bottom = bearing_limit(meshes[base['assetName']], point, True)
                if top is not None and bottom is not None and top > bottom+20:
                    p['bearingMm'] = [*point.tolist(), top, bottom]
                    cv2.circle(free, (int(x), int(y)), int(180/step), 0, -1)
        upper = surface(p, True)
        above = upper > ceiling
        owner[above] = len(layers)
        ceiling[above] = upper[above]
        layers.append(p)


def finish(parts, assets, slab, items, camera, alpha, height, rgb=None):
    if not assets:
        if items and all(p['kind'] != 'sculpted_mesh' for p in parts):
            place_items(parts, {}, slab, items)
        return parts, assets
    floor = slab['heightMm']
    meshes = {name: decode(data) for name, data in assets.items()}
    output = []
    data = assets.copy()
    for p in parts:
        if p['kind'] != 'sculpted_mesh':
            output.append(p.copy())
            continue
        name = p['assetName']
        m = meshes[name]
        # An open sheet thinner than a few voxels disappears during remeshing.
        # Preserve measured panel thickness, including the slender louvres.
        if not p.get('preserveMesh') and p.get('bboxMm'):
            x, y, z, u, v, t = p['bboxMm']
            if 1 <= min(u-x, v-y) <= 3*p.get('voxelSizeMm', 8) and t-z > 30:
                if p.get('floorSeated') or z-floor < 60:
                    z = floor
                output.append(dict(id=p['id'], role=p['role'], group=p['group'],
                                   kind='planar_box', boxMm=[x,y,u,v], bboxMm=[x,y,z,u,v,t],
                                   floorSeated=False, zBottomMm=z, zTopMm=t))
                continue
        if (p.get('sharedAsset') and p.get('planarity', 1) < .58 and
                camera and camera.get('d_cam') and data[name] == assets[name]):
            smooth = organic(m, camera, alpha)
            if rgb is not None:
                smooth = relief(smooth, camera, rgb, alpha)
            if smooth is not m:
                meshes[name] = m = smooth
                data[name] = encode(m)
        # A sparse, torn side below a recovered counter otherwise remeshes
        # into a row of isolated flakes. Fit it only against an adjacent end.
        if (p['role'] == 'column' and not p.get('preserveMesh') and p.get('floorSeated')
                and p.get('faceCount', 1000) < 200 and p.get('bboxMm')):
            x,y,z,u,v,t = p['bboxMm']
            panel = next((q for q in parts if q['role']=='counter' and q.get('profilePlane')=='xy'
                          and abs(q['zTopMm']-t)<100 and q['zBottomMm']>floor+500
                          and abs(q['bboxMm'][0]-u)<40 and min(q['bboxMm'][4],v)-max(q['bboxMm'][1],y)>150), None)
            if panel and min(u-x, v-y)>150:
                u = panel['bboxMm'][0]
                t = panel['zTopMm']
                output.append(dict(id=p['id'], role='counter', group='booth/joinery',
                                   kind='planar_box', boxMm=[x,y,u,v], bboxMm=[x,y,floor,u,v,t],
                                   floorSeated=False, zBottomMm=floor,zTopMm=t))
                continue
        desk = counter(p, m, floor, height)
        if desk and len(output)+len(parts) < 63:
            output.extend(desk)
            continue
        chunks = split_body(p, m, floor) if m.is_volume else []
        if not chunks or len(data)+len(chunks) > 16 or len(output)+len(parts)+len(chunks) > 64:
            output.append(p.copy())
            continue
        for i, body in enumerate(chunks):
            uid = p['id'] + (f'_island_{i}' if i else '')
            file = uid+'_solid.glb'
            data[file] = encode(body)
            meshes[file] = body
            a, b = body.bounds
            out = {k:v for k,v in p.items() if k not in ('sharedAsset','bisectMinZ','bisectMaxZ')}
            out.update(id=uid, assetName=file, bboxMm=body.bounds.flatten().tolist(),
                       zBottomMm=float(a[2]), zTopMm=float(b[2]), floorSeated=False,
                       preserveMesh=True, faceCount=len(body.faces))
            lo = p.get('bisectMinZ') or (floor if p.get('floorSeated') else None)
            hi = p.get('bisectMaxZ')
            if lo and a[2] < lo < b[2]:
                out['bisectMinZ'] = lo
                out['bboxMm'][2] = out['zBottomMm'] = lo
            if hi and a[2] < hi < b[2]:
                out['bisectMaxZ'] = hi
                out['bboxMm'][5] = out['zTopMm'] = hi
            output.append(out)
    if any(not p.get('floorSeated') and p['zBottomMm'] > floor+180 for p in output):
        supports(output, meshes, slab, items)
    if items:
        place_items(output, meshes, slab, items)
    return output, {p['assetName']:data[p['assetName']] for p in output if 'assetName' in p}


def bearing_limit(mesh, point, upper, radius=37):
    """Exact extremum over a square contact face, including triangle-edge crossings."""
    tri = mesh.triangles
    low, high = point-radius, point+radius
    hit = np.all((tri[:, :, :2].max(1) >= low) & (tri[:, :, :2].min(1) <= high), axis=1)
    heights = []
    for face in tri[hit]:
        polygon = list(face)
        for axis in (0, 1):
            for edge, sign in ((low[axis], 1), (high[axis], -1)):
                if not polygon:
                    break
                src, polygon = polygon, []
                for a, b in zip(src[-1:]+src[:-1], src):
                    inside = (b[axis]-edge)*sign >= 0
                    if inside != ((a[axis]-edge)*sign >= 0):
                        polygon.append(a+(b-a)*((edge-a[axis])/(b[axis]-a[axis])))
                    if inside:
                        polygon.append(b)
        heights.extend(p[2] for p in polygon)
    if heights:
        return float(max(heights) if upper else min(heights))


def relief(mesh, camera, rgb, alpha):
    """Recover repeated luminous reveals only on a visible curved interior."""
    from hybrid_photo import project
    from hybrid_fit import _zbuffer
    h, w = alpha.shape
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    bright = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT,
                              cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (35, 35)))
    lines = ((bright > 18) & (gray > 228) & (alpha > 160)).astype('uint8')
    count, ids, stats, _ = cv2.connectedComponentsWithStats(lines)
    paths = [i for i in range(1, count) if stats[i, 2] > .14*w and stats[i, 3] > .18*h
             and stats[i, 4] < .25*stats[i, 2]*stats[i, 3]]
    if len(paths) < 2:
        return mesh
    distance = cv2.distanceTransform((~np.isin(ids, paths)).astype(np.uint8), cv2.DIST_L2, 5)
    v = np.asarray(mesh.vertices)
    xy = project(v, camera)*[w-1, h-1]
    rot = np.asarray(camera['R'])
    depth = camera['d_cam']-((v[:, [0, 2, 1]]*[.001, .001, -.001]-camera['center']) @ rot[2])
    inv, _ = _zbuffer(xy, depth, mesh.faces, h, w)
    x, y = np.clip(np.rint(xy), 0, [w-1, h-1]).astype(int).T
    visible = np.abs(inv[y,x]*depth-1) < .008
    influence = np.exp(-.5*(distance[y,x]/max(2, .004*w))**2)
    normal = rot[2, [0,2,1]]*[1,-1,1]
    front = np.clip((mesh.vertex_normals @ normal-.18)*3, 0, 1)
    out = mesh.copy()
    out.vertices = v + (visible*influence*front*78)[:, None]*normal
    return out if out.is_volume and abs(out.volume/mesh.volume-1)<.03 else mesh


# Half extents in the Pascal model's local axes, before scaling.
CATALOG = {
    'hotel-dining-chair-shell': (235, 278, 795),
    'lounge-armchair-boucle': (502, 417, 842),
    'meeting-table-round': (632, 632, 762),
    'meeting-table-rect-2m': (1000, 500, 770),
    'tv-display-65': (725, 112, 874),
    'lounge-sofa-3seat-ecru': (1107, 434, 1005),
    'tv-display-stand': (620, 103, 740),
    'hotel-bar-stool-charcoal': (274, 279, 1012),
    'coffee-table-round-glass': (457, 457, 470),
    'coffee-table-walnut': (550, 250, 400),
    'statement-planter-black': (155, 155, 432),
    'statement-plant-tropical': (570, 627, 1650),
}


def vertical_intervals(path, low, high):
    """Project a vertical panel onto its horizontal axis within the item's height.

    Between consecutive vertex heights the sides are linear. Pair crossings at
    each strip midpoint and use the extrema of both ends of each side.
    """
    heights = sorted({low,high,*[z for _,z in path if low<z<high]})
    intervals = []
    for a,b in zip(heights,heights[1:]):
        mid = (a+b)*.5
        crossings = []
        for (x,z),(u,v) in zip(path,np.roll(path,1,axis=0)):
            if min(z,v) < mid < max(z,v):
                slope = (u-x)/(v-z)
                crossings.append((x+slope*(mid-z),x+slope*(a-z),x+slope*(b-z)))
        crossings.sort()
        for left,right in zip(crossings[::2],crossings[1::2]):
            intervals.append((min(left),max(right)))
    merged = []
    for a,b in sorted(intervals):
        if merged and a<=merged[-1][1]:
            merged[-1] = (merged[-1][0],max(merged[-1][1],b))
        else:
            merged.append((a,b))
    return merged


def place_items(parts, meshes, slab, items):
    """Search nearby clear positions using oriented catalog envelopes."""
    reserved = []
    placed = []
    floor = slab['heightMm']
    deck = np.asarray(slab['polygonMm'], np.float32)
    for item in items:
        if item['slug'] not in CATALOG:
            placed.append(item)
            continue
        w, d, h = np.array(CATALOG[item['slug']])*item['scale']
        z = item['zMm']
        yaw = np.radians(item['yawDeg'])
        rot = np.array([[np.cos(yaw), -np.sin(yaw)], [np.sin(yaw), np.cos(yaw)]])
        center = np.array([item['xMm'], item['yMm']])
        corners = np.array([[-w,-d],[w,-d],[w,d],[-w,d]]) @ rot.T
        obstacles = []
        for p in parts:
            if 'bboxMm' not in p:
                continue
            a, b = np.reshape(p['bboxMm'], (2, 3))
            if b[2] < z or a[2] > z+h:
                continue
            if p['kind'] == 'sculpted_mesh':
                tri = meshes[p['assetName']].triangles
                region = np.array([w+d+650, w+d+650])
                mask = ((tri[:,:,2].min(1) < z+h+5) & (tri[:,:,2].max(1) > z+2)
                        & np.all(tri[:,:,:2].min(1) < center+region, axis=1)
                        & np.all(tri[:,:,:2].max(1) > center-region, axis=1))
                tri = tri[mask,:,:2]
                if len(tri):
                    obstacles.append(tri)
            elif p.get('profilePlane') == 'vertical':
                path = np.asarray(p['profileMm'])
                for section in vertical_intervals(path,z,z+h):
                    t = np.radians(p.get('yawDeg',0))
                    r = np.array([[np.cos(t),np.sin(t)],[-np.sin(t),np.cos(t)]])
                    half = p['thicknessMm']/2
                    # Bound diagonal panels in short runs so their axis-aligned
                    # envelopes do not close the aisle next to a deep extrusion.
                    offsets = np.linspace(-half,half,1+math.ceil(2*half/160))
                    for lo,hi in zip(offsets,offsets[1:]):
                        side = np.array([[min(section),lo],[min(section),hi],
                                         [max(section),hi],[max(section),lo]]) @ r + p['originMm']
                        obstacles.append(side[[[0,1,2],[2,3,0]]])
            elif p.get('profilePlane') == 'xy':
                poly = np.asarray(p['profileMm'])
                obstacles.append(np.stack([np.tile(poly.mean(0), (len(poly),1)), poly,
                                           np.roll(poly, 1, axis=0)], axis=1))
            else:
                poly = np.array([a[:2], [a[0], b[1]], b[:2], [b[0], a[1]]])
                obstacles.append(poly[[[0,1,2],[2,3,0]]])
            if 'bearingMm' in p:
                x, y, top, bottom = p['bearingMm']
                if top > z and bottom < z+h:
                    obstacles.append(np.array([[[x-37,y-37],[x+37,y+37],[x+37,y-37]]]))
        if obstacles:
            local = (np.concatenate(obstacles)-center) @ rot
            lo = local.min(1)-[w+5, d+5]
            hi = local.max(1)+[w+5, d+5]
        candidates = [np.zeros(2)]
        for radius in [50, 100, 175, 260, 375, 500]:
            if z > floor+50:
                candidates.extend([rot[:, 1]*radius, -rot[:, 1]*radius])
                if radius >= 175:
                    break
            else:
                for angle in np.arange(12)*np.pi/6:
                    candidates.append(radius*np.array([np.cos(angle), np.sin(angle)]))
        for offset in candidates:
            delta = offset @ rot
            if obstacles and np.any((lo[:,0]<delta[0]) & (hi[:,0]>delta[0]) &
                                    (lo[:,1]<delta[1]) & (hi[:,1]>delta[1])):
                continue
            pos = center+offset
            footprint = (pos+corners).astype(np.float32)
            if z < floor+50 and any(cv2.pointPolygonTest(deck, tuple(pt), False)<0 for pt in footprint):
                continue
            if any(top > z and bottom < z+h and cv2.intersectConvexConvex(footprint, poly)[0] > 1
                   for bottom, top, poly in reserved):
                continue
            reserved.append((z, z+h, footprint))
            placed.append(dict(item, xMm=float(pos[0]), yMm=float(pos[1])))
            break
    items[:] = placed
