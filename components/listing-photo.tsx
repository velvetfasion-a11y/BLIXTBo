import { asset } from "@/lib/asset";

export function listingPhotoSrc(src?: string) {
  if (!src) return "";
  if (src.startsWith("https://")) return src;
  if (src.startsWith("/photos/") || src.startsWith("/")) return asset(src);
  return "";
}

/** Only real source images. Never invents placeholders. */
export function realPhotoSrcs(photos?: (string | undefined)[] | null): string[] {
  const found: string[] = [];
  for (const src of photos ?? []) {
    const href = listingPhotoSrc(src);
    if (href && !found.includes(src as string) && !found.includes(href)) {
      found.push(src as string);
    }
  }
  return found;
}

export function ListingPhoto({
  src,
  className,
  alt = "",
}: {
  src?: string;
  className?: string;
  alt?: string;
}) {
  const href = listingPhotoSrc(src);
  if (!href) {
    return (
      <div className={`grid place-items-center bg-paper-deep text-center text-sm text-soft ${className ?? ""}`}>
        <span>Ingen bild från hyresvärden</span>
      </div>
    );
  }
  return <img src={href} alt={alt} className={className} draggable={false} />;
}
