import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { Inter, Newsreader } from "next/font/google";
import "./globals.css";

const body = Inter({ variable: "--font-body", subsets: ["latin"] });
const display = Newsreader({
  variable: "--font-display-face",
  subsets: ["latin"],
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  title: { default: "LATO", template: "%s · LATO" },
  description: "LATO is a self-hostable studio for writing and building LaTeX documents.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#161a2e" };

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Every page renders per request so it can carry the CSP nonce.
  await connection();
  return (
    <html lang="en" className={`${body.variable} ${display.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  );
}
