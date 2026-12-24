import { build } from 'esbuild'
const shims = '../client/src/demo/shims/'
await build({
  entryPoints: ['dev/server.ts'], outfile: '.dev-build/server.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'warning', external: ['node:*'],
  alias: { 'cloudflare:workers': './test/cf-stub.ts', 'better-sqlite3': './src/shims/do-sqlite.ts', express: shims + 'express.ts', multer: shims + 'multer.ts', jsonwebtoken: shims + 'jsonwebtoken.ts', nodemailer: shims + 'nodemailer.ts', 'node:fs': shims + 'fs.ts', fs: shims + 'fs.ts' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
await import(new URL('../.dev-build/server.mjs', import.meta.url).href)
