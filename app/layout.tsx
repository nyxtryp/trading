import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trading 180 Days",
  description: "Личный трекер торгового плана на 180 дней",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru"><body>{children}</body></html>;
}
