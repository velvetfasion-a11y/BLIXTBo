import type { Metadata } from "next";
import { OfferScreen } from "@/components/offer";

export const metadata: Metadata = { title: "Erbjudande", robots: { index: false } };

export default function Page() {
  return <OfferScreen />;
}