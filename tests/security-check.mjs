/**
 * 문서함 서버 권한 검사 — 공용폴더/개인 폴더 분리와 FORBIDDEN 차단을 API로 직접 확인한다.
 *
 *   GAS_URL=<배포한 웹앱 주소> node tests/security-check.mjs
 *   (GAS_URL이 없으면 로컬 가짜 서버를 띄워 같은 검사를 한다)
 *
 * 확인하는 것
 *  - admin/test 로그인, 각자 보이는 폴더(공용폴더 + 내 개인 폴더뿐)
 *  - test가 admin 개인 폴더 목록·관리자 개인 문서 읽기/덮어쓰기 → FORBIDDEN
 *  - 공용폴더/개인 폴더 같은 기본 폴더의 이름 바꾸기·삭제 → FORBIDDEN
 *  - 문서함 맨 위에 폴더 만들기·파일 저장 → INVALID_TARGET
 *  - 검색 결과에 남의 개인 문서가 없음
 *  - admin은 자기 개인 문서를 열 수 있음
 */
import { startMockDrive } from './mock-gas.mjs'

const GAS = process.env.GAS_URL || ''
const USING_MOCK = !GAS
const ADMIN_ID = process.env.ADMIN_ID || 'admin'
const ADMIN_PW = process.env.ADMIN_PW || process.env.DRIVE_ADMIN_PW || (USING_MOCK ? 'snrlab-admin' : 'Snrlab2026!')
const TEST_ID = process.env.DRIVE_ID || 'test'
const TEST_PW = process.env.DRIVE_PW || (USING_MOCK ? 'test1234' : 'test2026')

const report = []
function check(name, ok, detail) {
  report.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

let endpoint = GAS
let mock = null
if (!endpoint) {
  mock = await startMockDrive({ port: 8794 })
  endpoint = mock.url
}

async function call(payload) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  })
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`응답을 읽지 못했습니다: ${text.slice(0, 200)}`)
  }
}

async function login(id, pw) {
  const result = await call({ action: 'login', id, pw })
  if (!result.ok) throw new Error(`${id} 로그인 실패: ${result.code} ${result.message}`)
  return result
}

const admin = await login(ADMIN_ID, ADMIN_PW)
const test = await login(TEST_ID, TEST_PW)
check('admin·test 로그인', Boolean(admin.token && test.token), `${admin.user.id}/${test.user.id}`)

const adminRoot = await call({ action: 'list', token: admin.token })
const testRoot = await call({ action: 'list', token: test.token })
const names = (result) => (result.folders || []).map((f) => f.name)
check(
  'admin 화면: 공용폴더 + 개인_admin',
  names(adminRoot).includes('공용폴더') && names(adminRoot).includes(`개인_${ADMIN_ID}`),
  names(adminRoot).join(', '),
)
check(
  'test 화면: 공용폴더 + 개인_test만 (다른 개인 폴더 없음)',
  names(testRoot).includes('공용폴더') &&
    names(testRoot).includes(`개인_${TEST_ID}`) &&
    !names(testRoot).includes(`개인_${ADMIN_ID}`),
  names(testRoot).join(', '),
)

const sharedId = (testRoot.folders.find((f) => f.kind === 'shared') || {}).id
const adminPersonalId = (adminRoot.folders.find((f) => f.kind === 'personal') || {}).id
check('공용폴더·관리자 개인 폴더 id 확인', Boolean(sharedId && adminPersonalId), `${sharedId} / ${adminPersonalId}`)

// 관리자 개인 폴더의 민감 문서
const adminPersonal = await call({ action: 'list', token: admin.token, folderId: adminPersonalId })
const sensitive = (adminPersonal.files || [])[0]
check(
  '민감 서식이 admin 개인 폴더로 옮겨졌다',
  Boolean(sensitive) && /전문가활용비|서명/.test(sensitive.name),
  sensitive ? sensitive.name : '(없음)',
)

if (adminPersonalId && adminPersonalId !== (testRoot.folders.find((f) => f.kind === 'personal') || {}).id) {
  const listAsTest = await call({ action: 'list', token: test.token, folderId: adminPersonalId })
  check('test: 관리자 개인 폴더 목록 요청 → FORBIDDEN', listAsTest.ok === false && listAsTest.code === 'FORBIDDEN', `${listAsTest.code}`)
}

if (sensitive) {
  const readAsTest = await call({ action: 'read', token: test.token, fileId: sensitive.id })
  check('test: 관리자 개인 문서 열기 → FORBIDDEN', readAsTest.ok === false && readAsTest.code === 'FORBIDDEN', `${readAsTest.code}`)
  const overwriteAsTest = await call({
    action: 'save',
    token: test.token,
    mode: 'overwrite',
    fileId: sensitive.id,
    name: sensitive.name,
    data: Buffer.from('not allowed').toString('base64'),
  })
  check('test: 관리자 개인 문서 덮어쓰기 → FORBIDDEN', overwriteAsTest.ok === false && overwriteAsTest.code === 'FORBIDDEN', `${overwriteAsTest.code}`)
  const trashAsTest = await call({ action: 'trash', token: test.token, fileId: sensitive.id })
  check('test: 관리자 개인 문서 삭제 → FORBIDDEN', trashAsTest.ok === false && trashAsTest.code === 'FORBIDDEN', `${trashAsTest.code}`)
  const linkAsTest = await call({ action: 'link', token: test.token, fileId: sensitive.id })
  check('test: 관리자 개인 문서 링크 → FORBIDDEN', linkAsTest.ok === false && linkAsTest.code === 'FORBIDDEN', `${linkAsTest.code}`)

  const readAsAdmin = await call({ action: 'read', token: admin.token, fileId: sensitive.id })
  check('admin: 자기 개인 문서는 열린다', readAsAdmin.ok === true, `${readAsAdmin.ok}`)
}

if (sharedId) {
  const renameShared = await call({ action: 'rename', token: test.token, folderId: sharedId, name: '바꿔치기' })
  check('공용폴더 이름 바꾸기 → FORBIDDEN', renameShared.ok === false && renameShared.code === 'FORBIDDEN', `${renameShared.code}`)
  const trashShared = await call({ action: 'trash', token: test.token, folderId: sharedId })
  check('공용폴더 삭제 → FORBIDDEN', trashShared.ok === false && trashShared.code === 'FORBIDDEN', `${trashShared.code}`)
}

const testPersonalId = (testRoot.folders.find((f) => f.kind === 'personal') || {}).id
if (testPersonalId) {
  const renamePersonal = await call({ action: 'rename', token: test.token, folderId: testPersonalId, name: '개인_바꿈' })
  check('내 개인 폴더 이름 바꾸기 → FORBIDDEN', renamePersonal.ok === false && renamePersonal.code === 'FORBIDDEN', `${renamePersonal.code}`)
  const trashPersonal = await call({ action: 'trash', token: test.token, folderId: testPersonalId })
  check('내 개인 폴더 삭제 → FORBIDDEN', trashPersonal.ok === false && trashPersonal.code === 'FORBIDDEN', `${trashPersonal.code}`)
}

const mkdirAtRoot = await call({ action: 'mkdir', token: test.token, parentId: adminRoot.rootId, name: '루트폴더' })
check('문서함 맨 위에 폴더 만들기 → INVALID_TARGET', mkdirAtRoot.ok === false && mkdirAtRoot.code === 'INVALID_TARGET', `${mkdirAtRoot.code}`)

const saveAtRoot = await call({
  action: 'save',
  token: test.token,
  mode: 'new',
  folderId: adminRoot.rootId,
  name: '루트저장시험.hwp',
  data: Buffer.from('x').toString('base64'),
})
check('문서함 맨 위에 저장 → INVALID_TARGET', saveAtRoot.ok === false && saveAtRoot.code === 'INVALID_TARGET', `${saveAtRoot.code}`)

const searchForbidden = await call({ action: 'search', token: test.token, query: '기본기입' })
const hits = (searchForbidden.results || []).map((item) => item.name)
check(
  '검색에도 다른 개인 폴더 문서는 없다',
  searchForbidden.ok === true && !hits.some((name) => /전문가활용비|기본기입/.test(name)),
  hits.join(', ') || '(0건)',
)

const searchShared = await call({ action: 'search', token: test.token, query: '자문' })
check('검색은 공용폴더 문서를 찾는다', searchShared.ok === true && (searchShared.results || []).length > 0, `${(searchShared.results || []).length}건`)

// 내 개인 폴더에 저장 — 새 파일은 기본으로 개인 폴더에 들어간다
const saveOwn = await call({
  action: 'save',
  token: test.token,
  mode: 'new',
  name: `_권한검사_삭제예정_${Date.now()}.hwp`,
  data: Buffer.from('test bytes').toString('base64'),
})
check(
  '기본 저장 위치는 내 개인 폴더',
  saveOwn.ok === true && saveOwn.folder && /^개인_/.test(saveOwn.folder.name),
  saveOwn.ok ? saveOwn.folder.name : `${saveOwn.code}`,
)
if (saveOwn.ok && saveOwn.file) {
  const trash = await call({ action: 'trash', token: test.token, fileId: saveOwn.file.id })
  check('내 개인 문서는 내가 휴지통으로 옮길 수 있다', trash.ok === true, `${trash.ok}`)
}

const failed = report.filter((item) => !item.ok)
console.log(`\n${report.length - failed.length}/${report.length} checks passed`)
if (mock) mock.server.close()
if (failed.length) process.exitCode = 1
