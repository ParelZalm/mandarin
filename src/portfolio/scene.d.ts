export type Scene = {
  /** The address changed: zoom into that project's segment (slug) or back out to the fruit (null). */
  route(slug: string | null): void;
  /** Leave the project page: the browser's own back when we got here in the app, else home. */
  back(): void;
  dispose(): void;
};
export function startScene(opts: { base: string; push: (slug: string) => void; back: () => void }): Scene;
