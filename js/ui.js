// Buttons, menus, dialogs and messages.
import { h, clamp } from "./util.js";

// 24 x 24 line icons
const I = {
  back: "M15 5l-7 7 7 7", close: "M6 6l12 12M18 6L6 18", more: "M5 12h.01M12 12h.01M19 12h.01", check: "M5 13l4.5 4.5L19 7", plus: "M12 5v14M5 12h14", minus: "M5 12h14", up: "M6 15l6-6 6 6", down: "M6 9l6 6 6-6",
  book: "M6 3.5h12.500V20.500H6zM9 3.5v17M12 8h4M12 11h3",
  pen: "M4 20l1.2-4.6L16.6 4a1.9 1.9 0 0 1 2.7 0l.7.7a1.9 1.9 0 0 1 0 2.7L8.6 18.8 4 20zM14.5 6.1l3.4 3.4",
  marker: "M9 14l-3.5 3.5V20H9l2.5-2.5M9 14l7.4-8.6a1.6 1.6 0 0 1 2.3-.1l1.9 1.9a1.6 1.6 0 0 1-.1 2.3L12 17M9 14l3 3M4 22h16",
  freehl: "M10.500 12.500L8 15v2.500h2.500l2-2M10.500 12.500l6.300-7.200a1.500 1.500 0 0 1 2.200-.1l1.500 1.500a1.500 1.500 0 0 1-.1 2.200l-7.200 6.300M10.500 12.500l2.700 2.700M3 21c1.800-2.200 3.300-2.200 5 0s3.300 2.200 5 0 3.300-2.200 5 0c.9 1.100 1.900 1.300 3 .8",
  eraser: "M8.5 20H20M5.2 14.8L14.4 5.6a1.8 1.8 0 0 1 2.6 0l2.4 2.4a1.8 1.8 0 0 1 0 2.6L10 20H8L5.2 17.4a1.8 1.8 0 0 1 0-2.6zM10 10l5 5",
  lasso: "M12 4c4.7 0 8.5 2.5 8.5 5.7S16.7 15.4 12 15.4 3.5 12.900 3.5 9.700 7.300 4 12 4zM7.200 14.400c-1.700.6-2.300 2-1.300 3 .9.9 2.500.4 2.500-.9 0-1-.7-1.700-1.200-2.100M6 17.600c.1 1.400-.3 2.600-1.200 3.400",
  shape: "M4 13h8v7H4zM16 4.200a4.300 4.300 0 1 1 0 8.600 4.300 4.300 0 0 1 0-8.600z", line: "M5 19L19 5", arrow: "M5 19L19 5M10 5h9v9", rect: "M4 6h16v12H4z", oval: "M12 6c5 0 8.500 2.600 8.500 6s-3.500 6-8.500 6-8.500-2.600-8.500-6S7 6 12 6z",
  text: "M5 7V5h14v2M12 5v14M9 19h6", image: "M4 5h16v14H4zM4 16l4.500-4.500 4 4 2.500-2.500L20 17M15.500 9.500h.01", undo: "M8 5L4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3", redo: "M16 5l4 4-4 4M20 9H10a6 6 0 0 0 0 12h3",
  search: "M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zM15.300 15.300L20 20", cut: "M5.500 15a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5zM18.500 15a2.500 2.500 0 1 1 0 5 2.500 2.500 0 0 1 0-5zM7.200 15.600L18 4M16.800 15.600L6 4", paste: "M9 5H6v15h12V5h-3M9 3.500h6v3.500H9zM12 10.500v6M9.500 14.200l2.500 2.500 2.500-2.500", tabs: "M3.500 8.500h17v11h-17zM5.500 8.500v-4h6v4M11.500 5.500h6v3", side: "M3.500 4.500h17v15h-17zM11.500 4.500v15M6 8.500h2.800M6.800 12h2.200M6.800 15.500h2.200", unfold: "M8 9l4-4 4 4M8 15l4 4 4-4", foldup: "M8 5l4 4 4-4M8 19l4-4 4 4", panel: "M4 5h16v14H4zM9.500 5v14", list: "M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01", grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  bookmark: "M7 4h10v16l-5-4-5 4z", note: "M6 4h12v16H6zM9 9h6M9 13h6", pageadd: "M14 3H6v18h7M14 3l4 4v5M14 3v4h4M18 15v6M15 18h6", rotate: "M19 12a7 7 0 1 1-2.200-5.100M19 4v4h-4", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v5M14 11v5",
  cloud: "M7 18a4 4 0 0 1-.6-7.950A5.500 5.500 0 0 1 17 9.500a4.300 4.300 0 0 1 .3 8.500z", cloudok: "M7 18a4 4 0 0 1-.6-7.950A5.500 5.500 0 0 1 17 9.500a4.300 4.300 0 0 1 .3 8.500zM9.300 13.300l2 2 3.700-3.900", cloudup: "M7 18a4 4 0 0 1-.6-7.950A5.500 5.500 0 0 1 17 9.500a4.300 4.300 0 0 1 .3 8.500M12 20v-7M9.500 15l2.500-2.500 2.500 2.500", clouddown: "M7 17a4 4 0 0 1-.6-7.950A5.500 5.500 0 0 1 17 8.500a4.300 4.300 0 0 1 .3 8.500M12 12v8M9.500 17.500L12 20l2.500-2.500", cloudoff: "M4 4l16 16M8.500 7A5.500 5.500 0 0 1 17 9.500a4.300 4.300 0 0 1 3 6.900M17 18H7a4 4 0 0 1-.6-7.950", warn: "M12 4l9 16H3zM12 10v4.500M12 17.300h.01",
  camera: "M4 8h3.500L9 5.500h6L16.500 8H20v11H4zM12 10.200a3.200 3.200 0 1 1 0 6.400 3.200 3.200 0 0 1 0-6.400z", box22: "M5 4h6v7H5zM13 4h6v7h-6zM5 13h6v7H5zM13 13h6v7h-6z", box12: "M5.500 4h13v7h-13zM5.500 13h13v7h-13z", box12t: "M3.500 4H14v7H3.500zM3.500 13H14v7H3.500zM17 5h4M17 8h4M17 14h4M17 17h4", box23: "M5 3.500h6v4.600H5zM13 3.500h6v4.600h-6zM5 9.700h6v4.600H5zM13 9.700h6v4.600h-6zM5 15.900h6v4.600H5zM13 15.900h6v4.600h-6z",
  zoomin: "M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zM15.300 15.300L20 20M10.500 8v5M8 10.500h5", zoomout: "M10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13zM15.300 15.300L20 20M8 10.500h5", swap: "M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3",
  smaller: "M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6M14 6.500V10h3.500M10 17.500V14H6.500",
  crop: "M7 2.500V17h14.500M2.500 7H17v14.500", lock: "M6.500 11h11v9h-11zM8.500 11V8a3.500 3.500 0 0 1 7 0v3", unlock: "M6.500 11h11v9h-11zM8.500 11V8a3.500 3.500 0 0 1 6.800-1.200", merge: "M5 3.500h14V20.500H5zM8 7.500h8v6H8zM8 17h8", whole: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  imagepage: "M14 3H6v18h7M14 3l4 4v5M14 3v4h4M6 16l3.500-3.500 2.500 2.500M10.500 8.500h.01M18 15v6M15 18h6", titled: "M14 3H6v18h12V7zM14 3v4h4M9 11.500V10.500h6v1M12 10.500v6M11 16.500h2",
  up1: "M7 3.500h10v17H7z", up2: "M3 5.500h8v13H3zM13 5.500h8v13h-8z", up3: "M6.500 2.500h11v8.500h-11zM6.500 13h11v8.500h-11z", up4: "M5 3h6v8H5zM13 3h6v8h-6zM5 13h6v8H5zM13 13h6v8h-6z",
  cursor: "M8.500 3.800c1.900 0 3.500.8 3.500 2.700v11c0 1.900-1.600 2.700-3.500 2.700M15.500 3.800c-1.900 0-3.500.8-3.500 2.700M12 17.500c0 1.900 1.600 2.700 3.500 2.700M9.800 12h4.400", backing: "M4 4.500h16v10.500l-4.800 4.500H4zM20 15h-4.800v4.500M7.800 9h8.400M7.800 12.500h5",
  hand: "M8 12.500V6.400a1.400 1.400 0 0 1 2.800 0V11M10.800 10.500V4.900a1.400 1.400 0 0 1 2.800 0v5.600M13.600 10.500V5.900a1.400 1.400 0 0 1 2.800 0V11.500M16.400 9.200a1.400 1.400 0 0 1 2.800 0V15c0 3.500-2.300 5.500-5.600 5.500-2.700 0-4.300-1.200-5.600-3.500l-2.700-3.900c-.8-1.500 1.100-2.600 2.100-1.300L8 12.500",
  updown: "M7 3h10v7H7zM7 21v-7h10v7M20.500 8v8M18.700 14.200l1.800 1.800 1.800-1.800", sideways: "M3 7h7v10H3zM21 7h-7v10h7M8 20.500h8M14.200 18.700l1.800 1.800-1.800 1.800",
  sort: "M7 5v14M4 16l3 3 3-3M13.500 6.500H20M13.500 12h5M13.500 17.500h3", fit: "M4 12h16M7.500 8.500L4 12l3.500 3.500M16.500 8.500L20 12l-3.500 3.500", fithigh: "M12 4v16M8.500 7.500L12 4l3.500 3.500M8.500 16.500L12 20l3.500-3.500",
  sync: "M5 12a7 7 0 0 1 12-4.900L19 9M19 5v4h-4M19 12a7 7 0 0 1-12 4.900L5 15M5 19v-4h4", deviceok: "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM9.200 12.200l2 2 3.700-4", device: "M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2", folder: "M3.500 6h6l2 2.500h9V19h-17z", folderadd: "M3.500 6h6l2 2.500h9V19h-17zM12 11v5M9.500 13.500h5",
  drive: "M4 14h16v5H4zM4 14l3-9h10l3 9M16.500 16.500h.01", info: "M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 11.300v4.700M12 8v.2", clock: "M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 8v4.500l3 1.800", star: "M12 4l2.500 5.200 5.700.7-4.200 3.900 1.100 5.600L12 16.600l-5.100 2.800L8 13.800 3.800 9.900l5.700-.7z", people: "M9 5a3.200 3.200 0 1 1 0 6.400A3.200 3.200 0 0 1 9 5zM3 19c.4-3.200 2.800-5 6-5s5.600 1.800 6 5M15.500 5.400a3 3 0 0 1 0 5.700M17.500 14.300c2 .6 3.200 2.200 3.500 4.700",
  share: "M12 4v11M8 7.500L12 3.700l4 3.800M7 11H5v9h14v-9h-2", save: "M12 4v11M8 11.500l4 3.800 4-3.800M5 19h14", pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7", ocr: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 9h8M12 9v7", moon: "M19 14.500A7.500 7.500 0 0 1 9.500 5a7.500 7.500 0 1 0 9.500 9.500z", settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4", link: "M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1", copy: "M9 9h10v11H9zM5 15V4h10", duplicate: "M9 9h10v11H9zM5 15V4h10M14 12v5M11.500 14.500h5", rename: "M4 20h5M14 5l5 5L9 20H4v-5z", info: "M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM12 11v5M12 8h.01", qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2", finger: "M9 11V5.500a1.500 1.500 0 0 1 3 0V11M12 10.500a1.500 1.500 0 0 1 3 0V12M15 11.500a1.500 1.500 0 0 1 3 0V15c0 3.300-2 5.500-5.200 5.500-2.400 0-3.700-1-4.900-3L5.500 13.700c-.8-1.500 1-2.600 2-1.400L9 14", fingeroff: "M9 11V5.500a1.500 1.500 0 0 1 3 0V11M12 10.500a1.500 1.500 0 0 1 3 0V12M15 11.500a1.500 1.500 0 0 1 3 0V15c0 3.300-2 5.500-5.200 5.500-2.400 0-3.700-1-4.900-3L5.500 13.700c-.8-1.500 1-2.600 2-1.400L9 14M4 4l16 16", file: "M7 3h7l4 4v14H7zM14 3v4h4",
  palette: "M12 4a8 8 0 1 0 0 16c1.300 0 1.900-1 1.500-2-.5-1.300.4-2.500 1.800-2.500H17a3 3 0 0 0 3-3C20 7.600 16.400 4 12 4zM7.800 12h.01M9.800 8.300h.01M14.200 8.300h.01M16.600 11.500h.01",
  indent: "M4 5h16M11 10h9M11 14h9M4 19h16M4 9.500l3 2.500-3 2.500", outdent: "M4 5h16M11 10h9M11 14h9M4 19h16M7 9.500L4 12l3 2.500",
  split: "M3.500 5h17v14h-17zM12 5v14M6 9h3M6 12h3M15 9h3M15 12h3M15 15h3", stack: "M5 3.500h14v17H5zM5 12h14M8 7h8M8 15.500h8",
  tag: "M3.500 6.500h9.700a2 2 0 0 1 1.500.700l4.800 4.800-4.800 4.800a2 2 0 0 1-1.500.700H3.500z",
  shelf: "M5 5h3.500v12.500H5zM8.500 7.500H12v10H8.500zM13.300 7.200l3.300-.9 2.900 10.400-3.300.9zM3.500 20.500h17", select: "M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM8.500 12.300l2.500 2.500 4.500-5", move: "M3.500 6h6l2 2.500h9V19h-17zM8.800 13.700h6M12.500 11.200l2.500 2.500-2.500 2.500",
  stamp: "M9 5.200a3 3 0 0 1 6 0c0 2-1.400 2.800-1.400 4.700V12H18a1.800 1.800 0 0 1 1.800 1.800V17H4.200v-3.200A1.800 1.800 0 0 1 6 12h4.400V9.900C10.400 8 9 7.200 9 5.200zM5 20.500h14", archive: "M3.500 5h17v4.200h-17zM5 9.200V19.500h14V9.200M10 13h4", wipe: "M5 7h14M9.500 7V4.500h5V7M7 7l.8 12.500h8.400L17 7M10.200 10.500l3.600 5.500M13.800 10.500l-3.600 5.500", many: "M4 4h4v4.500H4zM10 4h4v4.500h-4zM16 4h4v4.500h-4zM4 10h4v4.500H4zM10 10h4v4.500h-4zM16 10h4v4.500h-4zM4 16h4v4.500H4zM10 16h4v4.500h-4zM16 16h4v4.500h-4z", weight: "M5 20V13h3v7zM10.500 20V9h3v11zM16 20V4h3v16z",
  bold: "M7.500 4.800h5.200a3.500 3.500 0 0 1 0 7H7.500zM7.500 11.800h6.200a3.700 3.700 0 0 1 0 7.400H7.500z", italic: "M10.500 4.500h7M6.500 19.500h7M14.300 4.500l-4.600 15", letter: "M6 17L12 3.500 18 17M8.200 12.300h7.600",
  left: "M4 6h16M4 10.500h10M4 15h16M4 19.500h10", center: "M4 6h16M7 10.500h10M4 15h16M7 19.500h10", right: "M4 6h16M10 10.500h10M4 15h16M10 19.500h10", justify: "M4 6h16M4 10.500h16M4 15h16M4 19.500h16",
  bullets: "M9.500 6H20M9.500 12H20M9.500 18H20M4.600 6h.8M4.600 12h.8M4.600 18h.8", numbers: "M10.500 6H20M10.500 12H20M10.500 18H20M4.200 4.700l1.500-.9V8.300M4 11c.3-1 2.500-1.100 2.500.2 0 1-2.500 1.500-2.500 2.700h2.700M4.100 16.300h2.300L5 17.900c2.100 0 1.900 2.500 0 2.400-.5 0-.8-.2-1-.6",
  spacing: "M12 6h8M12 12h8M12 18h8M6 4.500v15M3.800 6.700L6 4.500l2.200 2.200M3.800 17.300L6 19.500l2.200-2.200", heading: "M6.500 5v14M17.500 5v14M6.500 12h11", sup: "M4 9l7 9M11 9l-7 9M15 5c.4-1.600 3.700-1.800 3.700.3 0 1.500-3.700 2.200-3.700 4.200h4", sub: "M4 5l7 9M11 5l-7 9M15 15c.4-1.600 3.700-1.800 3.700.3 0 1.500-3.700 2.200-3.700 4.200h4",
  clear: "M5 5h12M11 5L9 15.500M14.500 14.500l5 5M19.500 14.500l-5 5", pagebreak: "M6 3v5.500h12V3M6 21v-5.500h12V21M3 12h2.500M8.500 12H11M13.500 12H16M18.500 12H21", page: "M5.500 3h13v18h-13zM8.500 7h7M8.500 10.500h7M8.500 14h4.500",
  underline: "M7 4v7a5 5 0 0 0 10 0V4M5 20h14", strike: "M4 12h16M16 7c-.6-1.800-2-2.700-4-2.700-2.400 0-4 1.200-4 3.200 0 1 .4 1.800 1.200 2.500M8 16c.4 2.200 2 3.500 4.200 3.500 2.500 0 4.100-1.300 4.100-3.300 0-.5-.1-1-.3-1.400", free: "M4 15c3-7 5-9 6.500-8s-2 7-.5 8 4-6 5.500-5-1.500 5 0 6 3-1 4.500-3", ball: "M5 19c4-9 9-13 14-14", fountain: "M5 19c1-5 5-11 14-14-2 7-7 12-14 14z",
};
export const icon = (name, size = 22) => {
  const t = document.createElement("template");
  t.innerHTML = `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${{ more: 2.8, bold: 2.5 }[name] || 1.7}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${I[name] || I.file}"/></svg>`;
  return t.content.firstChild;
};
// A PDF file, as people know it from Google Drive: a red page that says PDF
export const pdfSign = (size = 24) => {
  const t = document.createElement("template");
  t.innerHTML = `<svg class="pdfsign" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" role="img" aria-label="PDF"><path d="M5.500 1.500H14L20.500 8v12.500a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-17a2 2 0 0 1 2-2z" fill="#D92F2B"/><path d="M14 1.500V6a2 2 0 0 0 2 2h4.500z" fill="#F6A9A4"/><path d="M6.100 18.700v-6h1.500a1.750 1.750 0 0 1 0 3.500H6.100M10.700 18.700v-6h.8a3 3 0 0 1 0 6zM16 18.700v-6h2.500M16 15.700h2" stroke="#fff" stroke-width="1.450" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return t.content.firstChild;
};
export const btn = (name, label, onclick, props = {}) => h("button.ib", { type: "button", title: label, "aria-label": label, onclick, ...props }, icon(name));

// The system's own file window. Resolves with the files, or an empty list.
export function chooseFiles(props) {
  return new Promise(done => {
    const end = () => { input.remove(); done([...(input.files || [])]); };
    const input = h("input", { type: "file", onchange: end, oncancel: end, ...props });
    // iPhone will not open the file window for an input with the hidden attribute.
    input.style.cssText = "position:fixed;inset:0;width:100%;height:100%;opacity:0;font-size:16px";
    document.querySelectorAll("body > input[type=file]").forEach(x => x.remove());
    document.body.append(input);
    input.click();
  });
}

// A menu row the finger can tap. iPhone only opens the file window when the tap lands on the input, not when script calls click().
export function fileRow({ icon: name, label, hint, accept, multiple, onfiles }) {
  return h("label.mi", { style: { position: "relative" } }, icon(name || "device", 20), h("span", h("b", label), hint && h("small", hint)), h("input", {
    type: "file", accept, multiple,
    style: { position: "absolute", inset: "0", width: "100%", height: "100%", opacity: "0", fontSize: "16px" },
    onchange: e => {
      const files = [...(e.target.files || [])];
      e.target.value = "";
      document.querySelector(".veil")?.click();
      if (files.length) onfiles(files);
    },
  }));
}

// ---------- messages at the bottom ----------
let tray = null;
export function toast(text, { action, run, ms = 4200, kind = "" } = {}) {
  tray ||= document.body.appendChild(h(".toasts", { role: "status", "aria-live": "polite" }));
  const t = h(`.toast${kind ? "." + kind : ""}`, h("span", text), action && h("button", { type: "button", onclick: () => { t.remove(); run(); } }, action));
  tray.append(t);
  while (tray.children.length > 3) tray.firstChild.remove();
  setTimeout(() => t.remove(), ms);
  return { close: () => t.remove(), text: x => { t.firstChild.textContent = x; } };
}

// ---------- menu: items [{ icon, label, hint, run, on, danger, items, look: styles of the label }], elements or "-" ----------
// still: somebody is typing, and the cursor stays where it is
let open = null;
export function menu(anchor, items, { title, still } = {}) {
  open?.close();
  const box = h(".menu", { role: "menu" });
  const close = () => { if (open?.box !== box) return; open = null; back.remove(); box.remove(); if (still) document.removeEventListener("keydown", away, true); else anchor?.focus?.({ preventScroll: true }); };
  const away = e => { close(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); } };
  let own = false; // the press began on this menu or beside it. A finger that opened it by holding still is only being lifted: that is no choice
  const back = h(".veil", { onpointerdown: e => { own = true; e.preventDefault(); }, onclick: e => { if (own || !e.detail) close(); } }); // not on pointerdown: the tap would then also press what lies behind
  box.addEventListener("pointerdown", () => { own = true; }, true);
  box.addEventListener("click", e => { if (e.target.closest("input[type=file]")) return; if (e.detail && !own) { e.preventDefault(); e.stopPropagation(); } }, true);
  if (still) { document.addEventListener("keydown", away, true); for (const el of [box, back]) el.addEventListener("mousedown", e => { if (!e.target.closest("input")) e.preventDefault(); }); }
  const fill = (list, name, up) => {
    box.replaceChildren(...[name && h(".mtitle", up && btn("back", "Back", () => fill(items, title)), h("span", name)), ...list.map(it => {
      if (!it) return null;
      if (it === "-") return h("hr");
      if (it instanceof Node) return it;
      return h(`button.mi${it.danger ? ".danger" : ""}`, { type: "button", role: "menuitem", disabled: it.off, onclick: () => { if (it.items) return fill(it.items, it.label, true); close(); it.run?.(); } }, it.swatch ? h("i.sw", { style: { background: it.swatch } }) : icon(it.icon || "file", 20), h("span", h("b", it.look && { style: it.look }, it.label), it.hint && h("small", it.hint)), it.items ? icon("down", 16) : it.on !== undefined && h("em", it.on ? icon("check", 18) : ""));
    })].filter(Boolean));
    place();
    if (open?.box === box && !still) box.querySelector("button")?.focus({ preventScroll: true }); // else the keys no longer reach a second level
  };
  const spot = anchor?.getBoundingClientRect?.() || anchor; // measured once: the list behind the menu may be redrawn meanwhile
  const place = () => {
    const w = innerWidth, ht = innerHeight;
    if (w < 560) { box.classList.add("sheet-up"); return; }
    const a = spot || { left: w / 2, right: w / 2, top: ht / 2, bottom: ht / 2 }, b = box.getBoundingClientRect();
    box.style.left = `${clamp(a.right - b.width > 8 && a.left > w / 2 ? a.right - b.width : a.left, 8, w - b.width - 8)}px`;
    const below = a.bottom + 6 + b.height < ht - 8;
    box.style.top = `${below ? a.bottom + 6 : clamp(a.top - b.height - 6, 8, ht - b.height - 8)}px`;
  };
  document.body.append(back, box);
  open = { box, close };
  fill(items, title);
  if (!still) box.querySelector("button")?.focus({ preventScroll: true });
  if (items.filter(it => it?.on !== undefined).length > items.length / 2) box.querySelector("em .ic")?.closest(".mi").scrollIntoView({ block: "nearest" }); // a list to choose from: show what is chosen now
  box.addEventListener("keydown", e => {
    const list = [...box.querySelectorAll("button:not(:disabled)")], i = list.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); close(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length]?.focus(); }
    e.stopPropagation();
  });
  return { close };
}

// ---------- dialogs ----------
export function dialog({ title, body, actions = [], wide, onclose }) {
  const d = h(`dialog.dlg${wide ? ".wide" : ""}`, h("form", { method: "dialog", onsubmit: e => e.preventDefault() },
    h("header", h("h2", title), btn("close", "Close", () => d.close(""))),
    h(".body", body),
    actions.length > 0 && h("footer", actions.map(a => h(`button.${a.kind || "plain"}`, { type: a.kind === "primary" ? "submit" : "button", onclick: async e => { e.preventDefault(); if ((await a.run?.(d)) !== false) d.close(a.value ?? a.label); } }, a.label)))));
  d.addEventListener("close", () => { document.documentElement.classList.contains("lively") ? setTimeout(() => d.remove(), 180) : d.remove(); onclose?.(d.returnValue); }); // closed already, it only fades out
  d.addEventListener("click", e => { if (e.target === d) d.close(""); });
  d.addEventListener("keydown", e => e.stopPropagation());
  document.body.append(d);
  d.showModal();
  if (!d.querySelector(".body :is(input:not([type=radio],[type=checkbox],[hidden]), textarea, select)")) (d.querySelector("footer .primary") || d.querySelector("footer button"))?.focus();
  return d;
}
export const ask = (title, text, yes, { danger } = {}) => new Promise(ok => { let r = false; dialog({ title, body: h("p", text), actions: [{ label: "Cancel" }, { label: yes, kind: danger ? "danger" : "primary", run: () => { r = true; } }], onclose: () => ok(r) }); });
export function askText(title, { value = "", label = "", type = "text", yes = "OK", hint } = {}) {
  return new Promise(ok => {
    let r = null;
    const input = h("input", { type, value, "aria-label": label || title, autocomplete: "off", autocapitalize: "off", spellcheck: false });
    dialog({ title, body: h("label.field", label && h("span", label), input, hint && h("small", hint)), actions: [{ label: "Cancel" }, { label: yes, kind: "primary", run: () => { r = input.value; } }], onclose: () => ok(r) });
    input.focus();
    input.select();
  });
}
