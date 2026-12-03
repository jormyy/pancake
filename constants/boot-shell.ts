import { BOOT_SHELL_ID } from './boot-shell-ids'
import {
    brand,
    breakpoints,
    controlSize,
    fontSize,
    layout,
    palette,
    radii,
    spacing,
    textStyles,
    typeScale,
    webBackgrounds,
    webOverlays,
    themeVariablesCss,
} from './tokens'
import { inspectSession } from '@/lib/auth-session'
import { SHELL_BACK_HEADER_ROUTES, SHELL_SECTION_CHILDREN } from './navigation'

// The instant boot shell.
//
// The web build is a client-rendered SPA: its exported HTML has an empty #root,
// so nothing at all is on screen until ~550KB of compressed JavaScript has
// downloaded, parsed, and mounted React. On an installed PWA over a mobile link
// that is seconds of blank screen on every cold launch.
//
// This module emits static markup + CSS for the persistent app chrome (sidebar
// on desktop, top/bottom bars on mobile) so first paint shows the real app.
// It is built from the same design tokens as WebTabShell, so the two cannot
// drift apart in color, size, or spacing.
//
// The shell is plain HTML with real <a href> links, so it paints and navigates
// without any JavaScript beyond the small inline script that reveals it.
// WebAppShell removes it before its own first paint, so the handoff has no
// flicker and no duplicated chrome.

/** Marks the shell as painted; the paint probe and E2E gates assert on this. */
export const BOOT_SHELL_READY_ATTR = 'data-pancake-shell'
/** Performance marks for the two moments the launch gate measures. */
export const BOOT_SHELL_MARK = 'pancake-boot-shell'

const SIDEBAR_WIDTH = layout.sidebarWidth
const MOBILE_TOPBAR_HEIGHT = layout.shell.topbarHeight
const MOBILE_BOTTOMBAR_HEIGHT = layout.shell.bottomBarHeight
const SANS = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

type BootNavItem = { label: string; mobileLabel: string; href: string; icon: string }

// Material Design 24x24 outlines, inlined so the chrome never waits on the icon
// font. Mirrors the MaterialIcons glyphs WebTabShell uses for the same routes.
const ICONS: Record<string, string> = {
    home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
    assignment:
        'M19 3h-4.18C14.4 1.84 13.3 1 12 1c-1.3 0-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-7 0c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm2 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z',
    groups:
        'M12 12.75c1.63 0 3.07.39 4.24.9 1.08.48 1.76 1.56 1.76 2.73V18H6v-1.61c0-1.18.68-2.26 1.76-2.73 1.17-.52 2.61-.91 4.24-.91zM4 13c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm1.13 1.1c-.37-.06-.74-.1-1.13-.1-.99 0-1.93.21-2.78.58C.48 14.9 0 15.62 0 16.43V18h4.5v-1.61c0-.83.23-1.61.63-2.29zM20 13c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm4 3.43c0-.81-.48-1.53-1.22-1.85-.85-.37-1.79-.58-2.78-.58-.39 0-.76.04-1.13.1.4.68.63 1.46.63 2.29V18H24v-1.57zM12 6c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3z',
    'swap-horiz': 'M6.99 11L3 15l3.99 4v-3H14v-2H6.99v-3zM21 9l-3.99-4v3H10v2h7.01v3L21 9z',
    'flash-on': 'M7 2v11h3v9l7-12h-4l4-8z',
    'account-tree':
        'M22 11V3h-7v3H9V3H2v8h7V8h2v10h4v3h7v-8h-7v3h-2V8h2v3z',
    'admin-panel-settings':
        'M17 12c.14 0 .27.01.4.03V6.28l-7-3.12-7 3.12v4.7c0 4.28 2.99 8.29 7 9.27.42-.1.83-.24 1.23-.4A4.98 4.98 0 0 1 12 17c0-2.76 2.24-5 5-5zm0 2c-1.65 0-3 1.35-3 3s1.35 3 3 3 3-1.35 3-3-1.35-3-3-3zm0 7.5c-1.83 0-3.5.92-4.5 2.3V24h9v-.2c-1-1.38-2.67-2.3-4.5-2.3z',
    'emoji-events':
        'M19 5h-2V3H7v2H5c-1.1 0-2 .9-2 2v1c0 2.55 1.92 4.63 4.39 4.94.63 1.5 1.98 2.63 3.61 2.96V19H7v2h10v-2h-4v-3.1c1.63-.33 2.98-1.46 3.61-2.96C19.08 12.63 21 10.55 21 8V7c0-1.1-.9-2-2-2zM5 8V7h2v3.82C5.84 10.4 5 9.3 5 8zm14 0c0 1.3-.84 2.4-2 2.82V7h2v1z',
}

// Mirrors PRIMARY_NAV in WebTabShell; the sidebar groups these together.
const PRIMARY_NAV: BootNavItem[] = [
    { label: 'Matchup', mobileLabel: 'Matchup', href: '/', icon: 'home' },
    { label: 'Roster', mobileLabel: 'Roster', href: '/roster', icon: 'assignment' },
    { label: 'Players', mobileLabel: 'Players', href: '/players', icon: 'groups' },
    { label: 'Trades', mobileLabel: 'Trades', href: '/trades', icon: 'swap-horiz' },
]

// League sits in its own sidebar group, and joins the primary items on mobile.
const LEAGUE_NAV: BootNavItem = { label: 'League', mobileLabel: 'League', href: '/league', icon: 'emoji-events' }
const NAV: BootNavItem[] = [...PRIMARY_NAV, LEAGUE_NAV]


export const BOOT_SHELL_CSS = `
${themeVariablesCss()}
#${BOOT_SHELL_ID}{position:fixed;inset:0;z-index:1;display:none;font-family:${SANS};
  background-color:var(--pancake-bg-screen);}
#${BOOT_SHELL_ID}[data-visible="1"]{display:block;}
#${BOOT_SHELL_ID} *{box-sizing:border-box;}
#${BOOT_SHELL_ID} a{text-decoration:none;-webkit-tap-highlight-color:transparent;}
.pbs-side{position:fixed;left:0;top:0;bottom:0;width:${SIDEBAR_WIDTH}px;
  display:flex;flex-direction:column;
  background-color:${brand.surface};background-image:${webBackgrounds.sidebar};
  border-right:1px solid ${brand.divider};padding-bottom:${spacing.lg}px;}
.pbs-side-scroll{flex:1;min-height:0;overflow-y:auto;padding:${spacing['2xl']}px ${spacing.xl}px 0;
  display:flex;flex-direction:column;gap:${spacing.md}px;}
.pbs-brand{display:flex;align-items:center;gap:${spacing.lg}px;padding:${spacing.sm}px ${spacing.md}px ${spacing.xl}px;}
.pbs-brand img{width:${controlSize.minTouch}px;height:${controlSize.minTouch}px;object-fit:contain;}
.pbs-brand-title{font-size:${typeScale.heading.fontSize}px;font-weight:800;color:${brand.on};line-height:${typeScale.heading.lineHeight}px;}
.pbs-league{height:${layout.shell.leagueHeight}px;display:flex;align-items:center;gap:${spacing.lg}px;
  padding:${spacing.md}px ${spacing.lg}px;border-radius:${radii.lg}px;
  background:${brand.overlay};border:1px solid ${brand.borderSubtle};margin-bottom:${spacing.md}px;}
.pbs-league-text{min-width:0;flex:1;}
#${BOOT_SHELL_ID}[data-single-league="1"] .pbs-league{background:transparent;border-color:transparent;padding-left:0;padding-right:0;}
.pbs-league-name{color:${brand.onStrong};font-weight:700;font-size:${fontSize.md}px;line-height:${textStyles.rowTitle.lineHeight}px;
  overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}
.pbs-league-meta{color:${brand.onSubtle};font-size:${fontSize.xs}px;line-height:${textStyles.sectionLabel.lineHeight}px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.pbs-navgroup{display:flex;flex-direction:column;gap:${spacing.xs}px;}
.pbs-navitem{display:flex;align-items:center;gap:${spacing.lg}px;height:44px;flex-shrink:0;
  padding:0 ${spacing.lg}px;border-radius:${radii.lg}px;color:${brand.onStrong};
  font-size:${typeScale.row.fontSize}px;line-height:${typeScale.row.lineHeight}px;font-weight:600;}
.pbs-navitem svg{width:${controlSize.icon.md}px;height:${controlSize.icon.md}px;flex-shrink:0;fill:${brand.onStrong};}
.pbs-navitem[aria-current="page"]{background:${palette.maple500};color:${brand.on};}
.pbs-navitem[aria-current="page"] svg{fill:${palette.white};}
.pbs-section{height:1px;margin:${spacing.sm}px ${spacing.lg}px;background:${brand.borderSubtle};}
.pbs-side-foot{flex-shrink:0;padding:${spacing.md}px ${spacing.lg}px 0;border-top:1px solid ${brand.borderSubtle};}
.pbs-userchip{min-height:${controlSize.button.lg.height}px;display:flex;align-items:center;gap:${spacing.lg}px;
  padding:0 ${spacing.md}px;border-radius:${radii.md}px;}
.pbs-avatar{width:34px;height:34px;border-radius:9999px;background:${palette.maple500};
  display:flex;align-items:center;justify-content:center;color:${palette.white};font-weight:800;flex-shrink:0;}
.pbs-username{color:${brand.onStrong};font-size:${typeScale.small.fontSize}px;line-height:${typeScale.small.lineHeight}px;font-weight:700;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.pbs-usermeta{color:${brand.onSubtle};font-size:${typeScale.caption.fontSize}px;line-height:${typeScale.caption.lineHeight}px;}
#pancake-boot-home{padding:${spacing.lg}px;color:${palette.espresso};}
#pancake-boot-home[hidden]{display:none;}
.pbs-home-card{background:${palette.white};border:1px solid ${brand.borderSubtle};border-radius:${radii.lg}px;padding:${spacing.lg}px;}
.pbs-home-week{color:${palette.latte};font-size:${fontSize.xs}px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;}
.pbs-home-row{display:flex;justify-content:space-between;align-items:baseline;gap:${spacing.md}px;margin-top:${spacing.sm}px;}
.pbs-home-team{color:${palette.espresso};font-weight:700;font-size:${fontSize.md}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.pbs-home-score{color:${palette.espresso};font-weight:700;font-size:${fontSize.md}px;font-variant-numeric:tabular-nums;}
.pbs-home-skel{height:10px;border-radius:4px;background:rgba(31,36,33,0.10);margin-top:10px;}
.pbs-home-skel.short{width:60%;}
.pbs-content{position:absolute;left:${SIDEBAR_WIDTH}px;right:0;top:0;bottom:0;
  background-color:var(--pancake-bg-screen);}
.pbs-topbar,.pbs-bottomnav{display:none;}
@media (max-width:${breakpoints.compact - 1}px){
  .pbs-side{display:none;}
  .pbs-content{left:0;top:calc(${MOBILE_TOPBAR_HEIGHT}px + env(safe-area-inset-top,0px));
    bottom:calc(${MOBILE_BOTTOMBAR_HEIGHT}px + env(safe-area-inset-bottom,0px));}
  .pbs-topbar{position:fixed;top:0;left:0;right:0;z-index:50;display:flex;align-items:center;
    gap:${spacing.md}px;padding:0 ${spacing.lg}px;
    padding-left:calc(${spacing.lg}px + env(safe-area-inset-left,0px));padding-right:calc(${spacing.lg}px + env(safe-area-inset-right,0px));
    height:calc(${MOBILE_TOPBAR_HEIGHT}px + env(safe-area-inset-top,0px));
    padding-top:env(safe-area-inset-top,0px);background:var(--pancake-bg-card);
    border-bottom:1px solid var(--pancake-border-light);}
  .pbs-topbar img{width:44px;height:44px;flex-shrink:0;object-fit:contain;}
  .pbs-topbar-league{flex:1;min-width:0;height:44px;display:flex;align-items:center;
    gap:${spacing.md}px;padding:0 ${spacing.md}px;border-radius:${radii.lg}px;
    background:var(--pancake-bg-muted);border:1px solid var(--pancake-border-light);}
  .pbs-topbar-league .pbs-league-name{color:var(--pancake-text-primary);font-size:${typeScale.title.fontSize}px;line-height:${typeScale.title.lineHeight}px;
    display:block;white-space:nowrap;text-overflow:ellipsis;}
  .pbs-chevron{width:${controlSize.icon.md}px;height:${controlSize.icon.md}px;flex-shrink:0;fill:var(--pancake-text-muted);}
  #${BOOT_SHELL_ID}:not([data-multiple-leagues="1"]) .pbs-topbar-league .pbs-chevron{display:none;}
  #${BOOT_SHELL_ID}[data-single-league="1"] .pbs-topbar-league{background:transparent;border-color:transparent;padding-left:0;padding-right:0;}
  #${BOOT_SHELL_ID}[data-back-header="1"] .pbs-topbar{display:none;}
  #${BOOT_SHELL_ID}[data-back-header="1"] .pbs-content{top:env(safe-area-inset-top,0px);}
  .pbs-menu{width:44px;height:44px;border-radius:${radii.lg}px;background:var(--pancake-bg-muted);
    display:flex;align-items:center;justify-content:center;flex-shrink:0;}
  .pbs-menu svg{width:${controlSize.icon.lg}px;height:${controlSize.icon.lg}px;fill:var(--pancake-text-primary);}
  .pbs-bottomnav{position:fixed;left:0;right:0;bottom:0;z-index:50;display:flex;
    align-items:center;justify-content:space-around;
    height:calc(${MOBILE_BOTTOMBAR_HEIGHT}px + env(safe-area-inset-bottom,0px));
    padding-bottom:calc(${spacing.xs}px + env(safe-area-inset-bottom,0px));
    background:${webOverlays.mobileBottomNav};border-top:1px solid var(--pancake-border-light);}
  .pbs-bottomitem{flex:1;min-height:44px;height:54px;display:flex;flex-direction:column;
    align-items:center;justify-content:center;gap:${spacing.xs}px;color:var(--pancake-text-muted);}
  .pbs-bottomitem svg{width:${controlSize.icon.lg}px;height:${controlSize.icon.lg}px;fill:var(--pancake-text-muted);}
  .pbs-bottomitem[aria-current="page"]{color:var(--pancake-primary-dark);}
  .pbs-bottomitem[aria-current="page"] svg{fill:var(--pancake-primary-dark);}
  .pbs-bottomlabel{width:100%;text-align:center;font-size:${typeScale.micro.fontSize}px;line-height:${typeScale.micro.lineHeight}px;font-weight:700;}
}
`.trim()

const icon = (name: string) =>
    `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${ICONS[name]}"/></svg>`

const sideItem = (item: BootNavItem) =>
    `<a class="pbs-navitem" data-href="${item.href}" href="${item.href}">${icon(item.icon)}<span>${item.label}</span></a>`

const bottomItem = (item: BootNavItem) =>
    `<a class="pbs-bottomitem" data-href="${item.href}" href="${item.href}">${icon(item.icon)}<span class="pbs-bottomlabel">${item.mobileLabel}</span></a>`

const CHEVRON_ICON =
    '<svg class="pbs-chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z"/></svg>'

const MENU_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z"/></svg>'

export const BOOT_SHELL_HTML = `
<div id="${BOOT_SHELL_ID}">
  <nav class="pbs-side" aria-label="Primary">
    <div class="pbs-side-scroll">
      <div class="pbs-brand">
        <img src="/boot-logo.png" alt="" />
        <div class="pbs-brand-title">Pancake</div>
      </div>
      <div class="pbs-league">
        <div class="pbs-league-text">
          <div class="pbs-league-name" data-pbs="league">League unavailable</div>
          <div class="pbs-league-meta" data-pbs="team">Waiting for league access</div>
        </div>
      </div>
      <div class="pbs-navgroup">${PRIMARY_NAV.map(sideItem).join('')}</div>
      <div class="pbs-navgroup">${sideItem(LEAGUE_NAV)}</div>
      <div class="pbs-section" aria-hidden="true"></div>
      <div class="pbs-navgroup">
        <div class="pbs-navitem">${icon('flash-on')}<span>Draft Room</span></div>
        <div class="pbs-navitem">${icon('account-tree')}<span>Playoffs</span></div>
        <div class="pbs-navitem" data-pbs="commissioner" hidden>${icon('admin-panel-settings')}<span>Commissioner</span></div>
      </div>
    </div>
    <div class="pbs-side-foot">
      <div class="pbs-userchip">
        <div class="pbs-avatar" data-pbs="initials">P</div>
        <div class="pbs-league-text">
          <div class="pbs-username" data-pbs="profile">Profile</div>
          <div class="pbs-usermeta">Profile &amp; settings</div>
        </div>
      </div>
    </div>
  </nav>
  <div class="pbs-topbar">
    <img src="/boot-logo.png" alt="" />
    <div class="pbs-topbar-league">
      <div class="pbs-league-text"><div class="pbs-league-name" data-pbs="league-compact">League unavailable</div></div>
      ${CHEVRON_ICON}</div>
    <div class="pbs-menu" aria-hidden="true">${MENU_ICON}</div>
  </div>
  <div class="pbs-content"><div id="pancake-boot-home" hidden></div></div>
  <nav class="pbs-bottomnav" aria-label="Primary">${NAV.map(bottomItem).join('')}</nav>
</div>
`.trim()

// Runs before the bundle. Shows the shell only for a signed-in launch, fills it
// from the persistent cache, and marks the active route.
export const BOOT_SHELL_SCRIPT = `
(function () {
  // Everything here is cosmetic and runs before the app. Any unexpected stored
  // shape must leave the launch untouched, so the whole body is guarded.
  try { paint() } catch (e) {}

  function paint() {
  var el = document.getElementById(${JSON.stringify(BOOT_SHELL_ID)});
  if (!el) return;
  var store;
  try { store = window.localStorage } catch (e) { return }
  if (!store) return;

  var read = function (test) {
    try {
      for (var i = 0; i < store.length; i++) {
        var key = store.key(i);
        if (key && test(key)) return { key: key, raw: store.getItem(key) };
      }
    } catch (e) {}
    return null;
  };

  // Auth routes render their own screen, never the app chrome.
  var path = location.pathname;
  if (path.indexOf('/sign-in') === 0 || path.indexOf('/sign-up') === 0) return;

  // Resolve the same project as the auth client; other projects cannot paint identity.
  var projectUrl = ${JSON.stringify(process.env.EXPO_PUBLIC_SUPABASE_URL ?? 'https://ceeytbfmwsnzalxlkalc.supabase.co')};
  ${process.env.NODE_ENV === 'production' ? '' : `
  projectUrl = new URLSearchParams(location.search).get('pancake_supabase_url') || store.getItem('PANCAKE_SUPABASE_URL') || projectUrl;
  `}
  var authKey = 'sb-' + new URL(projectUrl).hostname.split('.')[0] + '-auth-token';
  // The shared marker wins ties, as it does in the auth storage layer.
  var logout = null;
  var stores = [store, window.sessionStorage];
  for (var s = 0; s < stores.length; s++) {
    var rawMarker = stores[s] && stores[s].getItem(authKey + '-local-logout');
    if (!rawMarker) continue;
    var marker = JSON.parse(rawMarker);
    if (!marker || typeof marker.id !== 'string' || typeof marker.signedOut !== 'boolean'
        || !Number.isSafeInteger(marker.generation) || marker.generation < 0) return;
    if (!logout || marker.generation > logout.generation) logout = marker;
  }
  if (logout && logout.signedOut) return;
  var session = JSON.parse(store.getItem(authKey) || 'null');
  var checked = (${inspectSession.toString()})(session, projectUrl);
  if (checked.status !== 'valid' && checked.status !== 'expired') return;
  var userId = session.user.id;

  // Memberships match the app's thirty-day cache. The per-user choice is durable.
  var MAX_IDENTITY_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  var envelope = function (hit, maxAge) {
    if (!hit) return null;
    try {
      var parsed = JSON.parse(hit.raw);
      if (!parsed || parsed.version !== 1) return null;
      if (!(typeof parsed.savedAt === 'number') || !isFinite(parsed.savedAt) || Date.now() - parsed.savedAt > maxAge) return null;
      return parsed.value;
    } catch (e) { return null }
  };
  var memberships = envelope(read(function (k) { return k === 'pancake:league-memberships:v1:' + userId }), MAX_IDENTITY_AGE_MS) || [];
  var selectedId = envelope(read(function (k) { return k === 'pancake:selected-league:v1:' + userId }), Infinity);
  if (typeof selectedId !== 'string') selectedId = null;
  // A stale list cannot replace a saved choice. React validates server results.
  var current = null;
  for (var i = 0; i < memberships.length; i++) {
    var membership = memberships[i];
    if (!membership || typeof membership !== 'object') continue;
    if (!selectedId && !current) current = membership;
    if (membership.id === selectedId) { current = membership; break }
  }

  if (current && memberships.length === 1) el.setAttribute('data-single-league', '1');
  if (current && memberships.length > 1) el.setAttribute('data-multiple-leagues', '1');
  if (${JSON.stringify(SHELL_BACK_HEADER_ROUTES)}.some(function (route) {
    return route.slice(-1) === '/' ? path.indexOf(route) === 0 : path === route || path.indexOf(route + '/') === 0;
  })) el.setAttribute('data-back-header', '1');

  var setText = function (name, value) {
    var nodes = el.querySelectorAll('[data-pbs="' + name + '"]');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = value;
  };
  // Mirrors getInitials in lib/format.ts, so the chip does not change on mount.
  var initials = function (name) {
    var safe = (name || '').trim();
    var words = safe.split(/\\s+/).filter(function (w) { return /[a-zA-Z0-9]/.test(w) });
    var letters = words.filter(function (w) { return /^[a-zA-Z]/.test(w) });
    var pick = letters.length ? letters : words;
    if (pick.length >= 2) return (pick[0][0] + pick[pick.length - 1][0]).toUpperCase();
    if (pick.length === 1) return pick[0].replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase();
    return (safe.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2) || '?').toUpperCase();
  };
  var leagueName = null;
  var teamName = null;
  if (current) {
    leagueName = (current.leagues && current.leagues.name) || 'Pancake League';
    teamName = current.team_name || 'Team';
    setText('league', leagueName);
    setText('league-compact', leagueName);
    setText('team', teamName);
    setText('profile', teamName);
    setText('initials', initials(teamName));
    if (current.role === 'commissioner' || current.role === 'co_commissioner') {
      var commissioner = el.querySelector('[data-pbs="commissioner"]');
      if (commissioner) commissioner.removeAttribute('hidden');
    }
  }

  // Mark the active route the same way WebTabShell's isRouteActive does.
  var active = function (href) {
    var children = ${JSON.stringify(SHELL_SECTION_CHILDREN)}[href] || [];
    for (var i = 0; i < children.length; i++) {
      if (path.indexOf(children[i]) === 0) return true;
    }
    if (href === '/') {
      return path === '/' || path === '' || path === '/index' ||
        path === '/(tabs)' || path === '/(tabs)/index';
    }
    return path.indexOf(href) === 0;
  };
  var links = el.querySelectorAll('[data-href]');
  for (var j = 0; j < links.length; j++) {
    if (active(links[j].getAttribute('data-href'))) links[j].setAttribute('aria-current', 'page');
  }

  el.setAttribute('data-visible', '1');
  el.setAttribute(${JSON.stringify(BOOT_SHELL_READY_ATTR)}, '1');
  document.documentElement.setAttribute('data-pancake-boot', 'shell');
  try { performance.mark(${JSON.stringify(BOOT_SHELL_MARK)}) } catch (e) {}
  // What the shell actually painted, kept after the element is removed so the
  // launch gate can assert on it without racing the handoff.
  window.__PANCAKE_BOOT__ = {
    league: leagueName,
    team: teamName,
    initials: teamName ? initials(teamName) : null,
    active: (function () { var a = el.querySelector('[aria-current="page"]'); return a ? a.getAttribute('data-href') : null })(),
  };
  }
})();
`.trim()
