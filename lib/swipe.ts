/** Shared swipe decisions for the feed deck and the fullscreen mode. */

export const HORIZONTAL_THRESHOLD = 110;
export const DOWN_THRESHOLD = 130;
export const AXIS_SLOP = 8;
export const TAP_SLOP = 12;
/** Fraction of the photo, from each side, that counts as a tap to change image. */
export const PHOTO_EDGE = 0.28;

export type Axis = "x" | "y" | null;

/** Buttons and links on a swipe card must get the tap; the drag layer ignores them. Also handles a text node target. */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as Element & { parentElement?: Element | null };
  const node = typeof el.closest === "function" ? el : el.parentElement;
  return Boolean(node && typeof node.closest === "function" && node.closest("a, button"));
}

export type Gesture =
  | { type: "yes" }
  | { type: "no" }
  | { type: "down" }
  | { type: "photo"; index: number }
  | { type: "reset" };

export type PhotoRect = { left: number; top: number; width: number; height: number };

/** Same rule the feed deck already uses: only the horizontal distance matters. */
export function decideHorizontal(dx: number, threshold = HORIZONTAL_THRESHOLD): "yes" | "no" | "reset" {
  if (dx > threshold) return "yes";
  if (dx < -threshold) return "no";
  return "reset";
}

export function lockAxis(dx: number, dy: number, current: Axis, slop = AXIS_SLOP): Axis {
  if (current) return current;
  if (Math.hypot(dx, dy) < slop) return null;
  return Math.abs(dy) > Math.abs(dx) ? "y" : "x";
}

export function isTap(dx: number, dy: number, slop = TAP_SLOP) {
  return Math.hypot(dx, dy) <= slop;
}

/** Tap the left or right edge of the photo. A drag is not a tap, so this never runs for apply/skip. */
export function nextPhotoIndex(
  clientX: number,
  clientY: number,
  photo: PhotoRect | null,
  index: number,
  count: number,
  edge = PHOTO_EDGE,
): number | null {
  if (!photo || count <= 1 || photo.width <= 0 || photo.height <= 0) return null;
  if (clientX < photo.left || clientX > photo.left + photo.width) return null;
  if (clientY < photo.top || clientY > photo.top + photo.height) return null;
  const ratio = (clientX - photo.left) / photo.width;
  if (ratio <= edge) {
    const next = index - 1;
    return next < 0 ? null : next;
  }
  if (ratio >= 1 - edge) {
    const next = index + 1;
    return next > count - 1 ? null : next;
  }
  return null;
}

export function gestureOnRelease(input: {
  dx: number;
  dy: number;
  axis: Axis;
  clientX: number;
  clientY: number;
  photo: PhotoRect | null;
  photoIndex: number;
  photoCount: number;
  allowDown?: boolean;
}): Gesture {
  const allowDown = input.allowDown !== false;
  if (allowDown && input.axis === "y") {
    return input.dy > DOWN_THRESHOLD ? { type: "down" } : { type: "reset" };
  }
  if (input.axis === "x" || !allowDown) {
    const horizontal = decideHorizontal(input.dx);
    return horizontal === "reset" ? { type: "reset" } : { type: horizontal };
  }
  if (!isTap(input.dx, input.dy)) return { type: "reset" };
  const next = nextPhotoIndex(input.clientX, input.clientY, input.photo, input.photoIndex, input.photoCount);
  if (next == null) return { type: "reset" };
  return { type: "photo", index: next };
}

/** Only a right swipe applies. Down closes, left skips, a tap only changes the photo. */
export function swipeAction(gesture: Gesture): "apply" | "skip" | "close" | "photo" | "none" {
  if (gesture.type === "yes") return "apply";
  if (gesture.type === "no") return "skip";
  if (gesture.type === "down") return "close";
  if (gesture.type === "photo") return "photo";
  return "none";
}

type FullscreenElement = {
  requestFullscreen?: () => Promise<void> | void;
  webkitRequestFullscreen?: () => void;
};

export function fullscreenApiEnabled(doc: { fullscreenEnabled?: boolean; webkitFullscreenEnabled?: boolean }) {
  return Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

/**
 * Ask for the browser Fullscreen API when it is actually enabled.
 * iOS Safari reports fullscreen as unavailable; callers keep the fixed overlay.
 */
export function requestElementFullscreen(element: FullscreenElement | null, enabled: boolean): "api" | "overlay" {
  if (!element || !enabled) return "overlay";
  const request = element.requestFullscreen
    ? element.requestFullscreen.bind(element)
    : element.webkitRequestFullscreen
      ? element.webkitRequestFullscreen.bind(element)
      : null;
  if (!request) return "overlay";
  try {
    const result = request();
    if (result && typeof (result as Promise<void>).catch === "function") {
      void (result as Promise<void>).catch(() => undefined);
    }
    return "api";
  } catch {
    return "overlay";
  }
}

export function exitDocumentFullscreen(
  doc: {
    fullscreenElement?: unknown;
    webkitFullscreenElement?: unknown;
    exitFullscreen?: () => Promise<void> | void;
    webkitExitFullscreen?: () => void;
  },
  element: unknown,
) {
  const current = doc.fullscreenElement ?? doc.webkitFullscreenElement;
  if (!element || current !== element) return;
  try {
    const exit = doc.exitFullscreen ? doc.exitFullscreen.bind(doc) : doc.webkitExitFullscreen ? doc.webkitExitFullscreen.bind(doc) : null;
    const result = exit?.();
    if (result && typeof (result as Promise<void>).catch === "function") {
      void (result as Promise<void>).catch(() => undefined);
    }
  } catch {
    /* The overlay still closes. */
  }
}

/** How long the swiped card takes to leave the screen (ms). Matches `.deck-card` in globals.css. */
export const EXIT_MS = 260;

/** How many cards the feed keeps mounted: the top card plus the ones waiting underneath. */
export const STACK_SIZE = 3;

/** Where a swiped card ends up: fully past the screen edge, in the swipe direction. */
export function exitDistance(direction: "yes" | "no", viewportWidth: number) {
  const distance = Math.max(560, Math.ceil(viewportWidth * 1.15));
  return direction === "yes" ? distance : -distance;
}

/** 0 at rest, 1 once the card is dragged as far as the swipe threshold; drives the card underneath. */
export function stackProgress(dx: number) {
  return Math.max(0, Math.min(1, Math.abs(dx) / HORIZONTAL_THRESHOLD));
}

/** The cards to keep mounted, always keyed by listing id (never by position). */
export function stackOf<T extends { id: string }>(listings: T[], size = STACK_SIZE): T[] {
  return listings.slice(0, size);
}
