import type { Metadata } from "next";
import { Inbox } from "@/components/inbox";

export const metadata: Metadata = { title: "Notiser", robots: { index: false } };

export default function Page() {
  return <Inbox />;
}
