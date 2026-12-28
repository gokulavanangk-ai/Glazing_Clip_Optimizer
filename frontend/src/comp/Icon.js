import React from "react";

const shapes = {
  mark: <><path d="M4 17 10 5h4l6 12-6 2-4-8-4 8z"/><path d="M8 15h8"/></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/><circle cx="12" cy="12" r="7"/></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16"/>, close: <path d="M5 5l14 14M19 5 5 19"/>,
  user: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
  logout: <><path d="M10 4H5v16h5M14 8l4 4-4 4M8 12h10"/></>,
  clipboard: <><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M8 10h8M8 14h8M8 18h5"/></>,
  chart: <><path d="M4 20V5M4 20h16M8 16v-4m4 4V7m4 9v-6"/></>,
  ruler: <><path d="M3 16 16 3l5 5L8 21z"/><path d="m11 8 2 2M8 11l2 2M14 5l2 2"/></>,
  folder: <><path d="M3 6h7l2 2h9v11H3z"/><path d="M3 6V4h7l2 2"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
  bolt: <><path d="m13 2-8 12h6l-1 8 9-12h-6z"/></>,
  print: <><path d="M6 9V3h12v6M6 18H4V9h16v9h-2"/><path d="M6 14h12v7H6zM17 11h.01"/></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></>,
  alert: <><path d="M12 3 2.5 20h19z"/><path d="M12 9v4m0 3v.01"/></>,
  check: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  key: <><circle cx="8" cy="10" r="4"/><path d="m11 13 7 7m-3-3 2-2m-4 0 2-2"/></>,
  palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.7 1.7 1.7 0 0 1 1-3.1h2a4 4 0 0 0 4-4C21 6 17 3 12 3z"/><path d="M7 10h.01M10 7h.01M15 7h.01"/></>
};

export default function Icon({ name, size = 20, className = "" }) {
  return <svg aria-hidden="true" focusable="false" className={`ui-icon ${className}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{shapes[name] || shapes.grid}</svg>;
}
