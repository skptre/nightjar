import { useState, type CSSProperties } from 'react';
import { useLogo } from '@/logos/logos';

/** A company's logo, or its first letter when there isn't one we trust. The name is always written beside it. */
export function CompanyMark({ name, size = '', style }: { name: string; size?: '' | 'sm' | 'md' | 'lg'; style?: CSSProperties }): React.ReactElement {
  const logo = useLogo(name);
  const [broken, setBroken] = useState<string | null>(null);
  const shown = logo !== null && broken !== logo;
  return (
    <span className={`mark${size ? ` ${size}` : ''}${shown ? ' has-logo' : ''}`} aria-hidden="true" style={style}>
      {shown ? <img src={logo} alt="" draggable={false} decoding="async" onError={() => { setBroken(logo); }} />
        : (name.trim().charAt(0) || '·').toUpperCase()}
    </span>
  );
}
