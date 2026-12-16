import type { WorkspaceLibraryCategory } from './workspace-library-catalog';

export const families = ['NOVA Wood','PLANA','ARQUS','NOVA A','NOVA U','NOVA O','NOVA','MOTION','COMBUS','UNI','MODUS'];
export const modelTypes: Partial<Record<WorkspaceLibraryCategory,string[]>> = {
  meeting:['meeting-table','boardroom-table','conference-table','chair'],
  workstations:['workstation','desk','l-desk','screen','task-chair'],
  support:['cabinet','credenza','pedestal','screen','storage'],
  lounges:['sofa','armchair','coffee-table','side-table'],
  cubicles:['booth','workstation','screen'],
  beddings:['bed','wardrobe'], retail:['display','cabinet'], kiosks:['retail-kiosk','reception-counter'],
};

export function suggestModel(name: string) {
  const text = name.replace(/\.[^.]+$/, '').replace(/[+_.-]+/g,' ').trim().toUpperCase();
  const family = /\bCNM\w{3}\b/.test(text) ? 'NOVA Wood' : /\bCPM\w{3}\b/.test(text) ? 'PLANA' :
    /\bCAQ\w{3}\b/.test(text) ? 'ARQUS' : /\bD(?:NA|NL|NR|NS|2S|4S)\w{3} A\b/.test(text) ? 'NOVA A' :
    /\bDQF ?141\b/.test(text) ? 'NOVA U' : families.find(f => (' '+text+' ').includes(' '+f.toUpperCase()+' ')) || '';
  let category: WorkspaceLibraryCategory = 'custom';
  let subtype = '';
  if (/CABINET|CREDENZA|STORAGE|SERVICE UNIT|DQF ?141|DIVIDER PLASTIC/.test(text) || ['UNI','COMBUS'].includes(family)) {
    category='support'; subtype='cabinet';
  } else if (/CHAIR/.test(text)) {
    category='workstations'; subtype='task-chair';
  } else if (/MEETING|CONFERENCE|BOARDROOM|\b(CNM|CPM|CAQ)\w{3}\b/.test(text) || family==='PLANA' || family==='ARQUS') {
    category='meeting'; subtype='meeting-table';
  } else if (/SCREEN|DIVIDER|MODUS/.test(text)) {
    category='workstations'; subtype='screen';
  } else if (/BENCH|DESK|WORKSTATION/.test(text) || family.startsWith('NOVA') || family==='MOTION') {
    category='workstations'; subtype=/CORNER|CRESCENT|\bDN[LR]/.test(text) ? 'l-desk' : 'workstation';
  }
  return {family,category,subtype};
}

export async function convertModel(file: File, unit: string): Promise<File> {
  if (!file.size || file.size > 25*1024*1024) throw Error('Choose a nonempty file up to 25 MB.');
  const type = file.name.split('.').pop()?.toLowerCase();
  if (type === 'glb') return file;
  if (!type || !['skp','3ds','obj','stl','zip'].includes(type)) throw Error('Unsupported model format.');
  const bytes = await file.arrayBuffer();
  return new Promise((resolve,reject) => {
    const worker = new Worker('/model-import/model.worker.js');
    const stop = () => { clearTimeout(timer); worker.terminate(); };
    const fail = (message: string) => { stop(); reject(Error(message)); };
    const timer = setTimeout(() => fail('Conversion timed out. Try a smaller model.'), 90000);
    worker.onerror = () => fail('Conversion worker failed. Reload the editor and retry.');
    worker.onmessage = ({data}) => {
      if (!data.output) return fail(data.error || 'Unable to convert this file.');
      stop();
      resolve(new File([data.output], file.name.replace(/\.[^.]+$/, '.glb'), {type:'model/gltf-binary'}));
    };
    worker.postMessage({bytes,type,unit},[bytes]);
  });
}
