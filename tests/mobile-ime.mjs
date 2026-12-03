/**
 * 모바일(안드로이드) 가상 키보드 입력 검사 — 숫자·한글이 엉뚱하게 끼지 않는가.
 *
 * 안드로이드 Chrome은 글자를 낼 때 keydown(keyCode 229) + input(insertText)를 보내고,
 * 입력 연결이 다시 열리면 compositionstart/compositionend 가운데 하나를 빠뜨리거나,
 * 스크립트가 비운 textarea 버퍼를 IME가 되돌려 보낸다. 그런 순서를 CDP로 재현해
 * 문서에 들어간 글자가 정확히 친 글자와 같은지 본다.
 *
 *   node tests/mobile-ime.mjs
 */
import { createServer } from 'node:http'
import { stat, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8795)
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

async function main() {
  const server = await serve()
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    })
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
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })

    const cdp = await context.newCDPSession(page)

    const blank = async () => {
      await page.evaluate(() => {
        try {
          window.rhwpStudio.notifySaved()
        } catch {
          /* ignore */
        }
        window.rhwpStudio.automation.execute('file:new-doc')
      })
      await page.waitForTimeout(1200)
      const box = await page.locator('#scroll-content canvas').first().boundingBox()
      await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.22)
      await page.waitForTimeout(300)
    }

    const documentText = async () => {
      const b64 = await page.evaluate(() => {
        const bytes = window.rhwpStudio.host.exportBytes('hwpx')
        let binary = ''
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
        return btoa(binary)
      })
      await writeFile('/tmp/ime-check.hwpx', Buffer.from(b64, 'base64'))
      const out = execFileSync('python3', [join(APP, 'tests/hwpx-text.py'), '/tmp/ime-check.hwpx']).toString()
      return JSON.parse(out).text || ''
    }

    /** 안드로이드 가상 키보드의 한 글자: keydown(229) + insertText */
    const typeChar = async (ch) => {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key: 'Unidentified',
        code: `Digit${ch}`,
        windowsVirtualKeyCode: 229,
        nativeVirtualKeyCode: 229,
      })
      await cdp.send('Input.insertText', { text: ch })
      await page.waitForTimeout(90)
    }
    const typeChars = async (text) => {
      for (const ch of text) await typeChar(ch)
    }
    /** 조합: compositionstart(첫 imeSetComposition) → 갱신 → 확정(insertText) */
    const compose = async (steps) => {
      for (const step of steps) {
        await cdp.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length })
        await page.waitForTimeout(90)
      }
      const final = steps[steps.length - 1]
      await cdp.send('Input.insertText', { text: final })
      await page.waitForTimeout(200)
    }
    /** 브라우저가 하지 않는(어긋난) input 이벤트를 그대로 재현한다 */
    const fireInput = (value, options = {}) =>
      page.evaluate(
        ({ value: v, inputType, data, isComposing }) => {
          const ta = document.querySelector('textarea[aria-label="문서 편집 입력"]')
          if (!ta) return false
          ta.focus()
          ta.value = v
          ta.dispatchEvent(
            new InputEvent('input', {
              inputType: inputType || 'insertText',
              data: data === undefined ? v : data,
              isComposing: Boolean(isComposing),
              bubbles: true,
            }),
          )
          return true
        },
        { value, inputType: options.inputType, data: options.data, isComposing: options.isComposing },
      )

    // ── 1. 숫자 연속 ────────────────────────────────────────
    await blank()
    await typeChars('890117')
    check('숫자 890117 그대로', (await documentText()) === '890117', await documentText())

    // ── 2. 휴대폰 번호 ─────────────────────────────────────
    await blank()
    await typeChars('01033566903')
    check('01033566903 그대로(0이 겹쳐도)', (await documentText()) === '01033566903', await documentText())

    // ── 3. 같은 숫자가 이어지는 금액 ─────────────────────────
    await blank()
    await typeChars('200000')
    check('200000 그대로(0 다섯 개)', (await documentText()) === '200000', await documentText())

    // ── 4. 한글 조합 + 숫자 ─────────────────────────────────
    await blank()
    await compose(['ㅎ', '하', '한'])
    await typeChars('20')
    check('한글 조합 뒤 숫자(한20)', (await documentText()) === '한20', await documentText())

    // ── 5. 버퍼를 지우지 못한 브라우저 (7 → 77 → 776) ────────
    await blank()
    await fireInput('7', { data: null })
    await fireInput('77', { data: null })
    await fireInput('776', { data: null })
    await page.waitForTimeout(200)
    check('이어 붙은 버퍼도 776(중복 없음)', (await documentText()) === '776', await documentText())

    // ── 6. compositionstart 없이 조합 글자만 오는 경우 ────────
    await blank()
    await fireInput('ㅎ', { inputType: 'insertCompositionText', data: 'ㅎ', isComposing: true })
    await fireInput('하', { inputType: 'insertCompositionText', data: '하', isComposing: true })
    await fireInput('한', { inputType: 'insertCompositionText', data: '한', isComposing: true })
    await page.waitForTimeout(200)
    check('조합 시작이 빠져도 한(ㅎ하한 아님)', (await documentText()) === '한', await documentText())

    // ── 7. compositionend 없이 숫자가 오는 경우 ──────────────
    await blank()
    await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 })
    await page.waitForTimeout(150)
    await fireInput('2', { data: '2' })
    await page.waitForTimeout(250)
    check('조합 끝이 빠져도 한2(엉뚱한 자리 아님)', (await documentText()) === '한2', await documentText())

    // ── 8. 조합 글자 뒤 `-` (compositionend 유실·버퍼에 이전 조합 포함) ──
    //    예전에는 버퍼 전체('한-')를 다시 넣어 '한한-'이 되었다.
    await blank()
    await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 })
    await page.waitForTimeout(150)
    await fireInput('한-', { data: '-' })
    await page.waitForTimeout(250)
    check('조합 끝이 빠진 - 입력도 한-(중복 없음)', (await documentText()) === '한-', await documentText())

    // ── 9. 글자 입력 → `-` → 다른 위치 클릭 → 입력 ─────────────
    await blank()
    await compose(['가', '가나'])
    await typeChar('-')
    await page.waitForTimeout(200)
    const canvasBox = await page.locator('#scroll-content canvas').first().boundingBox()
    await page.touchscreen.tap(canvasBox.x + canvasBox.width * 0.9, canvasBox.y + canvasBox.height * 0.22)
    await page.waitForTimeout(400)
    await typeChar('다')
    await page.waitForTimeout(300)
    check('입력→-→다른 곳 클릭→입력(가나-다)', (await documentText()) === '가나-다', await documentText())

    // ── 10. 캐럿 이동 뒤 IME가 직전 글자를 되돌려 보내는 경우 ─────
    await blank()
    await compose(['한'])
    await page.waitForTimeout(200)
    const canvasBox2 = await page.locator('#scroll-content canvas').first().boundingBox()
    await page.touchscreen.tap(canvasBox2.x + canvasBox2.width * 0.85, canvasBox2.y + canvasBox2.height * 0.22)
    await page.waitForTimeout(400)
    await fireInput('한', { data: null })
    await page.waitForTimeout(250)
    check('캐럿 이동 뒤 되돌아온 버퍼는 다시 넣지 않음', (await documentText()) === '한', await documentText())

    // ── 11. 화면(휴대폰) ────────────────────────────────────
    const bar = await page.locator('#hwp-file-bar').boundingBox()
    check('휴대폰 파일 바 한 줄(≤50px)', bar && bar.height <= 50 && bar.width <= 412, JSON.stringify(bar))
    const logo = await page.locator('#hwp-file-bar .hwp-file-bar__mark').count()
    check('휴대폰 상단에 S&R Lab 로고', logo === 1)
    await page.screenshot({ path: join(APP, 'artifacts', 'mobile-ime.png') })

    check('페이지 오류 없음', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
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
