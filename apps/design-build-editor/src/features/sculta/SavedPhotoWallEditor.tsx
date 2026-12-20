import { useLayoutEffect, useState } from 'react';
import { openSavedPhotoWall, recompileScultaItemNode } from './compile-sculta-client';
import { WallDesignCanvas } from './WallDesignCanvas';
import type { WallDraft } from './wall-transform';
import { useWallDone, wallEditRequests, type WallDoneRef } from './wall-edit-session';
import styles from './FeatureWallStudio.module.css';

export function SavedPhotoWallEditor({
  itemId,
  done,
  wallPaint,
  onClose,
  onInvalidate,
}: {
  itemId: string;
  done?: WallDoneRef;
  wallPaint?: string;
  onClose: () => void;
  onInvalidate?: () => void;
}) {
  const [session] = useState(() => {
    try {
      const opened = openSavedPhotoWall(itemId);
      opened.draft.photo.preservePaint = true;
      return opened;
    } catch (error) {
      return error instanceof Error ? error : new Error('Could not open this wall.');
    }
  });
  const [draft, setDraft] = useState<WallDraft | null>(session instanceof Error ? null : session.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requests] = useState(wallEditRequests);
  useLayoutEffect(() => requests.cancel, [requests]);
  useWallDone(done, save);

  async function save(close = onClose) {
    if (!draft || session instanceof Error) return;
    const request = requests.begin();
    if (!request) return;
    setBusy(true);
    setError('');
    try {
      const result = await recompileScultaItemNode(itemId, {
        photoWall: draft.photo,
        params: draft.params,
        expectedNode: session.node,
        expectedWall: session.revision,
        isCurrent: request.isCurrent,
        onInvalidate,
      });
      if (!result) throw new Error('The wall is no longer available.');
      if (request.isCurrent()) close();
    } catch (err) {
      if (request.isCurrent()) {
        setError(err instanceof Error ? err.message : 'Could not save wall changes.');
        setBusy(false);
      }
    } finally {
      request.finish();
    }
  }

  return (
    <section className="db-feature-expanded" aria-label="Edit saved photo wall">
      <div className={styles.wide}>
        {session instanceof Error ? (
          <p role="alert">{session.message}</p>
        ) : (
          draft && (
            <WallDesignCanvas
              host={session.host}
              wallPaint={wallPaint}
              reference={session.reference}
              value={draft}
              onChange={setDraft}
              disabled={busy}
            />
          )
        )}
        <div className={styles.controls}>
          <strong>Edit photo wall</strong>
          {error && <p role="alert">{error}</p>}
          <button type="button" className={styles.primary} disabled={!draft || busy} onClick={() => save()}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
          <button
            type="button"
            className="db-wall-chip"
            onClick={() => {
              requests.cancel();
              onClose();
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </section>
  );
}
