/**
 * The web shell around the rhwp-studio build: the tablet file bar, injected into index.html
 * at build time and emitted into dist/shell/.
 *
 * The bar talks to the editor through `window.rhwpStudio.automation`, the studio's public
 * automation surface, so every button runs the same CommandDispatcher path as the menu and the
 * keyboard (form-mode gates, canExecute checks included). No studio source is modified here.
 *
 * The brand (S&R Lab 문서실) rides along: the page head gets the title, favicon and theme
 * colour here, the file bar and the sheets read it from shell/brand/.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHELL_FILES = ['tablet-bar.js', 'tablet-bar.css', 'drive.js']
const BRAND_DIR = join(APP, 'shell', 'brand')
const TEMPLATE_DIR = join(APP, 'shell', 'templates')
/** S&R Lab — deep slate teal on warm ivory (the lab's own brand). */
export const BRAND = {
  name: 'S&R Lab 문서실',
  shortName: 'S&R 문서실',
  ink: '#182C2E',
  paper: '#F4F3EE',
}

export function webShellPlugin({ base = '/' } = {}) {
  const prefix = base.endsWith('/') ? base : `${base}/`
  return {
    name: 'hwp-web-shell',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        let out = html
        out = out.replace('<title>rhwp-studio</title>', `<title>${BRAND.name}</title>`)
        out = out.replace(
          '</head>',
          [
            `  <meta name="theme-color" content="${BRAND.ink}" />`,
            `  <meta name="description" content="S&R Lab 연구실 문서함 — 브라우저에서 HWP·HWPX 문서를 열고 고치는 웹 편집기" />`,
            `  <link rel="icon" href="${prefix}shell/brand/favicon.ico" sizes="any" />`,
            `  <link rel="icon" type="image/png" sizes="32x32" href="${prefix}shell/brand/favicon-32.png" />`,
            `  <link rel="apple-touch-icon" href="${prefix}shell/brand/icon-180.png" />`,
            `  <link rel="manifest" href="${prefix}manifest.webmanifest" />`,
            `  <meta name="application-name" content="${BRAND.name}" />`,
            `  <meta name="apple-mobile-web-app-capable" content="yes" />`,
            `  <meta name="apple-mobile-web-app-title" content="${BRAND.shortName}" />`,
            `  <meta name="mobile-web-app-capable" content="yes" />`,
            `  <link rel="stylesheet" href="${prefix}shell/tablet-bar.css" />`,
            '</head>',
          ].join('\n'),
        )
        out = out.replace(
          '</body>',
          `  <script type="module" src="${prefix}shell/tablet-bar.js"></script>\n</body>`,
        )
        return out
      },
    },
    generateBundle() {
      for (const file of SHELL_FILES) {
        this.emitFile({
          type: 'asset',
          fileName: `shell/${file}`,
          source: readFileSync(join(APP, 'shell', file)),
        })
      }
      for (const file of readdirSync(BRAND_DIR)) {
        if (!/\.(png|ico)$/.test(file)) continue
        this.emitFile({
          type: 'asset',
          fileName: `shell/brand/${file}`,
          source: readFileSync(join(BRAND_DIR, file)),
        })
      }
      for (const file of existsSync(TEMPLATE_DIR) ? readdirSync(TEMPLATE_DIR) : []) {
        if (!/\.(hwp|hwpx)$/.test(file)) continue
        this.emitFile({
          type: 'asset',
          fileName: `shell/templates/${file}`,
          source: readFileSync(join(TEMPLATE_DIR, file)),
        })
      }
      const manifest = readFileSync(join(APP, 'shell', 'manifest.webmanifest'), 'utf8')
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: manifest.replaceAll('%BASE%', prefix),
      })
    },
  }
}
