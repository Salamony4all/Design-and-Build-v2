"""Find lit displays supported by a vertical 3D face, without cutting the wall."""
import math
import cv2
import numpy as np


def screen_rectangles(rgb, alpha):
    h,w = rgb.shape[:2]
    dark = (cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)<58).astype(np.uint8)
    for contour in cv2.findContours(dark,cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)[0]:
        x,y,a,b = cv2.boundingRect(contour)
        if not (1.25 < a/b < 2.2 and .08*w < a < .5*w and .06*h < b < .4*h):
            continue
        quad = cv2.approxPolyDP(contour,.03*cv2.arcLength(contour,True),True)
        if len(quad)!=4 or not cv2.isContourConvex(quad) or cv2.contourArea(contour)<.86*a*b:
            continue
        if np.mean(alpha[y:y+b,x:x+a]>0)<.9:
            continue
        hsv = cv2.cvtColor(rgb[y:y+b,x:x+a],cv2.COLOR_RGB2HSV)
        lit = (hsv[:,:,1]>130)&(hsv[:,:,2]>105)
        if not .10 < lit.mean() < .66:
            continue
        rim = dark[y:y+b,x:x+a]
        if min(rim[:b//6].mean(),rim[-b//6:].mean(),rim[:,:a//6].mean(),rim[:,-a//6:].mean()) < .45:
            continue
        yield x,y,a,b


def mounted_screens(rgb, alpha, vertices, faces, camera, floor):
    rects = list(screen_rectangles(rgb,alpha))
    if not rects:
        return []
    from hybrid_fit import _zbuffer
    h,w = rgb.shape[:2]
    rotation = np.asarray(camera['R'])
    p = (vertices-camera['center']) @ rotation.T
    depth = camera['d_cam']-p[:,2]
    rx = (camera['rx1']-camera['rx0'])/(w-1)
    ry = (camera['ry1']-camera['ry0'])/(h-1)
    x = (p[:,0]/depth-camera['rx0'])/rx
    y = (camera['ry1']-p[:,1]/depth)/ry
    inv,ids = _zbuffer(np.column_stack((x,y)),depth,faces,h,w)
    items = []
    for left,top,width,height in rects:
        yy,xx = np.mgrid[top:top+height:3,left:left+width:3]
        seen = (ids[yy,xx]>=0)&(inv[yy,xx]>0)
        if seen.mean()<.72:
            continue
        d = 1/inv[yy[seen],xx[seen]]
        samples = np.column_stack(((camera['rx0']+xx[seen]*rx)*d,
                                  (camera['ry1']-yy[seen]*ry)*d,camera['d_cam']-d))
        world = (samples @ rotation+camera['center'])*1000
        xyz = world[:,[0,2,1]]*[1,-1,1]
        xy = xyz[:,:2]
        normal = np.linalg.eigh(np.cov(xy.T))[1][:,0]
        if normal @ [rotation[2,0],-rotation[2,2]]<0:
            normal *= -1
        side = np.array([-normal[1],normal[0]])
        thickness = np.ptp(np.percentile(xy@normal,[5,95]))
        span = np.ptp(np.percentile(xy@side,[2,98]))
        low,high = np.percentile(xyz[:,2],[2,98])
        if not (550<span<2700 and 1.18<span/max(1.,high-low)<2.35 and thickness<.18*span and low>floor+200):
            continue
        scale = float(np.clip(span/1450,.4,1.85))
        center = side*np.median(xy@side)+normal*(np.percentile(xy@normal,99)+112*scale+5)
        if any(np.linalg.norm(center-[i['xMm'],i['yMm']])<span*.5 for i in items):
            continue
        items.append(dict(id=f'screen_{len(items)+1}',slug='tv-display-65',role='tv',
            xMm=round(float(center[0]),1),yMm=round(float(center[1]),1),
            zMm=round(float(max(floor,(low+high)/2-437*scale)),1),
            yawDeg=round(math.degrees(math.atan2(normal[0],-normal[1])),1),scale=round(scale,3)))
    return items
