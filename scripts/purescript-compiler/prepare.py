"""Prepare the unmodified upstream source archives for a single-shot WASI build."""

import re
import shutil
import subprocess
from pathlib import Path

project = Path("purescript")
cabal = project / "purescript.cabal"
# Keep the actual library. The native CLI, IDE, REPL, publishing, tests and their
# dependencies do not participate in the browser build.
source = cabal.read_text().split("  build-tool-depends:", 1)[0]
source = re.sub(r"^    (cryptonite|memory|monad-logger) .+\n", "", source, flags=re.M)
source = re.sub(r"^    Language\.PureScript\.(Ide|Interactive|Publish)(\..*)?\n", "", source, flags=re.M)
source = source.replace("  other-modules:", """    Language.PureScript.Publish.BoxesHelpers
    Language.PureScript.Publish.Registry.Compat
  other-modules:""")
cabal.write_text(source + """
executable purs-browser
  import: defaults
  hs-source-dirs: browser
  main-is: Main.hs
  build-depends: purescript
  ghc-options: -Wno-unused-packages -optl-Wl,--max-memory=268435456
""")
(project / "browser").mkdir(exist_ok=True)
shutil.copy(Path(__file__).with_name("Main.hs"), project / "browser")
# No persistent build graph is loaded or written. Use exact source bytes as the
# equality key for the unused cache API, avoiding the native cryptonite backend.
cache = project / "src/Language/PureScript/Make/Cache.hs"
text = re.sub(
    r"^import (Control.Category|Control.Monad|Crypto.Hash|Data.ByteArray.Encoding|Data.Text.Encoding) .+\n",
    "", cache.read_text(), flags=re.M)
text = text.replace("import Data.Text (Text)", "import Data.Text (Text)\nimport Data.Text.Encoding (decodeLatin1)")
cache.write_text(text[:text.index("digestToHex ::")] + """type ContentHash = Text

hash :: BS.ByteString -> ContentHash
hash = decodeLatin1

""" + text[text.index("type CacheDb ="):])
parser = project / "src/Language/PureScript/CST/Parser.y"
subprocess.run(["happy", "-agc", str(parser), "-o", str(parser.with_suffix(".hs"))], check=True)
parser.unlink()
Path("cabal.project").write_text("""packages: purescript/purescript.cabal cborg/cborg cheapskate language-javascript
allow-newer: all
shared: True
library-for-ghci: False
optimization: 1
constraints: language-javascript == 0.7.0.0
""")
# The FFI checker depends on the upstream JavaScript grammar. Run its two
# generators on the host rather than cross-compiling build tools to WASI.
js = Path("language-javascript")
manifest = js / "language-javascript.cabal"
data = manifest.read_text()
manifest.write_text(data[:data.index("  if impl(ghc >= 7.10)")] + data[data.index("  hs-source-dirs: src"):])
for name, command in [("Grammar7.y", ["happy", "-agc"]), ("Lexer.x", ["alex", "-g"])]:
    grammar = js / "src/Language/JavaScript/Parser" / name
    subprocess.run([*command, str(grammar), "-o", str(grammar.with_suffix(".hs"))], check=True)
    grammar.unlink()

# mtl 2.3 no longer reexports Control.Monad from Control.Monad.RWS.
cheapskate = Path("cheapskate/Cheapskate/Parse.hs")
cheapskate.write_text(cheapskate.read_text().replace(
    "import Control.Monad.RWS", "import Control.Monad\nimport Control.Monad.RWS"))
