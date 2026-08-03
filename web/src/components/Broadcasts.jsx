const KIND_META = {
  promotion: { icon: '⚡', label: 'PROMO', cls: 'bc-promotion' },
  mood:      { icon: '💬', label: 'MOOD',  cls: 'bc-mood'      },
  news:      { icon: '📦', label: 'NEWS',  cls: 'bc-news'      },
  plea:      { icon: '🙏', label: 'PLEA',  cls: 'bc-plea'      },
};

function when(iso) {
  const then = new Date(iso);
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function BroadcastItem({ msg }) {
  const meta = KIND_META[msg.kind] ?? KIND_META.news;
  return (
    <div className={`bc-item ${meta.cls}`}>
      <div className="bc-header">
        <span className="bc-icon" aria-hidden="true">{meta.icon}</span>
        <span className="bc-kind-label">{meta.label}</span>
        {msg.day != null && <span className="bc-day">day {msg.day}</span>}
        <span className="bc-when">{when(msg.at)}</span>
      </div>
      <p className="bc-text">{msg.message}</p>
    </div>
  );
}

/**
 * The machine's message board — first-person posts written by the manager agent
 * throughout the day. Promotions, mood updates, operational news, and dramatic pleas.
 */
export default function Broadcasts({ messages }) {
  const hasMessages = messages && messages.length > 0;

  return (
    <div className="panel bc-panel">
      <div className="panel-head">
        <span className="panel-title">From the machine</span>
        <span className="panel-note">its voice, not just its data</span>
      </div>
      <div className="panel-body flush">
        <div className="list">
          {!messages && <div className="spinner">Loading…</div>}
          {messages?.length === 0 && (
            <div className="empty">
              Nothing posted yet — the machine hasn't had its morning review.
            </div>
          )}
          {hasMessages && messages.map(msg => (
            <BroadcastItem key={msg.id} msg={msg} />
          ))}
        </div>
      </div>
    </div>
  );
}
