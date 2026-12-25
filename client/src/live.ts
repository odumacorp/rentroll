/** Built with VITE_LIVE=1 to talk to the real Cloudflare API (accounts, verification, approval). The public demo build leaves it off. */
export const LIVE = import.meta.env.VITE_LIVE === '1'
export const DEMO_SITE = 'https://odumacorp.github.io/rentroll/'
/** Where real accounts live for now (staging). The public demo sends people who press Sign up here. */
export const LIVE_APP = 'https://rentroll-api-staging.rentroll-6b0.workers.dev/'
/** True only on the public GitHub Pages demo, never on local development or the live app. */
export const ON_DEMO_SITE = !LIVE && typeof location !== 'undefined' && location.hostname.endsWith('.github.io')
