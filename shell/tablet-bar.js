/**
 * HWP 웹 편집기 — 상단 파일 바와 시트(드라이브 문서함·계정·설정).
 *
 * 편집기(rhwp-studio)는 그대로 두고, 스튜디오의 공개 표면으로만 이야기한다.
 *  - 명령: window.rhwpStudio.automation (메뉴·단축키와 같은 CommandDispatcher)
 *  - 바이트: window.rhwpStudio.host (드라이브 문서 열기·내보내기·상태·배율 — 빌드 패치가 더한다)
 *
 * 좁은 화면(≤640px)에서는 파일 바를 한 줄로 접고, 편집기 자체의 메뉴·도구 막대는
 * '도구' 시트에서 켜고 끌 수 있게 해 문서가 화면을 넓게 쓴다.
 */
import * as drive from './drive.js'

const PHONE_MAX = 640
const PENDING_TEXT = '편집기를 불러오는 중입니다…'
const SIMPLE_KEY = 'hwp-web:simple-chrome'

const PRIMARY_ACTIONS = [
  { id: 'file:open', label: '열기', title: 'HWP·HWPX·HML 파일 열기' },
  { id: 'drive:open', label: '드라이브', title: '드라이브 문서함에서 열기' },
  { id: 'file:save', label: '저장', title: '현재 이름으로 저장' },
]
const SECONDARY_ACTIONS = [
  { id: 'file:new-doc', label: '새 문서', title: '새 문서 만들기' },
  { id: 'file:save-as-hwp', label: 'HWP 저장', title: 'HWP 형식(.hwp)으로 저장' },
  { id: 'file:save-as-hwpx', label: 'HWPX 저장', title: 'HWPX 형식(.hwpx)으로 저장' },
]

let automationApi = null
let barMessage = null
let barDocLabel = null
let accountButton = null
/** 드라이브에서 열었거나 드라이브에 저장한 문서 — 덮어쓰기 대상 */
let currentDriveFile = null

// ─────────────────────────────────────────────────────────────
// 공통 도우미
// ─────────────────────────────────────────────────────────────

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'html') node.innerHTML = value
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value)
    } else if (value === true) node.setAttribute(key, '')
    else node.setAttribute(key, value)
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function isEmbed() {
  try {
    return new URLSearchParams(location.search).get('chrome') === 'embed'
  } catch {
    return false
  }
}

function isPhone() {
  return window.matchMedia(`(max-width: ${PHONE_MAX}px)`).matches
}

/**
 * 편집기 크롬을 접어 둘 화면인가 — 세로로 긴 휴대폰(≤640px)이거나, 가로로 든 휴대폰처럼
 * 세로가 짧은 화면. 태블릿·데스크톱은 해당하지 않는다.
 */
function isCompactViewport() {
  return window.matchMedia(
    `(max-width: ${PHONE_MAX}px), (max-height: 520px) and (pointer: coarse)`,
  ).matches
}

function studio() {
  return window.rhwpStudio || null
}

function host() {
  const studioRef = studio()
  return studioRef && studioRef.host ? studioRef.host : null
}

function automation() {
  const studioRef = studio()
  const api = studioRef && studioRef.automation
  return api && typeof api.execute === 'function' ? api : null
}

/** 편집기가 문서를 들고 있는가 — 저장은 문서가 있어야 가능하다. */
function editorReady() {
  if (!document.querySelector('#scroll-content canvas')) return false
  if (host()) return true
  if (!automationApi) return false
  try {
    return automationApi.isEnabled('file:save') !== false
  } catch {
    return true
  }
}

function say(text, ttl = 4000) {
  if (!barMessage) return
  barMessage.textContent = text
  clearTimeout(say.timer)
  say.timer = setTimeout(() => {
    barMessage.textContent = ''
  }, ttl)
}

function docLabel() {
  try {
    const state = host() && host().state()
    return (state && state.fileName) || document.title || '문서'
  } catch {
    return document.title || '문서'
  }
}

function isDirty() {
  try {
    const state = host() && host().state()
    return Boolean(state && state.dirty)
  } catch {
    return false
  }
}

function documentName() {
  const name = docLabel()
  return name && name.trim() ? name.trim() : 'document.hwp'
}

function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(String(name || ''))
  return match ? match[1].toLowerCase() : 'hwp'
}

function runCommand(id, params) {
  if (!automationApi) return false
  if (!editorReady()) {
    say(PENDING_TEXT)
    return false
  }
  try {
    const result = automationApi.execute(id, params, { allowDialog: true })
    if (result && result.ok === false) {
      if (result.reason === 'needs-dialog') return true
      say(result.message || `실행할 수 없습니다: ${id}`)
      return false
    }
    return true
  } catch (error) {
    if (id.startsWith('ext:hwp-web')) {
      const message = error && error.message ? error.message : String(error)
      console.warn(`[hwp-web] ${id}: ${message}`)
    }
    say(`실행하지 못했습니다: ${error && error.message ? error.message : error}`)
    return false
  }
}

// ─────────────────────────────────────────────────────────────
// 시트 (바텀 시트 / 가운데 대화상자)
// ─────────────────────────────────────────────────────────────

let sheetLayer = null

function sheetLayerNode() {
  if (sheetLayer && document.body.contains(sheetLayer)) return sheetLayer
  sheetLayer = el('div', { class: 'hwp-sheet-layer', hidden: true })
  sheetLayer.addEventListener('click', (event) => {
    if (event.target === sheetLayer) closeSheet()
  })
  document.body.append(sheetLayer)
  return sheetLayer
}

let sheetCloseHandler = null

export function closeSheet() {
  if (!sheetLayer) return
  sheetLayer.hidden = true
  sheetLayer.replaceChildren()
  if (sheetCloseHandler) {
    const handler = sheetCloseHandler
    sheetCloseHandler = null
    handler()
  }
}

/**
 * 시트를 연다.
 * @param {{title: string, content: Node, actions?: Node[], onClose?: Function, wide?: boolean}} options
 */
function openSheet(options) {
  const layer = sheetLayerNode()
  if (sheetCloseHandler) {
    const previous = sheetCloseHandler
    sheetCloseHandler = null
    previous()
  }
  const closeButton = el('button', {
    type: 'button',
    class: 'hwp-sheet__close',
    'aria-label': '닫기',
    text: '✕',
    onclick: () => closeSheet(),
  })
  const header = el(
    'div',
    { class: 'hwp-sheet__header' },
    el('h2', { class: 'hwp-sheet__title', text: options.title }),
    closeButton,
  )
  const body = el('div', { class: 'hwp-sheet__body' }, options.content)
  const footer = options.actions && options.actions.length
    ? el('div', { class: 'hwp-sheet__footer' }, options.actions)
    : null
  const sheet = el(
    'div',
    { class: `hwp-sheet${options.wide ? ' is-wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
    header,
    body,
    footer,
  )
  layer.replaceChildren(el('div', { class: 'hwp-sheet__backdrop' }), sheet)
  layer.hidden = false
  sheetCloseHandler = options.onClose || null
  // 첫 입력칸이 있으면 거기로, 없으면 시트 자체로 초점을 옮긴다(목록 첫 줄에 테두리가 남지 않게)
  const focusable = sheet.querySelector('input, select')
  setTimeout(() => {
    if (focusable) focusable.focus({ preventScroll: true })
    else {
      sheet.tabIndex = -1
      sheet.focus({ preventScroll: true })
    }
  }, 60)
  return sheet
}

function sheetButton(label, onClick, kind = '') {
  return el('button', {
    type: 'button',
    class: `hwp-btn${kind ? ` hwp-btn--${kind}` : ''}`,
    text: label,
    onclick: onClick,
  })
}

function spinnerRow(text) {
  return el(
    'div',
    { class: 'hwp-row hwp-row--muted' },
    el('span', { class: 'hwp-spinner', 'aria-hidden': 'true' }),
    el('span', { text }),
  )
}

// ─────────────────────────────────────────────────────────────
// 파일 바
// ─────────────────────────────────────────────────────────────

function buildBar(api) {
  const bar = el('div', {
    id: 'hwp-file-bar',
    class: 'hwp-file-bar',
    role: 'toolbar',
    'aria-label': '파일',
  })

  const menuButton = el('button', {
    type: 'button',
    class: 'hwp-file-bar__icon hwp-file-bar__menu',
    title: '메뉴',
    'aria-label': '메뉴',
    text: '☰',
    onclick: () => openMenuSheet(),
  })

  const brand = el('span', { class: 'hwp-file-bar__brand', text: 'HWP' })

  barDocLabel = el('span', {
    class: 'hwp-file-bar__doc',
    title: '지금 편집 중인 문서',
    text: documentName(),
  })

  const buttons = new Map()
  const buttonGroup = el('div', { class: 'hwp-file-bar__buttons' })

  const addButton = (action, secondary) => {
    const button = el('button', {
      type: 'button',
      class: `hwp-file-bar__button${action.id === 'file:open' ? ' is-primary' : ''}${
        secondary ? ' is-secondary' : ''
      }`,
      title: action.title,
      text: action.label,
      dataset: { cmd: action.id },
    })
    button.addEventListener('click', () => {
      button.blur()
      if (action.id === 'drive:open') openDriveSheet({ mode: 'open' })
      else runCommand(action.id)
    })
    buttons.set(action.id, button)
    buttonGroup.append(button)
  }

  PRIMARY_ACTIONS.forEach((action) => addButton(action, false))
  SECONDARY_ACTIONS.forEach((action) => addButton(action, true))

  barMessage = el('span', {
    class: 'hwp-file-bar__message',
    role: 'status',
    'aria-live': 'polite',
  })

  accountButton = el('button', {
    type: 'button',
    class: 'hwp-file-bar__account',
    title: '드라이브 계정',
    onclick: () => openAccountSheet(),
  })
  updateAccountButton()

  bar.append(menuButton, brand, barDocLabel, buttonGroup, barMessage, accountButton)

  const refresh = () => {
    const ready = editorReady()
    for (const [id, button] of buttons) {
      let enabled = ready
      if (enabled && id.startsWith('file:')) {
        try {
          enabled = api.isEnabled(id) !== false
        } catch {
          enabled = true
        }
      }
      button.disabled = !enabled
    }
    menuButton.disabled = false
    const label = documentName()
    if (barDocLabel && barDocLabel.textContent !== label) barDocLabel.textContent = label
    bar.classList.toggle('is-dirty', isDirty())
  }
  refresh()
  setInterval(refresh, 900)

  return bar
}

function updateAccountButton() {
  if (!accountButton) return
  const user = drive.currentUser()
  accountButton.textContent = user ? (user.name || user.id).slice(0, 1) : '👤'
  accountButton.title = user ? `${user.name || user.id} (${user.id}) — 계정` : '드라이브 로그인'
  accountButton.classList.toggle('is-signed-in', Boolean(user))
}

// ─────────────────────────────────────────────────────────────
// 메뉴 시트
// ─────────────────────────────────────────────────────────────

function openMenuSheet() {
  const content = el('div', { class: 'hwp-menu' })
  const item = (label, hint, onClick) =>
    el(
      'button',
      { type: 'button', class: 'hwp-menu__item', onclick: () => { closeSheet(); onClick() } },
      el('span', { class: 'hwp-menu__label', text: label }),
      hint ? el('span', { class: 'hwp-menu__hint', text: hint }) : null,
    )

  content.append(
    item('새 문서', 'Alt+N', () => runCommand('file:new-doc')),
    item('열기 (내 기기)', 'HWP·HWPX·HML', () => runCommand('file:open')),
    item('드라이브에서 열기', drive.currentUser() ? '연구소 문서함' : '로그인 필요', () =>
      openDriveSheet({ mode: 'open' })),
    el('div', { class: 'hwp-menu__sep' }),
    item('저장 (내 기기)', '다운로드', () => runCommand('file:save')),
    item('HWP 저장', '.hwp 내려받기', () => runCommand('file:save-as-hwp')),
    item('HWPX 저장', '.hwpx 내려받기', () => runCommand('file:save-as-hwpx')),
    item('드라이브에 저장', drive.currentUser() ? '덮어쓰기·새 파일' : '로그인 필요', () =>
      saveToDrive()),
    el('div', { class: 'hwp-menu__sep' }),
    item('화면 맞춤', `지금 ${zoomPercent()}%`, () => {
      runCommand('view:zoom-fit-width')
      say('폭에 맞췄습니다.')
    }),
    item('100%로 보기', '', () => {
      setZoom(1)
      say('100%로 보았습니다.')
    }),
    item(isSimple() ? '편집 메뉴·도구 보이기' : '편집 메뉴·도구 접기', '', () => {
      setSimple(!isSimple())
    }),
    item('드라이브 계정', drive.currentUser() ? `${drive.currentUser().id}` : '로그인', () =>
      openAccountSheet()),
    item('설정', '드라이브 주소', () => openSettingsSheet()),
  )

  openSheet({ title: '메뉴', content })
}

function zoomPercent() {
  try {
    const value = host() && host().zoom ? host().zoom.get() : null
    return value ? Math.round(value * 100) : 100
  } catch {
    return 100
  }
}

function setZoom(value) {
  try {
    if (host() && host().zoom) host().zoom.set(value)
  } catch {
    /* 편집기가 아직 준비되지 않음 */
  }
}

// ─────────────────────────────────────────────────────────────
// 로그인 · 계정
// ─────────────────────────────────────────────────────────────

function openLoginSheet({ next } = {}) {
  const idInput = el('input', {
    type: 'text',
    class: 'hwp-input',
    name: 'id',
    placeholder: '아이디',
    autocomplete: 'username',
    autocapitalize: 'none',
    spellcheck: 'false',
  })
  const pwInput = el('input', {
    type: 'password',
    class: 'hwp-input',
    name: 'pw',
    placeholder: '비밀번호',
    autocomplete: 'current-password',
  })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })
  const form = el(
    'form',
    {
      class: 'hwp-form',
      onsubmit: async (event) => {
        event.preventDefault()
        const id = idInput.value.trim()
        const pw = pwInput.value
        if (!id || !pw) {
          status.textContent = '아이디와 비밀번호를 입력해 주세요.'
          status.className = 'hwp-row hwp-row--error'
          return
        }
        submit.disabled = true
        status.className = 'hwp-row hwp-row--muted'
        status.replaceChildren(spinnerRow('로그인하는 중…'))
        try {
          const result = await drive.login(id, pw)
          updateAccountButton()
          closeSheet()
          say(`${result.user.name || result.user.id} 님으로 로그인했습니다.`)
          if (next) next(result)
        } catch (error) {
          status.className = 'hwp-row hwp-row--error'
          status.textContent = error.message || '로그인하지 못했습니다.'
        } finally {
          submit.disabled = false
        }
      },
    },
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '아이디' }), idInput),
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '비밀번호' }), pwInput),
    status,
  )

  const submit = sheetButton('로그인', () => form.requestSubmit(), 'primary')
  submit.classList.add('hwp-btn--block')
  form.append(submit)

  openSheet({
    title: '드라이브 로그인',
    content: el(
      'div',
      {},
      el('p', {
        class: 'hwp-note',
        text: '연구실 공유문서함(S&R_HWP_공유문서함)에 들어가려면 연구실에서 받은 아이디로 로그인하세요. 로그인 상태는 이 기기에 남습니다.',
      }),
      form,
    ),
  })
}

function openAccountSheet() {
  const user = drive.currentUser()
  if (!user) {
    openLoginSheet()
    return
  }
  const content = el('div', { class: 'hwp-stack' })
  content.append(
    el(
      'div',
      { class: 'hwp-account' },
      el('div', { class: 'hwp-account__avatar', text: (user.name || user.id).slice(0, 1) }),
      el(
        'div',
        {},
        el('div', { class: 'hwp-account__name', text: user.name || user.id }),
        el('div', { class: 'hwp-account__id', text: `${user.id} · ${user.role === 'admin' ? '관리자' : '연구원'}` }),
      ),
    ),
  )

  content.append(
    el('div', { class: 'hwp-menu__sep' }),
    passwordSection(),
  )

  if (user.role === 'admin') content.append(usersSection())

  const actions = [sheetButton('로그아웃', async () => {
    await drive.logout()
    currentDriveFile = null
    updateAccountButton()
    closeSheet()
    say('로그아웃했습니다.')
  })]

  openSheet({ title: '드라이브 계정', content, actions })
}

function passwordSection() {
  const oldInput = el('input', { type: 'password', class: 'hwp-input', placeholder: '현재 비밀번호', autocomplete: 'current-password' })
  const newInput = el('input', { type: 'password', class: 'hwp-input', placeholder: '새 비밀번호 (6자 이상)', autocomplete: 'new-password' })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })
  const button = sheetButton('비밀번호 변경', async () => {
    const oldPw = oldInput.value
    const newPw = newInput.value
    if (!oldPw || !newPw) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = '현재 비밀번호와 새 비밀번호를 입력해 주세요.'
      return
    }
    button.disabled = true
    status.className = 'hwp-row hwp-row--muted'
    status.textContent = '바꾸는 중…'
    try {
      await drive.changePassword(oldPw, newPw)
      oldInput.value = ''
      newInput.value = ''
      status.className = 'hwp-row hwp-row--ok'
      status.textContent = '비밀번호를 바꿨습니다.'
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || '바꾸지 못했습니다.'
    } finally {
      button.disabled = false
    }
  })
  return el(
    'details',
    { class: 'hwp-details' },
    el('summary', { text: '비밀번호 변경' }),
    el(
      'div',
      { class: 'hwp-stack' },
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '현재' }), oldInput),
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '새 비밀번호' }), newInput),
      button,
      status,
    ),
  )
}

function usersSection() {
  const listNode = el('div', { class: 'hwp-users' }, spinnerRow('계정을 불러오는 중…'))
  const idInput = el('input', { type: 'text', class: 'hwp-input', placeholder: '새 아이디 (영문 소문자·숫자 3~24자)', autocapitalize: 'none' })
  const nameInput = el('input', { type: 'text', class: 'hwp-input', placeholder: '이름 (권찬영, 김연구 …)' })
  const pwInput = el('input', { type: 'password', class: 'hwp-input', placeholder: '비밀번호 (6자 이상)' })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })

  const refresh = async () => {
    try {
      const result = await drive.listUsers()
      listNode.replaceChildren(
        ...result.users.map((user) =>
          el(
            'div',
            { class: 'hwp-user' },
            el('span', { class: 'hwp-user__id', text: user.id }),
            el('span', { class: 'hwp-user__name', text: user.name || '' }),
            el('span', { class: 'hwp-user__role', text: user.role === 'admin' ? '관리자' : '연구원' }),
            el('button', {
              type: 'button',
              class: 'hwp-link',
              text: '비번 초기화',
              onclick: async () => {
                const next = window.prompt(`${user.id} 님의 새 비밀번호 (6자 이상)`, '')
                if (!next) return
                try {
                  await drive.resetPassword({ id: user.id, pw: next })
                  status.className = 'hwp-row hwp-row--ok'
                  status.textContent = `${user.id} 님의 비밀번호를 바꿨습니다.`
                } catch (error) {
                  status.className = 'hwp-row hwp-row--error'
                  status.textContent = error.message || '바꾸지 못했습니다.'
                }
              },
            }),
          ),
        ),
      )
    } catch (error) {
      listNode.replaceChildren(el('div', { class: 'hwp-row hwp-row--error', text: error.message || '계정을 불러오지 못했습니다.' }))
    }
  }
  void refresh()

  const addButton = sheetButton('계정 추가', async () => {
    addButton.disabled = true
    status.className = 'hwp-row hwp-row--muted'
    status.textContent = '추가하는 중…'
    try {
      await drive.addUser({
        id: idInput.value.trim(),
        name: nameInput.value.trim(),
        pw: pwInput.value,
        role: 'member',
      })
      idInput.value = ''
      nameInput.value = ''
      pwInput.value = ''
      status.className = 'hwp-row hwp-row--ok'
      status.textContent = '계정을 추가했습니다.'
      void refresh()
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || '추가하지 못했습니다.'
    } finally {
      addButton.disabled = false
    }
  })

  return el(
    'details',
    { class: 'hwp-details' },
    el('summary', { text: '계정 관리 (관리자)' }),
    el(
      'div',
      { class: 'hwp-stack' },
      listNode,
      el('div', { class: 'hwp-menu__sep' }),
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '새 계정' }), idInput),
      nameInput,
      pwInput,
      addButton,
      status,
    ),
  )
}

function openSettingsSheet() {
  const input = el('input', {
    type: 'url',
    class: 'hwp-input',
    value: drive.endpointOverride(),
    placeholder: drive.BUILTIN_ENDPOINT,
    inputmode: 'url',
  })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })
  const save = sheetButton('저장', async () => {
    drive.setEndpoint(input.value.trim())
    status.className = 'hwp-row hwp-row--muted'
    status.textContent = '저장했습니다. 연결을 확인하는 중…'
    try {
      await drive.ping()
      status.className = 'hwp-row hwp-row--ok'
      status.textContent = '드라이브에 연결됩니다.'
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || '연결하지 못했습니다.'
    }
  })
  const reset = sheetButton('기본 주소로', () => {
    drive.setEndpoint('')
    input.value = ''
    status.className = 'hwp-row hwp-row--muted'
    status.textContent = '기본 주소를 씁니다.'
  })
  openSheet({
    title: '설정',
    content: el(
      'div',
      { class: 'hwp-stack' },
      el('p', { class: 'hwp-note', text: '드라이브 문서함(Apps Script 웹앱) 주소입니다. 보통은 그대로 두세요.' }),
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '웹앱 주소' }), input),
      el('div', { class: 'hwp-row' }, save, reset),
      status,
    ),
  })
}

// ─────────────────────────────────────────────────────────────
// 드라이브 문서함
// ─────────────────────────────────────────────────────────────

/**
 * @param {{mode: 'open' | 'save', folderId?: string}} options
 */
function openDriveSheet(options = { mode: 'open' }) {
  if (!drive.currentUser()) {
    openLoginSheet({ next: () => openDriveSheet(options) })
    return
  }
  const state = { mode: options.mode || 'open', folderId: options.folderId || '', trail: [] }
  const content = el('div', { class: 'hwp-drive' })
  const footer = el('div', { class: 'hwp-sheet__footer-inline' })

  const refresh = async () => {
    content.replaceChildren(spinnerRow('문서함을 불러오는 중…'))
    try {
      const result = await drive.list(state.folderId)
      state.trail = result.path || []
      render(result)
    } catch (error) {
      if (error.code === 'SESSION_EXPIRED') {
        openLoginSheet({ next: () => openDriveSheet(options) })
        return
      }
      content.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || '문서함을 불러오지 못했습니다.' }),
        el('div', { class: 'hwp-row' }, sheetButton('다시 시도', () => void refresh())),
      )
    }
  }

  const render = (result) => {
    const parts = []

    // 경로(빵 부스러기)
    const crumbs = el('div', { class: 'hwp-crumbs' })
    const crumbNodes = []
    state.trail.forEach((folder, index) => {
      crumbNodes.push(
        el('button', {
          type: 'button',
          class: 'hwp-crumb',
          text: folder.name,
          onclick: () => {
            state.folderId = index === 0 ? '' : folder.id
            void refresh()
          },
        }),
      )
      if (index < state.trail.length - 1) {
        crumbNodes.push(el('span', { class: 'hwp-crumb__sep', text: '›' }))
      }
    })
    crumbs.append(...crumbNodes)
    parts.push(crumbs)

    if (state.mode === 'save') {
      parts.push(
        el(
          'div',
          { class: 'hwp-row hwp-row--muted hwp-row--between' },
          el('span', { text: `이 폴더: ${result.folder.name}` }),
          sheetButton('이 폴더에 저장', () => saveNewInto(result.folder.id), 'primary'),
        ),
      )
    }

    if (result.folders.length > 0) {
      const folderList = el('div', { class: 'hwp-filelist' })
      for (const folder of result.folders) {
        folderList.append(
          el(
            'button',
            {
              type: 'button',
              class: 'hwp-file',
              onclick: () => {
                state.folderId = folder.id
                void refresh()
              },
            },
            el('span', { class: 'hwp-file__icon', text: '📁' }),
            el('span', { class: 'hwp-file__name', text: folder.name }),
            el('span', { class: 'hwp-file__meta', text: '폴더' }),
          ),
        )
      }
      parts.push(folderList)
    }

    if (result.files.length === 0) {
      if (result.folders.length === 0) {
        parts.push(
          el('div', {
            class: 'hwp-empty',
            text: '이 폴더에 HWP·HWPX 문서가 없습니다. 편집한 문서를 저장하면 여기에 쌓입니다.',
          }),
        )
      }
    } else {
      const fileList = el('div', { class: 'hwp-filelist' })
      for (const file of result.files) {
        fileList.append(
          el(
            'div',
            { class: `hwp-file${currentDriveFile && currentDriveFile.id === file.id ? ' is-current' : ''}` },
            el(
              'button',
              {
                type: 'button',
                class: 'hwp-file__open',
                onclick: () => openDriveFile(file),
              },
              el('span', { class: 'hwp-file__icon', text: extensionOf(file.name) === 'hwpx' ? '📄' : '📝' }),
              el(
                'span',
                { class: 'hwp-file__text' },
                el('span', { class: 'hwp-file__name', text: file.name }),
                el('span', {
                  class: 'hwp-file__meta',
                  text: [drive.formatSize(file.size), drive.formatTime(file.modifiedTime)]
                    .filter(Boolean)
                    .join(' · '),
                }),
              ),
            ),
            el('button', {
              type: 'button',
              class: 'hwp-file__link',
              title: '드라이브 링크 복사',
              text: '링크',
              onclick: async (event) => {
                event.stopPropagation()
                await copyDriveLink(file)
              },
            }),
          ),
        )
      }
      parts.push(fileList)
    }

    content.replaceChildren(...parts)
  }

  const saveNewInto = (folderId) => {
    closeSheet()
    saveToDrive({ folderId })
  }

  const openDriveFile = async (file) => {
    if (isDirty()) {
      askBeforeReplace(() => loadDriveFile(file))
      return
    }
    await loadDriveFile(file)
  }

  const loadDriveFile = async (file) => {
    content.replaceChildren(spinnerRow(`${file.name} 여는 중…`))
    try {
      const { bytes } = await drive.readFile(file.id)
      const api = host()
      if (!api) throw new Error('편집기가 준비되지 않았습니다.')
      const opened = await openDocumentBytes(api, bytes, file.name)
      if (!opened) throw new Error('문서를 여는 데 실패했습니다. 다시 시도해 주세요.')
      currentDriveFile = { id: file.id, name: file.name, folderId: state.folderId || '' }
      closeSheet()
      say(`${file.name} 을(를) 드라이브에서 열었습니다.`)
      setTimeout(() => {
        if (isPhone()) runCommand('view:zoom-fit-width')
      }, 1200)
    } catch (error) {
      content.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || '파일을 열지 못했습니다.' }),
        el('div', { class: 'hwp-row' }, sheetButton('돌아가기', () => void refresh())),
      )
    }
  }

  footer.append(
    sheetButton('새로 고침', () => void refresh()),
    state.mode === 'open'
      ? sheetButton('드라이브에 저장', () => { closeSheet(); saveToDrive() }, 'primary')
      : null,
  )

  openSheet({
    title: '드라이브 문서함',
    content: el('div', {}, content, footer),
    wide: true,
  })
  void refresh()
}

async function copyDriveLink(file) {
  try {
    const result = await drive.linkFor(file.id)
    const copied = await copyText(result.url)
    say(copied ? '드라이브 링크를 복사했습니다.' : result.url, 6000)
  } catch (error) {
    say(error.message || '링크를 가져오지 못했습니다.')
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = el('textarea', { style: 'position:fixed;opacity:0;top:0;left:0', text })
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}

/** 저장하지 않은 변경이 있을 때: 드라이브 저장 / 버리기 / 취소 */
function askBeforeReplace(onDiscard) {
  const content = el(
    'div',
    { class: 'hwp-stack' },
    el('p', { class: 'hwp-note', text: '지금 문서에 저장하지 않은 변경이 있습니다. 어떻게 할까요?' }),
  )
  const answer = (action) => async () => {
    if (action === 'cancel') {
      closeSheet()
      return
    }
    if (action === 'discard') {
      closeSheet()
      onDiscard()
      return
    }
    closeSheet()
    saveToDrive({
      after: () => onDiscard(),
    })
  }
  openSheet({
    title: '저장하지 않은 변경',
    content,
    actions: [
      sheetButton('취소', answer('cancel')),
      sheetButton('저장하지 않고 열기', answer('discard')),
      sheetButton('드라이브에 저장하고 열기', answer('save'), 'primary'),
    ],
  })
}

// ─────────────────────────────────────────────────────────────
// 드라이브에 저장
// ─────────────────────────────────────────────────────────────

/**
 * @param {{after?: Function, folderId?: string}} options
 */
function saveToDrive(options = {}) {
  if (!drive.currentUser()) {
    openLoginSheet({ next: () => saveToDrive(options) })
    return
  }
  if (!editorReady()) {
    say(PENDING_TEXT)
    return
  }
  const opened = currentDriveFile
  const defaultName = opened ? opened.name : documentName()
  const defaultFormat = extensionOf(defaultName) === 'hwpx' ? 'hwpx' : 'hwp'

  const nameInput = el('input', { type: 'text', class: 'hwp-input', value: defaultName })
  const formatSelect = el(
    'select',
    { class: 'hwp-input' },
    el('option', { value: 'hwp', text: 'HWP (.hwp)' }),
    el('option', { value: 'hwpx', text: 'HWPX (.hwpx)' }),
  )
  formatSelect.value = defaultFormat
  const status = el('div', { class: 'hwp-row hwp-row--muted' })

  const withExtension = (name, format) => {
    const base = String(name || '').replace(/\.(hwp|hwpx|hml)$/i, '')
    return `${base || '무제'}.${format}`
  }

  const save = async ({ mode, folderId }) => {
    const format = formatSelect.value
    const name = withExtension(nameInput.value, format)
    const bytes = host() && host().exportBytes ? host().exportBytes(format) : null
    if (!bytes || bytes.length === 0) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = '문서를 내보내지 못했습니다.'
      return
    }
    const sheet = sheetLayer && sheetLayer.querySelector('.hwp-sheet')
    if (sheet) sheet.classList.add('is-busy')
    status.className = 'hwp-row hwp-row--muted'
    status.replaceChildren(spinnerRow(`드라이브에 저장하는 중… (${drive.formatSize(bytes.length)})`))
    try {
      const result = await drive.saveBytes({
        fileId: mode === 'overwrite' ? opened && opened.id : '',
        folderId: folderId || (opened && opened.folderId) || '',
        name,
        mimeType: format === 'hwpx' ? 'application/hwp+zip' : format === 'hml' ? 'application/xml' : 'application/x-hwp',
        bytes,
        mode,
      })
      currentDriveFile = {
        id: result.file.id,
        name: result.file.name,
        folderId: folderId || (opened && opened.folderId) || '',
      }
      try {
        studio().notifySaved(result.file.name)
      } catch {
        /* 이름만 갱신 */
      }
      closeSheet()
      showSaved(result)
      if (options.after) setTimeout(() => options.after(), 400)
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || '드라이브에 저장하지 못했습니다.'
    } finally {
      if (sheet) sheet.classList.remove('is-busy')
    }
  }

  const content = el(
    'div',
    { class: 'hwp-stack' },
    opened
      ? el('p', {
          class: 'hwp-note',
          text: `지금 문서는 드라이브의 “${opened.name}” 파일입니다. 덮어쓰면 드라이브에 이전 버전이 남습니다.`,
        })
      : el('p', {
          class: 'hwp-note',
          text: '연구실 공유문서함(S&R_HWP_공유문서함)에 저장합니다. 폴더를 고르려면 “폴더 고르기”를 누르세요.',
        }),
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '파일 이름' }), nameInput),
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '형식' }), formatSelect),
    status,
  )

  const actions = [
    sheetButton('취소', () => closeSheet()),
    opened
      ? sheetButton('새 파일로 저장', () =>
          save({ mode: 'new', folderId: options.folderId || opened.folderId }))
      : null,
    sheetButton('폴더 고르기', () => {
      closeSheet()
      openDriveSheet({ mode: 'save', folderId: options.folderId })
    }),
    opened
      ? sheetButton('덮어쓰기 (새 버전)', () => save({ mode: 'overwrite' }), 'primary')
      : sheetButton('저장', () => save({ mode: 'new', folderId: options.folderId }), 'primary'),
  ].filter(Boolean)

  openSheet({ title: '드라이브에 저장', content, actions })
}

function showSaved(result) {
  const file = result.file
  const content = el(
    'div',
    { class: 'hwp-stack' },
    el('p', { class: 'hwp-note hwp-note--ok', text: `“${file.name}”을(를) 드라이브에 저장했습니다.` }),
    el('div', { class: 'hwp-row' }, sheetButton('공유 링크 복사', () => void copyDriveLink(file))),
    el('p', {
      class: 'hwp-note',
      text: '연구원은 드라이브 앱이나 이 웹앱의 ‘드라이브’에서 같은 파일을 열 수 있습니다.',
    }),
  )
  openSheet({ title: '저장 완료', content, actions: [sheetButton('확인', () => closeSheet(), 'primary')] })
}

/**
 * 드라이브에서 받은 바이트로 문서를 연다.
 *
 * 편집기는 첫 화면에서 빈 문서를 스스로 만드는 중일 수 있고, 그 생성이 우리 열기를
 * 덮어쓰는 경우가 드물게 있다(휴대폰에서 첫 로드 직후). 그래서 문서 이름이 실제로
 * 바뀌었는지 보고, 안 바뀌었으면 한 번 더 연다.
 */
async function openDocumentBytes(api, bytes, fileName, attempts = 2) {
  const target = String(fileName || '')
  const loaded = () => {
    try {
      const state = api.state()
      return Boolean(state && state.fileName === target && state.pageCount > 0)
    } catch {
      return false
    }
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    api.openBytes(bytes, target, { skipUnsavedGuard: true })
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      if (loaded()) return true
    }
  }
  return false
}

// ─────────────────────────────────────────────────────────────
// 좁은 화면: 편집기 크롬 접기 + 두 손가락 배율
// ─────────────────────────────────────────────────────────────

function simpleChromeEnabled() {
  try {
    const saved = localStorage.getItem(SIMPLE_KEY)
    if (saved === '1') return true
    if (saved === '0') return false
  } catch {
    /* ignore */
  }
  return isCompactViewport()
}

function isSimple() {
  return document.documentElement.classList.contains('hwp-simple')
}

function setSimple(value) {
  document.documentElement.classList.toggle('hwp-simple', Boolean(value))
  try {
    localStorage.setItem(SIMPLE_KEY, value ? '1' : '0')
  } catch {
    /* ignore */
  }
  // 접었다 펴면 문서 영역이 바뀌므로 폭 맞춤을 다시 잡아 준다
  if (isPhone()) setTimeout(() => runCommand('view:zoom-fit-width'), 120)
}

function installPinchZoom() {
  const container = document.getElementById('scroll-container')
  if (!container) return
  let start = null
  const distance = (touches) => {
    const dx = touches[0].clientX - touches[1].clientX
    const dy = touches[0].clientY - touches[1].clientY
    return Math.hypot(dx, dy)
  }
  container.addEventListener(
    'touchstart',
    (event) => {
      if (event.touches.length !== 2) {
        start = null
        return
      }
      const api = host()
      if (!api || !api.zoom) return
      start = { distance: distance(event.touches), zoom: api.zoom.get() }
    },
    { passive: true },
  )
  container.addEventListener(
    'touchmove',
    (event) => {
      if (!start || event.touches.length !== 2) return
      const api = host()
      if (!api || !api.zoom) return
      event.preventDefault()
      const ratio = distance(event.touches) / (start.distance || 1)
      const next = Math.min(4, Math.max(0.1, start.zoom * ratio))
      api.zoom.set(Math.round(next * 100) / 100)
    },
    { passive: false },
  )
  const end = () => {
    start = null
  }
  container.addEventListener('touchend', end, { passive: true })
  container.addEventListener('touchcancel', end, { passive: true })
}

// ─────────────────────────────────────────────────────────────
// 시작
// ─────────────────────────────────────────────────────────────

function mount() {
  if (isEmbed()) return
  if (document.getElementById('hwp-file-bar')) return
  const root = document.getElementById('studio-root')
  if (!root) return
  const api = automation()
  if (!api) {
    if (!document.__hwpBarWaiting) {
      document.__hwpBarWaiting = true
      const started = Date.now()
      const timer = setInterval(() => {
        if (automation()) {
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
  automationApi = api
  const bar = buildBar(api)
  root.insertBefore(bar, root.firstChild)
  document.documentElement.classList.add('hwp-web-shell')
  setSimple(simpleChromeEnabled())
  installPinchZoom()
  window.addEventListener('resize', () => {
    if (!isCompactViewport()) document.documentElement.classList.remove('hwp-simple')
  })
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount, { once: true })
} else {
  mount()
}

window.addEventListener('load', mount)
