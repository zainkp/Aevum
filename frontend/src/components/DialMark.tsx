export function OpenDialMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M 6.93 21.07 A 10 10 0 1 1 21.07 21.07"
        stroke="#172036"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <line x1="14" y1="2" x2="14" y2="4.5" stroke="#5F7F67" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="26" y1="14" x2="23.5" y2="14" stroke="#8A90A0" strokeWidth="1.25" strokeLinecap="round" />
      <line x1="2" y1="14" x2="4.5" y2="14" stroke="#8A90A0" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="14" cy="14" r="2" fill="#5F7F67" />
    </svg>
  );
}

export function EmptyDialIllustration() {
  const size = 120;
  const center = size / 2;
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * (270 / 360);

  const ticks = Array.from({ length: 36 }, (_, i) => {
    const angleDeg = i * 10 - 90;
    const rad = (angleDeg * Math.PI) / 180;
    const isMajor = i % 3 === 0;
    const rOuter = 56;
    const rInner = isMajor ? 51 : 53;
    return {
      x1: center + rInner * Math.cos(rad),
      y1: center + rInner * Math.sin(rad),
      x2: center + rOuter * Math.cos(rad),
      y2: center + rOuter * Math.sin(rad),
      isMajor,
    };
  });

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      fill="none"
      aria-hidden="true"
    >
      {ticks.map((t, idx) => (
        <line
          key={idx}
          x1={t.x1}
          y1={t.y1}
          x2={t.x2}
          y2={t.y2}
          stroke="#8A90A0"
          strokeOpacity={t.isMajor ? '0.45' : '0.22'}
          strokeWidth={t.isMajor ? '1.25' : '1'}
          strokeLinecap="round"
        />
      ))}
      <circle
        cx={center}
        cy={center}
        r={radius}
        stroke="#E9E2D4"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={`${arcLength} ${circumference}`}
        transform={`rotate(135 ${center} ${center})`}
      />
      <circle cx={center} cy={center} r="4" fill="#7E9C84" />
    </svg>
  );
}
