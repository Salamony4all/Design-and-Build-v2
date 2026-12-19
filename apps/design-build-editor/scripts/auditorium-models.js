import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { auditoriumLibrary } from '../src/features/furniture/auditorium-library';

export const ids = auditoriumLibrary.map(item => item.id);
const finish = (name, color, roughness, metalness = 0) =>
  new T.MeshStandardMaterial({ name, color, roughness, metalness });
const fabric = finish('Garnet wool', 0x973643, 0.94);
const wood = finish('Walnut', 0x955f3e, 0.46);
const frame = finish('Graphite', 0x313238, 0.52, 0.28);
const trim = finish('Brushed brass', 0xe0b77b, 0.34, 0.45);

function part(group, material, geometry, xyz, pitch = 0) {
  const mesh = new T.Mesh(geometry, material);
  mesh.position.set(...xyz);
  mesh.rotation.x = pitch;
  group.add(mesh);
}

function block(group, material, size, xyz, bevel = 0, pitch = 0) {
  const geometry = bevel ? new RoundedBoxGeometry(...size, 1, bevel) : new T.BoxGeometry(...size);
  part(group, material, geometry, xyz, pitch);
}

// Contour both cushion and outer shell around the occupant, tapering at the lumbar.
function back(group, material, size, at, bevel) {
  // Extra subdivisions across the middle of the back make the curvature visible
  // even in silhouette. A rounded box alone only subdivides the edge bevels.
  const geometry = new T.BoxGeometry(...size, 9, 5, 3);
  const inner = new T.Vector3(...size).multiplyScalar(0.5).addScalar(-bevel);
  const min = inner.clone().negate();
  const point = new T.Vector3();
  const nearest = new T.Vector3();
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(p, i);
    nearest.copy(point).clamp(min, inner);
    const { x, y, z } = point.sub(nearest).setLength(bevel).add(nearest);
    p.setXYZ(i, x * (1 + y * 0.15), y - 0.26 * x * x, z + 0.59 * x * x);
  }
  geometry.deleteAttribute('uv');
  geometry.deleteAttribute('normal');
  const shell = mergeVertices(geometry);
  shell.computeVertexNormals();
  part(group, material, shell, at, -0.15);
}

function bank(count, curved) {
  const row = new T.Group();
  const pitch = 0.56;
  // Both standards and chairs lie on the same 18 m radius with a common focal point.
  function place(index) {
    const station = (index - count / 2) * pitch;
    const angle = curved ? station / 18 : 0;
    const g = new T.Group();
    g.position.set(curved ? 18 * Math.sin(angle) : station, 0, 18 * (1 - Math.cos(angle)));
    g.rotation.y = -angle;
    row.add(g);
    return g;
  }
  for (let i = 0; i < count; i++) {
    const seat = place(i + 0.5);
    back(seat, wood, [0.468, 0.63, 0.037], [0, 0.665, -0.243], 0.018);
    back(seat, fabric, [0.453, 0.541, 0.104], [0, 0.684, -0.182], 0.05);
    block(seat, wood, [0.456, 0.044, 0.438], [0, 0.36, 0.07], 0.021, -0.044);
    block(seat, fabric, [0.463, 0.109, 0.474], [0, 0.426, 0.072], 0.048, -0.044);
    block(seat, frame, [0.56, 0.044, 0.052], [0, 0.32, -0.143]);
    for (const x of [-0.155, 0.155]) {
      block(seat, frame, [0.033, 0.136, 0.04], [x, 0.365, -0.175], 0, -0.38);
    }
    part(seat, frame, new T.CylinderGeometry(0.033, 0.033, 0.56, 12).rotateZ(Math.PI / 2), [0, 0.368, -0.05]);
  }
  for (let i = 0; i <= count; i++) {
    const arm = place(i);
    block(arm, frame, [0.085, 0.024, 0.295], [0, 0.012, -0.045], 0.009);
    block(arm, frame, [0.047, 0.512, 0.104], [0, 0.27, -0.048], 0.008, -0.11);
    block(arm, frame, [0.044, 0.25, 0.344], [0, 0.48, -0.002], 0.019);
    block(arm, wood, [0.069, 0.046, 0.427], [0, 0.62, 0.021], 0.021, 0.025);
    block(arm, trim, [0.025, 0.023, 0.003], [0, 0.553, 0.171]);
    if (i === 0 || i === count) {
      const sign = i === 0 ? -1 : 1;
      block(arm, wood, [0.018, 0.33, 0.343], [sign * 0.028, 0.433, 0], 0.008);
      part(arm, trim, new T.CylinderGeometry(0.022, 0.022, 0.006, 14).rotateZ(Math.PI / 2),
        [sign * 0.037, 0.368, -0.05]);
    }
  }
  return row;
}

function lectern() {
  const g = new T.Group();
  block(g, frame, [0.648, 0.05, 0.54], [0, 0.025, 0], 0.012);
  block(g, trim, [0.585, 0.015, 0.414], [0, 0.056, 0]);
  block(g, frame, [0.532, 0.99, 0.329], [0, 0.557, 0.011]);
  for (let i = -9; i <= 9; i++) {
    block(g, wood, [0.022, 1.028, 0.032], [i * 0.027, 0.575, 0.181], 0.004);
  }
  for (const sign of [-1, 1]) {
    block(g, wood, [0.036, 1, 0.38], [sign * 0.277, 0.56, 0.013], 0.005);
  }
  block(g, frame, [0.72, 0.059, 0.51], [0, 1.092, 0], 0.012, -0.19);
  block(g, wood, [0.71, 0.023, 0.491], [0, 1.126, -0.007], 0.008, -0.19);
  block(g, frame, [0.64, 0.026, 0.015], [0, 1.112, -0.19], 0.005, -0.19);
  part(g, frame, new T.CylinderGeometry(0.026, 0.034, 0.042), [-0.266, 1.185, 0.17], -0.19);
  const neck = new T.CatmullRomCurve3([
    new T.Vector3(-0.266, 1.19, 0.17), new T.Vector3(-0.257, 1.328, 0.13),
    new T.Vector3(-0.158, 1.37, 0.004), new T.Vector3(-0.12, 1.37, -0.097),
  ]);
  part(g, frame, new T.TubeGeometry(neck, 18, 0.007, 8), [0, 0, 0]);
  part(g, frame, new T.SphereGeometry(0.02, 12, 8).scale(1, 1, 2), [-0.12, 1.37, -0.097]);
  return g;
}

function stage(steps) {
  const g = new T.Group();
  const width = steps ? 1.2 : 2;
  for (let i = 0; i < (steps ? 3 : 1); i++) {
    const z = steps ? 0.3 - i * 0.3 : 0;
    const height = steps ? (i + 1) * 0.15 : 0.45;
    const depth = steps ? 0.3 : 1;
    block(g, frame, [width - 0.034, height - 0.04, depth - 0.036], [0, height / 2 - 0.02, z]);
    const planks = steps ? 1 : 8;
    for (let j = 0; j < planks; j++) {
      block(g, wood, [width, 0.04, depth / planks],
        [0, height - 0.02, z - depth / 2 + (j + 0.5) * depth / planks], 0.004);
    }
    if (steps) block(g, trim, [width - 0.016, 0.009, 0.016], [0, height - 0.004, z + depth / 2 - 0.017]);
  }
  return g;
}

// Batch all parts by finish so even ten seats only cost four draw calls.
function batch(group, dimensions) {
  const box = new T.Box3().setFromObject(group, true);
  const center = box.getCenter(new T.Vector3());
  center.y = box.min.y;
  const scale = new T.Vector3(...dimensions).divide(box.getSize(new T.Vector3()));
  const parts = new Map();
  group.traverse(mesh => {
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry.applyMatrix4(mesh.matrixWorld);
    geometry.translate(-center.x, -center.y, -center.z).scale(...scale.toArray()).deleteAttribute('uv');
    if (!parts.has(mesh.material)) parts.set(mesh.material, []);
    parts.get(mesh.material).push(mergeVertices(geometry));
  });
  const model = new T.Group();
  for (const [material, pieces] of parts) model.add(new T.Mesh(mergeGeometries(pieces), material));
  return model;
}

const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setSize(320, 320);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;

function thumbnail(model, bounds, curved) {
  const scene = new T.Scene();
  scene.add(model);
  const center = bounds.getCenter(new T.Vector3());
  const span = bounds.getSize(new T.Vector3()).length();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, span * 6);
  camera.position.copy(center).addScaledVector(new T.Vector3(0.64, curved ? 1.1 : 0.51, 1), span);
  camera.lookAt(center);
  camera.updateMatrixWorld();
  const frame = new T.Box3();
  scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    mesh.castShadow = mesh.receiveShadow = true;
    const positions = mesh.geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      frame.expandByPoint(new T.Vector3().fromBufferAttribute(positions, i).project(camera));
    }
  });
  const size = frame.getSize(new T.Vector3());
  const focus = frame.getCenter(new T.Vector3());
  camera.translateX(focus.x);
  camera.translateY(focus.y);
  camera.zoom = 1.8 / Math.max(size.x, size.y);
  camera.updateProjectionMatrix();
  const key = new T.DirectionalLight(0xfff7eb, 2.7);
  key.position.set(-span * 0.75, span * 2.5, span * 1.2);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -span, right: span, top: span, bottom: -span, far: span * 5 });
  key.shadow.normalBias = 0.003;
  key.shadow.radius = 4;
  const floor = new T.Mesh(new T.PlaneGeometry(span * 5, span * 5), new T.ShadowMaterial({ opacity: 0.11 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const rim = new T.DirectionalLight(0xfff6dc, 1.6);
  rim.position.set(1, 1, -1);
  scene.add(new T.HemisphereLight(0xffffff, 0xebdcce, 1.7), key, rim, floor);
  scene.background = new T.Color(0xf4f5f7);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL();
}

export async function make(id) {
  const { dimensionsM, seats } = auditoriumLibrary.find(item => item.id === id);
  const curved = id.includes('-arc-');
  const source = seats ? bank(seats, curved) : id.endsWith('lectern') ? lectern() : stage(id.endsWith('steps'));
  const model = batch(source, dimensionsM);
  const bytes = await new GLTFExporter().parseAsync(model, { binary: true });
  const { scene } = await new GLTFLoader().parseAsync(bytes, '');
  const box = new T.Box3().setFromObject(scene, true);
  const size = box.getSize(new T.Vector3()).toArray();
  if (Math.abs(box.min.y) > 1e-5 || size.some((d, i) => !(Math.abs(d - dimensionsM[i]) < 1e-5))) {
    throw new Error('Incorrect bounds for ' + id);
  }
  const png = thumbnail(scene, box, curved);
  const glb = await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(new Blob([bytes]));
  });
  return { glb, png, triangles: model.children.reduce((n, m) => n + m.geometry.index.count / 3, 0) };
}
