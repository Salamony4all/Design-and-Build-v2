// apps/design-build-editor/src/features/sculta/model-3d-export.ts
// Client-side 3D model exporters for BOTH individual selected items / booths
// (.GLB, .STEP AP214, .OBJ, .STL, 3-view .SVG, .sculta) AND the full active
// Pascal 3D scene (.GLB / .OBJ / .STL via Three.js exporters).
// Strictly client-only — never imported by Vercel serverless routes.

'use client';

import * as THREE from 'three';
import { sceneRegistry } from '@pascal-app/core';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import { base64ToUint8 } from './glb-box-builder';
import {
  currentGeometryRevision, hasCurrentCadArtifacts, hasExternalMeshLoad, isDeformedMeshOnlySculta, isExactCadEngine,
} from './geometry-revision';
import { loadCachedScultaGlb, matchesScultaGlb } from './sculta-glb-cache';
import { matchingScultaTemplate, type ScultaCompiledAssemblyResult } from './sculta-templates';
import { isPilotCommercialExcluded } from '../window-pilot/install-pilot-windows';

export type Item3DExportFormat = 'glb' | 'step' | 'obj' | 'stl' | 'svg' | 'sculta';
export type Scene3DExportFormat = 'glb' | 'obj' | 'stl';

function slugify(name: string): string {
  return (
    name
      .trim()
      .replace(/[^a-z0-9_-]+/gi, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || '3D_Model'
  );
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function rebuildForExport(
  node: Record<string, unknown>,
  sculta: ScultaAssemblyMetadata,
  format: 'step' | 'svg' | 'glb',
) {
  if (isDeformedMeshOnlySculta(sculta)) {
    throw new Error('The finished curved, relief, sculpted, or photo-skinned mesh is unavailable. Reload or rebuild before exporting.');
  }
  const templateMesh = format === 'glb' && sculta.manifest?.sourceEngine === 'parametric-ts' && matchingScultaTemplate(sculta);
  const response = await fetch('/api/models/sculta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assemblyId: String(node.id || 'export'),
      name: String(node.name || 'Model'),
      ...(templateMesh ? { templateId: sculta.templateId } : { script: sculta.sourceScript }),
      params: sculta.params,
      hostWall: sculta.hostWallContext ?? null,
      requireSculta: !templateMesh,
      includeStep: format === 'step',
      includeSvg: format === 'svg',
      includePng: false,
    }),
  });
  const data = (await response.json().catch(() => null)) as (ScultaCompiledAssemblyResult & { error?: string }) | null;
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || 'Sculta CAD worker is unavailable. No substitute was downloaded.');
  }
  if (templateMesh && data.engine === 'parametric-ts' && data.templateId === sculta.templateId &&
      data.script === sculta.sourceScript) return data;
  if (!isExactCadEngine(data.engine) || isDeformedMeshOnlySculta(data)) {
    throw new Error('Sculta could not recover the exact CAD model. No substitute was downloaded.');
  }
  const revision = currentGeometryRevision({ ...sculta, manifest: undefined, engineVersion: data.engine });
  if (revision !== data.geometryRevision || (format !== 'glb' && revision !== data.artifactRevision)) {
    throw new Error('The CAD export does not match the selected model revision. Recompile the model and try again.');
  }
  return data;
}

export async function resolveItemGlbBytesForExport(node: Record<string, unknown>): Promise<Uint8Array> {
  const asset = (node.asset ?? {}) as { src?: string };
  const sculta = (node.metadata as { scultaAssembly?: ScultaAssemblyMetadata } | undefined)?.scultaAssembly;
  const current = !sculta?.geometryRevision || sculta.geometryRevision === currentGeometryRevision(sculta);
  const substitute = sculta?.manifest?.sourceEngine === 'parametric-ts' && !matchingScultaTemplate(sculta);
  if (current && !substitute && typeof asset.src === 'string' && asset.src.trim()) {
    try {
      const res = await fetch(asset.src);
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (matchesScultaGlb(bytes, sculta?.meshOverrideHash)) return bytes;
      }
    } catch {
      // An expired blob may be restored from cache or rebuilt from the same CAD model.
    }
  }
  if (current && !substitute && sculta && (sculta.meshOverrideHash || hasExternalMeshLoad(sculta.sourceScript))) {
    const { recoverScultaMeshGlb } = await import('./compile-sculta-client');
    const bytes = await recoverScultaMeshGlb(String(node.id || 'export'), sculta);
    if (bytes) return bytes;
  } else if (current && !substitute && sculta?.geometryRevision) {
    const cached = await loadCachedScultaGlb(sculta.geometryRevision);
    if (cached && matchesScultaGlb(cached)) return cached;
  }
  if (!sculta?.sourceScript) throw new Error('This item does not have a downloadable 3D mesh source.');
  const data = await rebuildForExport(node, sculta, 'glb');
  const bytes = base64ToUint8(data.glbBase64 ?? '');
  if (!matchesScultaGlb(bytes)) throw new Error('Sculta did not return a valid GLB model.');
  return bytes;
}

async function parseGlbToThreeGroup(glbBytes: Uint8Array): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  const ab = new Uint8Array(glbBytes).buffer;
  return await new Promise<THREE.Object3D>((resolve, reject) => {
    loader.parse(
      ab,
      '',
      (gltf) => resolve(gltf.scene),
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });
}

/**
 * Exports a single selected Pascal ItemNode (AI Booth, Structure Add-on, Photo Wall,
 * or Library GLB) in `.glb`, `.step`, `.obj`, `.stl`, `.svg`, or `.sculta` format.
 */
export async function exportSelectedItem3D(
  nodeId: string,
  format: Item3DExportFormat,
): Promise<{ filename: string; bytes: number }> {
  const nodes = (getPascalStores().useScene.getState() as unknown as {
    nodes?: Record<string, Record<string, unknown>>;
  }).nodes ?? {};
  const node = nodes[nodeId];
  if (!node) throw new Error('Selected 3D item is no longer in the scene.');
  function assertSelectionCurrent() {
    const state = getPascalStores().useScene.getState() as unknown as { nodes?: Record<string, unknown> };
    if (state.nodes?.[nodeId] !== node) throw new Error('The selected model changed during export. Try again.');
  }

  const baseName = slugify(String(node.name || 'Model'));
  const meta = (node.metadata ?? {}) as { scultaAssembly?: ScultaAssemblyMetadata };
  const sculta = meta.scultaAssembly;

  if (format === 'sculta') {
    if (!sculta?.sourceScript) throw new Error('No Sculta parametric script attached to this item.');
    const blob = new Blob([sculta.sourceScript], { type: 'text/plain;charset=utf-8' });
    const filename = `${baseName}.sculta`;
    triggerFileDownload(blob, filename);
    return { filename, bytes: blob.size };
  }

  if (format === 'step' || format === 'svg') {
    if (!sculta?.sourceScript) {
      throw new Error(`${format.toUpperCase()} export is available for Sculta parametric models and AI booths.`);
    }
    if (isDeformedMeshOnlySculta(sculta)) {
      throw new Error(
        `${format.toUpperCase()} export is unavailable for curved, bas-relief, sculpted, or photo-skinned mesh-only assemblies (exporting source CAD would fail or produce an undeformed substitute). Export .GLB, .OBJ, or .STL for the exact finished surface.`,
      );
    }
    const cached = hasCurrentCadArtifacts(sculta) &&
      (format === 'step' ? sculta.stepBase64 : sculta.blueprintSvg);
    const data = cached
      ? { stepBase64: sculta.stepBase64, svg: sculta.blueprintSvg, error: undefined }
      : await rebuildForExport(node, sculta, format);
    assertSelectionCurrent();
    if (format === 'step') {
      if (!data.stepBase64) {
        throw new Error(data.error || 'Could not generate STEP AP214 CAD file.');
      }
      const bytes = base64ToUint8(data.stepBase64);
      // A decoded Buffer may be a slice of a larger shared backing store.
      const blob = new Blob([new Uint8Array(bytes)], { type: 'application/step' });
      const filename = `${baseName}.step`;
      triggerFileDownload(blob, filename);
      return { filename, bytes: blob.size };
    }
    if (!data.svg) {
      throw new Error(data.error || 'Could not generate 3-view SVG blueprint.');
    }
    const blob = new Blob([data.svg], { type: 'image/svg+xml;charset=utf-8' });
    const filename = `${baseName}_Blueprint.svg`;
    triggerFileDownload(blob, filename);
    return { filename, bytes: blob.size };
  }

  const glbBytes = await resolveItemGlbBytesForExport(node);
  assertSelectionCurrent();

  if (format === 'glb') {
    const blob = new Blob([new Uint8Array(glbBytes)], { type: 'model/gltf-binary' });
    const filename = `${baseName}.glb`;
    triggerFileDownload(blob, filename);
    return { filename, bytes: blob.size };
  }

  const threeObj = await parseGlbToThreeGroup(glbBytes);
  threeObj.updateMatrixWorld(true);

  if (format === 'obj') {
    const { OBJExporter } = await import('three/examples/jsm/exporters/OBJExporter.js');
    assertSelectionCurrent();
    const objText = new OBJExporter().parse(threeObj);
    const blob = new Blob([objText], { type: 'text/plain;charset=utf-8' });
    const filename = `${baseName}.obj`;
    triggerFileDownload(blob, filename);
    return { filename, bytes: blob.size };
  }

  const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
  assertSelectionCurrent();
  const stlBuf = new STLExporter().parse(threeObj, { binary: true }) as DataView;
  const blob = new Blob([stlBuf.buffer as ArrayBuffer], { type: 'model/stl' });
  const filename = `${baseName}.stl`;
  triggerFileDownload(blob, filename);
  return { filename, bytes: blob.size };
}

/**
 * Converts a WebGPU/NodeMaterial or non-standard Three.js material into a clean
 * GLTFExporter-compatible MeshStandardMaterial preserving color, roughness,
 * metalness, opacity, and emissive glow.
 */
function toExportableMaterial(mat: THREE.Material): THREE.MeshStandardMaterial {
  const m = mat as THREE.Material & {
    color?: THREE.Color;
    emissive?: THREE.Color;
    roughness?: number;
    metalness?: number;
    opacity?: number;
    transparent?: boolean;
    map?: THREE.Texture | null;
    side?: THREE.Side;
  };
  return new THREE.MeshStandardMaterial({
    name: m.name || 'Material',
    color: m.color ? m.color.clone() : new THREE.Color(0xd8d4cc),
    emissive: m.emissive ? m.emissive.clone() : new THREE.Color(0x000000),
    roughness: typeof m.roughness === 'number' && Number.isFinite(m.roughness) ? m.roughness : 0.65,
    metalness: typeof m.metalness === 'number' && Number.isFinite(m.metalness) ? m.metalness : 0.05,
    opacity: typeof m.opacity === 'number' && Number.isFinite(m.opacity) ? m.opacity : 1,
    transparent: Boolean(m.transparent),
    ...(m.map ? { map: m.map } : {}),
    side: m.side ?? THREE.FrontSide,
  });
}

/**
 * Builds a clean Three.js Group containing all visible commercial meshes in the
 * active Pascal 3D scene (walls, slabs, doors, windows, columns, furniture, and
 * all Sculta booths/wall addons), excluding overlays, guides, and pilot windows.
 */
function buildCleanExportSceneGroup(): THREE.Group {
  const nodes = (getPascalStores().useScene.getState() as unknown as {
    nodes?: Record<string, Record<string, unknown>>;
  }).nodes ?? {};
  const exportRoot = new THREE.Group();
  exportRoot.name = 'DesignAndBuildScene';

  const allowedTypes = new Set(['wall', 'slab', 'door', 'window', 'column', 'item', 'roof', 'stair', 'fence']);
  const seenMeshes = new Set<string>();

  for (const [id, nd] of Object.entries(nodes)) {
    if (!nd || typeof nd !== 'object') continue;
    if (!allowedTypes.has(String(nd.type ?? ''))) continue;
    if (nd.visible === false || isPilotCommercialExcluded(nd)) continue;

    const obj3d = sceneRegistry.nodes.get(id);
    if (!obj3d || !obj3d.visible) continue;
    obj3d.updateWorldMatrix(true, true);

    obj3d.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh || !child.visible) return;
      // Skip overlay-layer reticles/pins (layer 1) and hidden cutouts
      if (!child.layers.test(new THREE.Layers()) || child.name === 'cutout') return;
      if (seenMeshes.has(child.uuid)) return;
      seenMeshes.add(child.uuid);

      const srcMesh = child as THREE.Mesh;
      if (!srcMesh.geometry || !srcMesh.geometry.attributes?.position) return;
      const geom = srcMesh.geometry.clone();
      geom.applyMatrix4(srcMesh.matrixWorld);
      const srcMat = srcMesh.material;
      const mat = Array.isArray(srcMat)
        ? srcMat.map(toExportableMaterial)
        : toExportableMaterial(srcMat);
      const cleanMesh = new THREE.Mesh(geom, mat);
      cleanMesh.name = srcMesh.name || `${String(nd.type)}_${id}`;
      exportRoot.add(cleanMesh);
    });
  }

  return exportRoot;
}

/**
 * Exports the entire active Pascal 3D scene (building + furniture + all Sculta
 * booths & wall decorations) as a binary `.glb`, `.obj`, or `.stl` Blob.
 */
export async function buildFullScene3DBlob(format: Scene3DExportFormat): Promise<Blob> {
  const group = buildCleanExportSceneGroup();
  if (group.children.length === 0) {
    throw new Error('No visible 3D geometry found in the current scene to export.');
  }

  if (format === 'glb') {
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
    const exporter = new GLTFExporter();
    const glbBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      exporter.parse(
        group,
        (result) => {
          if (result instanceof ArrayBuffer) resolve(result);
          else resolve(new TextEncoder().encode(JSON.stringify(result)).buffer);
        },
        (err) => reject(err instanceof Error ? err : new Error(String(err))),
        { binary: true },
      );
    });
    return new Blob([glbBuffer], { type: 'model/gltf-binary' });
  }

  if (format === 'obj') {
    const { OBJExporter } = await import('three/examples/jsm/exporters/OBJExporter.js');
    const text = new OBJExporter().parse(group);
    return new Blob([text], { type: 'text/plain;charset=utf-8' });
  }

  const { STLExporter } = await import('three/examples/jsm/exporters/STLExporter.js');
  const dv = new STLExporter().parse(group, { binary: true }) as DataView;
  return new Blob([dv.buffer as ArrayBuffer], { type: 'model/stl' });
}
