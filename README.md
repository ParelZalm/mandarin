# Mandarin

A portfolio built around a peeled mandarin rendered in WebGL (three.js). Each segment is a project: hover a segment to preview it, click it to slide the segment out with the project in the background, and follow **View project** to the detail page.

**Play** (`/play/`) is a separate toy: tap the mandarin and it peels itself in one continuous spiral. An unseen hand lifts the stem cap and walks off to the left. The fruit turns to unroll the strip, which tears off along the spiral cut. Once the rind is off, the peel is dragged out of the picture and disappears. **Rewrap** starts again.

## Structure

- `public/index.html` is the portfolio: one self-contained page (model and baked photo textures inlined), copied to the site as-is.
- `public/project.html` is the project detail page (`project.html?p=<slug>`).
- `public/assets/` holds the model (`mandarin.glb`), the baked segment atlas and the photo matcap, used by Play.
- `play/` and `src/play/` hold the Play page (Vite + TypeScript + three.js):
  - `peel.ts` simulates the peel as a ribbon of particles (position-based dynamics);
  - `peelMesh.ts` turns the particles into a solid strip;
  - `materials.ts` has the photo-lit fruit and the procedural rind;
  - `auto.ts` is the auto peel: the hand's path, the fruit's turning and the pace of the tear;
  - `main.ts` sets up the scene, starts the peel on a tap and removes the peel once it has left the picture.

## Develop

```sh
npm install
npm run dev      # opens /play/
npm run build    # -> dist/ (deployed to GitHub Pages by .github/workflows/pages.yml)
```

Review hooks on the play page: `#auto` starts the peel, `#ff=N` fast-forwards N frames and `#freeze` stops there, `#dbg` colours the peel by surface (outer red, inner green, edges blue), `#turns=N` sets the spiral turns (default 3) and `#speed=X` the hand's walking pace (default 1).
