"""Fit further measured panels only where there is unexplained foreground."""
import cv2
import numpy as np

from hybrid_photo import project


def repeated_edges(rgb, alpha):
    """Search for regular strips with a persistent colour boundary."""
    from scipy.signal import find_peaks
    h,w=alpha.shape
    runs=[]
    for y in range(h//8,3*h//4,max(1,h//16)):
        stripe=rgb[y:y+h//6].astype(np.float32)
        edges=np.percentile(np.linalg.norm(stripe[:,3:]-stripe[:,:-3],axis=2),26,axis=0)
        x=find_peaks(edges,distance=max(3,w//140),prominence=9,height=13)[0]+1
        x=x[(alpha[y:y+h//6,x]>160).mean(0)>.65]
        for i,left in enumerate(x[:-5]):
            step=x[i+1]-left
            if not .006*w<step<.055*w:
                continue
            seq=[left]
            for pt in x[i+1:]:
                if pt-seq[-1]<step*.68:
                    continue
                if pt-seq[-1]>step*1.38:
                    break
                seq.append(pt)
            if len(seq)>=6 and np.std(np.diff(seq))<.16*step:
                runs.append((len(seq)*np.mean(edges[np.array(seq)-1])**.45,y+h//12,seq))
    return sorted(runs,reverse=True)


def battens(parts, rgb, alpha, xyz, camera, slab):
    """Place individually editable strips on a matching measured face."""
    from hybrid_components import box
    eye=(camera['center']+camera['d_cam']*camera['R'][2])[[0,2]]*[1000,-1000]
    deck=np.asarray(slab['polygonMm'],np.float32)
    for _,y,seq in repeated_edges(rgb,alpha):
        q=xyz[y,seq]
        for p in parts:
            if p['role'] not in ('wall_panel','column') or p['kind']!='planar_box':
                continue
            a,b=np.reshape(p['bboxMm'],(2,3))
            run=int(np.argmax((b-a)[:2]))
            axis=1-run
            if b[2]-a[2]<1300 or b[run]-a[run]<500:
                continue
            match=(abs(q[:,axis]-(a[axis]+b[axis])*.5)<360)&(q[:,run]>=a[run]-120)&(q[:,run]<=b[run]+120)
            match&=(q[:,2]>a[2])&(q[:,2]<b[2])
            samples=q[match,run]
            if len(samples)<max(5,.53*len(seq)):
                continue
            pitch=np.median(abs(np.diff(samples)))
            if not 48<=pitch<=235:
                continue
            direction=-1 if eye[axis]<a[axis] else 1
            face=a[axis] if direction<0 else b[axis]
            first,last=max(a[run]+25,samples.min()),min(b[run]-25,samples.max())
            count=min(22,1+round((last-first)/pitch))
            if count<5 or len(parts)+count>60:
                continue
            candidates=[]
            for pos in np.linspace(first,last,count):
                lo,hi=a.copy(),b.copy()
                lo[axis],hi[axis]=sorted([face,face+direction*55])
                half=int(np.clip(pitch*.2,15,40))
                lo[run],hi[run]=round(pos)-half,round(pos)+half
                if any(np.all(np.minimum(hi,r['bboxMm'][3:])>np.maximum(lo,r['bboxMm'][:3]))
                       for r in parts+candidates):
                    continue
                if any(cv2.pointPolygonTest(deck,tuple(map(float,pt)),False)<0 for pt in (lo[:2],hi[:2])):
                    continue
                box(candidates,'column',lo,hi)
            if len(candidates)>=5:
                for idx,part in enumerate(candidates):
                    part.update(id='batten_'+str(idx+1),group='booth/battens')
                parts.extend(candidates)
                return


def recover_bays(parts, slab, xyz, structural, alpha, camera, height):
    from hybrid_components import box, DECK
    # Project the structure, including its floor and apertures, to a common grid.
    h,w = alpha.shape
    step = max(1,round(max(w,h)/300))
    target = alpha[::step,::step]>160
    view = np.zeros_like(target,dtype=np.uint8)
    scale = np.array(view.shape[::-1])-1
    def draw(path,low,high):
        points = np.vstack([np.c_[path,np.full(len(path),z)] for z in (low,high)])
        uv = project(points,camera)
        if not np.isfinite(uv).all() or np.max(abs(uv))>4:
            return np.zeros_like(view)
        hull = cv2.convexHull(np.rint(uv*scale).astype(np.int32))
        return cv2.fillConvexPoly(np.zeros_like(view),hull,1)
    def mask(a,b):
        x,y,z = a
        u,v,t = b
        return draw([[x,y],[u,y],[u,v],[x,v]],z,t)
    view |= draw(slab['polygonMm'],0,DECK)
    for p in parts:
        a,b = np.reshape(p['bboxMm'],(2,3))
        if 'profileMm' in p:
            view |= draw(p['profileMm'],a[2],b[2])
        else:
            view |= mask(a,b)
    points = xyz[::step,::step]
    measured = structural[::step,::step] & (points[:,:,2]>DECK+200)
    deck = np.array(slab['polygonMm'],np.float32)
    lower,upper = deck.min(0),deck.max(0)
    walls = [p for p in parts if p['role'] in ('wall_panel','column')]
    if not walls:
        return
    eye = (camera['center']+camera['d_cam']*camera['R'][2])[[0,2]]*[1000,-1000]
    for _ in range(4):
        missing = measured & (view==0)
        if missing.sum()<target.size*.008:
            break
        # Gaps must have coherent depth evidence on a connected photo region.
        closed = cv2.morphologyEx(missing.astype('uint8'),cv2.MORPH_CLOSE,np.ones((4,4),np.uint8))
        n,ids,stats,_ = cv2.connectedComponentsWithStats(closed)
        best = None
        gain = target.size*.006
        for j in np.argsort(-stats[:,4])[:7]:
            if j==0 or stats[j,4]<target.size*.006:
                continue
            group = (ids==j)&missing
            q=points[group]
            if len(q)<100:
                continue
            for run in (0,1):
                axis=1-run
                # Extend a surveyed plane, or fit a new one to a coherent peak.
                offsets = [(p['bboxMm'][axis]+p['bboxMm'][axis+3])*.5 for p in walls]
                hist,bins = np.histogram(q[:,axis],bins=np.arange(-10500,10500,200))
                offsets.extend(bins[i]+100 for i in np.argsort(-hist)[:3])
                for offset in offsets:
                    support=q[abs(q[:,axis]-offset)<430]
                    if len(support)<max(60,.22*len(q)):
                        continue
                    a,b = np.percentile(support,[2,98],axis=0)
                    if b[run]-a[run]<280 or b[2]-a[2]<500:
                        continue
                    a[axis],b[axis]=offset-70,offset+70
                    a[run]=max(lower[run]+20,a[run]-140)
                    b[run]=min(upper[run]-20,b[run]+140)
                    a[2]=DECK
                    b[2]=min(height,b[2]+50)
                    for p in parts:
                        c,d=np.reshape(p['bboxMm'],(2,3))
                        if np.min(np.minimum(b,d)-np.maximum(a,c))<=0:
                            continue
                        if c[2]>b[2]-380:
                            b[2]=c[2]
                        elif d[run]-a[run] < b[run]-c[run]:
                            a[run]=d[run]
                        else:
                            b[run]=c[run]
                    if b[run]-a[run]<260 or b[2]<750:
                        continue
                    corners=[[a[0],a[1]],[a[0],b[1]],[b[0],b[1]],[b[0],a[1]]]
                    if any(cv2.pointPolygonTest(deck,tuple(c),False)<0 for c in corners):
                        continue
                    candidate = mask(a,b)>0
                    extra = candidate & (view==0)
                    if not extra.any() or target[extra].mean()<.83:
                        continue
                    # Never occlude a closer measured wall with a new front panel.
                    delta = (points[:,:,axis]-offset)*np.sign(eye[axis]-offset)
                    block = measured & candidate & (delta < -550)
                    score = (extra & target).sum()-3*(extra & ~target).sum()-block.sum()
                    if score>gain:
                        best = a,b,candidate
                        gain=score
        if best is None:
            break
        a,b,candidate = best
        box(parts,'wall_panel',a,b)
        view[candidate]=1
