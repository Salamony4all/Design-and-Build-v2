"""Recover independently extruded, nested illuminated arch profiles from the photo."""
import math

import cv2
import numpy as np
from hybrid_visibility import fit_radius

from hybrid_components import DECK, prism


def arch_traces(rgb, alpha, people=None):
    mask = alpha > 160
    if people is not None:
        mask &= ~people
    h, w = mask.shape
    if mask.mean() < .5:
        return None
    grey = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    bright = (grey > max(205,np.percentile(grey[mask],92))) & mask
    strokes = []
    curves = cv2.findContours(bright.astype('uint8'), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    for curve in curves:
        x,y,u,v = cv2.boundingRect(curve)
        if u<.24*w or v<.24*h or cv2.arcLength(curve,True)<.75*w:
            continue
        if cv2.contourArea(curve) > .35*u*v:
            continue
        strokes.append((u,x,y,v,curve))
    if len(strokes)<2:
        return None
    strokes.sort(key=lambda t:-t[0])
    outer = strokes[0]
    selected = [outer]
    for row in strokes[1:]:
        u,x,y,v,_ = row
        if x>selected[-1][1] and x+u<selected[-1][1]+selected[-1][0] and y>selected[-1][2]+.045*h:
            selected.append(row)
    if len(selected)<2 or outer[0]<.55*w:
        return None
    u,x,y,v,_ = selected[-1]
    origin = np.array([x+u/2, y+.8*v])
    theta = np.linspace(np.pi,0,41)
    rays = np.c_[np.cos(theta),-np.sin(theta)]
    xy = np.rint(origin+rays[:,None]*np.arange(max(h,w))[None,:,None]).astype(int)
    x,y = xy.transpose(2,0,1)
    inside = (x>=0)&(x<w)&(y>=0)&(y<h)
    rows = []
    for stroke in [None]+selected[:5]:
        if stroke is None:
            region = mask
        else:
            region = cv2.drawContours(np.zeros_like(grey),[stroke[-1]],0,1,3)>0
        hit = inside & region[y.clip(0,h-1),x.clip(0,w-1)]
        radius = np.where(hit,np.arange(hit.shape[1]),0).max(axis=1)
        good = radius>10
        if good.mean()<.78:
            return None
        radius = fit_radius(radius,good)
        if rows and np.min(np.linalg.norm(rows[-1]-origin,axis=1)-radius)<3:
            return None
        rows.append(origin+radius[:,None]*rays)
    return rows


def profile_parts(rgb, alpha, xyz, camera, evidence, people=None):
    traces = arch_traces(rgb,alpha,people)
    if not traces:
        return None
    h,w = alpha.shape
    x,y = np.rint(.6*traces[0]+.4*traces[1]).astype(int).T
    rim = xyz[y.clip(0,h-1),x.clip(0,w-1),:2]
    if not np.isfinite(rim).all() or np.ptp(rim[:,0])<1300:
        return None
    line = cv2.fitLine(rim.astype(np.float32),cv2.DIST_HUBER,0,.01,.01).flatten()
    along = line[:2].astype(float)
    if along[0]<0:
        along *= -1
    normal = np.array([-along[1],along[0]])
    width = np.ptp(rim@along)
    if along[0]<.65 or not 2000<width<16000:
        return None
    front = np.median(rim@normal)
    depth = np.clip(np.percentile(xyz[alpha>160,:2]@normal,80)-front,width*.19,width*.46)
    pitch = int(depth/len(traces))
    rot = camera['R']
    eye = (camera['center']+rot[2]*camera['d_cam'])[[0,2,1]]*[1000,-1000,1000]
    def rays(uv):
        dx = camera['rx0']+uv[:,0]/(w-1)*(camera['rx1']-camera['rx0'])
        dy = camera['ry1']-uv[:,1]/(h-1)*(camera['ry1']-camera['ry0'])
        return (np.c_[dx,dy,-np.ones(len(uv))]@rot)[:,[0,2,1]]*[1,-1,1]
    def lift(trace,offset):
        dirs = rays(trace)
        mag = dirs[:,:2]@normal
        if min(mag)<.12:
            return None
        coords = eye+dirs*((offset-eye[:2]@normal)/mag)[:,None]
        path = np.c_[coords[:,:2]@along,coords[:,2]]
        if path[:,1].min()<DECK or path[:,1].max()>7900:
            return None
        return np.rint(np.vstack([[path[0,0],DECK],path,[path[-1,0],DECK]])).astype(int)
    layers = [lift(trace,front+pitch*i) for i,trace in enumerate(traces)]
    if any(row is None for row in layers):
        return None
    parts,items = [],[]
    def simple(poly):
        first = poly[:,None].astype(float)
        step = np.roll(first,-1,axis=0)-first
        delta = first.transpose(1,0,2)-first
        signs = np.sign(step[:,:,0]*delta[:,:,1]-step[:,:,1]*delta[:,:,0])
        crossed = signs*np.roll(signs,-1,axis=1)<0
        return not np.any(crossed & crossed.T)
    for shrink in (.65,.35,.1,0):
        if all(simple(np.vstack([a,b[::-1]])) for a,b in zip(layers,layers[1:])):
            break
        layers = [lift(trace,front+pitch*i*shrink) for i,trace in enumerate(traces)]
        if any(row is None for row in layers):
            return None
    for i,outline in enumerate(layers):
        rear = i==len(layers)-1
        path = outline if rear else np.vstack([outline, layers[i+1][::-1]])
        if not simple(path) or np.ptp(path[:,0])<200:
            return None
        start = front+pitch*i
        # Neighbouring reveals share the full end face of the aperture.
        end = front+pitch*len(layers) if not rear else start+145
        if rear:
            start = front+pitch*len(layers)
            end = start+145
        origin = normal*((start+end)*.5)
        extent = np.vstack([along*path[:,0,None]+normal*t for t in (start,end)])
        a,b = extent.min(0).tolist(),extent.max(0).tolist()
        top = int(path[:,1].max())
        parts.append(dict(id='arch_back' if rear else 'arch_reveal_'+str(i+1),
            kind='profile',profilePlane='vertical',profileMm=path.tolist(),originMm=origin.tolist(),
            thicknessMm=float(end-start), yawDeg=math.degrees(math.atan2(along[1],along[0])),
            role='wall_panel' if rear else 'pavilion_shell',group='booth/arches',
            zBottomMm=DECK,zTopMm=top,bboxMm=[*a,DECK,*b,top],floorSeated=False))
    for obj,m in evidence:
        if obj['label'] not in ('counter','chair'):
            continue
        y,x = np.where(m)
        left,right = np.percentile(x,[1,99])
        top,bottom = np.percentile(y,[2,98])
        ray = rays(np.array([[(left+right)/2,bottom]]))[0]
        if ray[2]>=-.04:
            continue
        pt = eye+ray*((DECK-eye[2])/ray[2])
        u = pt[:2]@along
        t = np.clip(pt[:2]@normal, front+.18*depth, front+.74*depth)
        xy = u*along+t*normal
        if obj['label']=='chair':
            items.append(dict(id='swap_chair_'+str(len(items)+1),role='chair',
                              slug='hotel-dining-chair-shell',xMm=round(xy[0]),yMm=round(xy[1]),
                              zMm=DECK,yawDeg=0,scale=.88))
        else:
            dirs = rays(np.array([[left,top],[right,top]]))
            projected = eye+dirs*((t-eye[:2]@normal)/(dirs[:,:2]@normal))[:,None]
            half = min(.18*width,.5*np.ptp(projected[:,:2]@along))
            z = round(np.clip(projected[:,2].mean(),DECK+500,DECK+1350))
            path = np.array([xy+along*a+normal*b for a,b in
                             [(-half,-245),(half,-245),(half,245),(-half,245)]])
            prism(parts,'counter',path,DECK,z-40)
            prism(parts,'counter',path,z-40,z)
    return parts,items
