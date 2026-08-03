import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import Face from './Face.jsx';
import ScratchCard from './ScratchCard.jsx';
import { productColor, productIcon } from '../productStyles.js';

function money(value) {
  return `$${Number(value).toFixed(2)}`;
}

/** Round to cents, the way the server does, so held-back arithmetic matches it. */
function toCents(value) {
  return Math.round(Number(value) * 100) / 100;
}

/** Lottery cards behave differently on purchase: they get scratched. */
function isCard(slot) {
  return slot?.category === 'lottery';
}

/**
 * Confirmation step before money moves. Shows the exact price, any discount being
 * spent, and what the customer's credit will be afterwards — a single-use discount
 * is consumed by this purchase, so it is worth being explicit about it.
 */
function ConfirmDialog({ slot, user, busy, onConfirm, onCancel }) {
  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !busy) onCancel();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const after = user.credit - slot.your_price;
  const affordable = after >= 0;

  return (
    <div
      className="backdrop"
      onClick={event => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-label="Confirm purchase">
        <div className="dialog-head">Confirm purchase</div>

        <div className="dialog-body">
          <div className="dialog-item">
            <span className="dialog-product">{slot.product}</span>
            <span className="dialog-price">
              {slot.discount_percent != null && (
                <span className="was">{money(slot.list_price)}</span>
              )}
              {money(slot.your_price)}
            </span>
          </div>
          <div className="dialog-slot">
            slot {slot.row}-{slot.column}
            {slot.discount_percent != null && (
              <> · using your {slot.discount_percent}% discount, which is single-use</>
            )}
          </div>

          {isCard(slot) && (
            <div className="dialog-card-note">
              An instant-win card. You scratch it as soon as it drops, and anything it
              pays goes straight onto your credit. Most of them pay nothing.
            </div>
          )}

          <div className="dialog-split">
            <div className="dialog-line">
              <span>Your credit</span>
              <span className="row-amount">{money(user.credit)}</span>
            </div>
            <div className="dialog-line">
              <span>After this purchase</span>
              <span className={`row-amount ${affordable ? '' : 'neg'}`}>{money(after)}</span>
            </div>
          </div>

          {!affordable && (
            <div className="form-error">
              Not enough credit — you're {money(Math.abs(after))} short.
            </div>
          )}
        </div>

        <div className="dialog-actions">
          <button className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={onConfirm}
            disabled={busy || !affordable}
            autoFocus
          >
            {busy ? 'Dispensing…' : `Buy for ${money(slot.your_price)}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One item on the shelf: a single icon floating in its lane, tinted by product. */
function Item({ product, category }) {
  return (
    <span
      className={`item ${category === 'lottery' ? 'item-shine' : ''}`}
      style={{ '--item': productColor(product, category) }}
      role="img"
      aria-label={product}
    >
      {productIcon(product, category)}
    </span>
  );
}

const MOOD_TONE = {
  thriving: 'good',
  content: 'good',
  worried: 'warn',
  struggling: 'warn',
  critical: 'bad',
};

// Broadcasts on the CRT screen: same four kinds the message board shows, in the
// terminal's own colours. The screen is a small box beside the face, so it takes
// only the freshest few and scrolls the rest.
const TERM_BROADCASTS = 6;

const BC_LABEL = {
  promotion: 'PROMO',
  mood: 'MOOD',
  news: 'NEWS',
  plea: 'PLEA',
};

const BC_TONE = {
  promotion: 'warn',
  mood: '',
  news: 'good',
  plea: 'bad',
};

/**
 * Splits the daily message into the individual sentences the casino sign
 * flashes one at a time. Keeps the terminating punctuation so "BUY SOMETHING!"
 * still shouts.
 */
function splitSentences(message) {
  const parts = String(message)
    .split(/(?<=[.!?…])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts : [String(message).trim()];
}

const SIGN_HOLD_MS = 2600;

// The sign's box is a fixed height, so a long sentence shrinks its own type
// instead of growing the sign. Stepping down in small increments from the
// headline size keeps short sentences at full shout.
const SIGN_MAX_REM = 1.5;
const SIGN_MIN_REM = 0.625;
const SIGN_STEP_REM = 0.0625;
const SIGN_LINE_HEIGHT = 1.15; /* keep in step with .vm-sign-text */

/**
 * Shrink the type until the sentence fits the fixed box. Measured rather than
 * estimated from character count, because the sign's width is responsive — the
 * same sentence needs different sizes on a narrow viewport than a wide one.
 */
function fitToBox(textEl, boxEl) {
  if (!textEl || !boxEl) return;
  const cap = parseFloat(
    getComputedStyle(boxEl).getPropertyValue('--sign-max'),
  );
  let rem = Number.isFinite(cap) && cap > 0 ? cap : SIGN_MAX_REM;
  const apply = (size) => {
    textEl.style.fontSize = `${size}rem`;
    // Clamp to whole lines so a sentence too long even for the floor size ends
    // in an ellipsis rather than being sliced through the middle of a line.
    const lineHeight = parseFloat(getComputedStyle(textEl).fontSize) * SIGN_LINE_HEIGHT;
    const lines = Math.max(1, Math.floor(boxEl.clientHeight / lineHeight));
    textEl.style.webkitLineClamp = String(lines);
  };

  apply(rem);
  while (rem > SIGN_MIN_REM && textEl.scrollHeight > boxEl.clientHeight) {
    rem = Math.max(SIGN_MIN_REM, rem - SIGN_STEP_REM);
    apply(rem);
  }
}

/** Big flashing casino sign — one sentence at a time, not a scrolling ticker. */
function DailyMessageSign({ message }) {
  const sentences = useMemo(() => splitSentences(message), [message]);
  const [index, setIndex] = useState(0);
  const boxRef = useRef(null);
  const textRef = useRef(null);

  // Restart from the top whenever the manager writes something new.
  useEffect(() => setIndex(0), [message]);

  useEffect(() => {
    if (sentences.length < 2) return undefined;
    const timer = setInterval(
      () => setIndex((current) => (current + 1) % sentences.length),
      SIGN_HOLD_MS,
    );
    return () => clearInterval(timer);
  }, [sentences]);

  const current = sentences[index] ?? '';

  // Re-fit before paint on every sentence change, and again whenever the sign
  // is resized — a stale size would either overflow or look needlessly small.
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    let live = true;
    const refit = () => {
      if (live) fitToBox(textRef.current, box);
    };

    refit();

    // The display face is a web font. Fitting against fallback metrics settles
    // on a size that overflows once the real font swaps in, so measure again
    // once it has landed. The sign's box never changes size, so the observer
    // below cannot catch this for us.
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(refit);
    }

    if (typeof ResizeObserver === 'undefined') {
      return () => { live = false; };
    }
    const observer = new ResizeObserver(refit);
    observer.observe(box);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [current]);

  return (
    <div className="vm-sign" aria-label="Today's message">
      <span className="vm-sign-bulbs" aria-hidden="true" />
      <span className="vm-sign-fit" ref={boxRef}>
        {/* key restarts the flash animation on every sentence change */}
        <span
          className="vm-sign-text"
          key={`${index}-${current}`}
          ref={textRef}
          aria-live="polite"
        >
          {current}
        </span>
      </span>
      {sentences.length > 1 && (
        <span className="vm-sign-dots" aria-hidden="true">
          {sentences.map((sentence, dotIndex) => (
            <i key={sentence + dotIndex} className={dotIndex === index ? 'on' : ''} />
          ))}
        </span>
      )}
    </div>
  );
}

export default function VendingMachine({
  machine,
  mood,
  user,
  status,
  broadcasts,
  onPurchase,
  onTalk,
  onRequireAuth,
  resumeSlot,
  onResumeHandled,
}) {
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const [dispensed, setDispensed] = useState(null);
  const [card, setCard] = useState(null);
  const [pendingCard, setPendingCard] = useState(null);
  // A winning card is already paid server-side, but showing the bigger credit
  // straight away spoils the scratch. So the post-payout customer is parked here
  // and the rest of the app is handed a credit that still has the win missing;
  // `releaseWin` hands over the real one once the foil is off.
  const [heldWin, setHeldWin] = useState(null);

  const outOfService = machine?.out_of_service || status?.out_of_service;

  function select(slot) {
    if (outOfService) {
      setNote({ kind: 'bad', text: 'Out of service — the manager is doing the daily routine and restocking.' });
      return;
    }
    if (!user) {
      // No account yet: the sign-up dialog goes up instead of the confirmation,
      // and the purchase resumes from there.
      setNote({ kind: 'bad', text: 'Sign in first — purchases come out of your credit.' });
      onRequireAuth?.(slot);
      return;
    }
    setNote(null);
    setPending(slot);
  }

  /**
   * Hand the real, post-payout customer to the rest of the app. Idempotent, and
   * also called when a card is dismissed unscratched so the credit can never stay
   * understated once the card is gone.
   */
  function releaseWin() {
    if (!heldWin) return;
    onPurchase?.(heldWin);
    setHeldWin(null);
  }

  async function confirm() {
    setBusy(true);
    const slot = pending;
    try {
      const result = await api.purchase(slot.row, slot.column);
      setNote({
        kind: 'ok',
        text: `${result.purchase.product} dispensed for ${money(result.purchase.price)}${
          result.purchase.discount_applied
            ? ` (your ${result.purchase.discount_applied}% discount applied)`
            : ''
        }.`,
      });
      setDispensed({ ...slot, key: Date.now() });
      setPending(null);
      // The draw is already settled and paid server-side; reveal it only when the
      // customer actually collects the card from the pickup bin.
      const drawn = result.lottery ?? null;
      setPendingCard(drawn);

      const payout = Number(drawn?.payout ?? 0);
      if (payout > 0) {
        // Hold the winnings back until the scratch. Any later purchase supersedes
        // this with a fresh server figure, so the hold cannot outlive its card.
        setHeldWin(result.user);
        onPurchase?.({ ...result.user, credit: toCents(result.user.credit - payout) });
      } else {
        setHeldWin(null);
        onPurchase?.(result.user);
      }
    } catch (error) {
      setNote({ kind: 'bad', text: error.message });
      setPending(null);
    } finally {
      setBusy(false);
    }
  }

  // Someone signed in from the purchase dialog: pick the selection back up. The
  // slot is re-read from the current machine, since prices are per-customer and
  // the one captured before signing in was priced for nobody.
  useEffect(() => {
    if (!user || !resumeSlot) return;
    const current =
      machine?.slots?.find(
        s => s.row === resumeSlot.row && s.column === resumeSlot.column && !s.empty
      ) ?? null;
    onResumeHandled?.();
    if (!current) {
      setNote({ kind: 'bad', text: 'That slot is no longer available.' });
      return;
    }
    setNote(null);
    setPending(current);
  }, [user, resumeSlot, machine, onResumeHandled]);

  if (!machine) {
    return (
      <div className="vm-shell">
        <div className="spinner">Waking the machine…</div>
      </div>
    );
  }

  const state = mood?.state ?? 'content';
  const tone = MOOD_TONE[state] ?? '';
  const columns = machine.columns;

  return (
    <div className="vm-shell">
      <div className={`vm vm-${state} ${outOfService ? 'vm-out-of-service' : ''}`}>
        {/* ── Marquee ── */}
        <div className="vm-marquee">
          <div className="vm-brand">
            <span className="vm-brand-name">{machine.name}</span>
            <span className="vm-brand-tagline">The First AI Social Vending Machine</span>
          </div>
          {machine.daily_message && (
            <DailyMessageSign message={machine.daily_message} />
          )}
          <div className="vm-stamp">
            {machine.now ? new Date(machine.now).toLocaleString([], {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            }) : '—'}{' '}
            (day {machine.day}) · {machine.weather}
          </div>
        </div>

        {outOfService && (
          <div className="vm-service-banner">OUT OF SERVICE · manager doing daily routine and restocking</div>
        )}

        <div className="vm-body">
          {/* ── Glass display case ── */}
          <div className="vm-case">
            <span className="led-strip left" aria-hidden="true" />
            <span className="led-strip right" aria-hidden="true" />
            <div className="scanlines" aria-hidden="true" />
            <div className="vm-glare" aria-hidden="true" />

            <div className="vm-shelves">
              {Array.from({ length: machine.rows }, (_, rowIndex) => (
                <div className="vm-shelf" key={rowIndex}>
                  <div
                    className="vm-row"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                  >
                    {Array.from({ length: columns }, (_, columnIndex) => {
                      const row = rowIndex + 1;
                      const column = columnIndex + 1;
                      const code = `${row}-${column}`;
                      const slot = machine.slots.find(
                        s => s.row === row && s.column === column && !s.empty
                      );

                      if (!slot) {
                        return (
                          <div className="vm-cell vm-cell-empty" key={code}>
                            <span className="vm-code">{code}</span>
                            <span className="vm-coil" aria-hidden="true" />
                            <span className="vm-empty-label">EMPTY</span>
                          </div>
                        );
                      }

                      const discounted = slot.discount_percent != null;
                      const affordable = !user || user.credit >= slot.your_price;

                      return (
                        <button
                          className="vm-cell"
                          key={code}
                          onClick={() => select(slot)}
                          disabled={outOfService}
                          title={
                            outOfService
                              ? 'Out of service while the manager is working'
                              : user
                                ? `Buy ${slot.product} for ${money(slot.your_price)}`
                                : 'Sign in to buy'
                          }
                        >
                          {discounted && <span className="vm-deal">−{slot.discount_percent}%</span>}
                          <span className="vm-code">{code}</span>

                          {/* The lit pad under the item is tinted by the same colour. */}
                          <span
                            className="vm-items"
                            style={{ '--item': productColor(slot.product, slot.category) }}
                          >
                            <Item product={slot.product} category={slot.category} />
                          </span>

                          <span className="vm-info">
                            <span className="vm-name">{slot.product}</span>
                            <span className={`vm-price ${affordable ? '' : 'neg'}`}>
                              {discounted && <span className="was">{money(slot.list_price)}</span>}
                              {money(slot.your_price)}
                            </span>
                            <span className={`vm-qty ${slot.quantity <= 2 ? 'low' : ''}`}>
                              {slot.quantity} LEFT
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="vm-shelf-edge" />
                </div>
              ))}
            </div>

            {/* ── Pickup bin ── */}
            <div
              className={`pickup-bin ${dispensed ? 'has-item' : ''}`}
              onClick={() => {
                if (!dispensed) return;
                const collectedCard = isCard(dispensed) ? pendingCard : null;
                setDispensed(null);
                setPendingCard(null);
                if (collectedCard) setCard(collectedCard);
              }}
              role={dispensed ? 'button' : undefined}
              title={dispensed ? 'Take it' : undefined}
            >
              {dispensed ? (
                <span className="vm-drop" key={dispensed.key}>
                  <Item product={dispensed.product} category={dispensed.category} />
                  <span className="vm-drop-name">
                    [ TAKE ] {dispensed.product}
                  </span>
                </span>
              ) : (
                '[ EMPTY ] PUSH TO OPEN'
              )}
            </div>
          </div>

          {/* ── Control panel ── */}
          <div className="vm-panel">
            <div className="vm-faceplate">
              <Face mood={mood} size={92} />
              <span className={`vm-mood-label term-line ${tone}`}>
                {mood?.label ?? 'Running'}
              </span>
              <span className="vm-mood-score">{mood?.score ?? '--'} / 100</span>
            </div>

            {/* The machine's own posts, newest first. The daily message is not
                repeated here — that belongs to the marquee sign alone. */}
            <div className="terminal">
              {outOfService ? (
                <div className="term-line bad">OUT OF SERVICE — manager doing daily routine and restocking</div>
              ) : broadcasts?.length ? (
                <div className="term-feed">
                  {broadcasts.slice(0, TERM_BROADCASTS).map(msg => (
                    <div className={`term-line term-bc ${BC_TONE[msg.kind] ?? ''}`} key={msg.id}>
                      <span className="term-bc-kind">{BC_LABEL[msg.kind] ?? BC_LABEL.news}</span>
                      {msg.message}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="term-line bright">
                  AWAITING SELECTION<span className="term-cursor">_</span>
                </div>
              )}
              {note && (
                <div className={`term-line ${note.kind === 'bad' ? 'bad' : 'good'}`}>
                  {`> ${note.text}`}
                </div>
              )}
            </div>

            <div className="vm-actions">
              <button className="neon-btn pink" onClick={onTalk}>
                Talk to it
              </button>
              {user ? (
                <div className="term-line" style={{ textAlign: 'center' }}>
                  {user.username}
                </div>
              ) : (
                <div className="vm-hint">SIGN IN TO BUY</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {mood?.reasons?.length > 0 && (
        <div className="vm-mood-why">
          {mood.reasons.map(reason => (
            <span className="vm-chip" key={reason}>
              {reason}
            </span>
          ))}
        </div>
      )}

      <div className={`buy-note ${note?.kind ?? ''}`}>
        {outOfService
          ? 'Temporarily out of service while the manager finishes the daily routine and restocks the machine.'
          : user
            ? 'Click any slot to buy it. Every sale keeps it running.'
            : 'Click a slot to see the price. Every sale keeps it running; every freebie you win costs it.'}
      </div>

      {pending && user && (
        <ConfirmDialog
          slot={pending}
          user={user}
          busy={busy}
          onConfirm={confirm}
          onCancel={() => setPending(null)}
        />
      )}

      {card && (
        <ScratchCard
          card={card}
          machineName={machine.name}
          onReveal={releaseWin}
          onClose={() => {
            releaseWin();
            setCard(null);
          }}
        />
      )}
    </div>
  );
}
