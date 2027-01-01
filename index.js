/**
 * 새로고침 (refresh_button)
 * 코드 버전: v1.9.34
 *
 * ★ 코드를 고칠 때마다 이 버전을 올릴 것!
 *   - style.css 맨 위 버전, 아래 VERSION 도 같은 숫자로 같이 올리기
 */

import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';

const VERSION = 'v1.9.34';
const MODULE = 'refresh_button';
const SELF_PATH = (() => {
    try { return new URL('.', import.meta.url).pathname; } catch { return ''; }
})();
const NAME = '새로고침';
const FLAG = 'rf_manual_reload';   // 버튼으로 직접 새로고침했다는 표시(시각)
const CODE_FLAG = 'rf_code_reload';   // 코드(실리태번·확장)가 일으킨 새로고침 표시(시각)
const USER_FLAG = 'rf_user_reload'; // 당겨서·F5 등 사용자가 브라우저로 한 새로고침(확인됨) 표시(시각)
const ALIVE = 'rf_page_alive';     // 페이지가 마지막으로 살아 있던 때의 상태(탭 단위로 저장)
const DRAFT_KEY = 'rf_draft';        // 입력창 임시저장
const STREAM_KEY = 'rf_stream';      // 출력 중이던 AI 답변 임시저장
const PENDING_KEY = 'rf_stream_pending'; // 복구 대기·실패 기록 (새 생성이 덮어쓰거나 지우지 못하게 따로 보관)
const ALIVE_LS = 'rf_page_alive_ls'; // 같은 기기·같은 앱의 마지막 상태(앱이 통째로 종료돼 탭 저장소가 비었을 때 확인용)
const LOG_MAX = 10;                // 기록은 최신 10개까지만 (경고·오류 기록이 밀려나지 않게 정상 기록을 줄임)
const MAX_INFO = 2;                // 정상(info) 기록은 최신 2건만 보관 (입력창·출력 복구가 한 번에 둘 다 남게)
const DETAIL_MAX = 2600;           // 기록 상세 최대 글자 수
const PAGE_START = Date.now();     // 이 페이지가 열린 시각 (생존 시간 계산용)
const FREEZE_LOG_MIN_MS = 5 * 60 * 1000; // 이 시간 이상 동결됐다가 무사히 돌아온 경우만 기록 (짧은 건 쌓이지 않게)
const DEFAULTS = { enabled: true, confirm: true, guard: true, protect: true, protectForced: true, protectManual: false };
// 기록 등급 라벨 3종: 정상 · 경고 · 오류
const TAGS = { ok: '정상', info: '정상', warn: '경고', fail: '오류', error: '오류' };

let popupOpen = false;
let manualReload = false;
let forcedReload = false;
let directReload = false;   // 직접 새로고침(확장 버튼·브라우저 새로고침, FLAG/USER_FLAG)으로 확인된 경우만 true
let generating = false;
let streamText = '';
let streamStartLen = -1;
let lastStreamSave = 0;
const PROTECT_TTL_MS = 24 * 60 * 60 * 1000; // 임시저장 유효 시간 (24시간 고정) — 백그라운드에 오래 있다 돌아오는 경우를 고려
const SAVE_WAIT_MS = 10000;   // 복구한 답변의 저장(saveChatConditional)을 기다리는 최대 시간
const VERIFY_TRIES = 3;       // 서버 재조회 확인 횟수
const VERIFY_GAP_MS = 700;    // 서버 재조회 간격
const myLockName = `rf-keepalive-${Math.random().toString(36).slice(2)}`;
const myTabLockName = `rf-tab-${Math.random().toString(36).slice(2)}`; // 다른 탭이 열려 있는지 확인용 (방지 설정과 무관하게 항상 쥠)
let lockAbort = null;
let tabLockAbort = null;
let lockErrNoted = false;
let draftTimer = null;
const NAV_SEEN = 'rf_nav_seen';  // 이전 페이지가 마지막으로 받은 새로고침성 이동 이벤트 (원인 추적용)
const expiredAge = {};          // 읽다가 만료돼서 지운 임시저장의 나이(ms)
const MY_SID = Math.random().toString(36).slice(2); // 이 페이지가 쓴 임시저장 표시 (다른 탭 것을 안 지우려고)
let streamChatId = '';     // 이번 생성을 시작한 채팅 ID
let restorePending = false; // 대기 키(PENDING_KEY)에 있는 기록을 그 채팅이 열릴 때 다시 시도할지
let stRef = null;          // SillyTavern script.js 모듈 (채팅 수 확인용)
let groupMod = null;       // scripts/group-chats.js 모듈 (그룹 채팅 확인용: selected_group)
let streamLen = 0;         // 마지막으로 저장한 출력 글자 수
let prevBeat = null;       // 이전 페이지의 마지막 신호 (복구 실패 사유 설명용)
let freezeCount = 0;       // 이 페이지가 동결된 횟수
let freezeMaxMs = 0;       // 가장 오래 동결됐다가 돌아온 시간
let activeTab = 'settings';

// 페이지 상태 추적 (새로고침 원인 분석용)
let lastHiddenAt = 0;
let lastFreezeAt = 0;
let unloading = '';          // '' | 'pagehide' | 'bfcache'

/* ---------------- 설정 ---------------- */

// 기록 정리: 정상(info) 기록은 최신 MAX_INFO 건만, 전체는 최신 LOG_MAX 개까지만 남김
function trimLog(arr) {
    let info = 0;
    for (let i = 0; i < arr.length; i++) {
        if (arr[i]?.type === 'info' && ++info > MAX_INFO) arr.splice(i--, 1);
    }
    if (arr.length > LOG_MAX) arr.length = LOG_MAX;
}

function getSettings() {
    if (!extension_settings[MODULE]) extension_settings[MODULE] = {};
    const s = extension_settings[MODULE];
    for (const key of Object.keys(DEFAULTS)) {
        if (typeof s[key] !== 'boolean') s[key] = DEFAULTS[key];
    }
    if ('keepAlive' in s) delete s.keepAlive; // 삭제된 기능의 옛 설정 정리
    if (!Array.isArray(s.log)) s.log = [];
    const beforeLen = s.log.length;
    trimLog(s.log);
    // 정상 기록 정리나 10개 초과분 축소로 실제 길이가 줄었으면 바로 저장 (옛 저장분도 바로 정리)
    if (s.log.length < beforeLen) saveSettingsDebounced();
    return s;
}

/* ---------------- 로그 ---------------- */
// 새로고침이 안 막혔을 때, 또는 오류가 났을 때 원인을 확인하려고 남기는 기록이에요.
// 라벨 3종 — 'ok' 정상(파랑) / 'info' 정상(파랑, 최신 2건만) / 'warn' 경고(노랑) / 'fail' 오류(빨강) / 'error' 오류(빨강)

const pad = (n) => String(n).padStart(2, '0');
const clip = (str, n) => (str.length > n ? `${str.slice(0, n)}…` : str);
const scrub = (str) => String(str).split(location.origin).join(''); // 접속 주소(IP·도메인)는 기록에서 뺌
// 기록 값 하나를 저장용으로 정리 (주소 제거 + 길이 제한)
const cleanDetail = (v) => clip(scrub(v === undefined || v === null ? '' : String(v)), DETAIL_MAX);
// [항목, 값] 줄 목록을 저장용으로 정리
const cleanRows = (rows) => (rows || []).map(([k, v]) => [scrub(String(k)), cleanDetail(v)]);
// 메모 두 개를 겹치지 않게 합침 (이미 들어 있는 메모는 다시 붙이지 않음)
function mergeNote(cur, add) {
    const a = String(cur || '').trim();
    const b = String(add || '').trim();
    if (!b) return a;
    if (!a) return b;
    if (a.includes(b)) return a;
    if (b.includes(a)) return b;
    return `${a} / ${b}`;
}

function fmtTime(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 카드 제목용 짧은 시간 (YY/MM/DD HH:MM)
function fmtShortTime(ts) {
    const d = new Date(ts);
    return `${String(d.getFullYear()).slice(-2)}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 기록 틀을 통일: 칸 이름은 ▸ 결과 / ▸ 진단 / ▸ 직전 상태 / ▸ 환경, 빈 값은 '해당 없음'
const NA = '해당 없음';
const SECTIONS = [['result', '결과'], ['diag', '진단'], ['prev', '직전 상태'], ['env', '환경']];
const LEVEL_RANK = { info: 1, ok: 1, warn: 2, fail: 3, error: 3 };
let logSeq = 0;
let loadLogId = null;   // 이번 새로고침(페이지 로드) 1건의 기록 id — 입력·출력 복구 결과는 이 기록 안에 합침
let loadLogIsFallback = false; // 새로고침 기록 없이 복구만으로 먼저 만들어진 기록인지 (뒤에 새로고침 기록이 오면 새 기록 대신 이 기록을 승격)

const newLogId = () => `${Date.now().toString(36)}-${(++logSeq).toString(36)}`;
const valText = (v) => (v === undefined || v === null || String(v).trim() === '' ? NA : String(v));

// 펼친 상세·복사에 쓰는 한 건의 글. v:2 기록은 현재 틀, 옛 기록(detail 문자열)은 기호만 바꿔 보여줌
function formatLogEntry(item) {
    const head = `[${TAGS[item.type] || '오류'}] ${item.text}${item.n > 1 ? ` (×${item.n})` : ''} (${fmtShortTime(item.t)})`;
    if (item.v !== 2) {
        const body = formatLegacyBody(item.detail);
        return body ? `${head}\n\n${body}` : head;
    }
    const out = [head];
    if (item.note) out.push(`※ ${item.note}`);
    for (const [key, name] of SECTIONS) {
        const rows = item.sec?.[key];
        if (!Array.isArray(rows) || !rows.length) continue;
        out.push('', `▸ ${name}`);
        for (const [label, value] of rows) out.push(`- ${label}: ${valText(value)}`);
    }
    return out.join('\n');
}

// v1.9.32 이하 기록: detail 문자열 안의 '■ 제목' → '▸ 제목', 앞 공백 줄 → '- 줄' 로 바꿔 보여줌 (undefined·오류 없이)
function formatLegacyBody(detail) {
    const d = String(detail || '');
    if (!d.trim()) return '';
    if (d.includes('■ ')) {
        return d.split(/\n{2,}/).map((block) => {
            const out = [];
            for (const line of block.split('\n')) {
                const m = line.match(/^\s*■\s*(.+)$/);
                if (m) { out.push(`▸ ${m[1].trim()}`); continue; }
                const t = line.replace(/^\s+/, '');
                if (!t) continue;
                out.push(t.startsWith('- ') ? t : `- ${t}`);
            }
            return out.join('\n');
        }).filter(Boolean).join('\n\n');
    }
    return `▸ 결과\n${d.split('\n').map((l) => `- ${l.replace(/^\s+/, '')}`).join('\n')}`;
}

function fmtDur(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec}초`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}분 ${sec % 60}초`;
    return `${Math.floor(min / 60)}시간 ${min % 60}분`;
}

// 기록 한 건 저장. v:2 구조(제목·※메모·▸칸들)로 쌓고, 같은 기록이 5초 안에 또 오면(merge) ×N 으로 묶음
function pushLogRecord({ type, text, note = '', result = [], diag = [], prev = [], env = [], merge = false }) {
    const s = getSettings();
    const now = Date.now();
    const sec = {};
    for (const [key, rows] of [['result', result], ['diag', diag], ['prev', prev], ['env', env]]) {
        sec[key] = cleanRows(rows);
    }
    const rec = { v: 2, id: newLogId(), t: now, type, text: scrub(text), note: scrub(note || ''), sec, n: 1 };
    let out = rec;
    const top = s.log[0];
    if (merge && top && top.v === 2 && top.type === type && top.text === rec.text && top.note === rec.note
        && JSON.stringify(top.sec) === JSON.stringify(rec.sec) && now - top.t < 5000) {
        top.n = (top.n || 1) + 1;
        top.t = now;
        out = top;
    } else {
        s.log.unshift(rec);
        trimLog(s.log);
    }
    saveSettingsDebounced();
    renderLog();
    return out;
}

function addLog(type, text, opts = {}) {
    return pushLogRecord({ type, text, ...opts, merge: true });
}

// 새로고침 1건 기록을 만들고 이번 페이지 로드의 기록 id 로 기억 (뒤에 오는 복구 결과가 여기에 합쳐짐)
// 이번 로드에서 복구 기록이 먼저 만들어졌으면(예: 비동기 확인 전에 입력창 복구가 끝남) 새 기록을 쌓지 않고 그 기록을 새로고침 기록으로 승격
function startLoadLog(type, text, opts = {}) {
    const prev = loadLogIsFallback ? findLogById(loadLogId) : null;
    if (prev) {
        upgradeLoadLog(prev, type, text, opts);
        loadLogIsFallback = false;
        return prev;
    }
    const rec = pushLogRecord({ type, text, note: opts.note || '', result: opts.result || [], diag: opts.diag || [], prev: opts.prev || [], env: opts.env || [] });
    loadLogId = rec.id;
    loadLogIsFallback = false;
    return rec;
}

// 복구만으로 먼저 만들어진 기록을 새로고침 기록으로 승격:
// 제목·메모·진단·직전 상태·환경은 새 내용으로 바꾸고, 이미 합쳐진 복구 결과 줄(입력창 복구·출력 복구·사유 등)은 그대로 유지, 등급은 높은 쪽 유지
function upgradeLoadLog(rec, type, text, opts = {}) {
    if (!rec.sec) rec.sec = { result: [], diag: [], prev: [], env: [] };
    const oldResult = Array.isArray(rec.sec.result) ? rec.sec.result : [];
    const result = [];
    const used = new Set();
    for (const [k, v] of cleanRows(opts.result || [])) {
        const hit = oldResult.find((r) => r[0] === k);
        const oldVal = hit ? String(hit[1] === undefined || hit[1] === null ? '' : hit[1]) : '';
        result.push([k, oldVal !== '' ? oldVal : v]);
        used.add(k);
    }
    for (const [k, v] of oldResult) if (!used.has(k)) result.push([k, v]);
    rec.sec.result = result;
    rec.sec.diag = cleanRows(opts.diag || []);
    rec.sec.prev = cleanRows(opts.prev || []);
    rec.sec.env = cleanRows(opts.env || []);
    rec.text = scrub(text);
    rec.note = mergeNote(rec.note, scrub(opts.note || ''));
    if ((LEVEL_RANK[type] || 0) > (LEVEL_RANK[rec.type] || 0)) rec.type = type;
    saveSettingsDebounced();
    renderLog();
    return rec;
}

function findLogById(id) {
    return id ? getSettings().log.find((x) => x.id === id) || null : null;
}

function setRow(rows, key, value) {
    const hit = rows.find((r) => r[0] === key);
    if (hit) hit[1] = value; else rows.push([key, value]);
}

// 이번 새로고침 기록(loadLogId)에 복구 결과를 합쳐 넣음. 등급은 올리기만 함 (fail→warn/info 로 내리지 않음)
function mergeRecovery(patch) {
    const rec = findLogById(loadLogId);
    if (!rec) {
        const r = addRecoveryRecord(patch);
        loadLogId = r.id; // 이번 로드에 새로고침 기록이 없었으면 복구 기록 1건에 다음 복구도 합침
        loadLogIsFallback = true; // 뒤에 새로고침 기록이 오면 이 기록을 승격해 합침
        return r;
    }
    if (!rec.sec) rec.sec = { result: [], diag: [], prev: [], env: [] };
    if (patch.draft !== undefined) setRow(rec.sec.result, '입력창 복구', cleanDetail(patch.draft));
    if (patch.output !== undefined) setRow(rec.sec.result, '출력 복구', cleanDetail(patch.output));
    for (const [k, v] of cleanRows(patch.rows)) setRow(rec.sec.result, k, v);
    const cleanNote = scrub(patch.note || '');
    if (cleanNote.trim()) rec.note = mergeNote(rec.note, cleanNote);
    if ((LEVEL_RANK[patch.level] || 0) > (LEVEL_RANK[rec.type] || 0)) rec.type = patch.level === 'fail' ? 'fail' : (patch.level === 'warn' ? 'warn' : rec.type);
    saveSettingsDebounced();
    renderLog();
    return rec;
}

// 새로고침 기록과 별개로 남기는 복구 기록 1건 (예: 다른 채팅에 보류해 둔 복구를 나중에 그 채팅을 열어 완료)
function addRecoveryRecord(patch) {
    const result = [];
    if (patch.context) result.push(['분류', patch.context]);
    if (patch.draft !== undefined) result.push(['입력창 복구', patch.draft]);
    if (patch.output !== undefined) result.push(['출력 복구', patch.output]);
    for (const [k, v] of patch.rows || []) result.push([k, v]);
    const type = patch.level === 'warn' ? 'warn' : patch.level === 'fail' ? 'fail' : 'info';
    return pushLogRecord({ type, text: patch.title || '복구', note: patch.note || '', result, env: [['확장', VERSION]] });
}

// 오류 기록에 주소·폴더 경로(서버 IP, 확장 폴더 이름 등)가 남지 않게 파일 이름과 줄 번호만 남김
function stripPaths(text) {
    return String(text || '').replace(/(?:https?|file|chrome-extension):\/\/[^\s)]*\/([^\/\s)?#]*)(?:[?#][^\s):]*)?/g, '$1');
}

function logErr(label, err) {
    const msg = stripPaths(err?.message || err);
    const stack = stripPaths(String(err?.stack || '').split('\n').slice(0, 6).join('\n'));
    addLog('error', label, { result: [['내용', msg]], diag: [['스택', stack]] });
}

// 이 확장에서 난 오류만 기록 (다른 확장의 오류까지 쌓이지 않게)
function isOwnSource(text) {
    const s = String(text || '');
    return s.includes(MODULE) || (SELF_PATH && s.includes(SELF_PATH));
}

function captureOwnErrors() {
    window.addEventListener('error', (e) => {
        try {
            const stack = String(e.error?.stack || '');
            if (!isOwnSource(e.filename) && !isOwnSource(stack)) return;
            addLog('error', '확장 오류', {
                result: [['내용', e.message], ['위치', `${stripPaths(e.filename || '')}:${e.lineno}:${e.colno}`]],
                diag: [['스택', stripPaths(stack.split('\n').slice(0, 6).join('\n'))]],
            });
        } catch { /* 무시 */ }
    });
    window.addEventListener('unhandledrejection', (e) => {
        try {
            const r = e.reason;
            const stack = String(r?.stack || '');
            if (!isOwnSource(stack)) return;
            addLog('error', '처리 안 된 오류', {
                result: [['내용', r?.message || r]],
                diag: [['스택', stripPaths(stack.split('\n').slice(0, 6).join('\n'))]],
            });
        } catch { /* 무시 */ }
    });
}

function renderLog() {
    const s = getSettings();
    const list = document.querySelector('.rf-settings .rf-log-list');
    if (!list) return;

    // 다시 그려도 펼쳐 둔 기록은 그대로 열려 있게
    const opened = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.k));
    list.textContent = '';

    if (!s.log.length) {
        const empty = document.createElement('div');
        empty.className = 'rf-log-empty';
        empty.textContent = '아직 기록이 없어요.';
        list.appendChild(empty);
        return;
    }

    s.log.forEach((item, i) => {
        const det = document.createElement('details');
        det.className = `rf-log rf-log-${item.type}`;
        det.dataset.k = item.id || `${item.t}:${item.type}:${item.text}`;
        if (opened.has(det.dataset.k)) det.open = true;

        // 접힌 한 줄은 [등급] YY/MM/DD HH:mm (제목은 펼치면 첫 줄에 보임)
        const sum = document.createElement('summary');
        sum.textContent = `[${TAGS[item.type] || '오류'}] ${fmtShortTime(item.t)}${item.n > 1 ? ` (×${item.n})` : ''}`;

        const body = document.createElement('div');
        body.className = 'rf-logbody';
        const pre = document.createElement('pre');
        pre.textContent = formatLogEntry(item); // 첫 줄은 항상 사유, 그 아래 상세
        body.append(pre);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rf-copy-one';
        btn.dataset.i = String(i);
        btn.innerHTML = '<i class="fa-solid fa-copy"></i><span>복사</span>';
        body.append(btn); // 본문(pre) 아래 전체 너비로 복사 버튼

        det.append(sum, body);
        list.appendChild(det);
    });
}

/* ---------------- 로그 복사 ---------------- */

// 브라우저 이름·버전과 OS 버전만 짧게 (기기 코드명 같은 건 남기지 않음). 모르는 브라우저면 원래 문자열을 그대로 보여줌
function browserInfo() {
    const ua = navigator.userAgent || '';
    const ver = (re) => (ua.match(re) || [])[1];
    const rules = [
        ['삼성 인터넷', /SamsungBrowser\/(\d+)/], ['웨일', /Whale\/(\d+)/], ['엣지', /EdgA?\/(\d+)|EdgiOS\/(\d+)/],
        ['오페라', /OPR\/(\d+)/], ['파이어폭스', /Firefox\/(\d+)|FxiOS\/(\d+)/], ['다음', /DaumApps\/(\d+)/],
        ['네이버 앱', /NAVER\(inapp;[^)]*?(\d+)\)/], ['크롬', /Chrome\/(\d+)|CriOS\/(\d+)/], ['사파리', /Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari/],
    ];
    let name = '';
    let v = '';
    for (const [n, re] of rules) {
        const m = ua.match(re);
        if (m) { name = n; v = m[1] || m[2] || ''; break; }
    }
    const engine = ver(/Chrome\/(\d+)/);
    const os = ver(/Android ([\d.]+)/) ? `안드로이드 ${ver(/Android ([\d.]+)/)}`
        : ver(/OS ([\d_]+) like Mac/) ? `iOS ${ver(/OS ([\d_]+) like Mac/).replace(/_/g, '.')}`
        : /Windows/.test(ua) ? '윈도우' : /Mac OS X/.test(ua) ? '맥' : /Linux/.test(ua) ? '리눅스' : '';
    if (name === '크롬' && navigator.brave) name = '브레이브';
    if (!name) return ua; // 처음 보는 브라우저는 원본 그대로
    const eng = engine && name !== '크롬' ? ` (엔진 크롬 ${engine})` : '';
    return `${name} ${v}${eng}${os ? ` / ${os}` : ''}`;
}

// indices 를 주면 그 기록만, 안 주면 전체. 화면(<pre>)에 보이는 글과 같은 글로 복사함
function buildLogText(indices) {
    const s = getSettings();
    const picked = indices ? indices.filter((i) => s.log[i]) : s.log.map((_, i) => i);
    const body = picked.length ? picked.map((i) => formatLogEntry(s.log[i])).join('\n\n') : '(기록 없음)';
    if (indices && picked.length === 1) return body; // 한 건 복사: 펼친 글 그대로
    return `[새로고침 확장 ${VERSION}] 기록 ${picked.length}건${indices ? '' : ' (위가 최신)'}\n\n${body}`;
}

function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* 무시 */ }
    ta.remove();
    return ok;
}

// 복사됐다는 표시는 알림 대신 버튼 글자·아이콘을 잠깐 바꿔서 보여줌 (아이콘+글자 버튼도 원래대로 복구)
function flashBtn(btn, label, icon = 'fa-solid fa-check') {
    if (!btn) return;
    const span = btn.querySelector('span');
    const i = btn.querySelector('i');
    if (!btn.dataset.label) btn.dataset.label = span ? span.textContent : btn.textContent;
    if (i && !btn.dataset.icon) btn.dataset.icon = i.className;
    if (span) span.textContent = label; else btn.textContent = label;
    if (i) i.className = icon;
    clearTimeout(btn._rfT);
    btn._rfT = setTimeout(() => {
        if (span) span.textContent = btn.dataset.label; else btn.textContent = btn.dataset.label;
        const back = btn.querySelector('i');
        if (back && btn.dataset.icon) back.className = btn.dataset.icon;
    }, 1500);
}

async function copyLog(btn, indices) {
    const text = buildLogText(indices);
    const raw = document.querySelector('.rf-settings .rf-log-raw');
    raw?.classList.remove('rf-show');

    let ok = false;
    try {
        await navigator.clipboard.writeText(text);
        ok = true;
    } catch {
        ok = fallbackCopy(text);
    }

    if (ok) { flashBtn(btn, '복사됨'); return; }
    // 복사가 막힌 환경이면 글을 보여주고 직접 복사하게 함
    if (raw) {
        raw.value = text;
        raw.classList.add('rf-show');
        raw.focus();
        raw.select();
    }
}

/* ---------------- 새로고침 ---------------- */

function doReload() {
    manualReload = true;
    setTimeout(() => { manualReload = false; }, 5000); // 새로고침이 취소돼도 방지가 계속 꺼져 있지 않게
    try { sessionStorage.setItem(FLAG, String(Date.now())); } catch { /* 무시 */ }
    location.reload();
}

async function requestReload() {
    const s = getSettings();
    if (!s.enabled || popupOpen) return;
    if (s.confirm && !(await askConfirm())) return;
    doReload();
}

/* ---------------- 확인 팝업 (실리태번 기본 팝업) ---------------- */

async function askConfirm() {
    popupOpen = true;
    try {
        const { callGenericPopup, POPUP_TYPE, POPUP_RESULT } = await import('../../../popup.js');
        const result = await callGenericPopup(
            '<div class="rf-native-text">새로고침 할래?</div>',
            POPUP_TYPE.CONFIRM,
            '',
            {
                okButton: '응',
                cancelButton: '아니',
                onOpen: (popup) => tidyNativePopup(popup, POPUP_RESULT),
            },
        );
        return result === POPUP_RESULT.AFFIRMATIVE;
    } catch (err) {
        console.warn(`[${NAME}] 기본 팝업을 못 써서 브라우저 확인창을 사용해요`, err);
        logErr('기본 팝업 실패', err);
        return window.confirm('새로고침 할래?');
    } finally {
        popupOpen = false;
    }
}

// 왼쪽 '아니' / 오른쪽 '응', X 버튼 숨김, 바깥 클릭으로 취소
function tidyNativePopup(popup, POPUP_RESULT) {
    try {
        const { okButton, cancelButton, closeButton, dlg, body } = popup;
        dlg?.classList.add('rf-popup');
        if (cancelButton) cancelButton.style.order = '0';
        if (okButton) okButton.style.order = '1';
        if (closeButton) closeButton.style.display = 'none';
        dlg?.addEventListener('click', (e) => {
            if (e.target !== dlg) return;
            const r = (body || dlg).getBoundingClientRect();
            const inside = e.clientX >= r.left && e.clientX <= r.right
                && e.clientY >= r.top && e.clientY <= r.bottom;
            if (inside) return;
            try {
                if (typeof popup.completeCancelled === 'function') popup.completeCancelled();
                else if (typeof popup.complete === 'function') popup.complete(POPUP_RESULT.CANCELLED);
            } catch { /* 무시 */ }
        });
    } catch { /* 무시 */ }
}

/* ---------------- 새로고침 방지 ---------------- */
// 어떤 새로고침도 막거나 취소하지 않음 (실리태번·확장·당겨서·F5 모두 그대로 됨).
// 폰이 백그라운드 탭을 종료·동결해서 생기는 새로고침을 줄이려고 Web Lock 을 씀.
// onNavigate 는 막지 않고 누가 새로고침했는지만 기록해 둠 (기록 탭용, 주소·경로는 남기지 않음).

function onNavigate(e) {
    if (manualReload) return;
    const isReload = e.navigationType === 'reload';
    const isSameUrl = !e.destination?.sameDocument && e.destination?.url === location.href;
    if (isReload || isSameUrl) {
        try { sessionStorage.setItem(NAV_SEEN, JSON.stringify({ t: Date.now(), type: e.navigationType, user: !!e.userInitiated })); } catch { /* 무시 */ }
    }
    if (!isReload && !isSameUrl) return;
    if (e.userInitiated) {
        try { sessionStorage.setItem(USER_FLAG, String(Date.now())); } catch { /* 무시 */ }
        return;
    }
    // 코드(실리태번·확장)가 한 새로고침: 취소하지 않고, 누가 불렀는지만 남김 (다음에 열릴 때 기록)
    try { sessionStorage.setItem(CODE_FLAG, JSON.stringify({ t: Date.now() })); } catch { /* 무시 */ }
}

// Web Lock을 쥐고 있으면 브라우저가 탭을 정리할 때 덜 건드리는 경우가 있음 (보장은 아님)
function acquireLock() {
    if (lockAbort || !navigator.locks) return;
    const ac = new AbortController();
    lockAbort = ac;
    navigator.locks
        .request(myLockName, { signal: ac.signal }, () =>
            new Promise((resolve) => ac.signal.addEventListener('abort', resolve, { once: true })))
        .catch((err) => {
            if (err?.name === 'AbortError') return;
            if (lockAbort === ac) lockAbort = null; // 실패했는데 쥐고 있다고 기록되지 않게
            if (lockErrNoted) return;
            lockErrNoted = true;
            logErr('Web Lock 실패', err);
        });
}

function releaseLock() {
    lockAbort?.abort();
    lockAbort = null;
}

// 다른 탭이 열려 있는지 확인용 잠금 — '새로고침 방지' 설정과 상관없이 항상 쥠 (다른 탭의 임시저장을 건드리지 않게)
function acquireTabLock() {
    if (tabLockAbort || !navigator.locks) return;
    const ac = new AbortController();
    tabLockAbort = ac;
    navigator.locks
        .request(myTabLockName, { signal: ac.signal }, () =>
            new Promise((resolve) => ac.signal.addEventListener('abort', resolve, { once: true })))
        .catch((err) => {
            if (err?.name === 'AbortError') return;
            if (tabLockAbort === ac) tabLockAbort = null;
            if (lockErrNoted) return;
            lockErrNoted = true;
            logErr('Web Lock 실패', err);
        });
}

// 방지(Web Lock)는 '새로고침 방지' 설정(guard)만 따름.
// navigate 기록은 방지 켜짐/꺼짐과 상관없이 항상 남김 (직접/코드 새로고침 구분용 — 막지는 않음)
function applyGuard() {
    const on = getSettings().guard;
    const nav = window.navigation;
    document.documentElement.classList.toggle('rf-guard', on);
    nav?.removeEventListener('navigate', onNavigate);
    nav?.addEventListener('navigate', onNavigate);

    acquireTabLock(); // 탭 확인용 잠금은 방지 켜짐/꺼짐과 상관없이 항상 쥠
    if (!on) {
        releaseLock();
        return;
    }
    acquireLock();
}

/* ---------------- 페이지 상태 추적 / 새로고침 원인 분석 ---------------- */
// 페이지가 사라지면 그 뒤 일은 기록할 수 없어서, 화면 보임/숨김 같은 변화가 있을 때만 상태를 저장해 두었다가
// 다음에 열릴 때 비교해서 '어떻게 사라졌는지'를 추정해요. (타이머 없음)

function readAlive() {
    try { return JSON.parse(sessionStorage.getItem(ALIVE) || 'null'); } catch { return null; }
}

function readAliveLS() {
    try { return JSON.parse(localStorage.getItem(ALIVE_LS) || 'null'); } catch { return null; }
}

// 부하 지표: 죽은 뒤에는 못 재니까 살아 있을 때 미리 저장해 둠 (원인 분석용)
function loadSnapshot() {
    const out = {};
    try {
        const m = performance.memory; // 크롬 계열만 제공
        if (m) {
            out.heap = Math.round(m.usedJSHeapSize / 1048576);
            out.heapMax = Math.round(m.jsHeapSizeLimit / 1048576);
        }
    } catch { /* 무시 */ }
    try { out.dom = document.getElementsByTagName('*').length; } catch { /* 무시 */ }
    try { if (Array.isArray(stRef?.chat)) out.chat = stRef.chat.length; } catch { /* 무시 */ }
    return out;
}

function beat(why) {
    try {
        const s = getSettings();
        const raw = JSON.stringify({
            t: Date.now(),
            why,
            vis: document.visibilityState,
            hiddenAt: lastHiddenAt,
            freezeAt: lastFreezeAt,
            unl: unloading,
            born: PAGE_START,
            gen: generating,
            genLen: Math.max(streamLen, streamText.length),
            tok: Math.max(streamLen, streamText.length) > 0, // 받은 글자가 있었나 (스트리밍 꺼짐 구분용)
            fc: freezeCount,
            fmax: freezeMaxMs,
            cfg: cfgCode(s),
            lock: !!lockAbort,
            ...loadSnapshot(),
        });
        try { sessionStorage.setItem(ALIVE, raw); } catch { /* 무시 */ }
        try { localStorage.setItem(ALIVE_LS, raw); } catch { /* 무시 */ }
    } catch { /* 무시 */ }
}

function startHeartbeat() {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') lastHiddenAt = Date.now();
        beat(`visibility:${document.visibilityState}`);
    });
    window.addEventListener('pagehide', (e) => {
        unloading = e.persisted ? 'bfcache' : 'pagehide';
        beat(unloading);
    });
    window.addEventListener('pageshow', () => { unloading = ''; beat('pageshow'); });
    document.addEventListener('freeze', () => { lastFreezeAt = Date.now(); freezeCount++; beat('freeze'); });
    document.addEventListener('resume', () => {
        const frozenMs = lastFreezeAt ? Date.now() - lastFreezeAt : 0;
        if (frozenMs > freezeMaxMs) freezeMaxMs = frozenMs;
        // 오래(5분 이상) 동결됐다가 새로고침 없이 돌아온 경우만 남김 (참고 기록은 최신 2건만 유지)
        if (getSettings().guard && lastFreezeAt && frozenMs >= FREEZE_LOG_MIN_MS) {
            addLog('info', '동결 후 복귀', {
                result: [['동결 시간', `약 ${fmtDur(frozenMs)} (새로고침 없이 복귀)`]],
                diag: [
                    ['동결 횟수 / 최장', `${freezeCount}회 / ${fmtDur(freezeMaxMs)}`],
                    ['페이지 생존 시간', fmtDur(Date.now() - PAGE_START)],
                ],
            });
        }
        lastFreezeAt = 0;
        beat('resume');
    });
    beat('start');
}

/* ---------------- 새로고침 원인 기록 (칸 나눈 상세 기록) ---------------- */

const yesNo = (v) => (v ? '예' : '아니오');
const onOff = (v) => (v ? '켜짐' : '꺼짐');

function cfgCode(s) {
    return `${s.guard ? 1 : 0}${s.protect ? 1 : 0}${s.protectForced ? 1 : 0}${s.protectManual ? 1 : 0}${s.enabled ? 1 : 0}`;
}

function cfgText(c) {
    if (typeof c !== 'string') return '기록 없음 (이전 버전)';
    if (c.length === 3) return `방지 ${onOff(c[0] === '1')} / 복구 ${onOff(c[1] === '1')} / 새로고침 기능 ${onOff(c[2] === '1')}`; // 예전 형식
    if (c.length !== 5) return '기록 없음 (이전 버전)';
    return `방지 ${onOff(c[0] === '1')} / 복구 ${onOff(c[1] === '1')} (강제 새로고침 ${onOff(c[2] === '1')}·직접 새로고침 ${onOff(c[3] === '1')}) / 새로고침 기능 ${onOff(c[4] === '1')}`;
}

// 이전 페이지 마지막 신호 5분 전~직후에 있었던 이 확장의 오류
function recentErrors(prevT) {
    if (!prevT) return [];
    return getSettings().log
        .filter((x) => x.type === 'error' && x.t >= prevT - 5 * 60 * 1000 && x.t <= prevT + 2000)
        .slice(0, 3)
        .map((x) => `${fmtTime(x.t).slice(11)} ${clip(String(x.text), 40)}`);
}

// 직전 상태 칸: [항목, 값] 줄 목록
function prevLines(prev, now) {
    if (!prev) return [['마지막 신호', '없음 (이 탭에서 처음 열렸거나 저장소가 비었어요)']];
    const rows = [
        ['마지막 신호', `${fmtDur(now - prev.t)} 전 (${prev.why}, 화면 ${prev.vis === 'hidden' ? '숨김' : '보임'})`],
    ];
    if (prev.born) rows.push(['페이지 생존 시간', `${fmtDur(prev.t - prev.born)} (마지막 신호 기준)`]);
    if (prev.vis === 'hidden' && prev.hiddenAt) rows.push(['화면이 숨겨진 뒤 경과', fmtDur(now - prev.hiddenAt)]);
    if (prev.freezeAt) rows.push(['마지막 동결(freeze)', `${fmtDur(now - prev.freezeAt)} 전`]);
    if (typeof prev.fc === 'number') rows.push(['동결 횟수 / 최장', `${prev.fc}회 / ${prev.fmax ? fmtDur(prev.fmax) : '없음'}`]);
    rows.push(['닫히는 신호(pagehide)', prev.unl ? `있음 (${prev.unl})` : '없음']);
    if (typeof prev.gen === 'boolean') {
        const prog = prev.tok === false ? '예 (받은 글자 없음 — 스트리밍이 꺼져 있거나 첫 글자 전)' : `예 (약 ${prev.genLen || 0}자 진행)`;
        rows.push(['답변 생성 중이었나', prev.gen ? prog : '아니오']);
    }
    const load = [];
    if (prev.heap != null) load.push(`JS 힙 ${prev.heap}MB / 한도 ${prev.heapMax}MB`);
    if (prev.dom != null) load.push(`화면 요소 ${prev.dom}개`);
    if (prev.chat != null) load.push(`채팅 ${prev.chat}개`);
    rows.push(['부하', load.length ? load.join(' / ') : '측정값 없음']);
    const errs = recentErrors(prev.t);
    rows.push(['직전 5분 오류', errs.length ? errs.join(' | ') : '없음']);
    return rows;
}

// 환경 칸: [항목, 값] 줄 목록
function envLines(type, discarded, hadSession, prev) {
    const s = getSettings();
    const standalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
    const cur = `방지 ${onOff(s.guard)} / 복구 ${onOff(s.protect)} (강제 새로고침 ${onOff(s.protectForced)}·직접 새로고침 ${onOff(s.protectManual)}) / 새로고침 기능 ${onOff(s.enabled)}`;
    const rows = [
        ['브라우저', browserInfo()],
        ['실행 방식', `${standalone ? '설치앱(PWA)' : '브라우저 탭'} / 기기 메모리 ${navigator.deviceMemory ? `약 ${navigator.deviceMemory}GB` : '확인 불가'} / 코어 ${navigator.hardwareConcurrency || '?'}개`],
        ['이번 로드', `${type} / 폐기 ${yesNo(discarded)} / 세션 저장소 ${hadSession ? '있음' : '비어 있음'}`],
        ['이전 설정', `${cfgText(prev?.cfg)}${prev && prev.cfg && prev.cfg !== cfgCode(s) ? ' (현재와 다름)' : ''}`],
        ['현재 설정', cur],
    ];
    if (prev && typeof prev.lock === 'boolean') rows.push(['이전 Web Lock', prev.lock ? '쥐고 있었음' : '없었음']);
    rows.push(['확장', VERSION]);
    return rows;
}

// 새로고침 1건 기록의 본문 (▸ 결과 / ▸ 진단 / ▸ 직전 상태 / ▸ 환경)
function buildReport({ kind, facts, guess, prev, now, type, discarded, hadSession }) {
    return {
        result: [
            ['분류', kind],
            ['입력창 복구', ''],
            ['출력 복구', ''],
        ],
        diag: [
            ['확인된 사실', facts.join(' / ')],
            ['추정 (확정 아님)', guess],
        ],
        prev: prevLines(prev, now),
        env: envLines(type, discarded, hadSession, prev),
    };
}

// 페이지가 열린 이유를 확인해서 기록 (startHeartbeat 보다 먼저 불러야 함)
// 빨강(오류) = 사용자가 안 했는데 탭이 종료·폐기된 경우 / 노랑(경고) = 새로고침·앱 재실행 (직접 한 것 포함)
// 여기서 만든 기록 1건(loadLogId)이 이번 새로고침의 유일한 기록이고, 입력·출력 복구 결과가 이 안에 합쳐짐
function checkLoadReason() {
    const prevSession = readAlive();
    const prevLS = readAliveLS();
    const now = Date.now();
    let manualAt = 0;
    let userAt = 0;
    let codeInfo = null;
    try {
        manualAt = Number(sessionStorage.getItem(FLAG)) || 0;
        userAt = Number(sessionStorage.getItem(USER_FLAG)) || 0;
        codeInfo = JSON.parse(sessionStorage.getItem(CODE_FLAG) || 'null');
        sessionStorage.removeItem(FLAG);
        sessionStorage.removeItem(USER_FLAG);
        sessionStorage.removeItem(CODE_FLAG);
    } catch { /* 무시 */ }

    let navSeen = null;
    try {
        navSeen = JSON.parse(sessionStorage.getItem(NAV_SEEN) || 'null');
        sessionStorage.removeItem(NAV_SEEN);
    } catch { /* 무시 */ }

    const nav = performance.getEntriesByType?.('navigation')?.[0];
    const type = nav?.type || '?';
    const discarded = !!document.wasDiscarded;
    const hadSession = !!prevSession;
    const abrupt = hadSession && !prevSession.unl; // 이전 페이지가 '닫히는 과정' 없이 사라짐
    const coldKill = !hadSession;                  // PWA 완전 종료 후 재실행 등으로 sessionStorage 비어 있음
    prevBeat = prevSession || prevLS;
    if (discarded || abrupt || coldKill) forcedReload = true;
    const env = envLines(type, discarded, hadSession, prevSession);
    const rest = [['입력창 복구', ''], ['출력 복구', '']];

    // 15초 안에 한 것만 '직접'으로 인정 (FLAG·USER_FLAG 가 있을 때만 — 코드가 한 새로고침은 제외)
    if (manualAt && now - manualAt < 15000) {
        directReload = true;
        startLoadLog('warn', '직접 새로고침', {
            note: '오류 아님. 확장 새로고침 버튼으로 직접 새로고침했어요.',
            result: [['분류', '직접 새로고침'], ['경로', '확장 새로고침 버튼'], ...rest],
            env,
        });
        return;
    }
    if (userAt && now - userAt < 15000) {
        directReload = true;
        startLoadLog('warn', '직접 새로고침', {
            note: '오류 아님. 당겨서 새로고침·F5 등 브라우저 새로고침을 직접 했어요.',
            result: [['분류', '직접 새로고침'], ['경로', '당겨서·F5 등 브라우저 새로고침'], ...rest],
            env,
        });
        return;
    }
    if (codeInfo && now - codeInfo.t < 15000) {
        startLoadLog('info', '코드 새로고침', {
            result: [['분류', '코드 새로고침'], ['원인', '실리태번 또는 다른 확장이 실행한 새로고침'], ...rest],
            env,
        });
        return;
    }

    const base = { now, type, discarded, hadSession };

    // 사용자가 한 게 아닌데 페이지가 사라진 경우만 '오류'
    if (discarded || abrupt) {
        const prev = prevSession;
        let kind;
        let guess;
        if (discarded) {
            kind = '탭 폐기 (브라우저가 정리)';
            guess = '브라우저가 메모리 정리를 위해 탭을 폐기했다가 다시 불러왔어요';
        } else if (prev.vis === 'hidden') {
            kind = '백그라운드 중 강제 종료';
            guess = '백그라운드에 있는 동안 브라우저나 폰이 탭을 강제로 종료한 것 같아요';
        } else {
            kind = '화면 보이는 중 갑작스런 종료';
            guess = '페이지가 갑자기 종료됐어요 (충돌·메모리 부족 등)';
        }
        const facts = [
            `폐기 플래그 ${yesNo(discarded)}`,
            `닫히는 신호 ${prev?.unl ? '있음' : '없음'}`,
            prev ? `마지막 화면 ${prev.vis === 'hidden' ? '숨김' : '보임'}` : '이전 신호 없음',
        ];
        startLoadLog('fail', '백그라운드 탭 종료', buildReport({ ...base, kind, facts, guess, prev }));
        return;
    }

    // 정상적으로 닫히고 다시 열렸다면 직접 한 새로고침일 수 있어서 오류로 치지 않음
    if (type === 'reload') {
        startLoadLog('warn', '원인 미확인 새로고침', {
            note: '오류 아님. 누가 새로고침했는지(직접 한 것인지) 구분하지 못했어요.',
            ...buildReport({
                ...base,
                kind: '새로고침 (직접 한 것인지 구분 불가)',
                facts: [
                    '로드 방식 reload',
                    `닫히는 신호 ${prevSession?.unl ? '있음' : '없음'}`,
                    navSeen
                        ? `이전 페이지가 받은 이동 이벤트: ${navSeen.type} / 사용자 조작 ${yesNo(navSeen.user)} / ${fmtDur(now - navSeen.t)} 전`
                        : '이전 페이지가 받은 이동 이벤트 없음 (브라우저·시스템이 직접 새로고침했을 수 있어요)',
                ],
                guess: '직접 실행 여부 확인 불가',
                prev: prevSession,
            }),
        });
        return;
    }

    // 저장소가 비어 있고 새로고침도 아닌 경우: 앱 공용 기록으로 '지난번에 정상 종료했는지'만 확인
    // (직접 앱을 닫은 것과 시스템이 죽인 것은 구분 못 해서 노랑으로만 남김)
    if (coldKill && prevLS && !prevLS.unl && now - prevLS.t < 6 * 60 * 60 * 1000) {
        hasOtherTabLock().then((other) => {
            if (other) return; // 다른 탭이 살아 있으면 그냥 새 탭을 연 것
            startLoadLog('warn', '앱 재실행 (이전 종료 원인 불명)', {
                note: '오류 아님. 사용자가 앱을 닫았는지 시스템이 종료했는지 구분하지 못했어요.',
                ...buildReport({
                    ...base,
                    kind: '앱(PWA) 재실행 — 이전 페이지가 닫히는 신호 없이 사라짐',
                    facts: ['세션 저장소 비어 있음', '앱 공용 기록으로 확인', `닫히는 신호 없음`],
                    guess: '시스템이 앱을 종료했거나 사용자가 최근 앱에서 닫았을 수 있어요 (둘은 구분 불가)',
                    prev: prevLS,
                }),
            });
        });
    }
}

/* ---------------- UI ---------------- */

function segBlock(key, title, hint) {
    return `
        <div class="rf-block" data-key="${key}">
            <div class="rf-row">
                <div class="rf-title"><span class="rf-title-text">${title}</span><button type="button" class="rf-help" aria-expanded="false" aria-controls="rf-hint-${key}" aria-label="${title} 설명"><i class="fa-regular fa-circle-question"></i></button></div>
                <label class="rf-switch"><input type="checkbox" data-key="${key}" aria-label="${title}"><span class="rf-slider"></span></label>
            </div>
            <div class="rf-hint" id="rf-hint-${key}">${hint}</div>
        </div>`;
}

function buildSettingsHtml() {
    return `
    <div class="rf-settings extension_container">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b><i class="fa-solid fa-rotate"></i> ${NAME}</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="rf-tabs" role="tablist">
                    <button type="button" class="rf-tab" role="tab" data-tab="settings">설정</button>
                    <button type="button" class="rf-tab" role="tab" data-tab="log">기록</button>
                </div>

                <div class="rf-pane" data-pane="settings">
                    <button type="button" class="rf-reload">
                        <i class="fa-solid fa-rotate"></i><span>${NAME}</span>
                    </button>
                    ${segBlock('enabled', '새로고침 활성화',
                        '끄면 새로고침 버튼과 마법봉 메뉴를 숨겨요.')}
                    ${segBlock('confirm', '새로고침 팝업',
                        '켜면 새로고침 전에 확인창을 띄워요.')}
                    ${segBlock('guard', '새로고침 방지',
                        '백그라운드 강제 새로고침을 줄여줘요.')}
                    ${segBlock('protect', '입력·출력 복구',
                        '새로고침 시 쓰던 입력창 글과<br>스트리밍으로 생성되던 출력을 끊긴 지점까지 복구해요.<br>임시저장은 24시간 동안만 보관해요.<hr class="rf-hint-hr">강제 = 앱 전환·백그라운드 자동 재실행<br>직접 = 새고 버튼·브라우저 새로고침')}
                    <div class="rf-checks" data-for="protect">
                        <label class="rf-check"><input type="checkbox" data-key="protectForced"><span>강제 새로고침</span></label>
                        <label class="rf-check"><input type="checkbox" data-key="protectManual"><span>직접 새로고침</span></label>
                    </div>
                </div>

                <div class="rf-pane" data-pane="log">
                    <div class="rf-logbar">
                        <div class="rf-logbtns">
                            <button type="button" class="rf-copy-all"><i class="fa-solid fa-copy"></i><span>전체 복사</span></button>
                            <button type="button" class="rf-clear"><i class="fa-solid fa-trash"></i><span>지우기</span></button>
                        </div>
                    </div>
                    <textarea class="rf-log-raw" readonly></textarea>
                    <div class="rf-log-list"></div>
                </div>
            </div>
        </div>
    </div>`;
}

function updateTabs() {
    const $root = $('.rf-settings');
    $root.find('.rf-tab').each(function () {
        const active = this.dataset.tab === activeTab;
        $(this).toggleClass('rf-tab-active', active).attr('aria-selected', String(active));
    });
    $root.find('.rf-pane').each(function () {
        $(this).toggleClass('rf-pane-hidden', this.dataset.pane !== activeTab);
    });
}

function refreshUI() {
    const s = getSettings();
    const $root = $('.rf-settings');

    // 새로고침 기능(버튼/팝업)만 '새로고침 활성화'를 따르고, 방지는 따로 동작
    $root.find('.rf-reload').prop('disabled', !s.enabled);
    $root.find('.rf-block[data-key="confirm"]')
        .toggleClass('rf-dim', !s.enabled)
        .find('.rf-switch input').prop('disabled', !s.enabled);

    $root.find('.rf-block').each(function () {
        const value = !!s[this.dataset.key];
        $(this).find('.rf-switch input').each(function () {
            this.checked = value;
        });
    });

    // 입력·출력 복구 아래 체크박스: 값 반영, 복구를 끄면 숨기지 않고 흐리게 + 선택 불가 (최초 렌더링에도 즉시 적용)
    const $checks = $root.find('.rf-checks');
    $checks.toggleClass('rf-dim', !s.protect);
    $checks.find('input[type="checkbox"]').each(function () {
        this.checked = !!s[this.dataset.key];
        this.disabled = !s.protect;
    });

    $('#rf_wand_container').toggle(s.enabled);
    if (!s.protect) {
        clearTimeout(draftTimer);
        removeTempShared(DRAFT_KEY);
        removeTempShared(STREAM_KEY);
        removeTempShared(PENDING_KEY);
    }
    updateTabs();
    applyGuard();
    renderLog();
}

/* ---------------- 입력·출력 보호 ---------------- */

function writeTemp(key, payload) {
    const raw = JSON.stringify({ ...payload, sid: MY_SID });
    try { sessionStorage.setItem(key, raw); } catch { /* 무시 */ }
    try { localStorage.setItem(key, raw); } catch { /* 무시 */ }
}

async function hasOtherTabLock() {
    try {
        if (!navigator.locks?.query) return false;
        const state = await navigator.locks.query();
        return (state?.held || []).some((l) => {
            const name = l.name || '';
            if (name === myLockName || name === myTabLockName) return false; // 이 탭이 쥔 잠금
            return name.startsWith('rf-tab-') || name.startsWith('rf-keepalive-'); // 예전 버전 탭은 rf-keepalive-* 만 쥠
        });
    } catch { return false; }
}

// 저장소 하나에서 읽기. 만료됐거나 깨진 건 남겨 두지 않고 지움
function readStore(store, key) {
    try {
        const raw = store.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed?.t && Date.now() - parsed.t <= PROTECT_TTL_MS) return parsed;
        if (parsed?.t) expiredAge[key] = Date.now() - parsed.t;
        store.removeItem(key);
    } catch {
        try { store.removeItem(key); } catch { /* 무시 */ }
    }
    return null;
}

// 이 탭 저장소를 먼저 보고, 없으면 (다른 탭이 안 열려 있을 때만) 앱 공용 저장소를 봄
async function readTempSafe(key) {
    delete expiredAge[key];
    const own = readStore(sessionStorage, key);
    if (own) return { data: own, blocked: false };
    if (await hasOtherTabLock()) return { data: null, blocked: true };
    return { data: readStore(localStorage, key), blocked: false };
}

// 내가 쓴 것만 공용 저장소에서 지움 (다른 탭의 백업은 건드리지 않음)
function removeTempOwned(key) {
    try { sessionStorage.removeItem(key); } catch { /* 무시 */ }
    try {
        const raw = localStorage.getItem(key);
        if (raw && JSON.parse(raw)?.sid === MY_SID) localStorage.removeItem(key);
    } catch { /* 무시 */ }
}

// 다른 탭이 없을 때만 공용 저장소까지 지움 (이전 페이지가 남긴 찌꺼기 정리용)
async function removeTempShared(key) {
    try { sessionStorage.removeItem(key); } catch { /* 무시 */ }
    if (await hasOtherTabLock()) return;
    try { localStorage.removeItem(key); } catch { /* 무시 */ }
}

function clearDraft() {
    clearTimeout(draftTimer);
    removeTempOwned(DRAFT_KEY);
}

function syncDraft() {
    if (!getSettings().protect) return;
    const ta = document.getElementById('send_textarea');
    if (!ta) return;
    if (ta.value) writeTemp(DRAFT_KEY, { t: Date.now(), text: ta.value });
    else clearDraft();
}

// saego 가 직접 넣은 입력창 px 높이 (입력창이 비면 이 값일 때만 풀어 원래 높이로 돌림)
let taPxHeight = '';

// 입력창 높이가 글 내용보다 잘려 있으면 입력 이벤트를 다시 보내 실리태번의 높이 맞춤을 깨움
function refreshTextareaHeight(ta) {
    if (!ta || !ta.isConnected) return;
    if (!ta.value) {
        if (taPxHeight && ta.style.height === taPxHeight) ta.style.height = '';
        taPxHeight = '';
        return;
    }
    if (ta.scrollHeight <= ta.clientHeight + 1) return;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    if (ta.scrollHeight <= ta.clientHeight + 1) return;
    // 실리태번 높이 맞춤 처리가 아직 안 붙었을 때를 위한 직접 처리
    if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) {
        ta.style.height = 'auto';
        taPxHeight = '';
        if (ta.scrollHeight <= ta.clientHeight + 1) return;
    }
    ta.style.height = '1px';
    const border = Math.max(0, ta.offsetHeight - ta.clientHeight); // 테두리 높이까지 더해야 border-box 에서 밑줄이 안 잘림
    ta.style.height = `${ta.scrollHeight + border}px`;
    taPxHeight = ta.style.height;
}

// 복구 직후 화면·글꼴·실리태번 준비가 끝나는 시점마다 높이를 한 번 더 맞춤 (비어 있으면 건드리지 않음)
function scheduleTextareaHeightRefresh(ta) {
    const refresh = () => refreshTextareaHeight(ta);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(refresh));
    if (document.fonts?.ready?.then) document.fonts.ready.then(refresh, () => {});
    if (document.readyState !== 'complete') window.addEventListener('load', refresh, { once: true });
    setTimeout(refresh, 400);
}

// 새로고침 3분류: 강제(discarded·abrupt·coldKill) / 직접(FLAG·USER_FLAG 만) / 코드·원인 미확인(other)
function restoreKind() {
    if (directReload) return 'manual';
    if (forcedReload) return 'forced';
    return 'other';
}

async function restoreDraft() {
    if (!getSettings().protect) return;
    const s = getSettings();
    const kind = restoreKind();
    if (kind === 'other') return; // 코드 새로고침·원인 미확인: 자동 복구하지 않고 여기서는 임시 기록을 지우지 않음 (입력창이 빈 채 화면을 벗어나면 clearDraft 가 탭 사본만 정리)
    const allowed = kind === 'forced' ? s.protectForced : s.protectManual;
    if (!allowed) { // 꺼 둔 유형 → 예전처럼 정리
        clearTimeout(draftTimer);
        removeTempShared(DRAFT_KEY);
        mergeRecovery({ level: 'info', title: '입력창 복구 완료', draft: `안 함 (${kind === 'forced' ? '강제' : '직접'} 새로고침 복구 꺼짐)` });
        return;
    }
    const ta = document.getElementById('send_textarea');
    if (!ta) return;
    if (ta.value) { mergeRecovery({ level: 'info', title: '입력창 복구 완료', draft: '안 함 (입력창에 이미 글이 있음)' }); return; }
    const { data: saved } = await readTempSafe(DRAFT_KEY);
    if (!saved?.text || ta.value) return;
    ta.value = saved.text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    scheduleTextareaHeightRefresh(ta);
    writeTemp(DRAFT_KEY, { t: Date.now(), text: saved.text }); // 되살린 직후 새 페이지 소유(sid)로 덮어씀 (곧바로 전송해도 옛 기록이 남지 않게)
    mergeRecovery({ level: 'info', title: '입력창 복구 완료', draft: `복구함 (${saved.text.length}자)` });
}

function saveStreamSnapshot(st, force = false) {
    if (!generating) return;
    if (!getSettings().protect) return;
    const now = Date.now();
    if (!force && now - lastStreamSave < 1000) return;
    lastStreamSave = now;
    const cid = st?.getCurrentChatId?.() || '';
    // 생성 도중 다른 채팅으로 바뀌었으면 더 저장하지 않음 (다른 채팅 내용이 섞이지 않게)
    if (streamChatId && cid && cid !== streamChatId) { clearStreamSnapshot(); return; }
    const chatArr = Array.isArray(st?.chat) ? st.chat : [];
    const last = chatArr.at(-1);
    const chatText = (streamStartLen >= 0 && chatArr.length > streamStartLen && last && !last.is_user && last.mes) ? last.mes : '';
    const text = chatText || streamText;
    if (!text) return;
    streamLen = text.length;
    const rec = {
        t: now,
        chatId: streamChatId || cid,
        len: chatArr.length,
        text,
        name: st?.name2 || '', // 말하던 이름 (그룹 채팅이면 지금 말하는 멤버)
    };
    if (groupMod?.selected_group) {
        // 그룹 채팅: 지금 말하는 멤버의 아바타 파일명을 함께 저장 (복구 메시지가 그 멤버 얼굴로 보이게)
        rec.avatar = st?.characters?.find?.((c) => c?.name === st?.name2)?.avatar || '';
    }
    writeTemp(STREAM_KEY, rec);
}

function clearStreamSnapshot() {
    generating = false;
    streamText = '';
    streamStartLen = -1;
    streamLen = 0;
    streamChatId = '';
    removeTempOwned(STREAM_KEY); // 대기·실패 기록은 PENDING_KEY 에 따로 있어 건드리지 않음
}

const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 복구 대기·실패 기록을 PENDING_KEY 로 옮겨 둠 — 새 답변 생성이 STREAM_KEY 를 덮어쓰거나 지워도 영향 없음
// PENDING_KEY 안에는 채팅 ID 별로 기록을 보관함 ({ [chatId]: rec }) — 다른 채팅의 대기 기록을 덮어쓰지 않음
function pendingMapOf(raw) {
    // 옛 단일 기록 형식({ t, chatId, text, ... })도 채팅 ID 키의 map 으로 읽음
    if (raw && typeof raw.text === 'string') return { [raw.chatId || '']: raw };
    const map = {};
    if (!raw || typeof raw !== 'object') return map;
    for (const k of Object.keys(raw)) {
        const rec = raw[k];
        if (rec && typeof rec === 'object' && typeof rec.text === 'string') map[k] = rec;
    }
    return map;
}

// 다른 탭이 열려 있어도 내가 쓴 대기 기록에 합쳐 쓰도록 잠금과 무관하게 읽음
function readPendingMapDirect() {
    const data = readStore(sessionStorage, PENDING_KEY) || readStore(localStorage, PENDING_KEY);
    return pendingMapOf(data);
}

async function savePendingMap(map) {
    const keys = Object.keys(map);
    if (!keys.length) { await removeTempShared(PENDING_KEY); return; }
    // readStore 가 유효 기간을 확인할 수 있게 가장 최신 기록 시각을 t 로 함께 저장
    const t = Math.max(...keys.map((k) => Number(map[k].t) || Date.now()));
    writeTemp(PENDING_KEY, { ...map, t });
}

// 대기 기록 읽기: 옛 단일 형식은 map 으로 옮기고, 만료된 채팅 기록만 골라 지움
async function loadPendingMap() {
    const { data, blocked } = await readTempSafe(PENDING_KEY);
    const raw = pendingMapOf(data);
    const now = Date.now();
    const map = {};
    let changed = !!data && typeof data.text === 'string'; // 옛 단일 기록 → map 형식으로 다시 저장
    for (const k of Object.keys(raw)) {
        const rec = raw[k];
        if (!rec.t || now - rec.t <= PROTECT_TTL_MS) map[k] = rec;
        else changed = true;
    }
    if (changed) await savePendingMap(map);
    return { map, blocked };
}

// 아직 한 번도 자동 복구를 시도하지 않은 대기 기록이 있는지
function hasUntriedPending(map) {
    return Object.keys(map || {}).some((k) => map[k]?.text && !((map[k].tried || 0) >= 1));
}

async function parkPending(rec) {
    if (!rec?.text) return;
    const now = Date.now();
    if (rec.t && now - rec.t > PROTECT_TTL_MS) return; // 만료된 기록은 다시 넣지 않음
    const map = readPendingMapDirect();
    for (const k of Object.keys(map)) {
        if (map[k]?.t && now - map[k].t > PROTECT_TTL_MS) delete map[k]; // 만료된 채팅 기록만 정리
    }
    map[rec.chatId || ''] = rec; // 다른 채팅 ID 의 대기 기록은 그대로 둠
    const t = Math.max(...Object.keys(map).map((k) => Number(map[k].t) || now));
    writeTemp(PENDING_KEY, { ...map, t });
    await removeTempShared(STREAM_KEY);
}

// 임시·대기 기록 정리 (서버 저장 확인·이미 있음일 때만 호출) — 이 채팅의 대기 기록만 지우고 다른 채팅 기록은 남김
async function dropPending(chatId) {
    const map = readPendingMapDirect();
    const key = chatId || '';
    if (Object.prototype.hasOwnProperty.call(map, key)) {
        delete map[key];
        await savePendingMap(map);
    }
    const { data: live } = await readTempSafe(STREAM_KEY);
    if (live && (chatId === undefined || !chatId || !live.chatId || live.chatId === chatId)) await removeTempShared(STREAM_KEY);
}

// saveChatConditional 은 실패해도 resolve 하므로 완료 여부만 타임아웃과 함께 기다림 (성공 판단은 서버 재조회로)
async function waitForSave(st) {
    if (typeof st?.saveChatConditional !== 'function') return false;
    let settled = false;
    const p = Promise.resolve()
        .then(() => st.saveChatConditional())
        .then(() => { settled = true; }, () => { settled = true; });
    await Promise.race([p, waitMs(SAVE_WAIT_MS)]);
    return settled;
}

// 서버에 저장된 채팅의 마지막 메시지 읽기 (개인 /api/chats/get, 그룹 /api/chats/group/get)
async function readServerLastMessage(st) {
    try {
        const curId = st?.getCurrentChatId?.() || '';
        if (!curId) return null;
        const headers = typeof st.getRequestHeaders === 'function' ? st.getRequestHeaders() : {};
        let res;
        if (groupMod?.selected_group) {
            res = await fetch('/api/chats/group/get', {
                method: 'POST',
                cache: 'no-cache',
                headers,
                body: JSON.stringify({ id: curId }),
            });
        } else {
            const ch = st.characters?.[st.this_chid];
            if (!ch) return null;
            res = await fetch('/api/chats/get', {
                method: 'POST',
                cache: 'no-cache',
                headers,
                body: JSON.stringify({ ch_name: ch.name, file_name: curId, avatar_url: ch.avatar }),
            });
        }
        if (!res?.ok) return null;
        const data = await res.json();
        if (!Array.isArray(data) || !data.length) return null;
        const first = data[0];
        const hasHeader = !!first && typeof first === 'object' && Object.prototype.hasOwnProperty.call(first, 'chat_metadata');
        const msgs = hasHeader ? data.slice(1) : data;
        return msgs.length ? msgs[msgs.length - 1] : null;
    } catch { return null; }
}

// 서버에서 마지막 메시지가 복구한 답변과 같은지 확인 (저장 성공 판단)
async function verifyStreamSaved(st, text) {
    for (let i = 0; i < VERIFY_TRIES; i++) {
        const last = await readServerLastMessage(st);
        if (last && !last.is_user && last.mes === text) return true;
        if (i < VERIFY_TRIES - 1) await waitMs(VERIFY_GAP_MS);
    }
    return false;
}

// 복구 결과를 기록 값으로. 이번 새로고침 기록 안에 합쳐 넣고, 늦게 따로 끝난 보류 복구만 1건으로 분리함
const DEFERRED_CONTEXT = '보류했던 출력 복구 (채팅을 다시 열어 재시도)';

function streamPatch(status, saved, r) {
    const n = saved?.text?.length || 0;
    switch (status) {
        case 'saved': return { level: 'info', title: '출력 복구 완료', output: `복구함 (${n}자)`, rows: [] };
        case 'already': return { level: 'info', title: '출력 복구 정리', output: `정리함 (이미 저장된 답변과 같음, ${n}자)`, rows: [] };
        case 'unconfirmed': return {
            level: 'warn', title: '출력 복구 저장 확인 안 됨',
            note: '오류 아님. 복구한 답변을 채팅에 넣었지만 서버 저장을 확인하지 못했어요. 확인해 보세요.',
            output: `저장 확인 안 됨 (${n}자)`,
            rows: [
                ['사유', r?.reason || '저장 실패·차단·응답 없음'],
                ['임시 기록', '지우지 않고 대기 키에 남겨 두었어요'],
                ['자동 복구', '같은 기록은 다시 시도하지 않아요'],
            ],
        };
        case 'tried': return {
            level: 'warn', title: '출력 복구 재시도 안 함',
            note: '오류 아님. 같은 기록의 자동 복구는 1번만 시도해요.',
            output: `안 함 (이미 1번 시도한 기록, ${n}자)`,
            rows: [['임시 기록', '지우지 않고 대기 키에 남겨 두었어요']],
        };
        case 'pending': return {
            level: 'info', title: '출력 복구 보류',
            output: '보류 (채팅이 5초 안에 불러와지지 않음)',
            rows: [['다음 단계', '채팅이 불러와지면 자동으로 다시 시도해요 (유효 기간 안)']],
        };
        case 'other': return {
            level: 'warn', title: '출력 복구 보류',
            note: '오류 아님. 저장했을 때와 다른 채팅이 열려 있어요.',
            output: '보류 (저장했을 때와 다른 채팅이 열려 있음)',
            rows: [
                ['임시 기록', '지우지 않고 대기 키에 남겨 두었어요'],
                ['다음 단계', '그 채팅을 열면 다시 시도해요 (유효 기간 안)'],
            ],
        };
        default: return null;
    }
}

function failPatch(st, saved, reason) {
    return {
        level: 'warn', title: '출력 복구 안 됨',
        note: '오류 아님. 복구하지 못했어요. 사유를 확인해 보세요.',
        output: '안 됨',
        rows: [
            ['사유', reason],
            ['이전 페이지 답변 생성 중', prevBeat ? yesNo(!!prevBeat.gen) : '알 수 없음'],
            ['임시 기록', saved?.text ? `지우지 않고 대기 키에 남겨 두었어요 (${saved.text.length}자)` : ''],
            ['현재 채팅', `${Array.isArray(st?.chat) ? st.chat.length : '?'}개`],
        ],
    };
}

// 이번 새로고침 기록(loadLogId)에 합치거나, 늦게 따로 끝난 복구면 기록 1건으로 분리
function emitRecovery(patch, standalone = false) {
    if (!patch) return null;
    if (standalone) return addRecoveryRecord({ ...patch, context: DEFERRED_CONTEXT });
    return mergeRecovery(patch);
}

function logStreamRestoreFail(st, saved, reason, standalone = false) {
    return emitRecovery(failPatch(st, saved, reason), standalone);
}

function preservePatch() {
    return {
        level: 'info', title: '출력 복구 보존',
        output: '보존 (자동 복구 대상 아님)',
        rows: [['사유', '실리태번 자체 새로고침이거나 원인 미확인 새로고침이라 자동 복구하지 않았어요. 임시 기록은 대기 키에 남겨 두었어요.']],
    };
}

// 그룹 채팅 복구 메시지에 말하던 멤버의 아바타를 붙임 (실리태번 그룹 메시지와 같은 original_avatar·force_avatar)
function groupAvatarFields(st, saved) {
    if (!groupMod?.selected_group) return {};
    const avatar = saved.avatar || st?.characters?.find?.((c) => c?.name === (saved.name || st?.name2))?.avatar || '';
    if (!avatar) return {};
    const fields = { original_avatar: avatar };
    if (avatar !== 'none') {
        fields.force_avatar = typeof st?.getThumbnailUrl === 'function'
            ? st.getThumbnailUrl('avatar', avatar)
            : `/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`;
    }
    return fields;
}

// 복구 시도. 채팅이 아직 안 불러와졌으면 pending, 그 외 결과는 status 로 알려줌
// status: saved(서버 저장 확인) · unconfirmed(저장 확인 안 됨) · already(이미 같은 답변)
//         · tried(이미 한 번 시도) · other(다른 채팅) · pending(채팅 미로드) · fail(복구 불가)
async function applyStreamRestore(st, saved) {
    // 채팅이 아직 불러와지는 중일 수 있어 짧게 대기
    if (!Array.isArray(st?.chat) || !st.chat.length) {
        for (let i = 0; i < 20; i++) {
            if (Array.isArray(st?.chat) && st.chat.length > 0) break;
            await waitMs(250);
        }
    }
    if (!Array.isArray(st?.chat) || !st.chat.length) return { status: 'pending', waiting: true, reason: '채팅이 아직 불러와지지 않았어요' };
    const curId = st?.getCurrentChatId?.() || '';
    // 채팅 ID 가 비어 있어도(채팅이 아직 불러와지지 않음) 다른 채팅으로 보고 보류 (여기서 실패 처리하면 다시 시도하지 못함)
    if (saved.chatId && saved.chatId !== curId) return { status: 'other', waiting: true, reason: '저장했을 때와 다른 채팅이 열려 있어요' };
    const last = st.chat.at(-1);
    // 중복 방지: 마지막 메시지가 이미 같은 복구 답변이면 다시 넣지 않음
    if (last && !last.is_user && last.mes === saved.text) return { status: 'already' };
    if (!last || !last.is_user) return { status: 'fail', reason: '마지막 메시지가 내 글이 아니에요 (이미 AI 답변이 있거나, 스와이프·이어쓰기 중이었을 수 있어요)' };
    if ((saved.tried || 0) >= 1) return { status: 'tried', reason: '이미 한 번 자동 복구를 시도한 기록이에요' };

    // 시도 표시를 먼저 대기 키에 저장 → 도중에 새로고침돼도 같은 기록으로 중복 push 하지 않음
    await parkPending({ ...saved, tried: 1 });

    const msg = {
        name: saved.name || st.name2 || 'AI', // 저장해 둔 말하던 이름 → 지금 name2 → 'AI'
        is_user: false,
        is_system: false,
        send_date: Date.now(),
        mes: saved.text,
        ...groupAvatarFields(st, saved),
        extra: {},
    };
    st.chat.push(msg);
    if (typeof st.addOneMessage === 'function') st.addOneMessage(msg);
    await waitForSave(st);
    const ok = await verifyStreamSaved(st, saved.text);
    return ok ? { status: 'saved' } : { status: 'unconfirmed', reason: '서버 저장을 확인하지 못했어요' };
}

// 복구 결과를 기록에 남기고 임시 기록을 정리/보존. standalone=true 면 새로고침 기록과 별개로 1건 남김(채팅 전환 후 보류 복구)
async function handleStreamRestore(st, saved, r, standalone = false) {
    const emit = (status) => emitRecovery(streamPatch(status, saved, r), standalone);
    if (r.status === 'saved') {
        await dropPending(saved.chatId);
        restorePending = false;
        emit('saved');
        return;
    }
    if (r.status === 'already') {
        await dropPending(saved.chatId);
        restorePending = false;
        emit('already');
        return;
    }
    if (r.status === 'unconfirmed') {
        restorePending = false; // 대기 키에 tried=1 로 남음 — 자동으로 다시 시도하지 않음
        emit('unconfirmed');
        return;
    }
    if (r.status === 'tried') {
        const first = !saved.warned;
        await parkPending({ ...saved, tried: 1, warned: true });
        restorePending = false;
        if (first) emit('tried');
        return;
    }
    // pending(채팅 미로드) · other(다른 채팅) → 기록 보존, 그 채팅이 열리면 다시 시도
    if (r.status === 'pending' || r.status === 'other') {
        await parkPending({ ...saved, tried: saved.tried || 0 });
        restorePending = true;
        if (!standalone) emit(r.status); // 채팅을 옮길 때마다 재시도가 보류로 끝나도 기록을 새로 쌓지 않음
        return;
    }
    // fail: 복구할 수 없는 상태 (마지막이 AI 답변 등) — 기록은 남기고 다시 자동 시도하지 않게 tried 표시
    await parkPending({ ...saved, tried: saved.tried || 1 });
    restorePending = false;
    logStreamRestoreFail(st, saved, r.reason, standalone);
}

// 보류 중이던 복구를 다시 시도 (채팅이 불러와졌다는 신호가 올 때).
// 이때 끝난 복구는 원래 새로고침 기록이 이미 끝난 뒤라 따로 1건으로 남김 (standalone)
async function retryPendingRestore(st) {
    if (!restorePending) return;
    const { map } = await loadPendingMap();
    const curId = st?.getCurrentChatId?.() || '';
    let saved = map[curId];
    if (!saved?.text) saved = map['']; // chatId 없는 옛 기록은 지금 열린 채팅에서 재시도
    if (!saved?.text || (saved.tried || 0) >= 1) {
        // 지금 열린 채팅의 기록이 없거나 이미 시도한 기록이면 다른 채팅의 미시도 기록만 기다림
        restorePending = hasUntriedPending(map);
        return;
    }
    await handleStreamRestore(st, saved, await applyStreamRestore(st, saved), true);
    if (!restorePending) {
        // 다른 채팅에 아직 시도하지 않은 대기 기록이 남아 있으면 계속 기다림
        const { map: rest } = await loadPendingMap();
        if (hasUntriedPending(rest)) restorePending = true;
    }
}

async function restoreStreamIfNeeded(st) {
    if (!getSettings().protect) return;
    const s = getSettings();
    const kind = restoreKind();

    // 실리태번 자체 새로고침(CODE_FLAG)·원인 미확인: 자동 복구하지 않음. 임시 기록은 지우지 않고 대기 키에 옮겨 둠
    if (kind === 'other') {
        const { data } = await readTempSafe(STREAM_KEY);
        if (data?.text) {
            await parkPending({ ...data, tried: 1 }); // 자동으로 다시 시도하지 않게 tried 표시 (다른 채팅 대기 기록은 유지)
            emitRecovery(preservePatch());
        }
        // 아직 시도하지 않은 대기 기록은 그 채팅이 열릴 때 다시 시도하도록 표시 (새로고침으로 표시가 사라지지 않게)
        const { map } = await loadPendingMap();
        if (hasUntriedPending(map)) restorePending = true;
        return;
    }
    // 꺼 둔 유형의 새로고침이면 자동 복구하지 않고, 예전처럼 그 유형의 라이브 임시저장만 정리
    if ((kind === 'forced' && !s.protectForced) || (kind === 'manual' && !s.protectManual)) {
        await removeTempShared(STREAM_KEY);
        return;
    }

    const { data: saved, blocked } = await readTempSafe(STREAM_KEY);

    if (!saved?.text) {
        // 이번에 남긴 라이브 임시저장은 없어도, 예전에 보류된 대기 기록이 있을 수 있음
        const { map } = await loadPendingMap();
        // 대기 기록이 있으면 채팅이 불러와질 때까지 최대 5초 기다린 뒤 고름
        if (Object.keys(map).length) {
            for (let i = 0; i < 20 && !(st?.getCurrentChatId?.() && st?.chat?.length); i++) await waitMs(250);
        }
        const curId = st?.getCurrentChatId?.() || '';
        // 지금 열린 채팅의 대기 기록을 먼저 보고, 없으면 아직 시도하지 않은 다른 채팅 기록을 봄
        let key = map[curId]?.text ? curId : null;
        let pending = key === null ? null : map[key];
        if (!pending) {
            const found = Object.keys(map).find((k) => map[k]?.text && !((map[k].tried || 0) >= 1));
            if (found !== undefined) { key = found; pending = map[found]; }
        }
        if (pending?.text) {
            // 이미 같은 답변이 채팅(서버) 마지막에 있으면 중복으로 넣지 않고 대기 기록만 정리
            const lastMsg = Array.isArray(st?.chat) && st.chat.length ? st.chat.at(-1) : null;
            if (lastMsg && !lastMsg.is_user && lastMsg.mes === pending.text) {
                await dropPending(pending.chatId || key);
                restorePending = hasUntriedPending(readPendingMapDirect());
                emitRecovery(streamPatch('already', pending));
                return;
            }
            if ((pending.tried || 0) >= 1) {
                if (!pending.warned) {
                    await parkPending({ ...pending, tried: 1, warned: true }); // 같은 기록으로 다시 새로고침해도 경고가 쌓이지 않게
                    emitRecovery(streamPatch('tried', pending));
                }
                restorePending = hasUntriedPending(readPendingMapDirect());
                return;
            }
            await handleStreamRestore(st, pending, await applyStreamRestore(st, pending));
            if (!restorePending) {
                // 다른 채팅에 아직 시도하지 않은 대기 기록이 남아 있으면 계속 기다림
                const { map: rest } = await loadPendingMap();
                if (hasUntriedPending(rest)) restorePending = true;
            }
            return;
        }
        if (blocked) logStreamRestoreFail(st, null, '다른 탭이 열려 있어서 공용 임시저장을 쓰지 않았어요');
        else if (prevBeat?.gen) {
            const age = expiredAge[STREAM_KEY];
            let why = '임시저장이 없었어요';
            if (age) why = `임시저장이 ${Math.round(age / 60000)}분 전 것이라 유효 기간(${PROTECT_TTL_MS / 3600000}시간)이 지났어요`;
            else if (prevBeat.tok === false) why = '받은 글자가 없었어요 — 스트리밍이 꺼져 있으면 답변이 끝나기 전에는 저장할 내용이 없어서 복구할 수 없어요';
            logStreamRestoreFail(st, null, why);
        }
        return; // 생성 중이 아니었으면 복구할 게 없는 게 정상이라 기록하지 않음
    }
    await handleStreamRestore(st, saved, await applyStreamRestore(st, saved));
    if (!restorePending) {
        // 이 채팅을 복구한 뒤에도 다른 채팅의 미시도 대기 기록이 남아 있으면 계속 기다림
        const { map: rest } = await loadPendingMap();
        if (hasUntriedPending(rest)) restorePending = true;
    }
}

async function initProtect() {
    const flushDraft = () => { clearTimeout(draftTimer); syncDraft(); };
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushDraft();
    });
    window.addEventListener('pagehide', flushDraft);

    restoreDraft();
    document.addEventListener('input', (e) => {
        if (e.target?.id !== 'send_textarea') return;
        if (!e.target.value && taPxHeight) refreshTextareaHeight(e.target); // 비었으면 saego 가 넣은 px 높이 풀기
        clearTimeout(draftTimer);
        draftTimer = setTimeout(syncDraft, 300);
    });
    document.addEventListener('click', (e) => {
        if (e.target?.closest?.('#send_but')) setTimeout(syncDraft, 120);
    });
    document.addEventListener('keydown', (e) => {
        if (e.target?.id === 'send_textarea' && e.key === 'Enter' && !e.shiftKey) setTimeout(syncDraft, 120);
    });

    try {
        const st = await import('../../../../script.js');
        stRef = st;
        try { groupMod = await import('../../../../scripts/group-chats.js'); } catch { groupMod = null; } // 그룹 채팅은 selected_group 으로 구분
        const { eventSource, event_types } = st;
        if (eventSource && event_types) {
            if (event_types.APP_READY) {
                const onAppReady = () => refreshTextareaHeight(document.getElementById('send_textarea'));
                if (typeof eventSource.once === 'function') eventSource.once(event_types.APP_READY, onAppReady);
                else eventSource.on?.(event_types.APP_READY, onAppReady);
            }
            eventSource.on(event_types.GENERATION_STARTED, (type, _params, dryRun) => {
                if (type === 'quiet' || type === 'impersonate' || dryRun) return; // quiet(내부 생성)·impersonate(대필)·dryRun 은 AI 답변 복구 대상이 아님
                generating = true;
                streamText = '';
                streamStartLen = Array.isArray(st?.chat) ? st.chat.length : -1;
                streamChatId = st?.getCurrentChatId?.() || '';
            });
            if (event_types.STREAM_TOKEN_RECEIVED) {
                eventSource.on(event_types.STREAM_TOKEN_RECEIVED, (text) => {
                    if (!generating) return;
                    if (typeof text === 'string' && text.length >= streamText.length) streamText = text;
                    saveStreamSnapshot(st, false);
                });
            }
            if (event_types.MESSAGE_SENT) eventSource.on(event_types.MESSAGE_SENT, () => setTimeout(syncDraft, 120));
            eventSource.on(event_types.GENERATION_ENDED, clearStreamSnapshot);
            if (event_types.GENERATION_STOPPED) eventSource.on(event_types.GENERATION_STOPPED, clearStreamSnapshot);
            if (event_types.MESSAGE_RECEIVED) eventSource.on(event_types.MESSAGE_RECEIVED, clearStreamSnapshot);
            // 채팅이 바뀌면: 보류 중인 복구는 다시 시도, 생성 중이던 추적은 중단
            if (event_types.CHAT_CHANGED) {
                eventSource.on(event_types.CHAT_CHANGED, () => {
                    if (restorePending) retryPendingRestore(st);
                    else if (generating) clearStreamSnapshot();
                });
            }
            // 생성 중이던 답변 조각을 사용자가 지웠으면 더 이상 복구 대상이 아님
            if (event_types.MESSAGE_DELETED) {
                eventSource.on(event_types.MESSAGE_DELETED, () => {
                    // 지운 뒤 마지막이 내 글이면 답변 조각이 사라진 것 (오래된 메시지를 지운 경우는 계속 추적)
                    if (generating && Array.isArray(st?.chat) && st.chat.at(-1)?.is_user) clearStreamSnapshot();
                });
            }
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') saveStreamSnapshot(st, true);
        });
        // 동결 직전 마지막 기회: 1초 간격 제한 때문에 못 저장한 끝부분까지 저장
        document.addEventListener('freeze', () => { saveStreamSnapshot(st, true); flushDraft(); });
        restoreStreamIfNeeded(st);
    } catch { /* 무시 */ }
}

captureOwnErrors();

jQuery(() => {
    if (document.querySelector('.rf-settings')) return;
    getSettings();

    const host = document.getElementById('extensions_settings2')
        || document.getElementById('extensions_settings');
    if (host) host.insertAdjacentHTML('beforeend', buildSettingsHtml());

    const menu = document.getElementById('extensionsMenu');
    if (menu) {
        menu.insertAdjacentHTML('beforeend', `
            <div id="rf_wand_container" class="extension_container interactable" tabindex="0">
                <div id="rf_wand_btn" class="list-group-item flex-container flexGap5 interactable" tabindex="0" role="listitem">
                    <div class="fa-solid fa-rotate extensionsMenuExtensionButton"></div>
                    <span>${NAME}</span>
                </div>
            </div>`);
        $('#rf_wand_btn')
            .on('click', requestReload)
            .on('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    requestReload();
                }
            });
    }

    const $root = $('.rf-settings');
    $root.on('click', '.rf-reload', requestReload);
    $root.on('change', '.rf-switch input[type="checkbox"]', function () {
        const key = $(this).closest('.rf-block').data('key');
        getSettings()[key] = !!this.checked;
        saveSettingsDebounced();
        refreshUI();
    });
    // 제목 옆 ? 버튼: 설명(.rf-hint)을 제목 바로 아래에 펼치고 다시 누르면 접음 (팝업 없음)
    $root.on('click', '.rf-help', function (e) {
        e.stopPropagation();
        const open = this.getAttribute('aria-expanded') === 'true';
        this.setAttribute('aria-expanded', String(!open));
        $(this).closest('.rf-block').find('.rf-hint').toggleClass('rf-show', !open);
    });
    // 입력·출력 복구 아래 체크박스 (강제 새로고침 / 직접 새로고침)
    $root.on('change', '.rf-checks input[type="checkbox"]', function () {
        getSettings()[this.dataset.key] = !!this.checked;
        saveSettingsDebounced();
    });
    $root.on('click', '.rf-tab', function () {
        activeTab = this.dataset.tab;
        updateTabs();
    });
    $root.on('click', '.rf-copy-all', function () {
        if (!getSettings().log.length) return; // 기록이 없으면 복사하지 않음
        copyLog(this, null);
    });
    $root.on('click', '.rf-copy-one', function () { copyLog(this, [Number(this.dataset.i)]); });
    $root.on('click', '.rf-clear', () => {
        getSettings().log = [];
        saveSettingsDebounced();
        const raw = document.querySelector('.rf-settings .rf-log-raw');
        if (raw) {
            raw.value = '';
            raw.classList.remove('rf-show');
        }
        renderLog();
    });

    checkLoadReason();
    startHeartbeat();
    refreshUI();
    initProtect();
});