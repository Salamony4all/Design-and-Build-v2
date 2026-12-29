"""Photo-guided finishing of the measured Sculta scene, in millimetres.

The camera is fixed. Sampling the whole assembly prevents a hidden edge from
attracting the visible surface or a deck from being mistaken for a roof.
"""
import cv2
import numpy as np
import trimesh
from scipy.spatial import cKDTree
from scipy.ndimage import gaussian_filter, map_coordinates

from hybrid_fit import _prepare, _render, _compare, _reference, _structural_edges, _boundary
from hybrid_photo import project


def prism(path, start, end):
    """Triangulate concave profiles for visibility tests without external CAD libraries."""
    from vtkmodules.vtkCommonDataModel import vtkPolygon
    from vtkmodules.vtkCommonCore import vtkIdList
    path = np.asarray(path, float)
    n = len(path)
    polygon = vtkPolygon()
    for i,(x,y) in enumerate(path):
        polygon.GetPoints().InsertNextPoint(x,y,0)
        polygon.GetPointIds().InsertNextId(i)
    ids = vtkIdList()
    if not polygon.TriangulateLocalIds(0,ids):
        return None
    cap = np.array([ids.GetId(i) for i in range(ids.GetNumberOfIds())]).reshape(-1,3)
    i = np.arange(n)
    j = (i+1)%n
    f = np.vstack([cap[:,::-1],cap+n,np.c_[i,j,i+n],np.c_[i+n,j,j+n]])
    v = np.c_[np.vstack([path,path]),np.repeat([start,end],n)]
    return trimesh.Trimesh(v,f,process=False)


def proxy(p, floor):
    a,b = np.asarray(p['bboxMm']).reshape(2,3)
    z = floor if p.get('floorSeated') else p['zBottomMm']
    if p['kind']=='profile':
        if p.get('profilePlane')=='vertical':
            r = p['thicknessMm']/2
            m = prism(p['profileMm'],-r,r)
            if m is not None:
                t = np.radians(p.get('yawDeg',0))
                m.vertices = m.vertices @ np.array([[np.cos(t),np.sin(t),0],[0,0,1],
                                                    [np.sin(t),-np.cos(t),0]])
                m.apply_translation([*p['originMm'],0])
            return m
        if p.get('holesMm'):
            return None
        return prism(p['profileMm'],z,p['zTopMm'])
    if np.min(b-a)<=0:
        return None
    return trimesh.creation.box(b-a).apply_translation((a+b)/2)


def scene(parts, meshes, slab):
    """Return the visible stock and a map to vertices in each source asset."""
    vs, fs, labels = [], [], []
    size = 0
    floor = slab['heightMm']
    def append(m, name=None, faces=None):
        nonlocal size
        if m is None:
            return
        vs.append(np.asarray(m.vertices))
        fs.append((m.faces if faces is None else faces)+size)
        labels.append((name,slice(size,size+len(m.vertices))))
        size += len(m.vertices)

    append(prism(slab['polygonMm'],0,floor))
    for p in parts:
        if p['kind']!='sculpted_mesh':
            if 'bboxMm' in p:
                append(proxy(p,floor))
            continue
        name = p['assetName']
        m = meshes[name]
        z = m.triangles_center[:,2]
        a = p.get('bisectMinZ',floor if p.get('floorSeated') else -np.inf)
        b = p.get('bisectMaxZ',np.inf)
        append(m,name,m.faces[(z>=a)&(z<=b)])
    return np.vstack(vs), np.vstack(fs), labels


def geometry(v,f):
    return _prepare(v[:,[0,2,1]]*[.001,.001,-.001], f)


def photo_field(v, f, camera, ref):
    """Solve a smooth field of image-plane displacements from visible edges."""
    target, lines, _, _, _ = ref
    h,w = target.shape
    mask, edges = _render(geometry(v,f),camera,(h,w))
    contour = _boundary(mask)
    delta = np.zeros((h,w,3),np.float32)
    span = max(h,w)
    for current, desired, strength, limit in (
            (edges & ~contour, lines, .22, .018*span),
            (contour, _boundary(target), 1., .065*span)):
        xy = np.argwhere(current)
        dst = np.argwhere(desired)
        if not len(xy) or not len(dst):
            continue
        dist, ids = cKDTree(dst).query(xy)
        # Ignore long jumps, especially across an opening or past cropped edges.
        weight = strength*np.clip(2-dist/limit,0,1)
        offset = (dst[ids]-xy)*weight[:,None]
        delta[tuple(xy.T)] = np.c_[offset,weight]
    field = gaussian_filter(delta,(span*.017,span*.017,0))
    motion = field[:,:,:2]/(field[:,:,2:]+.0015)
    # Anchor geometry around measured openings to avoid closing gaps in thin frames.
    if ref[4]:
        dist = cv2.distanceTransform((~ref[3]).astype('uint8'), cv2.DIST_L2, 5)
        motion *= np.clip((dist/span-.018)/.04,0,1)[:,:,None]
    return motion


def lift(vertices, field, camera, floor, ceiling):
    """Lift the 2D fit to metric space at each vertex's original depth."""
    shape = np.array(field.shape[:2])
    uv = project(vertices,camera)[:,::-1]*(shape-1)
    dy,dx = [map_coordinates(field[:,:,axis],uv.T,order=1) for axis in range(2)]
    rot = np.asarray(camera['R'])
    depth = camera['d_cam']-(vertices[:,[0,2,1]]*[.001,.001,-.001]-camera['center']) @ rot[2]
    delta = np.c_[dx*(camera['rx1']-camera['rx0'])/(shape[1]-1),
                  dy*(camera['ry0']-camera['ry1'])/(shape[0]-1)] @ rot[:2]
    shift = delta[:,[0,2,1]]*[1,-1,1]*depth[:,None]*1000
    # Preserve bearing planes and the original overall height.
    z = vertices[:,2]
    shift *= np.clip((z-floor)/450,0,1)[:,None]
    shift[:,2] *= np.clip((ceiling-z)/250,0,1)
    shift *= np.minimum(1.,min(225,ceiling*.04)/np.maximum(1,np.linalg.norm(shift,axis=1)))[:,None]
    return shift


def fit_shells(parts, meshes, slab, camera, rgb, alpha, height, field_fn=photo_field, include_walls=False):
    """Accept a correction only when edge error and coverage agree at the fixed pose."""
    if not camera or not camera.get('d_cam') or rgb is None or alpha is None:
        return set()
    floor = slab['heightMm']
    roles = {'pavilion_shell','overhead_canopy'}
    if include_walls:
        roles.update(('pavilion_walls','wall_panel'))
    selected = {p['assetName'] for p in parts if p['kind']=='sculpted_mesh'
                and p.get('preserveMesh') and p['role'] in roles
                and len(meshes[p['assetName']].faces) >= 1000}
    if not selected:
        return set()
    mask = alpha>160
    ref = _reference(mask,_structural_edges(rgb,mask))
    v,f,labels = scene(parts,meshes,slab)
    quality = _compare(geometry(v,f),camera,ref)
    changed = set()
    for _ in range(3):
        field = field_fn(v,f,camera,ref)
        shift = np.zeros_like(v)
        offsets = {}
        for name,idx in labels:
            if name not in selected:
                continue
            if name not in offsets:
                xyz = v[idx]
                move = lift(xyz,field,camera,floor,height)
                # A cut may touch another piece sharing the same surface.
                # Keep both sides of that joint in the same coordinate frame.
                for p in parts:
                    if p.get('assetName') != name:
                        continue
                    for plane in ('bisectMinZ','bisectMaxZ'):
                        if plane in p:
                            move *= np.clip((abs(xyz[:,2]-p[plane])-30)/230,0,1)[:,None]
                # Flat panels should remain planar. Use one offset for each
                # major axis-aligned plane and feather at its perimeter.
                for axis in range(3):
                    bins = np.rint(xyz[:,axis]/50).astype(int)
                    keys,counts = np.unique(bins,return_counts=True)
                    for key in keys[counts > .045*len(xyz)]:
                        distance = abs(xyz[:,axis]-50*key)
                        blend = np.clip(1.5-distance/65,0,1)
                        median = np.median(move[bins==key,axis])
                        move[:,axis] += blend*(median-move[:,axis])
                # Preserve stock touching nearby fixtures. A fitted box must
                # not become an unintended cutter as the wall moves.
                clearance = np.full(len(xyz),np.inf)
                for part in parts:
                    if 'bearingMm' in part:
                        x,y,_,_ = part['bearingMm']
                        clearance = np.minimum(clearance,np.linalg.norm(xyz[:,:2]-[x,y],axis=1)-55)
                    if part.get('assetName')==name or 'bboxMm' not in part:
                        continue
                    a,b = np.asarray(part['bboxMm']).reshape(2,3)
                    if part['kind']=='sculpted_mesh' and np.prod(b-a)>1.5e9:
                        continue
                    local = np.linalg.norm(np.maximum(0,np.maximum(a-xyz,xyz-b)),axis=1)
                    clearance = np.minimum(clearance,local)
                move *= np.clip((clearance-45)/340,0,1)[:,None]
                offsets[name] = move
            shift[idx] = offsets[name]
        winner = None
        for scale in (.8,.4,.18):
            test = v+shift*scale
            candidate = _compare(geometry(test,f),camera,ref)
            if (candidate['silhouetteIoU'] < quality['silhouetteIoU'] or
                    candidate['edgeErrorPx'] > quality['edgeErrorPx'] or
                    candidate['score'] < quality['score']+.0001 or
                    candidate['blockedOpeningFraction'] > quality['blockedOpeningFraction']+.0001):
                continue
            if winner is not None and candidate['score']<=winner[0]['score']:
                continue
            valid = True
            for name,idx in labels:
                if name not in offsets:
                    continue
                m = meshes[name]
                old = m.triangles_cross
                a,b,c = test[idx][m.faces].transpose(1,0,2)
                new = np.cross(b-a,c-a)
                if (np.any((old*new).sum(1)<=0) or
                        abs((a*new).sum()/6-m.volume)>.05*abs(m.volume)):
                    valid = False
                    break
            if valid:
                winner = candidate,test
        if winner is None:
            break
        quality,v = winner
        for name,idx in labels:
            if name in offsets:
                meshes[name].vertices = v[idx].copy()
                changed.add(name)
    return changed


def neck(part, mesh, floor):
    """Locate a narrow physical connection between two substantial lobes.

    Prefer sections with a sustained drop in material on both sides. Avoid
    cutting a continuous sweep, a flat wall or a ring at an arbitrary midpoint.
    """
    from hybrid_residual import _scan
    from scipy.ndimage import gaussian_filter1d, label
    from scipy.signal import find_peaks
    if part['role'] not in ('pavilion_shell','wall_panel','overhead_canopy') or not mesh.is_volume:
        return None
    step = max(18.,mesh.extents.max()/170)
    origin = mesh.bounds[0]-step*.5
    shape = np.ceil(mesh.extents/step).astype(int)+2
    grid = _scan((mesh.vertices-origin)/step,mesh.faces,shape).astype(bool)
    z = np.arange(shape[2])*step+origin[2]
    grid[:,:,z<part.get('bisectMinZ',floor if part.get('floorSeated') else -1e6)] = False
    grid[:,:,z>part.get('bisectMaxZ',1e6)] = False
    best = None
    for axis in range(3):
        slices = grid.swapaxes(0,axis)
        area = slices.sum((1,2))
        active = np.where(area>0)[0]
        if not len(active) or np.ptp(active)*step < 1200:
            continue
        smooth = gaussian_filter1d(area.astype(float),1.35)
        peaks,_ = find_peaks(-smooth, distance=6, prominence=max(1,smooth.max()*.035))
        for index in peaks:
            if min(index-active[0],active[-1]-index)*step < 320 or not area[index]:
                continue
            side = min(area[:index].sum(),area[index:].sum())/area.sum()
            if side < .025:
                continue
            depth = min(smooth[:index].max(),smooth[index:].max())
            ratio = smooth[index]/depth
            if ratio > .46:
                continue
            # Only divide where the section separates coherent regions.
            def dominant(mask):
                ids,n = label(mask)
                return n==1 or (n>1 and np.bincount(ids.ravel())[1:].max() > mask.sum()*.975)
            score = (1-ratio)*side**.25
            if best and best[0] >= score:
                continue
            if not dominant(slices[:index]) or not dominant(slices[index:]):
                continue
            best = score,axis,int(round(origin[axis]+index*step))
    return list(best[1:]) if best else None


def clean_export(original, target):
    """Back off the displacement if nonadjacent triangles begin crossing."""
    import pymeshlab as ml
    from hybrid_finish import decode, encode
    start = None
    for factor in (1., .5, .25):
        trial = target.copy()
        if factor < 1:
            trial.vertices = start + factor*(target.vertices-start)
        data = encode(trial)
        body = decode(data)
        check = ml.MeshSet()
        check.add_mesh(ml.Mesh(np.asarray(body.vertices), np.asarray(body.faces)))
        check.compute_selection_by_self_intersections_per_face()
        if not check.current_mesh().face_selection_array().any() and body.is_volume:
            return data
        if start is None:
            source = decode(original)
            if not np.array_equal(source.faces, target.faces):
                break
            start = np.asarray(source.vertices)
    return original


def refine(parts, assets, slab, items, camera, rgb, alpha, height):
    """Finish once per assembly, keeping the original assets for unchanged solids."""
    from hybrid_finish import decode,encode,supports,place_items
    meshes = {name:decode(data) for name,data in assets.items()}
    fit_sweep(parts,meshes,slab,camera,rgb,alpha)
    changed = fit_shells(parts,meshes,slab,camera,rgb,alpha,height)
    for name in changed:
        assets[name] = clean_export(assets[name], meshes[name])
        # Compute physical contact positions from the exported float32 mesh.
        meshes[name] = decode(assets[name])
    trim_caps(parts,meshes)
    if changed:
        for part in parts:
            part.pop('bearingMm',None)
        supports(parts,meshes,slab,items)
        place_items(parts,meshes,slab,items)
    for p in parts:
        if p['kind']=='sculpted_mesh' and p.get('preserveMesh') and p.get('faceCount',0)>500:
            plane = neck(p,meshes[p['assetName']],slab['heightMm'])
            if plane:
                p['divisionMm'] = plane


def fit_sweep(parts, meshes, slab, camera, rgb, alpha):
    """Refine a continuous fascia and the matching ribs along one common spline."""
    from scipy.ndimage import gaussian_filter1d
    import copy
    skins = [p for p in parts if p.get('profilePlane')=='vertical' and p['role']=='overhead_canopy']
    ribs = [p for p in parts if p.get('profilePlane')=='vertical' and p['group']=='booth/ribs']
    if len(skins)!=1 or len(ribs)<4 or not camera or not camera.get('d_cam'):
        return
    skin = skins[0]
    if any(p['yawDeg']!=skin['yawDeg'] for p in ribs):
        return
    path = np.asarray(skin['profileMm'])
    crest = path[:len(path)//2]
    if len(crest)<8 or not np.array_equal(crest[:,0],path[len(crest):,0][::-1]):
        return
    mask = alpha>160
    ref = _reference(mask,_structural_edges(rgb,mask))
    v,f,_ = scene(parts,meshes,slab)
    score = _compare(geometry(v,f),camera,ref)
    field = photo_field(v,f,camera,ref)
    angle = np.radians(skin['yawDeg'])
    along = np.array([np.cos(angle),np.sin(angle)])
    normal = np.array([-along[1],along[0]])
    front = np.array(camera['R'])[2,[0,2]]*[1,-1]
    xy = np.array(skin['originMm'])+normal*np.sign(front@normal)*skin['thicknessMm']/2
    points = np.c_[xy+crest[:,0,None]*along,crest[:,1]]
    z = crest[:,1]
    motion = gaussian_filter1d(lift(points,field,camera,0,z.max()+300)[:,2],1.5)
    # Preserve the straight joint with the backing and the measured crest peak.
    weight = np.clip((np.arange(len(z))-4)/5,0,1)
    shape = z-z.max()
    winner = None
    for delta in [motion, .35*shape, -.22*shape, motion+.25*shape, motion-.2*shape]:
        dz = np.clip(delta*weight,-280,np.minimum(z.max()-z,280))
        trial = copy.deepcopy(parts)
        order = np.argsort(crest[:,0])
        for p in trial:
            if p.get('profilePlane')!='vertical' or p['id'] not in {a['id'] for a in [skin,*ribs]}:
                continue
            profile = np.asarray(p['profileMm'],float)
            profile[:,1] += np.rint(np.interp(profile[:,0],crest[order,0],dz[order]))
            p['profileMm'] = profile.tolist()
            p['bboxMm'][2] = p['zBottomMm'] = float(profile[:,1].min())
            p['bboxMm'][5] = p['zTopMm'] = float(profile[:,1].max())
        vs,fs,_ = scene(trial,meshes,slab)
        candidate = _compare(geometry(vs,fs),camera,ref)
        if (candidate['score']>score['score']+.0001 and candidate['edgeErrorPx']<=score['edgeErrorPx']
                and candidate['silhouetteIoU']>=score['silhouetteIoU']
                and candidate['blockedOpeningFraction']<=score['blockedOpeningFraction']):
            winner,score = trial,candidate
    if winner is not None:
        parts[:] = winner


def trim_caps(parts, meshes):
    """Relieve small local intrusions into thin horizontal countertops."""
    from hybrid_residual import _scan
    shells = [meshes[p['assetName']] for p in parts if p['role']=='pavilion_shell'
              and p.get('preserveMesh') and p.get('assetName')]
    for part in parts:
        if (part['role']!='counter' or part.get('profilePlane')!='xy' or part.get('holesMm')
                or part['zTopMm']-part['zBottomMm']>100 or 'bboxMm' not in part):
            continue
        a,b = np.reshape(part['bboxMm'],(2,3))
        step = max(4.,max(b-a)/550)
        shape = np.ceil((b-a)/step).astype(int)+8
        origin = a-4*step
        poly = np.rint((np.asarray(part['profileMm'])-origin[:2])/step).astype('int32')
        mask = cv2.fillPoly(np.zeros(shape[:2][::-1],'uint8'),[poly],1)
        occupied = np.zeros_like(mask)
        for m in shells:
            if np.all(m.bounds[1]>=a) and np.all(m.bounds[0]<=b):
                occupied |= _scan((m.vertices-origin)/step,m.faces,shape).any(2).T.astype('uint8')
        if not np.any(occupied & mask):
            continue
        clear = mask & (1-cv2.dilate(occupied,np.ones((7,7),'uint8')))
        contours,_ = cv2.findContours(clear,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        if len(contours)!=1 or clear.sum()<.88*mask.sum():
            continue
        path = cv2.approxPolyDP(contours[0],1.2,True)[:,0]
        if not 3<=len(path)<=96:
            continue
        test = cv2.fillPoly(np.zeros_like(mask),[path],1)
        if np.any(occupied & test):
            continue
        points = np.rint(origin[:2]+step*path)
        part['profileMm'] = points.tolist()
        part['bboxMm'] = [*points.min(0),a[2],*points.max(0),b[2]]
