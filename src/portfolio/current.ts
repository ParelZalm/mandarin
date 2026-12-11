import type { Scene } from "./scene";

/** The running portfolio scene, for the parts of the page that talk to it (the project page's back link). */
export const current: { scene: Scene | null } = { scene: null };
