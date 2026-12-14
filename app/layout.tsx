import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Trading 180 | Capital & Market Intelligence",
  description: "Единая торговая платформа: управление капиталом и раннее выявление рыночных импульсов Binance Futures.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ru"><body>{children}</body></html>;
}
