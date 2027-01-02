import { borderWidth, colors, controlSize, fontFamily, fontWeight, shadows, webChrome, radii, spacing, typeScale } from '@/constants/tokens'
import { BOOT_SHELL_CSS, BOOT_SHELL_HTML, BOOT_SHELL_SCRIPT } from '@/constants/boot-shell'
import { THEME_BOOT_SCRIPT } from '@/lib/theme-preference'
import { AUTH_SCAFFOLD_CSS } from '@/components/auth/authScaffoldCss'
import { AuthDocumentForm } from '@/components/auth/AuthDocumentForm'

const cssFont = (family: string) => family.replaceAll("'", '"')

const SW_REGISTER = process.env.NODE_ENV === 'production' ? `
if (window.isSecureContext) {
  (function () {
    var documentVersion = document.querySelector?.('meta[name="pancake-release"]')?.content;
    var workerVersionKey = 'pancake-sw-worker-version';
    var pendingVersion = null;
    var workerReconciled = !documentVersion;
    var reloaded = false;
    var assetMissed = false;
    var manualReload = false;
    var recoveryCompatible = false;
    var noticeTimer = null;
    var noticeObserver = null;
    var registration = null;
    var observation = 0;
    var lastCheck = 0;
    var checking = null;
    var held = function (recovering) {
      var holds = window.__pancakePwaHolds;
      if (!holds?.size) return false;
      if (!recovering || !recoveryCompatible) return true;
      for (var hold of holds.values()) {
        try { if (!hold?.canRecover?.()) return true; } catch { return true; }
      }
      return false;
    };
    var requestActivation = function () {
      if (!held(true)) registration?.waiting?.postMessage({ type: 'PANCAKE_ACTIVATE_WHEN_SAFE' });
    };
    var showNotice = function (retry) {
      noticeTimer = null;
      if (!pendingVersion || reloaded) return;
      var notice = document.getElementById('pancake-update-notice') || document.createElement('div');
      notice.id = 'pancake-update-notice';
      notice.setAttribute('role', 'status');
      notice.style.cssText = 'position:fixed;bottom:calc(var(--pancake-mobile-bottom-nav-height, 64px) + var(--pancake-league-notice-height, 0px) + ${spacing.xl}px);left:${spacing.xl}px;right:${spacing.xl}px;max-width:440px;margin:${spacing.none}px auto;z-index:10000;box-sizing:border-box;display:flex;align-items:center;gap:${spacing.md}px;padding:${spacing.lg}px;border-radius:${radii.xl}px;border:${borderWidth.thin}px solid ${colors.borderLight};border-left:${borderWidth.accent}px solid ${colors.accent};background:${colors.bgCard};color:${colors.textPrimary};box-shadow:${shadows.lg};font-family:${cssFont(fontFamily.control)};font-size:${typeScale.row.fontSize}px;line-height:${typeScale.row.lineHeight}px';
      notice.textContent = held() ? 'An update is ready. Finish your current work, then reload.' :
        navigator.onLine === false ? 'Reconnect to update this screen.' :
        retry ? 'Update could not finish. Reload to retry.' : assetMissed ? 'Updating…' : 'An update is ready. Reload to continue.';
      var button = document.createElement('button');
      button.textContent = 'Reload';
      button.disabled = held();
      button.style.cssText = 'margin-left:auto;flex-shrink:0;min-height:${controlSize.minTouch}px;min-width:${controlSize.minTouch}px;padding:${spacing.none}px ${spacing.lg}px;border:${spacing.none}px;border-radius:${radii.md}px;background:${colors.primary};color:${colors.textWhite};font-family:${cssFont(fontFamily.displayMedium)};font-weight:${fontWeight.bold};font-size:${typeScale.small.fontSize}px;cursor:pointer';
      button.style.opacity = button.disabled ? '0.5' : '';
      button.addEventListener('click', function () { reloadScreen(); });
      notice.appendChild(button);
      document.body.appendChild(notice);
      if (!noticeObserver && typeof ResizeObserver !== 'undefined') {
        noticeObserver = new ResizeObserver(function () {
          // Keep the last visible height while a dialog hides the notice, or the draft scrolls back.
          if (notice.offsetHeight) document.documentElement.style.setProperty('--pancake-update-height', notice.offsetHeight + 'px');
        });
        noticeObserver.observe(notice);
      }
    };
    var tryReload = function (manual) {
      if (!pendingVersion || reloaded) return;
      manual = manual || manualReload;
      if (registration?.waiting) { requestActivation(); showNotice(); return; }
      if ((!workerReconciled && navigator.serviceWorker?.controller) || held(assetMissed) || document.readyState === 'loading' || document.readyState === 'interactive' ||
          document.visibilityState === 'hidden' || navigator.onLine === false) {
        if (assetMissed) showNotice();
        else if (!noticeTimer) noticeTimer = setTimeout(showNotice, 60000);
        return;
      }
      try {
        var key = 'pancake-update-reload:' + window.location.pathname;
        if (!manual && sessionStorage.getItem(key) === pendingVersion) {
          showNotice(true);
          return;
        }
        sessionStorage.setItem(key, pendingVersion);
      } catch {
        // Without a retry marker only an explicit reload is safe from an automatic loop.
        if (!manual) { showNotice(true); return; }
      }
      if (assetMissed) showNotice();
      reloaded = true;
      if (noticeTimer) clearTimeout(noticeTimer);
      window.location.reload();
    };
    var observeWorkerVersion = function (worker) {
      if (!worker) return;
      var currentObservation = ++observation;
      recoveryCompatible = false;
      var channel = new MessageChannel();
      var settled = false;
      var finish = function (version, draftRecoveryVersion) {
        if (settled) return;
        settled = true;
        channel.port1.close();
        if (!version || reloaded || currentObservation !== observation ||
            (navigator.serviceWorker?.controller && worker !== navigator.serviceWorker?.controller)) return;
        recoveryCompatible = draftRecoveryVersion === 1;
        var previous;
        try {
          previous = sessionStorage.getItem(workerVersionKey);
          sessionStorage.setItem(workerVersionKey, version);
        } catch {
          if (manualReload) tryReload(true);
          return;
        }
        if ((documentVersion || previous) === version || (!documentVersion && !previous)) {
          try {
            var reloadKey = 'pancake-update-reload:' + window.location.pathname;
            if (sessionStorage.getItem(reloadKey) === version) sessionStorage.removeItem(reloadKey);
          } catch {}
          if (assetMissed) { tryReload(false); return; }
          pendingVersion = null;
          if (noticeTimer) clearTimeout(noticeTimer);
          noticeTimer = null;
          return;
        }
        pendingVersion = version;
        if (!workerReconciled) checkForUpdate(true);
        tryReload(false);
      };
      channel.port1.onmessage = function (event) { finish(event.data && event.data.version, event.data && event.data.draftRecoveryVersion); };
      worker.postMessage({ type: 'PANCAKE_WORKER_VERSION' }, [channel.port2]);
      setTimeout(function () { finish(null); }, 10000);
    };
    var checkForUpdate = function (force) {
      if (!registration || navigator.onLine === false || checking ||
          (!force && Date.now() - lastCheck < 300000)) return;
      lastCheck = Date.now();
      checking = registration.update().catch(function () { lastCheck = 0; }).finally(function () {
        checking = null;
        requestActivation();
        if (!registration.installing && !registration.waiting) workerReconciled = true;
        observeWorkerVersion(navigator.serviceWorker?.controller || registration.active);
      });
    };
    navigator.serviceWorker?.addEventListener('controllerchange', function () {
      workerReconciled = true;
      observeWorkerVersion(navigator.serviceWorker?.controller);
    });
    navigator.serviceWorker?.addEventListener('message', function (event) {
      if (event.data?.type === 'PANCAKE_UPDATE_STATE') { event.ports?.[0]?.postMessage({ held: held(true), confirmationRecoveryVersion: 1 }); return; }
      if (event.data?.type === 'PANCAKE_ASSET_MISS') {
        recoverChunk();
      }
    });
    window.addEventListener('pancake-pwa-hold-change', function () {
      requestActivation();
      var button = document.getElementById('pancake-update-notice')?.querySelector('button');
      if (button) { button.disabled = held(); button.style.opacity = button.disabled ? '0.5' : ''; }
      tryReload(false);
    });
    window.addEventListener('online', function () { checkForUpdate(true); requestActivation(); tryReload(false); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { checkForUpdate(false); requestActivation(); tryReload(false); }
    });
    var recoverChunk = function () {
      assetMissed = true;
      if (!pendingVersion) pendingVersion = (documentVersion || 'current') + ':asset-retry';
      showNotice();
      checkForUpdate(true);
      tryReload(false);
    };
    var reloadScreen = function () {
      manualReload = true;
      recoverChunk();
      requestActivation();
      tryReload(true);
    };
    window.addEventListener('pancake-pwa-reload', function (event) {
      event.preventDefault();
      reloadScreen();
    });
    var failedChunk = function (event) {
      var message = String(event.reason?.message || event.message || '');
      var source = event.target?.tagName === 'SCRIPT' ? event.target.src : event.filename;
      var buildScript = source && /[/](?:_expo|assets)[/].*[.]js(?:[?#]|$)/.test(source);
      if (buildScript || /Loading chunk|ChunkLoadError|dynamically imported module|Importing a module script failed|Loading (?:module|bundle) .*failed|AsyncRequireError/.test(message)) recoverChunk();
    };
    window.addEventListener('error', failedChunk, true);
    window.addEventListener('unhandledrejection', failedChunk);
    if (documentVersion) observeWorkerVersion(navigator.serviceWorker?.controller);
    window.addEventListener('load', function () {
      tryReload(false);
      if (!navigator.serviceWorker) return;
      navigator.serviceWorker.register('/sw.js').then(function (value) {
        registration = value;
        registration.addEventListener?.('updatefound', function () {
          var installing = registration.installing;
          installing?.addEventListener('statechange', function () { if (installing.state === 'installed') requestActivation(); });
        });
        requestActivation();
        lastCheck = Date.now();
        if (pendingVersion && !workerReconciled) checkForUpdate(true);
        else observeWorkerVersion(navigator.serviceWorker?.controller || registration.active);
        setInterval(function () {
          if (document.visibilityState === 'visible') checkForUpdate(false);
        }, 60 * 60 * 1000);
      }).catch(function () {});
    });
  })();
}
` : `
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(function (rs) {
    rs.forEach(function (r) { r.unregister() });
  });
}
`

const POINTER_FOCUS_SCRIPT = `
(function () {
  var root = document.documentElement;
  addEventListener('pointerdown', function () { root.setAttribute('data-pointer', ''); }, true);
  addEventListener('keydown', function (event) {
    if (!event.metaKey && !event.ctrlKey && !event.altKey) root.removeAttribute('data-pointer');
  }, true);
})();
`
const FOCUS_CSS = 'input:focus,textarea:focus{outline:none;}html[data-pointer] :focus{outline:none;}'
// Leave the worker's update hold intact, but never cover a modal action or its warning.
const UPDATE_NOTICE_CSS = 'body:has([aria-modal="true"]) #pancake-update-notice{display:none!important}'
const SHELL_GEOMETRY_CSS = `.pbs-side .pbs-league{height:68px;flex-shrink:0}.pbs-side .pbs-league-name{font-family:${fontFamily.displayMedium};line-height:${typeScale.body.lineHeight}px}.pbs-side .pbs-league-meta{line-height:${typeScale.small.lineHeight}px}.pbs-brand-title{font-family:${fontFamily.display}}`
const SCROLL_VIEW_RESET_CSS = '#root,body,html{height:100%}body{overflow:hidden}#root{display:flex}'
// The page reset the app's layout is drawn against.
const PAGE_RESET_CSS = 'body{margin:0}button::-moz-focus-inner,input::-moz-focus-inner{border:0;padding:0}html{-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}input::-webkit-search-cancel-button,input::-webkit-search-decoration,input::-webkit-search-results-button,input::-webkit-search-results-decoration{display:none}'

const SUPABASE_ORIGIN = process.env.EXPO_PUBLIC_SUPABASE_URL
    ? new URL(process.env.EXPO_PUBLIC_SUPABASE_URL).origin
    : 'https://ceeytbfmwsnzalxlkalc.supabase.co'
const PUBLIC_PAGES = `${SUPABASE_ORIGIN}/functions/v1/api/public/web`

export type DocumentAssets = {
    /** Entry module script URL. */
    script: string
    /** Modules the entry imports, preloaded alongside it. */
    modulePreloads: string[]
    stylesheets: string[]
    /** Font files that must be ready before first paint. */
    fonts: string[]
}

export function Document({ pathname, assets }: { pathname: string; assets: DocumentAssets }) {
    return (
        <html lang="en">
            <head>
                <meta charSet="utf-8" />
                <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
                <meta
                    name="viewport"
                    content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover"
                />
                <title>Pancake</title>
                {assets.fonts.map(href => (
                    <link key={href} rel="preload" href={href} as="font" type="font/woff2" crossOrigin="anonymous" />
                ))}
                <meta name="pancake-release" content="pancake-build" />

                <link rel="preconnect" href={SUPABASE_ORIGIN} crossOrigin="anonymous" />
                <meta
                    name="description"
                    content="Dynasty fantasy basketball — drafts, lineups, trades, waivers, and live scoring."
                />

                <link rel="manifest" href="/manifest.webmanifest" />
                <meta name="color-scheme" content="light dark" />
                <meta name="theme-color" content={webChrome.themeColor} />

                <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
                <style dangerouslySetInnerHTML={{ __html: webChrome.rootBackgroundCss }} />

                <style dangerouslySetInnerHTML={{ __html: BOOT_SHELL_CSS }} />
                <style dangerouslySetInnerHTML={{ __html: SHELL_GEOMETRY_CSS }} />
                <style dangerouslySetInnerHTML={{ __html: AUTH_SCAFFOLD_CSS }} />
                <style dangerouslySetInnerHTML={{ __html: FOCUS_CSS }} />
                <style dangerouslySetInnerHTML={{ __html: UPDATE_NOTICE_CSS }} />
                <script dangerouslySetInnerHTML={{ __html: POINTER_FOCUS_SCRIPT }} />
                <link rel="icon" href="/favicon.ico" />
                <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
                <meta name="mobile-web-app-capable" content="yes" />
                <meta name="apple-mobile-web-app-capable" content="yes" />
                <meta name="apple-mobile-web-app-status-bar-style" content="default" />
                <meta name="apple-mobile-web-app-title" content="Pancake" />
                <link rel="alternate" type="text/markdown" title="Pancake public league data" href={PUBLIC_PAGES} />

                <style id="expo-reset" dangerouslySetInnerHTML={{ __html: SCROLL_VIEW_RESET_CSS }} />
                <style id="page-reset" dangerouslySetInnerHTML={{ __html: PAGE_RESET_CSS }} />
                {assets.stylesheets.map(href => <link key={href} rel="stylesheet" href={href} />)}
                {assets.modulePreloads.map(href => <link key={href} rel="modulepreload" href={href} crossOrigin="" />)}
                <script type="module" crossOrigin="" src={assets.script} />
                <script dangerouslySetInnerHTML={{ __html: SW_REGISTER }} />
            </head>
            <body>
                <noscript>
                    <h1>Pancake public league data</h1>
                    <p>Every Pancake league is public. Read it without signing in, JavaScript or tools.</p>
                    <ul>
                        <li><a href={PUBLIC_PAGES}>Browse public leagues</a></li>
                        <li>Find a league by name: open {PUBLIC_PAGES}/leagues?query=NAME with NAME replaced by the full name or any part of it.</li>
                        <li><a href="/llms.txt">llms.txt</a> and the <a href="/agents.md">agent guide</a></li>
                    </ul>
                </noscript>
                <div dangerouslySetInnerHTML={{ __html: BOOT_SHELL_HTML }} />
                <script dangerouslySetInnerHTML={{ __html: BOOT_SHELL_SCRIPT }} />
                <AuthDocumentForm pathname={pathname} />
                <div id="root" />
            </body>
        </html>
    )
}
