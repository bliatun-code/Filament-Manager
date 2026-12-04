import { mergeConfig } from 'vite'
import baseConfig from './vite.config.ts'

// Keep the running app's React modules stable while browser tests optimize their own dependencies.
export default mergeConfig(baseConfig, { cacheDir: 'node_modules/.vite-desktop' })
