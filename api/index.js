// The ONE serverless function behind every /api/* URL of the website.
//
// vercel.json rewrites  /api/<anything>  ->  /api?__path=<anything>  so that every API URL, however many
// segments it has (/api/catalog, /api/admin/login, /api/payments/pesapal/status/<id> ...), reaches this file.
// This handler puts the original URL back and hands the request to the Express app in ../server/server.js.
//
// Running the API as a single function (instead of ~16 tiny ones) keeps one shared database pool per
// instance, runs the one-time schema check once per instance, and stays inside Vercel's function limits.
//
// The backend is loaded on the first request rather than at import time, so a missing or wrong
// environment variable produces a clear JSON 503 here (and a log line in Vercel) instead of an
// opaque "function invocation failed" crash page.
let appPromise

function loadApp() {
  appPromise ??= import('../server/server.js').then((module) => module.default)
  return appPromise
}

/** Turns "/api?__path=admin/login&x=1" back into "/api/admin/login?x=1". A URL that is already the real one is left alone. */
export function restoreOriginalUrl(request) {
  const url = new URL(request.url, 'http://localhost')
  const original = url.searchParams.get('__path')
  if (original === null) return
  url.searchParams.delete('__path')
  const query = url.searchParams.toString()
  request.url = `/api/${original.replace(/^\/+/, '')}${query ? `?${query}` : ''}`
}

export default async function handler(request, response) {
  let app
  try {
    app = await loadApp()
  } catch (error) {
    appPromise = undefined // try again on the next request, e.g. after the variables are fixed and redeployed
    console.error('API failed to start:', error.message)
    response.statusCode = 503
    response.setHeader('Content-Type', 'application/json')
    response.setHeader('Cache-Control', 'no-store')
    response.end(JSON.stringify({ error: 'The shop is temporarily unavailable. Please try again shortly.' }))
    return
  }
  restoreOriginalUrl(request)
  return app(request, response)
}
