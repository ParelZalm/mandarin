import Detail from "@/components/Detail";
import Mandarin from "@/components/Mandarin";
import "./portfolio.css";

/** Home and the project pages share this layout, so the mandarin (and its WebGL canvas) stays mounted while the
 *  router moves between them: opening a project zooms into its segment, going back zooms out, no reload. */
export default function PortfolioLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Mandarin />
      <Detail />
      {children}
    </>
  );
}
