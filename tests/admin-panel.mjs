/**
 * 관리자 패널 검사 — 계정 비활성화/삭제 버튼이 실제로 동작하는가.
 *
 * 라이브 백엔드(test/test2026, admin)를 쓴다. 검증용 임시 계정(tmppanel1)을 UI로 만들었다가
 * 비활성화 → 다시 사용 → 삭제까지 눌러 보고, 끝나면 계정을 지워 둔다(admin·test 유지).
 *
 *   node tests/admin-panel.mjs
 */
import { createServer } from 'node:http'
import { stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8793)
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.hwp': 'application/x-hwp', '.hwpx': 'application/hwp+zip',
}

function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
      let rel = decodeURIComponent(url.pathname).slice(BASE.length)
      if (rel === '' || rel.endsWith('/')) rel += 'index.html'
      const file = join(DIST, rel)
      const info = await stat(file)
      res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'content-length': info.size })
      createReadStream(file).pipe(res)
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const TMP = 'tmppanel1'

async function main() {
  const server = await serve()
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
  })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
    await context.addInitScript(() => {
      delete window.showOpenFilePicker
      delete window.showSaveFilePicker
      const answer = () => {
        for (const overlay of document.querySelectorAll('.modal-overlay')) {
          const web = [...overlay.querySelectorAll('button')].find((b) => (b.textContent || '').includes('대체 글꼴로 보기'))
          if (web && !web.dataset.hwpAuto) {
            web.dataset.hwpAuto = '1'
            web.click()
          }
        }
      }
      const start = () => new MutationObserver(answer).observe(document.documentElement, { childList: true, subtree: true })
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
      else start()
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })

    // 관리자로 로그인(계정 시트)
    await page.locator('#hwp-file-bar .hwp-file-bar__account').click()
    await page.waitForSelector('.hwp-sheet:visible', { timeout: 15000 })
    await page.locator('.hwp-sheet:visible input[name="id"]').fill('admin')
    await page.locator('.hwp-sheet:visible input[name="pw"]').fill('Snrlab2026!')
    await page.locator('.hwp-sheet:visible button', { hasText: '로그인' }).first().click()
    await page.waitForTimeout(4000)
    // 로그인 시트는 닫힌다 — 계정 버튼을 다시 눌러 관리자 화면을 연다
    await page.locator('#hwp-file-bar .hwp-file-bar__account').click()
    await page.waitForSelector('.hwp-sheet:visible .hwp-details', { timeout: 60000 })
    check('관리자 로그인 뒤 계정 관리가 보인다', true)

    await page.locator('.hwp-sheet:visible summary', { hasText: '계정 관리' }).click()
    await page.waitForSelector('.hwp-sheet:visible .hwp-user', { timeout: 30000 })
    const adminRow = page.locator('.hwp-sheet:visible .hwp-user', { hasText: 'admin' }).first()
    check(
      'admin 행에는 비활성화·삭제 버튼이 없다(보호)',
      (await adminRow.locator('button', { hasText: '삭제' }).count()) === 0 &&
        (await adminRow.locator('button', { hasText: '비활성화' }).count()) === 0,
    )
    const testRow = page.locator('.hwp-sheet:visible .hwp-user', { hasText: 'test' }).first()
    check('다른 계정 행에는 비활성화·삭제 버튼이 있다',
      (await testRow.locator('button', { hasText: '비활성화' }).count()) === 1 &&
        (await testRow.locator('button', { hasText: '삭제' }).count()) === 1)

    // 임시 계정을 UI로 만들고 → 비활성화 → 다시 사용 → 삭제
    await page.locator('.hwp-sheet:visible input[placeholder^="새 아이디"]').fill(TMP)
    await page.locator('.hwp-sheet:visible input[placeholder^="이름"]').fill('패널 검증용')
    await page.locator('.hwp-sheet:visible input[placeholder^="비밀번호"]').fill('temp1234')
    await page.locator('.hwp-sheet:visible button', { hasText: '계정 추가' }).click()
    const rowOf = () => page.locator('.hwp-sheet:visible .hwp-user', { hasText: TMP }).first()
    const waitRow = async (needle, timeout = 30000) => {
      const deadline = Date.now() + timeout
      while (Date.now() < deadline) {
        const count = await rowOf().count()
        if (count > 0 && (!needle || (await rowOf().innerText()).includes(needle))) return true
        await page.waitForTimeout(500)
      }
      return false
    }
    check('UI로 임시 계정을 추가한다', await waitRow())

    await rowOf().locator('button', { hasText: '비활성화' }).click()
    await page.waitForTimeout(400)
    const confirm = page.locator('.hwp-modal button, .hwp-sheet:visible button', { hasText: '비활성화' }).last()
    if (await confirm.count()) await confirm.click()
    check('UI로 비활성화하면 상태가 사용 중지로 바뀐다', await waitRow('사용 중지', 30000))

    await rowOf().locator('button', { hasText: '다시 사용' }).click()
    const deadline = Date.now() + 30000
    let reactivated = false
    while (Date.now() < deadline) {
      if ((await rowOf().count()) > 0 && !(await rowOf().innerText()).includes('사용 중지')) {
        reactivated = true
        break
      }
      await page.waitForTimeout(500)
    }
    check('다시 사용으로 되돌린다', reactivated)

    await rowOf().locator('button', { hasText: '삭제' }).click()
    await page.waitForTimeout(400)
    const delConfirm = page.locator('.hwp-modal button, .hwp-sheet:visible button', { hasText: '삭제' }).last()
    if (await delConfirm.count()) await delConfirm.click()
    const gone = Date.now() + 30000
    let removed = false
    while (Date.now() < gone) {
      if ((await page.locator('.hwp-sheet:visible .hwp-user', { hasText: TMP }).count()) === 0) {
        removed = true
        break
      }
      await page.waitForTimeout(500)
    }
    check('UI로 계정을 삭제한다', removed)

    check('페이지 오류 없음', errors.length === 0, errors.slice(0, 2).join(' | '))
  } finally {
    await browser.close()
    server.close()
    const failed = results.filter((item) => !item.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
