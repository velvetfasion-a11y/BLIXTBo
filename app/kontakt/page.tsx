import type { Metadata } from "next";
import { Contact } from "@/components/public-pages";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata("/kontakt", "Kontakt", "Kontakta Blixtbo: support för konto, betalning och ansökningar.");

export default function Page() {
  return <Contact />;
}
