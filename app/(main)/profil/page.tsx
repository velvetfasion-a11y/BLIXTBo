import type { Metadata } from "next";
import { Suspense } from "react";
import { Boot } from "@/components/boot";
import { Profile } from "@/components/profile";

export const metadata: Metadata = { title: "Profil", robots: { index: false } };

export default function Page() {
  return (
    <Suspense fallback={<Boot />}>
      <Profile />
    </Suspense>
  );
}
