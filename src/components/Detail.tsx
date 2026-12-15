"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { current } from "@/portfolio/current";
import BackLink from "./BackLink";
import { PROJECTS, bySlug, makeImage, slug, slugFromPath, type Project, type Shot } from "@/portfolio/projects";

const nn = (i: number) => String(i + 1).padStart(2, "0");
const plain = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
/** The address shown in a browser frame: the project's first link when it is a bare domain. */
const hostOf = (p: Project) => p.links?.find((l) => /^[\w.-]+\.[a-z]{2,}$/i.test(l.label))?.label ?? `${slug(p)}.local`;

/** A looping clip without sound; it stays on its poster for people who prefer reduced motion. */
function Clip({ s }: { s: Shot }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current!;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // the page stays mounted (hidden) on home, so only play while it is the open page and the clip is in view
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && document.body.classList.contains("detail")) v.play().catch(() => {});
      else v.pause();
    }, { threshold: 0.25 });
    io.observe(v);
    return () => io.disconnect();
  }, []);
  return <video ref={ref} src={s.video} poster={s.src} width={s.w} height={s.h} muted loop playsInline preload="metadata" aria-label={s.alt} />;
}

function Media({ s, host }: { s: Shot; host: string }) {
  const media = s.video ? <Clip s={s} /> : <img src={s.src} width={s.w} height={s.h} alt={s.alt} loading="lazy" decoding="async" />;
  if (s.frame === "bare") return <figure className="f-bare">{media}</figure>;
  if (s.frame === "phone") return <figure className="f-phone">{media}</figure>;
  return (
    <figure className={`f-${s.frame}`}>
      <div className="f-bar" aria-hidden="true">
        <i /><i /><i />
        {s.frame === "browser" && <span>{host}</span>}
      </div>
      {media}
    </figure>
  );
}

/** The project page, drawn over the zoomed-in segment. It shows once the zoom is in (body.detail, set by the scene),
 *  and keeps the last project while it fades out on the way home. */
export default function Detail() {
  const i = bySlug(slugFromPath(usePathname()));
  const [shown, setShown] = useState(i);
  const [stand, setStand] = useState("");
  useEffect(() => {
    if (i >= 0) setShown(i);
  }, [i]);
  const k = i >= 0 ? i : shown;
  const p = PROJECTS[k], n = PROJECTS[(k + 1) % PROJECTS.length];
  // a placeholder project has no shots yet: draw a stand-in
  useEffect(() => {
    if (p && !p.shots) setStand(makeImage(p, k));
  }, [p, k]);

  const theme = p && ({ "--p0": p.pal[0], "--p1": p.pal[1], "--p2": p.pal[2] } as React.CSSProperties);
  const host = p ? hostOf(p) : "";
  return (
    <section id="detail" aria-label="Project" style={theme}>
      {p && (
        <>
          <div className="d-head">
            <BackLink
              onBack={(e) => {
                if (!plain(e) || !current.scene) return;
                e.preventDefault();
                current.scene.back();
              }}
            />
          </div>
          <div className="d-hero">
            <div className="d-kicker">{`${nn(k)} · ${p.kind} · ${p.year}`}</div>
            <h1>{p.title}</h1>
          </div>
          <div className="d-body">
            <main>
              <dl className="d-meta">
                <dt>Year</dt><dd>{p.year}</dd>
                {p.forWhom && <><dt>For</dt><dd>{p.forWhom}</dd></>}
                <dt>Built with</dt>
                <dd><ul className="d-stack">{(p.stack ?? p.tags).map((t) => <li key={t}>{t}</li>)}</ul></dd>
                {p.links && (
                  <>
                    <dt>Links</dt>
                    <dd className="d-links">
                      {p.links.map((l) => <a key={l.href} href={l.href} target="_blank" rel="noreferrer">{l.label} ↗</a>)}
                    </dd>
                  </>
                )}
              </dl>
              <div className="d-copy">
                <h2 className="lede">{p.headline ?? p.copy}</h2>
                {(p.body ?? ["Placeholder project: the real story, screenshots and stack follow."]).map((t) => <p key={t}>{t}</p>)}
              </div>
            </main>
            <div className="d-gallery">
              {p.shots
                ? p.shots.map((row, r) => {
                    const items = Array.isArray(row) ? row : [row];
                    const phones = items.every((s) => s.frame === "phone");
                    return (
                      <div key={r} className={`g-row${phones ? " phones" : ""}`} data-n={items.length}>
                        {items.map((s) => <Media key={s.src} s={s} host={host} />)}
                      </div>
                    );
                  })
                : stand && (
                    <div className="g-row" data-n={1}>
                      <figure className="f-bare"><img src={stand} width={960} height={600} alt={`${p.title}: placeholder image`} /></figure>
                    </div>
                  )}
            </div>
            <Link className="d-next" href={`/projects/${slug(n)}`}>
              <span>Next project</span>
              <b>{`${n.title} →`}</b>
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
