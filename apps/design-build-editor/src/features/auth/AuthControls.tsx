// features/auth/AuthControls.tsx
// The header's account button and the sign-in dialog, the same flow and look
// as BOQ Flow's (and the same accounts). Signed in, the button opens a small
// menu showing whether the AI keys are saved to the account, and Sign out.
// The dialog also opens from AI Studio ("Sign in to keep your keys") and after
// a password-reset link (choose a new password).

'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from '@supabase/supabase-js';
import { Cloud, CloudOff, Loader2, LogIn, LogOut, UserRound } from 'lucide-react';
import {
  OPEN_SIGN_IN_EVENT,
  RECOVERY_EVENT,
  authClient,
  authConfigured,
  friendlyAuthError,
  onUserChange,
  sendPasswordReset,
  setNewPassword,
  setSignInUi,
  signIn,
  signUp,
} from './auth-session';
import {
  onAccountSyncState,
  signOutAndForgetKeys,
  startAccountProviderSync,
  type AccountSyncState,
} from '@/features/providers/account-provider-sync';

type Mode = 'signin' | 'signup' | 'reset' | 'newpass';

const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(2, 6, 23, 0.62)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
};
const card: React.CSSProperties = {
  width: 'min(420px, 100%)', background: '#0f172a', color: '#e2e8f0', borderRadius: 16,
  border: '1px solid rgba(148, 163, 184, 0.25)', boxShadow: '0 24px 60px rgba(0,0,0,0.45)', padding: '22px 22px 18px',
  fontFamily: 'inherit',
};
const input: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 10, marginTop: 6,
  border: '1px solid rgba(148, 163, 184, 0.35)', background: '#020617', color: '#e2e8f0', fontSize: 16,
};
const primary: React.CSSProperties = {
  width: '100%', padding: '11px 14px', borderRadius: 10, border: 'none', cursor: 'pointer', fontWeight: 700,
  background: 'linear-gradient(135deg, #2563eb, #7c3aed)', color: '#fff', fontSize: 14, marginTop: 14,
};
const link: React.CSSProperties = { background: 'none', border: 'none', color: '#93c5fd', cursor: 'pointer', padding: 0, fontSize: 13 };

function syncLine(s: AccountSyncState): { icon: React.ReactNode; text: string } {
  switch (s.status) {
    case 'loading':
      return { icon: <Loader2 size={14} className="db-spin" />, text: 'Loading your AI keys…' };
    case 'saving':
      return { icon: <Loader2 size={14} className="db-spin" />, text: 'Saving your AI keys…' };
    case 'saved':
      return { icon: <Cloud size={14} />, text: 'AI keys saved to your account' };
    case 'unavailable':
    case 'error':
      return { icon: <CloudOff size={14} />, text: s.message ?? 'Your AI keys stay in this browser.' };
    default:
      return { icon: <CloudOff size={14} />, text: 'Your AI keys stay in this browser.' };
  }
}

export function AuthControls() {
  const [available, setAvailable] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [sync, setSync] = useState<AccountSyncState>({ status: 'off' });
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('signin');
  const [reason, setReason] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!authConfigured()) return;
    setAvailable(true);
    setSignInUi(true);
    authClient().catch(() => {
      setAvailable(false);
      setSignInUi(false);
    });
    const stopSync = startAccountProviderSync();
    const stopUser = onUserChange(setUser);
    const stopState = onAccountSyncState(setSync);
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: string }>).detail;
      setReason(detail?.reason ?? '');
      setMode('signin');
      setError('');
      setDone('');
      setOpen(true);
    };
    const onRecovery = () => {
      setMode('newpass');
      setError('');
      setDone('');
      setPassword('');
      setOpen(true);
    };
    window.addEventListener(OPEN_SIGN_IN_EVENT, onOpen);
    window.addEventListener(RECOVERY_EVENT, onRecovery);
    return () => {
      setSignInUi(false);
      stopSync();
      stopUser();
      stopState();
      window.removeEventListener(OPEN_SIGN_IN_EVENT, onOpen);
      window.removeEventListener(RECOVERY_EVENT, onRecovery);
    };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => (mode === 'newpass' ? passRef.current : emailRef.current)?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, mode]);

  // A signed-in user does not need the dialog.
  useEffect(() => {
    if (user && open && (mode === 'signin' || mode === 'signup')) setOpen(false);
  }, [user, open, mode]);

  // The account menu closes on any click outside it.
  useEffect(() => {
    if (!menu) return undefined;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menu]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setDone('');
    try {
      if (mode === 'signin') {
        await signIn(email, password);
        setPassword('');
      } else if (mode === 'signup') {
        if (password.length < 8) throw new Error('Use at least 8 characters for the password.');
        const { needsConfirmation } = await signUp(email, password);
        if (needsConfirmation) setDone('Check your email and open the link to confirm your account, then sign in.');
      } else if (mode === 'newpass') {
        if (password.length < 8) throw new Error('Use at least 8 characters for the password.');
        await setNewPassword(password);
        setDone('Your new password is set. You are signed in.');
      } else {
        await sendPasswordReset(email);
        setDone('If an account uses that email, a link to set a new password is on its way.');
      }
    } catch (err) {
      setError(friendlyAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const doSignOut = async () => {
    setMenu(false);
    try {
      await signOutAndForgetKeys();
    } catch {
      /* the session ends on its own; nothing else to undo */
    }
  };

  if (!available) return null;

  const title = mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create your account' : mode === 'newpass' ? 'Choose a new password' : 'Reset your password';
  const line = syncLine(sync);

  return (
    <>
      {user ? (
        <div className="db-account" ref={menuRef}>
          <button
            type="button"
            className="db-header-btn db-account__btn"
            onClick={() => setMenu((v) => !v)}
            aria-expanded={menu}
            aria-haspopup="menu"
            title={`Signed in as ${user.email ?? 'you'}`}
          >
            <UserRound size={15} aria-hidden />
            <span className="db-account__email">{user.email}</span>
          </button>
          {menu && (
            <div className="db-account__menu" role="menu">
              <p className="db-account__who">
                Signed in as <b>{user.email}</b>
                <small>The same account as BOQ Flow.</small>
              </p>
              <p className={`db-account__sync is-${sync.status}`}>
                {line.icon}
                <span>{line.text}</span>
              </p>
              <button type="button" role="menuitem" className="db-account__out" onClick={() => void doSignOut()}>
                <LogOut size={14} aria-hidden /> Sign out
              </button>
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="db-header-btn db-account__btn"
          onClick={() => {
            setReason('');
            setMode('signin');
            setError('');
            setDone('');
            setOpen(true);
          }}
          title="Sign in or create an account (the same account as BOQ Flow)"
        >
          <LogIn size={15} aria-hidden />
          <span className="db-account__label">Sign in</span>
        </button>
      )}

      {open && typeof document !== 'undefined' && createPortal(
        <div style={overlay} onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <form style={card} onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="db-auth-title">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 id="db-auth-title" style={{ margin: 0, fontSize: 19 }}>{title}</h2>
              <button type="button" onClick={() => setOpen(false)} style={{ ...link, color: '#94a3b8', fontSize: 20 }} aria-label="Close">×</button>
            </div>
            {mode === 'signin' && (
              <p style={{ margin: '10px 0 0', fontSize: 13, color: '#cbd5e1' }}>
                {reason || 'Use your BOQ Flow account. Your AI keys are saved to it, so they follow you to any device.'}
              </p>
            )}
            {mode !== 'newpass' && (
              <label style={{ display: 'block', marginTop: 14, fontSize: 13, color: '#94a3b8' }}>
                Email
                <input ref={emailRef} style={input} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
            )}
            {mode !== 'reset' && (
              <label style={{ display: 'block', marginTop: 12, fontSize: 13, color: '#94a3b8' }}>
                Password
                <input
                  ref={passRef}
                  style={input}
                  type="password"
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  required
                  minLength={mode === 'signin' ? undefined : 8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
            {error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 13, color: '#fca5a5' }}>{error}</p>}
            {done && <p role="status" style={{ margin: '10px 0 0', fontSize: 13, color: '#86efac' }}>{done}</p>}
            <button type="submit" style={{ ...primary, opacity: busy ? 0.7 : 1 }} disabled={busy}>
              {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : mode === 'newpass' ? 'Save the password' : 'Send the link'}
            </button>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12 }}>
              {mode === 'signin' ? (
                <>
                  <button type="button" style={link} onClick={() => { setMode('signup'); setError(''); setDone(''); }}>Create an account</button>
                  <button type="button" style={link} onClick={() => { setMode('reset'); setError(''); setDone(''); }}>Forgot password?</button>
                </>
              ) : mode === 'newpass' ? null : (
                <button type="button" style={link} onClick={() => { setMode('signin'); setError(''); setDone(''); }}>I have an account: sign in</button>
              )}
            </div>
          </form>
        </div>,
        document.body,
      )}
    </>
  );
}

export default AuthControls;
