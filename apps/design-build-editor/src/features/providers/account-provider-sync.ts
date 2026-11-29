// features/providers/account-provider-sync.ts
// AI providers and keys saved to the signed-in account, so they follow the user
// to any device. The browser registry (browser-provider-store.ts) stays the
// working copy that requests read from; this keeps it and the account in step:
//
//   - signing in loads the account's providers into this browser and saves any
//     this browser had that the account lacks (same key under another id: kept once);
//   - while signed in, every change in AI Studio is saved to the account;
//   - signing out from the app forgets the keys in this browser once the
//     account has them (a signed-out session elsewhere leaves them alone).
//
// The account copy lives in Supabase Vault through three functions
// (save_ai_providers / load_ai_providers / delete_ai_providers), callable only
// by a signed-in user and only for their own row.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  PROVIDERS_CHANGED_EVENT,
  emptyRegistry,
  loadBrowserRegistry,
  saveBrowserRegistry,
  type BrowserRegistry,
  type ModelRef,
  type ProviderKind,
  type ProviderType,
  type StoredParameter,
  type StoredProvider,
} from './browser-provider-store';
import { authClient, onUserChange, signOut } from '../auth/auth-session';

export const ACCOUNT_APP = 'design-build';

export type AccountSyncStatus = 'off' | 'loading' | 'saving' | 'saved' | 'unavailable' | 'error';
export interface AccountSyncState {
  status: AccountSyncStatus;
  message?: string;
}

// ---------------------------------------------------------------- pure parts

const KINDS: ProviderKind[] = ['chat', 'extraction', 'render'];
const TYPES: ProviderType[] = ['gemini', 'openai-compatible'];

function apiKeyOf(p: StoredProvider): string {
  return p.parameters.find((x) => x.key === 'apiKey')?.value ?? '';
}

/** The same key for the same service, whatever the provider's id. */
function sameKey(p: StoredProvider): string {
  return `${p.kind}|${p.providerType}|${p.baseUrl ?? ''}|${apiKeyOf(p)}`;
}

/** A registry read back from the account, reduced to well-formed providers (null if unusable). */
export function sanitizeRegistry(raw: unknown): BrowserRegistry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.providers)) return null;
  const providers: StoredProvider[] = [];
  for (const item of r.providers) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (typeof p.id !== 'string' || !p.id || typeof p.label !== 'string') continue;
    if (!KINDS.includes(p.kind as ProviderKind) || !TYPES.includes(p.providerType as ProviderType)) continue;
    const parameters: StoredParameter[] = Array.isArray(p.parameters)
      ? (p.parameters as unknown[])
          .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
          .filter((x) => typeof x.key === 'string' && typeof x.value === 'string')
          .map((x) => ({
            key: String(x.key),
            label: typeof x.label === 'string' ? x.label : String(x.key),
            value: String(x.value),
            ...(x.secret === true ? { secret: true } : {}),
          }))
      : [];
    providers.push({
      id: p.id,
      kind: p.kind as ProviderKind,
      label: p.label,
      providerType: p.providerType as ProviderType,
      ...(typeof p.baseUrl === 'string' && p.baseUrl ? { baseUrl: p.baseUrl } : {}),
      parameters,
      enabled: p.enabled !== false,
      ...(Array.isArray(p.customModels) ? { customModels: (p.customModels as unknown[]).map(String) } : {}),
      ...(p.verificationStatus === 'UNTESTED' || p.verificationStatus === 'VERIFIED' || p.verificationStatus === 'TEST_FAILED'
        ? { verificationStatus: p.verificationStatus }
        : {}),
    });
  }
  const ref = (v: unknown): ModelRef | null => {
    if (!v || typeof v !== 'object') return null;
    const m = v as Record<string, unknown>;
    return typeof m.providerId === 'string' && typeof m.modelId === 'string' ? { providerId: m.providerId, modelId: m.modelId } : null;
  };
  return {
    providers,
    activeChatModel: ref(r.activeChatModel),
    activeExtractionModel: ref(r.activeExtractionModel),
    activeRenderProvider: ref(r.activeRenderProvider),
  };
}

/**
 * The account's providers, plus those only this browser has. The account wins
 * for the same id; a browser provider holding a key the account already has
 * (under another id) is dropped and its model choices point at the account's.
 */
export function mergeRegistries(account: BrowserRegistry, local: BrowserRegistry): BrowserRegistry {
  const providers = account.providers.map((p) => ({ ...p, parameters: p.parameters.map((x) => ({ ...x })) }));
  const ids = new Set(providers.map((p) => p.id));
  const byKey = new Map<string, string>();
  for (const p of providers) if (apiKeyOf(p)) byKey.set(sameKey(p), p.id);
  const renamed = new Map<string, string>();
  for (const p of local.providers) {
    if (ids.has(p.id)) continue;
    const twin = apiKeyOf(p) ? byKey.get(sameKey(p)) : undefined;
    if (twin) {
      renamed.set(p.id, twin);
      continue;
    }
    providers.push({ ...p, parameters: p.parameters.map((x) => ({ ...x })) });
    ids.add(p.id);
  }
  const valid = (r: ModelRef | null): ModelRef | null => {
    if (!r) return null;
    const providerId = renamed.get(r.providerId) ?? r.providerId;
    return ids.has(providerId) ? { providerId, modelId: r.modelId } : null;
  };
  return {
    providers,
    activeChatModel: valid(account.activeChatModel) ?? valid(local.activeChatModel),
    activeExtractionModel: valid(account.activeExtractionModel) ?? valid(local.activeExtractionModel),
    activeRenderProvider: valid(account.activeRenderProvider) ?? valid(local.activeRenderProvider),
  };
}

/** Plain words for a failed save or load. */
export function syncErrorState(err: unknown): AccountSyncState {
  const e = err as { code?: string; message?: string; status?: number } | null;
  const msg = String(e?.message ?? err ?? '');
  // The account functions are not on the database yet.
  if (e?.code === 'PGRST202' || e?.code === '42883' || /could not find the function|function .* does not exist/i.test(msg)) {
    return { status: 'unavailable', message: 'Saving keys to your account is not switched on yet; they stay in this browser.' };
  }
  if (/failed to fetch|network/i.test(msg)) return { status: 'error', message: 'Could not reach your account. Your keys are kept in this browser.' };
  if (e?.code === 'PGRST301' || e?.status === 401 || /jwt/i.test(msg)) {
    return { status: 'error', message: 'Sign in again to save your keys to your account. They are kept in this browser.' };
  }
  return { status: 'error', message: msg || 'Could not save to your account.' };
}

// ---------------------------------------------------------------- the sync

type Rpc = Pick<SupabaseClient, 'rpc'>;

let state: AccountSyncState = { status: 'off' };
const stateListeners = new Set<(s: AccountSyncState) => void>();
let userId: string | null = null;
let applying = false;
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Promise<void> | null = null;
/** The registry as last saved to (or loaded from) the account. */
let lastSynced: string | null = null;
let started = false;
let getClient: () => Promise<Rpc> = authClient;

function setState(next: AccountSyncState) {
  state = next;
  for (const fn of stateListeners) {
    try {
      fn(state);
    } catch {
      /* ignore */
    }
  }
}

export const accountSyncState = (): AccountSyncState => state;

export function onAccountSyncState(fn: (s: AccountSyncState) => void): () => void {
  stateListeners.add(fn);
  fn(state);
  return () => {
    stateListeners.delete(fn);
  };
}

function writeLocal(reg: BrowserRegistry) {
  applying = true;
  try {
    saveBrowserRegistry(reg);
  } finally {
    applying = false;
  }
}

async function push(reg: BrowserRegistry): Promise<void> {
  const json = JSON.stringify(reg);
  setState({ status: 'saving' });
  const c = await getClient();
  const { error } = await c.rpc('save_ai_providers', { p_app: ACCOUNT_APP, p_registry: reg });
  if (error) {
    setState(syncErrorState(error));
    return;
  }
  lastSynced = json;
  setState({ status: 'saved' });
}

async function pull(forUser: string): Promise<void> {
  setState({ status: 'loading' });
  try {
    const c = await getClient();
    const { data, error } = await c.rpc('load_ai_providers', { p_app: ACCOUNT_APP });
    if (error) {
      setState(syncErrorState(error));
      return;
    }
    if (userId !== forUser) return; // signed out (or switched) meanwhile
    const local = loadBrowserRegistry();
    const account = data && typeof data === 'object' ? sanitizeRegistry((data as { registry?: unknown }).registry) : null;
    const merged = account ? mergeRegistries(account, local) : local;
    const mergedJson = JSON.stringify(merged);
    if (mergedJson !== JSON.stringify(local)) writeLocal(merged);
    if (account && JSON.stringify(account) === mergedJson) {
      lastSynced = mergedJson;
      setState({ status: 'saved' });
    } else if (account || merged.providers.length > 0) {
      await push(merged);
    } else {
      lastSynced = mergedJson; // a new account and an empty browser: nothing to save yet
      setState({ status: 'saved' });
    }
  } catch (e) {
    setState(syncErrorState(e));
  }
}

function schedulePush() {
  if (!userId || applying || state.status === 'unavailable') return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    pending = push(loadBrowserRegistry()).catch((e) => setState(syncErrorState(e)));
  }, 700);
}

/** Saves a change still waiting for its turn. */
export async function flushAccountProviders(): Promise<void> {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
    if (userId && state.status !== 'unavailable') pending = push(loadBrowserRegistry()).catch((e) => setState(syncErrorState(e)));
  }
  if (pending) await pending;
}

/**
 * Sign out from the app. Once the account holds this browser's providers, they
 * are forgotten here, so the next person on this device does not get the keys.
 */
export async function signOutAndForgetKeys(): Promise<{ forgot: boolean }> {
  await flushAccountProviders().catch(() => {});
  const local = loadBrowserRegistry();
  const saved = lastSynced !== null && lastSynced === JSON.stringify(local);
  await signOut();
  if (saved && local.providers.length > 0) {
    writeLocal(emptyRegistry());
    return { forgot: true };
  }
  return { forgot: false };
}

/** Starts the sync once per page; returns how to stop it. */
export function startAccountProviderSync(): () => void {
  if (started || typeof window === 'undefined') return () => {};
  started = true;
  const onChange = () => schedulePush();
  window.addEventListener(PROVIDERS_CHANGED_EVENT, onChange);
  const stopUser = onUserChange((u) => {
    const id = u?.id ?? null;
    if (id === userId) return;
    userId = id;
    lastSynced = null;
    if (id) {
      // Not inside Supabase's auth callback: its lock is held until it returns.
      setTimeout(() => {
        void pull(id);
      }, 0);
    } else {
      setState({ status: 'off' });
    }
  });
  authClient().catch(() => setState({ status: 'off' }));
  return () => {
    started = false;
    window.removeEventListener(PROVIDERS_CHANGED_EVENT, onChange);
    stopUser();
  };
}

/** Tests only: a fake client and a clean slate. */
export function __setAccountSyncClientForTests(next: (() => Promise<Rpc>) | null): void {
  getClient = next ?? authClient;
  state = { status: 'off' };
  userId = null;
  lastSynced = null;
  applying = false;
  pending = null;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = null;
}

/** Tests only: run a sign-in load for this user id. */
export async function __pullForTests(forUser: string): Promise<void> {
  userId = forUser;
  await pull(forUser);
}
