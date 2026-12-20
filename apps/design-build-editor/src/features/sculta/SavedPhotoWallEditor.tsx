import { useEffect, useRef, useState } from 'react';
import { openSavedPhotoWall, recompileScultaItemNode } from './compile-sculta-client';
import { WallDesignCanvas } from './WallDesignCanvas';
import type { WallDraft } from './wall-transform';
import styles from './FeatureWallStudio.module.css';

export function SavedPhotoWallEditor({
  itemId,
  onClose,
  onInvalidate,
}: {
  itemId: string;
  onClose: () => void;
  onInvalidate?: () => void;
}) {
  const [session] = useState(() => {
    try {
      return openSavedPhotoWall(itemId);
    } catch (error) {
      return error instanceof Error ? error : new Error('Could not open this wall.');
    }
  });
  const [draft, setDraft] = useState<WallDraft | null>(session instanceof Error ? null : session.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );

  async function save() {
    if (!draft || session instanceof Error || active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await recompileScultaItemNode(itemId, {
        photoWall: draft.photo,
        params: draft.params,
        expectedNode: session.node,
        expectedWall: session.revision,
        isCurrent: () => active.current,
        onInvalidate,
      });
      if (!result) throw new Error('The wall is no longer available.');
      if (active.current) onClose();
    } catch (err) {
      if (active.current) {
        setError(err instanceof Error ? err.message : 'Could not save wall changes.');
        setBusy(false);
      }
    } finally {
      active.current = false;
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
          <button type="button" className={styles.primary} disabled={!draft || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save changes'}
          </button>
          <button
            type="button"
            className="db-wall-chip"
            onClick={() => {
              active.current = false;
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
