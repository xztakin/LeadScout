import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { NavLink } from "@/components/NavLink";
import "./globals.css";

const geist = Geist({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "LeadScout",
  description: "Find, score, and respond to people looking for your services.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className={`${geist.className} antialiased`}>
        <header className="border-b border-stone-200 bg-white">
          <nav className="mx-auto flex max-w-5xl items-center gap-6 px-4 py-3">
            <span className="font-semibold tracking-tight">
              Lead<span className="text-rose-600">Scout</span>
            </span>
            <div className="flex gap-1 text-sm">
              <NavLink href="/">Leads</NavLink>
              <NavLink href="/runs">Runs</NavLink>
              <NavLink href="/analytics">Analytics</NavLink>
              <NavLink href="/audit">Audit</NavLink>
              <NavLink href="/settings">Settings</NavLink>
            </div>
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
      </body>
    </html>
  );
}
