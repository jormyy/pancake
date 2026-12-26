# React Native to React DOM migration

The app builds with Vite and React Router (phase 1). Components still render through react-native-web while they move to DOM elements and CSS Modules.

| Phase | Scope |
| --- | --- |
| 1 | Vite, React Router, Expo removal (done) |
| 2 | Shared `components/ui` pieces become DOM + CSS Modules; DOM test setup |
| 3 | Screens and feature components convert by feature area, with their tests |
| 4 | Remove react-native-web, react-native and safe-area-context |

## Converting a component

- Render DOM elements (`div`, `button`, `input`, `ul`) instead of `View`, `Text`, `Pressable` and `ScrollView`.
- Put styles in a co-located `Name.module.css` and join class names with `cx` from `lib/cx.ts`.
- react-native-web's `View` defaults to `display: flex; flex-direction: column`. Set the layout you need explicitly, or nested layouts shift.
- Use `var(--pancake-*)` for every color, spacing, type, radius and control size. `themeVariablesCss()` and `scaleVariables()` in `constants/tokens.ts` define them, and the boot shell emits them before first paint. `npm run check:design-system` rejects raw colors, literal px/rem/em scale values, a literal 44px touch size and gradients in `.module.css` files under `app/` and `components/`.
- Dialogs and sheets render through `ModalLayer` (`components/ui/ModalLayer.tsx`), which replaces react-native-web's Modal: a body portal, Escape to close, a focus trap, and focus returned to the opener.
- Media queries cannot read custom properties; use the `breakpoints` values from `constants/tokens.ts` as literals.
- Keep a shared component's public props while its callers still use React Native. Replace a `style` prop with `className` only when no caller passes `style`; typecheck shows any that do.
- Long lists use `VirtualList` (`components/ui/VirtualList.tsx`), which replaced FlashList: it renders every row with `content-visibility: auto`, keeps FlashList's scroll, layout and end-reached callbacks, and lays out `numColumns` grids.
- State that must survive leaving a screen belongs in `useRememberedState` (`lib/view-memory.ts`), and scroll position in `useScrollRestoration` (`lib/scroll-restoration.ts`), because only the active route is mounted.

- Compose `view`, `text` or `button` from `components/ui/base.module.css`. Their rules have zero specificity (`:where`), so a component's own declarations always win, whatever order the bundler loads chunks in. They reproduce react-native-web's View and Text defaults (flex column, no shrink, system font, `pre-wrap`), so a converted component keeps its measurements next to unconverted neighbors.

## Phase 3: components with React Native callers

- Convert leaf components first, then feature areas. A converted component that still has React Native callers passing `style` accepts it through `domStyle` (`lib/dom-style.ts`), which flattens the style and expands `paddingHorizontal`-style shorthands; it throws on shadows and transforms. Drop that prop once every caller is DOM; phase 4 deletes `domStyle`.
- A label nested inside a React Native `Text` should be a bare `span` that sets only what differs (color, weight), so it inherits the label's font the way a nested `Text` did.
- For a `textStyles` token, compose its class from `components/ui/text.module.css` (`composes: meta from '../ui/text.module.css';`). Those rules have specificity (0,0,1), so they override the base Text defaults and lose to the composing class whatever order production chunks load in. The parity gallery runs in development, where CSS order differs, so check pages that compose shared classes with screen parity on a release build.
- A state that changes a property its base class sets (a selected chip's color, the signed-in manager's text) is a variant in the same module that composes the base, such as `.cellMe { composes: cell; color: ...; }`. Two classes from different modules that set the same property win by load order, which differs between development and production.
- react-native-web dropped any color it could not parse, including `alpha()` of a theme color (a `color-mix()`), so some tints never showed in production; the DOM version renders them. Position chips, roster slot tags and matchup slot chips keep their tint now that it shows.
- Token groups that CSS needs become `--pancake-*` variables in `scaleVariables()`, for example `--pancake-badge-count-min-width`.
- react-test-renderer tests that walk a mixed tree use `tests/helpers/host-tree.ts`: `findByTestId` matches `testID` and `data-testid`, `labelOf` reads `accessibilityLabel` or `aria-label`, and `textHosts` returns `Text` and `span` hosts. Class names in tests include composed base classes (`separator view`), so match them with `toContain`.

## Checking visual parity

Write a cases file in `tools/parity/cases/` and run `node tools/parity/run.mjs tools/parity/cases/Name.tsx`. It renders every case with the base version (`--base`, default `origin/main`) and the working-tree version side by side in Chromium with the real tokens and fonts, loads every font face and remote image first, and fails when more than 0.02% of the pixels differ (`--tolerance` changes the share). The color threshold is strict enough to catch a faint background tint. Screenshots and diffs go to a temporary directory it prints.

## Testing a DOM component

Add `// @vitest-environment happy-dom` at the top of a `.test.tsx` file and use `@testing-library/react` (add `@testing-library/user-event` with the first test that types or clicks). CSS Module class names are unscoped in tests, so `styles.card` renders as `card`. Existing react-test-renderer tests keep the default Node environment until their components convert.
