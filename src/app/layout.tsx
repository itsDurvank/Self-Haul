import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { cn } from "@/lib/utils";

const geist = localFont({ src: './fonts/geist.woff2', weight: '100 900', variable: '--font-geist' });

const cormorant = localFont({
  src: './fonts/cormorant-garamond.woff2',
  weight: '400 700',
  variable: '--font-cormorant',
});

export const metadata: Metadata = {
  title: 'Self-Haul — A Private Ritual',
  description: 'You already know the questions. Put them down. A private ritual to dump pressing questions into the void and answer them yourself.',
  keywords: ['reflection', 'journal', 'mindfulness', 'self-inquiry', 'pwa', 'privacy-first'],
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Self-Haul',
  },
  icons: {
    icon: '/icon-192.png',
    shortcut: '/icon-192.png',
    apple: '/apple-touch-icon.png',
  },
  openGraph: {
    title: 'Self-Haul — A Private Ritual',
    description: 'You already know the questions. Put them down.',
    type: 'website',
  },
};

export const viewport: Viewport = {
  themeColor: '#030306',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const workerScript = process.env.NODE_ENV === 'development' ? '/sw.js?dev=1' : '/sw.js';

  return (
    <html lang="en" className={cn("dark", "h-full", cormorant.variable, "font-sans", geist.variable)}>
      <body className="h-full bg-[#030306] text-zinc-100 antialiased selection:bg-cyan-500/30 selection:text-cyan-200">
        {children}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', function() {
                  const worker = navigator.serviceWorker;
                  const script = ${JSON.stringify(workerScript)};
                  const scriptUrl = new URL(script, window.location.origin).href;
                  if (script.includes('?dev=1') && worker.controller && worker.controller.scriptURL !== scriptUrl) {
                    const reload = function() {
                      if (worker.controller?.scriptURL === scriptUrl) {
                        worker.removeEventListener('controllerchange', reload);
                        window.location.reload();
                      }
                    };
                    worker.addEventListener('controllerchange', reload);
                  }
                  worker.register(script, { updateViaCache: 'none' }).catch(function(err) {
                    console.log('ServiceWorker registration failed: ', err);
                  });
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
