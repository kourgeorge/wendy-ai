function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

const MEDALS = ['🥇', '🥈', '🥉'];

const TIER_CLASS = {
  Legend:   'tier-legend',
  Regular:  'tier-regular',
  Familiar: 'tier-familiar',
  Newcomer: 'tier-newcomer',
  Stranger: 'tier-stranger',
};

// The rows only; the frame around them is the leaderboard popup in App.
export default function Leaderboard({ entries }) {
  return (
    <div className="list lb-list">
      {!entries && <div className="spinner">Loading…</div>}
      {entries?.length === 0 && <div className="empty">No users yet.</div>}
      {entries?.map((entry, index) => (
        <div className="row lb-row" key={entry.username}>
          <span className="lb-rank">
            {index < 3 ? MEDALS[index] : <span className="lb-rank-num">{index + 1}</span>}
          </span>
          <span className="lb-username who">{entry.username}</span>
          <span
            className={`lb-label social-score-badge ${TIER_CLASS[entry.social_label] ?? ''}`}
            title={`${entry.social_label}`}
          >
            {entry.social_label}
          </span>
          <span className="lb-score row-amount">{entry.social_score}</span>
          <span className="lb-meta row-when">
            {entry.purchases}px · {money(entry.total_spent)}
          </span>
        </div>
      ))}
    </div>
  );
}
