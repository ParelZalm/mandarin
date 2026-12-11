"use client";
import { useEffect } from "react";
import { startPlay } from "@/play/main";
import { BASE } from "@/portfolio/projects";

/** The Play canvas: starts the peel toy once the page's markup is in place, stops it when the page is left. */
export default function PlayCanvas() {
  useEffect(() => startPlay(`${location.origin}${BASE}/assets/`), []);
  return <canvas id="gl" />;
}
