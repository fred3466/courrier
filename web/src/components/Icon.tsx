/** Icônes en SVG, tracées au trait (24 × 24). Aucune ressource distante. */
const PATHS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M11 4.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM20 20l-4.3-4.3',
  refresh: 'M20 11a8 8 0 0 0-14.3-4.3L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14.3 4.3L20 15.5M20 20v-4.5h-4.5',
  compose: 'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  inbox: 'M4 13l2.5-7h11L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5zM4 13h4.5l1 2.5h5l1-2.5H20',
  tag: 'M3.5 12.5V5A1.5 1.5 0 0 1 5 3.5h7.5l8 8a1.5 1.5 0 0 1 0 2.1l-6.4 6.4a1.5 1.5 0 0 1-2.1 0l-8.5-7.5zM8 8h.01',
  file: 'M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V3.5zM14 3.5v4h4M9 13h6M9 16.5h4',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  back: 'M19 12H5M11 6l-6 6 6 6',
  close: 'M6 6l12 12M18 6L6 18',
  archive: 'M4 5h16v4H4zM5.5 9v9.5a.5.5 0 0 0 .5.5h12a.5.5 0 0 0 .5-.5V9M10 13h4',
  trash: 'M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5',
  more: 'M12 5h.01M12 12h.01M12 19h.01',
  reply: 'M10 8L5 12.5l5 4.5M5 12.5h9a5 5 0 0 1 5 5V19',
  replyAll: 'M8 8l-5 4.5L8 17M13 8l-5 4.5 5 4.5M8 12.5h7a5 5 0 0 1 5 5V19',
  forward: 'M14 8l5 4.5-5 4.5M19 12.5h-9a5 5 0 0 0-5 5V19',
  attach: 'M19.5 11.5l-7.8 7.8a4.5 4.5 0 0 1-6.4-6.4l8.5-8.5a3 3 0 0 1 4.2 4.2l-8.4 8.5a1.5 1.5 0 0 1-2.2-2.1l7.8-7.8',
  star: 'M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z',
  pin: 'M9 4h6l-1 6 3 3.5H7L10 10 9 4zM12 13.5V20',
  bell: 'M6 16.5H4l2-3.5V9a6 6 0 0 1 12 0v4l2 3.5H6zM10 19.5a2 2 0 0 0 4 0',
  bellOff: 'M6.3 6.3A6 6 0 0 0 6 9v4l-2 3.5h12.5M18 13V9a6 6 0 0 0-9-5.2M10 19.5a2 2 0 0 0 4 0M4 4l16 16',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  plus: 'M12 5v14M5 12h14',
  chevronDown: 'M6 9l6 6 6-6',
  chevronUp: 'M6 15l6-6 6 6',
  chevronRight: 'M9 6l6 6-6 6',
  chevronsUp: 'M6 12l6-6 6 6M6 18l6-6 6 6',
  flame: 'M12 3c.5 3-1.5 4.5-3 6.5C7.5 11.5 7 13 7 14.5a5 5 0 0 0 10 0c0-2-1-3.5-2-4.5-.3 1.2-.8 2-1.7 2.5.4-3-.3-6.5-1.3-9.500z',
  mail: 'M4 6h16v12H4zM4 7l8 6.5L20 7',
  mailOpen: 'M4 10l8-5.5 8 5.5v9H4v-9zM4 10l8 5.5 8-5.5',
  merge: 'M6 4v4a6 6 0 0 0 12 0V4M12 14v6M9 17l3 3 3-3',
  split: 'M12 4v6M12 10a6 6 0 0 0-6 6v4M12 10a6 6 0 0 1 6 6v4M3.5 17.500L6 20l2.5-2.5M15.5 17.500L18 20l2.5-2.5',
  palette: 'M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-1 2-2 0-1.300-1-1.700-1-2.800 0-1 .8-1.700 1.800-1.700H17a3.500 3.500 0 0 0 3.500-3.500C20.500 6.600 16.700 3.500 12 3.500zM7.500 12h.01M9.500 8h.01M14.500 7.500h.01',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 0 0 0-17zM12 8v4.5l3 2',
  send: 'M4 12l16-8-6 16-2.5-6.5L4 12zM11.5 13.500L20 4',
  layers: 'M12 4l8 4.5-8 4.5-8-4.5L12 4zM4 12.500l8 4.500 8-4.500M4 16.500L12 21l8-4.500',
  list: 'M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01',
  link: 'M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1',
  wand: 'M5 19L16 8M14 6l4 4M18.500 3v3M17 4.500h3M7 4v2.500M5.750 5.250h2.500M19 14v2.500M17.750 15.250h2.500',
  alert: 'M12 4l9 15.500H3L12 4zM12 10v4.500M12 17.500h.01',
  info: 'M12 3.500a8.500 8.500 0 1 0 0 17a8.500 8.500 0 0 0 0-17zM12 11v5.500M12 7.800h.01',
  folder: 'M4 6.500h5.500l2 2.500H20v9.500a.5.5 0 0 1-.5.5h-15a.5.5 0 0 1-.5-.5V6.500z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20a7.500 7.500 0 0 1 15 0',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  plug: 'M9 3.500v4M15 3.500v4M6.500 7.500h11v4a5.500 5.500 0 0 1-11 0v-4zM12 17v3.500',
  at: 'M16 12a4 4 0 1 0-1.200 2.900M16 8v5a2.200 2.200 0 0 0 4.400 0V12a8.400 8.400 0 1 0-3.400 6.800',
  text: 'M5 6h14M12 6v13M9 19h6',
  moveTo: 'M14 5l5 5-5 5M19 10H9a5 5 0 0 0-5 5v4',
  image: 'M4 5h16v14H4zM4 15l4.500-4.500L13 15l2.500-2.500L20 17M15 9h.01',
  eye: 'M2.500 12s3.500-6.500 9.500-6.500 9.500 6.500 9.500 6.500-3.500 6.500-9.500 6.500S2.500 12 2.500 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, filled = false, className }: { name: IconName; size?: number; filled?: boolean; className?: string }) {
  return (
    <svg
      className={className ? `icon ${className}` : 'icon'}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={name === 'more' ? 2.8 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
