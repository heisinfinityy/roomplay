const PATHS = {
  play: "M7 4.5v15l12.5-7.5z",
  pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z",
  back: "M20.200 2.500v11L12.200 8zM12 2.500v11L4 8z",
  forward: "M3.800 2.500v11L11.800 8zM12 2.500v11L20 8z",
  turn: "M4 2h7v12H4zM5.500 4.500v7h4v-7zM9 15.500h12V22H9zM13.500 3.500a7 7 0 0 1 6.200 6.200h2l-2.900 3.400-2.900-3.400h1.900a5 5 0 0 0-4.300-4.300z",
  sound: "M4 9.500v5h3.500L12 19V5L7.500 9.500zM14.500 8.500v7a4 4 0 0 0 0-7z",
  silent: "M4 9.500v5h3.500L12 19V5L7.500 9.500zM15 9l5.500 6-1.300 1.200L13.700 10.200zM19.200 7.800 20.500 9 15 15l-1.300-1.200z",
  full: "M4 4h6v2H6v4H4zM14 4h6v6h-2V6h-4zM4 14h2v4h4v2H4zM18 14h2v6h-6v-2h4z",
  mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11h2a4 4 0 0 0 8 0h2a6 6 0 0 1-5 5.900V20h-2v-3.100A6 6 0 0 1 6 11z",
  micOff:
    "M4.300 3 21 19.700 19.700 21l-4.100-4.100A6 6 0 0 1 13 17.900V21h-2v-3.100A6 6 0 0 1 6 12h2a4 4 0 0 0 6 3.400l-1.500-1.500A3 3 0 0 1 9 11v-.700L3 4.300zM12 3a3 3 0 0 1 3 3v4.500L9.200 4.900A3 3 0 0 1 12 3zM16 12h2a6 6 0 0 1-.500 2.300L16 12.800z",
  subtitles: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm1 6.500v2h4v-2zm6 0v2h8v-2zM5 15v2h8v-2zm10 0v2h4v-2z",
  close: "M6.400 5 12 10.600 17.600 5 19 6.400 13.400 12 19 17.600 17.600 19 12 13.400 6.400 19 5 17.600 10.600 12 5 6.400z",
  plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
};

/** `label` is written under the icon. */
export function Icon({ name, label }: { name: keyof typeof PATHS; label?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">
      <path d={PATHS[name]} />
      {label && <text x="12" y="22.500" textAnchor="middle" fontSize="8.500" fontWeight="750">{label}</text>}
    </svg>
  );
}
