// The colours of the pens, and how they change on dark paper.
import { isDark } from "./paper.js";

export const PENS = ["#17233B", "#1F49C7", "#D8343B", "#17803D", "#7A3FC4"];
export const MARKERS = ["#FFE552", "#A8F0A0", "#A5DCFF", "#FFB8D9", "#FFCF8F"];
// Everybody can choose five of each, see kit.js. These are offered for that
export const MORE = {
  pens: ["#17233B", "#000000", "#6B7687", "#8A5A3C", "#A01E3C", "#D8343B", "#F07F1D", "#E0A100", "#7C9A1E", "#17803D", "#0E8C8C", "#1AA0D8", "#1F49C7", "#7A3FC4", "#C02E8C", "#E2589B", "#FFFFFF"],
  marks: ["#FFE552", "#D9F26B", "#A8F0A0", "#8FE8D0", "#A5DCFF", "#B9C9FF", "#D9BBFF", "#FFB8D9", "#FFB3B0", "#FFCF8F", "#DADFE7"],
};
export const BACKS = ["#FFF6B8", "#FFFFFF", "#DDEBFF", "#DDF5DD", "#FFE3EE", "#FFE8CF", "#ECE3FC", "#E9EDF3"]; // behind the text of a box
// On dark paper the same pens write in lighter colours
const DUSK = { "#17233B": "#F3F5F9", "#1F49C7": "#86A6FF", "#D8343B": "#FF7D83", "#17803D": "#62D18D", "#7A3FC4": "#BF98FF" }, DAY = Object.fromEntries(Object.entries(DUSK).map(([a, b]) => [b, a]));
export const inkOn = (page, c) => (isDark(page?.pc) ? DUSK[c] : DAY[c]) || c;
