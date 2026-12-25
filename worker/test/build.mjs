import { build } from 'esbuild'
const shims = '../client/src/demo/shims/'
await build({
  entryPoints: ['test/api.test.ts', 'test/admin.test.ts', 'test/mpesa.test.ts', 'test/signin.test.ts'], outdir: '.test-build', entryNames: "[name]",  outExtension: { '.js': '.mjs' }, bundle: true, platform: 'node', format: 'esm', logLevel: 'warning',
  external: ['node:*', 'better-sqlite3-real'],
  alias: { pdfkit: '../node_modules/pdfkit/js/pdfkit.standalone.js', 'cloudflare:workers': './test/cf-stub.ts', 'better-sqlite3': './src/shims/do-sqlite.ts', express: shims + 'express.ts', multer: shims + 'multer.ts', jsonwebtoken: shims + 'jsonwebtoken.ts', nodemailer: shims + 'nodemailer.ts', 'node:fs': shims + 'fs.ts', fs: shims + 'fs.ts' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
