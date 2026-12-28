import type { Metadata } from "next";
import localFont from "next/font/local";
import { description, site, title } from "./site";
import { Visits } from "./visits";
import "./globals.css";

const geist = localFont({ src: "../public/geist.woff2", weight: "100 900" });
const card = {
  url: "/threadcloud-card.png",
  width: 1200,
  height: 630,
  alt: "threadcloud. Each T3 Code thread gets its own VM. Three computers with faces sit on clouds.",
};

export const metadata: Metadata = {
  metadataBase: site,
  title,
  description,
  icons: { icon: { url: "/favicon.svg", type: "image/svg+xml", sizes: "any" } },
  openGraph: {
    type: "website",
    siteName: "threadcloud",
    url: site,
    locale: "en_US",
    title,
    description,
    images: [card],
  },
  twitter: { card: "summary_large_image", title, description, images: [card] },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={geist.className}>{children}<Visits /></body>
    </html>
  );
}
