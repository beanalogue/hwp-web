/**
 * 「최근 연 문서」 바로가기가 계정별로 갈리는지 — 같은 브라우저에서 아이디만 바꿨을 때
 * 앞 계정이 열었던 문서 이름이 다음 계정 화면에 남지 않아야 한다.
 *
 *   node tests/recent-accounts.mjs        # 로컬 dist + 가짜 문서함(tests/mock-gas.mjs)
 *
 * 계정: test/test1234(연구원) · admin/snrlab-admin(관리자) — tests/mock-gas.mjs
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { startMockDrive } from './mock-gas.mjs'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8795)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
}

function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
      const path = decodeURIComponent(url.pathname)
      if (!path.startsWith(BASE)) throw new Error('outside base')
      let rel = path.slice(BASE.length)
      if (rel === '' || rel.endsWith('/')) rel += 'index.html'
      const file = join(DIST, rel)
      if (!file.startsWith(DIST)) throw new Error('path escape')
      const info = await stat(file)
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'content-length': info.size,
        'cache-control': 'no-store',
      })
      createReadStream(file).pipe(res)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    }
  })
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok) })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  const server = await serve()
  const mock = await startMockDrive({ port: 8794 })
  const pageUrl = `http://127.0.0.1:${PORT}${BASE}`

  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: !process.argv.includes('--headful'),
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    env: {
      ...process.env,
      LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}`,
    },
  })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  })
  await context.addInitScript(
    ([endpoint]) => {
      try {
        localStorage.setItem('hwp-web:drive:endpoint', endpoint)
      } catch {
        /* ignore */
      }
      // @ts-ignore
      delete window.showOpenFilePicker
      // @ts-ignore
      delete window.showSaveFilePicker
      const answer = () => {
        for (const overlay of document.querySelectorAll('.modal-overlay')) {
          const web = [...overlay.querySelectorAll('button')].find((b) =>
            (b.textContent || '').includes('대체 글꼴로 보기'),
          )
          if (web && !web.dataset.hwpAuto) {
            web.dataset.hwpAuto = '1'
            web.click()
          }
        }
      }
      const start = () =>
        new MutationObserver(answer).observe(document.documentElement, { childList: true, subtree: true })
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
      else start()
    },
    [mock.url],
  )

  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  const ready = async () => {
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, {
      timeout: 120000,
    })
  }
  const openDrive = async () => {
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet', { timeout: 30000 })
  }
  const closeSheet = async () => {
    const close = page.locator('.hwp-sheet__close')
    if (await close.count()) await close.first().click().catch(() => {})
    await page.waitForTimeout(300)
  }
  const login = async (id, pw) => {
    await openDrive()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', id)
    await page.fill('.hwp-sheet input[name="pw"]', pw)
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    await page.waitForFunction(
      () => !!sessionStorage.getItem('hwp-web:drive:session') || !!localStorage.getItem('hwp-web:drive:session'),
      { timeout: 30000 },
    )
    await page.waitForSelector('.hwp-sheet .hwp-file, .hwp-sheet .hwp-empty', { timeout: 30000 })
  }
  const logout = async () => {
    await page.locator('#hwp-file-bar .hwp-file-bar__account, #hwp-file-bar button[data-cmd="drive:account"]').first().click()
    await page.waitForSelector('.hwp-sheet', { timeout: 20000 })
    await page.locator('.hwp-sheet button', { hasText: '로그아웃' }).first().click()
    await page.waitForFunction(
      () => !sessionStorage.getItem('hwp-web:drive:session') && !localStorage.getItem('hwp-web:drive:session'),
      { timeout: 20000 },
    )
    await page.waitForTimeout(500)
  }
  const chips = () => page.locator('.hwp-sheet .hwp-recent__chip').allInnerTexts()

  try {
    await page.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await ready()

    // ① test 계정: 공용폴더 문서를 연다 → 최근 목록에 남는다
    await login('test', 'test1234')
    await page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: '공용폴더' }) })
      .first()
      .locator('.hwp-file__open')
      .click()
    await page.waitForFunction(
      () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.hwpx?$/.test(n.textContent || '')),
      { timeout: 30000 },
    )
    await page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: /\.hwpx?$/ }) })
      .first()
      .locator('.hwp-file__open')
      .click()
    await page.waitForTimeout(2500)
    await closeSheet()
    await openDrive()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    const ownChips = await chips()
    check('test 계정: 연 문서가 「최근 연 문서」에 남는다', ownChips.length > 0, ownChips.join(' / '))
    const legacyKey = await page.evaluate(() => localStorage.getItem('hwp-web:drive:recent'))
    check('옛 공통 목록(hwp-web:drive:recent)은 지워진다', legacyKey === null, String(legacyKey))
    const scopedKey = await page.evaluate(() => localStorage.getItem('hwp-web:drive:recent:test'))
    check('최근 목록은 계정 키(hwp-web:drive:recent:test)에 저장된다', !!scopedKey)
    await closeSheet()
    await logout()

    // ② admin 계정으로 바꾼다 → 앞 계정의 문서 이름이 보이면 안 된다
    await login('admin', 'snrlab-admin')
    const adminChips = await chips()
    check('admin 계정: 앞 계정(test)의 최근 문서가 보이지 않는다', adminChips.length === 0, adminChips.join(' / '))
    await page.screenshot({ path: join(APP, 'artifacts', 'recent-accounts-admin.png') })
    await closeSheet()
    await logout()

    // ③ 다시 test 로 로그인하면 자기 목록은 그대로 있다
    await login('test', 'test1234')
    const backChips = await chips()
    check(
      'test 계정으로 돌아오면 자기 최근 목록은 그대로 있다',
      backChips.length === ownChips.length && backChips.every((name, i) => name === ownChips[i]),
      backChips.join(' / '),
    )
    check('콘솔 에러 없음', errors.length === 0, errors.slice(0, 3).join(' / '))
  } finally {
    await browser.close()
    await mock.close?.()
    server.close()
  }

  const failed = checks.filter((c) => !c.ok)
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
  if (failed.length) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
