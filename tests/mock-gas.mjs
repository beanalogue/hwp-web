/**
 * 로컬 시험용 가짜 문서함 서버 — work/hwp-drive-gas/Code.gs 와 같은 JSON 규약을 흉내 낸다.
 *
 * 배포한 Apps Script 웹앱 없이도 파일 바·시트·드라이브 열기/저장 흐름을 브라우저에서
 * 끝까지 돌려 보기 위한 것이다. 실제 서버와 같은 점: POST, Content-Type: text/plain,
 * JSON 한 덩어리, Access-Control-Allow-Origin: *, 공용폴더/개인 폴더 권한 검사.
 * 다른 점: 계정·파일이 메모리에만 있고, 덮어쓰기는 드라이브 버전 대신 이전 바이트를 남긴다.
 *
 *   node tests/mock-gas.mjs [--port 8792]
 */
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const APP = resolve(new URL('..', import.meta.url).pathname)
const STORE = join(APP, 'artifacts', 'mock-drive')
const SAMPLE_HWP = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const SAMPLE_HWPX = join(APP, 'artifacts', 'saved.hwpx')
const SAMPLE_DOCX = join(APP, 'tests', 'fixtures', 'docx-sample.docx')
const SENSITIVE_NAME = '첨부파일 2_전문가활용비 서식_기본기입(서명).hwp'

const users = new Map([
  ['admin', { id: 'admin', pw: 'snrlab-admin', name: '권찬영', role: 'admin' }],
  ['test', { id: 'test', pw: 'test1234', name: '테스트 계정', role: 'member' }],
])
const sessions = new Map()
const files = new Map() // id -> { id, name, folderId, bytes, modifiedTime, versions: [] }
const statuses = new Map() // fileId -> { status, at, by }
const folders = new Map([
  ['root', { id: 'root', name: 'S&R_HWP_공유문서함', parent: null }],
  ['f-shared', { id: 'f-shared', name: '공용폴더', parent: 'root' }],
  ['f-admin', { id: 'f-admin', name: '개인_admin', parent: 'root' }],
  ['f-test', { id: 'f-test', name: '개인_test', parent: 'root' }],
])
let seq = 1

function newId(prefix) {
  seq += 1
  return `${prefix}${seq}`
}

async function seed() {
  await mkdir(STORE, { recursive: true })
  folders.set('f-lab', { id: 'f-lab', name: '랩 회의', parent: 'f-shared' })
  const add = async (name, bytes, folderId = 'f-shared') => {
    const id = newId('file')
    files.set(id, { id, name, folderId, bytes, modifiedTime: new Date().toISOString(), versions: [] })
  }
  try {
    await add('임상전문가_자문의견서_권찬영.hwp', await readFile(SAMPLE_HWP), 'f-shared')
  } catch {
    /* sample missing — the test uploads through the API instead */
  }
  try {
    await add(SENSITIVE_NAME, Buffer.from('%PDF-1.4 mock sensitive'), 'f-admin')
  } catch {
    /* optional */
  }
  try {
    await add('임상전문가_활용비_서식.hwpx', await readFile(SAMPLE_HWPX), 'f-lab')
  } catch {
    /* optional */
  }
  try {
    await add('연구계획서_초안.docx', await readFile(SAMPLE_DOCX), 'f-shared')
  } catch {
    /* optional */
  }
}

function fail(code, message) {
  return { ok: false, code, message: message || code }
}

function userFromToken(token) {
  const entry = sessions.get(String(token || ''))
  if (!entry) return null
  return users.get(entry.id) || null
}

function topLevel(folderId) {
  let cursor = folders.get(folderId)
  if (!cursor) return null
  while (cursor && cursor.parent && cursor.parent !== 'root') {
    cursor = folders.get(cursor.parent)
  }
  return cursor
}

function areaOf(folderId) {
  const top = topLevel(folderId)
  if (!top) return null
  if (top.id === 'root') return { kind: 'root', top }
  if (top.name === '공용폴더') return { kind: 'shared', top }
  if (top.name.startsWith('개인_')) return { kind: 'personal', owner: top.name.slice(3), top }
  return { kind: 'other', top }
}

function canUse(user, area) {
  if (!area) return false
  if (area.kind === 'root' || area.kind === 'shared') return true
  if (area.kind === 'personal') return area.owner === user.id
  return user.role === 'admin'
}

function personalFolderId(userId) {
  return `f-${userId}`
}

function fileMeta(f) {
  return {
    id: f.id,
    name: f.name,
    size: f.bytes.length,
    modifiedTime: f.modifiedTime,
    mimeType: /\.hwpx$/i.test(f.name)
      ? 'application/hwp+zip'
      : /\.docx$/i.test(f.name)
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/x-hwp',
    url: `https://drive.google.com/file/d/${f.id}/view`,
    status: statuses.get(f.id) || null,
  }
}

function isDoc(name) {
  return /\.(hwp|hwpx|hml|docx)$/i.test(String(name || ''))
}

function folderSummary(user, folderId) {
  const folder = folders.get(folderId) || folders.get('root')
  const area = areaOf(folder.id)
  const atRoot = area && area.kind === 'root'
  const foldersOut = [...folders.values()]
    .filter((f) => f.parent === folder.id && !f.trashed)
    .filter((f) => {
      if (!atRoot) return true
      const child = areaOf(f.id)
      if (child.kind === 'personal') return f.id === personalFolderId(user.id)
      if (child.kind === 'other') return user.role === 'admin'
      return true
    })
    .map((f) => ({ id: f.id, name: f.name, kind: atRoot ? areaOf(f.id).kind : 'folder' }))
  const filesOut = [...files.values()]
    .filter((f) => f.folderId === folder.id)
    .map(fileMeta)
  const path = []
  let cursor = folder
  while (cursor) {
    path.unshift({ id: cursor.id, name: cursor.name })
    cursor = cursor.parent ? folders.get(cursor.parent) : null
  }
  return {
    ok: true,
    folder: { id: folder.id, name: folder.name },
    area: area ? area.kind : 'root',
    path,
    folders: foldersOut,
    files: filesOut.sort((a, b) => (a.modifiedTime < b.modifiedTime ? 1 : -1)),
    rootId: 'root',
    personal: { id: personalFolderId(user.id), name: `개인_${user.id}` },
    shared: { id: 'f-shared', name: '공용폴더' },
  }
}

function requireFolder(user, folderId) {
  const folder = folders.get(folderId || 'root')
  if (!folder) return { error: fail('NO_FOLDER', '폴더를 찾지 못했습니다.') }
  if (!canUse(user, areaOf(folder.id))) return { error: fail('FORBIDDEN', '이 폴더에 접근할 권한이 없습니다.') }
  return { folder }
}

function requireFile(user, fileId) {
  const file = files.get(String(fileId || ''))
  if (!file) return { error: fail('NO_FILE', '파일을 찾지 못했습니다.') }
  if (!canUse(user, areaOf(file.folderId))) return { error: fail('FORBIDDEN', '이 문서에 접근할 권한이 없습니다.') }
  return { file }
}

function handle(body) {
  const action = String(body.action || '')
  if (action === 'ping') return { ok: true, name: 'S&R_HWP_공유문서함', version: 4 }
  if (action === 'login') {
    const id = String(body.id || '').trim().toLowerCase()
    const user = users.get(id)
    if (!user || user.pw !== String(body.pw || '')) {
      return fail('BAD_CREDENTIALS', '아이디 또는 비밀번호가 맞지 않습니다.')
    }
    const token = `tok-${id}-${Date.now()}`
    sessions.set(token, { id })
    return {
      ok: true,
      token,
      expiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
      user: { id: user.id, name: user.name, role: user.role },
      folder: { id: 'root', name: folders.get('root').name },
      personal: { id: personalFolderId(user.id), name: `개인_${user.id}` },
      shared: { id: 'f-shared', name: '공용폴더' },
    }
  }
  if (action === 'logout') {
    sessions.delete(String(body.token || ''))
    return { ok: true }
  }

  const user = userFromToken(body.token)
  if (!user) return fail('SESSION_EXPIRED', '로그인이 만료되었습니다. 다시 로그인해 주세요.')

  if (action === 'me') {
    return {
      ok: true,
      user: { id: user.id, name: user.name, role: user.role },
      folder: { id: 'root', name: folders.get('root').name },
      personal: { id: personalFolderId(user.id), name: `개인_${user.id}` },
      shared: { id: 'f-shared', name: '공용폴더' },
    }
  }
  if (action === 'list') {
    const found = requireFolder(user, body.folderId)
    if (found.error) return found.error
    return folderSummary(user, found.folder.id)
  }
  if (action === 'read') {
    const found = requireFile(user, body.fileId)
    if (found.error) return found.error
    const file = found.file
    return { ok: true, file: fileMeta(file), data: file.bytes.toString('base64') }
  }
  if (action === 'save') {
    const bytes = Buffer.from(String(body.data || ''), 'base64')
    const name = String(body.name || '')
    if (!bytes.length) return fail('MISSING_FIELDS', '저장할 내용이 없습니다.')
    if (!isDoc(name)) return fail('BAD_NAME', 'HWP·HWPX·HML·Word(.docx) 확장자로 저장해 주세요.')
    if (body.mode === 'overwrite' && body.fileId) {
      const found = requireFile(user, body.fileId)
      if (found.error) return found.error
      const file = found.file
      file.versions.push({ at: file.modifiedTime, bytes: file.bytes })
      file.bytes = bytes
      file.modifiedTime = new Date().toISOString()
      if (name) file.name = name
      return { ok: true, mode: 'overwrite', file: fileMeta(file) }
    }
    let folderId = body.folderId || personalFolderId(user.id)
    const found = requireFolder(user, folderId)
    if (found.error) return found.error
    if (areaOf(found.folder.id).kind === 'root') {
      return fail('INVALID_TARGET', '공용폴더나 내 개인 폴더를 골라 저장해 주세요.')
    }
    const id = newId('file')
    const record = { id, name, folderId, bytes, modifiedTime: new Date().toISOString(), versions: [] }
    files.set(id, record)
    return {
      ok: true,
      mode: 'new',
      folder: { id: folderId, name: folders.get(folderId).name },
      file: fileMeta(record),
    }
  }
  if (action === 'link') {
    const found = requireFile(user, body.fileId)
    if (found.error) return found.error
    return { ok: true, url: `https://drive.google.com/file/d/${found.file.id}/view`, access: 'PRIVATE' }
  }
  if (action === 'status') {
    const found = requireFile(user, body.fileId)
    if (found.error) return found.error
    const status = String(body.status || '').trim()
    if (status && !['draft', 'review', 'signed'].includes(status)) {
      return fail('BAD_STATUS', `알 수 없는 문서 상태입니다: ${status}`)
    }
    if (!status) {
      statuses.delete(found.file.id)
      return { ok: true, fileId: found.file.id, status: null }
    }
    const entry = { status, at: new Date().toISOString(), by: user.id }
    statuses.set(found.file.id, entry)
    return { ok: true, fileId: found.file.id, status: entry }
  }
  if (action === 'mkdir') {
    const found = requireFolder(user, body.parentId)
    if (found.error) return found.error
    if (areaOf(found.folder.id).kind === 'root') {
      return fail('INVALID_TARGET', '공용폴더나 개인 폴더 안에서만 새 폴더를 만들 수 있습니다.')
    }
    const name = String(body.name || '').trim()
    if (!name || /[\\/]/.test(name)) return fail('BAD_NAME', '폴더 이름을 확인해 주세요.')
    const id = newId('folder')
    folders.set(id, { id, name, parent: found.folder.id })
    return { ok: true, folder: { id, name }, kind: 'folder' }
  }
  if (action === 'rename') {
    const name = String(body.name || '').trim()
    if (!name) return fail('MISSING_FIELDS', '새 이름을 입력해 주세요.')
    if (body.folderId) {
      const found = requireFolder(user, body.folderId)
      if (found.error) return found.error
      const area = areaOf(found.folder.id)
      if (found.folder.id === area.top.id) {
        return fail('FORBIDDEN', '공용폴더·개인 폴더 같은 기본 폴더는 이름을 바꿀 수 없습니다.')
      }
      found.folder.name = name
      return { ok: true, folder: { id: found.folder.id, name } }
    }
    const found = requireFile(user, body.fileId)
    if (found.error) return found.error
    const finalName = isDoc(name) ? name : `${name}.${(/\.([a-z0-9]+)$/i.exec(found.file.name) || [0, 'hwp'])[1]}`
    found.file.name = finalName
    return { ok: true, file: fileMeta(found.file) }
  }
  if (action === 'trash') {
    if (body.folderId) {
      const found = requireFolder(user, body.folderId)
      if (found.error) return found.error
      const area = areaOf(found.folder.id)
      if (found.folder.id === area.top.id) {
        return fail('FORBIDDEN', '공용폴더·개인 폴더 같은 기본 폴더는 지울 수 없습니다.')
      }
      found.folder.trashed = true
      return { ok: true, trashed: 'folder', id: found.folder.id, name: found.folder.name }
    }
    const found = requireFile(user, body.fileId)
    if (found.error) return found.error
    const file = found.file
    files.delete(file.id)
    statuses.delete(file.id)
    return { ok: true, trashed: 'file', id: file.id, name: file.name }
  }
  if (action === 'search') {
    const query = String(body.query || '').trim().toLowerCase()
    if (!query) return { ok: true, results: [] }
    const results = []
    for (const file of files.values()) {
      if (!isDoc(file.name)) continue
      if (!canUse(user, areaOf(file.folderId))) continue
      if (!file.name.toLowerCase().includes(query)) continue
      results.push({
        ...fileMeta(file),
        folderId: file.folderId,
        path: (() => {
          const chain = []
          let cursor = folders.get(file.folderId)
          while (cursor) {
            chain.unshift(cursor.name)
            cursor = cursor.parent ? folders.get(cursor.parent) : null
          }
          return chain
        })(),
      })
    }
    return { ok: true, results, query: String(body.query || '').trim() }
  }
  if (action === 'users') {
    if (user.role !== 'admin') return fail('FORBIDDEN', '관리자만 할 수 있습니다.')
    return {
      ok: true,
      users: [...users.values()].map((u) => ({ id: u.id, name: u.name, role: u.role })),
    }
  }
  if (action === 'adduser') {
    if (user.role !== 'admin') return fail('FORBIDDEN', '관리자만 할 수 있습니다.')
    const id = String(body.id || '').trim().toLowerCase()
    if (users.has(id)) return fail('DUPLICATE_ID', '이미 있는 아이디입니다.')
    if (String(body.pw || '').length < 6) return fail('WEAK_PASSWORD', '비밀번호는 6자 이상으로 정해 주세요.')
    users.set(id, { id, pw: String(body.pw), name: String(body.name || id), role: 'member' })
    const folderId = newId('folder')
    folders.set(folderId, { id: folderId, name: `개인_${id}`, parent: 'root' })
    return { ok: true, personal: { id: folderId, name: `개인_${id}` } }
  }
  return fail('UNKNOWN_ACTION', `알 수 없는 요청입니다: ${action}`)
}

export async function startMockDrive({ port = 8792 } = {}) {
  await seed()
  const server = createServer(async (req, res) => {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers)
      res.end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(200, headers)
      res.end(JSON.stringify({ ok: true, name: 'mock drive' }))
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch {
      res.writeHead(200, headers)
      res.end(JSON.stringify(fail('BAD_JSON', '요청을 읽지 못했습니다.')))
      return
    }
    let result
    try {
      result = handle(body)
    } catch (error) {
      result = fail('SERVER_ERROR', String(error && error.message ? error.message : error))
    }
    res.writeHead(200, headers)
    res.end(JSON.stringify(result))
  })
  await new Promise((done) => server.listen(port, '127.0.0.1', done))
  return { server, files, folders, statuses, url: `http://127.0.0.1:${port}/exec` }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const portArg = process.argv.indexOf('--port')
  const port = portArg > -1 ? Number(process.argv[portArg + 1]) : 8792
  const { url } = await startMockDrive({ port })
  console.log(`mock drive: ${url}`)
}
