import type { CSSProperties } from 'react';

const paths: Record<string, string> = {
  folder:
    'M3 6.75A1.75 1.75 0 0 1 4.75 5h3.4c.46 0 .9.18 1.23.5l.87.75h5.05A1.75 1.75 0 0 1 17 8v8.25A1.75 1.75 0 0 1 15.25 18H4.75A1.75 1.75 0 0 1 3 16.25z',
  doc: 'M5.5 2.75A1.75 1.75 0 0 1 7.25 1h4.19c.46 0 .9.18 1.23.51l3.32 3.32c.33.33.51.77.51 1.23v9.19A1.75 1.75 0 0 1 14.75 17H7.25a1.75 1.75 0 0 1-1.75-1.75zM11 1.75V5.5c0 .41.34.75.75.75h3.5',
  chevron: 'M7 4.5 12.5 10 7 15.5',
  plus: 'M10 4.5v11M4.5 10h11',
  trash: 'M4 6h12M8 6V4.5h4V6M6 6l.75 10.25h6.5L14 6',
  moon: 'M16 11.5A6.5 6.5 0 0 1 8.5 4a6.5 6.5 0 1 0 7.5 7.5Z',
  sun: 'M10 3v1.5M10 15.5V17M3 10h1.5M15.5 10H17M4.9 4.9l1 1M14.1 14.1l1 1M15.1 4.9l-1 1M5.9 14.1l-1 1M10 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  external: 'M8 4H4.75A.75.75 0 0 0 4 4.75v10.5c0 .41.34.75.75.75h10.5a.75.75 0 0 0 .75-.75V12M11 3h6v6M17 3l-7 7',
  search: 'M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12ZM13.5 13.5 17 17',
  close: 'M5 5l10 10M15 5 5 15',
  check: 'M4 10.5 8 14.5 16 5.5',
  inbox: 'M3.5 11.5h3l1 2h5l1-2h3M3.5 11.5V6.75A1.75 1.75 0 0 1 5.25 5h9.5a1.75 1.75 0 0 1 1.75 1.75v4.75M3.5 11.5v2.75A1.75 1.75 0 0 0 5.25 16h9.5a1.75 1.75 0 0 0 1.75-1.75V11.5',
  drag: 'M7 7h.01M13 7h.01M7 10.5h.01M13 10.5h.01M7 14h.01M13 14h.01',
  edit: 'M4 16h3l8-8-3-3-8 8zM12.5 4.5l3 3',
  more: 'M6 10h.01M10 10h.01M14 10h.01',
  collapse: 'M4 5h12M4 10h12M4 15h12',
  sleep: 'M4 8h5L4 14h5M12 4h4l-4 5h4',
  lock: 'M6 9V6.75a4 4 0 0 1 8 0V9M4.75 9h10.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75H4.75a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 9Z',
  unlock: 'M6 9V6.75a4 4 0 0 1 7.35-2.2M4.75 9h10.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75H4.75a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 9Z',
  wake: 'M10 3.5v4M10 12.5v4M3.5 10h4M12.5 10h4M5.4 5.4l2.8 2.8M11.8 11.8l2.8 2.8M14.6 5.4l-2.8 2.8M8.2 11.8l-2.8 2.8',
  home: 'M4 9.5 10 4l6 5.5M5.75 9v6.25h8.5V9',
  refresh: 'M15.5 5.5v3.5H12M4.5 14.5V11H8M5 11a5.5 5.5 0 0 1 9.2-3.2M15 9a5.5 5.5 0 0 1-9.2 3.2',
  sliders: 'M4 6h3M11 6h5M9 6a1.6 1.6 0 1 0-2 0 1.6 1.6 0 0 0 2 0ZM4 14h5M13 14h3M11 14a1.6 1.6 0 1 0-2 0 1.6 1.6 0 0 0 2 0Z',
  palette: 'M10 3a7 7 0 0 0 0 14c1.1 0 1.6-.8 1.6-1.6 0-.5-.2-.8-.2-1.3 0-.6.5-1 1.1-1H14a3 3 0 0 0 3-3A7 7 0 0 0 10 3ZM6.75 9.5h.01M9 6.75h.01M12.5 7h.01',
};

export interface IconProps {
  name: keyof typeof paths | string;
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
  fill?: boolean;
}

export function Icon({ name, size = 14, className, style, strokeWidth = 1.6, fill }: IconProps) {
  const d = paths[name] ?? paths.doc!;
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      className={className}
      style={{ flex: '0 0 auto', display: 'block', ...style }}
      fill={fill ? 'currentColor' : 'none'}
      stroke={fill ? 'none' : 'currentColor'}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}
