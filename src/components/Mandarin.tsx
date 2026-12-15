"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { current } from "@/portfolio/current";
import { slugFromPath } from "@/portfolio/projects";
import { preloadBackPeel } from "@/portfolio/backPeel";
import { startScene } from "@/portfolio/scene";

/** The mandarin menu: canvas + HUD. Starts the scene once and tells it about every address change. */
export default function Mandarin() {
  const router = useRouter();
  const pathname = usePathname();
  const moved = useRef(0); // address changes seen in this visit: back() can use the browser's history once there is one

  useEffect(() => {
    const scene = startScene({
      push: (slug) => router.push(`/projects/${slug}`),
      back: () => (moved.current > 1 ? history.back() : router.push("/")),
    });
    current.scene = scene;
    // set up the project pages' back button while the visitor is still on the home page (see backPeel)
    const later = setTimeout(() => {
      if ("requestIdleCallback" in window) requestIdleCallback(preloadBackPeel, { timeout: 3000 });
      else preloadBackPeel();
    }, 2500);
    return () => {
      clearTimeout(later);
      scene.dispose();
      current.scene = null;
    };
  }, [router]);

  useEffect(() => {
    const old = new URLSearchParams(location.search).get("p"); // old ?p=<slug> links: to the project's own address
    if (pathname === "/" && old) return router.replace(`/projects/${encodeURIComponent(old)}${location.hash}`);
    moved.current++;
    current.scene?.route(slugFromPath(pathname));
  }, [pathname, router]);

  return (
    <>
      <div id="peek">
        <div className="peek-layer" />
        <div className="peek-layer" />
      </div>
      <div id="vignette" />
      <div id="stage-title" aria-hidden="true">
        <h2 />
      </div>
      <canvas id="gl" />

      <div id="hud">
        <div className="brand">
          <b>Mandarin</b>
          <span>Selected work</span>
        </div>
        <div className="counter">
          <div className="n" id="cn">01<small> / 10</small></div>
          <div className="t" id="ct" />
        </div>
        <div className="hint">Drag or scroll to turn · Click a segment</div>
      </div>

      <div id="float">
        <div className="thumb" />
        <div className="cap"><b /><span /></div>
      </div>

      <section id="story" aria-live="polite">
        <div className="meta" />
        <p />
        <div className="row">
          <a className="cta" href="#">View project →</a>
        </div>
      </section>
      <button id="close" aria-label="Close project">✕</button>
      <Link id="play" href="/play/">Play · peel it</Link>
      <div id="loading">Peeling…</div>
    </>
  );
}
