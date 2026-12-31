const paths = {
  play: "M6 4l13 8-13 8Z",
  pause: "M8 5v14M16 5v14",
  piano:
    "M5.500 5h13A1.500 1.500 0 0120 6.500v11a1.500 1.500 0 01-1.500 1.500h-13A1.500 1.500 0 014 17.500v-11A1.500 1.500 0 015.500 5ZM9.200 13v6m5.600-6v6M8 5v8h2.400V5m3.200 0v8H16V5",
  down: "M6 9l6 6 6-6",
  undo: "M9 5L4 10l5 5M4 10h10a6 6 0 010 12",
  redo: "M15 5l5 5-5 5m5-5H10a6 6 0 000 12",
  export: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  mic: "M9 5a3 3 0 016 0v7a3 3 0 01-6 0zM5 11a7 7 0 0014 0m-7 7v4",
  listen: "M3 10v4m4-9v14m5-17v20m5-15v10m4-7v4",
  back: "M5 5v14M19 5L8 12l11 7Z",
  loop: "M5 6h12l-3-3m3 3-3 3M5 6a6 6 0 00-2 8m16 4H7l3 3m-3-3 3-3m9 3a6 6 0 002-8",
  send: "M12 20V4m-7 7 7-7 7 7",
  tools: "M3 7h5m4 0h9M3 17h9m4 0h5M8 4v6m8 4v6",
  help: "M9 9a3 3 0 116 0c0 3-3 2-3 5m0 3v.1M22 12a10 10 0 11-20 0 10 10 0 0120 0",
  sound: "M4 10v4h3l5 4V6L7 10Zm12-1a4 4 0 010 6m2.5-8.500a8 8 0 010 11",
  muted: "M4 10v4h3l5 4V6L7 10Zm12.500 0 4 4m0-4-4 4",
  trash: "M5 7h14M10 7V4.500h4V7M7 7l1 12.500h8L17 7m-7 4v5m4-5v5",
  close: "M6 6l12 12M6 18L18 6",
};
export function I(p: { n: keyof typeof paths }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={paths[p.n]} />
    </svg>
  );
}
