import type { Metadata } from "next";
import { Filters } from "@/components/filters";

export const metadata: Metadata = { title: "Filter", robots: { index: false } };

export default function Page() {
  return <Filters />;
}
