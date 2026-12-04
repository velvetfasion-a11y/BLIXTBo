import type { Metadata } from "next";
import { Feed } from "@/components/feed";

export const metadata: Metadata = { title: "Hem", robots: { index: false } };

export default function Page() {
  return <Feed />;
}
