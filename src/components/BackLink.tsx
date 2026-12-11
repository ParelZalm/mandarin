"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { type BackPeel, startBackPeel } from "@/portfolio/backPeel";

/** "Back" with a small mandarin beside it; hovering peels it into an arrow (src/portfolio/backPeel.ts). */
export default function BackLink({ onBack }: { onBack: (e: React.MouseEvent) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null), slot = useRef<HTMLSpanElement>(null), word = useRef<HTMLElement>(null);
  const peel = useRef<BackPeel | null>(null);

  useEffect(() => {
    const p = startBackPeel({ canvas: canvas.current!, slot: slot.current!, word: word.current!, assets: `${location.origin}/assets/` });
    peel.current = p;
    return () => {
      p.dispose();
      peel.current = null;
    };
  }, []);

  const hover = (on: boolean) => () => peel.current?.hover(on);
  return (
    <>
      <canvas className="peel-back" ref={canvas} aria-hidden="true" />
      <Link className="back" href="/" onClick={onBack} onPointerEnter={hover(true)} onPointerLeave={hover(false)}
        onFocus={hover(true)} onBlur={hover(false)}>
        <span className="peel-slot" ref={slot} aria-hidden="true" />
        <b ref={word}>Back</b>
      </Link>
    </>
  );
}
