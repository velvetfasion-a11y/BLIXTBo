import type { Metadata } from "next";
import { Bostadsratter } from "@/components/bostadsratter";

export const metadata: Metadata = { title: "Bostadsrätter", robots: { index: false } };

export default function Page() {
  return <Bostadsratter />;
}
