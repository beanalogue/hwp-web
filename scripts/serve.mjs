/**
 * Serves ./dist at http://127.0.0.1:8791/hwp-web/ — the same path GitHub Pages uses,
 * so the local page behaves exactly like the deployed one.
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'

const DIST = resolve(new URL('../dist', import.meta.url).pathname)
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8791)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
    let path = decodeURIComponent(url.pathname)
    if (path === '/' || path === BASE.slice(0, -1)) {
      res.writeHead(302, { location: BASE })
      res.end()
      return
    }
    if (!path.startsWith(BASE)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`not found — open http://127.0.0.1:${PORT}${BASE}`)
      return
    }
    let rel = path.slice(BASE.length)
    if (rel.endsWith('/') || rel === '') rel += 'index.html'
    const file = join(DIST, rel)
    if (!file.startsWith(DIST)) throw new Error('path escape')
    const info = await stat(file)
    if (info.isDirectory()) throw new Error('directory')
    res.writeHead(200, {
      'content-type': MIME[extname(file)] || 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-store',
    })
    createReadStream(file).pipe(res)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`hwp-web: http://127.0.0.1:${PORT}${BASE}`)
})
