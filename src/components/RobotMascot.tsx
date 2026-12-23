// Lakshmi AI's mascot: a friendly purple robot with a gold antenna light.
// Drawn here as inline SVG so it ships inside the widget bundle (no extra
// request) and inherits the client's theme colour. Eyes blink and the antenna
// glows via CSS in chat-modal.css.

export default function RobotMascot({ size = 120, className = "" }: { size?: number; className?: string }) {
  return (
    <svg className={`vd-robot ${className}`} width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <linearGradient id="vdRobotHead" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#b794ff" />
          <stop offset="1" style={{ stopColor: "var(--theme-color, #8B5CF6)" }} />
        </linearGradient>
        <linearGradient id="vdRobotBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "var(--theme-color, #8B5CF6)" }} />
          <stop offset="1" stop-color="#5b34c9" />
        </linearGradient>
      </defs>

      {/* antenna */}
      <line x1="60" y1="14" x2="60" y2="26" stroke="#5b34c9" stroke-width="3" stroke-linecap="round" />
      <circle className="vd-robot-light" cx="60" cy="11" r="5" fill="#f5b82e" />

      {/* ears */}
      <rect x="14" y="44" width="10" height="20" rx="5" fill="#5b34c9" />
      <rect x="96" y="44" width="10" height="20" rx="5" fill="#5b34c9" />

      {/* head */}
      <rect x="22" y="26" width="76" height="58" rx="22" fill="url(#vdRobotHead)" />
      {/* face screen */}
      <rect x="31" y="36" width="58" height="38" rx="16" fill="#fff" />

      {/* eyes */}
      <g className="vd-robot-eyes">
        <ellipse cx="48" cy="53" rx="5" ry="6" fill="#2d1b69" />
        <ellipse cx="72" cy="53" rx="5" ry="6" fill="#2d1b69" />
        <circle cx="50" cy="51" r="1.6" fill="#fff" />
        <circle cx="74" cy="51" r="1.6" fill="#fff" />
      </g>
      {/* cheeks + smile */}
      <circle cx="40" cy="63" r="3.2" fill="#ffb3d1" opacity="0.8" />
      <circle cx="80" cy="63" r="3.2" fill="#ffb3d1" opacity="0.8" />
      <path d="M52 63 Q60 70 68 63" stroke="#2d1b69" stroke-width="2.6" fill="none" stroke-linecap="round" />

      {/* body */}
      <rect x="36" y="86" width="48" height="28" rx="12" fill="url(#vdRobotBody)" />
      <circle cx="60" cy="100" r="7" fill="#f5b82e" />
      <path d="M57 97 L57 103 L60.5 103 Q64 103 64 100 Q64 97 60.5 97 Z" fill="#5b34c9" />
      {/* waving hand */}
      <g className="vd-robot-wave">
        <rect x="86" y="80" width="8" height="18" rx="4" fill="#5b34c9" transform="rotate(-30 90 89)" />
        <circle cx="96" cy="78" r="5" fill="#b794ff" />
      </g>
      <rect x="26" y="88" width="8" height="18" rx="4" fill="#5b34c9" transform="rotate(20 30 97)" />
    </svg>
  );
}
