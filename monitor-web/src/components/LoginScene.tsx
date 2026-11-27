// Decorative scene for the sign-in page: Tags on a night map send their points into the
// bridge, which forwards them to Wialon. Purely illustrative (no real data before sign-in).

const W = 640, H = 640;
const HUB = { x: 380, y: 430 };
const WIALON = { x: 380, y: 566 };
// kept clear of the headline in the top-left corner
const TAGS: Array<[number, number, string?]> = [
  [456, 64, "•••5994"], [588, 150], [346, 176], [552, 292, "•••4689"], [292, 300], [104, 330, "•••4512"],
  [206, 440], [548, 436], [92, 528],
];

/** topographic-looking contour lines (deterministic) */
function contours(): string[] {
  const lines: string[] = [];
  for (let k = 0; k < 9; k++) {
    const base = 40 + k * 72;
    let d = `M -20 ${base}`;
    for (let x = 0; x <= W + 40; x += 40) {
      const y = base + Math.sin(x / 95 + k * 1.3) * 22 + Math.cos(x / 41 + k * 0.7) * 7;
      d += ` L ${x} ${y.toFixed(1)}`;
    }
    lines.push(d);
  }
  return lines;
}

function route([x, y]: [number, number, string?], i: number): string {
  // a gentle curve toward the hub, bending alternately left and right
  const cx = (x + HUB.x) / 2 + (i % 2 ? 70 : -70);
  const cy = (y + HUB.y) / 2 - 30;
  return `M ${x} ${y} Q ${cx} ${cy} ${HUB.x} ${HUB.y}`;
}

export function LoginScene() {
  return (
    <svg className="scene" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <radialGradient id="sc-glow" cx="50%" cy="68%" r="60%">
          <stop offset="0" stopColor="#1d5fb8" stopOpacity=".55" />
          <stop offset="1" stopColor="#1d5fb8" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="sc-hub" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3b95f2" />
          <stop offset="1" stopColor="#00b894" />
        </linearGradient>
        <pattern id="sc-dots" width="22" height="22" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="#9fc3ff" fillOpacity=".09" />
        </pattern>
      </defs>

      <rect width={W} height={H} fill="url(#sc-dots)" />
      <rect width={W} height={H} fill="url(#sc-glow)" />
      <g className="sc-contours">{contours().map((d, i) => <path key={i} d={d} />)}</g>

      {/* routes and travelling points */}
      {TAGS.map((t, i) => {
        const d = route(t, i);
        return (
          <g key={i}>
            <path id={`sc-r${i}`} d={d} className="sc-route" />
            <circle r="3" className="sc-packet">
              <animateMotion dur={`${3.2 + (i % 4) * 0.55}s`} begin={`${(i * 0.83) % 3.4}s`} repeatCount="indefinite"
                keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines=".45 0 .55 1">
                <mpath href={`#sc-r${i}`} />
              </animateMotion>
            </circle>
          </g>
        );
      })}

      {/* bridge -> Wialon */}
      <path id="sc-out" d={`M ${HUB.x} ${HUB.y} L ${WIALON.x} ${WIALON.y}`} className="sc-route sc-out" />
      {[0, 0.55, 1.1].map((b) => (
        <circle key={b} r="3.4" className="sc-packet sc-packet-out">
          <animateMotion dur="1.65s" begin={`${b}s`} repeatCount="indefinite"><mpath href="#sc-out" /></animateMotion>
        </circle>
      ))}

      {/* Tags */}
      {TAGS.map(([x, y, label], i) => (
        <g key={i} transform={`translate(${x} ${y})`}>
          <circle r="5" className="sc-ping" style={{ animationDelay: `${(i * 0.6) % 3}s` }} />
          <circle r="5.5" className="sc-tag" />
          {label && (x > 480
            ? <text x="-12" y="4" textAnchor="end" className="sc-label">{label}</text>
            : <text x="12" y="4" className="sc-label">{label}</text>)}
        </g>
      ))}

      {/* hub */}
      <g transform={`translate(${HUB.x} ${HUB.y})`}>
        <circle r="44" className="sc-ring" />
        <circle r="44" className="sc-ring" style={{ animationDelay: "1.2s" }} />
        <rect x="-26" y="-26" width="52" height="52" rx="15" fill="url(#sc-hub)" className="sc-hub" />
        <path d="M -10 1 L -3 8 L 11 -7" className="sc-check" />
        <text x="40" y="5" className="sc-node-label">Tag Bridge</text>
      </g>
      {/* Wialon */}
      <g transform={`translate(${WIALON.x} ${WIALON.y})`}>
        <circle r="17" className="sc-wialon" />
        <circle r="6" className="sc-wialon-core" />
        <text x="30" y="5" className="sc-node-label">Wialon</text>
      </g>
    </svg>
  );
}
