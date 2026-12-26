import { fileURLToPath, URL } from 'node:url'

import { mergeConfig } from 'vite'
import clientConfig from './client/vite.config.js'

export default mergeConfig(clientConfig, {
  root: fileURLToPath(new URL('./client', import.meta.url)),
})
