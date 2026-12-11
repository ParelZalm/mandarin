/* Projects (placeholder content: replace titles, copy, images and links). One per segment, in turning order. */
export type Project = { title: string; kind: string; year: number; tags: string[]; pal: string[]; copy: string; url?: string };

export const PROJECTS: Project[] = [
  { title: "Orchard",  kind: "Brand identity",      year: 2026, tags: ["Identity", "Type", "Motion"],     pal: ["#f2b544", "#e0562a", "#2b1b14"], copy: "A living identity for a cooperative of growers: a mark that ripens with the seasons and a type system cut from crate stencils." },
  { title: "Zest",     kind: "E-commerce",          year: 2025, tags: ["Web", "Commerce", "UX"],          pal: ["#c7e86a", "#2f8f5b", "#101c16"], copy: "Fresh-produce subscriptions with a checkout that takes under a minute and a weekly box you can rearrange by dragging." },
  { title: "Peel & Co", kind: "Packaging system",   year: 2025, tags: ["Packaging", "Print"],             pal: ["#f7d9b0", "#d9792e", "#3a2316"], copy: "A modular packaging family that unfolds like a peeled fruit, printed with one spot colour on recycled board." },
  { title: "Grove",    kind: "Mobile app",          year: 2024, tags: ["iOS", "Android", "Product"],      pal: ["#9fd8c4", "#2e6f7a", "#0f1d22"], copy: "A field app for orchard teams: offline-first harvest logging, tree health at a glance, and a calm, glove-friendly UI." },
  { title: "Citrine",  kind: "Editorial website",   year: 2024, tags: ["Editorial", "CMS", "Web"],        pal: ["#ffe27a", "#e9a23b", "#241a0e"], copy: "A slow-food magazine online: long reads with generous type, recipe cards that print well, and seasonal colour themes." },
  { title: "Segment",  kind: "Data dashboard",      year: 2024, tags: ["Data viz", "SaaS"],               pal: ["#b6c2ff", "#5b5fd6", "#14142a"], copy: "Supply-chain analytics that show every crate from tree to shelf, with alerts designed to be read in two seconds." },
  { title: "Pith",     kind: "Campaign",            year: 2023, tags: ["Campaign", "Social", "OOH"],      pal: ["#f4f0e6", "#c9b79c", "#2b2620"], copy: "A campaign about the overlooked parts: close-up photography, honest copy, and posters that rewarded a second look." },
  { title: "Rind",     kind: "Product launch film", year: 2023, tags: ["Film", "3D", "Sound"],            pal: ["#ff9c6b", "#c2412d", "#1e0f0c"], copy: "A sixty-second launch film built from macro footage and procedural 3D, scored with recorded kitchen sounds." },
  { title: "Pulp",     kind: "Design system",       year: 2022, tags: ["Design system", "Tokens", "Docs"], pal: ["#ffc49a", "#f07a3a", "#1d1410"], copy: "One component library for five product teams: tokens, accessible primitives, and docs people actually open." },
  { title: "Navel",    kind: "Exhibition",          year: 2022, tags: ["Spatial", "Wayfinding"],          pal: ["#e7c7ff", "#8d58c9", "#1a1022"], copy: "An exhibition on the botany of citrus, with wayfinding that follows the segments of a fruit through ten rooms." }
];

export const slug = (p: Project) => p.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const bySlug = (s: string | null | undefined) => PROJECTS.findIndex((p) => slug(p) === s);
/** The project slug in a pathname like /projects/peel-co/, or null for any other page. */
export const slugFromPath = (path: string | null) => path?.match(/\/projects\/([^/]+)/)?.[1] ?? null;
export const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

// placeholder project imagery drawn on a canvas (swap for real screenshots); browser only
export function makeImage(p: Project, i: number, w = 960, h = 600, backdrop = false): string {
  const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d")!;
  const lg = g.createLinearGradient(0, 0, w, h); lg.addColorStop(0, p.pal[0]); lg.addColorStop(0.55, p.pal[1]); lg.addColorStop(1, p.pal[2]);
  g.fillStyle = lg; g.fillRect(0, 0, w, h);
  g.globalAlpha = 0.9; g.fillStyle = p.pal[0];
  g.beginPath(); g.arc(w * (0.68 + 0.08 * Math.sin(i)), h * 0.46, h * 0.34, 0, Math.PI * 2); g.fill();
  g.globalAlpha = 0.18; g.strokeStyle = "#fff"; g.lineWidth = 1;
  for (let x = 0; x < w; x += 48) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  g.globalAlpha = 1; g.fillStyle = "rgba(255,255,255,0.85)";
  g.fillRect(56, 54, 120, 10); g.fillRect(w - 260, 54, 60, 10); g.fillRect(w - 180, 54, 60, 10); g.fillRect(w - 100, 54, 44, 10);
  if (backdrop) return c.toDataURL("image/jpeg", 0.86);          // background version: the page sets the title itself
  g.fillStyle = p.pal[2]; g.font = `italic 400 ${Math.round(h * 0.2)}px "Instrument Serif", Georgia, serif`;
  g.fillText(p.title, 52, h * 0.62);
  g.fillStyle = "rgba(255,255,255,0.75)"; g.fillRect(56, h * 0.7, w * 0.32, 8); g.fillRect(56, h * 0.7 + 20, w * 0.24, 8);
  g.fillStyle = p.pal[2]; g.beginPath(); g.roundRect(56, h * 0.8, 150, 40, 20); g.fill();
  return c.toDataURL("image/jpeg", 0.86);
}
