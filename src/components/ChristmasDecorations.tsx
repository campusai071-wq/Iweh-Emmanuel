import React from 'react';

interface SnowflakeSpec {
  left: string;
  size: number;
  duration: string;
  delay: string;
  opacity: number;
  drift: string;
}

const SNOWFLAKES: SnowflakeSpec[] = [
  { left: '3%', size: 15, duration: '13s', delay: '0s', opacity: 0.65, drift: '18px' },
  { left: '8%', size: 20, duration: '17s', delay: '-4s', opacity: 0.55, drift: '-22px' },
  { left: '12%', size: 13, duration: '12s', delay: '-8s', opacity: 0.72, drift: '14px' },
  { left: '17%', size: 18, duration: '16s', delay: '-2s', opacity: 0.58, drift: '-16px' },
  { left: '21%', size: 14, duration: '14s', delay: '-10s', opacity: 0.68, drift: '20px' },
  { left: '26%', size: 22, duration: '19s', delay: '-6s', opacity: 0.5, drift: '-24px' },
  { left: '31%', size: 15, duration: '13.5s', delay: '-11s', opacity: 0.66, drift: '15px' },
  { left: '36%', size: 19, duration: '15.5s', delay: '-3s', opacity: 0.56, drift: '-18px' },
  { left: '41%', size: 13, duration: '11.5s', delay: '-7s', opacity: 0.74, drift: '16px' },
  { left: '46%', size: 20, duration: '18s', delay: '-13s', opacity: 0.54, drift: '-20px' },
  { left: '51%', size: 16, duration: '14.5s', delay: '-5s', opacity: 0.64, drift: '22px' },
  { left: '56%', size: 14, duration: '12.5s', delay: '-9s', opacity: 0.68, drift: '-14px' },
  { left: '61%', size: 21, duration: '17.5s', delay: '-1s', opacity: 0.52, drift: '19px' },
  { left: '66%', size: 15, duration: '13s', delay: '-6.5s', opacity: 0.7, drift: '-17px' },
  { left: '71%', size: 18, duration: '16.5s', delay: '-12s', opacity: 0.58, drift: '14px' },
  { left: '76%', size: 13, duration: '14s', delay: '-3.5s', opacity: 0.66, drift: '-16px' },
  { left: '81%', size: 20, duration: '16s', delay: '-7.5s', opacity: 0.55, drift: '18px' },
  { left: '86%', size: 15, duration: '12.5s', delay: '-1.5s', opacity: 0.68, drift: '-15px' },
  { left: '91%', size: 19, duration: '15s', delay: '-9.5s', opacity: 0.6, drift: '14px' },
  { left: '96%', size: 14, duration: '13.5s', delay: '-4.5s', opacity: 0.7, drift: '-18px' },
];

const BULB_COLORS = ['#ef4444', '#10b981', '#f59e0b', '#38bdf8', '#fb7185', '#34d399'];

export const HolidayLightGarland: React.FC<{ className?: string }> = ({ className = '' }) => {
  const bulbs = Array.from({ length: 18 }, (_, i) => ({
    cx: 32 + i * 68,
    cy: i % 2 === 0 ? 15 : 19,
    color: BULB_COLORS[i % BULB_COLORS.length],
    delay: `${(i * 0.28).toFixed(2)}s`,
  }));

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none select-none w-full overflow-hidden ${className}`}
    >
      <svg
        viewBox="0 0 1220 34"
        preserveAspectRatio="none"
        className="w-full h-7 sm:h-8 block"
      >
        <path
          d="M0,4 Q34,20 68,4 T136,4 T204,4 T272,4 T340,4 T408,4 T476,4 T544,4 T612,4 T680,4 T748,4 T816,4 T884,4 T952,4 T1020,4 T1088,4 T1156,4 T1220,4"
          fill="none"
          stroke="rgba(16, 185, 129, 0.48)"
          strokeWidth="2.2"
        />
        {bulbs.map((b, idx) => (
          <g key={idx} className="campusai-twinkle" style={{ animationDelay: b.delay }}>
            <circle cx={b.cx} cy={b.cy} r="8" fill={b.color} opacity="0.24" />
            <rect x={b.cx - 1.5} y={b.cy - 6} width="3" height="3" rx="0.7" fill="#94a3b8" />
            <ellipse cx={b.cx} cy={b.cy} rx="3.4" ry="4.7" fill={b.color} />
          </g>
        ))}
      </svg>
    </div>
  );
};

export const HolidayNavbarLights: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none relative w-full h-2.5 flex items-center justify-around px-3 sm:px-6 bg-gradient-to-r from-emerald-950/15 via-transparent to-rose-950/15 border-t border-emerald-500/20"
    >
      {Array.from({ length: 22 }, (_, idx) => (
        <span
          key={idx}
          className="w-2 h-2 rounded-full campusai-twinkle shrink-0"
          style={{
            backgroundColor: BULB_COLORS[idx % BULB_COLORS.length],
            animationDelay: `${(idx * 0.2).toFixed(2)}s`,
            boxShadow: `0 0 8px ${BULB_COLORS[idx % BULB_COLORS.length]}`,
          }}
        />
      ))}
    </div>
  );
};

export const HolidayLogoHat: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 20"
    className="w-4 h-3.5 -top-2.5 -right-2 absolute pointer-events-none drop-shadow-sm rotate-12"
  >
    <path d="M4 14 C6 5, 13 2, 19 6 L16 14 Z" fill="#dc2626" />
    <circle cx="19.5" cy="6.5" r="2.3" fill="#ffffff" />
    <rect x="2.5" y="13" width="15" height="3.5" rx="1.75" fill="#ffffff" />
  </svg>
);

export const ChristmasDecorations: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-[45] overflow-hidden motion-reduce:hidden"
    >
      {SNOWFLAKES.map((flake, index) => (
        <div
          key={index}
          className="campusai-snowflake absolute -top-8 text-sky-500/75 dark:text-sky-100/80 drop-shadow-[0_0_6px_rgba(255,255,255,0.4)]"
          style={
            {
              left: flake.left,
              opacity: flake.opacity,
              animationDuration: flake.duration,
              animationDelay: flake.delay,
              '--snow-drift': flake.drift,
            } as React.CSSProperties
          }
        >
          <svg
            width={flake.size}
            height={flake.size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <line x1="12" y1="2" x2="12" y2="22" />
            <line x1="3.34" y1="7" x2="20.66" y2="17" />
            <line x1="3.34" y1="17" x2="20.66" y2="7" />
            <circle cx="12" cy="12" r="2.3" fill="currentColor" stroke="none" />
          </svg>
        </div>
      ))}
    </div>
  );
};

export default ChristmasDecorations;
