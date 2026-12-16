import * as THREE from 'three';
import parts from './dqf141.json';

// NARBUTAS_NOVA_U_divider_plastic.skp, measured in mm. Each SketchUp face had
// two coincident skins. Keep one, with both sides visible, including the lock.
export function serviceReturn(length: number, facing: -1 | 1, material: THREE.Material) {
  const cabinet = new THREE.Group();
  cabinet.name = 'service-unit';
  const finish = material.clone();
  finish.side = THREE.DoubleSide;
  const body = new THREE.Group();
  body.name = 'DQF-141';
  const names = ['back','bottom','shelf-open','shelf-closed','divider','top','left','right','feet','door'];
  for (const [part,{points,faces}] of parts.entries()) {
    const geometry = new THREE.BufferGeometry();
    const positions: number[] = [];
    for (const index of faces) {
      const i = index * 3;
      positions.push(points[i]/1000,points[i+1]/1000,points[i+2]/1000);
    }
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.computeVertexNormals();
    const panel = new THREE.Mesh(geometry,finish);
    panel.name = 'cabinet-' + names[part];
    body.add(panel);
  }
  body.scale.x = Math.min(1.382,length)/1.382;
  body.rotation.y = facing * Math.PI/2;
  cabinet.add(body);
  return cabinet;
}
