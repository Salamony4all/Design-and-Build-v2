"""Build the original study and office collection with Blender 5.x.

blender -b --factory-startup -t 4 --python-exit-code 1 -P scripts/build-study-models.py
Dimensions are nominal planning sizes in metres, not manufacturer specifications.
Blender's -Y becomes local +Z in the GLB (front / user's side).
"""
from math import cos, radians, sin
from pathlib import Path
from random import Random

import bpy
import bmesh
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parents[1] / "public/items/study"
OUT.mkdir(parents=True, exist_ok=True)
scene = bpy.context.scene
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()


def paint(name, color, rough=.55, metallic=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    rgb = tuple((n / 255) ** 2.2 for n in bytes.fromhex(color))
    shader.inputs['Base Color'].default_value = (*rgb, 1)
    shader.inputs['Metallic'].default_value = metallic
    shader.inputs['Roughness'].default_value = rough
    return mat


oak = paint('Natural oak', 'cfab81', .47)
edge = paint('Smoked oak', '936844')
felt = paint('Eucalyptus felt', '466967', .94)
wool = paint('Sea glass wool', '86a5a0', .88)
steel = paint('Powder-coated graphite', '313e44', .38, .42)
white = paint('Limestone', 'e7e3d9')
brass = paint('Satin champagne', 'c39d68', .33, .52)
dark = paint('Cable ports', '181d23', .4)
books = (felt, white, edge, wool, paint('Terracotta', 'a75a41'), paint('Ink', '364456'))
materials = []
bm = None


def finish(verts, mat):
    if mat not in materials:
        materials.append(mat)
    for v in verts:
        for face in v.link_faces:
            face.material_index = materials.index(mat)


def box(mat, size, center, pitch=0):
    verts = bmesh.ops.create_cube(bm, size=1)['verts']
    rotate = Matrix.Rotation(radians(pitch), 3, 'X')
    for v in verts:
        v.co = Vector(center) + rotate @ Vector([x*s for x, s in zip(v.co, size)])
    finish(verts, mat)


def rod(mat, a, b, r, tip=None, sides=10):
    axis = Vector(b) - Vector(a)
    verts = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=sides,
        radius1=r, radius2=tip or r, depth=axis.length)['verts']
    q = axis.to_track_quat('Z', 'Y')
    for v in verts:
        v.co = Vector(a) + axis / 2 + q @ v.co
    finish(verts, mat)


def curve(mat, inner, outer, z1, z2, degrees, dy=0, count=40):
    """A curved solid panel or a sector-shaped tabletop."""
    rings = []
    for i in range(count + 1):
        t = radians(degrees * (2 * i/count - 1))
        rings.append([bm.verts.new((r*sin(t), r*cos(t)+dy, h))
                      for r, h in [(outer, z1), (outer, z2), (inner, z2), (inner, z1)]])
    for a, b in zip(rings, rings[1:]):
        for j in range(4):
            bm.faces.new([a[j-1], a[j], b[j], b[j-1]])
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    finish([v for ring in rings for v in ring], mat)


def socket(x, y):
    box(steel, (.27,.109,.008), (x,y,.751))
    box(white, (.224,.077,.004), (x,y,.756))
    for dx in (-.07, .07):
        rod(dark, (x+dx,y,.757), (x+dx,y,.76), .025)
    box(brass, (.038,.01,.006), (x,y,.757))


def study(width, depth, count, bay=False):
    # Trestles and inset cable channel offer unobstructed knees at the long edges.
    counter = depth < 1
    box(oak, (width,depth,.035), (0,0,.7325))
    box(edge, (width-.035,depth-.035,.012), (0,0,.709))
    channel = depth/2-.145 if counter else 0
    box(steel, (width-.24,.12,.095), (0,channel,.656))
    for sign in (-1, 1):
        x = sign * (width/2-.135)
        box(steel, (.084,depth-.155,.052), (x,0,.68))
        for side in (-1, 1):
            y = side * (depth/2-.082)
            foot = (x,y,.023)
            rod(steel, foot, (x,y*.77,.673), .023, .038)
            rod(brass, (x,y,.013), foot, .023)
            rod(dark, (x,y,0), (x,y,.013), .021)
    if counter:
        box(felt, (width-.36,.025,.255), (0,depth/2-.079,.539))
        for i in range(count):
            socket(width*((i+.5)/count-.5),channel)
        if not bay:
            # Support the long span from the back, leaving the centre seat clear.
            box(steel, (.075,.082,.655), (0,channel,.3275))
            box(edge, (.081,.026,.61), (0,channel-.045,.35))
    else:
        for x in (-1, 1):
            socket(x,0)
        box(steel, (.092,.47,.646), (0,0,.323))
        box(edge, (.105,.50,.606), (0,0,.343))
    if bay:
        # Desktop screen, adjustable brackets, three-drawer mobile pedestal.
        box(wool, (width-.04,.035,.445), (0,.32,.8975))
        for x in (-.49,.49):
            box(steel, (.044,.055,.16), (x,.315,.749))
        drawer_x = .33
        box(white, (.37,.49,.527), (drawer_x,-.053,.3295))
        box(oak, (.375,.498,.02), (drawer_x,-.053,.603))
        for i in range(3):
            z = .157 + i*.17
            box(white, (.36,.026,.16), (drawer_x,-.31,z))
            box(steel, (.11,.02,.013), (drawer_x,-.33,z+.051))
        for x in (drawer_x-.13,drawer_x+.13):
            for y in (-.235,.134):
                rod(dark, (x,y,0), (x,y,.066), .026)


def stacks(archive=False):
    # Four shelves of books or five shelves of document boxes, on a recessed plinth.
    width, depth, height, bays, levels = (2,.4,2.1,2,5) if archive else (4,.8,1.5,4,4)
    box(steel, (width-.11,depth-.095,.09), (0,0,.045))
    box(white, (width,.025,height-.14), (0,.187 if archive else 0,height/2+.03))
    box(oak, (width,depth,.036), (0,0,height-.018))
    for j in range(bays+1):
        x = (j/bays-.5)*(width-.038)
        box(oak, (.038,depth,height-.126), (x,0,height/2+.027))
    rng = Random(301)
    gap = (height-.126)/levels
    for i in range(levels):
        z = .115 + gap*i
        box(white, (width-.076,depth-.026,.025), (0,0,z-.0125))
        for sign in ([-1] if archive else [-1,1]):
            for j in range(bays):
                start = j-width/2+.055
                if archive:
                    for k in range(3):
                        x = start+.14 + k*.297
                        box(oak, (.287,.33,.26), (x,-.014,z+.13))
                        box(edge, (.294,.345,.033), (x,-.014,z+.268))
                        box(white, (.145,.005,.057), (x,-.18,z+.172))
                        box(steel, (.073,.008,.017), (x,-.182,z+.093))
                else:
                    x = start + rng.uniform(0,.16)
                    for k in range(rng.randrange(6,10)):
                        w = rng.uniform(.044,.077)
                        h = rng.uniform(.192,.296)
                        y = sign * rng.uniform(.186,.215)
                        box(rng.choice(books), (w,.264,h), (x+w/2,y,z+h/2))
                        x += w+.004


def focus():
    # 278 degree shell leaves a 1.3 m entry. Desk and shelf follow its inside radius.
    curve(steel,.955,1.025,.0,.045,139)
    curve(felt,.995,1.05,.045,1.374,139)
    curve(wool,.982,.995,.07,1.375,138.9)
    curve(oak,.981,1.05,1.374,1.4,139)
    curve(oak,.359,.985,.711,.75,65)
    curve(edge,.375,.975,.70,.711,64)
    curve(oak,.816,.985,1.179,1.206,56)
    for x in (-.54,.54):
        rod(steel, (x,.392,0), (x,.392,.714), .026)
    socket(0,.81)


def chair():
    # Splayed feet and curved, padded back with a timber outer shell.
    for s in (-1,1):
        x = s*.242
        for t in (-1,1):
            rod(steel,(x,.235*t,.011),(x*.89,.177*t,.401),.012,.02)
            rod(dark,(x,.235*t,0),(x,.235*t,.013),.014)
        rod(steel,(x,.14,.365),(x,.155,.652),.014)
        rod(steel,(x,.154,.61),(x,.202,.61),.014)
        rod(steel,(x,-.157,.383),(x,-.125,.652),.014)
        box(oak,(.079,.34,.031),(s*.2605,.017,.65))
    for y in (-.157,.14):
        rod(steel,(-.242,y,.387),(.242,y,.387),.014)
    box(edge,(.464,.45,.032),(0,-.048,.402))
    # Waterfall cushion with a soft top edge and a rolled leading edge.
    rings = []
    for z, inset in [(.415,.021),(.424,.006),(.45,0),(.473,.009),(.482,.022)]:
        ring = []
        for sx,sy,start in [(1,1,0),(-1,1,90),(-1,-1,180),(1,-1,270)]:
            for i in range(5):
                angle = radians(start + i*22.5)
                ring.append(bm.verts.new((sx*.1725 + (.055-inset)*cos(angle),
                                          sy*.175 + (.055-inset)*sin(angle)-.05,z)))
        rings.append(ring)
    for a,b in zip(rings,rings[1:]):
        for i in range(len(a)):
            face = bm.faces.new([a[i-1],a[i],b[i],b[i-1]])
            face.smooth = True
    bm.faces.new(rings[0][::-1])
    bm.faces.new(rings[-1])
    finish([v for ring in rings for v in ring], wool)
    curve(oak,.468,.494,.57,.82,34,-.214,18)
    curve(felt,.433,.469,.585,.811,33,-.214,18)


def build(slug, make, size, radius=.005):
    global bm
    materials.clear()
    bm = bmesh.new()
    make()
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    if radius:
        bm.normal_update()
        edges = [e for e in bm.edges if e.calc_face_angle() > radians(55)]
        bmesh.ops.bevel(bm, geom=edges, offset=radius, segments=2,
                        affect='EDGES', clamp_overlap=True)
    mesh = bpy.data.meshes.new(slug)
    for mat in materials:
        mesh.materials.append(mat)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(slug,mesh)
    scene.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.context.view_layer.update()
    # Centre footprint and ground every model, checking the advertised W x D x H.
    bounds = [Vector(p) for p in obj.bound_box]
    center = sum(bounds, Vector()) / 8
    mesh.transform(Matrix.Translation((-center.x,-center.y,-min(v.z for v in bounds))))
    assert (obj.dimensions - Vector(size)).length < .01, (slug, obj.dimensions, size)
    bpy.ops.export_scene.gltf(filepath=str(OUT/(slug+'.glb')), use_selection=True,
                              export_format='GLB',export_yup=True,export_texcoords=False)
    obj.select_set(False)
    camera = scene.camera
    target = Vector((0,0,size[2]/2))
    camera.location = target + Vector((.64,-1,.65))*6
    camera.rotation_euler = (target-camera.location).to_track_quat('-Z','Y').to_euler()
    cam = camera.rotation_euler.to_matrix().inverted()
    camera.data.ortho_scale = 2.19 * max(max(abs(v) for v in (cam @ (Vector(p)-target))[:2])
                                          for p in obj.bound_box)
    scene.render.filepath = str(OUT/(slug+'.jpg'))
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(obj,do_unlink=True)


scene.render.engine = 'CYCLES'
scene.cycles.samples = 8
scene.cycles.max_bounces = 3
scene.cycles.use_denoising = True
scene.render.resolution_x = scene.render.resolution_y = 360
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'JPEG'
scene.render.image_settings.quality = 92
scene.world.use_nodes = True
scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.68,.73,.78,1)
bpy.ops.object.camera_add()
scene.camera = bpy.context.object
scene.camera.data.type = 'ORTHO'
bpy.ops.mesh.primitive_plane_add(size=100, location=(0,0,-.002))
bpy.context.object.data.materials.append(paint('Background','fafbfd'))
for x,y,z,power in [(-3,-3,5,590), (3,1,4,310)]:
    bpy.ops.object.light_add(type='AREA', location=(x,y,z))
    light = bpy.context.object
    light.rotation_euler = (-light.location).to_track_quat('-Z','Y').to_euler()
    light.data.energy = power
    light.data.shape = 'DISK'
    light.data.size = 4
bpy.ops.object.select_all(action='DESELECT')
build('workspace-bay', lambda: study(1.4,.7,1,True), (1.4,.7,1.12))
build('library-study-table', lambda: study(4,1.2,8), (4,1.2,.76))
build('library-reference-table', lambda: study(4,1.6,8), (4,1.6,.76))
build('library-counter-3', lambda: study(3.2,.65,3), (3.2,.65,.76))
build('library-counter-4', lambda: study(4,.65,4), (4,.65,.76))
build('library-chair', chair, (.6,.56,.82), .008)
build('library-focus', focus, (2.1,1.84,1.4))
build('library-stacks', stacks, (4,.8,1.5), 0)
build('archive-shelf', lambda: stacks(True), (2,.4,2.1), 0)
