import type { Metadata } from "next";
import { Connections } from "@/components/connections";

export const metadata: Metadata = { title: "Hyresvärdar", robots: { index: false } };

export default function Page() {
  return <Connections />;
}
