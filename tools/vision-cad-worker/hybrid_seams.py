"""Find editable joints on measured returns and hardware fused to wall faces."""
import numpy as np
from scipy.ndimage import gaussian_filter1d, label
from scipy.signal import find_peaks
from hybrid_residual import _scan


def occupied(mesh, part, floor):
    pitch = max(16.,mesh.extents.max()/152)
    origin = mesh.bounds[0]-pitch*.5
    shape = np.ceil(mesh.extents/pitch).astype(int)+2
    grid = _scan((mesh.vertices-origin)/pitch, mesh.faces, shape).astype(bool)
    z = np.arange(shape[2])*pitch+origin[2]
    grid[:,:,z<part.get('bisectMinZ',floor if part.get('floorSeated') else -np.inf)] = False
    grid[:,:,z>part.get('bisectMaxZ',np.inf)] = False
    return grid,origin,pitch


def coherent(grid):
    ids,n = label(grid)
    return n==1 or (n>1 and np.bincount(ids.ravel())[1:].max() > grid.sum()*.996)


def candidates(grid, origin, pitch):
    """Look for an abrupt change in section at the end of a thick member.

    An inside corner where a wall meets a return may have no local minimum.
    Measure the shoulder and require substantial material on both sides.
    """
    total = grid.sum()
    if total < 150:
        return
    for axis in (0,1,2):
        slices = grid.swapaxes(0,axis)
        area = slices.sum((1,2))
        active = np.flatnonzero(area)
        if len(active)<15 or np.ptp(active)*pitch<1000:
            continue
        left,right = active[0],active[-1]
        smooth = gaussian_filter1d(area.astype(float),.85)
        grad = np.gradient(smooth)
        ends = find_peaks(abs(grad),prominence=max(2,.04*smooth.max()),distance=4)[0]
        for edge in ends:
            direction = 1 if grad[edge]<0 else -1
            i = edge+2*direction
            if i-left<4 or right-i<4 or min(i-left,right-i)*pitch<160:
                continue
            thick = smooth[edge-direction*np.arange(1,4)].mean()
            thin = smooth[i+direction*np.arange(3)].mean()
            ratio = thin/max(1.,thick)
            if ratio>.54 or thin<9 or not area[i]:
                continue
            fraction = min(area[:i].sum(),area[i:].sum())/total
            if fraction<.045:
                continue
            # A cut through several separate supports is not a single joint.
            if not coherent(slices[i]):
                continue
            if not coherent(slices[:i]) or not coherent(slices[i:]):
                continue
            yield (1-ratio)*fraction**.3,axis,int(round(origin[axis]+pitch*i))


def propose(part, mesh, floor):
    if (part['role'] not in ('pavilion_shell','wall_panel','overhead_canopy')
            or not part.get('preserveMesh') or len(mesh.faces)<1000 or not mesh.is_volume):
        return []
    grid,origin,pitch = occupied(mesh,part,floor)
    primary = part.get('divisionMm')
    regions = [(False,grid)]
    if primary:
        axis,offset = primary
        ix = np.arange(grid.shape[axis])*pitch+origin[axis]
        regions = []
        for high in (False,True):
            region = grid.copy()
            region.swapaxes(0,axis)[(ix<=offset) if high else (ix>offset)] = False
            regions.append((high,region))
    out = []
    for high,region in regions:
        best = max(candidates(region,origin,pitch), default=None)
        if best:
            confidence,axis,offset = best
            out.append(dict(upper=high, axis=axis, offset=offset, confidence=round(float(confidence),4)))
    return out


def field_from_photo(v, f, camera, ref, people=None):
    """Pair external contours separately from orientation-matched internal edges."""
    from hybrid_contours import geometry
    from hybrid_fit import _render, _boundary
    from scipy.spatial import cKDTree
    from scipy.ndimage import gaussian_filter
    import cv2
    target, lines, _, holes, count = ref
    mask, edges = _render(geometry(v, f), camera, target.shape)
    outer, rim = _boundary(mask), _boundary(target)
    span = max(mask.shape)
    accum = np.zeros((*mask.shape, 3), np.float32)
    visible = np.ones_like(mask,dtype=bool)
    if people is not None and people.any():
        blocked = cv2.resize(people.astype('float32'),mask.shape[::-1],interpolation=cv2.INTER_AREA)
        visible = cv2.dilate(blocked,np.ones((5,5),np.uint8)) < .1

    def features(binary):
        # Double-angle structure tensor encodes orientation independent of polarity.
        blurred = gaussian_filter(binary.astype('float32'),1.)
        dy,dx = np.gradient(blurred)
        a,b = gaussian_filter(dx*dx-dy*dy,2.),gaussian_filter(2*dx*dy,2.)
        coords = np.argwhere(binary)
        length = np.hypot(a,b)[binary]+.0002
        return np.c_[coords,span*.012*a[binary]/length,span*.012*b[binary]/length]

    for current,desired,weight,radius in (
            (edges & ~outer, lines & ~rim, .65, .025*span),
            (outer,rim,1.,.055*span)):
        current,desired = current & visible, desired & visible
        if not current.any() or not desired.any():
            continue
        src,dst = features(current),features(desired)
        # Inverse matching brings missing returns toward measured features
        # instead of allowing many points to collapse onto one short edge.
        dist,index = cKDTree(dst).query(src)
        back,nearest = cKDTree(src).query(dst)
        for ids,match,d in [(np.arange(len(src)),index,dist),
                            (nearest,np.arange(len(dst)),back)]:
            pos = src[ids,:2].astype(int)
            delta = dst[match,:2]-pos
            w = weight*np.clip(1-(d/radius)**2,0,1)
            np.add.at(accum,tuple(pos.T),np.c_[delta*w[:,None],w])
    field = gaussian_filter(accum,(span*.021,span*.021,0))
    motion = field[:,:,:2]/(field[:,:,2:]+.002)
    motion[~visible] = 0
    if count:
        dist = cv2.distanceTransform((~holes).astype('uint8'),cv2.DIST_L2,5)
        motion *= np.clip((dist/span-.012)/.04,0,1)[:,:,None]
    return motion


def enhance(parts,assets,slab,items,camera,rgb,alpha,height):
    from hybrid_finish import decode, supports, place_items
    from hybrid_contours import fit_shells, clean_export, fit_sweep
    meshes = {name:decode(data) for name,data in assets.items()}
    fit_sweep(parts, meshes, slab, camera, rgb, alpha)
    changed = fit_shells(parts,meshes,slab,camera,rgb,alpha,height,field_fn=field_from_photo)
    for name in changed:
        assets[name] = clean_export(assets[name],meshes[name])
        meshes[name] = decode(assets[name])
    if changed:
        for p in parts:
            p.pop('bearingMm',None)
        supports(parts,meshes,slab,items)
        place_items(parts,meshes,slab,items)
    for p in parts:
        if p.get('assetName') and p['kind']=='sculpted_mesh':
            proposals = propose(p,meshes[p['assetName']],slab['heightMm'])
            if proposals:
                p['returns'] = proposals
    separate_radial(parts,assets,meshes,slab)


def radial_joint(part, mesh, floor):
    """Detect a freestanding column within a circular opening at counter height.

    Follow the hole through several heights, then look for the common base
    below and the end of the annular top above. Units are Sculta millimetres.
    """
    import cv2
    grid,origin,pitch = occupied(mesh,part,floor)
    rings = []
    for i in range(grid.shape[2]):
        z = origin[2]+pitch*i
        if not floor+220 < z < floor+1950:
            continue
        contours,hierarchy = cv2.findContours(grid[:,:,i].T.astype('uint8'),
                                               cv2.RETR_TREE,cv2.CHAIN_APPROX_SIMPLE)
        for j,curve in enumerate(contours):
            child = hierarchy[0,j,2]
            if child<0 or hierarchy[0,j,3]<0:
                continue
            center,r = cv2.minEnclosingCircle(curve)
            core,inner = cv2.minEnclosingCircle(contours[child])
            if not (650 < pitch*r < 4200 and .1*r<inner<.62*r):
                continue
            if np.linalg.norm(np.subtract(center,core))>.2*r:
                continue
            if cv2.contourArea(curve)<.73*np.pi*r*r or cv2.contourArea(contours[child])<.55*np.pi*inner*inner:
                continue
            rings.append((i,*center,r))
            break
    if len(rings)<5:
        return None
    group = max(np.split(np.array(rings),np.where(np.diff(np.array(rings)[:,0])>1)[0]+1),key=len)
    if len(group)*pitch<390 or len(group)<5:
        return None
    radius = np.median(group[:,3])
    if np.max(np.ptp(group[:,1:],axis=0))>.24*radius:
        return None
    return int(round(origin[2]+pitch*(group[-1,0]-1)))


def separate_radial(parts, assets, meshes, slab):
    """Separate the circular return, column and rear structure at their shared datum."""
    from hybrid_finish import clipped, encode, decode
    floor = slab['heightMm']
    for p in list(parts):
        if p['role']!='pavilion_shell' or not p.get('preserveMesh') or p['kind']!='sculpted_mesh':
            continue
        name = p['assetName']
        mesh = meshes[name]
        if not mesh.is_volume or min(mesh.extents)<1800 or len(assets)>12:
            continue
        z = radial_joint(p, mesh, floor)
        if z is None:
            continue
        low = p.get('bisectMinZ',floor if p.get('floorSeated') else None)
        high = p.get('bisectMaxZ')
        top = clipped(mesh,z-1,high+1 if high else None)
        if top is None:
            continue
        solids = sorted(top.split(only_watertight=False,repair=False),key=lambda m:-m.volume)
        if not 2<=len(solids)<=4 or len(parts)+len(solids)>64:
            continue
        if any(not m.is_volume or m.extents.min()<35 or m.volume<.01*top.volume for m in solids):
            continue
        base = clipped(mesh,low-1 if low else None,z+1)
        if base is None or base.body_count!=1:
            continue
        created = []
        for i,m in enumerate([base,*solids]):
            uid = p['id'] if not i else p['id']+'_branch_'+str(i)
            file = uid+'_joint.glb'
            data = encode(m)
            if not decode(data).is_volume:
                break
            q = {k:v for k,v in p.items() if k not in ('divisionMm','returns','sharedAsset',
                                                        'bisectMinZ','bisectMaxZ','bearingMm')}
            a,b = m.bounds.copy()
            lower,upper = (z,high) if i else (low,z)
            if lower is not None:
                q['bisectMinZ'] = lower
                a[2] = lower
            if upper is not None and b[2]>upper:
                q['bisectMaxZ'] = upper
                b[2] = upper
            q.update(id=uid,assetName=file,floorSeated=False,bboxMm=[*a,*b],
                     zBottomMm=float(a[2]),zTopMm=float(b[2]),faceCount=len(m.faces))
            created.append((q,data,m))
        if len(created)!=len(solids)+1:
            continue
        parts.remove(p)
        for q,data,m in created:
            parts.append(q)
            assets[q['assetName']] = data
            meshes[q['assetName']] = m
        if not any(q.get('assetName')==name for q in parts):
            assets.pop(name)

