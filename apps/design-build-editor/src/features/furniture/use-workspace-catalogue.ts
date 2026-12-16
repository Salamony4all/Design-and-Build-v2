'use client';

import { useEffect, useMemo, useState } from 'react';
import { fetchCustomGlbModels, getCachedCustomGlbModels, onCustomGlbModelsChange } from './custom-glb-store';
import { workspaceCatalogue, filterWorkspaceCatalogue, type WorkspaceLibraryCategory } from './workspace-library-catalog';

export function useWorkspaceCatalogue(category: WorkspaceLibraryCategory | 'all', query: string) {
  const [uploads, setUploads] = useState(getCachedCustomGlbModels);
  const [family, setFamily] = useState('');
  useEffect(() => {
    const unsubscribe = onCustomGlbModelsChange(setUploads);
    void fetchCustomGlbModels();
    return unsubscribe;
  }, []);
  const items = useMemo(() => workspaceCatalogue(uploads), [uploads]);
  const familyOptions = useMemo(() => [...new Set(items.flatMap(m => m.family ? [m.family] : []))].sort(), [items]);
  const filtered = useMemo(() => filterWorkspaceCatalogue(items, category, query, family),
    [items, category, query, family]);
  return { uploads, items, filtered, family, setFamily, familyOptions };
}
