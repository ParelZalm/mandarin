"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { current } from "@/portfolio/current";
import { PROJECTS, bySlug, makeImage, slug, slugFromPath } from "@/portfolio/projects";

const nn = (i: number) => String(i + 1).padStart(2, "0");
const plain = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/** The project page, drawn over the zoomed-in segment. It shows once the zoom is in (body.detail, set by the scene),
 *  and keeps the last project while it fades out on the way home. */
export default function Detail() {
  const i = bySlug(slugFromPath(usePathname()));
  const [shown, setShown] = useState(i);
  const [shot, setShot] = useState("");
  useEffect(() => {
    if (i >= 0) setShown(i);
  }, [i]);
  const k = i >= 0 ? i : shown;
  useEffect(() => {
    if (k >= 0) setShot(makeImage(PROJECTS[k], k));
  }, [k]);

  const p = PROJECTS[k], n = PROJECTS[(k + 1) % PROJECTS.length];
  return (
    <section id="detail" aria-label="Project">
      {p && (
        <>
          <div className="d-head">
            <Link
              className="back"
              href="/"
              onClick={(e) => {
                if (!plain(e) || !current.scene) return;
                e.preventDefault();
                current.scene.back();
              }}
            >
              <b>← Mandarin</b>
              <span>Selected work</span>
            </Link>
          </div>
          <div className="d-hero">
            <div className="d-kicker">{`${nn(k)} · ${p.kind} · ${p.year}`}</div>
            <h1>{p.title}</h1>
          </div>
          <div className="d-body">
            <main>
              <dl className="d-meta">
                <dt>Project</dt><dd>{`${nn(k)} / ${PROJECTS.length}`}</dd>
                <dt>Discipline</dt><dd>{p.kind}</dd>
                <dt>Year</dt><dd>{p.year}</dd>
                <dt>Scope</dt><dd>{p.tags.join(", ")}</dd>
              </dl>
              <div className="d-copy">
                <p className="lede">{p.copy}</p>
                <p>Placeholder case study text: replace with the project&apos;s story, process and results.</p>
                <div className="d-shot" role="img" aria-label={`${p.title}: project image`}
                  style={shot ? { backgroundImage: `url(${shot})` } : undefined} />
              </div>
            </main>
            <Link className="d-next" href={`/projects/${slug(n)}/`}>
              <span>Next project</span>
              <b>{`${n.title} →`}</b>
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
