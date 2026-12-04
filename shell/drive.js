/**
 * 드라이브 문서함 클라이언트 — Apps Script 웹앱(work/hwp-drive-gas)과 이야기하는 부분.
 *
 * 통신은 CORS 프리플라이트가 없는 POST(text/plain) + JSON 한 덩어리다. 서버는 GAS 웹앱이라
 * Access-Control-Allow-Origin: * 로 답하므로 정적 사이트(GitHub Pages)에서 그대로 읽힌다.
 *
 * 로그인 토큰은 두 곳에 나눠 둔다.
 *  - "로그인 유지"를 켜면 localStorage — 창을 닫아도 30일 남는다(개인 기기).
 *  - 끄면 sessionStorage — 탭/브라우저를 닫으면 자동 로그아웃된다(공용 태블릿).
 */

/** 배포한 Apps Script 웹앱 주소. 설정에서 바꾸면 이 기기에서만 그 주소를 쓴다. */
export const BUILTIN_ENDPOINT =
  'https://script.google.com/macros/s/AKfycbxVhPrX8IUWNft2tLKpO0J2IpZ4KH-ujlOmQqPnkY1Y1NP7W6w-fLsBFRKhR9RHtI8m/exec'

const ENDPOINT_KEY = 'hwp-web:drive:endpoint'
const SESSION_KEY = 'hwp-web:drive:session'
const REMEMBER_KEY = 'hwp-web:drive:remember'
const TAB_ONLY_MARK = 'hwp-web:drive:tab-only'
const RECENT_KEY = 'hwp-web:drive:recent'
const RECENT_MAX = 5
const REQUEST_TIMEOUT_MS = 90000

export class DriveError extends Error {
  constructor(code, message) {
    super(message || code)
    this.name = 'DriveError'
    this.code = code
  }
}

export function endpoint() {
  try {
    const saved = localStorage.getItem(ENDPOINT_KEY)
    if (saved && isAllowedEndpoint(saved)) return saved
  } catch {
    /* storage may be unavailable */
  }
  return BUILTIN_ENDPOINT
}

/** 앱은 https로 배포되므로 주소도 https만 받는다. 로컬 시험용 127.0.0.1만 예외. */
function isAllowedEndpoint(url) {
  return /^https:\/\//.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)
}

export function endpointOverride() {
  try {
    return localStorage.getItem(ENDPOINT_KEY) || ''
  } catch {
    return ''
  }
}

export function setEndpoint(url) {
  const value = String(url || '').trim()
  try {
    if (!value) localStorage.removeItem(ENDPOINT_KEY)
    else localStorage.setItem(ENDPOINT_KEY, value)
  } catch {
    /* ignore */
  }
}

// ── 세션 저장소 (기억하기 / 이 탭에서만) ──────────────────

function readRaw(storage) {
  try {
    const raw = storage.getItem(SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !parsed.token) return null
    return parsed
  } catch {
    return null
  }
}

/** 이 탭에만 둔 세션이 먼저, 없으면 기억해 둔 세션. */
export function session() {
  try {
    const tab = readRaw(sessionStorage)
    if (tab) return { ...tab, remembered: false }
  } catch {
    /* ignore */
  }
  const saved = readRaw(localStorage)
  return saved ? { ...saved, remembered: true } : null
}

function saveSession(value, remember) {
  try {
    if (!value) {
      localStorage.removeItem(SESSION_KEY)
      sessionStorage.removeItem(SESSION_KEY)
      return
    }
    const raw = JSON.stringify(value)
    if (remember) {
      localStorage.setItem(SESSION_KEY, raw)
      sessionStorage.removeItem(SESSION_KEY)
    } else {
      sessionStorage.setItem(SESSION_KEY, raw)
      localStorage.removeItem(SESSION_KEY)
    }
  } catch {
    /* ignore */
  }
}

/** "로그인 유지" 기본값 — 마지막 선택을 기억하고, 처음이면 켜 둔다(예전 동작 그대로). */
export function rememberDefault() {
  try {
    const saved = localStorage.getItem(REMEMBER_KEY)
    if (saved === '0') return false
    if (saved === '1') return true
  } catch {
    /* ignore */
  }
  return true
}

export function setRememberDefault(value) {
  try {
    localStorage.setItem(REMEMBER_KEY, value ? '1' : '0')
  } catch {
    /* ignore */
  }
}

export function clearSession() {
  saveSession(null)
}

function markTabOnly(value) {
  try {
    if (value) localStorage.setItem(TAB_ONLY_MARK, '1')
    else localStorage.removeItem(TAB_ONLY_MARK)
  } catch {
    /* ignore */
  }
}

/**
 * 지난번 로그인이 '이 탭에서만'(로그인 유지 끔)이었는지 — 한 번 읽고 지운다.
 * 공용 기기로 보고 그때 남은 임시저장(복구본)을 지우는 신호로 쓴다.
 */
export function takeTabOnlyMark() {
  try {
    const value = localStorage.getItem(TAB_ONLY_MARK) === '1'
    localStorage.removeItem(TAB_ONLY_MARK)
    return value
  } catch {
    return false
  }
}

export function currentUser() {
  const active = session()
  return active ? active.user || null : null
}

/** 지금 로그인이 이 탭에만 있는가(닫으면 자동 로그아웃). */
export function sessionIsTabOnly() {
  const active = session()
  return Boolean(active && active.remembered === false)
}

// ── 최근 연 문서 (이 기기 · 계정별) ───────────────────────
//
// 바로가기 목록은 기기에 남기되 **계정마다 따로** 둔다. 예전에는 한 칸(RECENT_KEY)뿐이라
// 같은 태블릿에서 아이디만 바꿔도 앞 사람이 열었던 문서 이름이 그대로 보였다.
// 계정 구분이 생기기 전에 쌓인 목록은 누구 것인지 알 수 없으므로 한 번 지운다.

function recentKey() {
  const user = currentUser()
  return user && user.id ? `${RECENT_KEY}:${user.id}` : ''
}

function dropLegacyRecent() {
  try {
    if (localStorage.getItem(RECENT_KEY) !== null) localStorage.removeItem(RECENT_KEY)
  } catch {
    /* ignore */
  }
}

export function recentFiles() {
  dropLegacyRecent()
  const key = recentKey()
  if (!key) return []
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list.filter((item) => item && item.id && item.name).slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

export function rememberRecent(file, folderId) {
  if (!file || !file.id) return
  const key = recentKey()
  if (!key) return
  try {
    const item = {
      id: file.id,
      name: file.name || '문서',
      folderId: folderId || file.folderId || '',
      at: new Date().toISOString(),
    }
    const list = recentFiles().filter((entry) => entry.id !== item.id)
    list.unshift(item)
    localStorage.setItem(key, JSON.stringify(list.slice(0, RECENT_MAX)))
  } catch {
    /* ignore */
  }
}

export function forgetRecent(fileId) {
  const key = recentKey()
  if (!key) return
  try {
    const list = recentFiles().filter((entry) => entry.id !== fileId)
    localStorage.setItem(key, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}

// ── 요청 ─────────────────════════════════════════════════

async function call(action, payload = {}, options = {}) {
  const url = endpoint()
  if (!url) throw new DriveError('NO_ENDPOINT', '드라이브 주소가 설정되지 않았습니다.')
  const token = options.token !== undefined ? options.token : session()?.token
  const body = JSON.stringify({ action, token, ...payload })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeout || REQUEST_TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      redirect: 'follow',
      signal: controller.signal,
    })
  } catch (error) {
    const aborted = error && error.name === 'AbortError'
    throw new DriveError(
      aborted ? 'TIMEOUT' : 'NETWORK',
      aborted
        ? '드라이브 응답이 늦습니다. 잠시 뒤 다시 해 보세요.'
        : '드라이브에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
    )
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) {
    throw new DriveError(`HTTP_${response.status}`, `드라이브가 오류를 돌려줬습니다 (${response.status}).`)
  }
  const text = await response.text()
  let result
  try {
    result = JSON.parse(text)
  } catch {
    throw new DriveError('BAD_RESPONSE', '드라이브 응답을 읽지 못했습니다.')
  }
  if (!result || result.ok !== true) {
    const code = (result && result.code) || 'ERROR'
    if (code === 'SESSION_EXPIRED' || code === 'NO_TOKEN') clearSession()
    throw new DriveError(code, (result && result.message) || '드라이브 요청이 실패했습니다.')
  }
  return result
}

export async function ping() {
  return call('ping', {}, { token: '' })
}

/**
 * @param {string} id
 * @param {string} pw
 * @param {boolean} [remember] true면 localStorage(30일), false면 sessionStorage(탭을 닫으면 로그아웃)
 */
export async function login(id, pw, remember = rememberDefault()) {
  // 서버 토큰도 함께 맞춘다 — 유지를 끄면 1일짜리 토큰을 받는다.
  const result = await call('login', { id, pw, keepLoggedIn: Boolean(remember) }, { token: '' })
  setRememberDefault(Boolean(remember))
  markTabOnly(!remember)
  saveSession(
    {
      token: result.token,
      user: result.user,
      folder: result.folder,
      personal: result.personal || null,
      shared: result.shared || null,
      expiresAt: result.expiresAt,
    },
    Boolean(remember),
  )
  return result
}

export async function logout() {
  const active = session()
  clearSession()
  markTabOnly(false)
  if (!active) return
  try {
    await call('logout', {}, { token: active.token, timeout: 15000 })
  } catch {
    /* 서버 쪽 정리가 실패해도 이 기기에서는 로그아웃 상태로 둔다 */
  }
}

export async function me() {
  const result = await call('me')
  const active = session()
  if (active) {
    saveSession(
      {
        ...active,
        user: result.user,
        folder: result.folder,
        personal: result.personal || null,
        shared: result.shared || null,
      },
      active.remembered !== false,
    )
  }
  return result
}

export async function list(folderId) {
  return call('list', folderId ? { folderId } : {})
}

export async function search(query) {
  return call('search', { query })
}

export async function readFile(fileId) {
  const result = await call('read', { fileId })
  return { file: result.file, bytes: base64ToBytes(result.data) }
}

export async function saveBytes({ fileId, folderId, name, mimeType, bytes, mode }) {
  return call('save', {
    fileId: fileId || '',
    folderId: folderId || '',
    name,
    mimeType,
    mode: mode || 'new',
    data: bytesToBase64(bytes),
  })
}

export async function linkFor(fileId) {
  return call('link', { fileId })
}

/** 문서 상태 배지 — '없음'은 빈 문자열. 응답은 {ok, fileId, status:{status,at,by}|null}. */
export const STATUS_LABELS = { draft: '작성중', review: '검토요청', signed: '서명완료' }
export const STATUS_ORDER = ['', 'draft', 'review', 'signed']

export function nextStatus(current) {
  const value = current || ''
  const index = STATUS_ORDER.indexOf(value)
  return STATUS_ORDER[(index < 0 ? 0 : index + 1) % STATUS_ORDER.length]
}

export async function setStatus(fileId, status) {
  return call('status', { fileId, status: status || '' })
}

export async function makeFolder(parentId, name) {
  return call('mkdir', { parentId: parentId || '', name })
}

export async function renameEntry({ fileId, folderId, name }) {
  return call('rename', { fileId: fileId || '', folderId: folderId || '', name })
}

export async function trashEntry({ fileId, folderId }) {
  return call('trash', { fileId: fileId || '', folderId: folderId || '' })
}

export async function changePassword(oldPw, newPw) {
  return call('password', { oldPw, newPw })
}

export async function listUsers() {
  return call('users')
}

export async function addUser({ id, pw, name, role }) {
  return call('adduser', { id, pw, name, role })
}

export async function resetPassword({ id, pw }) {
  return call('resetpw', { id, pw })
}

/** 관리자: 계정 사용 중지(active=false) / 다시 사용(active=true). */
export async function setUserActive({ id, active }) {
  return call('active', { id, active: Boolean(active) })
}

/** 관리자: 계정 삭제(아이디·비밀번호 제거, 그 계정의 세션 종료). */
export async function deleteUser({ id }) {
  return call('deluser', { id })
}

// ── 바이트 ↔ base64 (HWP는 수 MB라 한 번에 String.fromCharCode를 쓰지 않는다) ──

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(base64) {
  const binary = atob(String(base64 || ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** 저장 이름에 쓸 타임스탬프 — 새 파일로 저장할 때 붙인다. */
export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`
  )
}

export function formatSize(bytes) {
  const size = Number(bytes) || 0
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)}MB`
  if (size >= 1024) return `${Math.round(size / 1024)}KB`
  return `${size}B`
}

export function formatTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  const pad = (n) => String(n).padStart(2, '0')
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}월 ${date.getDate()}일`
  }
  return `${date.getFullYear()}. ${date.getMonth() + 1}. ${date.getDate()}.`
}
