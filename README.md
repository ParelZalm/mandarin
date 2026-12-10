# Mandarin

A portfolio built around a peeled mandarin rendered in WebGL (three.js). Each segment is a project: hover a segment to preview it, click it to slide the segment out with the project in the background, and follow **View project** to the detail page.

**Play** (`/play/`) is a separate toy: peel the mandarin in one continuous spiral. Click to let the peel unwind by itself, or grab the stem cap and pull. The fruit turns with your pull and the strip tears off along the spiral cut.

Peeling by hand is a small game. The slower and steadier you pull, the narrower the strip tears. A narrower strip makes more turns, so the peel gets longer (up to about twice as long). A narrow strip is weak, though: speed up while it is still narrow and the risk meter fills, and at full the peel snaps off at the fruit (grab the torn edge to go on). Flinging the loose peel about too wildly breaks it at the hand. The score is the longest piece in centimetres. The best score is kept in the browser. The auto peel does not score.

## Structure

- `public/index.html` is the portfolio: one self-contained page (model and baked photo textures inlined), copied to the site as-is.
- `public/project.html` is the project detail page (`project.html?p=<slug>`).
- `public/assets/` holds the model (`mandarin.glb`), the baked segment atlas and the photo matcap, used by Play.
- `play/` and `src/play/` hold the Play page (Vite + TypeScript + three.js):
  - `peel.ts` simulates the peel as a ribbon of particles (position-based dynamics);
  - `peelMesh.ts` turns the particles into a solid strip;
  - `materials.ts` has the photo-lit fruit and the procedural rind;
  - `game.ts` has the care / risk / score rules;
  - `main.ts` sets up the scene and the interaction.

## Develop

```sh
npm install
npm run dev      # opens /play/
npm run build    # -> dist/ (deployed to GitHub Pages by .github/workflows/pages.yml)
```

Review hooks on the play page: `#auto` starts the auto-peel, `#pull` runs a scripted pull, `#ff=N` fast-forwards N frames and `#freeze` stops there, `#dbg` colours the peel by surface (outer red, inner green, edges blue), `#turns=N` sets the spiral turns (default 3) and `#run=X` how far the tear runs ahead of a pull (default 0.25).
