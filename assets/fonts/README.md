# Web font assets

Outfit retains the complete 500, 600, and 700 faces from `@expo-google-fonts/outfit` 0.4.3. WOFF2 changes the encoding, not outlines or character coverage. The original font license is included.

`web/fonts.css` declares these faces. `components/ui/MaterialIcons.tsx` renders icon glyphs from the shipped subset map, and `MaterialIcons.full-glyphs.json` is the complete upstream map from `@expo/vector-icons` 15.1.1 that defines valid icon names.

The Vite build scans source before bundling and fails when a referenced icon is missing from the shipped subset.

Material Icons is Copyright 2018 Google, Inc. under the included Apache 2.0 license. MaterialIcons retains the names in `assets/fonts/MaterialIcons.glyphs.json`. The generator reads MaterialIcons elements and typed icon props, defaults, and lookup tables in app, components, constants, hooks, lib, and contexts. It ignores unrelated cache keys and style values. Current icon choices use literal names, typed unions, and literal lookup tables. The build rejects a referenced name when its codepoint differs from the shipped map. Add new icon choices as literals; do not construct icon names from user input or strings.

Regenerate after changing icon names or upstream fonts:

```sh
python3 -m venv .venv
.venv/bin/pip install 'fonttools[woff]==4.60.1'
.venv/bin/python assets/fonts/generate.py
```

The generator downloads the pinned upstream packages with `npm pack`; it does not install them. Commit the resulting font files and glyph map. Compare glyph outlines and Outfit character maps with their upstream fonts. Run the font and boot contract tests after regeneration.
