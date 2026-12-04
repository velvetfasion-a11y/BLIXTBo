import type { Metadata } from "next";
import { AuthAction } from "@/components/auth-action";

export const metadata: Metadata = {
  title: "Konto",
  robots: { index: false, follow: false },
  alternates: { canonical: "/auth/action" },
};

export default function Page() {
  return <AuthAction />;
}
