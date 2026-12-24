// Local development server: the real Worker code on Node, with D1 and Durable Objects emulated over SQLite files.
// Needed because Cloudflare's runtime (workerd) does not run on older macOS. Never deployed.
import { serve } from '@hono/node-server'
import app from '../src/index'
import { makeEnv } from '../test/harness'
import { hashPassword, randomHex } from '../src/crypto'

const dir = process.env.DEV_DATA_DIR ?? '.dev-data'
const env = makeEnv(dir)
const email = process.env.DEV_ADMIN_EMAIL, pw = process.env.DEV_ADMIN_PASSWORD
if (email && pw) {
  const have = await env.CONTROL.prepare('SELECT 1 FROM users WHERE email = ?').bind(email.toLowerCase()).first()
  if (!have) {
    const id = randomHex(12)
    await env.CONTROL.batch([
      env.CONTROL.prepare('INSERT INTO users (id, email, name, password_hash, email_verified_at) VALUES (?,?,?,?,?)').bind(id, email.toLowerCase(), 'Dev Admin', await hashPassword(pw), new Date().toISOString()),
      env.CONTROL.prepare("INSERT INTO admin_users (user_id, role) VALUES (?, 'super_admin')").bind(id),
    ])
    console.log(`Dev admin created: ${email}`)
  }
}
if (process.env.DEV_SEED === '1') {
  const { seedDemo } = await import('./seed')
  console.log((await seedDemo(env)) ? 'Sample landlords created (made-up data, local only). Sign in as sample1@example.test / sample-password-1' : 'Sample data is already there.')
}
const port = Number(process.env.PORT ?? 4001)
serve({ fetch: (req) => app.fetch(req, env), port }, () => console.log(`RentRoll Worker (local, Node) on http://localhost:${port}  data: ${dir}`))
