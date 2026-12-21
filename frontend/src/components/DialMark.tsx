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
