import type { Application } from "@/lib/types";

/** GB-62: one row from GET /listings/applications. */
export type DeliveryRow = {
  listing_id: string;
  source_id?: string;
  state: "queued" | "sent" | "waiting" | "not_sent" | "cancelled";
  title?: string;
  at?: string | null;
};

const LABELS: Record<NonNullable<Application["delivery"]>, string> = {
  queued: "Köad",
  sent: "Skickad",
  waiting: "Väntar på dig",
  not_sent: "Skickades inte",
  cancelled: "Ångrad",
};

/** The pill text. Only a delivery the server confirmed (or an example account) says "Skickad". */
export function deliveryLabel(application: Pick<Application, "delivery">): string | null {
  return application.delivery ? LABELS[application.delivery] : null;
}

function noteFor(state: DeliveryRow["state"], title: string): string {
  const text = title.replace(/\.$/, "");
  if (state === "queued") return "Ansökan är köad. Du får en notis när den är skickad.";
  if (state === "sent") return `${text}. Ansökan är skickad från ditt konto.`;
  if (state === "waiting") return `${text}. Inget är skickat än.`;
  if (state === "cancelled") return "Ångrad. Inget skickades.";
  return `${text}. Inget skickades.`;
}

export function hasOpenDelivery(applications: Application[]): boolean {
  return applications.some((item) => item.delivery === "queued" || item.delivery === "waiting");
}

/**
 * Merge the server's answer into the saved applications. Only applications the server has a job for
 * are touched. One that was never sent stops counting as active.
 */
export function mergeDeliveries(applications: Application[], rows: DeliveryRow[]): { applications: Application[]; changed: boolean } {
  const byListing = new Map(rows.filter((row) => row && row.listing_id).map((row) => [row.listing_id, row]));
  let changed = false;
  const next = applications.map((item) => {
    // Older saved applications have no `delivery`; the server's row for the same listing still tells the truth.
    const row = byListing.get(item.listingId);
    if (!row) return item;
    if (!item.delivery && item.status !== "skickad") return item;
    const note = row.title || item.deliveryNote;
    const status = row.state === "not_sent" || row.state === "cancelled" ? ("aterkallad" as const) : item.status;
    if (row.state === item.delivery && note === item.deliveryNote && status === item.status) return item;
    changed = true;
    return {
      ...item,
      delivery: row.state,
      deliveryNote: note,
      status,
      note: noteFor(row.state, note ?? ""),
      eventAt: row.state !== item.delivery ? new Date().toISOString() : item.eventAt,
    };
  });
  return { applications: next, changed };
}
