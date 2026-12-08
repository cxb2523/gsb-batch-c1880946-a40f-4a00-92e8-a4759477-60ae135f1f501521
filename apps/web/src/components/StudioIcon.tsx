const paths = {
  film: 'M4 4h16v16H4z M4 9h16 M4 15h16 M9 4v5 M15 4v5 M9 15v5 M15 15v5',
  home: 'M3 11l9-7 9 7 M5 10v10h5v-5h4v5h5V10',
  folder: 'M3 7h7l2 2h9v10H3z M3 7V5h7l2 2h8v2',
  library: 'M6 4h14v14H6z M3 7v14h14 M11 8l5 3-5 3z',
  check: 'M9 4h6 M8 4H5v16h14V4h-3 M8 12l3 3 5-5',
  layers: 'M12 3l9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  send: 'M3 4l18 8-18 8 4-8z M7 12h14',
  nodes: 'M4 5h5v5H4z M15 14h5v5h-5z M9 7.5h4v9h2',
  jobs: 'M4 5h16 M4 12h16 M4 19h16 M7 3v4 M15 10v4 M10 17v4',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  server: 'M4 5h16v6H4z M4 13h16v6H4z M7 8h.01 M7 16h.01 M10 8h7 M10 16h7',
  box: 'M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4 M12 12v8',
  tree: 'M9 4h6v4H9z M4 16h6v4H4z M14 16h6v4h-6z M12 8v4H7v4 M12 12h5v4',
  users:
    'M14 18a5 5 0 00-10 0 M17 10a3 3 0 010 6 M16 14a4 4 0 014 4 M12 8a3 3 0 11-6 0 3 3 0 016 0z',
  shield: 'M12 3l7 3v5c0 4-3 7-7 10-4-3-7-6-7-10V6z M9 12l2 2 4-4',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  close: 'M6 6l12 12 M18 6L6 18',
  logout: 'M10 5H5v14h5 M10 12h10 M16 8l4 4-4 4',
  arrow: 'M4 12h16 M14 6l6 6-6 6',
  chevron: 'M9 6l6 6-6 6',
} as const;

export type StudioIconName = keyof typeof paths;

export function StudioIcon({ name, size = 20 }: { name: StudioIconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function StudioBrand() {
  return (
    <>
      <span className="studio-mark">
        <StudioIcon name="film" size={22} />
      </span>
      <span className="studio-brand-label">
        <strong>FrameRelay</strong>
        <small>视频制作台</small>
      </span>
    </>
  );
}
