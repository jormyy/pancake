import json
import subprocess
import tarfile
import tempfile
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[2]
fonts = root / 'assets/fonts'
fonts.mkdir(parents=True, exist_ok=True)
# Upstream font sources, fetched as pinned npm tarballs so the app does not depend on Expo.
UPSTREAM = {'icons': '@expo/vector-icons@15.1.1', 'outfit': '@expo-google-fonts/outfit@0.4.3'}
download = Path(tempfile.mkdtemp())
def unpack(key):
    tarball = subprocess.check_output(['npm', 'pack', UPSTREAM[key], '--silent'], cwd=download, text=True).strip().splitlines()[-1]
    with tarfile.open(download / tarball) as archive:
        archive.extractall(download / key, filter='data')
    return download / key / 'package'
vendor = unpack('icons') / 'build/vendor/react-native-vector-icons'
outfit = unpack('outfit')
if json.loads((vendor / 'glyphmaps/MaterialIcons.json').read_text()) != json.loads((fonts / 'MaterialIcons.full-glyphs.json').read_text()):
    raise SystemExit('Upstream MaterialIcons glyph map changed; update assets/fonts/MaterialIcons.full-glyphs.json first.')
selected = json.loads(subprocess.check_output(['node', str(fonts / 'collect-icons.js')], cwd=root))
(fonts / 'MaterialIcons.glyphs.json').write_text(json.dumps(selected, indent=2) + '\n')
font = TTFont(vendor / 'Fonts/MaterialIcons.ttf', recalcTimestamp=False)
options = subset.Options()
options.flavor = 'woff2'
subsetter = subset.Subsetter(options=options)
subsetter.populate(unicodes=selected.values())
subsetter.subset(font)
font.flavor = 'woff2'
font.save(fonts / 'MaterialIcons.woff2')
for family in ['500Medium', '600SemiBold', '700Bold']:
    name = 'Outfit_' + family
    source = outfit / family / (name + '.ttf')
    font = TTFont(source, recalcTimestamp=False)
    font.flavor = 'woff2'
    font.save(fonts / (name + '.woff2'))
print(json.dumps({'glyphs': len(selected), 'files': {file.name: file.stat().st_size for file in fonts.iterdir()}}, indent=2))
