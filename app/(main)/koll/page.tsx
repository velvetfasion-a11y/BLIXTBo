import type { Metadata } from "next";
import { Tracker } from "@/components/tracker";

export const metadata: Metadata = { title: "Koll", robots: { index: false } };

export default function Page() {
  return <Tracker />;
}
