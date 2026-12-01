import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'SmartBerg — Providing Wrong Non-Financial Advice Since 2026',
  description:
    'SmartBerg: Providing wrong non-financial advice since 2026. Multi-Timeframe BB-Exit Screener & 6-Pane Terminal for Stonks, Shitcoins, and Fiat.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="antialiased text-slate-900 dark:text-zinc-100 selection:bg-amber-500/30 selection:text-amber-950 dark:selection:text-amber-200">
        {children}
      </body>
    </html>
  );
}
