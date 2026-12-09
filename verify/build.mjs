import { fileURLToPath, URL } from 'node:url'
import { build } from '../frontend/node_modules/esbuild/lib/main.js'

const frontendSrc = fileURLToPath(new URL('../frontend/src', import.meta.url))

await build({
  entryPoints: [fileURLToPath(new URL('./observe.test.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: fileURLToPath(new URL('./observe.test.bundle.mjs', import.meta.url)),
  logLevel: 'info',
  alias: { '@': frontendSrc },
})
