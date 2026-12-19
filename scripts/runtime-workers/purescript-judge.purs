module Judge (readLine, readAll, readInt) where

import Effect (Effect)

foreign import readLine :: Effect String
foreign import readAll :: Effect String
foreign import readInt :: Effect Int
