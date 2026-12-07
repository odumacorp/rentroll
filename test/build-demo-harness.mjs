import { build } from 'esbuild'
import path from 'node:path'
const root = path.resolve(import.meta.dirname, '..')
const shim = (n) => path.join(root, 'client/src/demo/shims', n)
await build({
  entryPoints: [path.join(root, 'test/harness-demo.src.ts')], outfile: path.join(root, 'test/.harness-demo.mjs'), bundle: true, format: 'esm', platform: 'node', target: 'node20', logLevel: 'error',
  external: ['sql.js', 'zod', 'bcryptjs'],
  alias: { express: shim('express.ts'), 'better-sqlite3': shim('better-sqlite3.ts'), 'node:fs': shim('fs.ts'), 'node:path': shim('path.ts'), 'node:url': shim('url.ts'), 'node:crypto': shim('crypto.ts'), jsonwebtoken: shim('jsonwebtoken.ts'), multer: shim('multer.ts'), nodemailer: shim('nodemailer.ts'), pdfkit: path.join(root, 'node_modules/pdfkit/js/pdfkit.standalone.js') },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
})
