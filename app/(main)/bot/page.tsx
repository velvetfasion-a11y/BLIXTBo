import type { Metadata } from "next";
import { BotPage } from "@/components/bostadsbot";

export const metadata: Metadata = { title: "Bostadsboten", robots: { index: false } };

export default function Page() {
  return <BotPage />;
}
