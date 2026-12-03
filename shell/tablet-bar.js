/**
 * HWP 웹 편집기 — 상단 파일 바와 시트(드라이브 문서함·서명·문구·계정·설정).
 *
 * 편집기(rhwp-studio)는 그대로 두고, 스튜디오의 공개 표면으로만 이야기한다.
 *  - 명령: window.rhwpStudio.automation (메뉴·단축키와 같은 CommandDispatcher)
 *  - 바이트: window.rhwpStudio.host (드라이브 문서 열기·내보내기·상태·배율·커서 삽입 — 빌드 패치가 더한다)
 *
 * 좁은 화면(≤640px)에서는 파일 바를 한 줄로 접고, 편집기 자체의 메뉴·도구 막대는
 * '도구' 시트에서 켜고 끌 수 있게 해 문서가 화면을 넓게 쓴다.
 */
import * as drive from './drive.js'
import { exportCurrentDocx, downloadBytes } from './docx-export.js'

const PHONE_MAX = 640
const PENDING_TEXT = '편집기를 불러오는 중입니다…'
const SIMPLE_KEY = 'hwp-web:simple-chrome'
const SIGNATURE_KEY = 'hwp-web:signature'
const PHRASES_KEY = 'hwp-web:phrases'
const STAMPS_KEY = 'hwp-web:stamps'
const STAMP_NAME_KEY = 'hwp-web:stamp-name'
const STAMP_SIZE_KEY = 'hwp-web:stamp-size'
const DIFF_SPACE_KEY = 'hwp-web:diff-ignore-space'
/** S&R Lab 브랜드 — 로고는 build가 shell/brand/로 함께 내보낸다. */
const BRAND = {
  name: 'S&R Lab 문서실',
  logo: new URL('./brand/logo-96.png', import.meta.url).href,
}
/** 새 문서 시트에 놓는 연구실 기본 서식 — 파일은 shell/templates/에 있다. */
const TEMPLATES = [
  { file: '', label: '빈 문서', hint: 'A4 · 기본 서식', mark: '＋' },
  { file: 'srlab-gongmun.hwpx', label: 'S&R Lab 공문·보고서', hint: '제목 · 수신 · 본문 · 발신', mark: '文' },
  { file: 'srlab-meeting.hwpx', label: '회의록', hint: '일시 · 참석 · 안건 · 결정', mark: '議' },
  { file: 'srlab-consult.hwpx', label: '임상전문가 자문의견서', hint: '자문 개요 · 의견 · 서명', mark: '診' },
]
/** 서명 기본 너비 — 45mm(1mm = 7200/25.4 HWPUNIT) */
const SIGNATURE_WIDTH_HU = Math.round((45 / 25.4) * 7200)

const PRIMARY_ACTIONS = [
  { id: 'file:open', label: '열기', title: 'HWP·HWPX·HML 파일 열기' },
  { id: 'drive:open', label: '드라이브', title: '드라이브 문서함에서 열기' },
  { id: 'file:save', label: '저장', title: '현재 이름으로 저장' },
]
const SECONDARY_ACTIONS = [
  { id: 'file:new-doc', label: '새 문서', title: '새 문서 만들기' },
  { id: 'file:save-as-hwp', label: 'HWP 저장', title: 'HWP 형식(.hwp)으로 저장' },
  { id: 'file:save-as-hwpx', label: 'HWPX 저장', title: 'HWPX 형식(.hwpx)으로 저장' },
  { id: 'file:print-to-pdf', label: 'PDF 저장', title: '인쇄 창에서 PDF로 저장' },
]

const DEFAULT_PHRASES = [
  { label: '소속', text: '' },
  { label: '직위', text: '' },
  { label: '성명', text: '권찬영' },
]

let automationApi = null
let barMessage = null
let barDocLabel = null
let accountButton = null
/** 드라이브에서 열었거나 드라이브에 저장한 문서 — 덮어쓰기 대상 */
let currentDriveFile = null
/** 드라이브 문서의 상태 배지 값('' | draft | review | signed) — 상단 바에 보인다. */
let currentDriveStatus = ''
let statusButton = null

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

// ── 시트 위에 또 얹는 작은 대화상자 ─────────────────────
// 이름 묻기·확인·항목 관리처럼 문서함 시트에서 이어지는 동작은 아래 시트를 닫지 않고
// 위에 겹쳐 띄운다(닫아도 문서함 목록·폴더 위치가 그대로 남는다).

let modalLayer = null
let modalCloseHandler = null

function modalLayerNode() {
  if (modalLayer && document.body.contains(modalLayer)) return modalLayer
  modalLayer = el('div', { class: 'hwp-sheet-layer hwp-modal-layer', hidden: true })
  modalLayer.addEventListener('click', (event) => {
    if (event.target === modalLayer) closeModal()
  })
  document.body.append(modalLayer)
  return modalLayer
}

function closeModal() {
  if (!modalLayer) return
  modalLayer.hidden = true
  modalLayer.replaceChildren()
  if (modalCloseHandler) {
    const handler = modalCloseHandler
    modalCloseHandler = null
    handler()
  }
}

function openModal({ title, content, actions, onClose }) {
  const layer = modalLayerNode()
  if (modalCloseHandler) {
    const previous = modalCloseHandler
    modalCloseHandler = null
    previous()
  }
  const sheet = el(
    'div',
    { class: 'hwp-sheet hwp-sheet--modal', role: 'dialog', 'aria-modal': 'true' },
    el(
      'div',
      { class: 'hwp-sheet__header' },
      el('h2', { class: 'hwp-sheet__title', text: title }),
      el('button', {
        type: 'button',
        class: 'hwp-sheet__close',
        'aria-label': '닫기',
        text: '✕',
        onclick: () => closeModal(),
      }),
    ),
    el('div', { class: 'hwp-sheet__body' }, content),
    actions && actions.length ? el('div', { class: 'hwp-sheet__footer' }, actions) : null,
  )
  layer.replaceChildren(el('div', { class: 'hwp-sheet__backdrop' }), sheet)
  layer.hidden = false
  modalCloseHandler = onClose || null
  const focusable = sheet.querySelector('input, select')
  setTimeout(() => {
    if (focusable) focusable.focus({ preventScroll: true })
  }, 50)
  return sheet
}

function spinnerRow(text) {
  return el(
    'div',
    { class: 'hwp-row hwp-row--muted' },
    el('span', { class: 'hwp-spinner', 'aria-hidden': 'true' }),
    el('span', { text }),
  )
}

/** 이름을 묻는 작은 시트 — 확인하면 입력값, 취소/닫기면 null. */
function askName({ title, value = '', label, hint, confirmLabel = '확인', placeholder = '' }) {
  return new Promise((resolve) => {
    const input = el('input', { type: 'text', class: 'hwp-input', value, placeholder })
    const status = el('div', { class: 'hwp-row hwp-row--error' })
    const submit = () => {
      const next = input.value.trim()
      if (!next) {
        status.textContent = '이름을 입력해 주세요.'
        input.focus()
        return
      }
      // 닫기 처리(onClose → resolve(null))보다 먼저 답을 확정한다
      resolve(next)
      closeModal()
    }
    const form = el(
      'form',
      {
        class: 'hwp-stack',
        onsubmit: (event) => {
          event.preventDefault()
          submit()
        },
      },
      hint ? el('p', { class: 'hwp-note', text: hint }) : null,
      el(
        'label',
        { class: 'hwp-field' },
        label ? el('span', { class: 'hwp-field__label', text: label }) : null,
        input,
      ),
      status,
    )
    openModal({
      title,
      content: form,
      actions: [
        sheetButton('취소', () => {
          closeModal()
          resolve(null)
        }),
        sheetButton(confirmLabel, submit, 'primary'),
      ],
      onClose: () => resolve(null),
    })
  })
}

/** 예/아니오를 묻는 시트 — 확인 true, 취소/닫기 false. */
function askConfirm({ title, message, confirmLabel = '확인' }) {
  return new Promise((resolve) => {
    const finish = (value) => {
      resolve(value)
      closeModal()
    }
    openModal({
      title,
      content: el('p', { class: 'hwp-note', text: message }),
      actions: [
        sheetButton('취소', () => finish(false)),
        sheetButton(confirmLabel, () => finish(true), 'primary'),
      ],
      onClose: () => resolve(false),
    })
  })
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

  const brand = el(
    'span',
    { class: 'hwp-file-bar__brand', title: BRAND.name, 'aria-label': BRAND.name },
    el('img', { class: 'hwp-file-bar__mark', src: BRAND.logo, alt: '' }),
    el('span', { class: 'hwp-file-bar__word', text: '문서실' }),
  )

  barDocLabel = el('span', {
    class: 'hwp-file-bar__doc',
    title: '지금 편집 중인 문서',
    text: documentName(),
  })

  statusButton = el('button', {
    type: 'button',
    class: 'hwp-file-bar__status hwp-badge is-empty',
    title: '지금 문서 상태',
    text: '상태',
    hidden: true,
    onclick: () => {
      if (currentDriveFile) void cycleFileStatus(currentDriveFile, () => updateStatusButton())
    },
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
      else if (action.id === 'file:new-doc') openTemplateSheet()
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

  bar.append(menuButton, brand, barDocLabel, statusButton, buttonGroup, barMessage, accountButton)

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
    ensureDocxAccept()
    const label = documentName()
    if (barDocLabel && barDocLabel.textContent !== label) barDocLabel.textContent = label
    // 다른 문서로 바뀌었으면 드라이브 문서 표시(상태·덮어쓰기 대상)를 내린다.
    if (currentDriveFile && label !== currentDriveFile.name) {
      currentDriveFile = null
      currentDriveStatus = ''
    }
    updateStatusButton()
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
  const item = (label, hint, onClick, testId) =>
    el(
      'button',
      {
        type: 'button',
        class: 'hwp-menu__item',
        dataset: testId ? { item: testId } : undefined,
        onclick: () => {
          closeSheet()
          onClick()
        },
      },
      el('span', { class: 'hwp-menu__label', text: label }),
      hint ? el('span', { class: 'hwp-menu__hint', text: hint }) : null,
    )

  content.append(
    item('새 문서', '빈 문서·연구실 서식', () => openTemplateSheet()),
    item('열기 (내 기기)', 'HWP·HWPX·HML·Word(.docx)', () => runCommand('file:open')),
    item('Word 문서 보기', '.docx 를 HWPX로 가져오기', () => pickDocxFile(), 'docx'),
    item('드라이브에서 열기', drive.currentUser() ? '문서함' : '로그인 필요', () =>
      openDriveSheet({ mode: 'open' }), 'drive-open'),
    el('div', { class: 'hwp-menu__sep' }),
    item('📄 PDF 작업실', '합치기·나누기·PDF↔Word·OCR (새 창)', () =>
      window.open('https://beanalogue.github.io/pdf-lab/', '_blank', 'noopener'), 'pdf-lab'),
    el('div', { class: 'hwp-menu__sep' }),
    item('손서명 넣기', '그려서 서명', () => openSignatureSheet(), 'signature'),
    item('도장·직인 넣기', '한 번 등록해 원탭', () => openStampSheet(), 'stamp'),
    item('자주 쓰는 문구 넣기', '소속·직위·성명', () => openPhraseSheet(), 'phrases'),
    item('버전 비교 (Diff)', '두 문서의 글자 차이', () => openDiffSheet(), 'diff'),
    item('✨ 스파크 AI', '맞춤법·톤·번역·요약 (내 API 키)', () => openSparkAiSheet(), 'spark-ai'),
    el('div', { class: 'hwp-menu__sep' }),
    item('저장 (내 기기)', '다운로드', () => runCommand('file:save')),
    item('HWP 저장', '.hwp 내려받기', () => runCommand('file:save-as-hwp')),
    item('HWPX 저장', '.hwpx 내려받기', () => runCommand('file:save-as-hwpx')),
    item('Word(.docx) 저장', 'Word 문서로 내려받기', () => void saveAsDocx(), 'docx-save'),
    item('PDF로 저장', '인쇄 창에서 PDF 선택', () => runCommand('file:print-to-pdf'), 'pdf'),
    item('드라이브에 저장', drive.currentUser() ? '덮어쓰기·새 파일' : '로그인 필요', () =>
      saveToDrive(), 'drive-save'),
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
  const rememberInput = el('input', {
    type: 'checkbox',
    name: 'remember',
    class: 'hwp-check__input',
  })
  rememberInput.checked = drive.rememberDefault()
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
          const result = await drive.login(id, pw, rememberInput.checked)
          updateAccountButton()
          closeSheet()
          say(
            rememberInput.checked
              ? `${result.user.name || result.user.id} 님으로 로그인했습니다.`
              : `${result.user.name || result.user.id} 님으로 로그인했습니다. 이 창을 닫으면 로그아웃됩니다.`,
            6000,
          )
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
    el(
      'label',
      { class: 'hwp-check' },
      rememberInput,
      el('span', { class: 'hwp-check__text', text: '로그인 유지 (30일)' }),
    ),
    el('p', {
      class: 'hwp-note',
      text: '공용 태블릿에서는 체크를 풀어 두세요. 그러면 이 탭을 닫을 때 자동으로 로그아웃됩니다.',
    }),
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
      el(
        'div',
        { class: 'hwp-brandhero' },
        el('img', { class: 'hwp-brandhero__logo', src: BRAND.logo, alt: '' }),
        el('div', { class: 'hwp-brandhero__name', text: BRAND.name }),
        el('div', { class: 'hwp-brandhero__sub', text: '연구실 공유문서함 S&R_HWP_공유문서함' }),
      ),
      el('p', {
        class: 'hwp-note',
        text: '연구실에서 받은 아이디로 로그인하세요. 내 개인 폴더와 공용폴더가 함께 보입니다.',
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
        el('div', {
          class: 'hwp-account__id',
          text: drive.sessionIsTabOnly() ? '이 탭에서만 로그인됨 (닫으면 로그아웃)' : '이 기기에 로그인 유지 중',
        }),
      ),
    ),
  )

  const folders = drive.session() || {}
  if (folders.personal) {
    content.append(
      el('div', { class: 'hwp-menu__sep' }),
      el('p', {
        class: 'hwp-note',
        text: `내 폴더: ${folders.personal.name} · 공용: ${folders.shared ? folders.shared.name : '공용폴더'}`,
      }),
    )
  }

  content.append(el('div', { class: 'hwp-menu__sep' }), passwordSection())

  if (user.role === 'admin') content.append(usersSection())

  const actions = [sheetButton('로그아웃', async () => {
    await drive.logout()
    // 공용 기기로 남기지 않는다 — 이 기기의 임시저장(복구본)도 함께 지운다.
    try {
      const api = host()
      if (api && api.autosave) await api.autosave.clear()
    } catch {
      /* ignore */
    }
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
      const me = drive.currentUser()
      listNode.replaceChildren(
        ...result.users.map((user) => {
          const protectedAccount = user.id === 'admin' || (me && user.id === me.id)
          const actions = el(
            'span',
            { class: 'hwp-user__actions' },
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
            protectedAccount
              ? null
              : el('button', {
                  type: 'button',
                  class: 'hwp-link',
                  text: user.disabled ? '다시 사용' : '비활성화',
                  onclick: async () => {
                    if (!user.disabled) {
                      const ok = await askConfirm({
                        title: '계정 비활성화',
                        message: `${user.id} 님의 로그인을 지금 막을까요? 지금 열려 있는 세션도 모두 끊깁니다. 개인 폴더의 문서는 그대로 남고, 언제든 '다시 사용'으로 되돌릴 수 있습니다.`,
                        confirmLabel: '비활성화',
                      })
                      if (!ok) return
                    }
                    try {
                      await drive.setUserActive({ id: user.id, active: Boolean(user.disabled) })
                      status.className = 'hwp-row hwp-row--ok'
                      status.textContent = user.disabled
                        ? `${user.id} 님을 다시 사용할 수 있게 했습니다.`
                        : `${user.id} 님의 로그인을 막았습니다.`
                      void refresh()
                    } catch (error) {
                      status.className = 'hwp-row hwp-row--error'
                      status.textContent = error.message || '바꾸지 못했습니다.'
                    }
                  },
                }),
            protectedAccount
              ? null
              : el('button', {
                  type: 'button',
                  class: 'hwp-link hwp-link--danger',
                  text: '삭제',
                  onclick: async () => {
                    const ok = await askConfirm({
                      title: '계정 삭제',
                      message: `${user.id} 님의 계정을 지울까요? 아이디·비밀번호가 사라지고 로그인할 수 없게 됩니다. 개인 폴더의 문서는 지우지 않습니다. 이 작업은 되돌릴 수 없습니다.`,
                      confirmLabel: '삭제',
                    })
                    if (!ok) return
                    try {
                      await drive.deleteUser({ id: user.id })
                      status.className = 'hwp-row hwp-row--ok'
                      status.textContent = `${user.id} 계정을 삭제했습니다.`
                      void refresh()
                    } catch (error) {
                      status.className = 'hwp-row hwp-row--error'
                      status.textContent = error.message || '삭제하지 못했습니다.'
                    }
                  },
                }),
          )
          return el(
            'div',
            { class: `hwp-user${user.disabled ? ' is-disabled' : ''}` },
            el('span', { class: 'hwp-user__id', text: user.id }),
            el('span', { class: 'hwp-user__name', text: user.name || '' }),
            el('span', {
              class: 'hwp-user__role',
              text: `${user.role === 'admin' ? '관리자' : '연구원'}${user.disabled ? ' · 사용 중지' : ''}`,
            }),
            actions,
          )
        }),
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
      status.textContent = '계정을 추가했습니다. 개인 폴더도 함께 만들었습니다.'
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

// ─────────────────────────────────────────────────────────────
// 새 문서 — 연구실 자주 쓰는 서식
// ─────────────────────────────────────────────────────────────

/** 새 문서 시트 — 빈 문서이거나 연구실 기본 서식 중 하나로 시작한다. */
function openTemplateSheet() {
  const start = async (tpl) => {
    try {
      const url = new URL(`./templates/${tpl.file}`, import.meta.url)
      const response = await fetch(url)
      if (!response.ok) throw new Error('서식 파일을 불러오지 못했습니다.')
      const bytes = new Uint8Array(await response.arrayBuffer())
      const api = host()
      if (!api) throw new Error('편집기가 준비되지 않았습니다.')
      const name = `${tpl.label}.hwpx`
      const opened = await openDocumentBytes(api, bytes, name)
      if (!opened) throw new Error('서식을 여는 데 실패했습니다. 다시 시도해 주세요.')
      currentDriveFile = null
      say(`‘${tpl.label}’ 서식으로 시작합니다.`, 5000)
      setTimeout(() => {
        if (isPhone()) runCommand('view:zoom-fit-width')
      }, 900)
    } catch (error) {
      say(error.message || '서식을 열지 못했습니다.', 6000)
    }
  }
  const pick = (tpl) => {
    closeSheet()
    if (!tpl.file) {
      runCommand('file:new-doc')
      return
    }
    if (isDirty()) askBeforeReplace(() => void start(tpl))
    else void start(tpl)
  }
  const content = el('div', { class: 'hwp-templates' })
  for (const tpl of TEMPLATES) {
    content.append(
      el(
        'button',
        { type: 'button', class: 'hwp-template', onclick: () => pick(tpl) },
        el('span', { class: 'hwp-template__mark', text: tpl.mark }),
        el(
          'span',
          { class: 'hwp-template__text' },
          el('span', { class: 'hwp-template__label', text: tpl.label }),
          el('span', { class: 'hwp-template__hint', text: tpl.hint }),
        ),
      ),
    )
  }
  openSheet({ title: '새 문서', content, wide: true })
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
  const state = {
    mode: options.mode || 'open',
    folderId: options.folderId || '',
    trail: [],
    result: null,
    query: '',
    searchResult: null,
    searching: false,
    searchToken: 0,
  }
  const bodyNode = el('div', { class: 'hwp-drive__body' })
  const draftsBox = el('div', { class: 'hwp-recent hwp-resume' })
  const recentBox = el('div', { class: 'hwp-recent' })
  const searchInput = el('input', {
    type: 'search',
    class: 'hwp-input hwp-drive__search',
    placeholder: '파일 이름 검색',
    autocomplete: 'off',
    dataset: { field: 'search' },
  })
  const searchStatus = el('div', { class: 'hwp-drive__search-status' })
  const content = el(
    'div',
    { class: 'hwp-drive' },
    searchInput,
    draftsBox,
    recentBox,
    searchStatus,
    bodyNode,
  )
  const footer = el('div', { class: 'hwp-sheet__footer-inline' })

  let searchTimer = null
  searchInput.addEventListener('input', () => {
    state.query = searchInput.value.trim()
    clearTimeout(searchTimer)
    if (!state.query) {
      state.searchResult = null
      state.searching = false
      state.searchToken += 1
      render()
      return
    }
    // 지금 폴더 목록에서 먼저 거른다(즉시 반응), 문서함 전체 검색은 잠시 뒤
    render()
    searchTimer = setTimeout(() => void runSearch(), 350)
  })

  const runSearch = async () => {
    const token = ++state.searchToken
    state.searching = true
    render()
    try {
      const result = await drive.search(state.query)
      if (token !== state.searchToken) return
      state.searchResult = result
    } catch (error) {
      if (token !== state.searchToken) return
      state.searchResult = { ok: false, message: error.message || '검색하지 못했습니다.', results: [] }
    } finally {
      if (token === state.searchToken) {
        state.searching = false
        render()
      }
    }
  }

  const refresh = async () => {
    bodyNode.replaceChildren(spinnerRow('문서함을 불러오는 중…'))
    try {
      const result = await drive.list(state.folderId)
      state.result = result
      state.trail = result.path || []
      refreshSidebars()
      render()
    } catch (error) {
      if (error.code === 'SESSION_EXPIRED') {
        openLoginSheet({ next: () => openDriveSheet(options) })
        return
      }
      bodyNode.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || '문서함을 불러오지 못했습니다.' }),
        state.folderId
          ? el('p', {
              class: 'hwp-note',
              text: '이 폴더는 연구실 공유문서함(S&R_HWP_공유문서함) 밖에 있어 문서실에서 열지 못합니다. 공유문서함으로 옮겨 두면 다음부터 여기서 바로 엽니다.',
            })
          : null,
        el(
          'div',
          { class: 'hwp-row' },
          sheetButton('다시 시도', () => void refresh()),
          state.folderId
            ? sheetButton('공유문서함(전체)', () => {
                state.folderId = ''
                state.trail = []
                void refresh()
              })
            : null,
        ),
      )
    }
  }

  // ── 마지막 작업 이어쓰기 (이 기기의 임시저장) ─────────────
  const restoreDraft = async (draft) => {
    const autosave = host() && host().autosave
    if (!autosave) return
    try {
      const result = await autosave.restore(draft.id)
      if (!result || !result.ok) throw new Error((result && result.message) || '복구하지 못했습니다.')
      currentDriveFile = null
      say(`‘${draft.fileName || '문서'}’ 마지막 작업을 이어서 열었습니다.`, 5000)
      setTimeout(() => {
        if (isPhone()) runCommand('view:zoom-fit-width')
      }, 900)
    } catch (error) {
      say(error.message || '복구하지 못했습니다.', 6000)
    }
  }
  const resumeDraft = (draft) => {
    closeSheet()
    if (isDirty()) askBeforeReplace(() => void restoreDraft(draft))
    else void restoreDraft(draft)
  }
  const renderDrafts = async () => {
    const autosave = host() && host().autosave
    draftsBox.hidden = true
    draftsBox.replaceChildren()
    if (!autosave || state.query) return
    let drafts = []
    try {
      drafts = await autosave.drafts()
    } catch {
      return
    }
    drafts = (drafts || [])
      .filter((draft) => draft && draft.data && draft.data.byteLength > 0)
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
      .slice(0, 3)
    if (drafts.length === 0) return
    draftsBox.hidden = false
    draftsBox.append(el('span', { class: 'hwp-recent__label', text: '마지막 작업 이어쓰기' }))
    const list = el('div', { class: 'hwp-resume__list' })
    for (const draft of drafts) {
      const when = draft.savedAt ? drive.formatTime(new Date(draft.savedAt).toISOString()) : ''
      list.append(
        el(
          'button',
          { type: 'button', class: 'hwp-resume__item', onclick: () => resumeDraft(draft) },
          el('span', { class: 'hwp-resume__name', text: draft.fileName || '제목 없는 문서' }),
          el('span', {
            class: 'hwp-resume__meta',
            text: `${when}${when ? ' · ' : ''}${drive.formatSize(draft.byteLength)} · 이 기기에 임시저장`,
          }),
        ),
      )
    }
    draftsBox.append(list)
  }

  // ── 최근 연 문서 ─────────────────────────────────────────
  const renderRecent = () => {
    const list = drive.recentFiles()
    recentBox.replaceChildren()
    if (list.length === 0 || state.query) {
      recentBox.hidden = true
      return
    }
    recentBox.hidden = false
    recentBox.append(el('span', { class: 'hwp-recent__label', text: '최근 연 문서' }))
    const strip = el('div', { class: 'hwp-recent__list' })
    for (const item of list) {
      strip.append(
        el('button', {
          type: 'button',
          class: 'hwp-recent__chip',
          title: item.name,
          dataset: { recent: item.id },
          onclick: () => void openRecent(item),
        }, item.name),
      )
    }
    recentBox.append(strip)
  }
  // 임시저장 목록은 열 때마다 새로 읽는다(다른 탭에서 만든 복구본도 보이게).
  const refreshSidebars = () => {
    renderRecent()
    void renderDrafts()
  }

  const openRecent = async (item) => {
    await openDriveFile({ id: item.id, name: item.name }, item.folderId || '')
  }

  // ── 렌더 ────────────────────────────────────────────────
  const render = () => {
    const result = state.result
    if (!result) return
    if (state.query) {
      renderSearch(result)
      return
    }
    const parts = []

    // 경로(빵 부스러기) + 폴더 도구
    const crumbs = el('div', { class: 'hwp-crumbs' })
    const crumbNodes = []
    state.trail.forEach((folder, index) => {
      crumbNodes.push(
        el('button', {
          type: 'button',
          class: 'hwp-crumb',
          text: index === 0 ? '문서함' : folder.name,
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
    parts.push(
      el(
        'div',
        { class: 'hwp-row hwp-row--between hwp-crumbrow' },
        crumbs,
        el(
          'div',
          { class: 'hwp-crumbrow__tools' },
          result.area !== 'root'
            ? sheetButton('+ 새 폴더', () => void createFolder(result.folder.id), 'plain')
            : null,
          sheetButton('새로 고침', () => void refresh(), 'plain'),
        ),
      ),
    )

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
            'div',
            { class: 'hwp-file', dataset: { folderId: folder.id, folderName: folder.name } },
            el(
              'button',
              {
                type: 'button',
                class: 'hwp-file__open',
                onclick: () => {
                  state.folderId = folder.id
                  void refresh()
                },
              },
              el('span', { class: 'hwp-file__icon', text: folder.kind === 'personal' ? '🔒' : '📁' }),
              el(
                'span',
                { class: 'hwp-file__text' },
                el('span', { class: 'hwp-file__name', text: folder.name }),
                el('span', {
                  class: 'hwp-file__meta',
                  text: folder.kind === 'personal' ? '내 폴더' : folder.kind === 'shared' ? '공용' : '폴더',
                }),
              ),
            ),
            el('button', {
              type: 'button',
              class: 'hwp-file__more',
              title: '폴더 관리',
              'aria-label': `${folder.name} 폴더 관리`,
              text: '⋯',
              onclick: (event) => {
                event.stopPropagation()
                openFolderActions(folder)
              },
            }),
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
            text: '이 폴더에 HWP·HWPX·Word 문서가 없습니다. 편집한 문서를 저장하면 여기에 쌓입니다.',
          }),
        )
      }
    } else {
      const fileList = el('div', { class: 'hwp-filelist' })
      for (const file of result.files) {
        fileList.append(renderFileRow(file, result.folder.id))
      }
      parts.push(fileList)
    }

    bodyNode.replaceChildren(...parts)
  }

  const renderSearch = (result) => {
    const query = state.query.toLowerCase()
    const local = (result.files || []).filter((file) => String(file.name).toLowerCase().includes(query))
    const remoteList = state.searchResult && Array.isArray(state.searchResult.results) ? state.searchResult.results : []
    const seen = new Set(local.map((file) => file.id))
    const remote = remoteList.filter((file) => !seen.has(file.id))
    const parts = []

    parts.push(
      el('div', { class: 'hwp-row hwp-row--between hwp-crumbrow' }, [
        el('span', { class: 'hwp-row hwp-row--muted', text: `“${state.query}” 검색` }),
        sheetButton('지우기', () => {
          searchInput.value = ''
          state.query = ''
          state.searchResult = null
          render()
        }, 'plain'),
      ]),
    )

    if (local.length > 0) {
      parts.push(el('div', { class: 'hwp-section-label', text: `이 폴더 (${result.folder.name})` }))
      const list = el('div', { class: 'hwp-filelist' })
      for (const file of local) list.append(renderFileRow(file, result.folder.id))
      parts.push(list)
    }

    if (state.searching) {
      parts.push(spinnerRow('문서함 전체를 찾는 중…'))
    } else if (state.searchResult && state.searchResult.ok === false) {
      parts.push(el('div', { class: 'hwp-row hwp-row--error', text: state.searchResult.message }))
    } else if (remote.length > 0 || (state.query && local.length === 0)) {
      parts.push(el('div', { class: 'hwp-section-label', text: `문서함 전체 (${remote.length})` }))
      const list = el('div', { class: 'hwp-filelist' })
      for (const file of remote) {
        list.append(renderFileRow(file, file.folderId, (file.path || []).slice(1).join(' › ')))
      }
      parts.push(list)
    }

    if (!state.searching && local.length === 0 && remote.length === 0) {
      parts.push(el('div', { class: 'hwp-empty', text: '이 이름의 문서가 없습니다.' }))
    }

    bodyNode.replaceChildren(...parts)
  }

  const renderFileRow = (file, folderId, pathLabel) => {
    return el(
      'div',
      {
        class: `hwp-file${currentDriveFile && currentDriveFile.id === file.id ? ' is-current' : ''}`,
        dataset: { fileId: file.id, fileName: file.name },
      },
      el(
        'button',
        {
          type: 'button',
          class: 'hwp-file__open',
          onclick: () => void openDriveFile(file, folderId),
        },
        el('span', { class: 'hwp-file__icon', text: extensionOf(file.name) === 'hwpx' ? '📄' : extensionOf(file.name) === 'docx' ? '📘' : '📝' }),
        el(
          'span',
          { class: 'hwp-file__text' },
          el('span', { class: 'hwp-file__name', text: file.name }),
          el('span', {
            class: 'hwp-file__meta',
            text: [pathLabel, drive.formatSize(file.size), drive.formatTime(file.modifiedTime)]
              .filter(Boolean)
              .join(' · '),
          }),
        ),
      ),
      statusChip(file, () => render()),
      el('button', {
        type: 'button',
        class: 'hwp-file__more',
        title: '문서 관리',
        'aria-label': `${file.name} 문서 관리`,
        text: '⋯',
        onclick: (event) => {
          event.stopPropagation()
          openFileActions(file, folderId)
        },
      }),
    )
  }

  // ── 폴더·문서 관리 ──────────────────────────────────────
  const createFolder = async (parentId) => {
    const name = await askName({
      title: '새 폴더',
      label: '폴더 이름',
      confirmLabel: '만들기',
      placeholder: '예: 2026년 서류',
      hint: '지금 보고 있는 폴더 안에 만듭니다.',
    })
    if (!name) return
    try {
      await drive.makeFolder(parentId, name)
      say(`‘${name}’ 폴더를 만들었습니다.`)
      await refresh()
    } catch (error) {
      say(error.message || '폴더를 만들지 못했습니다.', 6000)
    }
  }

  const openFolderActions = (folder) => {
    const protectedFolder = folder.kind === 'personal' || folder.kind === 'shared' || folder.kind === 'root'
    const content = el('div', { class: 'hwp-menu' })
    const item = (label, hint, onClick) =>
      el(
        'button',
        { type: 'button', class: 'hwp-menu__item', onclick: () => { closeModal(); onClick() } },
        el('span', { class: 'hwp-menu__label', text: label }),
        hint ? el('span', { class: 'hwp-menu__hint', text: hint }) : null,
      )
    content.append(
      item('열기', '이 폴더로 들어가기', () => {
        state.folderId = folder.id
        void refresh()
      }),
    )
    if (!protectedFolder) {
      content.append(
        item('이름 바꾸기', '', async () => {
          const name = await askName({
            title: '폴더 이름 바꾸기',
            value: folder.name,
            label: '새 이름',
            confirmLabel: '바꾸기',
          })
          if (!name) return
          try {
            await drive.renameEntry({ folderId: folder.id, name })
            say(`폴더 이름을 ‘${name}’(으)로 바꿨습니다.`)
            await refresh()
          } catch (error) {
            say(error.message || '이름을 바꾸지 못했습니다.', 6000)
          }
        }),
        item('휴지통으로 이동', '30일 안에 복구할 수 있습니다', async () => {
          const ok = await askConfirm({
            title: '폴더 삭제',
            message: `‘${folder.name}’ 폴더와 그 안의 문서를 휴지통으로 옮길까요? 드라이브 휴지통에서 30일 안에 되살릴 수 있습니다.`,
            confirmLabel: '휴지통으로',
          })
          if (!ok) return
          try {
            await drive.trashEntry({ folderId: folder.id })
            say(`‘${folder.name}’ 폴더를 휴지통으로 옮겼습니다.`)
            await refresh()
          } catch (error) {
            say(error.message || '삭제하지 못했습니다.', 6000)
          }
        }),
      )
    }
    openModal({ title: folder.name, content })
  }

  const openFileActions = (file, folderId) => {
    const content = el('div', { class: 'hwp-menu' })
    const item = (label, hint, onClick) =>
      el(
        'button',
        { type: 'button', class: 'hwp-menu__item', onclick: () => { closeModal(); onClick() } },
        el('span', { class: 'hwp-menu__label', text: label }),
        hint ? el('span', { class: 'hwp-menu__hint', text: hint }) : null,
      )
    content.append(
      item('열기', '', () => void openDriveFile(file, folderId)),
      item('링크 복사', '드라이브 주소', () => void copyDriveLink(file)),
      item(
        '상태 바꾸기',
        file.status ? drive.STATUS_LABELS[file.status.status] : '없음',
        () => openStatusPicker(file, () => void refresh()),
      ),
      item('이름 바꾸기', '', async () => {
        const name = await askName({
          title: '이름 바꾸기',
          value: file.name,
          label: '새 이름',
          confirmLabel: '바꾸기',
        })
        if (!name) return
        try {
          await drive.renameEntry({ fileId: file.id, name })
          say(`이름을 ‘${name}’(으)로 바꿨습니다.`)
          await refresh()
        } catch (error) {
          say(error.message || '이름을 바꾸지 못했습니다.', 6000)
        }
      }),
      item('휴지통으로 이동', '30일 안에 복구할 수 있습니다', async () => {
        const ok = await askConfirm({
          title: '문서 삭제',
          message: `‘${file.name}’을(를) 휴지통으로 옮길까요? 드라이브 휴지통에서 30일 안에 되살릴 수 있습니다.`,
          confirmLabel: '휴지통으로',
        })
        if (!ok) return
        try {
          await drive.trashEntry({ fileId: file.id })
          drive.forgetRecent(file.id)
          if (currentDriveFile && currentDriveFile.id === file.id) currentDriveFile = null
          say(`‘${file.name}’을(를) 휴지통으로 옮겼습니다.`)
          await refresh()
        } catch (error) {
          say(error.message || '삭제하지 못했습니다.', 6000)
        }
      }),
    )
    openModal({ title: file.name, content })
  }

  const saveNewInto = (folderId) => {
    closeSheet()
    saveToDrive({ folderId })
  }

  const openDriveFile = async (file, folderId) => {
    if (DOCX_PATTERN.test(String(file.name || ''))) {
      await openDriveDocx(file, folderId)
      return
    }
    if (isDirty()) {
      askBeforeReplace(() => loadDriveFile(file, folderId))
      return
    }
    await loadDriveFile(file, folderId)
  }

  /** 드라이브의 Word 문서 — 바이트를 읽어 Word 보기 화면으로 넘긴다(가져오기·본문 복사는 거기서). */
  const openDriveDocx = async (file, folderId) => {
    bodyNode.replaceChildren(spinnerRow(`${file.name} 여는 중…`))
    try {
      const { bytes } = await drive.readFile(file.id)
      currentDriveFile = { id: file.id, name: file.name, folderId: folderId || '', status: file.status || null }
      currentDriveStatus = file.status ? file.status.status : ''
      updateStatusButton()
      drive.rememberRecent({ id: file.id, name: file.name }, folderId || '')
      closeSheet()
      const local = new File([bytes], file.name, {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      openDocxViewer(local, { driveFile: { id: file.id, name: file.name, folderId: folderId || '' } })
    } catch (error) {
      bodyNode.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || 'Word 문서를 열지 못했습니다.' }),
        el('div', { class: 'hwp-row' }, sheetButton('돌아가기', () => void refresh())),
      )
    }
  }

  const loadDriveFile = async (file, folderId) => {
    bodyNode.replaceChildren(spinnerRow(`${file.name} 여는 중…`))
    try {
      const { bytes } = await drive.readFile(file.id)
      const api = host()
      if (!api) throw new Error('편집기가 준비되지 않았습니다.')
      const opened = await openDocumentBytes(api, bytes, file.name)
      if (!opened) throw new Error('문서를 여는 데 실패했습니다. 다시 시도해 주세요.')
      currentDriveFile = { id: file.id, name: file.name, folderId: folderId || '', status: file.status || null }
      currentDriveStatus = file.status ? file.status.status : ''
      updateStatusButton()
      drive.rememberRecent({ id: file.id, name: file.name }, folderId || '')
      closeSheet()
      say(`${file.name} 을(를) 드라이브에서 열었습니다.`)
      setTimeout(() => {
        if (isPhone()) runCommand('view:zoom-fit-width')
      }, 1200)
    } catch (error) {
      bodyNode.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || '파일을 열지 못했습니다.' }),
        el('div', { class: 'hwp-row' }, sheetButton('돌아가기', () => void refresh())),
      )
    }
  }

  footer.append(
    state.mode === 'open'
      ? sheetButton('드라이브에 저장', () => { closeSheet(); saveToDrive() }, 'primary')
      : null,
  )

  openSheet({
    title: '드라이브 문서함',
    content: el('div', {}, content, footer),
    wide: true,
  })
  refreshSidebars()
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

// ── 문서 상태 배지 (작성중 · 검토요청 · 서명완료) ──────

/** 문서 상태 칩 — 누를 때마다 없음 → 작성중 → 검토요청 → 서명완료 → 없음. */
function statusChip(file, onChange) {
  const value = file && file.status ? file.status.status : ''
  const label = value ? drive.STATUS_LABELS[value] : '상태'
  const at = file && file.status && file.status.at ? drive.formatTime(file.status.at) : ''
  return el('button', {
    type: 'button',
    class: `hwp-badge${value ? ` hwp-badge--${value}` : ' is-empty'}`,
    title: value
      ? `${drive.STATUS_LABELS[value]}${at ? ` · ${at}` : ''} — 누르면 다음 상태로`
      : '문서 상태 정하기 — 누르면 작성중으로',
    dataset: { status: value || 'none' },
    text: label,
    onclick: (event) => {
      event.stopPropagation()
      void cycleFileStatus(file, onChange)
    },
  })
}

async function cycleFileStatus(file, onChange) {
  if (!file || !file.id) return
  const next = drive.nextStatus(file.status ? file.status.status : '')
  try {
    const result = await drive.setStatus(file.id, next)
    file.status = result.status || null
    if (currentDriveFile && currentDriveFile.id === file.id) {
      currentDriveFile.status = file.status
      currentDriveStatus = next
    }
    if (onChange) onChange()
    say(next ? `문서 상태: ${drive.STATUS_LABELS[next]}` : '문서 상태를 지웠습니다.')
  } catch (error) {
    say(error.message || '문서 상태를 바꾸지 못했습니다.', 6000)
  }
}

/** 상태 하나를 고르는 작은 메뉴 — 문서 관리(⋯)에서 연다. */
function openStatusPicker(file, onChange) {
  const content = el('div', { class: 'hwp-menu' })
  const pick = (label, hint, value) =>
    el(
      'button',
      {
        type: 'button',
        class: 'hwp-menu__item',
        onclick: async () => {
          closeModal()
          try {
            const result = await drive.setStatus(file.id, value)
            file.status = result.status || null
            if (currentDriveFile && currentDriveFile.id === file.id) {
              currentDriveFile.status = file.status
              currentDriveStatus = value
            }
            if (onChange) onChange()
            say(value ? `문서 상태: ${drive.STATUS_LABELS[value]}` : '문서 상태를 지웠습니다.')
          } catch (error) {
            say(error.message || '문서 상태를 바꾸지 못했습니다.', 6000)
          }
        },
      },
      el('span', { class: 'hwp-menu__label', text: label }),
      hint ? el('span', { class: 'hwp-menu__hint', text: hint }) : null,
    )
  const current = file.status ? file.status.status : ''
  content.append(
    pick('작성중', current === 'draft' ? '지금 상태' : '아직 쓰는 중', 'draft'),
    pick('검토요청', current === 'review' ? '지금 상태' : '검토 받을 때', 'review'),
    pick('서명완료', current === 'signed' ? '지금 상태' : '서명까지 끝남', 'signed'),
    pick('상태 없음', current === '' ? '지금 상태' : '배지 지우기', ''),
  )
  openModal({ title: `${file.name} 상태`, content })
}
/** 상단 바의 지금 문서 상태 칩 — 드라이브 문서일 때만 보인다. */
function updateStatusButton() {
  if (!statusButton) return
  const file = currentDriveFile
  statusButton.hidden = !file
  if (!file) return
  const value = currentDriveStatus || (file.status ? file.status.status : '')
  statusButton.className = `hwp-file-bar__status hwp-badge${value ? ` hwp-badge--${value}` : ' is-empty'}`
  statusButton.textContent = value ? drive.STATUS_LABELS[value] : '상태'
  statusButton.title = value
    ? `지금 문서: ${drive.STATUS_LABELS[value]} — 누르면 다음 상태로`
    : '지금 문서 상태 정하기 — 누르면 작성중으로'
  statusButton.dataset.status = value || 'none'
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
// Word(.docx) 로 내려받기 — HWPX 를 브라우저 안에서 변환한다
// ─────────────────────────────────────────────────────────────

function docxBaseName(name) {
  const base = String(name || '').replace(/\.(hwp|hwpx|hml|docx)$/i, '')
  return base || '무제'
}

async function saveAsDocx() {
  if (!editorReady()) {
    say(PENDING_TEXT)
    return
  }
  const opened = currentDriveFile
  const nameInput = el('input', {
    type: 'text',
    class: 'hwp-input',
    value: `${docxBaseName(opened ? opened.name : documentName())}.docx`,
  })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })
  const runButton = sheetButton('Word(.docx) 내려받기', () => void run(), 'primary')
  const sheet = () => sheetLayer && sheetLayer.querySelector('.hwp-sheet')

  const run = async () => {
    const fileName = nameInput.value.trim().toLowerCase().endsWith('.docx')
      ? nameInput.value.trim()
      : `${docxBaseName(nameInput.value)}.docx`
    runButton.disabled = true
    if (sheet()) sheet().classList.add('is-busy')
    status.className = 'hwp-row hwp-row--muted'
    status.replaceChildren(spinnerRow('Word 문서로 바꾸는 중… (그림·도형은 빠집니다)'))
    try {
      const bytes = await exportCurrentDocx(host(), { title: fileName })
      downloadBytes(bytes, fileName)
      closeSheet()
      say(`‘${fileName}’을(를) 내려받았습니다. (${drive.formatSize(bytes.length)})`, 7000)
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || 'Word 문서로 바꾸지 못했습니다.'
    } finally {
      runButton.disabled = false
      if (sheet()) sheet().classList.remove('is-busy')
    }
  }

  const content = el(
    'div',
    { class: 'hwp-stack' },
    el('p', {
      class: 'hwp-note',
      text: '지금 문서를 Word 문서(.docx)로 바꿔 내려받습니다. 제목·본문·굵게/기울임·표는 옮겨지고, 그림·도형·각주·머리말은 빠집니다.',
    }),
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '파일 이름' }), nameInput),
    status,
  )

  openSheet({ title: 'Word(.docx) 저장', content, actions: [sheetButton('취소', () => closeSheet()), runButton] })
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
  const personalName = (drive.session() || {}).personal ? drive.session().personal.name : '내 개인 폴더'

  const nameInput = el('input', { type: 'text', class: 'hwp-input', value: defaultName })
  const formatSelect = el(
    'select',
    { class: 'hwp-input' },
    el('option', { value: 'hwp', text: 'HWP (.hwp)' }),
    el('option', { value: 'hwpx', text: 'HWPX (.hwpx)' }),
    el('option', { value: 'docx', text: 'Word (.docx)' }),
  )
  formatSelect.value = defaultFormat
  const status = el('div', { class: 'hwp-row hwp-row--muted' })

  const withExtension = (name, format) => {
    const base = String(name || '').replace(/\.(hwp|hwpx|hml|docx)$/i, '')
    return `${base || '무제'}.${format}`
  }

  const save = async ({ mode, folderId }) => {
    const format = formatSelect.value
    const name = withExtension(nameInput.value, format)
    let bytes = null
    try {
      bytes = format === 'docx'
        ? await exportCurrentDocx(host(), { title: name })
        : host() && host().exportBytes ? host().exportBytes(format) : null
    } catch (error) {
      status.className = 'hwp-row hwp-row--error'
      status.textContent = error.message || '문서를 내보내지 못했습니다.'
      return
    }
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
        mimeType: format === 'hwpx' ? 'application/hwp+zip' : format === 'hml' ? 'application/xml' : format === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/x-hwp',
        bytes,
        mode,
      })
      currentDriveFile = {
        id: result.file.id,
        name: result.file.name,
        folderId: (result.folder && result.folder.id) || folderId || (opened && opened.folderId) || '',
      }
      drive.rememberRecent(result.file, currentDriveFile.folderId)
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
          text: `새 파일은 기본으로 내 개인 폴더(${personalName})에 저장합니다. 공용폴더에 두려면 “폴더 고르기”로 공용폴더를 고르세요.`,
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
  const folderName = result.folder ? result.folder.name : ''
  const content = el(
    'div',
    { class: 'hwp-stack' },
    el('p', { class: 'hwp-note hwp-note--ok', text: `“${file.name}”을(를) 드라이브에 저장했습니다.${folderName ? ` (${folderName})` : ''}` }),
    el('div', { class: 'hwp-row' }, sheetButton('공유 링크 복사', () => void copyDriveLink(file))),
    el('p', {
      class: 'hwp-note',
      text: '드라이브 앱이나 이 웹앱의 ‘드라이브’에서 같은 파일을 열 수 있습니다.',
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
// 딥링크 — 다른 앱(IRB 커맨드 센터 등)에서 문서를 바로 열기
//
//   ?open=<파일ID>[&name=<문서명>]  공유문서함의 문서를 바로 연다
//   ?folder=<폴더ID>                문서함의 그 폴더를 연다
//   ?from=<앱이름>                  왔던 곳(안내 문구에만 쓴다)
//
// 문서는 여전히 이 브라우저 안에서만 처리되고, 공유문서함 밖 문서는 열지 않는다
// (서버가 막는다). 그 경우 대신 갈 길을 안내한다.
// ─────────────────────────────────────────────────────────────

function deepLinkTarget() {
  try {
    const params = new URLSearchParams(location.search)
    const open = (params.get('open') || '').trim()
    const folder = (params.get('folder') || '').trim()
    if (!open && !folder) return null
    return {
      open,
      folder,
      name: (params.get('name') || '').trim(),
      from: (params.get('from') || '').trim(),
    }
  } catch {
    return null
  }
}

function clearDeepLink() {
  try {
    const url = new URL(location.href)
    for (const key of ['open', 'name', 'from']) url.searchParams.delete(key)
    history.replaceState(null, '', url.pathname + (url.search || '') + url.hash)
  } catch {
    // 주소를 못 고쳐도 열기는 끝났다
  }
}

function deepLinkProblemSheet({ title, message, hint, actions }) {
  openSheet({
    title: title || '문서를 열지 못했습니다',
    content: el(
      'div',
      {},
      el('div', { class: 'hwp-row hwp-row--error', text: message }),
      hint ? el('p', { class: 'hwp-note', text: hint }) : null,
    ),
    actions,
  })
}

/** 딥링크로 받은 파일을 드라이브에서 읽어 편집기에 연다. */
async function openDriveFileFromLink({ fileId, name }) {
  if (!drive.currentUser()) {
    openLoginSheet({ next: () => void openDriveFileFromLink({ fileId, name }) })
    return
  }
  const label = name || '문서'
  openSheet({ title: '문서 여는 중', content: el('div', {}, spinnerRow(`${label} 여는 중…`)) })
  try {
    await waitUntil(() => Boolean(host()), 25000)
    const { bytes, file } = await drive.readFile(fileId)
    const api = host()
    if (!api) throw new Error('편집기를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.')
    const fileName = (file && file.name) || label
    const opened = await openDocumentBytes(api, bytes, fileName)
    if (!opened) throw new Error('문서를 여는 데 실패했습니다. 다시 시도해 주세요.')
    currentDriveFile = { id: fileId, name: fileName, folderId: '', status: (file && file.status) || null }
    currentDriveStatus = file && file.status && file.status.status ? file.status.status : ''
    updateStatusButton()
    drive.rememberRecent({ id: fileId, name: fileName }, '')
    closeSheet()
    clearDeepLink()
    say(`${fileName} 을(를) 열었습니다.`, 5000)
    setTimeout(() => {
      if (isPhone()) runCommand('view:zoom-fit-width')
    }, 1200)
  } catch (error) {
    const message = (error && error.message) || '문서를 열지 못했습니다.'
    const outside = /공유문서함|OUTSIDE_ROOT|권한이 없습니다/.test(message)
    clearDeepLink()
    deepLinkProblemSheet({
      message,
      hint: outside
        ? '이 문서는 연구실 공유문서함(S&R_HWP_공유문서함) 밖에 있습니다. 문서실은 공유문서함 안의 문서를 바로 엽니다. 공용폴더로 옮겨 두면 다음부터 링크 한 번으로 열립니다.'
        : '파일이 삭제되었거나 이름이 바뀌었는지 확인해 주세요.',
      actions: [
        sheetButton(
          '공유문서함 열기',
          () => {
            closeSheet()
            openDriveSheet({ folderId: '' })
          },
          'primary',
        ),
        sheetButton('내 기기 파일 열기', () => {
          closeSheet()
          runCommand('file:open')
        }),
        sheetButton('닫기', () => closeSheet()),
      ],
    })
  }
}

/** 딥링크로 받은 폴더를 문서함에서 연다. */
function openDriveFolderFromLink({ folderId }) {
  if (!drive.currentUser()) {
    openLoginSheet({ next: () => openDriveFolderFromLink({ folderId }) })
    return
  }
  clearDeepLink()
  openDriveSheet({ folderId })
}

// ─────────────────────────────────────────────────────────────
// 손서명
// ─────────────────────────────────────────────────────────────

function readSignature() {
  try {
    return localStorage.getItem(SIGNATURE_KEY) || ''
  } catch {
    return ''
  }
}

function saveSignature(dataUrl) {
  try {
    if (dataUrl) localStorage.setItem(SIGNATURE_KEY, dataUrl)
    else localStorage.removeItem(SIGNATURE_KEY)
  } catch {
    /* 저장 공간이 없으면 이번만 쓴다 */
  }
}

/** 그린 부분만 잘라 낸 PNG — 투명 여백 때문에 서명이 작아 보이지 않게. */
function cropCanvas(canvas) {
  const ctx = canvas.getContext('2d')
  const { width, height } = canvas
  const image = ctx.getImageData(0, 0, width, height)
  const data = image.data
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3]
      if (alpha > 12) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0 || maxY < 0) return ''
  const pad = 10
  minX = Math.max(0, minX - pad)
  minY = Math.max(0, minY - pad)
  maxX = Math.min(width - 1, maxX + pad)
  maxY = Math.min(height - 1, maxY + pad)
  const out = document.createElement('canvas')
  out.width = maxX - minX + 1
  out.height = maxY - minY + 1
  out.getContext('2d').drawImage(canvas, minX, minY, out.width, out.height, 0, 0, out.width, out.height)
  return out.toDataURL('image/png')
}

function dataUrlToBytes(dataUrl) {
  const base64 = String(dataUrl || '').split(',')[1] || ''
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function imageSize(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => reject(new Error('서명 이미지를 읽지 못했습니다.'))
    image.src = dataUrl
  })
}

async function insertSignature(dataUrl) {
  const api = host()
  if (!api || !api.insertImageAtCaret) {
    say('편집기를 불러오는 중입니다. 잠시 뒤 다시 해 보세요.')
    return false
  }
  try {
    const size = await imageSize(dataUrl)
    const result = api.insertImageAtCaret(dataUrlToBytes(dataUrl), {
      extension: 'png',
      naturalWidth: size.width,
      naturalHeight: size.height,
      widthHu: SIGNATURE_WIDTH_HU,
      name: 'signature.png',
    })
    if (!result || result.ok === false) {
      say((result && result.message) || '서명을 넣지 못했습니다.')
      return false
    }
    saveSignature(dataUrl)
    closeSheet()
    say('서명을 커서 자리에 넣었습니다.')
    return true
  } catch (error) {
    say(error.message || '서명을 넣지 못했습니다.')
    return false
  }
}

function openSignatureSheet() {
  const saved = readSignature()
  const canvas = el('canvas', { class: 'hwp-sign__canvas', width: 640, height: 300 })
  const ctx = canvas.getContext('2d')
  let drawing = false
  let hasInk = false

  const reset = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.lineWidth = 5
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#111111'
    hasInk = false
  }
  reset()

  const pointOf = (event) => {
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height,
    }
  }
  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    drawing = true
    try {
      canvas.setPointerCapture(event.pointerId)
    } catch {
      /* ignore */
    }
    const point = pointOf(event)
    ctx.beginPath()
    ctx.moveTo(point.x, point.y)
    hasInk = true
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!drawing) return
    event.preventDefault()
    const point = pointOf(event)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
  })
  const end = () => {
    drawing = false
  }
  canvas.addEventListener('pointerup', end)
  canvas.addEventListener('pointercancel', end)
  canvas.addEventListener('pointerleave', end)

  const previewBox = el('div', { class: 'hwp-sign__saved' })
  if (saved) {
    previewBox.append(
      el('span', { class: 'hwp-note', text: '저장된 서명' }),
      el('img', { class: 'hwp-sign__preview', src: saved, alt: '저장된 서명' }),
      el(
        'div',
        { class: 'hwp-row' },
        sheetButton('이 서명 넣기', () => void insertSignature(saved), 'primary'),
        sheetButton('지우고 새로 그리기', () => {
          saveSignature('')
          closeSheet()
          openSignatureSheet()
        }),
      ),
    )
  } else {
    previewBox.hidden = true
  }

  const content = el(
    'div',
    { class: 'hwp-stack' },
    signTabs('sign'),
    el('p', { class: 'hwp-note', text: '손가락이나 마우스로 서명하세요. 넣은 뒤에도 서명은 이 기기에 저장되어 다음에 원탭으로 쓸 수 있습니다.' }),
    previewBox,
    el('div', { class: 'hwp-sign__pad' }, canvas),
    el(
      'div',
      { class: 'hwp-row' },
      sheetButton('지우기', () => reset()),
      sheetButton('이 서명 넣기', async () => {
        const dataUrl = cropCanvas(canvas)
        if (!dataUrl) {
          say('먼저 서명을 그려 주세요.')
          return
        }
        await insertSignature(dataUrl)
      }, 'primary'),
    ),
  )

  openSheet({ title: '서명·도장 넣기', content, wide: true })
}

// ─────────────────────────────────────────────────────────────
// 자주 쓰는 문구
// ─────────────────────────────────────────────────────────────

function readPhrases() {
  try {
    const raw = localStorage.getItem(PHRASES_KEY)
    if (!raw) return DEFAULT_PHRASES.map((item) => ({ ...item }))
    const list = JSON.parse(raw)
    if (!Array.isArray(list) || list.length === 0) return DEFAULT_PHRASES.map((item) => ({ ...item }))
    return list
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({ label: String(item.label || ''), text: String(item.text || '') }))
  } catch {
    return DEFAULT_PHRASES.map((item) => ({ ...item }))
  }
}

function savePhrases(list) {
  try {
    localStorage.setItem(PHRASES_KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}

function insertPhrase(text) {
  const value = String(text || '')
  if (!value.trim()) {
    say('문구를 먼저 입력해 주세요.')
    return false
  }
  const api = host()
  if (!api || !api.insertTextAtCaret) {
    say('편집기를 불러오는 중입니다. 잠시 뒤 다시 해 보세요.')
    return false
  }
  const result = api.insertTextAtCaret(value)
  if (!result || result.ok === false) {
    say((result && result.message) || '문구를 넣지 못했습니다.')
    return false
  }
  closeSheet()
  say('문구를 커서 자리에 넣었습니다.')
  return true
}

function openPhraseSheet() {
  let list = readPhrases()
  const listNode = el('div', { class: 'hwp-phrases' })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })
  const dirty = el('span', { class: 'hwp-note', text: '' })
  let changed = false

  const markChanged = () => {
    changed = true
    savePhrases(list)
    dirty.textContent = '저장됨'
    clearTimeout(markChanged.timer)
    markChanged.timer = setTimeout(() => {
      dirty.textContent = ''
    }, 1500)
  }

  const render = () => {
    listNode.replaceChildren(
      ...list.map((item, index) =>
        el(
          'div',
          { class: 'hwp-phrase' },
          el('input', {
            type: 'text',
            class: 'hwp-input hwp-phrase__label',
            value: item.label,
            placeholder: '이름',
            'aria-label': '문구 이름',
            oninput: (event) => {
              list[index].label = event.target.value
              markChanged()
            },
          }),
          el('input', {
            type: 'text',
            class: 'hwp-input hwp-phrase__text',
            value: item.text,
            placeholder: '넣을 내용',
            'aria-label': '문구 내용',
            oninput: (event) => {
              list[index].text = event.target.value
              markChanged()
            },
          }),
          el(
            'div',
            { class: 'hwp-phrase__actions' },
            sheetButton('넣기', () => insertPhrase(list[index].text), 'primary'),
            el('button', {
              type: 'button',
              class: 'hwp-link',
              text: '삭제',
              onclick: () => {
                list = list.filter((_, i) => i !== index)
                markChanged()
                render()
              },
            }),
          ),
        ),
      ),
    )
  }
  render()

  const addButton = sheetButton('+ 문구 추가', () => {
    list = list.concat([{ label: '', text: '' }])
    markChanged()
    render()
    const inputs = listNode.querySelectorAll('.hwp-phrase__label')
    if (inputs.length) inputs[inputs.length - 1].focus()
  })

  const content = el(
    'div',
    { class: 'hwp-stack' },
    el('p', {
      class: 'hwp-note',
      text: '소속·직위·성명처럼 자주 쓰는 문구를 저장해 두고 커서 자리에 원탭으로 넣습니다. 고친 내용은 이 기기에 저장됩니다.',
    }),
    listNode,
    el('div', { class: 'hwp-row hwp-row--between' }, addButton, dirty),
    status,
  )

  openSheet({ title: '자주 쓰는 문구', content, wide: true })
}

// ─────────────────────────────────────────────────────────────
// 서명·도장 탭
// ─────────────────────────────────────────────────────────────

function signTabs(active) {
  const tab = (key, label) =>
    el('button', {
      type: 'button',
      class: `hwp-tabs__tab${active === key ? ' is-active' : ''}`,
      role: 'tab',
      'aria-selected': active === key ? 'true' : 'false',
      text: label,
      onclick: () => {
        if (active === key) return
        if (key === 'sign') openSignatureSheet()
        else openStampSheet()
      },
    })
  return el('div', { class: 'hwp-tabs', role: 'tablist' }, tab('sign', '손서명'), tab('stamp', '도장·직인'))
}

// ─────────────────────────────────────────────────────────────
// 도장·직인
// ─────────────────────────────────────────────────────────────

const SEAL_COLORS = { red: '#C1272D', blue: '#1F3C88', black: '#1B1B1B' }
/** 서명과 같은 통로(그림 삽입)로 들어간다. 크기는 mm 로 받아 HWPUNIT 으로 바꾼다. */
const STAMP_SIZES = [15, 18, 20, 25, 30]

function readStamps() {
  try {
    const raw = localStorage.getItem(STAMPS_KEY)
    if (!raw) return []
    const list = JSON.parse(raw)
    if (!Array.isArray(list)) return []
    return list
      .filter((item) => item && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/'))
      .map((item) => ({
        id: String(item.id || item.at || Math.random().toString(36).slice(2)),
        label: String(item.label || '도장'),
        dataUrl: item.dataUrl,
        at: Number(item.at) || 0,
      }))
      .slice(0, 12)
  } catch {
    return []
  }
}

function saveStamps(list) {
  try {
    localStorage.setItem(STAMPS_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

function addStamp({ label, dataUrl }) {
  const list = readStamps().filter((item) => item.dataUrl !== dataUrl)
  list.unshift({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label, dataUrl, at: Date.now() })
  return saveStamps(list.slice(0, 12))
}

function stampSize() {
  let value = 20
  try {
    const saved = Number(localStorage.getItem(STAMP_SIZE_KEY))
    if (STAMP_SIZES.includes(saved)) value = saved
  } catch {
    /* ignore */
  }
  return value
}

function rememberStampSize(value) {
  try {
    localStorage.setItem(STAMP_SIZE_KEY, String(value))
  } catch {
    /* ignore */
  }
}

function sealFont(size) {
  return `700 ${size}px "Noto Serif KR", "Nanum Myeongjo", "NanumMyeongjo", Batang, 바탕, "AppleMyungjo", serif`
}

/** 글자가 칸을 넘지 않게 줄여 그린다. */
function drawFittedText(ctx, text, x, y, maxWidth, fontSize) {
  let size = fontSize
  ctx.save()
  ctx.font = sealFont(size)
  while (size > 7 && ctx.measureText(text).width > maxWidth) {
    size -= 2
    ctx.font = sealFont(size)
  }
  ctx.fillText(text, x, y)
  ctx.restore()
}

/**
 * 이름·소속으로 도장을 그린다 — 투명 배경 600×600 PNG.
 * 원형은 이름을 세로로 세우고, 사각형은 전서처럼 오른쪽 위부터 아래로 채운다.
 */
function drawSeal(canvas, { name = '', org = '', shape = 'circle', color = SEAL_COLORS.red } = {}) {
  const ctx = canvas.getContext('2d')
  const size = canvas.width
  ctx.clearRect(0, 0, size, size)
  const chars = Array.from(String(name).replace(/\s+/g, ''))
  const orgText = String(org || '').trim()
  ctx.save()
  ctx.fillStyle = color
  ctx.strokeStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  if (shape === 'square') {
    const pad = size * 0.045
    const side = size - pad * 2
    ctx.lineWidth = Math.max(10, size * 0.032)
    ctx.beginPath()
    ctx.rect(pad, pad, side, side)
    ctx.stroke()
    ctx.lineWidth = Math.max(4, size * 0.008)
    const inset = size * 0.055
    ctx.beginPath()
    ctx.rect(pad + inset, pad + inset, side - inset * 2, side - inset * 2)
    ctx.stroke()

    const innerPad = pad + inset + size * 0.035
    const inner = side - (inset + size * 0.035) * 2
    const columns = chars.length > 4 ? 3 : Math.max(1, Math.min(2, chars.length))
    const rows = Math.max(1, Math.ceil(chars.length / columns))
    const cellW = inner / columns
    const cellH = (inner * (orgText ? 0.82 : 1)) / rows
    const fontSize = Math.min(cellW * 0.86, cellH * 0.84)
    ctx.font = sealFont(fontSize)
    chars.forEach((char, index) => {
      const column = Math.floor(index / rows)
      const row = index % rows
      // 칸이 덜 찬 열은 세로 가운데로 모은다(3글자 사각 도장이 한쪽으로 쏠려 보이지 않게)
      const inColumn = Math.min(rows, chars.length - column * rows)
      const offset = (rows - inColumn) / 2
      ctx.fillText(char, innerPad + inner - cellW * (column + 0.5), innerPad + cellH * (row + offset + 0.5))
    })
    if (orgText) {
      drawFittedText(ctx, orgText, size / 2, innerPad + inner - size * 0.005, inner * 0.94, size * 0.052)
    }
  } else {
    const radius = size / 2 - size * 0.05
    ctx.lineWidth = Math.max(10, size * 0.036)
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, radius, 0, Math.PI * 2)
    ctx.stroke()
    ctx.lineWidth = Math.max(4, size * 0.008)
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, radius - size * 0.056, 0, Math.PI * 2)
    ctx.stroke()

    const innerR = radius - size * 0.105
    const orgSize = size * 0.048
    const orgBlock = orgText ? orgSize * 2.1 : 0
    const room = innerR * 2 * 0.78
    const step = Math.min((room - orgBlock) / Math.max(1, chars.length), innerR * 0.8)
    const fontSize = step * 0.8
    ctx.font = sealFont(fontSize)
    const total = step * chars.length
    const top = size / 2 - (total + orgBlock) / 2
    chars.forEach((char, index) => ctx.fillText(char, size / 2, top + step * (index + 0.5)))
    if (orgText) {
      drawFittedText(ctx, orgText, size / 2, top + total + orgBlock * 0.52, innerR * 1.62, orgSize)
    }
  }
  ctx.restore()
}

/** 이미지에서 흰 바탕을 지우고 여백을 잘라 낸다 — 종이 사진도 도장처럼 찍히게. */
function cleanStampImage(image) {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
  for (let i = 0; i < data.data.length; i += 4) {
    const r = data.data[i]
    const g = data.data[i + 1]
    const b = data.data[i + 2]
    if (r > 232 && g > 232 && b > 232) data.data[i + 3] = 0
  }
  ctx.putImageData(data, 0, 0)
  return cropCanvas(canvas) || canvas.toDataURL('image/png')
}

function fileToStampDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const image = new Image()
      image.onload = () => {
        try {
          resolve(cleanStampImage(image))
        } catch (error) {
          reject(error)
        }
      }
      image.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'))
      image.src = String(reader.result)
    }
    reader.onerror = () => reject(new Error('이미지를 읽지 못했습니다.'))
    reader.readAsDataURL(file)
  })
}

async function insertStamp(dataUrl, widthMm = stampSize()) {
  const api = host()
  if (!api || !api.insertImageAtCaret) {
    say('편집기를 불러오는 중입니다. 잠시 뒤 다시 해 보세요.')
    return false
  }
  try {
    const size = await imageSize(dataUrl)
    const widthHu = Math.round((widthMm / 25.4) * 7200)
    const result = api.insertImageAtCaret(dataUrlToBytes(dataUrl), {
      extension: 'png',
      naturalWidth: size.width,
      naturalHeight: size.height,
      widthHu,
      name: 'stamp.png',
    })
    if (!result || result.ok === false) {
      say((result && result.message) || '도장을 찍지 못했습니다.')
      return false
    }
    closeSheet()
    say(`도장을 커서 자리에 찍었습니다 (${widthMm}mm).`)
    return true
  } catch (error) {
    say(error.message || '도장을 찍지 못했습니다.')
    return false
  }
}

function openStampSheet() {
  let stamps = readStamps()
  const grid = el('div', { class: 'hwp-stamp__grid' })
  const empty = el('p', { class: 'hwp-note', text: '아직 저장한 도장이 없습니다. 아래에서 만들거나 이미지를 등록해 두면 다음부터 원탭으로 찍습니다.' })
  const status = el('div', { class: 'hwp-row hwp-row--muted' })

  const sizeSelect = el(
    'select',
    { class: 'hwp-input hwp-stamp__select', 'aria-label': '도장 크기' },
    ...STAMP_SIZES.map((mm) => el('option', { value: String(mm), text: `${mm}mm`, selected: mm === stampSize() })),
  )
  sizeSelect.addEventListener('change', () => rememberStampSize(Number(sizeSelect.value)))

  const renderGrid = () => {
    grid.replaceChildren()
    empty.hidden = stamps.length > 0
    for (const stamp of stamps) {
      grid.append(
        el(
          'div',
          { class: 'hwp-stamp__item', dataset: { stamp: stamp.id } },
          el(
            'button',
            {
              type: 'button',
              class: 'hwp-stamp__thumb',
              title: `${stamp.label} — 찍기`,
              onclick: () => void insertStamp(stamp.dataUrl, Number(sizeSelect.value)),
            },
            el('img', { src: stamp.dataUrl, alt: stamp.label }),
          ),
          el(
            'div',
            { class: 'hwp-stamp__itemfoot' },
            el('span', { class: 'hwp-stamp__label', text: stamp.label }),
            el('button', {
              type: 'button',
              class: 'hwp-link',
              text: '지우기',
              onclick: () => {
                stamps = stamps.filter((item) => item.id !== stamp.id)
                saveStamps(stamps)
                renderGrid()
                say(`‘${stamp.label}’ 도장을 지웠습니다.`)
              },
            }),
          ),
        ),
      )
    }
  }

  // ── 새로 만들기 ──
  const nameInput = el('input', {
    type: 'text',
    class: 'hwp-input',
    placeholder: '예: 권찬영',
    'aria-label': '도장에 새길 이름',
    value: (() => {
      try {
        return localStorage.getItem(STAMP_NAME_KEY) || ''
      } catch {
        return ''
      }
    })(),
  })
  nameInput.addEventListener('change', () => {
    try {
      localStorage.setItem(STAMP_NAME_KEY, nameInput.value.trim())
    } catch {
      /* ignore */
    }
  })
  const orgInput = el('input', { type: 'text', class: 'hwp-input', placeholder: '예: 동의의료원 (선택)', 'aria-label': '소속·직함' })
  const shapeSelect = el(
    'select',
    { class: 'hwp-input hwp-stamp__select', 'aria-label': '도장 모양' },
    el('option', { value: 'circle', text: '원형' }),
    el('option', { value: 'square', text: '사각' }),
  )
  const colorSelect = el(
    'select',
    { class: 'hwp-input hwp-stamp__select', 'aria-label': '도장 색' },
    el('option', { value: 'red', text: '빨강' }),
    el('option', { value: 'blue', text: '파랑' }),
    el('option', { value: 'black', text: '검정' }),
  )
  const preview = el('canvas', { class: 'hwp-stamp__preview', width: 600, height: 600, 'aria-label': '도장 미리보기' })
  const redraw = () => {
    drawSeal(preview, {
      name: nameInput.value.trim(),
      org: orgInput.value.trim(),
      shape: shapeSelect.value,
      color: SEAL_COLORS[colorSelect.value] || SEAL_COLORS.red,
    })
  }
  nameInput.addEventListener('input', redraw)
  orgInput.addEventListener('input', redraw)
  shapeSelect.addEventListener('change', redraw)
  colorSelect.addEventListener('change', redraw)
  redraw()

  const generated = () => {
    if (!nameInput.value.trim()) {
      say('도장에 새길 이름을 입력해 주세요.')
      nameInput.focus()
      return ''
    }
    redraw()
    return preview.toDataURL('image/png')
  }

  // ── 이미지 등록 ──
  const imageInput = el('input', {
    id: 'hwp-stamp-input',
    type: 'file',
    accept: 'image/png,image/jpeg,image/webp',
    hidden: true,
  })
  imageInput.addEventListener('change', () => {
    const file = imageInput.files && imageInput.files[0]
    imageInput.value = ''
    if (!file) return
    void (async () => {
      try {
        const dataUrl = await fileToStampDataUrl(file)
        const label = file.name.replace(/\.[^.]+$/, '') || '도장'
        if (!addStamp({ label, dataUrl })) throw new Error('이 기기 저장 공간이 부족해 도장을 저장하지 못했습니다.')
        stamps = readStamps()
        renderGrid()
        say(`‘${label}’ 도장 이미지를 저장했습니다. 그림을 눌러 바로 찍을 수 있습니다.`, 6000)
      } catch (error) {
        say(error.message || '도장 이미지를 저장하지 못했습니다.', 6000)
      }
    })()
  })

  const content = el(
    'div',
    { class: 'hwp-stack' },
    signTabs('stamp'),
    el('p', {
      class: 'hwp-note',
      text: '한 번 등록해 둔 도장은 커서 자리에 원탭으로 찍습니다. 그림은 이 기기 브라우저에만 저장되고 어디로도 보내지 않습니다.',
    }),
    el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '찍을 크기' }), sizeSelect),
    grid,
    empty,
    el('div', { class: 'hwp-menu__sep' }),
    el('div', { class: 'hwp-stamp__make' },
      el('div', { class: 'hwp-stamp__form' },
        el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '이름 (한자를 직접 넣어도 됩니다)' }), nameInput),
        el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '소속·직함' }), orgInput),
        el('div', { class: 'hwp-row' },
          el('label', { class: 'hwp-field hwp-stamp__half' }, el('span', { class: 'hwp-field__label', text: '모양' }), shapeSelect),
          el('label', { class: 'hwp-field hwp-stamp__half' }, el('span', { class: 'hwp-field__label', text: '색' }), colorSelect),
        ),
        el('div', { class: 'hwp-row' },
          sheetButton('이 도장 저장', () => {
            const dataUrl = generated()
            if (!dataUrl) return
            const label = nameInput.value.trim()
            if (!addStamp({ label, dataUrl })) {
              say('이 기기 저장 공간이 부족해 도장을 저장하지 못했습니다.', 6000)
              return
            }
            stamps = readStamps()
            renderGrid()
            say(`‘${label}’ 도장을 저장했습니다.`, 5000)
          }),
          sheetButton('문서에 찍기', () => {
            const dataUrl = generated()
            if (dataUrl) void insertStamp(dataUrl, Number(sizeSelect.value))
          }, 'primary'),
        ),
      ),
      el('div', { class: 'hwp-stamp__previewbox' }, preview),
    ),
    el('div', { class: 'hwp-row' },
      sheetButton('도장 이미지 등록 (PNG·JPG)', () => imageInput.click()),
      imageInput,
    ),
    status,
  )

  renderGrid()
  openSheet({ title: '서명·도장 넣기', content, wide: true })
}

// ─────────────────────────────────────────────────────────────
// Word(.docx) 문서 보기 · HWPX로 가져오기
// ─────────────────────────────────────────────────────────────

const DOCX_PATTERN = /\.docx$/i

const scriptLoads = new Map()

/** 예전 방식(클래식 스크립트)으로 붙인다 — 배포본 라이브러리가 window에 스스로를 단다. */
function loadClassicScript(path) {
  const url = new URL(path, import.meta.url).href
  if (scriptLoads.has(url)) return scriptLoads.get(url)
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = url
    script.async = true
    script.onload = () => resolve(true)
    script.onerror = () => reject(new Error(`${path} 를 불러오지 못했습니다.`))
    document.head.append(script)
  })
  scriptLoads.set(url, promise)
  promise.catch(() => scriptLoads.delete(url))
  return promise
}

async function mammothLib() {
  if (window.mammoth) return window.mammoth
  await loadClassicScript('./vendor/mammoth.browser.min.js')
  if (!window.mammoth) throw new Error('Word 문서 변환기를 불러오지 못했습니다.')
  return window.mammoth
}

async function readDocx(file) {
  const mammoth = await mammothLib()
  const arrayBuffer = await file.arrayBuffer()
  const [html, text] = await Promise.all([
    mammoth.convertToHtml({ arrayBuffer }),
    mammoth.extractRawText({ arrayBuffer }),
  ])
  return { html: String(html.value || ''), text: String(text.value || '') }
}

/** Word 표에 테두리를 입힌다 — mammoth 결과에는 표 테두리 정보가 없다. */
function docxHtmlForDocument(html) {
  try {
    const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
    for (const table of parsed.body.querySelectorAll('table')) {
      table.setAttribute('border', '1')
      table.setAttribute('cellspacing', '0')
      table.setAttribute('style', 'border-collapse:collapse;width:100%')
      for (const cell of table.querySelectorAll('th,td')) {
        cell.setAttribute('style', 'border:1px solid #000000;padding:4px 6px;vertical-align:top')
      }
    }
    return parsed.body.innerHTML
  } catch {
    return html
  }
}

function pickDocxFile() {
  let input = document.getElementById('hwp-docx-input')
  if (!input) {
    input = el('input', { id: 'hwp-docx-input', type: 'file', accept: '.docx', hidden: true })
    input.addEventListener('change', () => {
      const file = input.files && input.files[0]
      input.value = ''
      if (file) void openDocxViewer(file)
    })
    document.body.append(input)
  }
  input.click()
}

function openDocxViewer(file, options = {}) {
  const body = el('div', { class: 'hwp-docx' }, spinnerRow(`‘${file.name}’ 읽는 중…`))
  openSheet({ title: 'Word 문서', content: body, wide: true })
  void (async () => {
    try {
      const converted = await readDocx(file)
      const page = el('div', { class: 'hwp-docx__page' })
      page.innerHTML = converted.html.trim()
        ? converted.html
        : '<p class="hwp-docx__empty">문서에 표시할 내용이 없습니다.</p>'
      body.replaceChildren(
        el(
          'div',
          { class: 'hwp-docx__head hwp-row hwp-row--between' },
          el('span', { class: 'hwp-docx__name', text: file.name }),
          el('span', {
            class: 'hwp-note',
            text: `${drive.formatSize(file.size)} · Word 문서${options.driveFile ? ' · 드라이브' : ''}`,
          }),
        ),
        el(
          'div',
          { class: 'hwp-row' },
          sheetButton('HWPX 새 문서로 가져오기', () => void importDocxAsNewDocument(file, converted), 'primary'),
          sheetButton('본문 복사', async () => {
            const copied = await copyText(converted.text)
            say(copied ? 'Word 문서의 글을 복사했습니다.' : '복사하지 못했습니다.', 5000)
          }),
          sheetButton('닫기', () => closeSheet()),
        ),
        el('div', { class: 'hwp-docx__frame' }, page),
        el('p', {
          class: 'hwp-note',
          text: 'Word 문서는 이 화면에서 보기만 합니다. ‘HWPX 새 문서로 가져오기’를 누르면 제목·표·글자 서식이 HWPX 문서로 옮겨집니다.',
        }),
      )
    } catch (error) {
      body.replaceChildren(
        el('div', { class: 'hwp-row hwp-row--error', text: error.message || 'Word 문서를 읽지 못했습니다.' }),
        el('div', { class: 'hwp-row' }, sheetButton('닫기', () => closeSheet())),
      )
    }
  })()
}

let blankTemplateBytes = null

async function loadBlankTemplate() {
  if (blankTemplateBytes) return blankTemplateBytes
  const response = await fetch(new URL('./templates/blank.hwpx', import.meta.url).href)
  if (!response.ok) throw new Error('새 문서 서식을 불러오지 못했습니다.')
  blankTemplateBytes = new Uint8Array(await response.arrayBuffer())
  return blankTemplateBytes
}

function waitUntil(predicate, timeout = 30000, interval = 150) {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = () => {
      let ok = false
      try {
        ok = Boolean(predicate())
      } catch {
        ok = false
      }
      if (ok) return resolve(true)
      if (Date.now() - started > timeout) return resolve(false)
      setTimeout(tick, interval)
    }
    tick()
  })
}

async function importDocxAsNewDocument(file, converted) {
  const api = host()
  if (!api || !api.insertHtmlAtCaret || !api.text) {
    say('편집기를 불러오는 중입니다. 잠시 뒤 다시 해 보세요.')
    return
  }
  if (isDirty()) {
    const ok = await askConfirm({
      title: '새 문서로 가져오기',
      message: '지금 문서에 저장하지 않은 변경이 있습니다. Word 문서를 새 HWPX 문서로 가져오면 지금 문서는 닫힙니다.',
      confirmLabel: '가져오기',
    })
    if (!ok) return
  }
  const name = `${file.name.replace(/\.docx$/i, '') || 'Word 문서'}.hwpx`
  let blank
  try {
    blank = await loadBlankTemplate()
  } catch (error) {
    say(error.message || '새 문서 서식을 불러오지 못했습니다.', 6000)
    return
  }
  api.openBytes(blank, name, { skipUnsavedGuard: true })
  const ready = await waitUntil(() => {
    const state = api.state && api.state()
    return state && state.fileName === name && state.pageCount > 0
  }, 45000)
  if (!ready) {
    say('새 문서를 준비하지 못했습니다. 잠시 뒤 다시 해 보세요.', 6000)
    return
  }
  const result = api.insertHtmlAtCaret(docxHtmlForDocument(converted.html))
  if (!result || result.ok === false) {
    say((result && result.message) || 'Word 문서를 문서로 옮기지 못했습니다.', 6000)
    return
  }
  currentDriveFile = null
  currentDriveStatus = ''
  updateStatusButton()
  closeSheet()
  say(`‘${file.name}’을(를) 새 문서로 가져왔습니다. 저장은 HWPX 저장으로 해 주세요.`, 7000)
  setTimeout(() => {
    if (isPhone()) runCommand('view:zoom-fit-width')
  }, 900)
}

/** 편집기의 열기 입력·끌어다 놓기에서 .docx 를 가로채 보기 화면으로 보낸다. */
/** 편집기의 열기 입력이 .docx 도 고를 수 있게 한다(스튜디오가 늦게 accept 를 다시 쓸 수 있다). */
function ensureDocxAccept() {
  const input = document.getElementById('file-input')
  if (!input || /\.docx/i.test(input.accept)) return
  input.accept = `${input.accept}${input.accept ? ',' : ''}.docx`
}

function installDocxInterception() {
  ensureDocxAccept()
  if (document.__hwpDocxWatched) return
  document.__hwpDocxWatched = true
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target
      if (!(target instanceof HTMLInputElement) || target.id !== 'file-input') return
      const file = target.files && target.files[0]
      if (!file || !DOCX_PATTERN.test(file.name)) return
      event.stopPropagation()
      target.value = ''
      void openDocxViewer(file)
    },
    true,
  )
  document.addEventListener(
    'drop',
    (event) => {
      const files = event.dataTransfer && event.dataTransfer.files
      if (!files || files.length === 0) return
      const docx = Array.from(files).find((item) => DOCX_PATTERN.test(item.name))
      if (!docx) return
      event.preventDefault()
      event.stopPropagation()
      void openDocxViewer(docx)
    },
    true,
  )
}

// ─────────────────────────────────────────────────────────────
// 문서 버전 비교 (Diff)
// ─────────────────────────────────────────────────────────────

/** 시트를 닫았다 열어도 고른 문서가 남도록 바깥에 둔다. */
const diffSources = { left: null, right: null }

function diffIgnoresSpace() {
  try {
    const saved = localStorage.getItem(DIFF_SPACE_KEY)
    if (saved === '0') return false
  } catch {
    /* ignore */
  }
  return true
}

async function loadDiffLibs() {
  await loadClassicScript('./vendor/diff.min.js')
  await loadClassicScript('./vendor/diff2html.min.js')
  const cssHref = new URL('./vendor/diff2html.min.css', import.meta.url).href
  if (!document.querySelector(`link[href="${cssHref}"]`)) {
    document.head.append(el('link', { rel: 'stylesheet', href: cssHref, dataset: { hwpDiffCss: '1' } }))
  }
  if (!window.Diff || !window.Diff2Html) throw new Error('비교 도구를 불러오지 못했습니다.')
  return { Diff: window.Diff, Diff2Html: window.Diff2Html }
}

/** 비교용 글자 — 줄 단위로 다듬는다(창 줄바꿈 통일, 필요하면 공백·빈 줄 무시). */
function normalizeDiffText(text, ignoreWhitespace) {
  const value = String(text || '').replace(/\r\n?/g, '\n').replace(/\u000b/g, '\n')
  let lines = value.split('\n').map((line) => (ignoreWhitespace ? line.trim() : line.replace(/[ \t]+$/, '')))
  if (ignoreWhitespace) lines = lines.filter((line) => line.length > 0)
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

async function textOfDiffSource(source) {
  if (!source) throw new Error('문서를 골라 주세요.')
  if (source.kind === 'current') {
    const api = host()
    if (!api || !api.text) throw new Error('편집기를 불러오는 중입니다.')
    const text = api.text()
    if (!text) throw new Error('지금 문서에서 글자를 찾지 못했습니다.')
    return text
  }
  if (DOCX_PATTERN.test(source.name)) {
    const mammoth = await mammothLib()
    const arrayBuffer = source.bytes.buffer.slice(source.bytes.byteOffset, source.bytes.byteOffset + source.bytes.byteLength)
    const result = await mammoth.extractRawText({ arrayBuffer })
    return String(result.value || '')
  }
  const api = host()
  if (!api || !api.textOf) throw new Error('편집기를 불러오는 중입니다.')
  return api.textOf(source.bytes, source.name)
}

function pickLocalDocumentModal() {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept: '.hwp,.hwpx,.hml,.docx', hidden: true })
    input.addEventListener('change', () => {
      const file = input.files && input.files[0]
      input.remove()
      resolve(file || null)
    })
    document.body.append(input)
    input.click()
  })
}

/** 드라이브 문서 고르기 — 시트 위에 얹는 작은 목록. */
function openDrivePicker({ onPick }) {
  const state = { folderId: '', trail: [], busy: false }
  const crumbs = el('div', { class: 'hwp-row hwp-row--muted hwp-diff__crumbs' })
  const body = el('div', { class: 'hwp-drive-pick' })
  const filter = el('input', {
    type: 'search',
    class: 'hwp-input',
    placeholder: '이름으로 거르기',
    autocomplete: 'off',
  })

  const render = (result) => {
    crumbs.replaceChildren()
    if (state.trail.length > 1) {
      crumbs.append(
        sheetButton('← 위로', () => {
          state.folderId = state.trail[state.trail.length - 2].id
          void load()
        }, 'plain'),
        el('span', { text: state.trail.map((item) => item.name).join(' › ') }),
      )
    } else {
      crumbs.append(el('span', { text: '문서함' }))
    }
    const query = filter.value.trim().toLowerCase()
    const folders = (result.folders || []).filter((folder) => !query || folder.name.toLowerCase().includes(query))
    const files = (result.files || []).filter((file) => !query || file.name.toLowerCase().includes(query))
    const rows = []
    for (const folder of folders) {
      rows.push(
        el('button', {
          type: 'button',
          class: 'hwp-drive-pick__row',
          onclick: () => {
            state.folderId = folder.id
            filter.value = ''
            void load()
          },
        },
          el('span', { class: 'hwp-drive-pick__icon', text: folder.kind === 'personal' ? '🔒' : '📁' }),
          el('span', { class: 'hwp-drive-pick__name', text: folder.name }),
        ),
      )
    }
    for (const file of files) {
      rows.push(
        el('button', {
          type: 'button',
          class: 'hwp-drive-pick__row',
          dataset: { file: file.name },
          onclick: () => void choose(file),
        },
          el('span', { class: 'hwp-drive-pick__icon', text: /\.hwpx$/i.test(file.name) ? '📄' : '📝' }),
          el('span', { class: 'hwp-drive-pick__name', text: file.name }),
          el('span', { class: 'hwp-drive-pick__meta', text: `${drive.formatSize(file.size)} · ${drive.formatTime(file.modifiedTime)}` }),
        ),
      )
    }
    body.replaceChildren(
      ...(rows.length ? rows : [el('div', { class: 'hwp-empty', text: '이 폴더에 문서가 없습니다.' })]),
    )
  }

  const load = async () => {
    if (state.busy) return
    state.busy = true
    body.replaceChildren(spinnerRow('문서함을 불러오는 중…'))
    try {
      const result = await drive.list(state.folderId)
      state.result = result
      state.trail = result.path || []
      state.busy = false
      render(result)
    } catch (error) {
      state.busy = false
      body.replaceChildren(el('div', { class: 'hwp-row hwp-row--error', text: error.message || '문서함을 불러오지 못했습니다.' }))
    }
  }

  const choose = async (file) => {
    body.replaceChildren(spinnerRow(`‘${file.name}’ 읽는 중…`))
    try {
      const { bytes } = await drive.readFile(file.id)
      closeModal()
      onPick({ name: file.name, bytes })
    } catch (error) {
      body.replaceChildren(el('div', { class: 'hwp-row hwp-row--error', text: error.message || '파일을 읽지 못했습니다.' }))
    }
  }

  filter.addEventListener('input', () => {
    if (state.result) render(state.result)
  })

  openModal({
    title: '드라이브에서 고르기',
    content: el('div', { class: 'hwp-stack' }, crumbs, filter, body),
  })
  void load()
}

function openDiffSheet() {
  const result = el('div', { class: 'hwp-diff__result', hidden: true })
  const status = el('div', { class: 'hwp-diff__status hwp-row hwp-row--muted' })
  const runButton = sheetButton('비교하기', () => void run(), 'primary')

  const sourceName = (side) => {
    const node = el('span', { class: 'hwp-diff__name' })
    node.dataset.side = side
    return node
  }
  const names = { left: sourceName('left'), right: sourceName('right') }

  const paint = () => {
    for (const side of ['left', 'right']) {
      const source = diffSources[side]
      names[side].textContent = source ? source.name : '문서를 골라 주세요'
      names[side].classList.toggle('is-empty', !source)
    }
  }

  const pickFile = async (side) => {
    const file = await pickLocalDocumentModal()
    if (!file) return
    const bytes = new Uint8Array(await file.arrayBuffer())
    diffSources[side] = { kind: 'file', name: file.name, bytes }
    paint()
    status.textContent = ''
  }

  const useCurrent = (side) => {
    const state = host() && host().state()
    if (!state || !state.fileName) {
      say('먼저 문서를 열어 주세요.')
      return
    }
    diffSources[side] = { kind: 'current', name: `${state.fileName} (지금 문서)` }
    paint()
    status.textContent = ''
  }

  const useDrive = (side) => {
    if (!drive.currentUser()) {
      say('드라이브 로그인이 필요합니다. ☰ → 드라이브 계정에서 로그인해 주세요.', 6000)
      return
    }
    openDrivePicker({
      onPick: ({ name, bytes }) => {
        diffSources[side] = { kind: 'drive', name, bytes }
        paint()
        status.textContent = ''
      },
    })
  }

  const rowFor = (side, title, hint) =>
    el(
      'div',
      { class: 'hwp-diff__row' },
      el('div', { class: 'hwp-diff__label' }, el('strong', { text: title }), el('span', { class: 'hwp-diff__hint', text: hint })),
      el(
        'div',
        { class: 'hwp-diff__pick' },
        names[side],
        el(
          'div',
          { class: 'hwp-row' },
          sheetButton('현재 문서', () => useCurrent(side), 'plain'),
          sheetButton('내 기기', () => void pickFile(side), 'plain'),
          sheetButton('드라이브', () => useDrive(side), 'plain'),
        ),
      ),
    )

  const spaceCheck = el('input', { type: 'checkbox', class: 'hwp-check__input', checked: diffIgnoresSpace() })
  spaceCheck.addEventListener('change', () => {
    try {
      localStorage.setItem(DIFF_SPACE_KEY, spaceCheck.checked ? '1' : '0')
    } catch {
      /* ignore */
    }
  })

  const run = async () => {
    const left = diffSources.left
    const right = diffSources.right
    if (!left || !right) {
      status.textContent = '비교할 두 문서를 골라 주세요.'
      return
    }
    runButton.disabled = true
    result.hidden = true
    status.textContent = '두 문서의 글자를 뽑는 중…'
    try {
      const { Diff, Diff2Html } = await loadDiffLibs()
      const [leftText, rightText] = await Promise.all([textOfDiffSource(left), textOfDiffSource(right)])
      const before = normalizeDiffText(leftText, spaceCheck.checked)
      const after = normalizeDiffText(rightText, spaceCheck.checked)
      const stats = { added: 0, removed: 0 }
      for (const part of Diff.diffLines(before, after)) {
        if (part.added) stats.added += part.count || 0
        else if (part.removed) stats.removed += part.count || 0
      }
      const label = (source) => source.name.replace(/ \(지금 문서\)$/, '')
      if (before === after) {
        result.hidden = false
        result.replaceChildren(el('div', { class: 'hwp-diff__same', text: '두 문서의 글자가 같습니다.' }))
        status.textContent = '차이 0줄'
        return
      }
      const patch = Diff.createTwoFilesPatch(label(left), label(right), before, after, '', '', { context: 4 })
      const rendered = el('div', {
        class: 'hwp-diff__view',
        html: Diff2Html.html(patch, { drawFileList: false, matching: 'lines', outputFormat: 'line-by-line' }),
      })
      result.hidden = false
      result.replaceChildren(
        el(
          'div',
          { class: 'hwp-diff__files' },
          el('span', { class: 'hwp-diff__file', text: label(left) }),
          el('span', { class: 'hwp-diff__arrow', text: '→' }),
          el('span', { class: 'hwp-diff__file', text: label(right) }),
        ),
        rendered,
      )
      status.textContent = `추가 ${stats.added}줄 · 삭제 ${stats.removed}줄`
    } catch (error) {
      status.textContent = error.message || '비교하지 못했습니다.'
    } finally {
      runButton.disabled = false
    }
  }

  const content = el(
    'div',
    { class: 'hwp-diff' },
    el('p', {
      class: 'hwp-note',
      text: '두 문서(HWP·HWPX·Word)의 글자를 줄 단위로 견줍니다. 빨간 줄은 이전 문서에만, 초록 줄은 이후 문서에만 있는 글입니다. 서식·그림은 견주지 않습니다.',
    }),
    rowFor('left', '이전', '고치기 전'),
    rowFor('right', '이후', '고친 뒤'),
    el(
      'div',
      { class: 'hwp-row hwp-row--between' },
      el('label', { class: 'hwp-check' }, spaceCheck, el('span', { class: 'hwp-check__text', text: '공백·빈 줄 무시' })),
      runButton,
    ),
    status,
    result,
  )

  paint()
  openSheet({ title: '버전 비교 (Diff)', content, wide: true })
}

// ─────────────────────────────────────────────────────────────
// ✨ 스파크 AI — 문서 글 다듬기 (BYOK: 키는 이 브라우저에만)
// ─────────────────────────────────────────────────────────────

const AI_PROVIDER_KEY = 'hwp-web:ai:provider'
const AI_KEY_PREFIX = 'hwp-web:ai:key:'
const AI_MODEL_PREFIX = 'hwp-web:ai:model:'
const AI_PROVIDERS = {
  gemini: { label: 'Gemini', model: 'gemini-2.5-flash', hint: 'aistudio.google.com 에서 발급' },
  openai: { label: 'OpenAI', model: 'gpt-4o-mini', hint: 'platform.openai.com 에서 발급' },
  claude: { label: 'Claude', model: 'claude-sonnet-4-5', hint: 'console.anthropic.com 에서 발급' },
}
const AI_TASKS = [
  {
    id: 'proofread',
    label: '맞춤법·문맥 교정',
    hint: '오타·띄어쓰기·문맥',
    system: '너는 한국어 문서 교정자다. 맞춤법, 띄어쓰기, 조사, 문맥에 맞지 않는 표현을 고친다. 원문의 뜻과 사실, 문단 구성을 바꾸지 않는다. 설명 없이 교정한 본문만 출력한다.',
  },
  {
    id: 'tone',
    label: '공문·보고서 톤',
    hint: '정중하고 간결하게',
    system: '너는 한국 공공기관·대학의 공문과 보고서를 다듬는 편집자다. 존댓말과 개조식 표현을 자연스럽게 쓰고, 과장·감성적 표현을 덜어 간결하고 단정하게 만든다. 사실과 수치는 그대로 둔다. 설명 없이 다듬은 본문만 출력한다.',
  },
  {
    id: 'translate',
    label: '영문 번역',
    hint: '뜻을 살려 자연스럽게',
    system: '너는 한국어 학술·행정 문서를 영어로 옮기는 번역가다. 뜻을 정확히 살리면서 자연스러운 영어로 번역하고, 고유명사·기관명·수치는 그대로 둔다. 설명 없이 번역문만 출력한다.',
  },
  {
    id: 'summary',
    label: '핵심 요약',
    hint: '불릿 3~6개',
    system: '너는 문서 요약자다. 주어진 글의 핵심 주장·결정·수치·할 일만 골라 한국어 불릿 3~6개로 요약한다. 없는 내용을 지어내지 않는다.',
  },
]

function aiConfig() {
  let provider = 'gemini'
  let key = ''
  let model = ''
  try {
    provider = localStorage.getItem(AI_PROVIDER_KEY) || 'gemini'
    if (!AI_PROVIDERS[provider]) provider = 'gemini'
    key = localStorage.getItem(AI_KEY_PREFIX + provider) || ''
    model = localStorage.getItem(AI_MODEL_PREFIX + provider) || AI_PROVIDERS[provider].model
  } catch {
    /* 저장소를 못 쓰면 기본값 */
  }
  return { provider, key, model }
}

function saveAiConfig({ provider, key, model }) {
  try {
    localStorage.setItem(AI_PROVIDER_KEY, provider)
    if (key) localStorage.setItem(AI_KEY_PREFIX + provider, key)
    else localStorage.removeItem(AI_KEY_PREFIX + provider)
    if (model) localStorage.setItem(AI_MODEL_PREFIX + provider, model)
  } catch {
    /* ignore */
  }
}

async function fetchJson(url, options, timeout = 90000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetch(url, { ...options, signal: controller.signal })
    const text = await response.text()
    let data = null
    try {
      data = JSON.parse(text)
    } catch {
      /* JSON 이 아니면 아래에서 오류로 다룬다 */
    }
    if (!response.ok) {
      const detail = data && data.error && (data.error.message || data.error.status)
      throw new Error(detail || `AI 서버가 오류를 돌려줬습니다 (${response.status}).`)
    }
    if (!data) throw new Error('AI 응답을 읽지 못했습니다.')
    return data
  } catch (error) {
    if (error && error.name === 'AbortError') throw new Error('AI 응답이 늦습니다. 잠시 뒤 다시 해 보세요.')
    if (error instanceof TypeError) throw new Error('AI 서버에 연결하지 못했습니다. 인터넷과 API 키를 확인해 주세요.')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function askSparkAi({ provider, key, model, system, text }) {
  if (!key) throw new Error('API 키를 먼저 넣고 저장해 주세요.')
  const prompt = `${text}`
  if (provider === 'gemini') {
    const url =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`
    const data = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096 },
      }),
    })
    const parts = data.candidates && data.candidates[0] && data.candidates[0].content
      ? data.candidates[0].content.parts || []
      : []
    const answer = parts.map((part) => part.text || '').join('').trim()
    if (!answer) throw new Error('AI가 빈 답을 돌려줬습니다.')
    return answer
  }
  if (provider === 'openai') {
    const data = await fetchJson('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: prompt },
        ],
      }),
    })
    const answer = data.choices && data.choices[0] && data.choices[0].message
      ? String(data.choices[0].message.content || '').trim()
      : ''
    if (!answer) throw new Error('AI가 빈 답을 돌려줬습니다.')
    return answer
  }
  const data = await fetchJson('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      temperature: 0.2,
      system,
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  const answer = (data.content || []).map((part) => part.text || '').join('').trim()
  if (!answer) throw new Error('AI가 빈 답을 돌려줬습니다.')
  return answer
}

function openSparkAiSheet() {
  const config = aiConfig()
  const status = el('div', { class: 'hwp-row hwp-row--muted hwp-ai__status' })
  const source = el('textarea', {
    class: 'hwp-input hwp-ai__text',
    rows: 6,
    placeholder: '다듬을 글을 불러오거나 붙여 넣으세요.',
  })
  const result = el('textarea', {
    class: 'hwp-input hwp-ai__text hwp-ai__result',
    rows: 6,
    readonly: true,
    placeholder: '스파크가 다듬은 결과가 여기에 나옵니다.',
  })
  const providerSelect = el(
    'select',
    { class: 'hwp-input' },
    ...Object.entries(AI_PROVIDERS).map(([value, info]) =>
      el('option', { value, text: info.label })),
  )
  providerSelect.value = config.provider
  const modelInput = el('input', { type: 'text', class: 'hwp-input', value: config.model })
  const keyInput = el('input', {
    type: 'password',
    class: 'hwp-input',
    value: config.key,
    autocomplete: 'off',
    placeholder: 'API 키 (이 기기에만 저장됩니다)',
  })
  const keyHint = el('span', { class: 'hwp-field__hint', text: AI_PROVIDERS[config.provider].hint })

  const currentConfig = () => ({
    provider: providerSelect.value,
    model: modelInput.value.trim() || AI_PROVIDERS[providerSelect.value].model,
    key: keyInput.value.trim(),
  })
  const saveConfig = () => {
    const value = currentConfig()
    saveAiConfig(value)
    status.className = 'hwp-row hwp-row--muted hwp-ai__status'
    status.textContent = `${AI_PROVIDERS[value.provider].label} 설정을 이 기기에 저장했습니다.`
  }
  const reloadProvider = () => {
    const provider = providerSelect.value
    let key = ''
    let model = AI_PROVIDERS[provider].model
    try {
      key = localStorage.getItem(AI_KEY_PREFIX + provider) || ''
      model = localStorage.getItem(AI_MODEL_PREFIX + provider) || model
    } catch {
      /* ignore */
    }
    keyInput.value = key
    modelInput.value = model
    keyHint.textContent = AI_PROVIDERS[provider].hint
  }
  providerSelect.addEventListener('change', reloadProvider)

  const loadSelection = () => {
    const api = host()
    const text = api && api.selectionText ? api.selectionText() : ''
    if (!text) {
      status.className = 'hwp-row hwp-row--error hwp-ai__status'
      status.textContent = '선택한 글자가 없습니다. 문서에서 먼저 범위를 잡아 주세요.'
      return
    }
    source.value = text
    status.className = 'hwp-row hwp-row--muted hwp-ai__status'
    status.textContent = `선택 영역 ${text.length.toLocaleString()}자를 불러왔습니다.`
  }
  const loadDocument = () => {
    const api = host()
    const text = api && api.text ? api.text() : ''
    if (!text) {
      status.className = 'hwp-row hwp-row--error hwp-ai__status'
      status.textContent = '문서에서 글자를 찾지 못했습니다.'
      return
    }
    source.value = text
    status.className = 'hwp-row hwp-row--muted hwp-ai__status'
    status.textContent = `문서 전체 ${text.length.toLocaleString()}자를 불러왔습니다.`
  }

  const taskButtons = []
  const runTask = async (task) => {
    const value = currentConfig()
    if (!value.key) {
      status.className = 'hwp-row hwp-row--error hwp-ai__status'
      status.textContent = 'API 키를 넣고 저장해 주세요.'
      keyInput.focus()
      return
    }
    const text = source.value.trim()
    if (!text) {
      status.className = 'hwp-row hwp-row--error hwp-ai__status'
      status.textContent = '먼저 다듬을 글을 불러오거나 붙여 넣어 주세요.'
      source.focus()
      return
    }
    saveAiConfig(value)
    taskButtons.forEach((button) => { button.disabled = true })
    status.className = 'hwp-row hwp-row--muted hwp-ai__status'
    status.replaceChildren(spinnerRow(`스파크가 ${task.label} 중…`))
    try {
      const answer = await askSparkAi({ ...value, system: task.system, text })
      result.value = answer
      status.className = 'hwp-row hwp-row--muted hwp-ai__status'
      status.textContent = `완료 · ${answer.length.toLocaleString()}자`
    } catch (error) {
      status.className = 'hwp-row hwp-row--error hwp-ai__status'
      status.textContent = error.message || 'AI에 물어보지 못했습니다.'
    } finally {
      taskButtons.forEach((button) => { button.disabled = false })
    }
  }

  for (const task of AI_TASKS) {
    const button = el(
      'button',
      { type: 'button', class: 'hwp-ai__task', onclick: () => void runTask(task) },
      el('span', { class: 'hwp-ai__task-label', text: task.label }),
      el('span', { class: 'hwp-ai__task-hint', text: task.hint }),
    )
    taskButtons.push(button)
  }

  const content = el(
    'div',
    { class: 'hwp-stack hwp-ai' },
    el('p', {
      class: 'hwp-note',
      text: '내 API 키로 스파크를 부릅니다. 키는 이 브라우저(localStorage)에만 저장되고, 다듬기를 누를 때 이 글만 AI 서비스로 보냅니다.',
    }),
    el(
      'div',
      { class: 'hwp-ai__config' },
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '서비스' }), providerSelect),
      el('label', { class: 'hwp-field' }, el('span', { class: 'hwp-field__label', text: '모델 ID' }), modelInput),
      el(
        'label',
        { class: 'hwp-field' },
        el('span', { class: 'hwp-field__label', text: 'API 키' }),
        keyInput,
        keyHint,
      ),
      el('div', { class: 'hwp-row' }, sheetButton('설정 저장', saveConfig, 'plain')),
    ),
    el('div', { class: 'hwp-section-label', text: '다듬을 글' }),
    source,
    el(
      'div',
      { class: 'hwp-row' },
      sheetButton('선택 영역 불러오기', loadSelection, 'plain'),
      sheetButton('전체 문서 불러오기', loadDocument, 'plain'),
      sheetButton('지우기', () => { source.value = ''; result.value = '' }, 'plain'),
    ),
    el('div', { class: 'hwp-ai__tasks' }, taskButtons),
    status,
    el('div', { class: 'hwp-section-label', text: '결과' }),
    result,
    el(
      'div',
      { class: 'hwp-row' },
      sheetButton('복사', async () => {
        const copied = await copyText(result.value)
        say(copied ? 'AI 결과를 복사했습니다.' : '복사하지 못했습니다.', 5000)
      }, 'plain'),
      sheetButton('커서 위치에 삽입', () => {
        const api = host()
        if (!api || !api.insertTextAtCaret) {
          say('편집기를 불러오는 중입니다.')
          return
        }
        const outcome = api.insertTextAtCaret(result.value)
        if (!outcome || outcome.ok === false) {
          say((outcome && outcome.message) || '글자를 넣지 못했습니다.', 6000)
          return
        }
        closeSheet()
        say('AI 결과를 커서 위치에 넣었습니다.', 6000)
      }, 'primary'),
    ),
    el('p', {
      class: 'hwp-note',
      text: '"커서 위치에 삽입"은 지금 커서 자리에 결과를 그대로 넣습니다(되돌리기 가능). 원문을 바꾸려면 먼저 문서에서 범위를 잡아 두세요.',
    }),
  )

  openSheet({ title: '✨ 스파크 AI', content, wide: true })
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

/**
 * 지난번 로그인이 '이 탭에서만'(로그인 유지 끔)이었다면 공용 기기로 보고
 * 이 기기의 임시저장(복구본)을 지운다 — 다음 사람에게 남기지 않는다.
 */
async function maybeClearPublicDrafts() {
  let tabOnly = false
  try {
    tabOnly = drive.takeTabOnlyMark()
  } catch {
    tabOnly = false
  }
  if (!tabOnly) return
  const api = host()
  if (!api || !api.autosave) return
  try {
    await api.autosave.clear()
  } catch {
    /* ignore */
  }
}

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
  void maybeClearPublicDrafts()
  const bar = buildBar(api)
  root.insertBefore(bar, root.firstChild)
  document.documentElement.classList.add('hwp-web-shell')
  setSimple(simpleChromeEnabled())
  installPinchZoom()
  installDocxInterception()
  const link = deepLinkTarget()
  if (link) {
    setTimeout(() => {
      if (link.open) void openDriveFileFromLink({ fileId: link.open, name: link.name })
      else void openDriveFolderFromLink({ folderId: link.folder })
    }, 700)
  }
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
