/**
 * Builds the HWP/HWPX web editor that is deployed to GitHub Pages.
 *
 * This is the IeumOffice HWP editor's own build (apps/hwp/scripts/build-studio.mjs),
 * narrowed to what a browser-only static site needs:
 *
 *  - the editor is rhwp-studio (https://github.com/edwardkim/rhwp, MIT), built from the
 *    pinned tag the engine names, with IeumOffice's source patches and its studio plugins
 *    (Hancom keys, nested tables, memo/quotation support, Hanja, ...);
 *  - the engine is the patched WASM build in ./vendor/rhwp-core (@rhwp/core);
 *  - `chrome=full` is left as the default, so the editor keeps its own 파일 menu and its own
 *    browser open/save (File System Access + <input type=file> + download fallback). Nothing
 *    here talks to Electron;
 *  - the output is a plain static site under the /hwp-web/ base path GitHub Pages serves.
 *
 * The source checkout is read from RHWP_SRC (default ./.cache/rhwp, a sparse clone made the way
 * README.md describes; it must stay inside the project so node resolution finds ./node_modules).
 * Output: ./dist.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import {
  AGENT_PLUGIN_MODULE,
  CLIPBOARD_HTML_MODULE,
  FORMAT_COPY_MODULE,
  HANCOM_KEYS_MODULE,
  NOTE_TEXT_MODULE,
  PC_FONTS_MODULE,
  RULER_MARKS_MODULE,
  STUDIO_PATCHES,
  TEXTBOX_EDIT_MODULE,
  WHEEL_ZOOM_MODULE,
  missingHancomCommands,
  missingPluginHooks,
  rhwpPatches,
} from './rhwp-patches.mjs'
import { HANJA_COMMIT, writeHanjaDictionary } from './hanja-dict.mjs'
import { VENDOR_FILES, webShellPlugin } from './web-shell.mjs'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const APP = resolve(SCRIPTS, '..')
const require = createRequire(join(APP, 'package.json'))

/** GitHub Pages serves the site from https://<user>.github.io/hwp-web/ */
const BASE = '/hwp-web/'

const REPO = 'https://github.com/edwardkim/rhwp.git'
const CORE_DIR = dirname(require.resolve('@rhwp/core'))
const core = JSON.parse(readFileSync(join(CORE_DIR, 'package.json'), 'utf8'))
const VERSION = core.version
const TAG = core.rhwp.tag
const BRANCH = core.rhwp.branch

const PINNED_COMMITS = {
  'v0.8.7': '1a76570e833917d15817415a53c09ad61ab3203f',
  'devel-7d06d5c70': '7d06d5c706f1d89f1662e739abf2b1b25d2a98e4',
  'v0.9.0': 'c9095c5f67632e6721e800ccc7fb43ea49d26682',
  'v0.9.1': '981ce66b4183b13c1a3b5907e04a8969c8c42034',
}

/** Only what the build reads — the rhwp repository carries gigabytes of sample documents. */
const SPARSE_PATTERNS = [
  '/LICENSE',
  '/THIRD_PARTY_LICENSES.md',
  '/rhwp-studio/index.html',
  '/rhwp-studio/src/',
  '/rhwp-studio/public/',
  '!/rhwp-studio/public/samples',
  '/npm/hwpctrl-ocx/src/',
  '/rhwp-shared/',
  // the open-license web fonts the editor renders with (public/fonts is a symlink to here)
  '/assets/fonts/',
  '/assets/fonts/enclosed-pua-metrics.json',
  '/src/renderer/square_gradient.sksl',
]

const CACHE = process.env.RHWP_SRC || join(APP, '.cache', 'rhwp')
const OUT = join(APP, 'dist')
const STAMP = join(APP, 'node_modules', '.cache', 'hwp-web-stamp')
const PLUGIN_DIR = join(APP, 'studio-plugin')
const AGENT_PLUGIN = join(PLUGIN_DIR, 'agent-plugin.mjs')
const HANCOM_KEYS = join(PLUGIN_DIR, 'hancom-keys.mjs')
const FORMAT_COPY = join(PLUGIN_DIR, 'format-copy.mjs')
const CLIPBOARD_HTML = join(PLUGIN_DIR, 'clipboard-html.mjs')
const PC_FONTS = join(PLUGIN_DIR, 'pc-fonts.mjs')
const NOTE_TEXT = join(PLUGIN_DIR, 'note-text.mjs')
const TEXTBOX_EDIT = join(PLUGIN_DIR, 'textbox-edit.mjs')
const RULER_MARKS = join(PLUGIN_DIR, 'ruler-marks.mjs')
const WHEEL_ZOOM = join(APP, 'lib', 'wheel-zoom.ts')
const HANJA_CACHE = join(APP, 'node_modules', '.cache', 'libhangul-hanja')

function git(args, cwd) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] })
    .toString()
    .trim()
}

function pluginModules() {
  return readdirSync(PLUGIN_DIR)
    .filter((name) => name.endsWith('.mjs'))
    .sort()
}

function stampValue() {
  const hash = createHash('sha256')
  hash.update(TAG)
  hash.update(BASE)
  for (const file of ['build.mjs', 'rhwp-patches.mjs', 'hanja-dict.mjs', 'web-shell.mjs']) {
    hash.update(readFileSync(join(SCRIPTS, file)))
  }
  for (const file of pluginModules()) {
    hash.update(file)
    hash.update(readFileSync(join(PLUGIN_DIR, file)))
  }
  hash.update(readFileSync(WHEEL_ZOOM))
  for (const file of ['tablet-bar.js', 'tablet-bar.css', 'drive.js', 'docx-export.js']) {
    hash.update(readFileSync(join(APP, 'shell', file)))
  }
  for (const [source, name] of VENDOR_FILES) {
    const file = join(APP, source)
    hash.update(name)
    if (existsSync(file)) hash.update(readFileSync(file))
  }
  for (const file of readdirSync(join(APP, 'shell', 'templates'))) {
    hash.update(file)
    hash.update(readFileSync(join(APP, 'shell', 'templates', file)))
  }
  hash.update(HANJA_COMMIT)
  hash.update(readFileSync(join(CORE_DIR, 'rhwp_bg.wasm')))
  return hash.digest('hex')
}

function fetchSource() {
  const pinned = PINNED_COMMITS[TAG]
  if (!pinned) {
    throw new Error(
      `rhwp-studio: no pinned commit for ${TAG}; add it to PINNED_COMMITS after reviewing the release`,
    )
  }
  if (existsSync(join(CACHE, '.git')) && git(['rev-parse', 'HEAD'], CACHE) === pinned) {
    git(['sparse-checkout', 'set', '--no-cone', ...SPARSE_PATTERNS], CACHE)
    return
  }
  rmSync(CACHE, { recursive: true, force: true })
  mkdirSync(dirname(CACHE), { recursive: true })
  console.log(`rhwp-studio: fetching ${TAG} from ${REPO}`)
  if (BRANCH) {
    mkdirSync(CACHE, { recursive: true })
    git(['init', '--quiet'], CACHE)
    git(['remote', 'add', 'origin', REPO], CACHE)
    git(['fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', pinned], CACHE)
    git(['sparse-checkout', 'set', '--no-cone', ...SPARSE_PATTERNS], CACHE)
    git(['checkout', '--quiet', 'FETCH_HEAD'], CACHE)
  } else {
    git(
      ['clone', '--depth', '1', '--branch', TAG, '--filter=blob:none', '--no-checkout', REPO, CACHE],
      dirname(CACHE),
    )
    git(['sparse-checkout', 'set', '--no-cone', ...SPARSE_PATTERNS], CACHE)
    git(['checkout', '--quiet', TAG], CACHE)
  }
  const head = git(['rev-parse', 'HEAD'], CACHE)
  if (head !== pinned) {
    rmSync(CACHE, { recursive: true, force: true })
    throw new Error(`rhwp-studio: ${TAG} resolved to ${head}, expected ${pinned}`)
  }
}

function checkPluginHooks() {
  const missing = missingPluginHooks((file) => {
    try {
      return readFileSync(join(CACHE, 'rhwp-studio', file), 'utf8')
    } catch {
      return null
    }
  })
  if (missing.length > 0) {
    throw new Error(
      `rhwp-studio ${TAG}: the editor no longer has what the app's plugin uses:\n  ` +
        missing.join('\n  '),
    )
  }
  const commands = join(CACHE, 'rhwp-studio', 'src', 'command', 'commands')
  const sources = readdirSync(commands)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(join(commands, file), 'utf8'))
    .join('\n')
  const gone = missingHancomCommands(sources)
  if (gone.length > 0) {
    throw new Error(
      `rhwp-studio ${TAG}: the editor no longer has the commands the Hangul keys run ` +
        `(studio-plugin/hancom-keys.mjs): ${gone.join(', ')}`,
    )
  }
}

async function buildStudio() {
  const studio = join(CACHE, 'rhwp-studio')
  const wasmPkg = CORE_DIR
  const sharedEngine = {
    name: 'rhwp-shared-engine',
    resolveId(source, importer) {
      if (!importer || !/[\\/]rhwp-shared[\\/]/.test(importer)) return null
      const file = /^(?:\.\.\/)+pkg\/(.+)$/.exec(source)?.[1]
      return file ? join(wasmPkg, file) : null
    },
  }
  await build({
    configFile: false,
    root: studio,
    base: BASE,
    logLevel: 'warn',
    define: {
      __APP_VERSION__: JSON.stringify(VERSION),
      __RHWP_DISABLE_EXTERNAL_WEBFONTS__: 'true',
      __RHWP_HWPCTRL__: 'true',
      // no studio AI assistant: it would call a paid API from the editor
      __RHWP_AI__: 'false',
    },
    resolve: {
      alias: {
        '@': join(studio, 'src'),
        '@wasm': wasmPkg,
        '@rhwp/hwpctrl/studio-plugin': join(
          CACHE,
          'npm',
          'hwpctrl-ocx',
          'src',
          'studio-plugin.mjs',
        ),
        [AGENT_PLUGIN_MODULE]: AGENT_PLUGIN,
        [HANCOM_KEYS_MODULE]: HANCOM_KEYS,
        [FORMAT_COPY_MODULE]: FORMAT_COPY,
        [CLIPBOARD_HTML_MODULE]: CLIPBOARD_HTML,
        [PC_FONTS_MODULE]: PC_FONTS,
        [NOTE_TEXT_MODULE]: NOTE_TEXT,
        [TEXTBOX_EDIT_MODULE]: TEXTBOX_EDIT,
        [RULER_MARKS_MODULE]: RULER_MARKS,
        [WHEEL_ZOOM_MODULE]: WHEEL_ZOOM,
      },
    },
    plugins: [rhwpPatches(...STUDIO_PATCHES), sharedEngine, webShellPlugin({ base: BASE })],
    worker: { format: 'es', plugins: () => [sharedEngine] },
    build: { outDir: OUT, emptyOutDir: true, chunkSizeWarningLimit: 4096 },
  })
  // licenses travel with the build
  copyFileSync(join(CACHE, 'LICENSE'), join(OUT, 'LICENSE-rhwp.txt'))
  copyFileSync(join(CACHE, 'THIRD_PARTY_LICENSES.md'), join(OUT, 'THIRD-PARTY-LICENSES-rhwp.md'))
  copyFileSync(join(APP, 'LICENSE'), join(OUT, 'LICENSE.txt'))
  copyFileSync(join(APP, 'NOTICE'), join(OUT, 'NOTICE.txt'))
  copyFileSync(join(CORE_DIR, 'LICENSE'), join(OUT, 'LICENSE-rhwp-core.txt'))
  copyFileSync(join(CORE_DIR, 'THIRD_PARTY_LICENSES.md'), join(OUT, 'THIRD-PARTY-LICENSES-rhwp-core.md'))
  await writeHanjaDictionary(HANJA_CACHE, join(OUT, 'hanja'))
}

const force = process.argv.includes('--force')
const stamp = stampValue()
if (!force && existsSync(join(OUT, 'index.html')) && existsSync(STAMP) && readFileSync(STAMP, 'utf8') === stamp) {
  console.log(`hwp-web: ${TAG} is up to date`)
} else {
  fetchSource()
  checkPluginHooks()
  await buildStudio()
  mkdirSync(dirname(STAMP), { recursive: true })
  writeFileSync(STAMP, stamp)
  console.log(`hwp-web: built ${TAG} into ${OUT} (base ${BASE})`)
}
