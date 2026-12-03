/**
 * 드라이브 문서함 · 좁은 화면 E2E 검사.
 *
 * 로컬 빌드(dist)나 배포 사이트에서 파일 바 → 로그인 → 문서함 목록 → HWP 열기 → 편집 →
 * 드라이브 덮어쓰기 → 다시 열기까지 실제 브라우저로 돌린다. 문서함 서버는
 *  - 기본: tests/mock-gas.mjs (로컬 가짜 서버)
 *  - GAS_URL을 주면: 그 주소(배포한 Apps Script 웹앱)를 그대로 쓴다
 *
 *   node tests/drive-e2e.mjs                       # 로컬 dist + mock
 *   BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/drive-e2e.mjs   # 라이브 + 배포된 GAS
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { startMockDrive } from './mock-gas.mjs'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8793)
const REMOTE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/?$/, '/') : null
const GAS = process.env.GAS_URL || null
const OUT = join(APP, 'artifacts')
const SAMPLE = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const LOGIN_ID = process.env.DRIVE_ID || 'test'
const LOGIN_PW = process.env.DRIVE_PW || 'test1234'
// 실제 배포 사이트에서는 원본 문서를 건드리지 않도록 '새 파일로 저장'을 쓴다
const SAVE_MODE = process.env.DRIVE_SAVE_MODE || (process.env.GAS_URL ? 'new' : 'overwrite')
const SAVE_NAME = process.env.DRIVE_SAVE_NAME || ''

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
      let path = decodeURIComponent(url.pathname)
      if (!path.startsWith(BASE)) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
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

const report = { checks: [], errors: [], screenshots: [], savedName: null }
function check(name, ok, detail) {
  report.checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  await mkdir(OUT, { recursive: true })
  const server = REMOTE ? null : await serve()
  const mock = GAS ? null : await startMockDrive({ port: 8792 })
  const gasUrl = GAS || mock.url
  const pageUrl = REMOTE || `http://127.0.0.1:${PORT}${BASE}`

  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: !process.argv.includes('--headful'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: {
      ...process.env,
      LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}`,
    },
  })

  const consoleErrors = []
  const watch = (page, tag) => {
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`${tag}: ${message.text()}`)
    })
    page.on('pageerror', (error) => consoleErrors.push(`${tag} pageerror: ${error.message}`))
  }

  const newContext = async (viewport, extra = {}) => {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 2,
      acceptDownloads: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      ...extra,
    })
    await context.addInitScript(
      ([endpoint]) => {
        try {
          localStorage.setItem('hwp-web:drive:endpoint', endpoint)
        } catch {
          /* ignore */
        }
        // @ts-ignore 파일 선택 창·저장 창은 헤드리스에서 못 쓰므로 폴백 경로로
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
      [gasUrl],
    )
    return context
  }

  const ready = async (page) => {
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await page.waitForFunction(
      () => window.rhwpStudio?.host && window.rhwpStudio?.automation?.isEnabled('file:save') === true,
      { timeout: 120000 },
    )
  }

  const canvasInk = async (page) => {
    // 라이브(느린 회선)에서는 제목이 먼저 바뀌고 캔버스가 조금 뒤에 생긴다
    await page.waitForSelector('#scroll-content canvas', { timeout: 60000 }).catch(() => {})
    return page.evaluate(() => {
      const canvas = document.querySelector('#scroll-content canvas')
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      const { data } = ctx.getImageData(0, 0, Math.min(600, canvas.width), Math.min(600, canvas.height))
      let nonWhite = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) nonWhite += 1
      }
      return nonWhite
    })
  }

  const sheetText = (page) => page.locator('.hwp-sheet').innerText().catch(() => '')
  const closeSheet = async (page) => {
    const close = page.locator('.hwp-sheet__close')
    if (await close.count()) await close.first().click().catch(() => {})
  }

  const login = async (page) => {
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', LOGIN_ID)
    await page.fill('.hwp-sheet input[name="pw"]', LOGIN_PW)
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    try {
      await page.waitForFunction(
        () => !!localStorage.getItem('hwp-web:drive:session'),
        { timeout: 30000 },
      )
    } catch (error) {
      const visible = (await page.locator('.hwp-sheet').innerText().catch(() => '(no sheet)')).replace(/\s+/g, ' ')
      console.log(`로그인 실패 진단 — 시트: ${visible.slice(0, 160)} | 콘솔: ${consoleErrors.slice(-3).join(' / ')}`)
      throw error
    }
    await page.waitForSelector('.hwp-sheet .hwp-file, .hwp-sheet .hwp-empty', { timeout: 30000 })
  }

  try {
    // ───────────────────────── 휴대폰 390×844 ─────────────────────────
    const phoneContext = await newContext({ width: 390, height: 844 }, { hasTouch: true, isMobile: true })
    const phone = await phoneContext.newPage()
    watch(phone, 'phone')
    await phone.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await ready(phone)
    await phone.waitForTimeout(1500)

    const barBox = await phone.locator('#hwp-file-bar').boundingBox()
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    const secondaryHidden = await phone.evaluate(() => {
      const button = document.querySelector('#hwp-file-bar button[data-cmd="file:save-as-hwp"]')
      if (!button) return null
      const style = getComputedStyle(button)
      return style.display === 'none' ? 'hidden' : 'shown'
    })
    const menuVisible = await phone.evaluate(() => {
      const node = document.getElementById('menu-bar')
      return node ? getComputedStyle(node).display !== 'none' : null
    })
    check('휴대폰: 파일 바가 한 줄로 화면 안에 있다', barBox && barBox.width <= 390 && barBox.height <= 56, JSON.stringify(barBox))
    check('휴대폰: 가로 스크롤 없음', overflow <= 0, `overflow=${overflow}`)
    check('휴대폰: 보조 버튼(새 문서·HWP 저장·HWPX 저장)은 ☰ 시트로 접힘', secondaryHidden === 'hidden', String(secondaryHidden))
    check('휴대폰: 편집기 메뉴 막대는 접힌 상태', menuVisible === false, String(menuVisible))
    await phone.screenshot({ path: join(OUT, 'phone-10-empty.png') })
    report.screenshots.push('phone-10-empty.png')

    // ☰ 시트
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    const menuText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check(
      '휴대폰: ☰ 시트에 파일·드라이브·도구 항목',
      ['새 문서', '드라이브에서 열기', '드라이브에 저장', '편집 메뉴·도구'].every((t) => menuText.includes(t)),
      menuText.slice(0, 90),
    )
    await phone.screenshot({ path: join(OUT, 'phone-11-menu.png') })
    report.screenshots.push('phone-11-menu.png')
    await closeSheet(phone)

    // 로그인 → 문서함 목록
    await login(phone)
    const driveText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check('드라이브 로그인 후 문서함 목록이 뜬다', /S&R_HWP_공유문서함/.test(driveText) && /\.hwp|\.hwpx/.test(driveText), driveText.slice(0, 120))
    await phone.screenshot({ path: join(OUT, 'phone-12-drive-list.png') })
    report.screenshots.push('phone-12-drive-list.png')

    // 문서 열기
    const targetRow = phone.locator('.hwp-sheet .hwp-file__open').first()
    const targetName = (await targetRow.locator('.hwp-file__name').innerText()).trim()
    const beforeBytes = GAS
      ? null
      : await (async () => {
          const file = [...mock.files.values()].find((f) => f.name === targetName)
          return file ? file.bytes : null
        })()
    await targetRow.click()
    await phone
      .waitForFunction(
        (name) => document.title.includes(name.replace(/\.(hwp|hwpx)$/i, '')),
        targetName,
        { timeout: 90000 },
      )
      .catch(() => {})
    await phone.waitForTimeout(2500)
    const ink = await canvasInk(phone)
    check('드라이브 문서가 편집기에서 열린다', ink && ink > 200, `픽셀 ${ink}, 제목 ${await phone.title()}`)
    const zoomFit = await phone.evaluate(() => (window.rhwpStudio?.host ? window.rhwpStudio.host.zoom.get() : null))
    check('휴대폰: 열자마자 폭 맞춤 배율', zoomFit !== null && zoomFit > 0.2 && zoomFit < 1.2, `zoom=${zoomFit}`)
    await phone.screenshot({ path: join(OUT, 'phone-13-doc.png') })
    report.screenshots.push('phone-13-doc.png')

    // 편집: 본문을 눌러 글자 입력
    const box = await phone.locator('#scroll-content canvas').first().boundingBox()
    await phone.touchscreen.tap(box.x + box.width * 0.5, box.y + Math.min(box.height * 0.5, 500))
    await phone.waitForTimeout(600)
    const beforeType = await phone.screenshot()
    await phone.keyboard.type('드라이브저장시험')
    await phone.waitForTimeout(1200)
    const dirty = await phone.evaluate(() => window.rhwpStudio?.host?.state().dirty)
    const afterType = await phone.screenshot()
    check('휴대폰: 터치로 본문 편집(입력하면 문서가 바뀐다)', dirty === true && Buffer.compare(beforeType, afterType) !== 0, `dirty=${dirty}`)
    const simpleHiddenWhileEditing = await phone.evaluate(
      () => getComputedStyle(document.getElementById('icon-toolbar')).display === 'none',
    )
    check('휴대폰: 편집 중에도 문서 영역이 넓게 유지(도구 막대 접힘)', simpleHiddenWhileEditing === true)
    await phone.screenshot({ path: join(OUT, 'phone-14-edited.png') })
    report.screenshots.push('phone-14-edited.png')

    // 드라이브에 저장(덮어쓰기)
    await phone.locator('#hwp-file-bar button[data-cmd="file:save"]').count() // 저장 버튼은 로컬 저장
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item', { hasText: '드라이브에 저장' }).click()
    await phone.waitForSelector('.hwp-sheet .hwp-input', { timeout: 20000 })
    const saveSheet = (await sheetText(phone)).replace(/\s+/g, ' ')
    check('드라이브 저장 시트에 덮어쓰기·새 파일 선택지', /덮어쓰기/.test(saveSheet) && /새 파일/.test(saveSheet), saveSheet.slice(0, 100))
    let savedName = targetName
    if (SAVE_MODE === 'new') {
      savedName = SAVE_NAME || `HWP웹앱_E2E_테스트_${Date.now()}.hwp`
      await phone.fill('.hwp-sheet input.hwp-input', savedName)
      await phone.locator('.hwp-sheet button', { hasText: '새 파일로 저장' }).click()
    } else {
      await phone.locator('.hwp-sheet button', { hasText: '덮어쓰기' }).click()
    }
    await phone.waitForSelector('.hwp-sheet', { timeout: 60000 })
    await phone.waitForFunction(
      () => {
        const sheet = document.querySelector('.hwp-sheet')
        return sheet && /저장했습니다/.test(sheet.textContent || '')
      },
      { timeout: 90000 },
    )
    const savedText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check('드라이브 덮어쓰기 저장 완료', /저장했습니다/.test(savedText), savedText.slice(0, 120))
    const dirtyAfterSave = await phone.evaluate(() => window.rhwpStudio?.host?.state().dirty)
    check('저장 후 문서가 저장된 상태로 바뀐다', dirtyAfterSave === false, `dirty=${dirtyAfterSave}`)
    await phone.screenshot({ path: join(OUT, 'phone-15-saved.png') })
    report.screenshots.push('phone-15-saved.png')
    await closeSheet(phone)

    if (!GAS && SAVE_MODE !== 'new') {
      const file = [...mock.files.values()].find((f) => f.name === targetName)
      check(
        '서버 쪽 파일 바이트가 실제로 바뀌었다',
        file && beforeBytes && Buffer.compare(file.bytes, beforeBytes) !== 0,
        `이전 ${beforeBytes ? beforeBytes.length : '?'}B → 지금 ${file ? file.bytes.length : '?'}B, 버전 ${file ? file.versions.length : 0}개`,
      )
    }

    // 드라이브에서 다시 열기
    await phone.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await phone.waitForSelector('.hwp-sheet .hwp-file__open', { timeout: 30000 })
    await phone.locator('.hwp-sheet .hwp-file__open', { hasText: savedName }).first().click()
    await phone.waitForSelector('.hwp-sheet__close', { state: 'detached', timeout: 90000 }).catch(() => {})
    await phone.waitForTimeout(3500)
    const reopenInk = await canvasInk(phone)
    check('저장한 문서를 드라이브에서 다시 열 수 있다', reopenInk && reopenInk > 200, `픽셀 ${reopenInk}`)
    await phone.screenshot({ path: join(OUT, 'phone-16-reopened.png') })
    report.screenshots.push('phone-16-reopened.png')

    // 도구 막대 켜기 → 편집기 메뉴가 보인다
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item', { hasText: '도구 보이기' }).click()
    await phone.waitForTimeout(600)
    const menuShown = await phone.evaluate(
      () => getComputedStyle(document.getElementById('menu-bar')).display !== 'none',
    )
    check('휴대폰: ☰에서 편집 메뉴·도구를 다시 켤 수 있다', menuShown === true)
    await phone.screenshot({ path: join(OUT, 'phone-17-tools.png') })
    report.screenshots.push('phone-17-tools.png')
    await phoneContext.close()

    // ───────────────────────── 태블릿 1112×834 ─────────────────────────
    const tabletContext = await newContext({ width: 1112, height: 834 })
    const tablet = await tabletContext.newPage()
    watch(tablet, 'tablet')
    await tablet.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await ready(tablet)
    await tablet.waitForTimeout(1000)
    const tabletBar = (await tablet.locator('#hwp-file-bar').innerText()).replace(/\s+/g, ' ')
    check(
      '태블릿: 파일 바에 모든 버튼이 그대로 보인다',
      ['새 문서', '열기', '드라이브', '저장', 'HWP 저장', 'HWPX 저장'].every((t) => tabletBar.includes(t)),
      tabletBar,
    )
    const tabletMenu = await tablet.evaluate(
      () => getComputedStyle(document.getElementById('menu-bar')).display !== 'none',
    )
    check('태블릿: 편집기 메뉴가 그대로 보인다', tabletMenu === true)
    await tablet.screenshot({ path: join(OUT, 'tablet-10-empty.png') })
    report.screenshots.push('tablet-10-empty.png')

    await login(tablet)
    await tablet.locator('.hwp-sheet .hwp-file__open', { hasText: targetName }).first().click()
    await tablet
      .waitForFunction(
        (name) => document.title.includes(name.replace(/\.(hwp|hwpx)$/i, '')),
        targetName,
        { timeout: 90000 },
      )
      .catch(() => {})
    await tablet.waitForTimeout(2500)
    const tabletInk = await canvasInk(tablet)
    check('태블릿: 드라이브 문서 열기', tabletInk && tabletInk > 200, `픽셀 ${tabletInk}`)
    await tablet.screenshot({ path: join(OUT, 'tablet-11-doc.png') })
    report.screenshots.push('tablet-11-doc.png')

    // 링크 복사 (공유)
    await tablet.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await tablet.waitForSelector('.hwp-sheet .hwp-file__link', { timeout: 30000 })
    await tablet.locator('.hwp-sheet .hwp-file__link').first().click()
    await tablet
      .waitForFunction(
        () =>
          /링크|drive\.google|file\/d\//.test(
            document.querySelector('#hwp-file-bar .hwp-file-bar__message')?.textContent || '',
          ),
        { timeout: 20000 },
      )
      .catch(() => {})
    const linkMessage = await tablet.locator('#hwp-file-bar .hwp-file-bar__message').innerText()
    check('드라이브 공유 링크를 가져온다', /링크를 복사|drive\.google\.com|file\/d\//.test(linkMessage), linkMessage.slice(0, 90))
    await closeSheet(tablet)
    await tabletContext.close()

    const relevant = consoleErrors.filter(
      (text) => !/favicon|Download the React DevTools|web-font|net::ERR_|Failed to load resource/i.test(text),
    )
    report.savedName = typeof savedName !== 'undefined' ? savedName : null
    report.errors = relevant
    check('콘솔 에러 없음', relevant.length === 0, relevant.slice(0, 4).join(' | '))
  } finally {
    await browser.close()
    server?.close()
    mock?.server.close()
    await writeFile(join(OUT, 'drive-report.json'), JSON.stringify(report.checks, null, 2))
    const failed = report.checks.filter((c) => !c.ok)
    console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

void main()
