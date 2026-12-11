# Mandarin

A portfolio built around a peeled mandarin rendered in WebGL (three.js). Each segment is a project: hover a segment to preview it, click it to slide the segment out with the project in the background. Click the open segment again (or **View project**) and the camera zooms into it until the flesh fills the screen; that texture stays, softly blurred, as the background of the project page. Every project has its own address (`/projects/<slug>`), and the routing is Next.js: home and the project pages share one layout that keeps the canvas mounted, so moving between them never reloads. Back, Escape or the back link reverse the zoom to the fruit, Forward zooms in again, and **Next project** turns to the next segment and zooms into that. Review hook: `/#open=3&zoom=0.6` holds the zoom at that point.

**Play** (`/play/`) is a separate toy. The mandarin turns slowly; tap it and it peels itself in one continuous spiral. An unseen hand lifts the stem cap and walks off to the left. The fruit turns to unroll the strip, which tears off along the spiral cut. Swipe across the strip to cut it: the piece that comes free drops onto the table and fades away, and the hand takes the new loose end and goes on. Once the rind is off, whatever the hand still holds is dragged out of the picture and disappears. **Rewrap** starts again.

## Structure

A Next.js (App Router) site, hosted on Coolify: it builds the `Dockerfile`, which runs Next's standalone server (`node server.js`, port 3000).

- `app/(portfolio)/layout.tsx` holds the mandarin (`src/components/Mandarin.tsx`) and the project page (`src/components/Detail.tsx`); `page.tsx` is home and `projects/[slug]/page.tsx` gives each project its static page and title.
- `src/portfolio/scene.js` is the portfolio scene: turning, hover, opening a segment, and the zoom that follows the address. `src/portfolio/projects.ts` has the project list (placeholder content).
- `app/play/page.tsx` is the Play page; `src/play/` holds its code:
  - `peel.ts` simulates the peel as a ribbon of particles (position-based dynamics);
  - `peelMesh.ts` turns the particles into a solid strip;
  - `materials.ts` has the photo-lit fruit and the procedural rind;
  - `auto.ts` is the auto peel: the hand's path, the fruit's turning, the pace of the tear and taking the new loose end after a cut;
  - `main.ts` sets up the scene, starts the peel on a tap, cuts the strip where a swipe crosses it, and fades out and removes the pieces.
- `public/assets/` holds the model (`mandarin.glb`), the baked segment atlas (colour, normal, roughness) and the photo matcap, shared by both pages.
- `public/project.html` only redirects old `project.html?p=<slug>` links to `/projects/<slug>`.

## Develop

```sh
npm install
npm run dev      # http://localhost:5173
npm run build    # -> .next/standalone (what the Docker image runs)
npm start        # serve the build locally
```

Review hooks on the play page: `#auto` starts the peel, `#ff=N` fast-forwards N frames and `#freeze` stops there, `#dbg` colours the peel by surface (outer red, inner green, edges blue), `#turns=N` sets the spiral turns (default 3), `#speed=X` the hand's walking pace (default 1), and `#cutat=F1,F2` swipes across the middle of the strip at those fast-forward frames.
