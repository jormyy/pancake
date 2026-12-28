# React Native to React DOM migration

The app builds with Vite and React Router and renders DOM elements styled with CSS Modules. The migration from React Native and react-native-web is complete.

| Phase | Scope |
| --- | --- |
| 1 | Vite, React Router, Expo removal (done) |
| 2 | Shared `components/ui` pieces become DOM + CSS Modules; DOM test setup (done) |
| 3 | Screens and feature components convert by feature area, with their tests (done) |
| 4 | Remove react-native-web, react-native and safe-area-context (done) |

## Writing a component

- Render DOM elements (`div`, `button`, `input`, `ul`). Put styles in a co-located `Name.module.css` and join class names with `cx` from `lib/cx.ts`.
- Components take DOM prop names: `onClick`, `role`, `id`, `data-testid`, and `aria-label`, `aria-description`, `aria-disabled` and the other `aria-*` states. Text fields (`TextField`, `Input`) take `onChange(value)`, `onSubmit` for Enter, `type`, `inputMode`, `enterKeyHint` and `readOnly`. `PageScrollView`, `ScreenStatusScrollView` and `VirtualList` report `onScroll({ offset, viewportHeight, contentHeight })`, `onViewportResize(height)` and `onContentResize(height)`.
- Compose `view`, `text` or `button` from `components/ui/base.module.css`. Their rules have zero specificity (`:where`), so a component's own declarations always win, whatever order the bundler loads chunks in. They keep react-native-web's View and Text defaults (flex column, no shrink, system font, `pre-wrap`), which the app's layouts were drawn against. Set any other layout explicitly.
- Use `var(--pancake-*)` for every color, spacing, type, radius and control size. `themeVariablesCss()` and `scaleVariables()` in `constants/tokens.ts` define them, and the boot shell emits them before first paint. `npm run check:design-system` rejects raw colors, literal px/rem/em scale values, a literal 44px touch size and gradients in `.module.css` files under `app/` and `components/`. Token groups that CSS needs become `--pancake-*` variables in `scaleVariables()`, for example `--pancake-badge-count-min-width`.
- An inline `style` is a React `CSSProperties` object. Tokens are numbers in pixels, so a token line height needs `px` (`` `${typeScale.body.lineHeight}px` ``); a bare number is a multiple of the font size.
- For a `textStyles` token, compose its class from `components/ui/text.module.css` (`composes: meta from '../ui/text.module.css';`). Those rules have specificity (0,0,1), so they override the base Text defaults and lose to the composing class whatever order production chunks load in. The parity gallery runs in development, where CSS order differs, so check pages that compose shared classes with screen parity on a release build.
- A state that changes a property its base class sets (a selected chip's color, the signed-in manager's text) is a variant in the same module that composes the base, such as `.cellMe { composes: cell; color: ...; }`. Two classes from different modules that set the same property win by load order, which differs between development and production.
- A label nested inside another label should be a bare `span` that sets only what differs (color, weight), so it inherits the label's font.
- Dialogs and sheets render through `ModalLayer` (`components/ui/ModalLayer.tsx`): a body portal, Escape to close, a focus trap, and focus returned to the opener. Safe-area insets come from CSS `env(safe-area-inset-*)`.
- Media queries cannot read custom properties; use the `breakpoints` values from `constants/tokens.ts` as literals.
- Long lists use `VirtualList` (`components/ui/VirtualList.tsx`): it renders every row with `content-visibility: auto`, keeps FlashList's scroll, layout and end-reached callbacks, and lays out `numColumns` grids.
- State that must survive leaving a screen belongs in `useRememberedState` (`lib/view-memory.ts`), and scroll position in `useScrollRestoration` (`lib/scroll-restoration.ts`), because only the active route is mounted.
- react-native-web dropped any color it could not parse, including `alpha()` of a theme color (a `color-mix()`), so some tints never showed in production; the DOM version renders them. Position chips, roster slot tags and matchup slot chips keep their tint now that it shows.

## Checking visual parity

Write a cases file in `tools/parity/cases/` and run `node tools/parity/run.mjs tools/parity/cases/Name.tsx`. It renders every case with the base version (`--base`, default `origin/main`) and the working-tree version side by side in Chromium with the real tokens and fonts, loads every font face and remote image first, and fails when more than 0.02% of the pixels differ (`--tolerance` changes the share). The color threshold is strict enough to catch a faint background tint. Screenshots and diffs go to a temporary directory it prints. Cases lay out with `View`, `Text` and `typeStyle` from `tools/parity/layout.tsx`.

## Testing a DOM component

Add `// @vitest-environment happy-dom` at the top of a test file and render with `@testing-library/react`. CSS Module class names are unscoped in tests, so `styles.card` renders as `card`, and class names include composed base classes (`separator view`), so match them with `toContain`.

`tests/helpers/dom-tree.ts` holds the shared DOM queries: `findByTestId`, `labelOf` (`aria-label`), `textHosts` (`span` elements), `linesOf`, `a11yState`, `inlineStyle`, and `press`, which clicks and lets the click handler's awaited work finish. Accessibility attributes are strings in the DOM (`'true'`), so compare them as strings.

To stand in for a component, use `mockHost('Name')` from `tests/helpers/mock-host.ts`: it renders a `mock-host` element (a `button` for buttons) that forwards accessibility, test and click attributes, and exposes the props it received as `.props`. To read the props of a real component while it still renders, wrap it with `spyComponent` from `tests/helpers/component-spy.ts` in a `vi.mock` factory, then read `instancesOf('Name')`.
