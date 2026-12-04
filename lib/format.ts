export function kr(value: number) {
  return `${new Intl.NumberFormat("sv-SE").format(Math.round(value))} kr`;
}

/** GB-62: never "0 kr". A new-build ad with several flats shows its range. */
export function rentText(listing: { rent: number; rentMax?: number }) {
  if (!(listing.rent > 0)) return "Hyra saknas";
  if (listing.rentMax && listing.rentMax > listing.rent) {
    const number = new Intl.NumberFormat("sv-SE");
    return `${number.format(Math.round(listing.rent))}–${number.format(Math.round(listing.rentMax))} kr`;
  }
  return kr(listing.rent);
}

/** GB-62: never "0 m²". */
export function sqmText(listing: { sqm: number; sqmMax?: number }) {
  if (!(listing.sqm > 0)) return "m² saknas";
  if (listing.sqmMax && listing.sqmMax > listing.sqm) return `${listing.sqm}–${listing.sqmMax} m²`;
  return `${listing.sqm} m²`;
}

export function formatNumber(value: number) {
  return new Intl.NumberFormat("sv-SE").format(value);
}

export function formatDate(iso: string) {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return new Intl.DateTimeFormat("sv-SE", {
    day: "numeric",
    month: "short",
  }).format(date);
}

export function formatLongDate(iso: string) {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

export function formatDayMonth(iso: string) {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return new Intl.DateTimeFormat("sv-SE", {
    day: "numeric",
    month: "long",
  }).format(date);
}

export function formatTime(iso: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatDateTime(iso: string) {
  return `${formatDate(iso)} ${formatTime(iso)}`;
}

export function monthYear(iso: string) {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return new Intl.DateTimeFormat("sv-SE", {
    month: "long",
    year: "numeric",
  }).format(date);
}

export function relative(iso: string, now = Date.now()) {
  const diff = now - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "just nu";
  if (min < 60) return `${min} min sedan`;
  const hours = Math.round(min / 60);
  if (hours < 24) return hours === 1 ? "1 timme sedan" : `${hours} timmar sedan`;
  const days = Math.round(hours / 24);
  if (days === 1) return "igår";
  if (days < 7) return `${days} dagar sedan`;
  return formatDate(iso);
}

export function hasClock(iso: string) {
  return iso.includes("T") && iso.length > 10;
}

export function freshness(iso: string, now = Date.now()) {
  if (!iso) return "";
  if (!hasClock(iso)) {
    const days = Math.abs(daysFromToday(iso, now));
    const signed = daysFromToday(iso, now);
    if (signed === 0) return "Publicerad i dag";
    if (signed === 1) return "Publiceras " + formatDate(iso);
    if (signed === -1) return "Publicerad i går";
    if (signed < 0) return formatDate(iso);
    return "Publiceras " + formatDate(iso);
  }
  const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (min < 1) return "Ny – just nu";
  if (min < 60) return `Ny – ${min} min sedan`;
  if (min < 60 * 18) return `Idag · ${formatTime(iso)}`;
  const days = Math.round(min / (60 * 24));
  if (days <= 1) return "Igår";
  return formatDate(iso);
}

export function deadlineLabel(iso: string | null, now = Date.now()) {
  if (!iso) return "";
  const date = iso.length === 10 ? new Date(`${iso}T12:00:00`) : new Date(iso);
  const today = new Date(now);
  const time = hasClock(iso) ? ` ${formatTime(iso)}` : "";
  if (date.toDateString() === today.toDateString()) return `Ansök senast idag${time}`;
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `Ansök senast imorgon${time}`;
  return `Ansök senast ${formatDate(iso)}${time}`;
}

export function allocationLabel(
  listing: { deadlineAt: string | null; queueName?: string; firstCome?: boolean },
  now = Date.now(),
) {
  const parts: string[] = [];
  if (listing.queueName) parts.push(listing.queueName);
  if (listing.deadlineAt) parts.push(deadlineLabel(listing.deadlineAt, now));
  if (!parts.length && listing.firstCome) parts.push("Först till kvarn");
  return parts.join(" · ");
}

export function rok(rooms: number) {
  if (!rooms) return "Antal rum okänt";
  return rooms === 1 ? "1 rum och kök" : `${rooms} rum och kök`;
}

export function rokShort(rooms: number) {
  return rooms ? `${rooms} rok` : "rum okänt";
}

export function floorLabel(floor: number, floors: number, known = true) {
  if (!known) return "Våning okänd";
  if (floor <= 0) return "Bottenvåning";
  if (!floors) return `Våning ${floor}`;
  return `Våning ${floor} av ${floors}`;
}

export function daysFromToday(iso: string, now = Date.now()) {
  const target = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  const today = new Date(now);
  today.setHours(12, 0, 0, 0);
  target.setHours(12, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

export function addDays(days: number, now = Date.now()) {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function hoursAgo(hours: number, now = Date.now()) {
  return new Date(now - hours * 3600000).toISOString();
}

export function minutesAgo(minutes: number, now = Date.now()) {
  return new Date(now - minutes * 60000).toISOString();
}

export function atHour(dayOffset: number, hour: number, minute: number, now = Date.now()) {
  const date = new Date(now);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

export function syncLabel(minutes: number) {
  if (minutes < 2) return "Synkade just nu";
  if (minutes < 60) return `Synkade för ${minutes} min sedan`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Synkade för ${hours} timmar sedan`;
  return `Synkade för ${Math.round(hours / 24)} dagar sedan`;
}

export function parseMoney(value: string) {
  const digits = value.replace(/[^\d]/g, "");
  if (!digits) return null;
  return Number(digits);
}
