"use client";

import type { PointerEvent, Ref } from "react";
import { IconChevron } from "@/components/icons";
import { ListingPhoto, realPhotoSrcs } from "@/components/listing-photo";

function stopSwipe(event: PointerEvent<HTMLButtonElement>) {
  event.stopPropagation();
}

export function PhotoStage({
  photos,
  index,
  onIndex,
  children,
  className,
  imageClassName,
  photoRef,
}: {
  photos: string[];
  index: number;
  onIndex: (index: number) => void;
  children?: React.ReactNode;
  className?: string;
  imageClassName?: string;
  photoRef?: Ref<HTMLDivElement>;
}) {
  const srcs = realPhotoSrcs(photos);
  const count = srcs.length;
  const current = count ? Math.min(Math.max(index, 0), count - 1) : 0;

  return (
    <div ref={photoRef} className={`relative min-h-0 flex-1 overflow-hidden ${className ?? ""}`.trim()}>
      <div className="absolute inset-0 touch-none">
        <ListingPhoto src={srcs[current]} className={imageClassName ?? "absolute inset-0 h-full w-full object-cover"} />
      </div>
      {children}
      {count > 1 ? (
        <>
          {current > 0 ? <PhotoArrow side="prev" onClick={() => onIndex(current - 1)} /> : null}
          {current < count - 1 ? <PhotoArrow side="next" onClick={() => onIndex(current + 1)} /> : null}
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex flex-col items-center gap-1.5">
            <span className="rounded-full bg-ink/55 px-2 py-0.5 text-[11px] font-medium tracking-wide text-white">
              {current + 1} / {count}
            </span>
            <div className="flex justify-center gap-1.5">
              {srcs.map((src, i) => (
                <span
                  key={`${src}-${i}`}
                  className={`h-1.5 rounded-full ${i === current ? "w-4 bg-card" : "w-1.5 bg-card/55"}`}
                />
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function PhotoArrow({ side, onClick }: { side: "prev" | "next"; onClick: () => void }) {
  const prev = side === "prev";
  return (
    <button
      type="button"
      aria-label={prev ? "Föregående bild" : "Nästa bild"}
      onPointerDown={stopSwipe}
      onClick={onClick}
      className="absolute top-1/2 z-20 grid h-11 w-11 min-h-[44px] min-w-[44px] -translate-y-1/2 touch-manipulation place-items-center rounded-full bg-card/90 text-ink shadow-[0_6px_20px_rgba(28,25,22,0.18)]"
      style={prev ? { left: "max(0.75rem, env(safe-area-inset-left))" } : { right: "max(0.75rem, env(safe-area-inset-right))" }}
    >
      <IconChevron className={`h-5 w-5 ${prev ? "" : "rotate-180"}`} />
    </button>
  );
}
