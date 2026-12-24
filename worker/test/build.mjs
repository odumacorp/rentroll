import { build } from 'esbuild'
const shims = '../client/src/demo/shims/'
await build({
  entryPoints: ['test/api.test.ts'], outfile: '.test-build/api.test.mjs', bundle: true, platform: 'node', format: 'esm', logLevel: 'warning',
  external: ['node:*', 'better-sqlite3-real'],
  alias: { 'cloudflare:workers': './test/cf-stub.ts', 'better-sqlite3': './src/shims/do-sqlite.ts', express: shims + 'express.ts', multer: shims + 'multer.ts', jsonwebtoken: shims + 'jsonwebtoken.ts', nodemailer: shims + 'nodemailer.ts', 'node:fs': shims + 'fs.ts', fs: shims + 'fs.ts' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
