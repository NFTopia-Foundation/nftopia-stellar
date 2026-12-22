import type { Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import ApolloWrapper from "@/lib/graphql/apollo-wrapper";
import { AuthProvider } from "@/lib/context/AuthContext";
import dynamic from "next/dynamic";
import ExperimentProviderWrapper from '@/lib/experiments/ExperimentProvider';
import { Toast } from '@/components/ui/toast';
import UpdateToast from '@/components/ui/UpdateToast';
import { OfflineQueueManager } from '@/components/offline/OfflineQueueManager';

// ─── SAFE COMPILER SEPARATION ──────────────────────────────────────────
// Pulling in your isolated TelemetryProvider file with SSR disabled.
// This completely detaches 'useTelemetry' references from your Server tree.
const TelemetryProvider = dynamic(
  () => import("./TelemetryProvider"),
  { ssr: false }
);

const inter = localFont({
  src: "../public/fonts/inter-var.woff2",
  display: "swap",
  weight: "100 900",
  variable: "--font-inter",
  fallback: ['system-ui', 'arial'],
});

export const metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000"),
  title: 'NFTopia - NFT Marketplace',
  description: 'Discover, collect, and trade unique NFTs on the most innovative blockchain marketplace',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'NFTopia',
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: '/nftopia-03.png', sizes: 'any', type: 'image/png' },
    ],
    apple: [
      { url: '/nftopia-03.png', sizes: 'any', type: 'image/png' },
    ],
  },
  openGraph: {
    type: 'website',
    siteName: 'NFTopia',
    title: 'NFTopia - NFT Marketplace',
    description: 'Discover, collect, and trade unique NFTs on the most innovative blockchain marketplace',
    images: ['/nftopia-03.png'],
  },
  twitter: {
    card: 'summary',
    title: 'NFTopia - NFT Marketplace',
    description: 'Discover, collect, and trade unique NFTs on the most innovative blockchain marketplace',
    images: ['/nftopia-03.png'],
  },
};

// `themeColor` moved out of `metadata` into the `viewport` export in Next 14.
export const viewport: Viewport = {
  themeColor: '#181359',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="mt-0 pt-0 border-t-0">
      <head>
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, minimum-scale=1, viewport-fit=cover"
        />
        <meta name="theme-color" content="#181359" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <meta name="apple-mobile-web-app-title" content="NFTopia" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="msapplication-TileColor" content="#181359" />
        <meta name="msapplication-tap-highlight" content="no" />
        {/* Favicon using only PNG */}
        <link rel="icon" href="/nftopia-03.png" type="image/png" />
        <link rel="shortcut icon" href="/nftopia-03.png" type="image/png" />
        <link rel="apple-touch-icon" href="/nftopia-03.png" />
        {/* PWA Meta Tags */}
        <link rel="manifest" href="/manifest.json" />
        {/* Microsoft Tiles */}
        <meta name="msapplication-TileImage" content="/nftopia-03.png" />
        <meta name="msapplication-config" content="/browserconfig.xml" />
      </head>
      <body className={inter.className}>
        {/* Mounted safely at the top of the body tree */}
        <TelemetryProvider />
        <ExperimentProviderWrapper>
          <AuthProvider>
            <ApolloWrapper>{children}</ApolloWrapper>
          </AuthProvider>
          {/* Update toast listener */}
          <UpdateToast />
          {/* Toast container */}
          <Toast />
          {/* Offline write queue status + conflict resolution (#663) */}
          <OfflineQueueManager />
        </ExperimentProviderWrapper>
      </body>
    </html>
  );
}
