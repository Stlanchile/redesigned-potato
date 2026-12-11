const paths = {
  road: 'M5 20 9 4h6l4 16M12 4v4m0 4v3m0 4v1',
  arrowLeft: 'm12 19-7-7 7-7M5 12h14',
  arrowRight: 'm12 5 7 7-7 7M5 12h14',
  down: 'm6 9 6 6 6-6',
  right: 'm9 6 6 6-6 6',
  expand: 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4',
  collapse: 'M4 8h4V4m12 4h-4V4M4 16h4v4m12-4h-4v4',
  more: 'M5 12h.01m7 0h.01m7 0h.01',
  camera: 'M3 8h4l2-3h6l2 3h4v12H3zM15 14a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 4 6 6',
  close: 'm6 6 12 12M18 6 6 18',
  network: 'M7 8l10 7M7 16 17 8M4 6h4v4H4zm0 8h4v4H4zm12-8h4v4h-4zm0 8h4v4h-4z',
  layers: 'm12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5',
  locate: 'M12 2v4m0 12v4M2 12h4m12 0h4M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM12 12h.01',
  pin: 'M19 10c0 5-7 10-7 10S5 15 5 10a7 7 0 0 1 14 0ZM12 10h.01',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  play: 'm8 5 12 7-12 7z',
  pause: 'M9 5v14m6-14v14',
  next: 'm6 5 10 7-10 7zM19 5v14',
  reset: 'M4 11a8 8 0 1 1 2 6m-2-6V5m0 6h6',
  check: 'm5 12 4 4L19 6',
  book: 'M12 20c-3-2-5-2-9-2V5c4 0 6 0 9 2 3-2 5-2 9-2v13c-4 0-6 0-9 2Zm0-13v13',
  doc: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6',
  signal: 'M3 12h4l3-6 4 12 3-6h4',
  send: 'm4 5 16 7-16 7 4-7zm4 7h12',
  reply: 'm9 10-4 4 4 4m-4-4h9a5 5 0 0 0 5-5V6',
  sense: 'm12 3 9 9-9 9-9-9zm0 5 4 4-4 4-4-4z',
  analysis: 'M12 3v18M3 12h18M6 6l12 12M18 6 6 18',
  handle: 'm12 3 8 4v10l-8 4-8-4V7Zm-8 4 8 4 8-4m-8 4v10',
  summarize: 'M4 5h16v4H4zm3 6h13v4H7zm4 6h9v3h-9z',
  operator: 'M15.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM5 20v-1a7 7 0 0 1 14 0v1',
  warning: 'M12 8v5m0 3h.01M11 3.8 3.1 18a1 1 0 0 0 .9 1.5h16a1 1 0 0 0 .9-1.5L13 3.8a1.2 1.2 0 0 0-2 0Z',
};

export function Icon({ name, size = 19 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.65}
      strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
