/**
 * The web shell around the rhwp-studio build: the tablet file bar, injected into index.html
 * at build time and emitted into dist/shell/.
 *
 * The bar talks to the editor through `window.rhwpStudio.automation`, the studio's public
 * automation surface, so every button runs the same CommandDispatcher path as the menu and the
 * keyboard (form-mode gates, canExecute checks included). No studio source is modified here.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SHELL_FILES = ['tablet-bar.js', 'tablet-bar.css', 'drive.js']

export function webShellPlugin({ base = '/' } = {}) {
  const prefix = base.endsWith('/') ? base : `${base}/`
  return {
    name: 'hwp-web-shell',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        let out = html
        out = out.replace('<title>rhwp-studio</title>', '<title>HWP 웹 편집기 · rhwp</title>')
        out = out.replace(
          '</head>',
          [
            `  <link rel="manifest" href="${prefix}manifest.webmanifest" />`,
            `  <meta name="application-name" content="HWP 웹 편집기" />`,
            `  <meta name="apple-mobile-web-app-capable" content="yes" />`,
            `  <meta name="apple-mobile-web-app-title" content="HWP" />`,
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
      const manifest = readFileSync(join(APP, 'shell', 'manifest.webmanifest'), 'utf8')
      this.emitFile({
        type: 'asset',
        fileName: 'manifest.webmanifest',
        source: manifest.replaceAll('%BASE%', prefix),
      })
    },
  }
}
