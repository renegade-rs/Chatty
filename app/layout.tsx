import type { Metadata } from "next";
import { Fredoka, Nunito } from "next/font/google";
import "./globals.css";

const body = Nunito({ subsets: ["latin"], variable: "--font-body" });
const heading = Fredoka({ subsets: ["latin"], variable: "--font-heading" });

export const metadata: Metadata = { title: "Squirrel", description: "A small chat app with a language model brought to you by Squirrel" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${heading.variable}`}>
      <body>{children}</body>
    </html>
  );
}
