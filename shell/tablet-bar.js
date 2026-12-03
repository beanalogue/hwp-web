/**
 * HWP 웹 편집기 — 상단 파일 바.
 *
 * The editor (rhwp-studio) is untouched: this bar is a thin shell that calls the studio's own
 * public automation surface (`window.rhwpStudio.automation`), which runs every command through
 * the same CommandDispatcher the menu, toolbar and keyboard use. File open/save are therefore
 * the studio's own browser paths — File System Access picker where the browser has it,
 * `<input type=file>` and a Blob download where it does not.
 *
 * The four actions the tablet needs stay one tap away: 열기 · 저장 · HWP 저장 · HWPX 저장,
 * next to 새 문서.
 */
const ACTIONS = [
  { id: 'file:new-doc', label: '새 문서', title: '새 문서 만들기' },
  { id: 'file:open', label: '열기', title: 'HWP·HWPX·HML 파일 열기' },
  { id: 'file:save', label: '저장', title: '현재 이름으로 저장' },
  { id: 'file:save-as-hwp', label: 'HWP 저장', title: 'HWP 형식(.hwp)으로 저장' },
  { id: 'file:save-as-hwpx', label: 'HWPX 저장', title: 'HWPX 형식(.hwpx)으로 저장' },
]

const PENDING_TEXT = '편집기를 불러오는 중입니다…'

function isEmbed() {
  try {
    return new URLSearchParams(location.search).get('chrome') === 'embed'
  } catch {
    return false
  }
}

function automation() {
  const studio = window.rhwpStudio
  const api = studio && studio.automation
  return api && typeof api.execute === 'function' ? api : null
}

/**
 * The command registry answers before the WASM engine is up, and a document command run then
 * fails inside the editor. Wait until a document actually exists — the status bar's page counter
 * is static markup ("1 / 1 쪽"), so readiness is read from the registry instead: 저장 is enabled
 * only when the editor holds a document, which happens once the engine has loaded one.
 */
function editorReady(api) {
  if (!document.querySelector('#scroll-content canvas')) return false
  try {
    return api.isEnabled('file:save') !== false
  } catch {
    return true
  }
}

function buildBar(api) {
  const bar = document.createElement('div')
  bar.id = 'hwp-file-bar'
  bar.className = 'hwp-file-bar'
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '파일')

  const brand = document.createElement('span')
  brand.className = 'hwp-file-bar__brand'
  brand.textContent = 'HWP'
  bar.append(brand)

  const buttons = new Map()
  for (const action of ACTIONS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `hwp-file-bar__button${action.id === 'file:open' ? ' is-primary' : ''}`
    button.textContent = action.label
    button.title = action.title
    button.dataset.cmd = action.id
    button.addEventListener('click', () => run(api, action.id, button))
    buttons.set(action.id, button)
    bar.append(button)
  }

  const message = document.createElement('span')
  message.className = 'hwp-file-bar__message'
  message.setAttribute('role', 'status')
  message.setAttribute('aria-live', 'polite')
  bar.append(message)

  const refresh = () => {
    const ready = editorReady(api)
    for (const [id, button] of buttons) {
      let enabled = ready
      if (enabled) {
        try {
          enabled = api.isEnabled(id) !== false
        } catch {
          enabled = true
        }
      }
      button.disabled = !enabled
    }
  }
  refresh()
  setInterval(refresh, 1000)

  let messageTimer = 0
  const say = (text) => {
    message.textContent = text
    clearTimeout(messageTimer)
    messageTimer = setTimeout(() => {
      message.textContent = ''
    }, 4000)
  }

  function run(apiRef, id, button) {
    message.textContent = ''
    button.blur()
    if (!editorReady(apiRef)) {
      say(PENDING_TEXT)
      refresh()
      return
    }
    try {
      const result = apiRef.execute(id, undefined, { allowDialog: true })
      if (result && result.ok === false) {
        if (result.reason === 'needs-dialog') return
        say(result.message || `실행할 수 없습니다: ${id}`)
      }
    } catch (error) {
      say(`실행하지 못했습니다: ${error && error.message ? error.message : error}`)
    }
    refresh()
  }

  return bar
}

function mount() {
  if (isEmbed()) return
  if (document.getElementById('hwp-file-bar')) return
  const root = document.getElementById('studio-root')
  if (!root) return
  const api = automation()
  if (!api) {
    // the studio boots as a module script; wait for its public surface
    if (!document.__hwpBarWaiting) {
      document.__hwpBarWaiting = true
      const started = Date.now()
      const timer = setInterval(() => {
        const ready = automation()
        if (ready) {
          clearInterval(timer)
          mount()
        } else if (Date.now() - started > 60000) {
          clearInterval(timer)
          console.warn('[hwp-web] 편집기 자동화 표면을 찾지 못해 파일 바를 띄우지 않았습니다.')
        }
      }, 150)
    }
    return
  }
  const bar = buildBar(api)
  root.insertBefore(bar, root.firstChild)
  document.documentElement.classList.add('hwp-web-shell')
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount, { once: true })
} else {
  mount()
}

window.addEventListener('load', mount)
