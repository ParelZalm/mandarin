# Mandarin

A portfolio built around a peeled mandarin rendered in WebGL (three.js). Each segment is a project: hover a segment to preview it, click it to slide the segment out with the project in the background, and follow **View project** to the detail page.

- `index.html` is the self-contained page. The model and its baked photo textures are embedded, and three.js loads from jsDelivr.
- `project.html` is the project detail page (`project.html?p=<slug>`).

Deep links: `index.html#open=3` opens project 3, and `#hover=3` previews it.
