"""Bounded repair of open freeform surfaces after extracting analytic parts."""
import numpy as np
import trimesh
from scipy import ndimage
from numba import njit
from skimage.measure import marching_cubes


def _scan(vertices, faces, shape):
    from vtkmodules.vtkCommonCore import vtkPoints
    from vtkmodules.vtkCommonDataModel import vtkCellArray, vtkPolyData
    from vtkmodules.vtkImagingStencil import vtkPolyDataToImageStencil, vtkImageStencilToImage
    from vtkmodules.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy
    points, cells = vtkPoints(), vtkCellArray()
    points.SetData(numpy_to_vtk(np.ascontiguousarray(vertices), deep=True))
    cells.SetData(3, numpy_to_vtkIdTypeArray(faces.ravel().astype(np.int64), deep=True))
    poly = vtkPolyData()
    poly.SetPoints(points)
    poly.SetPolys(cells)
    stencil = vtkPolyDataToImageStencil()
    stencil.SetInputData(poly)
    stencil.SetOutputWholeExtent(0, int(shape[0]-1), 0, int(shape[1]-1), 0, int(shape[2]-1))
    image = vtkImageStencilToImage()
    image.SetInputConnection(stencil.GetOutputPort())
    image.SetInsideValue(1)
    image.SetOutsideValue(0)
    image.SetOutputScalarTypeToUnsignedChar()
    image.Update()
    return vtk_to_numpy(image.GetOutput().GetPointData().GetScalars()).reshape(shape, order="F").copy()


@njit(cache=True)
def _shell_samples(v, faces, mask):
    # Sample each triangle separately. Avoid subdividing an entire scan at
    # the resolution required by a single long canopy edge.
    for i,j,k in faces:
        a,b,c = v[i],v[j],v[k]
        steps = int(1.6*max(np.linalg.norm(b-a),np.linalg.norm(c-a),np.linalg.norm(c-b)))+1
        for s in range(steps+1):
            for t in range(steps+1-s):
                x,y,z = a+((b-a)*s+(c-a)*t)/steps
                mask[int(x+.5),int(y+.5),int(z+.5)] = True


def repair_residual(mesh, cell_mm):
    """Vote across three scan directions to limit streaks from open boundaries.

    Work in the original Y-up frame. Reject incomplete or excessively large
    reconstructions and let the editor use the original Sculta remesh path.
    """
    v = np.asarray(mesh.vertices)
    span = np.ptp(v, axis=0)
    pitch = max(cell_mm / 1000, span.max()/184)
    if span.min() < 3*pitch or not np.isfinite(v).all():
        return None
    origin = v.min(0) - 3.5*pitch
    local = (v-origin)/pitch
    shape = np.ceil(span/pitch).astype(int)+8
    votes = np.zeros(shape, np.uint8)
    for axes in ((0,1,2), (1,2,0), (2,0,1)):
        votes += _scan(local[:,axes], mesh.faces, shape[list(axes)]).transpose(np.argsort(axes))
    mask = votes >= 2
    if not mask.any():
        return None
    # A one-sided or sub-cell feature has no reliable inside vote. Include
    # the measured boundary before closing single-cell gaps.
    shell = np.zeros_like(mask)
    _shell_samples(local, np.asarray(mesh.faces), shell)
    solid = _surface(mesh, mask | shell, shell, origin, pitch)
    if solid is not None:
        return solid
    # On a narrow opening, expanding both faces by a cell can seal the gap.
    # Retry with only the samples missed by all neighbouring inside cells.
    sparse_shell = shell & ~ndimage.binary_dilation(mask)
    return _surface(mesh, mask | sparse_shell, shell, origin, pitch)


def _surface(mesh, mask, shell, origin, pitch):
    v = np.asarray(mesh.vertices)
    mask = ndimage.binary_closing(mask)
    for axis in range(3):
        border = mask.swapaxes(0, axis)
        border[:2] = border[-2:] = False
    # Remove detached specks, but leave significant disconnected ribs intact.
    labels, count = ndimage.label(mask)
    if count > 1:
        size = np.bincount(labels.ravel())
        size[0] = 0
        mask = size[labels] >= max(8, size.max()*.0003)
    field = ndimage.gaussian_filter(mask.astype(np.float32), .71)
    # A sub-cell neck may vanish during filtering, isolating a flake.
    # Remove only tiny islands after filtering. Keep elongated features.
    islands, total = ndimage.label(field >= .503)
    if total > 1:
        sizes = np.bincount(islands.ravel())
        discard = np.zeros(total+1, dtype=bool)
        for label, bounds in enumerate(ndimage.find_objects(islands), 1):
            if bounds and max(b.stop-b.start for b in bounds) < 10 and sizes[label] < 95:
                discard[label] = True
        field[discard[islands]] = 0
    if field.max() <= .5:
        return None
    verts, faces, _, _ = marching_cubes(field, .503, allow_degenerate=False)
    # Filter grid stair-steps on the dense surface before reducing it. A
    # windowed sinc filter gives broad curves a smooth tangent without the
    # shrinkage of repeated Laplacian averaging.
    from vtkmodules.vtkCommonCore import vtkPoints
    from vtkmodules.vtkCommonDataModel import vtkCellArray, vtkPolyData
    from vtkmodules.vtkFiltersCore import vtkWindowedSincPolyDataFilter
    from vtkmodules.util.numpy_support import numpy_to_vtk, numpy_to_vtkIdTypeArray, vtk_to_numpy
    points, cells = vtkPoints(), vtkCellArray()
    points.SetData(numpy_to_vtk(np.ascontiguousarray(verts), deep=True))
    cells.SetData(3, numpy_to_vtkIdTypeArray(faces.ravel().astype(np.int64), deep=True))
    poly = vtkPolyData()
    poly.SetPoints(points)
    poly.SetPolys(cells)
    smooth = vtkWindowedSincPolyDataFilter()
    smooth.SetInputData(poly)
    smooth.SetNumberOfIterations(20)
    smooth.SetPassBand(.11)
    smooth.NormalizeCoordinatesOn()
    smooth.Update()
    verts = vtk_to_numpy(smooth.GetOutput().GetPoints().GetData()).copy()
    if len(faces) > 52000:
        import pymeshlab
        dec = pymeshlab.MeshSet()
        dec.add_mesh(pymeshlab.Mesh(verts.astype(float), faces.astype(np.int32)))
        dec.meshing_decimation_quadric_edge_collapse(targetfacenum=48000,
            preservetopology=True, preservenormal=True, optimalplacement=False, qualitythr=.55)
        verts = dec.current_mesh().vertex_matrix()
        faces = dec.current_mesh().face_matrix()
        if len(faces) > 110000:
            return None
    body = trimesh.Trimesh(verts.astype(float)*pitch + origin, faces, process=False)
    if body.volume < 0:
        body.invert()
    if not body.is_watertight:
        body.fill_holes()
    # Isolated outliers can fall outside the repaired solid. Constrain the
    # populated extent and never allow a new projection beyond the scan.
    lo,hi = np.percentile(v,[.25,99.75],axis=0)
    if not body.is_volume:
        return None
    if (np.any(body.bounds[0] > lo + 2.5*pitch)
            or np.any(body.bounds[1] < hi - 2.5*pitch)
            or np.any(body.bounds[0] < mesh.bounds[0] - pitch)
            or np.any(body.bounds[1] > mesh.bounds[1] + pitch)):
        return None
    # Compare surface coverage on the grid. Decimation legitimately removes
    # interior vertices from large planes, so vertex distance is misleading.
    skin = mask & ~ndimage.binary_erosion(mask)
    if (shell & ndimage.binary_dilation(skin, iterations=2)).sum() < .96 * shell.sum():
        return None
    if (skin & ndimage.binary_dilation(shell, iterations=2)).sum() < .95 * skin.sum():
        return None
    return body
