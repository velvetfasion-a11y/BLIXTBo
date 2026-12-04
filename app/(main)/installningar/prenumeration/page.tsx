import type { Metadata } from "next";
import { SubscriptionManage } from "@/components/subscription-manage";

export const metadata: Metadata = { title: "Prenumeration", robots: { index: false } };

export default function Page() {
  return <SubscriptionManage />;
}
