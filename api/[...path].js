// The ONE serverless function behind every /api/* URL of the website (Vercel "catch-all" route).
//
//   /api/catalog, /api/orders, /api/admin/login, /api/payments/pesapal/ipn, /api/images/<id> ...
//
// All of them are handled by the Express app in ../server/server.js. Running the API as a single
// function (instead of ~16 tiny ones) keeps one shared database pool per instance, runs the one-time
// schema check once per instance, and stays well inside Vercel's per-deployment function limit.
//
// The backend is loaded on the first request rather than at import time, so a missing or wrong
// environment variable produces a clear JSON 503 here (and a log line in Vercel) instead of an
// opaque "function invocation failed" crash page.
let appPromise

function loadApp() {
  appPromise ??= import('../server/server.js').then((module) => module.default)
  return appPromise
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
  return app(request, response)
}
