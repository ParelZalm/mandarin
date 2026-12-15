/* The projects, one per segment, in turning order. The mandarin has ten segments; the last three are still placeholders
   (no `shots`) until more real work is added. Media lives in public/work/<folder>/. */

/** How a screenshot is presented: in a browser window, a macOS app window, a phone, or as-is (already framed). */
export type Frame = "browser" | "window" | "phone" | "bare";
export type Shot = { src: string; w: number; h: number; alt: string; frame: Frame; video?: string; caption?: string };
export type Project = {
  title: string; kind: string; year: number; tags: string[];
  /** light accent, main colour, dark: themes the project page */
  pal: [string, string, string];
  /** one or two sentences: the hover card and the panel on home */
  copy: string;
  headline?: string; body?: string[]; stack?: string[];
  /** who it was made for or with */
  forWhom?: string;
  links?: { label: string; href: string }[];
  /** the gallery: a single shot is a full-width row, an array of shots shares a row */
  shots?: (Shot | Shot[])[];
  /** the image behind the hover card and the home background; defaults to the first shot */
  cover?: string;
};

const W = "/work";
const desk = (f: string, n: string, alt: string, frame: Frame = "browser"): Shot => ({ src: `${W}/${f}/${n}.webp`, w: 2400, h: 1500, alt, frame });
const phone = (f: string, n: string, alt: string): Shot => ({ src: `${W}/${f}/${n}.webp`, w: 1109, h: 2400, alt, frame: "phone" });

export const PROJECTS: Project[] = [
  {
    title: "Koetje Kaat", kind: "Webshop and website", year: 2026, tags: ["Web", "E-commerce", "CMS"],
    pal: ["#ffc94a", "#234386", "#14213f"],
    copy: "Ice cream cakes from a dairy farm in Bergeijk, ordered online and picked up at the farm.",
    headline: "Holiday ice cream cakes from a dairy farm, ordered online and picked up at the barn.",
    body: [
      "Koetje Kaat is a dairy farm with its own ice cream kitchen. They only make their ice cream cakes around the holidays, so the shop opens and closes with the calendar. The farmers set an order period in the CMS with pickup days and time slots, and outside those weeks the cakes stay on show but can't be ordered. You pay at the farm when you collect, so there is no payment step to get stuck in.",
      "The first version went live just in time for Christmas 2025. This year it got a full redesign: navy ink on warm paper, pencil sketches of cones and milk bottles, and soft yellow blobs that drift with your mouse. It is now the farm's whole website, in Dutch and English, with opening hours, the milk vending machine and a form to book their ice cream scooter for a party.",
    ],
    stack: ["Next.js 16", "React 19", "TypeScript", "Payload CMS 3", "PostgreSQL", "Tailwind CSS 4", "Docker", "Coolify"],
    forWhom: "Koetje Kaat, Bergeijk",
    links: [{ label: "koetjekaat.nl", href: "https://koetjekaat.nl" }],
    shots: [
      desk("koetje-kaat", "01", "Koetje Kaat home page: the hero with cows in a yellow blob and a sketched ice cream cone"),
      [phone("koetje-kaat", "05", "The home page on a phone"), phone("koetje-kaat", "06", "A cake's product page on a phone")],
      desk("koetje-kaat", "02", "The webshop, open for Christmas orders, with pickup days and times"),
      [desk("koetje-kaat", "03", "Product page for the Picasso ice cream cake with a size picker"),
        desk("koetje-kaat", "04", "Three ice cream cakes on cards over a pink blob")],
    ],
  },
  {
    title: "Abyssal", kind: "Browser game", year: 2026, tags: ["Game", "WebGL", "Pixel art"],
    pal: ["#8fd0ff", "#1b3a5c", "#01060d"],
    copy: "A roguelite about a fish larva fighting its way down through three aquarium tanks.",
    headline: "A tiny fish fights its way down three aquarium tanks, and every mutation shows on its body.",
    body: [
      "You hatch as a glassy larva in the nursery tank and fight down through the Reef and the Deep, one room at a time, with a boss waiting at the bottom of each tank. The first is a Mantis Shrimp whose club punches three times in a row. The only safe spot is a narrow cleft in the rock floor: slip inside and it rams its head in after you, gets stuck for a few seconds, and that's your moment to shoot straight up into its face.",
      "Every one of the 76 mutations changes how you look, and three from the same family turn you into something else entirely, like a shark, a squid or an angler. The larva is painted pixel by pixel from its genome and swims by bending a mesh, so no two runs end with the same fish. The water is a single hand-written shader, the rooms are lit mostly by whatever glows in them, and there's a daily run on a shared seed.",
    ],
    stack: ["TypeScript", "PixiJS 8", "WebGL", "GLSL", "Vite"],
    forWhom: "Personal project",
    links: [{ label: "Source on GitHub", href: "https://github.com/ParelZalm/abyssal" }],
    shots: [
      { ...desk("abyssal", "01", "A boss fight in the Reef: a great white lunges at the larva"), frame: "bare" },
      { src: `${W}/abyssal/boss-poster.webp`, video: `${W}/abyssal/boss.mp4`, w: 1600, h: 1000, frame: "bare",
        alt: "The Mantis Shrimp punches down a cleft after the larva, jams its head and gets shot from below" },
      [{ ...desk("abyssal", "02", "Title screen: a pixel wordmark over a dark blue canyon"), frame: "bare" },
        { ...desk("abyssal", "03", "Cutscene: the nursery tank seen from outside, lit on its stand"), frame: "bare" }],
      { ...desk("abyssal", "04", "A fight in the Deep with a vampire squid and a glowing siphonophore"), frame: "bare" },
      desk("abyssal", "05", "The design board showing all 44 creature sprites"),
    ],
  },
  {
    title: "Team Tools", kind: "Launcher extension", year: 2026, tags: ["Raycast", "Tinycast", "GitLab"],
    pal: ["#3e8ff3", "#2b5ea8", "#090909"],
    copy: "Merge requests, deploy tags and test handovers for a development team, right in the launcher.",
    headline: "A dev team's daily routine, from code review to release, one keystroke away.",
    body: [
      "Made for the development team at a web agency, this extension pulls the parts of the day that used to live in five browser tabs into the launcher. Every open merge request in the team's GitLab group sits in one list, with its pipeline, open threads, approvals and the verdict of the AI review bot right next to it. You can read the details, approve and merge without opening a browser. When someone replies to a thread you started, that merge request moves to the top with a small blue dot.",
      "Deploying works the same way. Pick a project and a release branch, choose Test or Acceptance, and it works out the next tag, creates it and follows the pipeline live, with a notification when it lands. The deploy also lists your own tickets in that release, and Enter hands one over to testing with instructions drafted by your AI of choice. A setup checklist tests every connection and offers the fix, and a background sync keeps it all fresh. A colleague started it with the sprint planning view; I built most of what came after. I use it every day in Tinycast.",
    ],
    stack: ["TypeScript", "React", "Raycast API", "Tinycast", "GitLab GraphQL", "glab", "Jira REST API"],
    forWhom: "A web agency's development team",
    shots: [
      { src: `${W}/team-tools/01.webp`, w: 1592, h: 1042, alt: "Open merge requests with pipeline, thread, approval and AI review badges", frame: "bare" },
      { src: `${W}/team-tools/02.webp`, w: 1592, h: 1042, alt: "A merge request's details with the AI description and review summary", frame: "bare" },
      { src: `${W}/team-tools/03.webp`, w: 1592, h: 1042, alt: "A deploy to Test in progress, with your tickets in this release", frame: "bare" },
      [{ src: `${W}/team-tools/04.webp`, w: 1592, h: 1042, alt: "The setup checklist", frame: "bare" },
        { src: `${W}/team-tools/05.webp`, w: 1592, h: 1042, alt: "My Planning: booked hours for the sprint per project", frame: "bare" }],
      [{ src: `${W}/team-tools/06.webp`, w: 1592, h: 1042, alt: "A project's team hours and sprint issues", frame: "bare" },
        { src: `${W}/team-tools/08.webp`, w: 1592, h: 1042, alt: "Picking a release branch to tag", frame: "bare" }],
      { src: `${W}/team-tools/09.webp`, w: 832, h: 356, alt: "The notification when a deploy to Test is done", frame: "bare" },
    ],
  },
  {
    title: "Declaratie", kind: "Desktop app", year: 2026, tags: ["macOS", "Windows", "MCP"],
    pal: ["#ff4f74", "#f92050", "#462e3e"],
    copy: "Turns the monthly NS train invoice into a filled-in expense claim and mails it in two clicks.",
    headline: "The monthly NS invoice turned into an expense claim, ready to send in two clicks.",
    body: [
      "Every month it's the same chore: download the train invoice, fill in the expense form, attach both and write the mail. Declaratie signs in to Mijn NS, picks up each invoice as soon as it appears, fills in your own Excel form and has the mail ready to go. Untick a personal trip and the amounts update. Several months can go out together in one mail.",
      "I built it for my colleagues, so it had to be something you'd trust with your login. Passwords stay in the Keychain or Windows Credential Manager, nothing leaves your computer, and the app can lock behind Touch ID. It also has a small MCP server, so you can ask Claude what you've declared this year or tell it to send this month. Claude only gets access when you allow it, and every mail waits 30 seconds in an outbox before it goes.",
    ],
    stack: ["Tauri 2", "Rust", "React 19", "TypeScript", "Vite", "MCP", "Microsoft Graph"],
    forWhom: "My colleagues",
    links: [{ label: "Download for macOS and Windows", href: "https://github.com/ParelZalm/declaratie-releases/releases/latest" }],
    shots: [
      { src: `${W}/declaratie/01.webp`, w: 2360, h: 1520, alt: "The overview with the June declaration open: amount, attachments and trips", frame: "window" },
      [{ src: `${W}/declaratie/02.webp`, w: 2360, h: 1520, alt: "Sending two months together in one mail", frame: "window" },
        { src: `${W}/declaratie/03.webp`, w: 2360, h: 1520, alt: "MCP settings: time-limited access for Claude, with guardrails", frame: "window" }],
      { src: `${W}/declaratie/04.webp`, w: 2360, h: 1520, alt: "The overview in dark mode", frame: "window" },
    ],
  },
  {
    title: "Dungeon Delver", kind: "Dungeon extraction game", year: 2026, tags: ["Game", "Godot", "3D"],
    pal: ["#efd5ad", "#b23414", "#2f221c"],
    copy: "A dungeon extraction game in Godot, made with a friend: raid, grab the loot, get out alive.",
    headline: "A dungeon extraction game: raid a dead village, grab what you can and get out before it gets you.",
    body: [
      "Dungeon Delver is a dungeon extraction game we're building in Godot, two of us. You start in a ruined mining town, step through the portal into a hand-made map, fight and loot, then pick one of three exits and hold your ground in its ring for five seconds while everything nearby comes for you. Get out and you keep everything. Die and you lose what you carried, but never what's in the stash. Back in town the loot turns into better gear and a town that slowly comes back to life.",
      "The first map, Millford, ends at a skeleton priest who fights by summoning. Graves split open under your feet and hands hold you in place, wraiths sweep the floor in waves, and every so often he raises the dead from the churchyard, so the fight gets more crowded the longer it lasts. The look is chunky low-poly fantasy drawn like ink. My part is mostly the world and the people in it: the dwarf hero with his cloth cloak and hammer combos, the hub town with its inn, church and smithy, and the hobgoblin, the goblins and the banshee.",
    ],
    stack: ["Godot 4.7", "GDScript", "Jolt Physics", "Shaders", "Blender", "Python", "Three.js"],
    forWhom: "A side project with Onno Klein Hofmeijer",
    shots: [
      { ...desk("dungeon-delver", "01", "The hub town from above: inn, church, smithy and the mine portal by the waterfall"), w: 1920, h: 1080, frame: "bare" },
      { src: `${W}/dungeon-delver/boss-poster.webp`, video: `${W}/dungeon-delver/boss.mp4`, w: 1600, h: 900, frame: "bare",
        alt: "The skeleton priest pins the dwarf with grave hands, raises the dead and sends wraiths across the chapel floor" },
      { ...desk("dungeon-delver", "02", "The dwarf swings his hammer into a goblin while the hobgoblin raises his club"), w: 1920, h: 1080, frame: "bare" },
      [{ ...desk("dungeon-delver", "03", "Skeletons in a candle-lit chapel ruin, the skeleton priest at the altar"), w: 1920, h: 1080, frame: "bare" },
        { ...desk("dungeon-delver", "04", "Millford's walled churchyard on its hill at dusk"), w: 1920, h: 1080, frame: "bare" }],
      [{ src: `${W}/dungeon-delver/extract-poster.webp`, video: `${W}/dungeon-delver/extract.mp4`, w: 1600, h: 900, frame: "bare",
        alt: "Extracting at the goblins' raft: a five-second countdown in the ring, then out" },
        { ...desk("dungeon-delver", "05", "The dwarf in his miner's gear in the town yard, the portal ahead"), w: 1920, h: 1080, frame: "bare" }],
    ],
  },
  {
    title: "NS Trains", kind: "Raycast extension", year: 2026, tags: ["Raycast", "macOS", "Open source"],
    pal: ["#ffc917", "#003082", "#1b1f2b"],
    copy: "Live NS departures for one route, in Raycast and the macOS menu bar.",
    headline: "Live train times for the daily commute, right in Raycast and the menu bar.",
    body: [
      "I made this for my own commute between Tilburg and Eindhoven. Opening an app just to see if the train is on time felt like too much, so now it's a keystroke away. It shows the next trains for your route with delays, platform changes, how long the train is and how busy it will be. A small menu bar item keeps the next departure in view, quiet enough to leave on all day while you work, and it runs just as well in Tinycast.",
      "The times flip into place like the old split-flap boards on the platform. Raycast doesn't do animation, so it re-renders every 45 milliseconds and steps each digit through. Open a trip and you get a little drawing of the actual train, in Sprinter or Intercity colours with one block per carriage, so you can see at a glance if it's a double. Those drawings come from a tiny rasteriser and PNG encoder written just for this, with no dependencies.",
    ],
    stack: ["TypeScript", "React", "Raycast API", "Tinycast", "NS API", "Node.js"],
    forWhom: "My own commute",
    links: [{ label: "Source on GitHub", href: "https://github.com/ParelZalm/raycast-ns-trains" }],
    cover: `${W}/ns-trains/typing-poster.webp`,
    shots: [
      { src: `${W}/ns-trains/typing-poster.webp`, video: `${W}/ns-trains/typing.mp4`, w: 1564, h: 1006, frame: "bare",
        alt: "Typing next trains in the launcher, then the departures flip into place" },
      { src: `${W}/ns-trains/desktop.webp`, w: 2400, h: 1559, frame: "bare",
        alt: "A quiet desktop with the next train, 12:25 from platform 1, in the menu bar and its list open" },
      { src: `${W}/ns-trains/menubar.webp`, w: 980, h: 360, frame: "bare",
        alt: "Close-up of the menu bar: the next train at 12:25 from platform 1, and the four after it" },
      [{ src: `${W}/ns-trains/01.webp`, w: 1724, h: 1174, alt: "Next trains from Tilburg to Eindhoven Centraal, one delayed by 12 minutes", frame: "bare" },
        { src: `${W}/ns-trains/02.webp`, w: 1724, h: 1174, alt: "The station picker searching for Amsterdam", frame: "bare" }],
      { src: `${W}/ns-trains/clip-poster.webp`, video: `${W}/ns-trains/clip.mp4`, w: 960, h: 600, frame: "bare",
        alt: "A quick tour: picking stations, the flipping times and the train drawings" },
    ],
  },
  {
    title: "Kat en Zo", kind: "Website", year: 2026, tags: ["Web", "Design", "Pressure cooker"],
    pal: ["#f0e4d5", "#a95b3b", "#3e2b21"],
    copy: "A calm website for a cat and rabbit groomer in Weert, designed and built in a four-hour pressure cooker.",
    headline: "A calm little website for a cat and rabbit groomer, built in four hours.",
    body: [
      "Trimsalon Kat en Zo grooms cats and rabbits in Weert, and bookings go through WhatsApp. The salon needed a site that explains the prices, the house rules and what a visit is like, without a booking system to look after. I designed it in Doop first, desktop and mobile, then built the whole thing in a four-hour pressure cooker.",
      "The watercolour cat and rabbit came from two mockup sheets, upscaled with Real-ESRGAN and cut into eleven pieces by a small script. The motion is gentle on purpose: a blossom petal drifts down now and then, a branch sways and sections ease in as you scroll, all with CSS scroll-driven animations. If you prefer reduced motion, the page simply stays still. A later round added the 2027 prices and photo carousels from the salon.",
    ],
    stack: ["Next.js 16", "React 19", "TypeScript", "Tailwind CSS 4", "sharp", "Real-ESRGAN", "Doop", "Coolify"],
    forWhom: "Trimsalon Kat en Zo, Weert",
    links: [{ label: "trimsalon-kat-en-zo.nl", href: "https://trimsalon-kat-en-zo.nl" }],
    shots: [
      desk("trimsalon", "01", "Home page: a watercolour cat and rabbit under cherry blossom"),
      [phone("trimsalon", "04", "The home page on a phone"), phone("trimsalon", "05", "The About page on a phone")],
      [desk("trimsalon", "02", "About page: the groomer at a window with a cat and a rabbit"),
        desk("trimsalon", "03", "Prices for cats and rabbits under a blossom branch")],
    ],
  },
  { title: "Pith",     kind: "Campaign",            year: 2023, tags: ["Campaign", "Social", "OOH"],      pal: ["#f4f0e6", "#c9b79c", "#2b2620"], copy: "A campaign about the overlooked parts: close-up photography, honest copy, and posters that rewarded a second look." },
  { title: "Rind",     kind: "Product launch film", year: 2023, tags: ["Film", "3D", "Sound"],            pal: ["#ff9c6b", "#c2412d", "#1e0f0c"], copy: "A sixty-second launch film built from macro footage and procedural 3D, scored with recorded kitchen sounds." },
  { title: "Pulp",     kind: "Design system",       year: 2022, tags: ["Design system", "Tokens", "Docs"], pal: ["#ffc49a", "#f07a3a", "#1d1410"], copy: "One component library for five product teams: tokens, accessible primitives, and docs people actually open." },
];

export const slug = (p: Project) => p.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const bySlug = (s: string | null | undefined) => PROJECTS.findIndex((p) => slug(p) === s);
/** The project slug in a pathname like /projects/peel-co, or null for any other page. */
export const slugFromPath = (path: string | null) => path?.match(/\/projects\/([^/]+)/)?.[1] ?? null;
/** The project's picture for the hover card and the blurred home background, or null for a placeholder. */
export function coverOf(p: Project): string | null {
  if (p.cover) return p.cover;
  const first = p.shots?.[0];
  return first ? (Array.isArray(first) ? first[0] : first).src : null;
}

// placeholder project imagery drawn on a canvas, for projects without real shots yet; browser only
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
