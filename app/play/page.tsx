import type { Metadata } from "next";
import Link from "next/link";
import PlayCanvas from "@/components/PlayCanvas";
import "./play.css";

export const metadata: Metadata = { title: "Mandarin Play" };

export default function PlayPage() {
  return (
    <div className="play-page">
      <div id="glow" />
      <div id="vignette" />
      <PlayCanvas />
      <Link className="brand" href="/">
        <b>Mandarin</b>
        <span>Play</span>
      </Link>
      <div className="tools">
        <button id="reset" type="button">Rewrap</button>
        <Link href="/">← Work</Link>
      </div>
      <div id="hint" />
      <div id="loading">Peeling soon…</div>
    </div>
  );
}
