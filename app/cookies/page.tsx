import type { Metadata } from "next";
import { Cookies } from "@/components/public-pages";
import { publicPageMetadata } from "@/lib/seo";

export const metadata: Metadata = publicPageMetadata("/cookies", "Cookies", "Vilka cookies och vilken lagring Blixtbo använder. Ingen reklam och ingen spårning.");

export default function Page() {
  return <Cookies />;
}
