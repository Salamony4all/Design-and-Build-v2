// features/auth/auth-session.ts
// The signed-in user. Design & Build uses the same accounts as BOQ Flow (one
// Supabase project, email and password, open sign-up), with its own sign-in on
// its own address: the session is kept in this browser under 'dbflow-auth'.
//
// Design & Build's server needs no token. The account keeps the user's AI
// providers and keys, so they follow the user to any device
// (features/providers/account-provider-sync.ts).
//
// Settings come from the build: NEXT_PUBLIC_SUPABASE_URL and
// NEXT_PUBLIC_SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY). Both
// are public values. Without them sign-in is hidden and the app works as before.

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getEphemeralEmbedSync } from '../embed/embed-bridge';

/** The user came back from a password-reset link and should choose a new password. */
export const RECOVERY_EVENT = 'db:password-recovery';
/** Something asks for the sign-in dialog (detail: { reason?: string }). */
export const OPEN_SIGN_IN_EVENT = 'db:open-sign-in';

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const SUPABASE_KEY = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();

let client: SupabaseClient | null = null;
let clientPromise: Promise<SupabaseClient> | null = null;
let user: User | null = null;
const listeners = new Set<(u: User | null) => void>();

const notify = () => {
  for (const fn of listeners) {
    try {
      fn(user);
    } catch {
      /* a listener's own problem */
    }
  }
};

/** True when this build has the sign-in settings. */
export function authConfigured(): boolean {
  return SUPABASE_URL.length > 0 && SUPABASE_KEY.length > 0 && typeof window !== 'undefined';
}

/** The Supabase client, created on first use (and the saved session restored). */
export function authClient(): Promise<SupabaseClient> {
  if (client) return Promise.resolve(client);
  if (!clientPromise) {
    clientPromise = (async () => {
      if (!authConfigured()) throw new Error('Sign-in is not set up for this app.');
      const { createClient } = await import('@supabase/supabase-js');
      const c = createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'dbflow-auth' },
      });
      const { data } = await c.auth.getSession();
      user = data?.session?.user ?? null;
      c.auth.onAuthStateChange((event, session) => {
        user = session?.user ?? null;
        notify();
        if (event === 'PASSWORD_RECOVERY' && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(RECOVERY_EVENT));
        }
      });
      client = c;
      notify();
      return c;
    })().catch((e) => {
      clientPromise = null;
      throw e;
    });
  }
  return clientPromise;
}

export const currentUser = (): User | null => user;

/** The signed-in user's access token, or null. BOQ Flow's API takes it (the two apps share accounts). */
export async function accessToken(): Promise<string | null> {
  if (!authConfigured()) return getEphemeralEmbedSync()?.token ?? null;
  try {
    const c = await authClient();
    const { data } = await c.auth.getSession();
    return data?.session?.access_token ?? getEphemeralEmbedSync()?.token ?? null;
  } catch {
    return getEphemeralEmbedSync()?.token ?? null;
  }
}

/** Calls `fn(user)` now and on every change; returns how to stop. */
export function onUserChange(fn: (u: User | null) => void): () => void {
  listeners.add(fn);
  fn(user);
  return () => {
    listeners.delete(fn);
  };
}

// Whether the header's sign-in button is on the page (not inside BOQ Flow's
// embed, which has its own sign-in), so AI Studio only offers what works.
let signInUi = false;
export const hasSignInUi = (): boolean => signInUi;
export function setSignInUi(on: boolean): void {
  signInUi = on;
}

/** Opens the sign-in dialog from anywhere (AI Studio's "Sign in" link). */
export function openSignIn(reason?: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_SIGN_IN_EVENT, { detail: { reason } }));
}

export async function signIn(email: string, password: string): Promise<User | null> {
  const c = await authClient();
  const { data, error } = await c.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
  return data.user;
}

/** The project may ask new users to confirm their email before the first sign-in. */
export async function signUp(email: string, password: string): Promise<{ user: User | null; needsConfirmation: boolean }> {
  const c = await authClient();
  const { data, error } = await c.auth.signUp({
    email: email.trim(),
    password,
    options: { emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined },
  });
  if (error) throw error;
  return { user: data.user, needsConfirmation: !data.session };
}

export async function sendPasswordReset(email: string): Promise<void> {
  const c = await authClient();
  const { error } = await c.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
  });
  if (error) throw error;
}

export async function setNewPassword(password: string): Promise<void> {
  const c = await authClient();
  const { error } = await c.auth.updateUser({ password });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  const c = await authClient();
  await c.auth.signOut();
}

/** Plain words for the sign-in errors people actually meet. */
export function friendlyAuthError(err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? err ?? '');
  if (/invalid login/i.test(msg)) return 'Email or password is not right.';
  if (/not confirmed/i.test(msg)) return 'Confirm your email first: open the link we sent you.';
  if (/already registered|already exists/i.test(msg)) return 'An account already uses this email: sign in instead.';
  if (/failed to fetch|network/i.test(msg)) return 'Could not reach the sign-in service. Check the connection and try again.';
  return msg || 'Something went wrong. Try again.';
}
