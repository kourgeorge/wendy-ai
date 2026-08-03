import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * The scratch-off reveal for a lottery card.
 *
 * The prize is already decided and paid before this ever renders — the server
 * settled the draw inside the purchase transaction (see server/routes/machine.js).
 * Nothing here can change the outcome; the foil is theatre, and the theatre is the
 * point. That also means an interrupted scratch cannot lose anybody their winnings.
 *
 * The result sits in the DOM underneath the canvas rather than being injected on
 * reveal, so assistive tech and a canvas-less environment both still get the answer.
 */

const CARD_WIDTH = 320;
const CARD_HEIGHT = 150;
const BRUSH_RADIUS = 15;

/** Enough of the foil gone that finishing by hand is just work. */
const REVEAL_AT = 0.55;

function money(value) {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

/**
 * Stable pseudo-random spread for the confetti, keyed on the piece index.
 * Deterministic on purpose: no Math.random during render, so the markup a test
 * renders is the markup the browser draws.
 */
function scatter(index, salt) {
  const value = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function Confetti({ pieces = 30 }) {
  const bits = useMemo(
    () =>
      Array.from({ length: pieces }, (_, index) => ({
        left: `${Math.round(scatter(index, 1) * 100)}%`,
        delay: `${(scatter(index, 2) * 0.5).toFixed(2)}s`,
        duration: `${(1.5 + scatter(index, 3) * 1.2).toFixed(2)}s`,
        drift: `${Math.round((scatter(index, 4) - 0.5) * 120)}px`,
        spin: `${Math.round((scatter(index, 5) - 0.5) * 900)}deg`,
        hue: Math.round(scatter(index, 6) * 360),
        size: 5 + Math.round(scatter(index, 7) * 5),
      })),
    [pieces]
  );

  return (
    <div className="confetti" aria-hidden="true">
      {bits.map((bit, index) => (
        <i
          key={index}
          style={{
            left: bit.left,
            width: `${bit.size}px`,
            height: `${bit.size * 2}px`,
            background: `hsl(${bit.hue} 90% 62%)`,
            animationDelay: bit.delay,
            animationDuration: bit.duration,
            '--drift': bit.drift,
            '--spin': bit.spin,
          }}
        />
      ))}
    </div>
  );
}

export default function ScratchCard({ card, machineName = 'Wendy', onClose, onReveal }) {
  const canvasRef = useRef(null);
  const scratchingRef = useRef(false);
  const lastPointRef = useRef(null);
  const movesRef = useRef(0);
  const [revealed, setRevealed] = useState(false);
  const [progress, setProgress] = useState(0);

  const won = Boolean(card?.won);
  const jackpot = card?.tier === 'jackpot';

  const reveal = useCallback(() => {
    setRevealed(true);
    setProgress(1);
    const canvas = canvasRef.current;
    if (canvas) {
      const context = canvas.getContext('2d');
      context?.clearRect(0, 0, canvas.width, canvas.height);
    }
    // The only moment the outcome becomes public. The caller uses this to let a
    // withheld payout show up in the customer's credit — not a second earlier.
    onReveal?.();
  }, [onReveal]);

  // Paint the foil. Runs once per card: a new card gets fresh foil.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = CARD_WIDTH * ratio;
    canvas.height = CARD_HEIGHT * ratio;

    const context = canvas.getContext('2d');
    if (!context) return;
    context.scale(ratio, ratio);

    const foil = context.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
    foil.addColorStop(0, '#9aa3b8');
    foil.addColorStop(0.35, '#d7dbe6');
    foil.addColorStop(0.5, '#eef1f7');
    foil.addColorStop(0.65, '#c3c9d8');
    foil.addColorStop(1, '#8b93a8');
    context.fillStyle = foil;
    context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

    // Speckle, so it reads as foil rather than a grey rectangle.
    for (let i = 0; i < 900; i++) {
      const x = scatter(i, 11) * CARD_WIDTH;
      const y = scatter(i, 12) * CARD_HEIGHT;
      context.fillStyle = `rgba(255,255,255,${scatter(i, 13) * 0.35})`;
      context.fillRect(x, y, 1.5, 1.5);
    }

    context.font = "700 13px 'Orbitron', sans-serif";
    context.fillStyle = 'rgba(40,46,60,0.72)';
    context.textAlign = 'center';
    context.fillText('SCRATCH HERE', CARD_WIDTH / 2, CARD_HEIGHT / 2 - 6);
    context.font = "400 10px 'Share Tech Mono', monospace";
    context.fillStyle = 'rgba(40,46,60,0.5)';
    context.fillText('drag across the foil', CARD_WIDTH / 2, CARD_HEIGHT / 2 + 14);
  }, [card]);

  // Escape closes it, in line with the purchase dialog.
  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape') onClose?.();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Fraction of the foil erased. Sampled on a coarse grid — this runs mid-drag. */
  function scratchedFraction(canvas, context) {
    const { width, height } = canvas;
    const pixels = context.getImageData(0, 0, width, height).data;
    let clear = 0;
    let total = 0;
    // Every 8th pixel in each direction: 64x less work, same answer to within noise.
    for (let y = 0; y < height; y += 8) {
      for (let x = 0; x < width; x += 8) {
        total += 1;
        if (pixels[(y * width + x) * 4 + 3] === 0) clear += 1;
      }
    }
    return total > 0 ? clear / total : 0;
  }

  function pointFrom(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * CARD_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * CARD_HEIGHT,
    };
  }

  function rub(event) {
    const canvas = canvasRef.current;
    if (!canvas || revealed) return;
    const context = canvas.getContext('2d');
    if (!context) return;

    const point = pointFrom(event, canvas);
    context.globalCompositeOperation = 'destination-out';

    // A dot plus a stroke from the previous point, or a fast drag leaves gaps.
    context.beginPath();
    context.arc(point.x, point.y, BRUSH_RADIUS, 0, Math.PI * 2);
    context.fill();

    const previous = lastPointRef.current;
    if (previous) {
      context.lineWidth = BRUSH_RADIUS * 2;
      context.lineCap = 'round';
      context.beginPath();
      context.moveTo(previous.x, previous.y);
      context.lineTo(point.x, point.y);
      context.stroke();
    }
    lastPointRef.current = point;

    // Reading pixels is the expensive part, so only every few moves.
    movesRef.current += 1;
    if (movesRef.current % 6 === 0) {
      const fraction = scratchedFraction(canvas, context);
      setProgress(fraction);
      if (fraction >= REVEAL_AT) reveal();
    }
  }

  function onPointerDown(event) {
    if (revealed) return;
    scratchingRef.current = true;
    lastPointRef.current = null;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    rub(event);
  }

  function onPointerMove(event) {
    if (!scratchingRef.current) return;
    event.preventDefault();
    rub(event);
  }

  function endStroke() {
    scratchingRef.current = false;
    lastPointRef.current = null;
  }

  if (!card) return null;

  return (
    <div
      className="backdrop"
      onClick={event => {
        // Only a click on the surround dismisses it, and only once it has been seen.
        if (event.target === event.currentTarget && revealed) onClose?.();
      }}
    >
      <div
        className={`scratch-dialog ${revealed ? 'revealed' : ''} ${
          revealed && won ? 'win' : ''
        } ${revealed && jackpot ? 'jackpot' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Lottery card"
      >
        {revealed && won && <Confetti />}

        <div className="scratch-head">
          <span className="scratch-brand">{machineName}'s Instant Win</span>
          <span className="scratch-serial">CARD #{card.serial ?? '—'}</span>
        </div>

        <div className="scratch-card">
          <div className="scratch-prize" aria-live="polite">
            <span className="scratch-prize-label">{won ? card.label : 'NO WIN'}</span>
            <span className="scratch-prize-flavour">{card.flavour}</span>
          </div>

          {!revealed && (
            <canvas
              ref={canvasRef}
              className="scratch-foil"
              style={{ width: `${CARD_WIDTH}px`, height: `${CARD_HEIGHT}px` }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endStroke}
              onPointerLeave={endStroke}
              onPointerCancel={endStroke}
            />
          )}
        </div>

        <div className="scratch-foot">
          {revealed ? (
            won ? (
              <span className="scratch-credit pos">
                {money(card.payout)} added to your credit
              </span>
            ) : (
              <span className="scratch-credit">
                No prize on this one. The machine keeps the difference.
              </span>
            )
          ) : (
            <span className="scratch-hint">
              {progress > 0
                ? `${Math.round(progress * 100)}% scratched…`
                : 'Rub the foil to see what it pays'}
            </span>
          )}
        </div>

        <div className="dialog-actions">
          {revealed ? (
            <button className="btn btn-primary" onClick={onClose} autoFocus>
              {won ? 'Take the winnings' : 'Fine'}
            </button>
          ) : (
            <button className="btn" onClick={reveal}>
              Scratch it all
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
