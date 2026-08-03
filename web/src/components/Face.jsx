/**
 * The machine's face, driven entirely by the server-computed mood.
 *
 * Five states, from thriving to critical. The point is that a customer can read
 * how the business is doing before reading a single number — and that draining it
 * has a visible cost.
 */

const EYE_LEFT = 35;
const EYE_RIGHT = 65;
const EYE_Y = 43;

/** Mouth curve per state. Control point above the endpoints bows into a frown. */
const MOUTH = {
  thriving: 'M 30 60 Q 50 84 70 60',
  content: 'M 32 62 Q 50 74 68 62',
  worried: 'M 34 66 Q 50 68 66 66',
  struggling: 'M 33 70 Q 50 56 67 70',
  critical: 'M 32 72 Q 50 52 68 72',
};

/** Neon glow per state, matching the cabinet's own lighting. */
const GLOW = {
  thriving: '#00ff66',
  content: '#00f3ff',
  worried: '#ffb020',
  struggling: '#fb923c',
  critical: '#ff4d6d',
};

function Eye({ x, state }) {
  if (state === 'struggling' || state === 'critical') {
    // Half-lidded: a lowered lid over a smaller pupil.
    return (
      <g>
        <circle cx={x} cy={EYE_Y + 2} r="6.5" fill="currentColor" opacity="0.85" />
        <path
          d={`M ${x - 8} ${EYE_Y - 1} Q ${x} ${EYE_Y + 3} ${x + 8} ${EYE_Y - 1}`}
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          fill="none"
        />
      </g>
    );
  }

  if (state === 'thriving') {
    // Wide and bright, with a catchlight.
    return (
      <g>
        <circle cx={x} cy={EYE_Y} r="8" fill="currentColor" />
        <circle cx={x + 2.5} cy={EYE_Y - 2.5} r="2.6" fill="#0d0e11" opacity="0.55" />
      </g>
    );
  }

  return <circle cx={x} cy={EYE_Y} r="7" fill="currentColor" />;
}

function Brows({ state }) {
  if (state === 'worried') {
    return (
      <g stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity="0.75">
        <line x1={EYE_LEFT - 9} y1={EYE_Y - 15} x2={EYE_LEFT + 7} y2={EYE_Y - 11} />
        <line x1={EYE_RIGHT + 9} y1={EYE_Y - 15} x2={EYE_RIGHT - 7} y2={EYE_Y - 11} />
      </g>
    );
  }

  if (state === 'struggling' || state === 'critical') {
    return (
      <g stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" opacity="0.8">
        <line x1={EYE_LEFT - 10} y1={EYE_Y - 17} x2={EYE_LEFT + 8} y2={EYE_Y - 10} />
        <line x1={EYE_RIGHT + 10} y1={EYE_Y - 17} x2={EYE_RIGHT - 8} y2={EYE_Y - 10} />
      </g>
    );
  }

  return null;
}

export default function Face({ mood, size = 88 }) {
  const state = mood?.state ?? 'content';

  return (
    <div className="face-wrap" title={mood?.label ?? ''}>
      <svg
        className={`face face-${state}`}
        viewBox="0 0 100 100"
        width={size}
        height={size}
        role="img"
        aria-label={`The machine is ${mood?.label ?? 'running'}`}
        style={{ '--glow': GLOW[state] }}
      >
        {/* Screen glow behind the face */}
        <circle cx="50" cy="50" r="46" fill="var(--glow)" opacity="0.09" />

        <g className="face-features">
          <Brows state={state} />
          <Eye x={EYE_LEFT} state={state} />
          <Eye x={EYE_RIGHT} state={state} />

          <path
            d={MOUTH[state]}
            stroke="currentColor"
            strokeWidth="4.5"
            strokeLinecap="round"
            fill="none"
          />

          {state === 'thriving' && (
            <g fill="var(--glow)" opacity="0.4">
              <circle cx="20" cy="56" r="4.5" />
              <circle cx="80" cy="56" r="4.5" />
            </g>
          )}

          {state === 'critical' && (
            <ellipse className="tear" cx={EYE_RIGHT} cy={EYE_Y + 15} rx="2.6" ry="4" fill="#60a5fa" />
          )}
        </g>
      </svg>
    </div>
  );
}
