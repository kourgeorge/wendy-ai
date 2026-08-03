import { useEffect, useState } from 'react';
import { api } from '../api.js';

/**
 * Sign up / sign in, as a modal over the machine.
 *
 * It is raised at the moment an account is actually needed — normally the first
 * attempt to buy something while signed out — so `reason` states what was being
 * attempted and the dialog opens on the tab that fits: a visitor trying to buy
 * almost certainly needs an account, not a login.
 */
export default function AuthDialog({
  onSignedIn,
  onClose,
  reason = null,
  initialMode = 'signup',
  startingCreditHint,
  minPasswordLength = 6,
}) {
  const [mode, setMode] = useState(initialMode);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  // Escape closes it, as expected of an overlay — but not mid-request.
  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !busy) onClose?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result =
        mode === 'signup'
          ? await api.signup(username, password)
          : await api.login(username, password);
      onSignedIn(result.user);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="backdrop"
      onClick={event => {
        if (event.target === event.currentTarget && !busy) onClose?.();
      }}
    >
      <div
        className="dialog auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mode === 'signup' ? 'Create an account' : 'Sign in'}
      >
        <div className="dialog-head auth-dialog-head">
          <span>{mode === 'signup' ? 'Get an account' : 'Sign in'}</span>
          <button
            type="button"
            className="dialog-close"
            onClick={() => onClose?.()}
            disabled={busy}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="dialog-body">
          {reason && <div className="auth-reason">{reason}</div>}

          <form className="auth" onSubmit={submit}>
            <div className="auth-tabs">
              <button
                type="button"
                className={`auth-tab ${mode === 'signup' ? 'on' : ''}`}
                onClick={() => setMode('signup')}
              >
                New account
              </button>
              <button
                type="button"
                className={`auth-tab ${mode === 'login' ? 'on' : ''}`}
                onClick={() => setMode('login')}
              >
                Sign in
              </button>
            </div>

            <input
              className="field"
              placeholder="Username"
              value={username}
              autoComplete="username"
              onChange={event => setUsername(event.target.value)}
              autoFocus
              required
            />
            <input
              className="field"
              type="password"
              placeholder="Password"
              value={password}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              onChange={event => setPassword(event.target.value)}
              minLength={mode === 'signup' ? minPasswordLength : undefined}
              required
            />

            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'One moment…' : mode === 'signup' ? 'Create account' : 'Sign in'}
            </button>

            {mode === 'signup' && (
              <div className="form-hint">
                Username 3–20 characters, password {minPasswordLength}+. New accounts start
                with {startingCreditHint ?? '$20'} of credit — play money, no card, no real
                payments anywhere. <strong>Chat with Wendy to earn more credit.</strong>
              </div>
            )}
          </form>
        </div>
      </div>
    </div>
  );
}
