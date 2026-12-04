import type { Metadata } from "next";
import { Pricing } from "@/components/public-pages";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata("/priser", "Priser", "Vad Blixtbo kostar: Premium för dig som söker hyreslägenhet, utan bindningstid.");

export default function Page() {
  return <Pricing />;
}
