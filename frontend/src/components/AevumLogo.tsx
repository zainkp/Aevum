import aevumIconUrl from '../assets/aevum-icon.png';
import aevumLogoUrl from '../assets/aevum-logo.png';

interface AevumLogoProps {
  className?: string;
  alt?: string;
}

export function AevumLogo({ className = 'h-8 w-auto', alt = 'Aevum' }: AevumLogoProps) {
  return (
    <img
      src={aevumLogoUrl}
      alt={alt}
      width={905}
      height={210}
      className={`block shrink-0 select-none object-contain ${className}`}
      decoding="async"
    />
  );
}

interface AevumIconProps {
  size?: number;
  className?: string;
  alt?: string;
}

export function AevumIcon({ size = 32, className = '', alt = 'Aevum' }: AevumIconProps) {
  return (
    <img
      src={aevumIconUrl}
      alt={alt}
      width={size}
      height={size}
      className={`block shrink-0 select-none object-contain ${className}`}
      decoding="async"
    />
  );
}
