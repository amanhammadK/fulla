export function LogoMark({ size = 26 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* Crisp French Blue rounded squircle + centered Celadon keyhole seal */}
      <rect
        x="2"
        y="2"
        width="24"
        height="24"
        rx="8"
        fill="#3D3B8E"
        stroke="var(--card-border)"
        strokeWidth="1.6"
      />
      <circle cx="14" cy="11.2" r="3.6" fill="#B0E298" />
      <path
        d="M12.2 13.4h3.6l1.05 6.2a1.15 1.15 0 0 1-1.13 1.35h-3.44a1.15 1.15 0 0 1-1.13-1.35l1.05-6.2Z"
        fill="#B0E298"
      />
    </svg>
  );
}

export function Logo({ large = false }: { large?: boolean }) {
  return (
    <span
      className="font-display inline-flex items-center gap-2 font-bold tracking-[-0.025em] leading-none"
      style={{
        color: "var(--fg)",
        fontSize: large ? "22px" : "20px",
      }}
    >
      <LogoMark size={large ? 28 : 25} />
      <span>Fulla</span>
    </span>
  );
}
