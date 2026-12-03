/**
 * 드라이브 문서함 · 서명/문구 · 폴더 관리 · 좁은 화면 E2E 검사.
 *
 * 로컬 빌드(dist)나 배포 사이트에서 파일 바 → 로그인 → 문서함(개인/공용) → 검색 → HWP 열기 →
 * 편집 → 손서명·자주 쓰는 문구 삽입 → 드라이브 저장 → 다시 열기 → 폴더 만들기/이름 바꾸기/휴지통
 * → PDF로 저장까지 실제 브라우저로 돌린다. 문서함 서버는
 *  - 기본: tests/mock-gas.mjs (로컬 가짜 서버)
 *  - GAS_URL을 주면: 그 주소(배포한 Apps Script 웹앱)를 그대로 쓴다
 *
 *   node tests/drive-e2e.mjs                       # 로컬 dist + mock
 *   BASE_URL=https://beanalogue.github.io/hwp-web/ GAS_URL=... node tests/drive-e2e.mjs   # 라이브
 */
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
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
const RUN_TAG = Date.now()
const SAVE_NAME = process.env.DRIVE_SAVE_NAME || `HWP웹앱_E2E_테스트_${RUN_TAG}.hwp`
const FOLDER_NAME = `E2E폴더_${RUN_TAG}`
const FOLDER_RENAMED = `${FOLDER_NAME}_바뀜`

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

/** HWP 바이트 안에서 문자열 찾기(UTF-16LE 우선, 없으면 UTF-8). HWP 본문은 압축되므로
 *  글자 검사는 HWPX(zip)로 내보내서 한다. */
function hasText(bytes, text) {
  const utf16 = Buffer.from(text, 'utf16le')
  const utf8 = Buffer.from(text, 'utf8')
  return bytes.includes(utf16) || bytes.includes(utf8)
}

/** HWPX(zip) 안의 그림과 글자를 본다. */
function inspectHwpx(bytes, needle) {
  const path = join(OUT, `_inspect_${Date.now()}.hwpx`)
  return (async () => {
    await writeFile(path, bytes)
    const out = execFileSync('python3', [join(APP, 'tests', '_inspect_hwpx.py'), path, needle], {
      encoding: 'utf8',
    })
    return JSON.parse(out)
  })()
}

function hasPng(bytes) {
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return bytes.includes(magic)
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
  const consoleLogs = []
  const watch = (page, tag) => {
    page.on('console', (message) => {
      const text = `${tag}: ${message.text()}`
      consoleLogs.push({ type: message.type(), text })
      if (message.type() === 'error') consoleErrors.push(text)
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

  const login = async (page, { remember } = {}) => {
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', LOGIN_ID)
    await page.fill('.hwp-sheet input[name="pw"]', LOGIN_PW)
    if (remember !== undefined) {
      const box = page.locator('.hwp-sheet input[name="remember"]')
      if (remember !== (await box.isChecked())) await box.click()
    }
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    try {
      await page.waitForFunction(
        () =>
          !!sessionStorage.getItem('hwp-web:drive:session') || !!localStorage.getItem('hwp-web:drive:session'),
        { timeout: 30000 },
      )
    } catch (error) {
      const visible = (await page.locator('.hwp-sheet').innerText().catch(() => '(no sheet)')).replace(/\s+/g, ' ')
      console.log(`로그인 실패 진단 — 시트: ${visible.slice(0, 160)} | 콘솔: ${consoleErrors.slice(-3).join(' / ')}`)
      throw error
    }
    await page.waitForSelector('.hwp-sheet .hwp-file, .hwp-sheet .hwp-empty', { timeout: 30000 })
  }

  /** 문서함 시트에서 이름으로 폴더/파일 줄을 찾는다. */
  const rowByName = (page, name) =>
    page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: name }) }).first()

  const openDriveInSheet = async (page) => {
    if (await page.locator('.hwp-sheet .hwp-drive').count()) return
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet .hwp-drive', { timeout: 30000 })
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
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
      return getComputedStyle(button).display === 'none' ? 'hidden' : 'shown'
    })
    const menuVisible = await phone.evaluate(() => {
      const node = document.getElementById('menu-bar')
      return node ? getComputedStyle(node).display !== 'none' : null
    })
    check('휴대폰: 파일 바가 한 줄로 화면 안에 있다', barBox && barBox.width <= 390 && barBox.height <= 56, JSON.stringify(barBox))
    check('휴대폰: 가로 스크롤 없음', overflow <= 0, `overflow=${overflow}`)
    check('휴대폰: 보조 버튼(새 문서·HWP 저장·HWPX 저장·PDF)은 ☰ 시트로 접힘', secondaryHidden === 'hidden', String(secondaryHidden))
    check('휴대폰: 편집기 메뉴 막대는 접힌 상태', menuVisible === false, String(menuVisible))
    await phone.screenshot({ path: join(OUT, 'phone-10-empty.png') })
    report.screenshots.push('phone-10-empty.png')

    // ☰ 시트
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    const menuText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check(
      '휴대폰: ☰ 시트에 파일·드라이브·서명·문구·PDF 항목',
      ['새 문서', '드라이브에서 열기', '손서명 넣기', '자주 쓰는 문구 넣기', 'PDF로 저장', '드라이브에 저장', '편집 메뉴·도구'].every(
        (t) => menuText.includes(t),
      ),
      menuText.slice(0, 120),
    )
    await phone.screenshot({ path: join(OUT, 'phone-11-menu.png') })
    report.screenshots.push('phone-11-menu.png')
    await closeSheet(phone)

    // 로그인 화면: '로그인 유지' 체크박스
    await phone.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await phone.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    const rememberBox = phone.locator('.hwp-sheet input[name="remember"]')
    check(
      '로그인 화면에 “로그인 유지 (30일)” 체크박스가 있고 기본으로 켜져 있다',
      (await rememberBox.count()) === 1 && (await rememberBox.isChecked()) === true,
    )
    await closeSheet(phone)

    // 로그인 → 문서함(공용/개인)
    await login(phone, { remember: true })
    const savedToLocal = await phone.evaluate(() => !!localStorage.getItem('hwp-web:drive:session'))
    check('로그인 유지 켬 → 토큰이 localStorage(30일)에 남는다', savedToLocal === true)
    const driveText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check(
      '문서함 맨 위에 공용폴더와 내 개인 폴더가 보인다',
      driveText.includes('공용폴더') && driveText.includes(`개인_${LOGIN_ID}`),
      driveText.slice(0, 140),
    )
    if (LOGIN_ID !== 'admin') {
      check('다른 계정의 개인 폴더는 목록에 없다', !driveText.includes('개인_admin'), driveText.slice(0, 140))
    }
    await phone.screenshot({ path: join(OUT, 'phone-12-drive-list.png') })
    report.screenshots.push('phone-12-drive-list.png')

    // 공용폴더로 들어가 파일 확인
    await rowByName(phone, '공용폴더').locator('.hwp-file__open').click()
    await phone.waitForFunction(
      () => {
        const sheet = document.querySelector('.hwp-sheet')
        return sheet && /\.hwp|\.hwpx/.test(sheet.textContent || '')
      },
      { timeout: 30000 },
    )
    const sharedText = (await sheetText(phone)).replace(/\s+/g, ' ')
    check('공용폴더 안에 공유 문서가 보인다', /\.hwp|\.hwpx/.test(sharedText), sharedText.slice(0, 120))

    // 파일명 검색 (현재 폴더 + 문서함 전체)
    await phone.fill('.hwp-sheet .hwp-drive__search', '자문')
    await phone.waitForFunction(
      () => {
        const names = [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].map((n) => n.textContent || '')
        return names.some((name) => name.includes('자문'))
      },
      { timeout: 20000 },
    )
    check('파일명 검색: 이름 일부로 문서를 찾는다', true, '자문')
    await phone.screenshot({ path: join(OUT, 'phone-12b-search.png') })
    report.screenshots.push('phone-12b-search.png')
    // 권한 밖(관리자 개인 폴더) 문서는 검색에도 나오지 않는다
    await phone.fill('.hwp-sheet .hwp-drive__search', '전문가활용비')
    await phone
      .waitForFunction(
        () => !/찾는 중/.test(document.querySelector('.hwp-sheet')?.textContent || ''),
        { timeout: 30000 },
      )
      .catch(() => {})
    await phone.waitForTimeout(800)
    const forbiddenNames = await phone.locator('.hwp-sheet .hwp-file__name').allInnerTexts()
    check(
      '검색에도 다른 계정 개인 폴더 문서는 나오지 않는다',
      !forbiddenNames.some((name) => /전문가활용비|첨부파일 2/.test(name)),
      forbiddenNames.join(' / ') || '(0건)',
    )
    await phone.fill('.hwp-sheet .hwp-drive__search', '')
    await phone.waitForTimeout(800)

    // 문서 열기(폴더가 아니라 HWP 파일 줄)
    const docRow = phone
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: phone.locator('.hwp-file__name', { hasText: /\.hwpx?$/ }) })
      .first()
    const targetRow = docRow.locator('.hwp-file__open')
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

    // 손서명 넣기
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="signature"]').click()
    await phone.waitForSelector('.hwp-sign__canvas', { timeout: 10000 })
    const pad = await phone.locator('.hwp-sign__canvas').boundingBox()
    await phone.mouse.move(pad.x + pad.width * 0.2, pad.y + pad.height * 0.6)
    await phone.mouse.down()
    for (let step = 0; step <= 24; step += 1) {
      const t = step / 24
      await phone.mouse.move(
        pad.x + pad.width * (0.2 + 0.55 * t),
        pad.y + pad.height * (0.6 - Math.sin(t * Math.PI) * 0.35),
      )
    }
    await phone.mouse.up()
    await phone.locator('.hwp-sheet button', { hasText: '이 서명 넣기' }).last().click()
    await phone.waitForFunction(
      () => /서명을 커서 자리에 넣었습니다|넣지 못했습니다/.test(
        document.querySelector('#hwp-file-bar .hwp-file-bar__message')?.textContent || '',
      ),
      { timeout: 20000 },
    )
    const signMessage = await phone.locator('#hwp-file-bar .hwp-file-bar__message').innerText()
    const signSaved = await phone.evaluate(() => !!localStorage.getItem('hwp-web:signature'))
    check('손서명이 커서 자리에 들어간다', /넣었습니다/.test(signMessage), signMessage)
    check('넣은 서명이 이 기기에 저장된다(다음에 원탭)', signSaved === true)
    await phone.screenshot({ path: join(OUT, 'phone-13b-signature.png') })
    report.screenshots.push('phone-13b-signature.png')

    // 저장된 서명 원탭 재사용
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="signature"]').click()
    await phone.waitForSelector('.hwp-sign__saved', { timeout: 10000 })
    const savedPreview = await phone.locator('.hwp-sign__preview').count()
    await phone.locator('.hwp-sign__saved button', { hasText: '이 서명 넣기' }).click()
    await phone.waitForFunction(
      () => /서명을 커서 자리에 넣었습니다|넣지 못했습니다/.test(
        document.querySelector('#hwp-file-bar .hwp-file-bar__message')?.textContent || '',
      ),
      { timeout: 20000 },
    )
    const reuseMessage = await phone.locator('#hwp-file-bar .hwp-file-bar__message').innerText()
    check('저장된 서명을 다시 열어 원탭으로 넣는다', savedPreview === 1 && /넣었습니다/.test(reuseMessage), reuseMessage)
    await closeSheet(phone)

    // 자주 쓰는 문구 넣기
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="phrases"]').click()
    await phone.waitForSelector('.hwp-phrase', { timeout: 10000 })
    await phone.locator('.hwp-phrase').filter({ has: phone.locator('input[value="성명"]') }).locator('button', { hasText: '넣기' }).click()
    await phone.waitForFunction(
      () => /문구를 커서 자리에 넣었습니다|문구를 넣지 못했습니다/.test(
        document.querySelector('#hwp-file-bar .hwp-file-bar__message')?.textContent || '',
      ),
      { timeout: 20000 },
    )
    const phraseMessage = await phone.locator('#hwp-file-bar .hwp-file-bar__message').innerText()
    check('자주 쓰는 문구가 커서 자리에 들어간다', /넣었습니다/.test(phraseMessage), phraseMessage)
    await phone.screenshot({ path: join(OUT, 'phone-13c-phrases.png') })
    report.screenshots.push('phone-13c-phrases.png')

    // 드라이브에 저장(새 파일)
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="drive-save"]').click()
    await phone.waitForSelector('.hwp-sheet .hwp-input', { timeout: 20000 })
    const saveSheet = (await sheetText(phone)).replace(/\s+/g, ' ')
    check('드라이브 저장 시트에 덮어쓰기·새 파일 선택지', /덮어쓰기/.test(saveSheet) && /새 파일/.test(saveSheet), saveSheet.slice(0, 100))
    let savedName = targetName
    if (SAVE_MODE === 'new') {
      savedName = SAVE_NAME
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
    check('드라이브 저장 완료', /저장했습니다/.test(savedText), savedText.slice(0, 120))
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

    // 서버에 저장된 파일이 커졌다(서명 picture + 글자) — 본문은 압축되므로 크기로 본다
    if (mock) {
      const file = [...mock.files.values()].find((f) => f.name === savedName)
      check(
        '저장된 파일이 서명·글자를 담아 커졌다',
        file && beforeBytes && file.bytes.length > beforeBytes.length,
        file && beforeBytes ? `${beforeBytes.length}B → ${file.bytes.length}B` : 'file not found',
      )
    }

    // 드라이브에서 다시 열기 → 서명·문구 유지 (최근 연 문서 바로가기로 연다)
    await phone.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await phone.waitForSelector('.hwp-sheet .hwp-drive', { timeout: 30000 })
    await phone.waitForSelector('.hwp-recent__chip', { timeout: 20000 })
    const recentNames = await phone.locator('.hwp-recent__chip').allInnerTexts()
    check(
      '문서함 상단에 최근 연 문서 바로가기가 있다',
      recentNames.some((n) => n.includes(savedName.replace(/\.hwp$/i, ''))),
      recentNames.join(' / '),
    )
    await phone.screenshot({ path: join(OUT, 'phone-16b-recent.png') })
    report.screenshots.push('phone-16b-recent.png')
    await phone.locator('.hwp-recent__chip', { hasText: savedName.replace(/\.hwp$/i, '') }).first().click()
    await phone.waitForSelector('.hwp-sheet__close', { state: 'detached', timeout: 90000 }).catch(() => {})
    await phone.waitForTimeout(3500)
    const reopenInk = await canvasInk(phone)
    check('저장한 문서를 드라이브에서 다시 열 수 있다', reopenInk && reopenInk > 200, `픽셀 ${reopenInk}`)
    // 본문은 압축되어 있어 HWPX로 내보내 zip 안의 글자·그림을 본다
    const reopened = await phone.evaluate(() => {
      const bytes = window.rhwpStudio.host.exportBytes('hwpx')
      let binary = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
      }
      return btoa(binary)
    })
    const reopenedBytes = Buffer.from(reopened, 'base64')
    const inspected = await inspectHwpx(reopenedBytes, '권찬영')
    check(
      '다시 연 문서에도 서명과 문구가 남아 있다',
      inspected.png === true && inspected.text === true,
      JSON.stringify(inspected),
    )
    await phone.screenshot({ path: join(OUT, 'phone-16-reopened.png') })
    report.screenshots.push('phone-16-reopened.png')

    // 폴더 만들기 → 이름 바꾸기 → 휴지통
    await phone.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await phone.waitForSelector('.hwp-sheet .hwp-drive', { timeout: 30000 })
    await phone.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await rowByName(phone, '공용폴더').locator('.hwp-file__open').click()
    await phone.waitForTimeout(1200)
    await phone.locator('.hwp-sheet button', { hasText: '+ 새 폴더' }).click()
    await phone.waitForSelector('.hwp-modal-layer .hwp-sheet input.hwp-input', { timeout: 10000 })
    await phone.fill('.hwp-modal-layer .hwp-sheet input.hwp-input', FOLDER_NAME)
    await phone.locator('.hwp-modal-layer button', { hasText: '만들기' }).click()
    await phone.waitForFunction(
      (name) => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => n.textContent === name),
      FOLDER_NAME,
      { timeout: 30000 },
    )
    check('문서함에서 새 폴더를 만든다', true, FOLDER_NAME)

    await rowByName(phone, FOLDER_NAME).locator('.hwp-file__more').click()
    await phone.waitForSelector('.hwp-modal-layer .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-modal-layer .hwp-menu__item', { hasText: '이름 바꾸기' }).click()
    await phone.waitForSelector('.hwp-modal-layer .hwp-sheet input.hwp-input', { timeout: 10000 })
    await phone.fill('.hwp-modal-layer .hwp-sheet input.hwp-input', FOLDER_RENAMED)
    await phone.locator('.hwp-modal-layer button', { hasText: '바꾸기' }).click()
    await phone.waitForFunction(
      (name) => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => n.textContent === name),
      FOLDER_RENAMED,
      { timeout: 30000 },
    )
    check('폴더 이름을 바꾼다', true, FOLDER_RENAMED)

    await rowByName(phone, FOLDER_RENAMED).locator('.hwp-file__more').click()
    await phone.waitForSelector('.hwp-modal-layer .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-modal-layer .hwp-menu__item', { hasText: '휴지통으로 이동' }).click()
    await phone.waitForSelector('.hwp-modal-layer button', { hasText: '휴지통으로' }, { timeout: 10000 })
    await phone.locator('.hwp-modal-layer button', { hasText: '휴지통으로' }).click()
    await phone.waitForFunction(
      (name) => ![...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => n.textContent === name),
      FOLDER_RENAMED,
      { timeout: 30000 },
    )
    check('폴더를 휴지통으로 옮긴다', true, FOLDER_RENAMED)
    if (mock) {
      const trashed = [...mock.folders.values()].find((f) => f.name === FOLDER_RENAMED)
      check('휴지통 표시가 서버에 반영된다', trashed && trashed.trashed === true)
    }
    await closeSheet(phone)

    // PDF로 저장 — 인쇄 준비(인쇄 surface)까지 실제로 간다
    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="pdf"]').click()
    await phone.waitForSelector('[data-testid="pdf-print-dialog"]', { timeout: 30000 })
    const pdfConfirm = phone.locator('.dialog-btn-primary')
    if (await pdfConfirm.count()) await pdfConfirm.last().click().catch(() => {})
    await phone
      .waitForFunction(
        () =>
          [...document.querySelectorAll('iframe')].some((f) => f.id === 'rhwp-print-surface') ||
          /PDF 준비|인쇄/.test(document.getElementById('sb-message')?.textContent || ''),
        { timeout: 60000 },
      )
      .catch(() => {})
    await phone.waitForTimeout(4000)
    const pdfPrepared = consoleLogs.some((entry) => /file:print-to-pdf/.test(entry.text))
    const printSurface = await phone.evaluate(() => !!document.getElementById('rhwp-print-surface'))
    check('PDF로 저장: 인쇄 준비 화면을 만들고 브라우저 인쇄를 부른다', pdfPrepared || printSurface, `log=${pdfPrepared}, surface=${printSurface}`)
    await phone.screenshot({ path: join(OUT, 'phone-18-pdf.png') })
    report.screenshots.push('phone-18-pdf.png')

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

    // ── 로그인 유지 해제: sessionStorage에만 남고 탭을 닫으면 사라진다 ──
    const tabContext = await newContext({ width: 390, height: 844 }, { hasTouch: true, isMobile: true })
    const tabPage = await tabContext.newPage()
    watch(tabPage, 'tab')
    await tabPage.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await ready(tabPage)
    await login(tabPage, { remember: false })
    const storageState = await tabPage.evaluate(() => ({
      local: !!localStorage.getItem('hwp-web:drive:session'),
      tab: !!sessionStorage.getItem('hwp-web:drive:session'),
      preference: localStorage.getItem('hwp-web:drive:remember'),
    }))
    check(
      '로그인 유지 해제 → 토큰이 sessionStorage에만 있다',
      storageState.local === false && storageState.tab === true,
      JSON.stringify(storageState),
    )
    check('공용 기기 선택이 기기에 기억된다(다음 로그인 때 기본값)', storageState.preference === '0')
    await closeSheet(tabPage)
    await tabContext.close()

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
      ['새 문서', '열기', '드라이브', '저장', 'HWP 저장', 'HWPX 저장', 'PDF 저장'].every((t) => tabletBar.includes(t)),
      tabletBar,
    )
    const tabletMenu = await tablet.evaluate(
      () => getComputedStyle(document.getElementById('menu-bar')).display !== 'none',
    )
    check('태블릿: 편집기 메뉴가 그대로 보인다', tabletMenu === true)
    const tabletBarBox = await tablet.locator('#hwp-file-bar').boundingBox()
    const tabletOverflow = await tablet.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    check(
      '태블릿: 파일 바가 한 줄에 들어가고 ☰ 메뉴 버튼도 있다',
      tabletBarBox && tabletBarBox.height <= 64 && tabletOverflow <= 0 &&
        (await tablet.locator('#hwp-file-bar .hwp-file-bar__menu').isVisible()),
      JSON.stringify(tabletBarBox),
    )
    await tablet.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await tablet.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    const tabletMenuText = (await sheetText(tablet)).replace(/\s+/g, ' ')
    check(
      '태블릿: ☰ 시트에서 손서명·문구·PDF를 연다',
      ['손서명 넣기', '자주 쓰는 문구 넣기', 'PDF로 저장'].every((t) => tabletMenuText.includes(t)),
      tabletMenuText.slice(0, 100),
    )
    await closeSheet(tablet)
    await tablet.screenshot({ path: join(OUT, 'tablet-10-empty.png') })
    report.screenshots.push('tablet-10-empty.png')

    await login(tablet, { remember: true })
    await tablet.screenshot({ path: join(OUT, 'tablet-11-drive.png') })
    report.screenshots.push('tablet-11-drive.png')
    await rowByName(tablet, '공용폴더').locator('.hwp-file__open').click()
    await tablet
      .waitForFunction(
        () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.hwpx?$/.test(n.textContent || '')),
        { timeout: 60000 },
      )
      .catch(() => {})
    await tablet.waitForTimeout(500)
    await tablet.screenshot({ path: join(OUT, 'tablet-12-shared.png') })
    report.screenshots.push('tablet-12-shared.png')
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
    await tablet.screenshot({ path: join(OUT, 'tablet-13-doc.png') })
    report.screenshots.push('tablet-13-doc.png')

    // 링크 복사 (문서 관리 메뉴)
    await tablet.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await tablet.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await rowByName(tablet, '공용폴더').locator('.hwp-file__open').click()
    await tablet.waitForSelector('.hwp-sheet .hwp-file__more', { timeout: 30000 })
    await tablet
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: tablet.locator('.hwp-file__name', { hasText: /\.hwpx?$/ }) })
      .first()
      .locator('.hwp-file__more')
      .click()
    await tablet.waitForSelector('.hwp-modal-layer .hwp-menu', { timeout: 10000 })
    await tablet.locator('.hwp-modal-layer .hwp-menu__item', { hasText: '링크 복사' }).click()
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
