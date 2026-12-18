import type { SheetList, SheetSummary } from './PageChooser';

export type SheetFile = { page: number; name: string; bytes: Uint8Array; simplified?: boolean; cached?: Blob; failed?: boolean; visited?: boolean };
type Reply = { status?: string; count?: number; preview?: Omit<SheetSummary, 'thumbnail'> & { thumbnail?: Blob }; bytes?: Uint8Array; simplified?: boolean; error?: string };

export async function prepareSheets(name: string, bytes: Uint8Array,
  choose: (list: SheetList) => Promise<number[] | null>,
  progress: (message: string) => void): Promise<SheetFile[] | null> {
  const worker = new Worker('/pdf-pages.worker.js?v=3', { type: 'module' });
  const pages: SheetSummary[] = [];
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  try {
    // One outstanding operation per worker. The full document never leaves the browser.
    const request = (data: object) => {
      let timer: ReturnType<typeof setTimeout>;
      return new Promise<Reply>((resolve, reject) => {
      let count = 0;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('The PDF reader stopped responding. Please select the PDF again.')), 60000);
      };
      arm();
      worker.onerror = () => reject(new Error('PDF reader failed to load. Reload and try again.'));
      worker.onmessageerror = () => reject(new Error('Could not read the PDF preview. Please retry.'));
      worker.onmessage = ({ data: reply }: MessageEvent<Reply>) => {
        arm();
        if (reply.status) return progress(reply.status);
        if (reply.error) return reject(new Error(reply.error));
        if (reply.bytes) return resolve(reply);
        if (reply.count) {
          count = reply.count;
          if (count > 1) progress(`Previewing sheet 1 of ${count}…`);
        }
        if (reply.preview) {
          const {thumbnail, ...sheet} = reply.preview;
          pages.push({...sheet, thumbnail: thumbnail ? URL.createObjectURL(thumbnail) : ''});
          if (pages.length < count) progress(`Previewing sheet ${pages.length + 1} of ${count}…`);
        }
        if (count === 1 || pages.length === count) resolve({ count });
      };
      worker.postMessage(data);
      }).finally(() => clearTimeout(timer));
    };
    const {count} = await request({file: new Blob([bytes as BlobPart])});
    if (count === 1 && (local || bytes.length <= 4400000)) return [{page: 1, name, bytes}];
    const selected = count === 1 ? [1] : await choose({
      pageCount: pages.length, shown: pages.length, pages, suggested: pages.find(p=>p.likely)?.page ?? 1,
      // Keep hover responses separate from the selected sheet's extraction.
      detail(page, show) {
        const {port1, port2} = new MessageChannel();
        port1.onmessage = ({data}) => {
          if (data instanceof Blob) show(data);
          port1.close();
        };
        worker.postMessage({page, detailPort:port2}, [port2]);
        return () => port1.close();
      },
    });
    if (!selected) return null;
    const result: SheetFile[] = [];
    for (const page of selected) {
      progress(`Preparing sheet ${page}…`);
      const sheet = await request({page});
      if (!sheet.bytes || (!local && sheet.bytes.length > 4400000)) {
        throw new Error(`Sheet ${page} exceeds the upload limit on its own. Export a lighter vector PDF or run locally.`);
      }
      result.push({page, bytes: sheet.bytes, simplified: sheet.simplified,
        name: count === 1 ? name : name.replace(/\.pdf$/i,'') + ' - sheet ' + page + '.pdf'});
    }
    return result;
  } finally {
    worker.terminate();
    for (const p of pages) if (p.thumbnail) URL.revokeObjectURL(p.thumbnail);
  }
}
