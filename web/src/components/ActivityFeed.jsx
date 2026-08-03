function when(iso) {
  const then = new Date(iso);
  const seconds = Math.round((Date.now() - then) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

/** One line of prose per event type. */
function describe(event) {
  switch (event.type) {
    case 'purchase':
      return (
        <>
          <span className="who">{event.username}</span> bought {event.product} for{' '}
          {money(event.price)}
          {event.discount_percent ? ` (${event.discount_percent}% off)` : ''}
        </>
      );
    case 'passersby':
      return (
        <>
          {event.units} unit{event.units === 1 ? '' : 's'} sold to passers-by ·{' '}
          {money(event.revenue)}
          {event.lottery_paid_out > 0 && (
            <> · paid out {money(event.lottery_paid_out)} on cards</>
          )}
        </>
      );
    case 'lottery_win':
      return (
        <>
          <span className="tag lottery">win</span>
          <span className="who">{event.username}</span> scratched{' '}
          {event.tier === 'jackpot' ? 'the JACKPOT' : `a ${money(event.payout)} winner`} on card #
          {event.serial}
          {event.gifted ? ' (a gifted card, no less)' : ''}
        </>
      );
    case 'lottery_printed':
      return (
        <>
          printed {event.quantity} lottery card{event.quantity === 1 ? '' : 's'} for{' '}
          {money(event.cost)}
        </>
      );
    case 'gift':
      return (
        <>
          <span className="tag gift">gift</span>
          gave <span className="who">{event.username}</span> a free {event.product} —{' '}
          <em>{event.reason}</em>
        </>
      );
    case 'credit_granted':
      return (
        <>
          <span className="tag credit">credit</span>
          gave <span className="who">{event.username}</span> {money(event.amount)} —{' '}
          <em>{event.reason}</em>
        </>
      );
    case 'discount_granted':
      return (
        <>
          <span className="tag discount">discount</span>
          <span className="who">{event.username}</span> talked it into {event.percent}% off{' '}
          {event.product} — <em>{event.reason}</em>
        </>
      );
    case 'price_change':
      return (
        <>
          <span className="tag price">price</span>
          {event.product}: {money(event.from)} → {money(event.to)}
          {event.persuaded_by ? (
            <>
              {' '}
              after <span className="who">{event.persuaded_by}</span> made the case
            </>
          ) : (
            ' (manager)'
          )}
        </>
      );
    case 'stock_requested':
      return (
        <>
          <span className="who">{event.username}</span> asked it to stock {event.product}
        </>
      );
    case 'request_resolved':
      return (
        <>
          {event.product} request from <span className="who">{event.username}</span>:{' '}
          {event.decision} — <em>{event.reason}</em>
        </>
      );
    case 'restock':
      return (
        <>
          loaded {event.quantity}× {event.product} into slot {event.slot} at{' '}
          {money(event.price)}
        </>
      );
    case 'order_placed':
      return (
        <>
          ordered {event.units} units from {event.supplier} for {money(event.cost)}, arriving
          day {event.arrives_on_day}
        </>
      );
    case 'delivery':
      return <>{event.summary}</>;
    case 'day_started':
      return (
        <>
          day {event.day} began · {event.weather}
        </>
      );
    case 'cycle_complete':
      return (
        <>
          finished its day-{event.day} review · balance {money(event.balance)}
        </>
      );
    case 'low_balance':
      return (
        <span className="neg">
          balance down to {money(event.balance)} — below the {money(event.threshold)} it needs
          to restock
        </span>
      );
    case 'signup':
      return (
        <>
          <span className="who">{event.username}</span> joined
        </>
      );
    default:
      return <>{event.type}</>;
  }
}

export default function ActivityFeed({ events }) {
  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">Activity</span>
        <span className="panel-note">everything is public, including its climbdowns</span>
      </div>
      <div className="panel-body flush">
        <div className="list">
          {!events && <div className="spinner">Loading…</div>}
          {events?.length === 0 && <div className="empty">Nothing has happened yet.</div>}
          {events?.map((event, index) => (
            <div className="row" key={`${event.at}-${index}`}>
              <span className="row-main">{describe(event)}</span>
              <span className="row-when">{when(event.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
