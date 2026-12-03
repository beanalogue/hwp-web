/**
 * S&R Lab 문서실 — 새 문서 시트에 놓을 기본 서식(.hwpx)을 만든다.
 *
 * 편집기 자체로 문서를 만들어 내보내므로, 한컴/rhwp 어느 쪽에서 열어도 그대로 편집된다.
 * 서식은 `shell/templates/`에 두고 build가 dist/shell/templates/로 함께 내보낸다.
 *
 *   node scripts/make-templates.mjs
 */
import { createServer } from 'node:http'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const OUT = join(APP, 'shell', 'templates')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8796)
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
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

/** 서식: title=가운데·굵게·크게, head=굵게, body=보통, gap=빈 줄 */
const TEMPLATES = [
  {
    file: 'srlab-gongmun.hwpx',
    label: 'S&R Lab 공문·보고서',
    lines: [
      ['title', 'S&R Lab 공문'],
      ['body', ''],
      ['body', '문서번호: S&R-2026-        시행일: 2026.   .   .'],
      ['body', '수신: '],
      ['body', '참조: '],
      ['body', '제목: '],
      ['body', ''],
      ['body', '1. 관련: '],
      ['body', '2. 위와 관련하여 아래와 같이 보고드립니다.'],
      ['body', ''],
      ['body', '  가. '],
      ['body', '  나. '],
      ['body', ''],
      ['body', '붙임: 1.       1부.  끝.'],
      ['body', ''],
      ['body', ''],
      ['body', 'S&R Lab'],
      ['body', '권찬영'],
    ],
  },
  {
    file: 'srlab-meeting.hwpx',
    label: '회의록',
    lines: [
      ['title', '회의록'],
      ['body', ''],
      ['body', '일시: 2026.   .   . (   )   :   ~   :'],
      ['body', '장소: '],
      ['body', '참석: '],
      ['body', '작성: '],
      ['body', ''],
      ['head', '[안건]'],
      ['body', '1. '],
      ['body', '2. '],
      ['body', ''],
      ['head', '[논의]'],
      ['body', '· '],
      ['body', ''],
      ['head', '[결정 사항]'],
      ['body', '· '],
      ['body', ''],
      ['head', '[후속 조치]'],
      ['body', '· 담당 / 기한: '],
    ],
  },
  {
    file: 'srlab-consult.hwpx',
    label: '임상전문가 자문의견서',
    lines: [
      ['title', '임상전문가 자문의견서'],
      ['body', ''],
      ['body', '자문 과제: '],
      ['body', '자문 일시: 2026.   .   .'],
      ['body', '자문 방법: 서면 / 대면 / 화상'],
      ['body', '자문 전문가:            (소속)                  (성명)'],
      ['body', ''],
      ['head', '[자문 개요]'],
      ['body', '· '],
      ['body', ''],
      ['head', '[자문 질문]'],
      ['body', '1. '],
      ['body', '2. '],
      ['body', ''],
      ['head', '[전문가 의견]'],
      ['body', '· '],
      ['body', ''],
      ['body', '위와 같이 자문 의견을 제출합니다.'],
      ['body', ''],
      ['body', '2026.   .   .'],
      ['body', '성명:                    (서명)'],
    ],
  },
]

async function main() {
  await mkdir(OUT, { recursive: true })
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
          if (web && !web.dataset.hwpAuto) { web.dataset.hwpAuto = '1'; web.click() }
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
    await page.waitForTimeout(1500)

    const run = async (id) => {
      const ok = await page.evaluate((cmd) => {
        const api = window.rhwpStudio?.automation
        if (!api) return false
        try {
          const result = api.execute(cmd)
          return Boolean(result && result.ok !== false)
        } catch {
          return false
        }
      }, id)
      if (!ok) console.warn('command failed:', id)
      return ok
    }
    const typeLine = async (text) => {
      if (text) {
        await page.keyboard.insertText(text)
        await page.waitForTimeout(60)
      }
      await page.keyboard.press('Enter')
      await page.waitForTimeout(50)
    }

    const dismissGuard = async () => {
      const discard = page.locator('.modal-overlay:visible button', { hasText: '저장 안 함' })
      if (await discard.count()) {
        await discard.first().click({ timeout: 3000 }).catch(() => {})
        await page.waitForTimeout(400)
      }
    }

    for (const tpl of TEMPLATES) {
      await dismissGuard()
      await run('file:new-doc')
      await page.waitForTimeout(1400)
      const canvas = await page.locator('#scroll-content canvas').first().boundingBox()
      await page.mouse.click(canvas.x + canvas.width * 0.3, canvas.y + canvas.height * 0.18)
      await page.waitForTimeout(300)

      // 1) 글자만 넣는다 — 서식은 두 번째 단계에서 줄 단위로 고른 뒤 적용한다.
      for (const [, text] of tpl.lines) {
        if (text) {
          await page.keyboard.insertText(text)
          await page.waitForTimeout(50)
        }
        await page.keyboard.press('Enter')
        await page.waitForTimeout(40)
      }

      // 마지막 Enter가 만든 빈 줄은 지운다(제목 줄 서식을 다시 잡기 전에 정리)
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(120)

      // 2) 줄마다 서식: 제목 = 굵게·크게·가운데, 소제목 = 굵게
      await page.keyboard.press('Control+Home')
      await page.waitForTimeout(200)
      for (const [kind, text] of tpl.lines) {
        await page.keyboard.press('Home')
        await page.waitForTimeout(60)
        if (kind !== 'body' && text) {
          await page.keyboard.press('Shift+End')
          await page.waitForTimeout(80)
          // 굵게는 토글이다 — 선택한 줄이 이미 굵으면 건드리지 않는다(툴바가 선택 상태를 보여 준다).
          const bold = await page.evaluate(() => document.getElementById('btn-bold')?.classList.contains('active'))
          if (!bold) await run('format:bold')
          if (kind === 'title') {
            for (let i = 0; i < 3; i += 1) {
              await run('format:font-size-increase')
              await page.waitForTimeout(60)
            }
            await run('format:align-center')
          }
          await page.waitForTimeout(120)
          await page.keyboard.press('End')
          await page.waitForTimeout(60)
        }
        await page.keyboard.press('ArrowDown')
        await page.waitForTimeout(50)
      }
      await page.waitForTimeout(300)

      const b64 = await page.evaluate(() => {
        const bytes = window.rhwpStudio.host.exportBytes('hwpx')
        let s = ''
        for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i])
        return btoa(s)
      })
      const target = join(OUT, tpl.file)
      await writeFile(target, Buffer.from(b64, 'base64'))
      // 내보낸 뒤에는 호스트 저장 완료로 알려 "저장하지 않은 변경" 확인창을 없앤다
      await page.evaluate(() => window.rhwpStudio.notifySaved())
      await page.waitForTimeout(300)
      const info = await stat(target)
      console.log(`${tpl.file}: ${info.size} bytes`)
      await page.screenshot({ path: join(APP, 'artifacts', `template-${tpl.file.replace('.hwpx', '')}.png`) })
    }
    if (errors.length) console.warn('page errors:', errors.slice(0, 3))
  } finally {
    await browser.close()
    server.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
