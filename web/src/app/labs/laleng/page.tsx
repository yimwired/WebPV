import type { Viewport } from "next";
import { Chonburi, Sarabun, Sriracha } from "next/font/google";
import { LabSwitcher } from "@/components/labs/lab-switcher";
import { LalengDemo } from "@/components/labs/laleng/laleng-demo";
import { pageMetadata } from "@/lib/seo";

// Three hands for a market stall: a painted-sign face for the headline and the
// sleeve, a ballpoint for the bill and the notes, and the plain face the bill's
// red form is printed in.
const display = Chonburi({
  subsets: ["thai", "latin"],
  weight: "400",
  variable: "--font-laleng-display",
  display: "swap",
});
const hand = Sriracha({
  subsets: ["thai", "latin"],
  weight: "400",
  variable: "--font-laleng-hand",
  display: "swap",
});
const print = Sarabun({
  subsets: ["thai", "latin"],
  weight: ["400", "600"],
  variable: "--font-laleng-print",
  display: "swap",
});

export const metadata = pageMetadata({
  title: "Laleng | The Lab · Yim",
  description:
    "A crepe stall where the visitor does the cooking: pour the batter, spread it with a rake on a griddle that simulates it, flip it, draw on it in sauce and roll it into a cone. The bill reports how round it came out.",
  path: "/labs/laleng",
});

export const viewport: Viewport = { colorScheme: "light" };

export default function LalengPage() {
  return (
    <div className={`${display.variable} ${hand.variable} ${print.variable}`}>
      <LalengDemo />
      <LabSwitcher />
    </div>
  );
}
