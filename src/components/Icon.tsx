import type { CSSProperties } from 'react';

const paths = {
  folder:
    'M3 6.75A1.75 1.75 0 0 1 4.75 5h3.4c.46 0 .9.18 1.23.5l.87.75h5.05A1.75 1.75 0 0 1 17 8v8.25A1.75 1.75 0 0 1 15.25 18H4.75A1.75 1.75 0 0 1 3 16.25z',
  doc: 'M5.5 2.75A1.75 1.75 0 0 1 7.25 1h4.19c.46 0 .9.18 1.23.51l3.32 3.32c.33.33.51.77.51 1.23v9.19A1.75 1.75 0 0 1 14.75 17H7.25a1.75 1.75 0 0 1-1.75-1.75zM11 1.75V5.5c0 .41.34.75.75.75h3.5',
  chevron: 'M7 4.5 12.5 10 7 15.5',
  plus: 'M10 4.5v11M4.5 10h11',
  trash: 'M4 6h12M8 6V4.5h4V6M6 6l.75 10.25h6.5L14 6',
  search: 'M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12ZM13.5 13.5 17 17',
  close: 'M5 5l10 10M15 5 5 15',
  check: 'M4 10.5 8 14.5 16 5.5',
  inbox: 'M3.5 11.5h3l1 2h5l1-2h3M3.5 11.5V6.75A1.75 1.75 0 0 1 5.25 5h9.5a1.75 1.75 0 0 1 1.75 1.75v4.75M3.5 11.5v2.75A1.75 1.75 0 0 0 5.25 16h9.5a1.75 1.75 0 0 0 1.75-1.75V11.5',
  edit: 'M4 16h3l8-8-3-3-8 8zM12.5 4.5l3 3',
  collapse: 'M4 5h12M4 10h12M4 15h12',
  lock: 'M6 9V6.75a4 4 0 0 1 8 0V9M4.75 9h10.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75H4.75a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 9Z',
  unlock: 'M6 9V6.75a4 4 0 0 1 7.35-2.2M4.75 9h10.5a.75.75 0 0 1 .75.75v6.5a.75.75 0 0 1-.75.75H4.75a.75.75 0 0 1-.75-.75v-6.5A.75.75 0 0 1 4.75 9Z',
  sliders: 'M4 6h3M11 6h5M9 6a1.6 1.6 0 1 0-2 0 1.6 1.6 0 0 0 2 0ZM4 14h5M13 14h3M11 14a1.6 1.6 0 1 0-2 0 1.6 1.6 0 0 0 2 0Z',
  globe: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM3.5 10h13M10 3c1.8 2 2.7 4.3 2.7 7s-.9 5-2.7 7c-1.8-2-2.7-4.3-2.7-7S8.2 5 10 3Z',
  download: 'M10 3.5v9M6.5 9.5l3.5 3.5 3.5-3.5M4 16h12',
  upload: 'M10 16.5v-9M6.5 10.5 10 7l3.5 3.5M4 4h12',
  link: 'M8.5 11.5a3 3 0 0 0 4.24 0l2.12-2.12a3 3 0 0 0-4.24-4.24L9.5 6.26M11.5 8.5a3 3 0 0 0-4.24 0L5.14 10.62a3 3 0 0 0 4.24 4.24l1.12-1.12',
  layout: 'M3.5 5.75A1.75 1.75 0 0 1 5.25 4h9.5a1.75 1.75 0 0 1 1.75 1.75v8.5A1.75 1.75 0 0 1 14.75 16h-9.5a1.75 1.75 0 0 1-1.75-1.75zM3.5 8h13M8 8v8',
  /*
   * Plain shapes for the toolbar's create buttons.
   *
   * These were `folder-plus`, `doc-plus` and a page-with-a-plus: three plus signs
   * in a row at 13px read as a row of dots rather than as three different things,
   * and the label under the pointer already says "new". Without the plus the
   * glyph carries the noun and the tooltip carries the verb.
   *
   * `tab` is the browser window's own frame — the same outline the plus version
   * used, closed and with a title bar.
   */
  tab: 'M3.5 5.75A1.75 1.75 0 0 1 5.25 4h9.5a1.75 1.75 0 0 1 1.75 1.75v8.5A1.75 1.75 0 0 1 14.75 16h-9.5A1.75 1.75 0 0 1 3.5 14.25zM3.5 8h13',
  'folder-import': 'M3 6.75A1.75 1.75 0 0 1 4.75 5h3.4c.46 0 .9.18 1.23.5l.87.75h5.05A1.75 1.75 0 0 1 17 8v8.25A1.75 1.75 0 0 1 15.25 18H4.75A1.75 1.75 0 0 1 3 16.25zM10 8.5v5M7.75 11.25 10 13.5l2.25-2.25',
  note: 'M4.5 4.75A1.75 1.75 0 0 1 6.25 3h7.5A1.75 1.75 0 0 1 15.5 4.75v10.5A1.75 1.75 0 0 1 13.75 17h-7.5A1.75 1.75 0 0 1 4.5 15.25zM7.25 7h5.5M7.25 10h5.5M7.25 13h3.5',
  /*
   * The three heading glyphs, redrawn.
   *
   * The old H1 ended with a bare vertical stroke on the right, which read as an
   * "H" with a stray leg rather than "H1"; H2 and H3 reached x=17 and were cut by
   * the right edge of the 20px box. The letter now sits at x=3.5..9.5 and the
   * digit at x=12..16, so nothing touches the edge and the pair reads as a rank.
   */
  h1: 'M3.5 5v10M9.5 5v10M3.5 10h6M12.2 6.4 14.2 5v10',
  h2: 'M3.5 5v10M9.5 5v10M3.5 10h6M12 7.1a2 2 0 1 1 3.1 1.7L12 13.2v1.8h4',
  h3: 'M3.5 5v10M9.5 5v10M3.5 10h6M12 6.2h4l-2.4 2.8a2.4 2.4 0 1 1-1.7 4',
  bold: 'M6 3.5h4.2a3 3 0 0 1 0 6H6zM6 9.5h4.9a3.2 3.2 0 0 1 0 6.4H6z',
  italic: 'M8.5 3.5h6M6 16h6M11.5 3.5 8 16',
  strike: 'M3.5 10h13M6.6 6.2a3.2 3.2 0 0 1 3.2-2.2c1.8 0 3 .9 3.4 1.8M13.4 13.4c-.4 1-1.6 2-3.4 2a3.4 3.4 0 0 1-3.4-2.2',
  code: 'M7.5 6 3.5 10l4 4M12.5 6l4 4-4 4',
  list: 'M4 6h.01M4 10h.01M4 14h.01M7.5 6h9M7.5 10h9M7.5 14h9',
  'list-ordered': 'M4 5.5h1.5V9M3.6 9h3M3.6 12h2.8l-2.8 2.5h3M7.5 6.5h9M7.5 12.5h9',
  checklist: 'M3.5 6.2l1.3 1.3 2.2-2.4M3.5 13.2l1.3 1.3 2.2-2.4M9.5 6.5h7M9.5 13.5h7',
  quote: 'M4 6.5h4.5v4a3 3 0 0 1-3 3M11.5 6.5H16v4a3 3 0 0 1-3 3',
  'code-block': 'M3.5 5.5h13v9h-13zM7 8.5 5.5 10 7 11.5M13 8.5 14.5 10 13 11.5',
  minus: 'M4.5 10h11',
  calendar:
    'M3.75 6.25A1.75 1.75 0 0 1 5.5 4.5h9a1.75 1.75 0 0 1 1.75 1.75v8.25a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75zM3.75 8.5h12.5M7 3v3M13 3v3',
  table: 'M3.5 5.5h13v9h-13zM3.5 9h13M3.5 12.5h13M8.5 5.5v9M13 5.5v9',
  'table-add-row': 'M3.5 4.5h13v7h-13zM3.5 8h13M10 13.5v4M8 15.5h4',
  'table-add-col': 'M3.5 4.5h7v11h-7zM7 4.5v11M13.5 10h4M15.5 8v4',
  settings:
    'M10 12.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM10 2.5l1 1.6 1.9-.4.7 1.8 1.8.7-.4 1.9 1.5 1-1.5 1 .4 1.9-1.8.7-.7 1.8-1.9-.4-1 1.6-1-1.6-1.9.4-.7-1.8-1.8-.7.4-1.9-1.5-1 1.5-1-.4-1.9 1.8-.7.7-1.8 1.9.4z',
  'folder-open':
    'M3 6.75A1.75 1.75 0 0 1 4.75 5h3.4c.46 0 .9.18 1.23.5l.87.75h4.05A1.75 1.75 0 0 1 16 8v.5M3 16.25V6.75M3.4 16.25h11.2a1 1 0 0 0 .96-.72l1.3-4.56a.75.75 0 0 0-.72-.97H6.22a1 1 0 0 0-.96.72L3.4 16.25Z',
  pin: 'M7.5 3h5M10 3v5.5M10 8.5 6.5 12v1.5h7V12L10 8.5ZM10 13.5V17',
  /*
   * A circular arrow: the refresh button carries no label of its own, so the
   * glyph has to read as "run this again". Kept inside the 20px box with an
   * arrowhead at the top right, where the eye expects the turn to finish.
   */
  refresh:
    'M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16.6 3.2v4.4h-4.4',
} satisfies Record<string, string>;

/**
 * Icon names are checked at compile time on purpose: a typo used to fall back to
 * the document glyph silently, which is why two buttons looked identical.
 */
export type IconName = keyof typeof paths;

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
  fill?: boolean;
}

export function Icon({ name, size = 14, className, style, strokeWidth = 1.6, fill }: IconProps) {
  const d = paths[name];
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
