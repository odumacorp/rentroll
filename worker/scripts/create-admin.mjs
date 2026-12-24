#!/usr/bin/env node
// One-time command that creates the first super admin from environment variables. No default or hardcoded login.
//
//   ADMIN_EMAIL=you@example.com ADMIN_NAME="Your Name" ADMIN_PASSWORD='long passphrase' node scripts/create-admin.mjs --local
//   ... --remote   (needs CONFIRM_REMOTE=yes; run it yourself, never from CI logs)
//   ... --remote --db rentroll-control-staging --env staging   (staging copy; default database is rentroll-control)
//   ... --print-sql  (prints the SQL instead of running it)
//
// It refuses to run if a super admin already exists. Two-step login is set up the first time that admin signs in.
import { webcrypto as crypto } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { ADMIN_EMAIL: email, ADMIN_NAME: name, ADMIN_PASSWORD: password } = process.env
const mode = process.argv.includes('--remote') ? 'remote' : process.argv.includes('--print-sql') ? 'print' : 'local'
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined }
const dbName = arg('--db') ?? 'rentroll-control', envName = arg('--env')
const fail = (m) => { console.error('Error: ' + m); process.exit(1) }
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('Set ADMIN_EMAIL to a valid email address.')
if (!name) fail('Set ADMIN_NAME.')
if (!password || password.length < 12) fail('Set ADMIN_PASSWORD to a passphrase of at least 12 characters.')
if (mode === 'remote' && process.env.CONFIRM_REMOTE !== 'yes') fail('Creating an admin on the live database needs CONFIRM_REMOTE=yes.')

const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const salt = crypto.getRandomValues(new Uint8Array(16))
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
const hash = hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256))
const stored = `pbkdf2$100000$${hex(salt)}$${hash}`
const id = hex(crypto.getRandomValues(new Uint8Array(12)))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
const sql = `
INSERT INTO users (id, email, name, password_hash, email_verified_at) SELECT ${q(id)}, ${q(email.toLowerCase())}, ${q(name)}, ${q(stored)}, strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE NOT EXISTS (SELECT 1 FROM admin_users WHERE role = 'super_admin') AND NOT EXISTS (SELECT 1 FROM users WHERE email = ${q(email.toLowerCase())});
INSERT INTO admin_users (user_id, role) SELECT ${q(id)}, 'super_admin' WHERE EXISTS (SELECT 1 FROM users WHERE id = ${q(id)});
INSERT INTO audit_log (actor_role, action, detail) SELECT 'system', 'admin.bootstrap', ${q(JSON.stringify({ email: email.toLowerCase() }))} WHERE EXISTS (SELECT 1 FROM users WHERE id = ${q(id)});
`
if (mode === 'print') { console.log(sql); process.exit(0) }
const dir = mkdtempSync(join(tmpdir(), 'rr-admin-'))
const file = join(dir, 'create-admin.sql')
writeFileSync(file, sql, { mode: 0o600 })
try {
  execFileSync('npx', ['wrangler', 'd1', 'execute', dbName, ...(envName ? ['--env', envName] : []), mode === 'remote' ? '--remote' : '--local', '--file', file], { stdio: 'inherit' })
  console.log('\nDone, unless a super admin already existed (then nothing was changed). Sign in at /admin; you will be asked to set up an authenticator app.')
} finally { rmSync(dir, { recursive: true, force: true }) }
