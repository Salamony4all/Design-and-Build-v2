import JSZip from 'jszip';
import { buildInstancedScene, toInstancedGLB } from 'openskp';
import { Box3, Group, LoadingManager, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// The worker is single-use. Termination frees the native heap and any image buffers.
self.onmessage = async ({data: {bytes, type, unit}}) => {
  try {
    const maps = new Map();
    const basename = path => path.split(/[\\/]/).pop().toLowerCase();
    if (type === 'zip') {
      const zip = await JSZip.loadAsync(bytes);
      const entries = Object.values(zip.files).filter(f => !f.dir && !f.name.startsWith('__MACOSX/'));
      const sources = entries.filter(f => /\.(skp|3ds|obj|stl)$/i.test(f.name));
      if (sources.length !== 1) throw Error('Use a ZIP with one SKP, 3DS, OBJ or STL file and its textures.');
      let remaining = 64*1024*1024;
      const unpack = entry => new Promise((resolve,reject) => {
        const stream = entry.internalStream('uint8array');
        const chunks = [];
        stream.on('data', chunk => {
          remaining -= chunk.length;
          if (remaining < 0) { stream.pause(); reject(Error('Uncompressed model exceeds 64 MB.')); return; }
          chunks.push(chunk);
        }).on('error',reject).on('end',async()=>resolve(await new Blob(chunks).arrayBuffer())).resume();
      });
      type = basename(sources[0].name).split('.').pop();
      bytes = await unpack(sources[0]);
      for (const entry of entries.filter(f => /\.(jpe?g|png|mtl)$/i.test(f.name))) {
        maps.set(basename(entry.name), new Uint8Array(await unpack(entry)));
      }
    }
    let glb;
    if (type === 'skp') {
      glb = toInstancedGLB(buildInstancedScene(bytes), {textures:true});
    } else {
      importScripts('/model-import/assimpjs.js');
      const ai = await self.assimpjs({locateFile: name => '/model-import/' + name});
      const files = new ai.FileList();
      files.AddFile('source.' + type, new Uint8Array(bytes));
      for (const [name,content] of maps) if (name.endsWith('.mtl')) files.AddFile(name,content);
      const result = ai.ConvertFileList(files,'glb2');
      if (!result.IsSuccess() || !result.FileCount()) throw Error('Unable to read this ' + type.toUpperCase() + ' file.');
      glb = result.GetFile(0).GetContent().slice();
    }
    // External material maps are unavailable for standalone uploads. Never fetch paths from a model.
    const manager = new LoadingManager();
    manager.setURLModifier(url => {
      if (/^(blob:|data:image\/)/i.test(url)) return url;
      const key = basename(url);
      const tex = maps.get(key);
      if (tex) return URL.createObjectURL(new Blob([tex],{type:key.endsWith('png')?'image/png':'image/jpeg'}));
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    });
    const model = await new GLTFLoader(manager).parseAsync(glb.slice().buffer,'');
    const scene = model.scene;
    if (type === 'stl') scene.rotation.x = -Math.PI/2;
    const bounds = new Box3().setFromObject(scene,true);
    const size = bounds.getSize(new Vector3());
    const max = Math.max(size.x,size.y,size.z);
    if (!Number.isFinite(max) || max <= 0) throw Error('No usable geometry in this model.');
    // The supplied 3DS packs use both millimetres and a 0.0254 master scale.
    const scale = type === 'skp' ? 1 : ({mm:.001, cm:.01, m:1, in:.0254})[unit] ??
      (type === '3ds' && max < .25 ? 1/.0254 : max > 500 ? .001 : max > 15 ? .01 : 1);
    const center = bounds.getCenter(new Vector3());
    scene.scale.multiplyScalar(scale);
    scene.position.set(-center.x*scale,-bounds.min.y*scale,-center.z*scale);
    const merged = new Map();
    scene.traverse(obj => {
      if (!obj.isMesh || type === 'skp') return;
      if (!merged.has(obj.geometry)) merged.set(obj.geometry,mergeVertices(obj.geometry,.0000001));
      obj.geometry = merged.get(obj.geometry);
    });
    // Scene transforms are omitted by GLTFExporter. Export a nested root instead.
    const root = new Group();
    root.add(scene);
    const output = await new GLTFExporter().parseAsync(root,{binary:true, maxTextureSize:2048});
    self.postMessage({output},[output]);
  } catch (error) {
    self.postMessage({error: error?.message || 'Unable to convert the selected model.'});
  }
};
