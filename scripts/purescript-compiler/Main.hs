-- Browser entry point for the BSD-licensed PureScript compiler.
-- See upstream app/Command/Compile.hs and the accompanying NOTICE.
module Main (main) where

import Prelude
import Control.Monad (when)
import Data.List (isPrefixOf)
import Data.Map.Strict qualified as Map
import Data.Set qualified as Set
import Language.PureScript qualified as P
import Language.PureScript.CST qualified as CST
import System.Environment (getArgs)
import System.Exit (exitFailure)
import System.IO (hPutStrLn, stderr)
import System.IO.UTF8 (readUTF8FilesT)

main :: IO ()
main = do
  files <- getArgs >>= readUTF8FilesT
  let options = P.Options False True (Set.singleton P.JS)
      diagnostics = P.defaultPPEOptions { P.ppeCodeColor = Nothing, P.ppeFileContents = files }
  (result, warnings) <- P.runMake options $ do
    parsed <- CST.parseModulesFromFiles id files
    -- Use the actual module names, since file names need not match them.
    let name = P.getModuleName . CST.resPartial . snd
        definesJudge m = fst m /= "builtin/Judge.purs" && P.runModuleName (name m) == "Judge"
        modules = if any definesJudge parsed
                   then filter ((/= "builtin/Judge.purs") . fst) parsed
                   else parsed
        paths = Map.fromList [(name m, Right (fst m)) | m <- modules]
    ffi <- P.inferForeignModules paths
    -- Only the producer can supply the lib/ tree. A clean production run
    -- builds these files once. Every workspace module uses current input.
    let policy mn = case Map.lookup mn paths of
          Just (Right filename) | "lib/" `isPrefixOf` filename -> P.RebuildNever
          _ -> P.RebuildAlways
        actions = (P.buildMakeActions "output" paths ffi False)
          { P.progress = const (pure ())
          , P.getInputTimestampsAndHashes = pure . Left . policy
          , P.readCacheDb = pure mempty
          , P.writeCacheDb = const (pure ())
          }
    P.make actions (map snd modules)
  when (P.nonEmpty warnings) (putStrLn (P.prettyPrintMultipleWarnings diagnostics warnings))
  case result of
    Left errors -> hPutStrLn stderr (P.prettyPrintMultipleErrors diagnostics errors) >> exitFailure
    Right _ -> pure ()
