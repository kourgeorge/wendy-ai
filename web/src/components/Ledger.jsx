function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

export default function Ledger({ entries }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">Ledger</span>
        <span className="panel-note">every cent in and out</span>
      </div>
      <div className="panel-body flush">
        <div className="list">
          {!entries && <div className="spinner">Loading…</div>}
          {entries?.length === 0 && <div className="empty">No transactions yet.</div>}
          {entries?.map((entry, index) => (
            <div className="row" key={`${entry.at}-${index}`}>
              <span className="row-main">{entry.description}</span>
              <span className={`row-amount ${entry.type === 'revenue' ? 'pos' : 'neg'}`}>
                {entry.type === 'revenue' ? '+' : '−'}
                {money(entry.amount)}
              </span>
              <span className="row-when">{money(entry.balance_after)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
