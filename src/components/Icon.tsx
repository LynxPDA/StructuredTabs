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
  checklist: 'M3.5 6.2l1.3 1.3 2.2-2.4M3.5 13.2l1.3 1.3 2.2-2.4M9.5 6.5h7M9.5 13.5h7',
  quote: 'M4 6.5h4.5v4a3 3 0 0 1-3 3M11.5 6.5H16v4a3 3 0 0 1-3 3',
  minus: 'M4.5 10h11',
  calendar:
    'M3.75 6.25A1.75 1.75 0 0 1 5.5 4.5h9a1.75 1.75 0 0 1 1.75 1.75v8.25a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75zM3.75 8.5h12.5M7 3v3M13 3v3',
  table: 'M3.5 5.5h13v9h-13zM3.5 9h13M3.5 12.5h13M8.5 5.5v9M13 5.5v9',
  settings:
    'M10 12.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM10 2.5l1 1.6 1.9-.4.7 1.8 1.8.7-.4 1.9 1.5 1-1.5 1 .4 1.9-1.8.7-.7 1.8-1.9-.4-1 1.6-1-1.6-1.9.4-.7-1.8-1.8-.7.4-1.9-1.5-1 1.5-1-.4-1.9 1.8-.7.7-1.8 1.9.4z',
  'folder-open':
    'M3 6.75A1.75 1.75 0 0 1 4.75 5h3.4c.46 0 .9.18 1.23.5l.87.75h4.05A1.75 1.75 0 0 1 16 8v.5M3 16.25V6.75M3.4 16.25h11.2a1 1 0 0 0 .96-.72l1.3-4.56a.75.75 0 0 0-.72-.97H6.22a1 1 0 0 0-.96.72L3.4 16.25Z',
  pin: 'M7.5 3h5M10 3v5.5M10 8.5 6.5 12v1.5h7V12L10 8.5ZM10 13.5V17',
  copy: 'M6.5 7.5V4.75A1.75 1.75 0 0 1 8.25 3h6A1.75 1.75 0 0 1 16 4.75v6A1.75 1.75 0 0 1 14.25 12.5H13M4.75 7.5h6.5A1.75 1.75 0 0 1 13 9.25v6A1.75 1.75 0 0 1 11.25 17h-6.5A1.75 1.75 0 0 1 3 15.25v-6A1.75 1.75 0 0 1 4.75 7.5Z',
  locate:
    'M10 16.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3M10 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  palette:
    'M10 3a7 7 0 1 0 0 14c1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H14a3 3 0 0 0 3-3c0-3-3.1-5-7-5ZM6.5 8.5h.01M9 6h.01M12.5 6.5h.01M15 9.5h.01',
  /*
   * A circular arrow: the refresh button carries no label of its own, so the
   * glyph has to read as "run this again". Kept inside the 20px box with an
   * arrowhead at the top right, where the eye expects the turn to finish.
   */
  refresh:
    'M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16.6 3.2v4.4h-4.4',
} satisfies Record<string, string>;

/**
 * Material Symbols Outlined, kept as filled outlines rather than strokes.
 *
 * The editor toolbar used to draw 20x20 stroke icons scaled into a 30px button,
 * and at that scale every stroke landed on half a pixel: `strike` read as a
 * minus sign, the digits of `list-ordered` were three pixels tall, and the table
 * turned into a grey grid. These paths are designed on a 24x24 grid with their
 * own optical weight, so they stay legible at 18-20px (Apache-2.0, Google).
 */
const symbols: Record<string, { d: string; viewBox: string }> = {
  'bold': { d: 'M272-200v-560h221q65 0 120 40t55 111q0 51-23 78.5T602-491q25 11 55.5 41t30.5 90q0 89-65 124.5T501-200H272Zm121-112h104q48 0 58.5-24.5T566-372q0-11-10.5-35.5T494-432H393v120Zm0-228h93q33 0 48-17t15-38q0-24-17-39t-44-15h-95v109Z', viewBox: '0 -960 960 960' },
  'italic': { d: 'M200-200v-100h160l120-360H320v-100h400v100H580L460-300h140v100H200Z', viewBox: '0 -960 960 960' },
  'strike': { d: 'M80-400v-80h800v80H80Zm340-160v-120H200v-120h560v120H540v120H420Zm0 400v-160h120v160H420Z', viewBox: '0 -960 960 960' },
  'list': { d: 'M360-200v-80h480v80H360Zm0-240v-80h480v80H360Zm0-240v-80h480v80H360ZM200-160q-33 0-56.5-23.5T120-240q0-33 23.5-56.5T200-320q33 0 56.5 23.5T280-240q0 33-23.5 56.5T200-160Zm0-240q-33 0-56.5-23.5T120-480q0-33 23.5-56.5T200-560q33 0 56.5 23.5T280-480q0 33-23.5 56.5T200-400Zm0-240q-33 0-56.5-23.5T120-720q0-33 23.5-56.5T200-800q33 0 56.5 23.5T280-720q0 33-23.5 56.5T200-640Z', viewBox: '0 -960 960 960' },
  'list-ordered': { d: 'M120-80v-60h100v-30h-60v-60h60v-30H120v-60h120q17 0 28.5 11.5T280-280v40q0 17-11.5 28.5T240-200q17 0 28.5 11.5T280-160v40q0 17-11.5 28.5T240-80H120Zm0-280v-110q0-17 11.5-28.5T160-510h60v-30H120v-60h120q17 0 28.5 11.5T280-560v70q0 17-11.5 28.5T240-450h-60v30h100v60H120Zm60-280v-180h-60v-60h120v240h-60Zm180 440v-80h480v80H360Zm0-240v-80h480v80H360Zm0-240v-80h480v80H360Z', viewBox: '0 -960 960 960' },
  'quote': { d: 'm228-240 92-160q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 23-5.5 42.5T458-480L320-240h-92Zm360 0 92-160q-66 0-113-47t-47-113q0-66 47-113t113-47q66 0 113 47t47 113q0 23-5.5 42.5T818-480L680-240h-92ZM320-500q25 0 42.5-17.5T380-560q0-25-17.5-42.5T320-620q-25 0-42.5 17.5T260-560q0 25 17.5 42.5T320-500Zm360 0q25 0 42.5-17.5T740-560q0-25-17.5-42.5T680-620q-25 0-42.5 17.5T620-560q0 25 17.5 42.5T680-500Zm0-60Zm-360 0Z', viewBox: '0 -960 960 960' },
  'code': { d: 'M320-240 80-480l240-240 57 57-184 184 183 183-56 56Zm320 0-57-57 184-184-183-183 56-56 240 240-240 240Z', viewBox: '0 -960 960 960' },
  'code-block': { d: 'M560-160v-80h120q17 0 28.5-11.5T720-280v-80q0-38 22-69t58-44v-14q-36-13-58-44t-22-69v-80q0-17-11.5-28.5T680-720H560v-80h120q50 0 85 35t35 85v80q0 17 11.5 28.5T840-560h40v160h-40q-17 0-28.5 11.5T800-360v80q0 50-35 85t-85 35H560Zm-280 0q-50 0-85-35t-35-85v-80q0-17-11.5-28.5T120-400H80v-160h40q17 0 28.5-11.5T160-600v-80q0-50 35-85t85-35h120v80H280q-17 0-28.5 11.5T240-680v80q0 38-22 69t-58 44v14q36 13 58 44t22 69v80q0 17 11.5 28.5T280-240h120v80H280Z', viewBox: '0 -960 960 960' },
  'h1': { d: 'M200-280v-400h80v160h160v-160h80v400h-80v-160H280v160h-80Zm480 0v-320h-80v-80h160v400h-80Z', viewBox: '0 -960 960 960' },
  'h2': { d: 'M120-280v-400h80v160h160v-160h80v400h-80v-160H200v160h-80Zm400 0v-160q0-33 23.5-56.5T600-520h160v-80H520v-80h240q33 0 56.5 23.5T840-600v80q0 33-23.5 56.5T760-440H600v80h240v80H520Z', viewBox: '0 -960 960 960' },
  'h3': { d: 'M120-280v-400h80v160h160v-160h80v400h-80v-160H200v160h-80Zm400 0v-80h240v-80H600v-80h160v-80H520v-80h240q33 0 56.5 23.5T840-600v240q0 33-23.5 56.5T760-280H520Z', viewBox: '0 -960 960 960' },
  'minus': { d: 'M160-440v-80h640v80H160Z', viewBox: '0 -960 960 960' },
  'checklist': { d: 'M222-200 80-342l56-56 85 85 170-170 56 57-225 226Zm0-320L80-662l56-56 85 85 170-170 56 57-225 226Zm298 240v-80h360v80H520Zm0-320v-80h360v80H520Z', viewBox: '0 -960 960 960' },
  'table-add-row': { d: 'M200-160h560v-240H200v240Zm640 80H120v-720h160v80h-80v240h560v-240h-80v-80h160v720ZM480-480Zm0 80v-80 80Zm0 0Zm-40-240v-80h-80v-80h80v-80h80v80h80v80h-80v80h-80Z', viewBox: '0 -960 960 960' },
  'table-add-col': { d: 'M160-760v560h240v-560H160ZM80-120v-720h720v160h-80v-80H480v560h240v-80h80v160H80Zm400-360Zm-80 0h80-80Zm0 0Zm320 120v-80h-80v-80h80v-80h80v80h80v80h-80v80h-80Z', viewBox: '0 -960 960 960' },
  'table-row': { d: 'M760-200v-120H200v120h560Zm0-200v-160H200v160h560Zm0-240v-120H200v120h560ZM200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200Z', viewBox: '0 -960 960 960' },
  'table': { d: 'M120-200v-560q0-33 23.5-56.5T200-840h560q33 0 56.5 23.5T840-760v560q0 33-23.5 56.5T760-120H200q-33 0-56.5-23.5T120-200Zm80-400h560v-160H200v160Zm213 200h134v-120H413v120Zm0 200h134v-120H413v120ZM200-400h133v-120H200v120Zm427 0h133v-120H627v120ZM200-200h133v-120H200v120Zm427 0h133v-120H627v120Z', viewBox: '0 -960 960 960' },
  'more-vert': { d: 'M480-160q-33 0-56.5-23.5T400-240q0-33 23.5-56.5T480-320q33 0 56.5 23.5T560-240q0 33-23.5 56.5T480-160Zm0-240q-33 0-56.5-23.5T400-480q0-33 23.5-56.5T480-560q33 0 56.5 23.5T560-480q0 33-23.5 56.5T480-400Zm0-240q-33 0-56.5-23.5T400-720q0-33 23.5-56.5T480-800q33 0 56.5 23.5T560-720q0 33-23.5 56.5T480-640Z', viewBox: '0 -960 960 960' },
};

/**
 * Icon names are checked at compile time on purpose: a typo used to fall back to
 * the document glyph silently, which is why two buttons looked identical.
 */
export type IconName = keyof typeof paths | keyof typeof symbols;

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
  fill?: boolean;
}

export function Icon({ name, size = 14, className, style, strokeWidth = 1.6, fill }: IconProps) {
  const symbol = name in symbols ? symbols[name as keyof typeof symbols] : undefined;
  if (symbol) {
    return (
      <svg
        aria-hidden="true"
        width={size}
        height={size}
        viewBox={symbol.viewBox}
        className={className}
        style={{ flex: '0 0 auto', display: 'block', ...style }}
        fill="currentColor"
      >
        <path d={symbol.d} />
      </svg>
    );
  }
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
      <path d={paths[name as keyof typeof paths]} />
    </svg>
  );
}
