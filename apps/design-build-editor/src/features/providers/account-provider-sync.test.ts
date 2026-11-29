// AI providers saved to the signed-in account: what signing in loads and saves,
// what a change saves, and what signing out forgets in this browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/auth-session', () => ({
  authClient: vi.fn(async () => {
    throw new Error('not in tests');
  }),
  onUserChange: vi.fn(() => () => {}),
  signOut: vi.fn(async () => {}),
}));

import {
  __pullForTests,
  __setAccountSyncClientForTests,
  accountSyncState,
  flushAccountProviders,
  mergeRegistries,
  sanitizeRegistry,
  signOutAndForgetKeys,
  syncErrorState,
} from './account-provider-sync';
import { STORAGE_KEY, emptyRegistry, loadBrowserRegistry, saveBrowserRegistry, type BrowserRegistry, type StoredProvider } from './browser-provider-store';

const KEY_A = 'fake-key-aaaa-not-real';
const KEY_B = 'fake-key-bbbb-not-real';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    key: (i) => Array.from(m.keys())[i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

function provider(id: string, key: string, extra: Partial<StoredProvider> = {}): StoredProvider {
  return {
    id,
    kind: 'extraction',
    label: `Gemini ${id}`,
    providerType: 'gemini',
    parameters: [{ key: 'apiKey', label: 'API Key', value: key, secret: true }],
    enabled: true,
    customModels: ['gemini-2.5-pro'],
    ...extra,
  };
}

function registry(providers: StoredProvider[], extraction: string | null = null): BrowserRegistry {
  return {
    providers,
    activeChatModel: null,
    activeExtractionModel: extraction ? { providerId: extraction, modelId: 'gemini-2.5-pro' } : null,
    activeRenderProvider: null,
  };
}

/** A stand-in for the Supabase client: the account's saved registry, in memory. */
function fakeAccount(initial: BrowserRegistry | null, opts: { missingFunctions?: boolean } = {}) {
  let saved: BrowserRegistry | null = initial;
  const calls: string[] = [];
  const rpc = vi.fn(async (fn: string, args: { p_app: string; p_registry?: BrowserRegistry }) => {
    calls.push(fn);
    if (opts.missingFunctions) return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.load_ai_providers' } };
    expect(args.p_app).toBe('design-build');
    if (fn === 'load_ai_providers') return { data: saved ? { registry: saved, updatedAt: '2026-11-29T00:00:00Z' } : null, error: null };
    if (fn === 'save_ai_providers') {
      saved = JSON.parse(JSON.stringify(args.p_registry));
      return { data: '2026-11-29T00:00:01Z', error: null };
    }
    return { data: null, error: { message: 'unknown' } };
  });
  return { client: { rpc } as never, saved: () => saved, calls };
}

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: memoryStorage() });
});

afterEach(() => {
  __setAccountSyncClientForTests(null);
  vi.unstubAllGlobals();
});

describe('mergeRegistries', () => {
  it('keeps the account version of a provider and adds the ones only this browser has', () => {
    const account = registry([provider('bprov_1', KEY_A, { label: 'From the account' })], 'bprov_1');
    const local = registry([provider('bprov_1', KEY_A, { label: 'Old name here' }), provider('bprov_2', KEY_B)], 'bprov_2');
    const merged = mergeRegistries(account, local);
    expect(merged.providers.map((p) => p.id)).toEqual(['bprov_1', 'bprov_2']);
    expect(merged.providers[0].label).toBe('From the account');
    expect(merged.activeExtractionModel?.providerId).toBe('bprov_1');
  });

  it('keeps one copy of a key saved on two devices, and points the choices at it', () => {
    const account = registry([provider('bprov_phone', KEY_A)]);
    const local = registry([provider('bprov_laptop', KEY_A)], 'bprov_laptop');
    const merged = mergeRegistries(account, local);
    expect(merged.providers.map((p) => p.id)).toEqual(['bprov_phone']);
    expect(merged.activeExtractionModel).toEqual({ providerId: 'bprov_phone', modelId: 'gemini-2.5-pro' });
  });

  it('drops a choice whose provider is gone', () => {
    const merged = mergeRegistries(registry([], 'bprov_gone'), registry([]));
    expect(merged.activeExtractionModel).toBeNull();
  });
});

describe('sanitizeRegistry', () => {
  it('keeps well-formed providers and drops the rest', () => {
    const r = sanitizeRegistry({
      providers: [provider('bprov_ok', KEY_A), { id: 'x', kind: 'nope', label: 'bad', providerType: 'gemini' }, null, 'junk'],
      activeExtractionModel: { providerId: 'bprov_ok', modelId: 'm' },
      activeChatModel: { providerId: 3 },
    });
    expect(r?.providers.map((p) => p.id)).toEqual(['bprov_ok']);
    expect(r?.providers[0].parameters[0]).toEqual({ key: 'apiKey', label: 'API Key', value: KEY_A, secret: true });
    expect(r?.activeExtractionModel).toEqual({ providerId: 'bprov_ok', modelId: 'm' });
    expect(r?.activeChatModel).toBeNull();
  });

  it('refuses something that is not a registry', () => {
    expect(sanitizeRegistry(null)).toBeNull();
    expect(sanitizeRegistry([])).toBeNull();
    expect(sanitizeRegistry({ providers: 'x' })).toBeNull();
  });
});

describe('syncErrorState', () => {
  it('says plainly when the account functions are not on the database yet', () => {
    expect(syncErrorState({ code: 'PGRST202', message: 'Could not find the function' }).status).toBe('unavailable');
    expect(syncErrorState(new Error('Failed to fetch')).message).toMatch(/kept in this browser/);
    expect(syncErrorState({ code: 'PGRST301', message: 'JWT expired' }).message).toMatch(/Sign in again/);
  });
});

describe('signing in', () => {
  it('loads the account providers into this browser and saves the ones it lacked', async () => {
    saveBrowserRegistry(registry([provider('bprov_local', KEY_B)], 'bprov_local'));
    const acc = fakeAccount(registry([provider('bprov_acc', KEY_A)], 'bprov_acc'));
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    expect(loadBrowserRegistry().providers.map((p) => p.id)).toEqual(['bprov_acc', 'bprov_local']);
    expect(loadBrowserRegistry().activeExtractionModel?.providerId).toBe('bprov_acc');
    expect(acc.saved()?.providers.map((p) => p.id)).toEqual(['bprov_acc', 'bprov_local']);
    expect(accountSyncState().status).toBe('saved');
  });

  it('does not save again when the browser already matches the account', async () => {
    const same = registry([provider('bprov_acc', KEY_A)], 'bprov_acc');
    saveBrowserRegistry(same);
    const acc = fakeAccount(same);
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    expect(acc.calls).toEqual(['load_ai_providers']);
    expect(accountSyncState().status).toBe('saved');
  });

  it('saves nothing for a new account and an empty browser', async () => {
    const acc = fakeAccount(null);
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    expect(acc.calls).toEqual(['load_ai_providers']);
    expect(acc.saved()).toBeNull();
  });

  it('keeps the keys in this browser when the account functions are missing', async () => {
    saveBrowserRegistry(registry([provider('bprov_local', KEY_B)]));
    const acc = fakeAccount(null, { missingFunctions: true });
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    expect(accountSyncState().status).toBe('unavailable');
    expect(loadBrowserRegistry().providers.map((p) => p.id)).toEqual(['bprov_local']);
  });
});

describe('signing out', () => {
  it('forgets the keys in this browser once the account has them', async () => {
    saveBrowserRegistry(registry([provider('bprov_local', KEY_B)]));
    const acc = fakeAccount(null);
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    expect(acc.saved()?.providers).toHaveLength(1);
    const res = await signOutAndForgetKeys();
    expect(res.forgot).toBe(true);
    expect(loadBrowserRegistry()).toEqual(emptyRegistry());
  });

  it('keeps the keys when they could not be saved to the account', async () => {
    saveBrowserRegistry(registry([provider('bprov_local', KEY_B)]));
    const acc = fakeAccount(null, { missingFunctions: true });
    __setAccountSyncClientForTests(async () => acc.client);
    await __pullForTests('user-1');
    await flushAccountProviders();
    const res = await signOutAndForgetKeys();
    expect(res.forgot).toBe(false);
    expect(JSON.parse(String((window as unknown as { localStorage: Storage }).localStorage.getItem(STORAGE_KEY))).providers).toHaveLength(1);
  });
});
