import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { UPLOAD_DIR, db } from './db.js'
import { blockAdmin, requireAuth } from './auth.js'
import { errorHandler } from './http.js'
import { authRouter, ensureAdminAccount } from './routes/auth.js'
import { buildingRouter } from './routes/building.js'
import { peopleRouter } from './routes/people.js'
import { billingRouter, mpesaCallbackRouter } from './routes/billing.js'
import { dashboardRouter } from './routes/dashboard.js'
import { notifyRouter } from './routes/notify.js'
import { adminRouter, trackRouter } from './routes/analytics.js'
import { portfolioRouter } from './routes/portfolio.js'
import { seed } from './seed.js'

const app = express()
app.disable('x-powered-by')
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(',') ?? true }))
app.use(express.json({ limit: '6mb' }))
app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); next() })

// uploaded photos use unguessable file names so <img> tags work without auth headers
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', immutable: true }))

app.use('/api', mpesaCallbackRouter)
app.use('/api/auth', authRouter)
app.use('/api', trackRouter)
app.use('/api', requireAuth, adminRouter)
app.use('/api', requireAuth, blockAdmin, buildingRouter, peopleRouter, billingRouter, dashboardRouter, notifyRouter, portfolioRouter)
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }))

// Production: serve the built client
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')))
}
app.use(errorHandler)

if (!db.prepare('SELECT 1 FROM landlords LIMIT 1').get()) {
  console.log('Empty database – loading demo data…')
  seed()
}

ensureAdminAccount()

const port = Number(process.env.PORT ?? 4000)
app.listen(port, () => console.log(`RentRoll API on http://localhost:${port}`))
