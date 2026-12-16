import paths from './published-models.json';

// Immutable public Storage objects. The live library is still populated from custom_glb_models.
const bucket = 'https://kfrjsvqhvwaezdvsrgzw.supabase.co/storage/v1/object/public/furniture-glb/';
export function publishedModelUrl(code: string) {
  if (!Object.prototype.hasOwnProperty.call(paths, code)) throw new Error('Unpublished model ' + code);
  return bucket + paths[code as keyof typeof paths];
}
