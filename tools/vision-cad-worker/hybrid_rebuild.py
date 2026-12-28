"""Recover editable assemblies from measured residuals in Sculta millimetres."""
import cv2
import numpy as np
from scipy.ndimage import gaussian_filter1d
from scipy.signal import find_peaks

def roof_field(v,axis):
    lo=v.min(0)
    span=np.ptp(v,axis=0)
    a=(v-lo)/span
    a=a[a[:,2]>.63]
    ix,iy=np.rint(a[:,[1-axis,axis]]*[39,127]).astype(int).T
    f=np.ones((40,128))
    np.minimum.at(f,(ix,iy),a[:,2])
    coverage=(f<1).mean()
    for row in f:
        mask=np.flatnonzero(row<1)
        if mask.size: row[:]=np.interp(np.arange(128),mask,row[mask])
    smooth=gaussian_filter1d(f,.95,axis=1)
    residual=gaussian_filter1d(f,4,axis=1)-smooth
    profile=np.mean(np.clip(residual,-.06,.06),axis=0)
    peaks,meta=find_peaks(profile,distance=4,prominence=.009)
    return coverage,peaks,meta['prominences'],smooth

def low_islands(v,floor,occupied):
    """Fit rounded counters to dense low clusters, excluding wall and catalog footprints."""
    lo=v.min(0)
    span=np.ptp(v,axis=0)
    cell=max(100,span[:2].max()/64)
    shape=np.ceil(span[:2]/cell).astype(int)+1
    def grid(points):
        idx=np.rint((points[:,:2]-lo[:2])/cell).astype(int)
        g=np.zeros(shape,np.float32)
        np.add.at(g,tuple(idx.T),1)
        return cv2.GaussianBlur(g,(5,5),1)
    low=v[(v[:,2]>floor+320)&(v[:,2]<floor+1450)]
    if len(low)<100:return []
    base=grid(low)
    high=grid(v[(v[:,2]>floor+1550)&(v[:,2]<lo[2]+span[2]*.59)])
    mask=(base>max(1,np.percentile(base,79)))&(high<base*.4)
    xy=np.indices(shape).transpose(1,2,0)*cell+lo[:2]
    for a,b in occupied:
        mask[np.all((xy>=a[:2]-cell)&(xy<=b[:2]+cell),axis=2)]=False
    count,labels,stats,_=cv2.connectedComponentsWithStats(mask.astype(np.uint8))
    out=[]
    for i in np.argsort(-stats[:,4]):
        if i==0 or stats[i,4]*cell**2<1.1e6:continue
        points=xy[labels==i]
        a,b=np.percentile(points,[5,95],axis=0)
        # Trim a high-density island to keep detected furniture clear.
        for c,d in occupied:
            if not np.all(np.minimum(b,d[:2])-np.maximum(a,c[:2])>0):continue
            options=[]
            for j in (0,1):
                for edge in (0,1):
                    l,r=a.copy(),b.copy()
                    if edge:l[j]=d[j]+10
                    else:r[j]=c[j]-10
                    if min(r-l)>550:options.append((l,r))
            if options:a,b=max(options,key=lambda pair:np.prod(pair[1]-pair[0]))
        size=b-a
        if min(size)<550 or max(size)>5400 or min(size)>3100:continue
        if any(np.all(np.minimum(b,d[:2])-np.maximum(a,c[:2])>0) for c,d in occupied):continue
        if min(size)>1750:
            j=np.argmin(size)
            a[j]+=size[j]*.2
            b[j]-=size[j]*.2
            size=b-a
        candidates=low[np.all((low[:,:2]>=a)&(low[:,:2]<=b),axis=1)]
        if len(candidates)<50:continue
        z=round(np.percentile(candidates[:,2],88))
        r=min(size)*.22
        path=[]
        for j,corner in enumerate([b-r,[a[0]+r,b[1]-r],a+r,[b[0]-r,a[1]+r]]):
            for angle in np.linspace(j*np.pi/2,(j+1)*np.pi/2,8):
                path.append(np.rint(corner+r*np.array([np.cos(angle),np.sin(angle)])).tolist())
        for suffix,bottom,top in [('',floor,z-50),('_top',z-50,z)]:
            out.append(dict(id=f'island_{i}'+suffix,role='counter',group='booth/joinery',kind='profile',
                profilePlane='xy',profileMm=path,zBottomMm=bottom,zTopMm=top,bboxMm=[*a,bottom,*b,top],floorSeated=False))
        if len(out)>=6:break
    return out


def ribs(v, floor, occupied):
    """Look for coherent corrugation across the roof, then trace each section."""
    lo=v.min(0)
    span=np.ptp(v,axis=0)
    if min(span)<500:
        return []
    for axis in (0,1):
        cov,p,h,f=roof_field(v,axis)
        p=p[h>.032]
        if cov<.45 or len(p)<5 or np.ptp(p)<76:
            continue
        pitch=np.median(np.diff(p))
        if np.mean(abs(np.diff(p)-pitch)<=pitch*.4)<.6:
            continue
        u=1-axis
        mid=v[(v[:,2]>lo[2]+.34*span[2])&(v[:,2]<lo[2]+.58*span[2])]
        if len(mid)<60:
            continue
        # Require a continuous bearing line near an edge, in either orientation.
        counts=[]
        for sign in (1,-1):
            s=(mid[:,u]-lo[u])/span[u]
            side=mid[s<.16 if sign==1 else s>.84]
            bins=np.histogram(side[:,axis],12,range=(lo[axis],lo[axis]+span[axis]))[0]
            counts.append((int((bins>=2).sum()),sign))
        support,sign=max(counts)
        if support<9:
            continue
        if sign<0:
            f=f[::-1]
        out=[]
        # A continuous backing follows the measured crest. The ribs touch its
        # underside and the deck, without overlapping the backing or one another.
        xf=np.linspace(0,1,40)
        xf[:5]=np.linspace(0,.11,5)
        crest=gaussian_filter1d(np.percentile(f,83,axis=1),1.7)
        crest[:6]=crest[6]
        crest=gaussian_filter1d(crest,1.4)
        crest=lo[2]+span[2]*(crest-crest.max()+.96)
        crest[:5]=crest[4]
        skin=span[2]*.04
        wall=span[u]*.02
        anchor=lo[u]+wall if sign==1 else lo[u]+span[u]-wall
        xx=lo[u]+span[u]*(xf if sign==1 else 1-xf)
        back=np.vstack([np.c_[xx,crest+skin],np.c_[xx,crest][::-1]])
        a,b=lo.copy(),lo+span
        a[2]=crest.min()
        out.append(dict(id='roof_skin',kind='profile',role='overhead_canopy',group='booth/overhead',
            profilePlane='vertical',profileMm=back.round().tolist(),yawDeg=0 if axis else 90,
            originMm=[0,round((a[axis]+b[axis])/2)] if axis else [round((a[axis]+b[axis])/2),0],
            thicknessMm=round(span[axis]),zBottomMm=float(a[2]),zTopMm=float(b[2]),bboxMm=np.r_[a,b].tolist(),floorSeated=False))
        for i,j in enumerate(p):
            # Each elevation follows its own section, damped toward adjacent ribs.
            line=gaussian_filter1d(.55*f[:,j]+.45*np.median(f[:,p],axis=1),2)
            line[:5]=line[5]
            line=gaussian_filter1d(line,1.6)
            x=xf[4:]*span[u]
            z=np.clip(lo[2]+span[2]*line[4:],crest[4:]-span[2]*.125,crest[4:]-span[2]*.044)
            thick=crest[4]-z[0]
            # Tangent quarter ellipse joins the vertical stem to the canopy.
            angle=np.linspace(0,np.pi/2,9)
            radius=.11*span[u]-wall
            width=min(radius*.52,thick)
            base=z[0]-radius
            if base<=floor: return []
            outer=[[wall,floor]]+np.column_stack((wall+radius-radius*np.cos(angle),base+(radius+thick)*np.sin(angle))).tolist()+np.column_stack((x[1:],crest[5:])).tolist()
            inner=[[wall+width,floor]]+np.column_stack((wall+radius-(radius-width)*np.cos(angle),base+radius*np.sin(angle))).tolist()+np.column_stack((x[1:],z[1:])).tolist()
            path=np.array(outer+inner[::-1])
            path[:,0]=lo[u]+(path[:,0] if sign==1 else span[u]-path[:,0])
            center=round(lo[axis]+span[axis]*j/127)
            depth=round(min(pitch, min(abs(p[p!=j]-j)))*span[axis]/127*.34)
            a,b=np.zeros(3),np.zeros(3)
            a[u],b[u]=sorted([anchor,xx[-1]])
            a[axis],b[axis]=center-depth/2,center+depth/2
            a[2],b[2]=floor,path[:,1].max()
            out.append(dict(id=f'roof_rib_{i+1}',kind='profile',role='pavilion_shell',group='booth/ribs',
                profilePlane='vertical',profileMm=path.round().tolist(),yawDeg=0 if axis else 90,
                originMm=[0,center] if axis else [center,0],thicknessMm=depth,
                zBottomMm=floor,zTopMm=float(b[2]),bboxMm=np.r_[a,b].tolist(),floorSeated=True))
        l,r=lo.copy(),lo+span
        l[2],r[2]=floor,crest[0]
        if sign==1:r[u]=anchor
        else:l[u]=anchor
        out.append(box('backing_wall','wall_panel','booth/walls',l.tolist(),r.tolist()))
        out.extend(low_islands(v,floor,occupied))
        return out
    return []


def box(name,role,group,a,b):
    return dict(id=name,kind='planar_box',role=role,group=group,boxMm=[*a[:2],*b[:2]],
                bboxMm=[*a,*b],floorSeated=False,zBottomMm=a[2],zTopMm=b[2])


def fascia(v,part):
    """Require four measured perimeter runs and an open centre."""
    z=part['zBottomMm']
    top=part['zTopMm']
    a=v[(v[:,2]>z+.18*(top-z))&(v[:,2]<top-.1*(top-z)),:2]
    if len(a)<200: return []
    low,high=np.percentile(a,[1,99],axis=0)
    size=high-low
    if min(size)<1800: return []
    uv=(a-low)/size
    if np.mean(((uv>.18)&(uv<.82)).all(axis=1))>.025: return []
    sides=[]
    for axis in (0,1):
        for edge in (0,1):
            strip=uv[(abs(uv[:,axis]-edge)<.15)&(uv[:,1-axis]>.12)&(uv[:,1-axis]<.88)]
            if len(strip)<24 or np.count_nonzero(np.histogram(strip[:,1-axis],10,(.12,.88))[0])<8:
                return []
            ends=np.percentile(strip[:,axis],[4,96])*size[axis]+low[axis]
            if np.ptp(ends)<45: return []
            sides.append([round(i) for i in ends])
    (x,X),(u,U),(y,Y),(w,W)=sides
    return [box('fascia_'+str(i+1),'overhead_canopy','booth/headers',[l,b,z],[r,t,top])
            for i,(l,b,r,t) in enumerate([(x,y,U,Y),(x,w,U,W),(x,Y,X,w),(u,Y,U,w)])]


def joinery(p,v,floor):
    x,y,z,X,Y,Z=p['bboxMm']
    role=p['role']
    w,d,h=X-x,Y-y,Z-z
    if min(w,d,h)<30: return [p]
    post=h>3*max(w,d) and max(w,d)<750 and role in ('overhead_canopy','column')
    if post:
        bottom=floor if z-floor<.27*h else z
        if bottom>floor and z-floor>.27*h:
            if role!='overhead_canopy' or h<7*max(w,d) or z-floor>1.1*h:return [p]
            bottom=floor
        return [box(p['id'],'column','booth/walls',[x,y,bottom],[X,Y,Z])]
    if v is None:return [p]
    insert=role=='overhead_canopy' and not p.get('sharedAsset') and h<min(w,d)*.5 and p.get('fillRatio',0)>.55
    if role not in ('counter','kiosk','planter_plinth') and not insert:
        return [p]
    if p.get('preserveMesh') and role!='counter' and not insert and not (role=='planter_plinth' and max(w,d)>500):return [p]
    if role=='counter' and p.get('preserveMesh') and p.get('fillRatio',0)<.48:return [p]
    bottom=floor if p.get('floorSeated') or (role=='counter' and z-floor<.7*h) else z
    # Robust projected outline. Ignore skirt, overhanging scans and deck vertices.
    q=v[(v[:,2]>z+.12*h)&(v[:,2]<Z-.08*h),:2]
    if len(q)<12:
        if p.get('preserveMesh'): return [p]
        q=v[v[:,2]>z+.04*h,:2]
        if len(q)<3:return [p]
    q=np.clip(q,[x,y],[X,Y])
    hull=cv2.convexHull(q.astype(np.float32))
    if cv2.contourArea(hull)<w*d*.18:
        if p.get('preserveMesh'):return [p]
        return [box(p['id'],role,p['group'],[x,y,bottom],[X,Y,Z])]
    loop=cv2.approxPolyDP(hull,max(3,min(w,d)*.025),True).reshape(-1,2)
    if len(loop)<3:return [p]
    if cv2.contourArea(hull)>w*d*.90:
        loop=np.array([[x,y],[X,y],[X,Y],[x,Y]])
    def prism(name,lo,hi):
        return dict(id=name,role=role,group=p['group'],kind='profile',profilePlane='xy',
                    profileMm=loop.round().tolist(),zBottomMm=lo,zTopMm=hi,
                    bboxMm=[x,y,lo,X,Y,hi],floorSeated=False)
    if role=='counter' and bottom==floor and h>450:
        split=round(Z-min(55,h*.055))
        return [prism(p['id'],bottom,split),prism(p['id']+'_top',split,Z)]
    return [prism(p['id'],bottom,Z)]


def aligned_fins(p,parts,floor):
    """Recover a fused run only beside a matching narrow upright."""
    if p['role']!='column':return []
    a=np.array(p['bboxMm'][:3])
    b=np.array(p['bboxMm'][3:])
    span=b-a
    axis=int(span[1]>span[0])
    cross=1-axis
    if span[axis]<3*span[cross] or span[2]<3*span[axis]:return []
    for q in parts:
        if q['role']!='column' or q is p:continue
        c,d=np.array(q['bboxMm']).reshape(2,3)
        width=d[axis]-c[axis]
        gap=max(c[axis]-b[axis],a[axis]-d[axis])
        if not (width*.12<gap<width and .55*span[cross]<d[cross]-c[cross]<1.55*span[cross]):continue
        if abs(c[cross]+d[cross]-a[cross]-b[cross])>.5*span[cross] or abs(d[2]-b[2])>.03*span[2]:continue
        count=round((span[axis]+gap)/(width+gap))
        if not 4<=count<=24:continue
        out=[]
        pitch=(span[axis]+gap)/count
        for i in range(count):
            l,r=a.copy(),b.copy()
            l[axis]=a[axis]+pitch*i
            r[axis]=l[axis]+pitch-gap
            l[2]=floor
            out.append(box(p['id']+'_fin_'+str(i+1),'column','booth/fins',l.tolist(),r.tolist()))
        return out
    return []


def blocks_chair(p,xy,floor):
    if p['zBottomMm']>=floor+800:return False
    a,b=np.array(p['bboxMm']).reshape(2,3)
    if p['group']=='booth/ribs':
        # Only the upright, not the full span above head height, occupies floor space.
        col=0 if p['yawDeg']==0 else 1
        stem=[x for x,z in p['profileMm'] if z<floor+800]
        if stem:a[col],b[col]=min(stem),max(stem)
    return np.all(xy>=a[:2]-360) and np.all(xy<=b[:2]+360)


def seating(v,floor,slab,items,parts):
    """Look for seat and back samples around a table in a removed shell."""
    deck=np.asarray(slab,np.float32)
    extra=[]
    for table in items:
        if table['slug']!='meeting-table-round':continue
        radius=632*table['scale']+310
        for angle in range(0,360,45):
            theta=np.deg2rad(angle)
            xy=np.array([table['xMm'],table['yMm']])+radius*np.array([np.sin(theta),-np.cos(theta)])
            if cv2.pointPolygonTest(deck,tuple(xy),True)<360:continue
            z=v[np.all(abs(v[:,:2]-xy)<250,axis=1),2]-floor
            legs,seat,back,tall,wall=np.histogram(z,[150,325,540,920,1500,2600])[0]
            if wall or min(legs,seat)<3 or back<6 or tall>1.6*back:continue
            if any(np.linalg.norm(xy-[obj['xMm'],obj['yMm']])<735 for obj in items+extra):continue
            if any(blocks_chair(p,xy,floor) for p in parts):continue
            extra.append(dict(id=f'swap_seat_{len(extra)+1}',role='chair',slug='hotel-dining-chair-shell',
                              xMm=round(xy[0]),yMm=round(xy[1]),zMm=floor,yawDeg=(angle+180)%360,scale=1.))
    return extra[:max(0,16-len(items))]


def nested_clearance(insert,parts,vertices):
    """Trim a narrow insert between measured returns before attempting a Boolean."""
    a,b=np.array(insert['bboxMm'],float).reshape(2,3)
    axis=int(b[1]-a[1]>b[0]-a[0])
    width=(b-a)[axis]
    if width<2*(b-a)[1-axis]:return insert
    for other in parts:
        if other['role']!='counter' or not other.get('preserveMesh'):continue
        lo,hi=np.array(other['bboxMm']).reshape(2,3)
        if not (np.all(lo[:2]<=a[:2]) and np.all(hi[:2]>=b[:2])):continue
        v=vertices.get(other.get('assetName'))
        if v is None:continue
        pad=max(10,width*.035)
        pts=v[np.all((v>=a-pad)&(v<=b+pad),axis=1),axis]
        if len(pts)<12:continue
        pts=np.sort(pts)
        i=np.argmax(np.diff(pts))
        low,high=pts[i]+pad,pts[i+1]-pad
        if not (pts[i]<.5*(a[axis]+b[axis])<pts[i+1] and high-low>.2*width):continue
        loop=np.array(insert['profileMm'],float)
        loop[:,axis]=low+(loop[:,axis]-a[axis])*(high-low)/width
        a[axis],b[axis]=low,high
        return dict(insert,profileMm=loop.round().tolist(),bboxMm=np.r_[a,b].tolist())
    return insert


def rebuild(parts,vertices,floor,items=None,slab=None):
    if items is None:items=[]
    out=[]
    replaced=set()
    shell=None
    for p in parts:
        key=p.get('assetName')
        if key in replaced: continue
        v=vertices.get(key)
        if v is not None and p.get('sharedAsset') and p['role']=='overhead_canopy':
            occupied=[np.array(q['bboxMm']).reshape(2,3) for q in parts if q.get('assetName')!=key]
            for item in items:
                xy=np.array([item['xMm'],item['yMm']])
                occupied.append((xy-700,xy+700))
            profiles=ribs(v,floor,occupied)
            if profiles:
                shell=v
                replaced.add(key)
                out.extend(profiles)
                continue
            profiles=fascia(v,p)
            if profiles:
                out.extend(profiles)
                continue
        fins=aligned_fins(p,parts,floor)
        if fins:
            out.extend(fins)
            continue
        if p['role']=='column' and p.get('floorSeated') and p.get('preserveMesh'):
            out.append(p)
            continue
        # Do not turn an overlapping cluster of furniture into a single desk.
        if p['role']=='counter' and p.get('preserveMesh'):
            a,b=np.array(p['bboxMm']).reshape(2,3)
            nearby=[np.array(q['bboxMm']).reshape(2,3) for q in parts if q is not p and (q['role'] in ('counter','planter_plinth') or (q['role']=='kiosk' and q.get('preserveMesh')))]
            if any(np.all(np.minimum(b,d)-np.maximum(a,c)>0) for c,d in nearby):
                out.append(p)
                continue
        fitted=joinery(p,v,floor)
        if p['role']=='planter_plinth' and fitted[0]['kind']=='profile':
            fitted[0]=nested_clearance(fitted[0],parts,vertices)
        out.extend(fitted)
    if len(out)>64:return parts
    if shell is not None and slab is not None:
        items.extend(seating(shell,floor,slab,items,out))
    return out
