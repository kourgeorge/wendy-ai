import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

/**
 * Debug-only: run a whole day cycle now instead of waiting for the scheduled hour.
 * Rendered only when the server reports the endpoint is enabled, so it can never
 * appear against a production deployment that has the flag off.
 */
function NextDayButton({ onStart, onDone }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const pollRef = useRef(null);

  // The agent takes the better part of a minute; show that something is happening.
  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  async function run() {
    setBusy(true);
    setResult(null);
    onStart?.();
    pollRef.current = setInterval(() => onStart?.(), 2000);
    try {
      const data = await api.nextDay();
      setResult({
        ok: true,
        text:
          `Day ${data.day} ran. Balance ${money(data.balance)}, ` +
          `${data.units_in_machine} units in the machine` +
          (data.deliveries_received ? `, ${data.deliveries_received} delivery arrived` : '') +
          '.',
      });
      onDone?.();
    } catch (error) {
      setResult({ ok: false, text: error.message });
    } finally {
      clearInterval(pollRef.current);
      pollRef.current = null;
      setBusy(false);
    }
  }

  return (
    <div className="debug-box">
      <div className="debug-head">
        <span className="debug-tag">debug</span>
        <span className="form-hint">Skip the wait and run a full day now.</span>
      </div>

      <button className="neon-btn green" onClick={run} disabled={busy}>
        {busy ? `Running day… ${elapsed}s` : 'Next day ▸'}
      </button>

      {busy && (
        <div className="form-hint">
          Charging rent, landing deliveries, then the manager restocks, reprices and
          orders. Usually 40–90 seconds.
        </div>
      )}

      {result && (
        <div className={result.ok ? 'debug-ok' : 'form-error'}>{result.text}</div>
      )}
    </div>
  );
}

/** Live "next restock run in …" countdown, ticking locally between polls. */
function Countdown({ seconds }) {
  const [remaining, setRemaining] = useState(seconds ?? 0);

  useEffect(() => setRemaining(seconds ?? 0), [seconds]);

  useEffect(() => {
    const timer = setInterval(() => setRemaining(value => Math.max(0, value - 1)), 1000);
    return () => clearInterval(timer);
  }, []);

  const hours = Math.floor(remaining / 3600);
  const minutes = Math.floor((remaining % 3600) / 60);
  const secs = remaining % 60;

  return (
    <span className="countdown">
      {hours}h {String(minutes).padStart(2, '0')}m {String(secs).padStart(2, '0')}s
    </span>
  );
}

function Meter({ label, used, limit, format = String }) {
  const fraction = limit > 0 ? Math.min(1, used / limit) : 0;
  return (
    <div className="meter">
      <div className="meter-top">
        <span className="meter-label">{label}</span>
        <span className="meter-count">
          {format(used)} / {format(limit)}
        </span>
      </div>
      <div className="meter-track">
        <div
          className={`meter-fill ${fraction >= 1 ? 'full' : ''}`}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
    </div>
  );
}

/**
 * What the manager did last, what it's waiting on, and how much of today's
 * goodwill budget is left. Between daily cycles this is what keeps the site from
 * looking dead.
 */
export default function AgentPanel({ status, agent, onCycleRan }) {
  const cycle = status?.cycle;
  const budgets = status?.budgets;
  const lastCycle = agent?.last_cycle;
  const open = (agent?.pending_requests ?? []).filter(request => request.status === 'open');

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">The manager</span>
        <span className="panel-note">
          {cycle ? (
            <>
              next run in <Countdown seconds={cycle.seconds_until} />
            </>
          ) : (
            '—'
          )}
        </span>
      </div>

      <div className="panel-body">
        <p className="form-hint" style={{ marginTop: 0 }}>
          It reviews the business once a day at{' '}
          {String(cycle?.hour_local ?? 3).padStart(2, '0')}:00 — that's the only time it can
          order stock or spend money. Between runs, the version of it you can talk to is
          limited to the allowances below.
        </p>

        {status?.out_of_service && (
          <div className="form-error" style={{ marginTop: 10 }}>
            The machine is currently out of service while the manager finishes the daily routine and restocking.
          </div>
        )}

        {budgets && (
          <>
            <Meter
              label="Goodwill credit today"
              used={budgets.credit.used}
              limit={budgets.credit.limit}
              format={money}
            />
            <Meter label="Free items today" used={budgets.gifts.used} limit={budgets.gifts.limit} />
            <Meter
              label="Public price changes today"
              used={budgets.price_changes.used}
              limit={budgets.price_changes.limit}
            />
          </>
        )}

        {lastCycle?.summary && (
          <>
            <div
              className="panel-title"
              style={{ marginTop: 20, marginBottom: 7, fontSize: "0.75rem" }}
            >
              Last run — day {lastCycle.day}
            </div>
            <div className="cycle-summary">{lastCycle.summary}</div>
          </>
        )}

        {lastCycle?.failed && (
          <div className="form-error" style={{ marginTop: 10 }}>
            Its last run did not finish cleanly.
          </div>
        )}

        {open.length > 0 && (
          <>
            <div
              className="panel-title"
              style={{ marginTop: 20, marginBottom: 7, fontSize: "0.75rem" }}
            >
              Waiting on its next run
            </div>
            <ul className="requests">
              {open.map(request => (
                <li key={request.id}>
                  <strong>{request.product}</strong> — asked for by {request.username}
                </li>
              ))}
            </ul>
          </>
        )}

        {status?.debug?.next_day && <NextDayButton onStart={onCycleRan} onDone={onCycleRan} />}
      </div>
    </div>
  );
}
