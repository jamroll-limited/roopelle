'use client';
import type { PublicMarketingConfigDTO } from '@roopelle/shared';
import { usePathname, useSearchParams } from 'next/navigation';
import Script from 'next/script';
import { Suspense, useEffect, useRef } from 'react';
import { captureAttributionParams, identifyUser, isGaDebugActive, setTrackingConfig, trackPageView } from '@/lib/tracking';
import { useStore } from './store-provider';

/** Sanitizes IDs before interpolating into inline bootstrap scripts. */
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '');

function RouteTracker({ config }: { config: PublicMarketingConfigDTO }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user } = useStore();
  const lastTracked = useRef<string>('');
  const lastUserId = useRef<string>('');

  setTrackingConfig(config);

  useEffect(() => {
    setTrackingConfig(config);
    captureAttributionParams();
  }, [config]);

  useEffect(() => {
    if (!user?.id || lastUserId.current === user.id) return;
    lastUserId.current = user.id;
    identifyUser(user);
  }, [user]);

  useEffect(() => {
    const qs = searchParams.toString();
    const path = qs ? `${pathname}?${qs}` : pathname;
    if (lastTracked.current === path) return;
    lastTracked.current = path;
    // Slight tick so Next.js updates document.title and inline scripts finish queuing.
    const t = setTimeout(() => trackPageView(path), 60);
    return () => clearTimeout(t);
  }, [pathname, searchParams]);

  return null;
}

export function MarketingScripts({ config }: { config: PublicMarketingConfigDTO }) {
  setTrackingConfig(config);
  const gtmId = config.gtmEnabled ? safeId(config.gtmId) : '';
  const ga4Id = config.ga4Enabled ? safeId(config.ga4Id) : '';
  const metaId = config.metaEnabled ? safeId(config.metaPixelId) : '';
  const tiktokId = config.tiktokEnabled ? safeId(config.tiktokPixelId) : '';
  const clarityId = config.clarityEnabled ? safeId(config.clarityId) : '';
  const gaDebug = isGaDebugActive();

  return (
    <>
      <Suspense fallback={null}>
        <RouteTracker config={config} />
      </Suspense>

      {/* Google Tag Manager (Google Tag Assistant) */}
      {gtmId && (
        <>
          <Script id="rp-gtm" strategy="afterInteractive">{`
            window.dataLayer = window.dataLayer || [];
            (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});
            var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';
            j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
            })(window,document,'script','dataLayer','${gtmId}');
          `}</Script>
          <noscript>
            <iframe
              src={`https://www.googletagmanager.com/ns.html?id=${gtmId}`}
              height="0"
              width="0"
              style={{ display: 'none', visibility: 'hidden' }}
            />
          </noscript>
        </>
      )}

      {/* Google Analytics 4 (GA4 DebugView) */}
      {ga4Id && (
        <>
          <Script src={`https://www.googletagmanager.com/gtag/js?id=${ga4Id}`} strategy="afterInteractive" />
          <Script id="rp-ga4" strategy="afterInteractive">{`
            window.dataLayer = window.dataLayer || [];
            function gtag(){window.dataLayer.push(arguments);}
            window.gtag = window.gtag || gtag;
            gtag('js', new Date());
            var sp = new URLSearchParams(window.location.search);
            var dbg = ${gaDebug ? 'true' : 'false'} || sp.get('ga_debug') === '1' || sp.get('debug_mode') === 'true' || sessionStorage.getItem('rp_ga_debug') === '1';
            gtag('config', '${ga4Id}', { send_page_view: false, debug_mode: dbg });
          `}</Script>
        </>
      )}

      {/* Meta Pixel (Meta Test Events — PageView fired via RouteTracker with shared event_id for CAPI dedup) */}
      {metaId && (
        <>
          <Script id="rp-meta-pixel" strategy="afterInteractive">{`
            !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
            n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
            document,'script','https://connect.facebook.net/en_US/fbevents.js');
            fbq('init', '${metaId}');
          `}</Script>
          <noscript>
            <img
              height="1"
              width="1"
              style={{ display: 'none' }}
              alt=""
              src={`https://www.facebook.com/tr?id=${metaId}&ev=PageView&noscript=1`}
            />
          </noscript>
        </>
      )}

      {/* TikTok Pixel (TikTok Events Manager — ttq.page() fired via RouteTracker) */}
      {tiktokId && (
        <Script id="rp-tiktok-pixel" strategy="afterInteractive">{`
          !function (w, d, t) {
            w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie","holdConsent","revokeConsent","grantConsent"];
            ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};
            for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);
            ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e};
            ttq.load=function(e,n){var r="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=r;ttq._t=ttq._t||{};ttq._t[e]=+new Date;ttq._o=ttq._o||{};ttq._o[e]=n||{};var i=d.createElement("script");i.type="text/javascript";i.async=!0;i.src=r+"?sdkid="+e+"&lib="+t;var a=d.getElementsByTagName("script")[0];a.parentNode.insertBefore(i,a)};
            ttq.load('${tiktokId}');
          }(window, document, 'ttq');
        `}</Script>
      )}

      {/* Microsoft Clarity */}
      {clarityId && (
        <Script id="rp-clarity" strategy="afterInteractive">{`
          (function(c,l,a,r,i,t,y){
            c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
            t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
            y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
          })(window, document, "clarity", "script", "${clarityId}");
        `}</Script>
      )}
    </>
  );
}
