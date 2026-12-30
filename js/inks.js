// The colours of the pens, and how they change on dark paper.
import { isDark } from "./paper.js";

export const PENS = ["#17233B", "#1F49C7", "#D8343B", "#17803D", "#7A3FC4"];
export const MARKERS = ["#FFE552", "#A8F0A0", "#A5DCFF", "#FFB8D9", "#FFCF8F"];
// On dark paper the same pens write in lighter colours
const DUSK = { "#17233B": "#F3F5F9", "#1F49C7": "#86A6FF", "#D8343B": "#FF7D83", "#17803D": "#62D18D", "#7A3FC4": "#BF98FF" }, DAY = Object.fromEntries(Object.entries(DUSK).map(([a, b]) => [b, a]));
export const inkOn = (page, c) => (isDark(page?.pc) ? DUSK[c] : DAY[c]) || c;
