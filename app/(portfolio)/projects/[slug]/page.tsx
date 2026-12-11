import type { Metadata } from "next";
import { PROJECTS, bySlug, slug } from "@/portfolio/projects";

// One static page per project. The page itself is drawn by <Detail> in the portfolio layout (over the zoomed-in
// segment), so this route only gives it an address and a title.
export const dynamicParams = false;
export const generateStaticParams = () => PROJECTS.map((p) => ({ slug: slug(p) }));

type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = PROJECTS[bySlug((await params).slug)];
  return { title: `${p.title} · Mandarin`, description: p.copy };
}

export default function ProjectPage() {
  return null;
}
