# Mandarin

A portfolio built around a peeled mandarin rendered in WebGL (three.js). Each segment is a project: hover a segment to preview it, click it to slide the segment out with the project in the background. Click the open segment again (or **View project**) and the camera zooms into it until the flesh fills the screen; that texture stays as the blurred background of the project page, which fades in over it. The page is filled in when the segment opens and routed in place (`?p=<slug>` with the History API), so there is no reload: Back, Escape or the back link reverse the zoom to the fruit, Forward zooms in again, and **Next project** turns to the next segment and zooms into that. Review hooks: `index.html#open=3&zoom=0.6` holds the zoom at that point, `index.html?p=peel-co` opens a project directly.

**Play** (`/play/`) is a separate toy. The mandarin turns slowly; tap it and it peels itself in one continuous spiral. An unseen hand lifts the stem cap and walks off to the left. The fruit turns to unroll the strip, which tears off along the spiral cut. Swipe across the strip to cut it: the piece that comes free drops onto the table and fades away, and the hand takes the new loose end and goes on. Once the rind is off, whatever the hand still holds is dragged out of the picture and disappears. **Rewrap** starts again.

## Structure

- `public/index.html` is the portfolio: one self-contained page (model and baked photo textures inlined), copied to the site as-is.
- `public/project.html` only redirects old links to `index.html?p=<slug>`; the project page lives in `index.html`.
- `public/assets/` holds the model (`mandarin.glb`), the baked segment atlas and the photo matcap, used by Play.
- `play/` and `src/play/` hold the Play page (Vite + TypeScript + three.js):
  - `peel.ts` simulates the peel as a ribbon of particles (position-based dynamics);
  - `peelMesh.ts` turns the particles into a solid strip;
  - `materials.ts` has the photo-lit fruit and the procedural rind;
  - `auto.ts` is the auto peel: the hand's path, the fruit's turning, the pace of the tear and taking the new loose end after a cut;
  - `main.ts` sets up the scene, starts the peel on a tap, cuts the strip where a swipe crosses it, and fades out and removes the pieces.

## Develop

```sh
npm install
npm run dev      # opens /play/
npm run build    # -> dist/ (deployed to GitHub Pages by .github/workflows/pages.yml)
```

Review hooks on the play page: `#auto` starts the peel, `#ff=N` fast-forwards N frames and `#freeze` stops there, `#dbg` colours the peel by surface (outer red, inner green, edges blue), `#turns=N` sets the spiral turns (default 3), `#speed=X` the hand's walking pace (default 1), and `#cutat=F1,F2` swipes across the middle of the strip at those fast-forward frames.
