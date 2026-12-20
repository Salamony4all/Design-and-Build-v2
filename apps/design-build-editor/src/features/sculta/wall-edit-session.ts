import { useLayoutEffect, type MutableRefObject } from 'react';

// Done belongs to the visible editor. A nested canvas temporarily owns it
// instead of the dimensions form behind it.
type Done = (close: () => void) => Promise<void>;
export type WallDoneRef = MutableRefObject<Done | null>;

export function useWallDone(ref?: WallDoneRef, save?: Done) {
  useLayoutEffect(() => {
    if (!ref || !save) return;
    ref.current = save;
    return () => {
      if (ref.current === save) ref.current = null;
    };
  }, [ref, save]);
}

// Each request owns a unique token. A late completion cannot clear a newer
// request, even if the user starts it immediately after cancelling.
export function wallEditRequests() {
  let current: symbol | undefined;
  return {
    begin() {
      if (current) return;
      const job = Symbol('wall edit');
      current = job;
      return {
        isCurrent: () => current === job,
        finish() {
          if (current === job) current = undefined;
        },
      };
    },
    cancel() {
      current = undefined;
    },
  };
}
