import type { Metadata } from "next";
import { ListingScreen } from "@/components/listing-screen";

export const metadata: Metadata = { title: "Bostad", robots: { index: false } };

export default function Page() {
  return <ListingScreen />;
}
