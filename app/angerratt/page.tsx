import type { Metadata } from "next";
import { Withdrawal } from "@/components/public-pages";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata("/angerratt", "Ångerrätt", "Så ångrar du köpet av Blixtbo Premium inom 14 dagar, med standardformulär.");

export default function Page() {
  return <Withdrawal />;
}
