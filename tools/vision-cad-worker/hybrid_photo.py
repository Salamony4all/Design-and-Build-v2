"""Photo masks and calibrated rays for the Hybrid assembly. All CAD coordinates in mm."""
import cv2
import numpy as np


def nearest_foreground(rgb: np.ndarray, fg_mask: np.ndarray) -> np.ndarray:
    """Fills every background pixel with the nearest valid foreground color (zero black streaks!)."""
    out = rgb.copy()
    if not fg_mask.any() or fg_mask.all():
        return out
    inv = (~fg_mask).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(inv, cv2.DIST_L2, 3, labelType=cv2.DIST_LABEL_PIXEL)
    zero_ys, zero_xs = np.where(fg_mask)
    fg_colors = rgb[zero_ys, zero_xs]
    lbl_flat = labels.ravel()
    bg_idx = np.where(inv.ravel() > 0)[0]
    nearest_lbl = np.clip(lbl_flat[bg_idx] - 1, 0, len(fg_colors) - 1)
    out_flat = out.reshape(-1, 3)
    out_flat[bg_idx] = fg_colors[nearest_lbl]
    return out


def classify(rgb, detections, masks):
    """Require a tight, non-box mask before removing scan surfaces."""
    h,w=rgb.shape[:2]
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY).astype(np.float32)
    texture=np.abs(gray-cv2.GaussianBlur(gray,(5,5),1))
    r,g,b=rgb.astype(np.float32).transpose(2,0,1)
    foliage=(g>r-10)&(g>b+8)
    evidence=[]
    for obj,mask in zip(detections,masks):
        m=np.asarray(mask,dtype=bool)
        if m.shape!=(h,w) or m.sum()<max(32,h*w*.00065):
            continue
        y,x=np.where(m)
        a,t,c,d=np.asarray(obj['bbox2d'])*[w,h,w,h]
        inside=(x>=a-2)&(x<=c+2)&(y>=t-2)&(y<=d+2)
        if inside.mean()<.8 or m.sum()<.2*(c-a)*(d-t):
            continue
        fill=m.sum()/((1+np.ptp(x))*(1+np.ptp(y)))
        label=obj['label']
        if fill>.985 and label!='tv':
            continue
        if label in ('plant','tree'):
            leaves=foliage&m
            if leaves.sum()<.22*m.sum() or texture[leaves].mean()<6 or y.max()<.3*h:
                continue
        if label=='table' and fill>.67:
            label='counter'
        if label=='chair' and (fill<.24 or fill>.78):
            continue
        if label=='person' and (fill>.86 or np.ptp(y)<1.28*np.ptp(x)):
            continue
        if label=='sofa' and np.ptp(x)<.12*w:
            continue
        if any((m&other).sum()>.72*min(m.sum(),other.sum()) for _,other in evidence):
            continue
        evidence.append(({**obj,'label':label},m))
    return evidence


def project(xyz,camera):
    p=(xyz[:,[0,2,1]]*[.001,.001,-.001]-camera['center'])@np.array(camera['R']).T
    z=np.maximum(.001,camera['d_cam']-p[:,2])
    return np.c_[(p[:,0]/z-camera['rx0'])/(camera['rx1']-camera['rx0']),
                 (camera['ry1']-p[:,1]/z)/(camera['ry1']-camera['ry0'])]


def bounds(p,camera):
    a,b=np.array(p['bboxMm']).reshape(2,3)
    grid=np.indices((2,2,2)).reshape(3,-1).T
    pixels=project(a+grid*(b-a),camera)
    return np.r_[pixels.min(0),pixels.max(0)]

def seat_groups(parts,items,evidence,slab,floor,camera):
    """Resolve low fused groups by matching distinct seats to projected solids."""
    deck=np.asarray(slab,np.float32)
    seats=[]
    protected=[]
    for obj,m in evidence:
        if obj['label'] not in ('chair','counter'):continue
        v,u=np.where(m)
        xy=np.array([u.mean()/m.shape[1],v.mean()/m.shape[0]])
        (seats if obj['label']=='chair' else protected).append(xy)
    if not seats:return parts
    removed=set()
    pitch=570
    count=0
    def free(xy,ignore):
        if cv2.pointPolygonTest(deck,tuple(xy),True)<340:return False
        for item in items:
            gap=810 if item['role']=='table' else pitch
            if np.linalg.norm(xy-[item['xMm'],item['yMm']])<gap:return False
        for q in parts:
            if q['id'] in ignore or q['id'] in removed or q['role'] not in ('counter','kiosk','planter_plinth','column'):continue
            a,b=np.array(q['bboxMm']).reshape(2,3)
            if a[2]>floor+790:continue
            if np.all(xy>=a[:2]-300) and np.all(xy<=b[:2]+300):return False
        return True

    # Prefer a broad group to its smaller overlapping fragments.
    for p in sorted(parts,key=lambda p: -np.prod(np.diff(np.array(p['bboxMm']).reshape(2,3),axis=0)[0,:2])):
        if p['role']!='counter' or p['id'] in removed:continue
        a,b=np.array(p['bboxMm']).reshape(2,3)
        if a[2]>floor+70 or b[2]-floor>1350:continue
        left,top,right,bottom=bounds(p,camera)
        def contains(pt):
            return left-.012<=pt[0]<=right+.012 and top-.032<=pt[1]<=bottom+.02
        hits=[pt for pt in seats if contains(pt)]
        if len(hits)<2 or any(contains(pt) for pt in protected):continue
        center=(a+b)[:2]/2
        span=(b-a)[:2]
        if min(span)<420 or max(span)>3900:continue
        ignore={p['id'],p['id']+'_top'}
        for q in parts:
            if q['role'] not in ('counter','planter_plinth'):continue
            c,d=np.array(q['bboxMm']).reshape(2,3)
            if d[2]<=floor+1250 and np.all(c[:2]>=a[:2]-125) and np.all(d[:2]<=b[:2]+125):
                ignore.add(q['id'])
        axis=np.array(camera['R'])[0,[0,2]]*[1,-1]
        axis/=np.linalg.norm(axis)
        view=np.array(camera['R'])[2,[0,2]]*[1,-1]
        view/=np.linalg.norm(view)
        length=min(1.15*np.linalg.norm(span),max(span)+300)
        n=min(len(hits),max(1,int(length/pitch)),16-len(items))
        if n<2:continue
        separation=min(870,max(pitch,(length-460)/(n-1)))
        trial=[center+axis*separation*(i-(n-1)/2) for i in range(n)]
        if not all(free(xy,ignore) for xy in trial):continue
        removed.update(ignore)
        for i,xy in enumerate(trial):
            count+=1
            facing=view*(.9 if n>2 else .5)+axis*((n-1)/2-i)
            items.append(dict(id=f'swap_photo_chair_{count}',role='chair',slug='hotel-dining-chair-shell',
                              xMm=round(xy[0]),yMm=round(xy[1]),zMm=floor,
                              yawDeg=round(np.degrees(np.arctan2(facing[0],-facing[1]))),scale=.95))
        seats=[pt for pt in seats if not contains(pt)]
    # A single chair can sit in open floor space. Accept its floor intersection
    # only when a plausible catalog height also projects to the mask's top.
    rotation=np.asarray(camera['R'])
    eye=rotation[2]*camera['d_cam']+camera['center']
    for obj,m in evidence:
        if obj['label']!='chair' or len(items)>=16:continue
        v,u=np.where(m)
        center=np.array([u.mean()/m.shape[1],v.mean()/m.shape[0]])
        if not any(np.linalg.norm(center-pt)<.001 for pt in seats):continue
        bottom=np.percentile(v,99)/m.shape[0]
        top=np.percentile(v,1)/m.shape[0]
        ray=np.array([camera['rx0']+center[0]*(camera['rx1']-camera['rx0']),
                      camera['ry1']-bottom*(camera['ry1']-camera['ry0']),-1.])@rotation
        if ray[1]>=-.04:continue
        distance=(floor/1000-eye[1])/ray[1]
        if distance<=0:continue
        xy=(eye+distance*ray)[[0,2]]*[1000,-1000]
        if not free(xy,set()):continue
        projected=project(np.array([[*xy,floor+795]]),camera)[0,1]
        scale=(bottom-top)/max(.001,bottom-projected)
        if not .72<=scale<=1.22:continue
        existing=[f for f in items if f['role']=='chair']
        if existing:
            uv=project(np.array([[f['xMm'],f['yMm'],f['zMm']+380] for f in existing]),camera)
            if np.min(np.linalg.norm(uv-center,axis=1))<.035:continue
        count+=1
        facing=deck.mean(axis=0)-xy
        items.append(dict(id=f'swap_photo_chair_{count}',role='chair',slug='hotel-dining-chair-shell',
                          xMm=round(xy[0]),yMm=round(xy[1]),zMm=floor,
                          yawDeg=round(np.degrees(np.arctan2(facing[0],-facing[1]))),scale=round(scale,3)))
    return [p for p in parts if p['id'] not in removed]


def fit_counter_profile(base, cap, mask, camera):
    """Fit a common footprint to a segmented counter without widening its envelope."""
    poly = np.asarray(base['profileMm'], np.float32)
    if not 4 <= len(poly) <= 24 or not cv2.isContourConvex(poly):
        return
    size = np.ptp(poly, axis=0)
    if min(size) < 350 or mask.sum() < 600:
        return
    lower, upper = base['zBottomMm'], cap['zTopMm']
    def overlap(path):
        points = np.vstack([np.column_stack((path, np.full(len(path), z))) for z in (lower, upper)])
        pixels = project(points, camera) * mask.shape[::-1]
        if not np.isfinite(pixels).all() or np.any(abs(pixels) > 4*max(mask.shape)):
            return 0.
        hull = cv2.convexHull(np.rint(pixels).astype(np.int32))
        projected = cv2.fillConvexPoly(np.zeros(mask.shape, np.uint8), hull, 1).astype(bool)
        return (mask & projected).sum() / (mask | projected).sum()
    initial = best = overlap(poly)
    if initial < .56:
        return
    winner = None
    # Restrict the search to small offsets of whole faces. A shared profile
    # leaves the junction flush and keeps the worktop independently editable.
    center = (poly.min(0)+poly.max(0)) / 2
    for sx, sy in ((.96,1.), (1.,.96), (.92,1.), (1.,.92), (.96,.96)):
        loss = size*(1-np.array([sx,sy]))
        if max(loss) > 145:
            continue
        for direction in (-1,0,1):
            trial = np.rint(center + (poly-center)*[sx,sy] + direction*.5*loss).astype(np.int32)
            if not cv2.isContourConvex(trial) or any(cv2.pointPolygonTest(poly, tuple(map(float,pt)),True)<-1 for pt in trial):
                continue
            score = overlap(trial)
            if score > best:
                best, winner = score, trial
    if best > initial+.018:
        for p in (base,cap):
            p['profileMm'] = winner.tolist()
            p['bboxMm'] = [*winner.min(0).tolist(),p['zBottomMm'],*winner.max(0).tolist(),p['zTopMm']]


def refine_counters(parts,evidence,camera):
    """Smooth measured contours only when a solid counter mask backs the fit."""
    targets=[o['bbox2d'] for o,_ in evidence if o['label']=='counter']
    if not targets:return
    by_id={p['id']:p for p in parts}
    for p in parts:
        cap=by_id.get(p['id']+'_top')
        if not cap or p['role']!='counter' or p.get('profilePlane')!='xy':continue
        if p.get('holesMm') or p['profileMm']!=cap.get('profileMm'):continue
        for obj, mask in evidence:
            if obj['label']=='counter':
                fit_counter_profile(p, cap, mask, camera)
        poly=np.asarray(p['profileMm'],np.float32)
        if not 8<=len(poly)<=23 or not cv2.isContourConvex(poly):continue
        a=bounds(p,camera)
        if not any(np.max(abs(a-b))<.08 for b in targets):continue
        # Two rounds of corner cutting preserve convexity and cannot expand
        # the footprint into an adjacent part. Keep the same edge on the cap.
        for _ in range(2):
            delta=np.roll(poly,-1,axis=0)-poly
            trim=delta*np.minimum(.22,65/np.maximum(1,np.linalg.norm(delta,axis=1)))[:,None]
            poly=np.stack([poly+trim,poly+delta-trim],axis=1).reshape(-1,2)
        path=poly.round().tolist()
        if len(set(map(tuple,path)))==len(path):
            p['profileMm']=cap['profileMm']=path

def visible_faces(vertices,faces,camera,shape,pixel_x,pixel_y,depth):
    """Reject triangles behind the actual visible surface, including sparse wall faces."""
    from hybrid_fit import _zbuffer
    h,w=shape
    points=(vertices-camera['center'])@np.asarray(camera['R']).T
    z=np.maximum(.001,camera['d_cam']-points[:,2])
    x=(points[:,0]/z-camera['rx0'])*(w-1)/(camera['rx1']-camera['rx0'])
    y=(camera['ry1']-points[:,1]/z)*(h-1)/(camera['ry1']-camera['ry0'])
    inv,_=_zbuffer(np.c_[x,y],z,faces,h,w)
    samples=inv[pixel_y,pixel_x]
    return (samples>0)&(depth<=1/np.maximum(samples,1e-8)+.12)


def fit_under_returns(parts):
    """Keep the cap thickness when seating a counter below a measured return."""
    by_id={p['id']:p for p in parts}
    for base in parts:
        top=by_id.get(base['id']+'_top')
        if not top or base['role']!='counter' or base['kind']!='profile':continue
        a,b=np.array(base['bboxMm']).reshape(2,3)
        for wall in parts:
            if wall['role']!='wall_panel' or wall.get('floorSeated'):continue
            c,d=np.array(wall['bboxMm']).reshape(2,3)
            delta=top['zTopMm']-c[2]
            if not 0<delta<.09*(b[2]-a[2]):continue
            if min(np.minimum(b,d)[:2]-np.maximum(a,c)[:2])<=0:continue
            end=int(c[2])-3
            split=end-round(top['zTopMm']-top['zBottomMm'])
            top['bboxMm'][5]=top['zTopMm']=end
            top['bboxMm'][2]=top['zBottomMm']=split
            base['bboxMm'][5]=base['zTopMm']=split

def repair_fragments(parts,removed,floor):
    """Filter narrow leg remnants left inside a removed full-height person."""
    people=[np.array(o['bboxMm']).reshape(2,3) for o in removed if o['label']=='person']
    out=[]
    for p in parts:
        a,b=np.array(p['bboxMm']).reshape(2,3)
        size=b-a
        if p['role'] in ('counter','planter_plinth') and max(size[:2])<680:
            if any(d[2]-c[2]>1250 and d[2]>=b[2] and c[2]<floor+300 and
                   np.all((a+b)[:2]/2>=c[:2]-60) and np.all((a+b)[:2]/2<=d[:2]+60)
                   for c,d in people):
                continue
        if (people and p['role']=='wall_panel' and p['kind']=='sculpted_mesh'
            and p['floorSeated'] and not p.get('preserveMesh') and p.get('fillRatio',0)>.65
            and size[2]<1900 and min(size[:2])<.24*max(size[:2])):
            # Restore a damaged thin display panel only when a removed mask touched it.
            if any(np.all(np.minimum(b,d)>np.maximum(a,c)) for c,d in people):
                # A rectangular fit can protrude beyond the scanned edge.
                # Trim only shallow incursions into a neighboring kiosk.
                axis=int(np.argmin(size[:2]))
                for other in parts:
                    if other['role']!='kiosk':continue
                    lo,hi=np.array(other['bboxMm']).reshape(2,3)
                    overlap=np.minimum(b,hi)-np.maximum(a,lo)
                    if min(overlap)<=0 or overlap[axis]>.16*size[axis]:continue
                    if lo[axis]>a[axis] and hi[axis]>=b[axis]:
                        b[axis]=np.floor(lo[axis])-6
                    elif hi[axis]<b[axis] and lo[axis]<=a[axis]:
                        a[axis]=np.ceil(hi[axis])+6
                a[2]=floor
                p=dict(id=p['id'],role=p['role'],group=p['group'],kind='planar_box',
                       boxMm=[*a[:2],*b[:2]],bboxMm=[*a,*b],zBottomMm=floor,
                       zTopMm=float(b[2]),floorSeated=True)
        out.append(p)
    return out or parts


def check_table_space(parts,vertices,items):
    """Avoid duplicating low clusters still fused into a retained structure."""
    shells={p.get('assetName') for p in parts if p['role']=='pavilion_shell'}
    def blocked(item):
        if not item['id'].startswith('swap_table_3d_'):return False
        rect=item['slug']=='meeting-table-rect-2m'
        if not rect and item['slug']!='meeting-table-round':return False
        angle=np.deg2rad(item['yawDeg'])
        for name in shells:
            if name not in vertices:continue
            u,v,z=((vertices[name]-[item['xMm'],item['yMm'],item['zMm']])/item['scale']).T
            x=u*np.cos(angle)+v*np.sin(angle)
            y=v*np.cos(angle)-u*np.sin(angle)
            inside=((abs(x)<980)&(abs(y)<480)) if rect else np.hypot(x,y)<610
            # Look across both sides of the tabletop. The deck and the
            # overhead canopy alone cannot veto a placement.
            if np.any(inside&(z>100)&(z<770)) and np.count_nonzero(inside&(z>=770)&(z<1500))>=3:
                return True
        return False
    return [item for item in items if not blocked(item)]
