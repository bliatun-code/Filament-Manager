import { Layers } from "lucide-react";
import type { printArtwork } from "../lib/project_prints";

export function ProjectThumbnail({ artwork, className, large, compactCover }: {
  artwork: ReturnType<typeof printArtwork>; className: string; large?: boolean; compactCover?: boolean;
}) {
  return <span className={"grid shrink-0 place-items-center overflow-hidden " + className +
    (artwork.image ? artwork.personal ? " bg-slate-950/10" : " bg-slate-200" : " bg-sky-500/10")}>
    {artwork.image ? <img loading={large ? "eager" : "lazy"} decoding="async" alt=""
      className={"min-h-0 size-full " + (!large && (artwork.personal || compactCover) ? "object-cover" : "object-contain")}
      src={"data:image/png;base64," + artwork.image} /> :
      <Layers size={large ? 56 : 22} aria-hidden="true" className="opacity-60" />}
  </span>;
}
