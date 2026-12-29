"""Independent metric solids from registered depth and semantic photo layers.

The optional component path consumes no neural mesh. Positions use the measured
floor frame in millimetres. Sculta uses X right, Y away and Z up.
"""
import math

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks

from hybrid_fit import make_hybrid_fit_reference

DECK = 90


def projection(xyz, valid):
    """Recover crop intrinsics and pose from measured pixel correspondences."""
    h, w = valid.shape
    y, x = np.nonzero(valid)
    if len(y) < 300:
        return None
    step = max(1, len(x)//3000)
    x, y = x[::step], y[::step]
    points = xyz[y, x][:, [0, 2, 1]] * [.001, .001, -.001]
    a = np.column_stack([points, np.ones(len(x))])
    zeros = np.zeros_like(a)
    matrix = np.vstack([np.c_[a, zeros, -a*x[:, None]], np.c_[zeros, a, -a*y[:, None]]])
    _, sv, vt = np.linalg.svd(matrix, full_matrices=False)
    if sv[-2] < 1e-5:
        return None
    p = vt[-1].reshape(3, 4)
    if np.linalg.det(p[:, :3]) < 0:
        p = -p
    k, rotation, eye = cv2.decomposeProjectionMatrix(p)[:3]
    if abs(eye[3, 0]) < 1e-7 or abs(k[2, 2]) < 1e-8:
        return None
    k /= k[2, 2]
    cx, cy = k[0, 2], k[1, 2]
    fx, fy = k[0, 0], k[1, 1]
    if not (.25*max(h,w) < fx < 8*max(h,w) and .8 < fy/fx < 1.2):
        return None
    eye = eye[:3, 0]/eye[3, 0]
    rotation[1:] *= -1
    depth = (eye-points) @ rotation[2]
    distance = np.median(depth)
    if distance < .4 or np.percentile(depth, 2) <= 0:
        return None
    uv = (points-eye) @ rotation[:2].T / np.maximum(.01, depth[:,None])
    error = np.linalg.norm(uv*[fx,-fy]+[cx,cy]-np.c_[x,y], axis=1)
    if not np.isfinite(error).all() or np.percentile(error, 95) > 2.5:
        return None
    return dict(R=rotation, center=eye-distance*rotation[2], d_cam=distance,
                span=float(np.ptp(points, axis=0).max()), rx0=-cx/fx, rx1=(w-1-cx)/fx,
                ry0=(cy-h+1)/fy, ry1=cy/fy,
                yawDeg=math.degrees(math.atan2(rotation[0,2], rotation[0,0])),
                pitchDeg=math.degrees(math.asin(np.clip(rotation[2,1], -1, 1))),
                fovHDeg=math.degrees(2*math.atan(.5*w/fx)))


def frame(world, valid):
    """Estimate common horizontal axes from local wall tangents modulo 90°."""
    stride = max(3, world.shape[1]//55)
    d = world[:,stride:] - world[:,:-stride]
    good = valid[:,stride:] & valid[:,:-stride]
    good &= (np.abs(d[:,:,2]) < 90) & (np.linalg.norm(d[:,:,:2], axis=2) < 550)
    angle = np.arctan2(d[:,:,1][good], d[:,:,0][good])
    bins = np.arange(-45.5, 45.5)
    counts = np.histogram((np.degrees(angle)+45.5)%90-45.5, bins)[0]
    peak = np.argmax(gaussian_filter1d(counts.astype(float), 4, mode='wrap'))-45
    theta = math.radians(peak)
    return np.array([[math.cos(theta), -math.sin(theta)], [math.sin(theta), math.cos(theta)]])


def split_gaps(values, gap):
    order = np.argsort(values)
    return np.split(order, np.flatnonzero(np.diff(values[order]) > gap)+1)


def box(parts, role, lo, hi):
    a,b,c = np.rint(lo).astype(int).tolist()
    x,y,z = np.rint(hi).astype(int).tolist()
    if min(x-a,y-b,z-c) < 25:
        return
    parts.append(dict(id=role+'_'+str(len(parts)+1), role=role, group='booth/'+role,
                      kind='planar_box', boxMm=[a,b,x,y], bboxMm=[a,b,c,x,y,z],
                      floorSeated=False, zBottomMm=c, zTopMm=z))


def prism(parts, role, path, low, high):
    path = np.rint(path).astype(np.int32)
    if len(path)<3 or len(path)>96 or cv2.contourArea(path)<10000 or high-low<25:
        return
    parts.append(dict(id=role+'_'+str(len(parts)+1), role=role, group='booth/'+role,
                      kind='profile', profilePlane='xy', profileMm=path.tolist(),
                      bboxMm=[*path.min(0).tolist(),low,*path.max(0).tolist(),high],
                      floorSeated=False,zBottomMm=low,zTopMm=high))


def walls(parts, xyz, structural, height):
    """Partition vertical surfaces by normal and by measured plane offset."""
    delta = max(3, min(xyz.shape[:2])//55)
    dx = np.roll(xyz, -delta, 1)-np.roll(xyz, delta, 1)
    dz = np.roll(xyz, -delta, 0)-np.roll(xyz, delta, 0)
    n = np.cross(dx, dz)
    mag = np.linalg.norm(n,axis=2)
    z = xyz[:,:,2]
    upright = structural & (z>DECK+150) & (z<height+60)
    upright &= (np.abs(n[:,:,2]) < mag*.45) & (np.linalg.norm(dx,axis=2)<750)
    upright[:delta] = upright[-delta:] = False
    upright[:,:delta] = upright[:,-delta:] = False
    minimum = max(150, structural.sum()*.008)
    candidates = []
    for axis in [0,1]:
        q = xyz[upright & (abs(n[:,:,axis]) > mag*.82)]
        if len(q)<minimum:
            continue
        bins = np.arange(-14500,14501,40)
        hist = gaussian_filter1d(np.histogram(q[:,axis],bins)[0].astype(float), 2)
        peaks = find_peaks(hist, distance=9, prominence=minimum*.055)[0]
        for i in peaks:
            points = q[abs(q[:,axis]-bins[i]-20)<215]
            for idx in split_gaps(points[:,1-axis], 320):
                if len(idx)<minimum:
                    continue
                v = points[idx]
                a,b = np.percentile(v,[1,99],axis=0)
                length = b[1-axis]-a[1-axis]
                if length < 95 or b[2]-a[2] < 530:
                    continue
                if b[2] < .43*height or a[2] > DECK+.56*height:
                    continue
                if len(np.unique(np.floor(v[:,2]/180))) < (b[2]-a[2])/320:
                    continue
                middle = np.median(v[:,axis])
                thickness = np.clip((b[axis]-a[axis])*.68,105,240)
                a[axis], b[axis] = middle-thickness*.5, middle+thickness*.5
                a[2],b[2] = DECK,min(height,b[2]+45)
                candidates.append((len(v),a,b))
    for _,a,b in sorted(candidates,key=lambda item:-item[0])[:18]:
        # Butt vertical panels at existing corners instead of intersecting them.
        along = int(np.argmax((b-a)[:2]))
        for p in parts:
            c,d = np.reshape(p['bboxMm'],(2,3))
            shared = np.minimum(d,b)-np.maximum(a,c)
            if min(shared)>0:
                if c[along] <= a[along]+.25*(b[along]-a[along]):
                    a[along] = d[along]
                elif d[along] >= b[along]-.25*(b[along]-a[along]):
                    b[along] = c[along]
                else:
                    break
        else:
            if b[along]-a[along]>90:
                box(parts,'column' if b[along]-a[along]<420 else 'wall_panel',a,b)


def joinery(parts, items, xyz, valid, evidence):
    """Objects keep their own footprint. A counter top shares the base outline."""
    for obj,mask in evidence:
        label = obj['label']
        if label not in ('counter','table','chair','sofa','plant'):
            continue
        q = xyz[mask & valid]
        if len(q)<100:
            continue
        q = q[(q[:,2]>DECK+35)&(q[:,2]<DECK+2200)]
        if len(q)<90:
            continue
        a,b = np.percentile(q,[3,97],axis=0)
        center = np.median(q,axis=0)
        size = b-a
        if label=='counter':
            if not (600 < b[2]-DECK < 1680 and 480 < max(size[:2]) < 4800):
                continue
            footprint = cv2.convexHull(np.clip(q[:,:2],a[:2],b[:2]).astype(np.float32))
            path = cv2.approxPolyDP(footprint,45,True).reshape(-1,2)
            if cv2.contourArea(footprint)<120000:
                a[:2] = np.minimum(a[:2], center[:2]-165)
                b[:2] = np.maximum(b[:2], center[:2]+165)
                path = np.array([[a[0],a[1]],[a[0],b[1]],[b[0],b[1]],[b[0],a[1]]])
            high = round(b[2])
            prism(parts,'counter',path,DECK,high-45)
            prism(parts,'counter',path,high-45,high)
            continue
        slug, nominal = {'chair':('hotel-dining-chair-shell',795),
                         'table':('meeting-table-round',762),
                         'sofa':('lounge-sofa-3seat-ecru',1005),
                         'plant':('statement-planter-black',432)}[label]
        if b[2]-DECK > 1.7*nominal or b[2]-DECK < nominal*.45:
            continue
        x,y = np.rint(center[:2]).astype(int).tolist()
        items.append(dict(id='swap_'+label+'_'+str(len(items)+1),slug=slug, role=label,
                          xMm=x,yMm=y,zMm=DECK,yawDeg=0,
                          scale=round(float(np.clip((b[2]-DECK)/nominal,.82,1.18)),3)))


def curved_joinery(parts, xyz, evidence, valid, camera):
    """Separate a wraparound desk from the upright in its opening.

    Require a measured broad front arc. A peaked corner has a much greater
    sag near the centre and is left as rectilinear joinery.
    """
    direction = camera['R'][0,[0,2]]*[1,-1]
    direction /= np.linalg.norm(direction)
    basis = np.array([direction,[-direction[1],direction[0]]])
    for obj,mask in evidence:
        if obj['label']!='counter' or mask.mean()<.04:
            continue
        q = xyz[valid & mask]
        if len(q)<500:
            continue
        pts = q[(q[:,2]>DECK+160)&(q[:,2]<np.percentile(q[:,2],78)),:2]@basis.T
        if len(pts)<400:
            continue
        ticks = np.linspace(*np.percentile(pts[:,0],[2,98]),14)
        radius = np.ptp(ticks)/2
        if radius<850 or radius>3600:
            continue
        slices = [pts[(pts[:,0]>=left)&(pts[:,0]<right),1] for left,right in zip(ticks,ticks[1:])]
        if min(map(len,slices))<12:
            continue
        profile = np.array([np.percentile(strip,20) for strip in slices])
        near = np.median(profile[4:9])
        sag = min(profile[0],profile[-1])-near
        if not .16*radius<sag<.65*radius or np.median(profile[[2,3,9,10]])-near>.45*sag:
            continue
        bases = [p for p in parts if p['role']=='counter' and p['zBottomMm']==DECK]
        if not bases:
            continue
        center = np.array([ticks[6:8].mean(),near+radius*.87])@basis
        desk = min(bases,key=lambda p: np.linalg.norm(np.reshape(p['bboxMm'],(2,3)).mean(0)[:2]-center))
        index = parts.index(desk)
        if index+1>=len(parts):
            continue
        cap = parts[index+1]
        if cap['role']!='counter' or cap['zBottomMm']!=desk['zTopMm']:
            continue
        posts = []
        for p in parts:
            if p['role'] not in ('wall_panel','column') or p['zBottomMm']!=DECK:
                continue
            a,b = np.reshape(p['bboxMm'],(2,3))
            if np.linalg.norm((a+b)[:2]/2-center)<.55*radius and max((b-a)[:2])<radius:
                posts.append(p)
        if len(posts)!=1:
            continue
        post = posts[0]
        a,b = np.reshape(post['bboxMm'],(2,3))
        pivot = (a+b)[:2]/2
        aperture = max((b-a)[:2])*.65
        if np.linalg.norm(pivot-center)+aperture>.75*radius:
            continue
        angles = np.linspace(0,2*np.pi,48,endpoint=False)
        circle = np.c_[np.cos(angles),np.sin(angles)]
        for p,offset in [(desk,-35),(cap,0)]:
            loop = np.rint(center+circle*[radius+offset,radius*.87+offset]).astype(int)
            p.update(profileMm=loop.tolist(),holesMm=[np.rint(pivot+circle*aperture).astype(int).tolist()],
                     bboxMm=[*loop.min(0).tolist(),p['zBottomMm'],*loop.max(0).tolist(),p['zTopMm']])
        rad = round(max((b-a)[:2])*.45)
        x,y = np.rint(pivot).astype(int).tolist()
        post.update(kind='cylinder',role='column',centerMm=[x,y],radiusMm=rad,
                    bboxMm=[x-rad,y-rad,DECK,x+rad,y+rad,post['zTopMm']])
        post.pop('boxMm',None)
        break


def separate_headers(parts, xyz, structural):
    """Split overhanging lintels from supported bays instead of filling the opening."""
    points = xyz[structural]
    for p in list(parts):
        if p['role']!='wall_panel':
            continue
        a,b = np.reshape(p['bboxMm'],(2,3))
        run = int(np.argmax((b-a)[:2]))
        axis = 1-run
        length = b[run]-a[run]
        if length<1650 or b[2]-a[2]<1650:
            continue
        # Only accept gaps visible through most of the lower panel height.
        mid = (a[axis]+b[axis])/2
        region = points[(abs(points[:,axis]-mid)<245)&(points[:,2]>DECK+130)]
        if not len(region):
            continue
        along = np.linspace(a[run],b[run],max(12, round(length/135)))
        levels = np.linspace(DECK+130,b[2],19)
        count = np.histogram2d(region[:,run],region[:,2],bins=(along,levels))[0]
        present = count>max(3,np.percentile(count,90)*.04)
        bays = present[:,:12].sum(1)>=4
        upper = present[:,12:].sum(1)>=1
        if bays.mean()>.74 or bays.sum()<2 or (upper&~bays).sum()<3:
            continue
        rows = np.flatnonzero(present[~bays].mean(0)>.22)
        if not len(rows) or not 10<=rows[0]<18:
            continue
        bottom = round(levels[rows[0]])
        a[2] = bottom
        p.update(role='overhead_canopy',group='booth/headers',zBottomMm=bottom,
                 bboxMm=[*a.tolist(),*b.tolist()])
        for group in split_gaps(np.flatnonzero(bays),2):
            ix = np.flatnonzero(bays)[group]
            lo,hi = a.copy(),b.copy()
            lo[run],hi[run] = along[ix[0]],along[ix[-1]+1]
            lo[2],hi[2] = DECK,bottom
            box(parts,'wall_panel' if hi[run]-lo[run]>500 else 'column',lo,hi)


def screens(parts,items,xyz,fg,evidence,camera):
    """Anchor commercial displays on measured front-facing planes."""
    eye = (camera['center']+camera['d_cam']*camera['R'][2])[[0,2]]*[1000,-1000]
    for obj,mask in evidence:
        if obj['label']!='tv' or mask.mean()<.004:
            continue
        points = xyz[mask & fg]
        if len(points)<max(100,.55*mask.sum()):
            continue
        center = np.median(points,axis=0)
        lo,hi = np.percentile(points,[4,96],axis=0)
        for p in parts:
            if p['role']!='wall_panel' or p['kind']!='planar_box':
                continue
            a,b = np.reshape(p['bboxMm'],(2,3))
            run = int(np.argmax((b-a)[:2]))
            axis = 1-run
            width = hi[run]-lo[run]
            if not (480<width<2650 and 1.1*(hi[2]-lo[2])<width<2.6*(hi[2]-lo[2])):
                continue
            if lo[run]<a[run]-160 or hi[run]>b[run]+160 or hi[2]>b[2]+20 or lo[2]<a[2]+220:
                continue
            sign = -1 if eye[axis]<a[axis] else 1
            front = a[axis] if sign<0 else b[axis]
            if abs(center[axis]-front)>350 or hi[axis]-lo[axis]>.45*width:
                continue
            scale = round(float(np.clip(width/1450,.4,1.8)),3)
            anchor = center.copy()
            anchor[axis] = front+sign*(112*scale+18)
            yaw = (90*sign if axis==0 else (0 if sign<0 else 180))
            items.append(dict(id='swap_screen_'+str(len(items)+1),role='tv',slug='tv-display-65',
                              xMm=round(anchor[0]),yMm=round(anchor[1]),zMm=round(lo[2]),
                              yawDeg=yaw,scale=scale))
            break


def bridge(parts, xyz, structural, height):
    """Fit a roof plate to high samples and lintels between paired uprights."""
    z = xyz[:,:,2]
    high = structural & (z > .84*height)
    step = max(4,min(*high.shape)//60)
    flat = (np.abs(z-np.roll(z, step,0)) < 70) & (np.abs(z-np.roll(z, step,1)) < 70)
    roof = xyz[high & flat]
    if len(roof) >= max(120, .012*structural.sum()):
        levels, edges = np.histogram(roof[:,2],np.arange(.8*height, height+400, 70))
        top = min(height, round(edges[levels.argmax()]+70))
        cloud = xyz[structural & (abs(z-top)<225)]
        if len(cloud) > 100:
            lo,hi = np.percentile(cloud[:,:2],[1.5,98.5],axis=0)
            cloud = cloud[np.all((cloud[:,:2]>=lo)&(cloud[:,:2]<=hi),axis=1)]
            if len(cloud)>70:
                hull = cv2.convexHull(cloud[:,:2].astype(np.float32))
                path = cv2.approxPolyDP(hull,85,True).reshape(-1,2)
                if len(path)>=3 and cv2.contourArea(path)>310000 and np.ptp(path,axis=0).max()<16000:
                    low = top-int(np.clip(.068*height,150,385))
                    supports = []
                    for p in parts:
                        x,y,_,u,v,t = p['bboxMm']
                        area = cv2.intersectConvexConvex(path,np.float32([[x,y],[u,y],[u,v],[x,v]]))[0]
                        if area>0 and t>low-320:
                            supports.append(p)
                    if supports:
                        for p in supports:
                            p['zTopMm']=p['bboxMm'][5]=low
                        prism(parts,'overhead_canopy',path,low,top)
def lintels(parts,xyz,structural,height):
    z = xyz[:,:,2]
    walls_only = [p for p in parts if p['kind']=='planar_box' and p['role'] in ('wall_panel','column')]
    for p in walls_only:
        a,b = np.array(p['bboxMm']).reshape(2,3)
        if b[2]<.55*height:
            continue
        for q in walls_only:
            c,d = np.array(q['bboxMm']).reshape(2,3)
            if d[2] <= b[2]+40:
                continue
            for axis in (0,1):
                other = 1-axis
                left,right = max(a[other],c[other]),min(b[other],d[other])
                center = int((left+right)*.5)
                if right-left < 95:
                    continue
                start,end = sorted([(a[axis],b[axis]),(c[axis],d[axis])])
                length = end[0]-start[1]
                if not 650 < length < 5500:
                    continue
                match = (structural & (abs(xyz[:,:,other]-center)<370) &
                         (xyz[:,:,axis]>start[1]) & (xyz[:,:,axis]<end[0]) &
                         (z>b[2]-440) & (z<b[2]+320))
                if match.sum()<90:
                    continue
                cover = np.histogram(xyz[match,axis],bins=8,range=(start[1],end[0]))[0]
                if np.sum(cover>=5)<4:
                    continue
                top = int(np.percentile(z[match],92))
                low = max(top-400,int(np.percentile(z[match],9)))
                if low>=top-85 or abs(b[2]-top)>300:
                    continue
                bottom,upper = a.copy(),b.copy()
                bottom[2],upper[2] = low,top
                bottom[axis],upper[axis]=start[1],end[0]
                bottom[other]=max(left,center-105)
                upper[other]=min(right,center+105)
                if any(np.all(np.minimum(upper,panel['bboxMm'][3:])>np.maximum(bottom,panel['bboxMm'][:3]))
                       for panel in parts):
                    continue
                box(parts,'overhead_canopy',bottom,upper)
                break


def from_frame(rgb, alpha, world, frame, plan):
    """Align the depth map with the crop. Preserve the mesh path on a failed fit."""
    _, _, left, top = frame
    h,w = alpha.shape
    try:
        result = construct(rgb,alpha,world[top:top+h,left:left+w],plan.people,plan.evidence)
        if result is None:
            return None
        cad,ref = result
        if (not 1 <= len(cad['parts']) <= 64 or not 3 <= len(cad['slab']['polygonMm']) <= 48
                or not 1200 <= cad['overallMm']['H'] <= 8000):
            return None
        return cad,ref
    except (ArithmeticError, ValueError, IndexError, np.linalg.LinAlgError, cv2.error) as exc:
        print(f'[hybrid] Could not fit independent profiles: {exc}')
        return None


def construct(rgb, alpha, world, people, evidence):
    from hybrid_finish import place_items
    if world.shape!=(*alpha.shape,3) or min(alpha.shape)<64:
        return None
    valid = np.isfinite(world).all(axis=2) & (world[:,:,1]>200) & (world[:,:,1]<40000)
    fg = valid & (alpha>160) & ~people
    if fg.sum()<1200:
        return None
    visible = world[fg]
    near,mid,far = np.percentile(visible[:,1],[2,45,93])
    limit = min(far+300,mid+max(2200,1.2*(mid-near)),near+13500)
    height = int(np.clip(np.percentile(visible[visible[:,1]<=limit,2],98)+DECK,1800,7800))
    fg &= (world[:,:,1] <= limit)&(world[:,:,1]>=near-350)&(world[:,:,2]>-140)&(world[:,:,2]<height+180)
    if fg.sum()<1200:
        return None
    from hybrid_visibility import instances
    # Arch furniture uses floor rays. Background depth through an opening
    # may be beyond the structural cutoff even for a visible foreground chair.
    evidence = instances(evidence,world[:,:,1],valid & (alpha>160),people)
    structure = fg.copy()
    for obj,mask in evidence:
        if obj['label'] not in ('tv','person'):
            structure &= ~mask
    xyz = np.where(valid[:,:,None],world,0.).astype(float)
    xyz[:,:,:2] = xyz[:,:,:2]@frame(xyz,structure)
    xyz[:,:,:2] -= np.median(xyz[fg,:2],axis=0)
    xyz[:,:,2] += DECK
    fg &= (np.max(np.abs(xyz[:,:,:2]),axis=2)<9800)
    camera = projection(xyz, fg)
    if camera is None:
        return None
    from hybrid_reveals import profile_parts
    nested = profile_parts(rgb,alpha,xyz,camera,evidence,people)
    if nested:
        parts,items = nested
    else:
        parts,items = [],[]
        walls(parts,xyz,structure & fg,height)
        if not parts:
            return None
        separate_headers(parts,xyz,structure & fg)
        bridge(parts,xyz,structure & fg,height)
        screens(parts,items,xyz,fg,evidence,camera)
        joinery(parts,items,xyz,fg,evidence)
        curved_joinery(parts,xyz,evidence,fg,camera)
    outline = []
    for part in parts:
        x,y,_,u,v,_ = part['bboxMm']
        if part.get('profilePlane')=='vertical':
            angle = np.radians(part['yawDeg'])
            axis = np.array([np.cos(angle),np.sin(angle)])
            half = part['thicknessMm']/2
            profile = np.asarray(part['profileMm'])[:,0]
            outline.append(np.array([part['originMm']+axis*s+np.array([-axis[1],axis[0]])*t
                                     for s in [min(profile),max(profile)] for t in [-half,half]]))
        else:
            outline.append(np.array([[x,y],[x,v],[u,y],[u,v]]))
    outline.extend(np.array([f['xMm'],f['yMm']])+np.array([[-500,-500],[500,-500],[500,500],[-500,500]]) for f in items)
    corners = np.concatenate(outline)
    floor = xyz[fg & (np.abs(xyz[:,:,2]-DECK)<75),:2]
    if not nested and len(floor) > fg.sum()*.038:
        lo,hi = np.percentile(floor,[2,98],axis=0)
        support = floor[np.all((floor>=lo)&(floor<=hi),axis=1)]
        if len(support)>100:
            footprint = cv2.approxPolyDP(cv2.convexHull(support.astype(np.float32)),110,True)
            corners = np.vstack([corners,footprint.reshape(-1,2).round().astype(int)])
    a,b = corners.min(0)-90,corners.max(0)+90
    span = b-a
    if min(span)<800 or max(span)>20000:
        return None
    hull = cv2.convexHull((corners[:,None,:]+np.array([[-90,-90],[90,-90],[90,90],[-90,90]])).reshape(-1,2).astype(np.int32))
    slab = dict(heightMm=DECK,polygonMm=hull.reshape(-1,2).tolist())
    items = items[:16]
    if not nested:
        from hybrid_panels import recover_bays, battens
        recover_bays(parts,slab,xyz,structure & fg,alpha,camera,height)
        lintels(parts,xyz,structure & fg,height)
        battens(parts,rgb,alpha,xyz,camera,slab)
    place_items(parts,{},slab,items)
    w,d = np.ceil(span).astype(int).tolist()
    cad = dict(parts=parts,assets={},slab=slab,furniture=items,strippedObjects=[],
               overallMm=dict(W=w,D=d,H=int(max(p['zTopMm'] for p in parts))))
    return cad, make_hybrid_fit_reference(rgb,alpha,camera)
