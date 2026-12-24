import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

const shim = (n: string) => path.resolve(__dirname, 'src/demo/shims', n)

// `vite build --mode demo` bundles the real server inside the page (GitHub Pages friendly).
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo'
  return {
    base: process.env.DEMO_BASE ?? '/',
    plugins: [react()],
    server: { port: 5173, proxy: { '/api': process.env.API_PROXY ?? 'http://localhost:4000', '/uploads': process.env.API_PROXY ?? 'http://localhost:4000' } },
    resolve: {
      alias: demo ? [
        { find: 'demo-boot', replacement: path.resolve(__dirname, 'src/demo/boot.ts') },
        { find: /^express$/, replacement: shim('express.ts') },
        { find: /^better-sqlite3$/, replacement: shim('better-sqlite3.ts') },
        { find: /^node:fs$/, replacement: shim('fs.ts') },
        { find: /^node:path$/, replacement: shim('path.ts') },
        { find: /^node:url$/, replacement: shim('url.ts') },
        { find: /^node:crypto$/, replacement: shim('crypto.ts') },
        { find: /^jsonwebtoken$/, replacement: shim('jsonwebtoken.ts') },
        { find: /^multer$/, replacement: shim('multer.ts') },
        { find: /^nodemailer$/, replacement: shim('nodemailer.ts') },
        { find: /^pdfkit$/, replacement: path.resolve(__dirname, '../node_modules/pdfkit/js/pdfkit.standalone.js') },
      ] : [{ find: 'demo-boot', replacement: path.resolve(__dirname, 'src/demo/empty.ts') }],
    },
    build: { chunkSizeWarningLimit: 2500, target: 'esnext' },
  }
})
