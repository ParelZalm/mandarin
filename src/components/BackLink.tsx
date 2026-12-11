"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { backPeel } from "@/portfolio/backPeel";

/** "Back" with a small mandarin beside it; hovering peels it into an arrow (src/portfolio/backPeel.ts). The peel's
 *  canvas is made once for the whole visit and only lent to this link while it is on the page. */
export default function BackLink({ onBack }: { onBack: (e: React.MouseEvent) => void }) {
  const host = useRef<HTMLSpanElement>(null), slot = useRef<HTMLSpanElement>(null), word = useRef<HTMLElement>(null);

  useEffect(() => {
    const p = backPeel();
    p.attach(host.current!, slot.current!, word.current!);
    return () => p.detach();
  }, []);

  const hover = (on: boolean) => () => backPeel().hover(on);
  return (
    <>
      <span ref={host} />
      <Link className="back" href="/" onClick={onBack} onPointerEnter={hover(true)} onPointerLeave={hover(false)}
        onFocus={hover(true)} onBlur={hover(false)}>
        <span className="peel-slot" ref={slot} aria-hidden="true" />
        <b ref={word}>Back</b>
      </Link>
    </>
  );
}
