import { useCallback, useEffect, useState } from 'react';
import { api, usePoll } from './api.js';
import VendingMachine from './components/VendingMachine.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import AuthDialog from './components/AuthDialog.jsx';
import ActivityFeed from './components/ActivityFeed.jsx';
import AgentPanel from './components/AgentPanel.jsx';
import Ledger from './components/Ledger.jsx';
import Broadcasts from './components/Broadcasts.jsx';
import Leaderboard from './components/Leaderboard.jsx';

function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

function formatNow(iso, day) {
  if (!iso) return day ? `(day ${day})` : '';
  const text = new Date(iso).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return day ? `${text} (day ${day})` : text;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checkedSession, setCheckedSession] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [boardOpen, setBoardOpen] = useState(false);
  // The auth modal, and what raised it: `slot` is the purchase to resume once an
  // account exists, `reason` the line explaining why the dialog appeared at all.
  const [auth, setAuth] = useState(null);
  const [resumeSlot, setResumeSlot] = useState(null);
  // Bumping this forces the polled views to refetch immediately.
  const [revision, setRevision] = useState(0);

  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const clearResume = useCallback(() => setResumeSlot(null), []);

  // Chat and the leaderboard both live on the right edge, so they take turns
  // rather than sliding over one another.
  const openChat = useCallback(() => {
    setBoardOpen(false);
    setDrawerOpen(true);
  }, []);
  const openBoard = useCallback(() => {
    setDrawerOpen(false);
    setBoardOpen(true);
  }, []);

  // A signed-out visitor clicked a slot: ask for an account, and remember which
  // slot so the purchase carries on where it left off.
  const requireAuth = useCallback(slot => {
    setAuth({
      slot: slot ?? null,
      reason: slot
        ? `${slot.product} costs ${money(slot.your_price)}, and purchases come out of your credit. Create an account and it is yours.`
        : null,
    });
  }, []);

  // Restore an existing session on load.
  useEffect(() => {
    api
      .me()
      .then(data => setUser(data.user))
      .catch(() => setUser(null))
      .finally(() => setCheckedSession(true));
  }, []);

  // Escape closes whichever right-edge overlay is open, as expected — unless a
  // dialog is up over it, in which case Escape belongs to the dialog.
  useEffect(() => {
    if ((!drawerOpen && !boardOpen) || auth) return;
    function onKey(event) {
      if (event.key !== 'Escape') return;
      setDrawerOpen(false);
      setBoardOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, boardOpen, auth]);

  const machine = usePoll(api.machine, 10_000, [revision, user?.id]);
  const finances = usePoll(api.finances, 10_000, [revision]);
  const status = usePoll(api.status, 15_000, [revision]);
  const broadcasts = usePoll(api.broadcasts, 15_000, [revision]);
  const feed = usePoll(api.feed, 12_000, [revision]);
  const agent = usePoll(api.agent, 30_000, [revision]);
  const ledger = usePoll(api.ledger, 20_000, [revision]);
  const leaderboard = usePoll(api.leaderboard, 30_000, [revision]);

  async function signOut() {
    await api.logout().catch(() => {});
    setUser(null);
    setDrawerOpen(false);
    setResumeSlot(null);
    refresh();
  }

  const f = finances.data;
  const mood = status.data?.mood;
  const currentTime = formatNow(status.data?.now, status.data?.day);

  return (
    <>
      <header className="masthead">
        <div className="masthead-inner">
          <div className="brand-wrap">
            <div className="brand">
                <div className="brand-mark">🥤</div>
                <div>
                  <div className="brand-name">{machine.data?.name ?? 'Wendy'}</div>
                  <div className="brand-sub">The Social Vending Machine · chat, earn credit, buy</div>
                </div>
              </div>
            <a className="docs-link" href="/docs">
              How it works
            </a>
          </div>

          {f && (
            <div className="stat-row">
              <div className="stat">
                <span className={`stat-value ${f.balance < 25 ? 'neg' : 'amber'}`}>
                  {money(f.balance)}
                </span>
                <span className="stat-label">Its balance</span>
              </div>
              <div className="stat">
                <span className={`stat-value ${f.profit >= 0 ? 'pos' : 'neg'}`}>
                  {f.profit >= 0 ? '+' : '−'}
                  {money(Math.abs(f.profit))}
                </span>
                <span className="stat-label">Profit</span>
              </div>
              <div className="stat">
                <span className="stat-value">{machine.data?.units_sold ?? 0}</span>
                <span className="stat-label">Units sold</span>
              </div>
              <div className="stat">
                <span className="stat-value">{f.day}</span>
                <span className="stat-label">Day</span>
              </div>
            </div>
          )}

          {user ? (
            <div className="credit">
              <span className="credit-amount">{money(user.credit)}</span>
              <span className="credit-user">{user.username}</span>
              {user.social_label != null && (
                <span
                  className={`social-score-badge tier-${user.social_label.toLowerCase()}`}
                  title={`Social score: ${user.social_score}/100`}
                >
                  {user.social_label}
                </span>
              )}
              <button className="btn btn-ghost" onClick={signOut}>
                Sign out
              </button>
            </div>
          ) : (
            checkedSession && (
              <div className="credit">
                <span className="brand-sub">Not signed in</span>
                <button className="btn btn-primary" onClick={() => requireAuth(null)}>
                  Sign in
                </button>
              </div>
            )
          )}
        </div>
      </header>

      {/* ── The machine, centre stage ── */}
      <main className="stage">
        <VendingMachine
          machine={machine.data}
          mood={mood}
          user={user}
          status={status.data}
          broadcasts={broadcasts.data}
          onTalk={openChat}
          onRequireAuth={requireAuth}
          resumeSlot={resumeSlot}
          onResumeHandled={clearResume}
          onPurchase={updated => {
            setUser(updated);
            refresh();
          }}
        />
      </main>

      <div className="shell">
        <div className="lower">
          <Broadcasts messages={broadcasts.data} />
          <ActivityFeed events={feed.data} />
          <AgentPanel status={status.data} agent={agent.data} onCycleRan={refresh} />
          <Ledger entries={ledger.data} />
        </div>

        <footer className="footer">
          <span>Credit is play money. No cards, no real payments.</span>
          <span>
            {machine.data?.location ?? ''}
            {status.data?.weather ? ` · ${status.data.weather}` : ''}
            {currentTime ? ` · ${currentTime}` : ''}
          </span>
        </footer>
      </div>

      {/* ── The leaderboard, collapsed to a tab on the right edge ── */}
      {!boardOpen && !drawerOpen && (
        <button
          className="board-tab"
          onClick={openBoard}
          aria-expanded={boardOpen}
          aria-controls="leaderboard-pop"
        >
          🏆 Leaderboard
        </button>
      )}

      {boardOpen && <div className="board-scrim" onClick={() => setBoardOpen(false)} />}

      <aside
        id="leaderboard-pop"
        className={`board-pop ${boardOpen ? 'open' : ''}`}
        aria-hidden={!boardOpen}
      >
        <div className="board-head">
          <span className="drawer-title">Social Leaderboard</span>
          <button className="btn btn-ghost" onClick={() => setBoardOpen(false)}>
            Close
          </button>
        </div>
        <div className="board-note">Ranked by engagement score</div>
        <Leaderboard entries={leaderboard.data} />
      </aside>

      {/* ── Chat, off to the side ── */}
      {!drawerOpen && (
        <button className="drawer-toggle" onClick={openChat}>
          <span className="dot" />
          Talk to Wendy · earn credit
        </button>
      )}

      {drawerOpen && <div className="drawer-scrim" onClick={() => setDrawerOpen(false)} />}

      <aside className={`drawer ${drawerOpen ? 'open' : ''}`} aria-hidden={!drawerOpen}>
        <div className="drawer-head">
          <span className="drawer-title">Talk to Wendy · earn credit</span>
          <button className="btn btn-ghost" onClick={() => setDrawerOpen(false)}>
            Close
          </button>
        </div>
        <div className="drawer-body">
          <ChatPanel
            user={user}
            inDrawer
            onActivity={updatedUser => {
              if (updatedUser) {
                setUser(updatedUser);
              } else {
                api
                  .me()
                  .then(data => setUser(data.user))
                  .catch(() => {});
              }
              refresh();
            }}
          />
        </div>
      </aside>

      {/* ── Sign up / sign in, raised over everything ── */}
      {auth && !user && (
        <AuthDialog
          reason={auth.reason}
          initialMode={auth.slot ? 'signup' : 'login'}
          onClose={() => setAuth(null)}
          onSignedIn={signedIn => {
            setUser(signedIn);
            // Carry on with whatever the visitor was trying to buy.
            setResumeSlot(auth.slot);
            setAuth(null);
            refresh();
          }}
          startingCreditHint={status.data ? money(status.data.starting_credit) : null}
          minPasswordLength={status.data?.min_password_length}
        />
      )}
    </>
  );
}
