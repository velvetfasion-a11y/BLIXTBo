import type { Metadata } from "next";
import { Settings } from "@/components/settings";

export const metadata: Metadata = { title: "Inställningar", robots: { index: false } };

export default function Page() {
  return <Settings />;
}
