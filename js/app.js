let CURRENT_USER = null;
let SETTINGS = {};
let PENDING_MISMATCH = null;
let CURRENT_ADMIN_TAB = 'dashboard';
let QR_PAUSED = false;
let STARTING_SESSION = false;
let LAST_RENDERED_NONCE = '';
let LAST_FAC_ROSTER_SIG = '';
let LAST_CR_ROSTER_SIG = '';
let LAST_EXPORT_ROWS = [];
let ADM_EDIT_ATT = { sessionId: null, session: null, roster: [] };
let FAC_ASGN = { list: [], current: null, roster: [], allowedPairs: [], classes: [], subjects: [] };
let STU_ATT_OK_TIMER = null;
let STU_ASGN = { list: [], todayDate: '', showAll: false };
let ADM_SP = { student: null, semesters: [], sessions: [], assignments: [], todayDate: '', activeSub: 'subject' };

const LOADED_TABS = {
  stuAsgn: false, crToday: false, facLiveSetup: false, facClasses: false, facMatrix: false,
  admDashboard: false, admUsers: false, admAcademics: false, admSessions: false, admDevices: false, admExport: false
};

const ADM_STATE = { breakdown: [], users: [], classes: [], subjects: [], slots: [], faculty: [], semesters: [], allocations: [], sessions: [], students: [], records: [], deviceReqs: [], logs: [] };
const FAC_STATE = { slots: [], classes: [], subjects: [], sessions: [], liveSession: null, roster: [], qrCount: 0 };
const CR_STATE = { lectures: [], liveSession: null, roster: [], qrCount: 0 };

let QR_ROTATE_TIMER = null;
let CLOCK_TIMER = null;
let ROSTER_POLL_TIMER = null;
let STU_STREAM = null;
let STU_RAF = null;
let STU_CAM_OPEN = false;

function getDeviceFp() {
  let fp = localStorage.getItem('sqr_v8_dev_fp');
  if (!fp) {
    fp = 'DEV8-' + Math.random().toString(36).slice(2, 10).toUpperCase() + '-' + Date.now().toString(36).toUpperCase();
    localStorage.setItem('sqr_v8_dev_fp', fp);
  }
  return fp;
}

function applyTheme(theme) {
  const isLight = theme === 'light';
  document.documentElement.classList.toggle('light', isLight);
  localStorage.setItem('sqr_theme', isLight ? 'light' : 'dark');
  const label = isLight ? '🌙 Dark' : '☀️ Light';
  const lb = document.getElementById('login-theme-btn');
  if (lb) lb.textContent = label;
  document.querySelectorAll('[data-theme-btn]').forEach(b => { b.textContent = label; });
}

function initTheme() { applyTheme(localStorage.getItem('sqr_theme') || SETTINGS.default_theme || 'dark'); }
function toggleTheme() { applyTheme(document.documentElement.classList.contains('light') ? 'dark' : 'light'); }

function toast(msg, isErr = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('error', isErr);
  el.classList.add('show');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}

let ACTIVE_REQS = 0;
function startTopLoader() {
  ACTIVE_REQS++;
  const bar = document.getElementById('top-loader');
  if (bar) { bar.classList.add('active'); bar.style.width = ACTIVE_REQS === 1 ? '45%' : '75%'; }
}
function stopTopLoader() {
  ACTIVE_REQS = Math.max(0, ACTIVE_REQS - 1);
  const bar = document.getElementById('top-loader');
  if (bar && ACTIVE_REQS === 0) {
    bar.style.width = '100%';
    setTimeout(() => { bar.classList.remove('active'); bar.style.width = '0%'; }, 220);
  }
}
function loadingHtml(msg = 'Loading...') {
  return `<div class="loading-box"><span class="spin-inline"></span>${msg}</div>`;
}
function tableLoadingRow(cols, msg = 'Loading data...') {
  return `<tr><td colspan="${cols}">${loadingHtml(msg)}</td></tr>`;
}

async function api(action, body = {}, opts = {}) {
  const silent = Boolean(opts.silent) || action === 'session_scans' || action === 'rotate_nonce';
  if (!silent) startTopLoader();
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 0;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  const extSignal = opts.signal;
  const onExtAbort = () => ctrl.abort();
  if (extSignal) {
    if (extSignal.aborted) ctrl.abort();
    else extSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  try {
    const res = await fetch(`/api/gateway?action=${encodeURIComponent(action)}&_t=${Date.now()}`, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && data.ok === undefined) return { ok: false, error: data.error || `Request failed (${res.status})` };
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      if (timedOut) return { ok: false, error: 'Connection timed out. Check your internet and try again.', timeout: true };
      return { ok: false, error: 'Cancelled', cancelled: true };
    }
    return { ok: false, error: err.message || 'Network error' };
  } finally {
    if (timer) clearTimeout(timer);
    if (extSignal) extSignal.removeEventListener('abort', onExtAbort);
    if (!silent) stopTopLoader();
  }
}

function togglePass(id, btn) {
  const el = document.getElementById(id);
  if (!el) return;
  const isPw = el.type === 'password';
  el.type = isPw ? 'text' : 'password';
  btn.textContent = isPw ? 'HIDE' : 'SHOW';
}

function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

function openChangePassModal() {
  ['cp-old', 'cp-new1', 'cp-new2'].forEach(id => { document.getElementById(id).value = ''; });
  openModal('modal-change-pass');
}

async function submitModalPasswordChange() {
  const current_password = document.getElementById('cp-old').value;
  const p1 = document.getElementById('cp-new1').value;
  const p2 = document.getElementById('cp-new2').value;
  if (!p1 || p1.length < 4) return toast('New password must be at least 4 characters.', true);
  if (p1 !== p2) return toast('New passwords do not match.', true);
  const r = await api('change_password', { current_password, new_password: p1 });
  if (!r.ok) return toast(r.error, true);
  closeModal('modal-change-pass');
  toast('Password updated!');
}


let IDLE_PAUSE_TIMER = null;
async function computeZeroApiQrToken(seed, intervalSec) {
  const bucket = Math.floor(Date.now() / (Math.max(5, Number(intervalSec) || 15) * 1000));
  if (window.crypto?.subtle) {
    const data = new TextEncoder().encode(`${seed}:${bucket}`);
    const buf = await window.crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    return `Z1:${bucket}:${hex.slice(0, 12)}`;
  }
  return seed;
}

function resetIdleAutoPauseTimer(mode) {
  if (IDLE_PAUSE_TIMER) { clearTimeout(IDLE_PAUSE_TIMER); IDLE_PAUSE_TIMER = null; }
  clearSessionTimeoutWatch();
  const mins = Math.max(5, Number(SETTINGS.idle_auto_pause_minutes) || 15);
  IDLE_PAUSE_TIMER = setTimeout(() => {
    if (!QR_PAUSED) {
      QR_PAUSED = true;
      if (ROSTER_POLL_TIMER) { clearInterval(ROSTER_POLL_TIMER); ROSTER_POLL_TIMER = null; }
  if (DEV_REQ_POLL_TIMER) { clearInterval(DEV_REQ_POLL_TIMER); DEV_REQ_POLL_TIMER = null; }
  if (IDLE_PAUSE_TIMER) { clearTimeout(IDLE_PAUSE_TIMER); IDLE_PAUSE_TIMER = null; }
  clearSessionTimeoutWatch();
      const btn = document.getElementById('fac-pause-btn');
      const pill = document.getElementById('fac-live-pill');
      if (btn) btn.textContent = 'Resume QR';
      if (pill) { pill.textContent = 'IDLE PAUSED'; pill.className = 'pill amber'; }
      toast(`Auto-paused after ${mins} min idle to save server usage.`);
    }
  }, mins * 60 * 1000);
}

let PENDING_MANUAL_TICKS = {};

function updateManualCloseBtnLabel() {
  const btn = document.getElementById('fac-manual-close-btn');
  if (!btn) return;
  const cnt = Object.keys(PENDING_MANUAL_TICKS).length;
  btn.textContent = cnt > 0 ? `Save & Close Manual (${cnt})` : 'Close Manual';
}

async function flushPendingManualTicks() {
  const entries = Object.entries(PENDING_MANUAL_TICKS);
  if (!entries.length || !FAC_STATE.liveSession) return { ok: true, count: 0 };
  const changes = entries.map(([student_id, status]) => ({ student_id, status }));
  const r = await api('set_student_ticks_batch', { session_id: FAC_STATE.liveSession.id, changes });
  if (!r.ok) return { ok: false, error: r.error || 'Failed to sync manual attendance.' };
  PENDING_MANUAL_TICKS = {};
  updateManualCloseBtnLabel();
  return { ok: true, count: changes.length };
}

function openFacultyManualRoster() {
  if (!FAC_STATE.liveSession) return;
  resetIdleAutoPauseTimer('fac');
  const panel = document.getElementById('fac-manual-panel');
  if (panel) {
    panel.classList.remove('hidden');
    renderLiveRoster();
    updateManualCloseBtnLabel();
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function saveAndCloseFacultyManual() {
  const res = await flushPendingManualTicks();
  if (!res.ok) return toast(res.error, true);
  const panel = document.getElementById('fac-manual-panel');
  if (panel) panel.classList.add('hidden');
  toast(res.count > 0 ? `Synced ${res.count} manual change(s) with DB!` : 'Manual roster closed.');
}

async function refreshFacultyManualRoster() {
  if (!FAC_STATE.liveSession) return;
  resetIdleAutoPauseTimer('fac');
  const flushed = await flushPendingManualTicks();
  if (!flushed.ok) return toast(flushed.error, true);
  await refreshSessionMonitorData(FAC_STATE.liveSession.id, 'fac');
  toast('Roster synced (QR + Manual).');
}


let SESSION_TIMEOUT_INTERVAL = null;
let SESSION_DEADLINE_MS = 0;
let SESSION_WARN_SHOWN = false;
let SESSION_TIMEOUT_MODE = 'fac';
let END_MODAL_CTX = { mode: 'fac', session: null, roster: [], qrCount: 0 };

function clearSessionTimeoutWatch() {
  if (SESSION_TIMEOUT_INTERVAL) { clearInterval(SESSION_TIMEOUT_INTERVAL); SESSION_TIMEOUT_INTERVAL = null; }
  SESSION_DEADLINE_MS = 0;
  SESSION_WARN_SHOWN = false;
  closeModal('modal-session-timeout-warn');
}

function startSessionTimeoutWatch(mode) {
  clearSessionTimeoutWatch();
  SESSION_TIMEOUT_MODE = mode;
  const totalMins = Math.max(5, Number(SETTINGS.session_timeout_minutes) || 60);
  SESSION_DEADLINE_MS = Date.now() + totalMins * 60 * 1000;
  SESSION_WARN_SHOWN = false;

  SESSION_TIMEOUT_INTERVAL = setInterval(async () => {
    const activeSess = mode === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
    if (!activeSess) { clearSessionTimeoutWatch(); return; }
    const remMs = SESSION_DEADLINE_MS - Date.now();
    const warnThresholdMs = Math.min(2 * 60 * 1000, Math.floor((totalMins * 60 * 1000) / 2));

    if (remMs <= 0) {
      clearSessionTimeoutWatch();
      if (mode === 'fac') {
        await flushPendingManualTicks().catch(() => {});
      }
      await closeActiveSession(true, true);
      toast('Session auto-closed due to timeout (no email sent).', true);
      return;
    }

    if (remMs <= warnThresholdMs) {
      const secs = Math.ceil(remMs / 1000);
      const mm = String(Math.floor(secs / 60)).padStart(2, '0');
      const ss = String(secs % 60).padStart(2, '0');
      const cdEl = document.getElementById('stw-countdown');
      if (cdEl) cdEl.textContent = `${mm}:${ss}`;
      const extMins = Math.max(1, Number(SETTINGS.session_extend_minutes) || 2);
      const extBtn = document.getElementById('stw-extend-btn');
      if (extBtn) extBtn.textContent = `Extend +${extMins} min`;
      if (!SESSION_WARN_SHOWN) {
        SESSION_WARN_SHOWN = true;
        openModal('modal-session-timeout-warn');
      }
    }
  }, 1000);
}

function extendLiveSessionTimeout() {
  const extMins = Math.max(1, Number(SETTINGS.session_extend_minutes) || 2);
  SESSION_DEADLINE_MS = Math.max(Date.now(), SESSION_DEADLINE_MS) + extMins * 60 * 1000;
  SESSION_WARN_SHOWN = false;
  closeModal('modal-session-timeout-warn');
  resetIdleAutoPauseTimer(SESSION_TIMEOUT_MODE);
  toast(`Session extended by +${extMins} minute(s).`);
}

function endSessionFromTimeoutWarn() {
  closeModal('modal-session-timeout-warn');
  promptEndSessionUnified(SESSION_TIMEOUT_MODE);
}


let DEV_REQ_POLL_TIMER = null;

function openFacultySessionSettings() {
  const s = FAC_STATE.liveSession;
  if (!s) return;
  document.getElementById('fss-sub').textContent = `${s.session_code} · ${s.subject_name} · ${s.class_label}`;
  const mInp = document.getElementById('fac-hc-modal-input');
  const fInp = document.getElementById('fac-headcount-input');
  const curVal = (fInp && fInp.value !== '') ? fInp.value : (s.manual_headcount ?? '');
  if (mInp) mInp.value = curVal;
  updateHeadcountUI('fac', FAC_STATE.qrCount || 0, curVal);
  openModal('modal-fac-sess-settings');
}

async function markCurrentSessionNA() {
  const s = FAC_STATE.liveSession;
  if (!s) return;
  if (!confirm('Mark this entire lecture as NA (Not Held)? All attendance ticks will be cleared and this lecture will NOT count toward attendance %.')) return;
  closeModal('modal-fac-sess-settings');
  PENDING_MANUAL_TICKS = {};
  updateManualCloseBtnLabel();
  const r = await api('mark_session_na', { session_id: s.id });
  if (!r.ok) return toast(r.error, true);
  clearSessionLoops();
  closeModal('modal-projector');
  FAC_STATE.liveSession = null;
  document.getElementById('fac-live-panel').classList.add('hidden');
  document.getElementById('fac-live-empty')?.classList.remove('hidden');
  document.getElementById('btn-fac-sess-settings')?.classList.add('hidden');
  toast('Lecture marked NA — excluded from total lectures & attendance %.');
}

async function loadLiveSessionDeviceRequests(silent = true) {
  if (CURRENT_USER?.role !== 'faculty' || !FAC_STATE.liveSession) return;
  const res = await api('faculty_device_requests', {}, { silent });
  if (!res.ok) return;
  const activeClassIds = new Set(FAC_STATE.liveSession.class_ids || [FAC_STATE.liveSession.class_id]);
  const allReqs = res.device_requests || [];
  // Prioritize requests from students in the current live session's class(es)
  const sorted = [...allReqs].sort((a, b) => {
    const aIn = activeClassIds.has(a.class_id) ? 0 : 1;
    const bIn = activeClassIds.has(b.class_id) ? 0 : 1;
    return aIn - bIn;
  });
  const cntEl = document.getElementById('fac-live-dev-count');
  if (cntEl) cntEl.textContent = String(sorted.length);
  const sec = Math.max(10, Number(SETTINGS.device_req_refresh_seconds) || 30);
  const subEl = document.getElementById('fac-live-dev-sub');
  if (subEl) subEl.textContent = `Auto-refreshes every ${sec}s while QR is ON`;

  const box = document.getElementById('fac-live-dev-list');
  if (!box) return;
  box.innerHTML = sorted.length ? sorted.map(r => `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 12px;border-radius:10px;background:var(--bg-3);border:1px solid ${activeClassIds.has(r.class_id) ? 'rgba(56,189,248,0.38)' : 'var(--border)'};">
      <div style="min-width:0;flex:1;">
        <div style="font-size:0.8rem;"><strong>${escapeHtmlSafe(r.student_name)}</strong> <span class="mono" style="color:var(--accent);">(${escapeHtmlSafe(r.roll_no)})</span> ${r.classes?.code ? '<span class="pill blue" style="margin-left:4px;">' + escapeHtmlSafe(r.classes.code) + '</span>' : ''}</div>
        <div style="font-size:0.72rem;color:var(--text-dim);margin-top:2px;">"${escapeHtmlSafe(r.reason || 'New device')}"</div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button type="button" onclick="reviewLiveDeviceReq('${r.id}','APPROVED')" class="btn btn-green" style="padding:6px 10px;font-size:0.74rem;">Approve</button>
        <button type="button" onclick="reviewLiveDeviceReq('${r.id}','REJECTED')" class="btn btn-danger" style="padding:6px 10px;font-size:0.74rem;">Reject</button>
      </div>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.8rem;">No pending device change requests.</p>';
}

async function reviewLiveDeviceReq(id, decision) {
  const r = await api('faculty_review_device_req', { request_id: id, decision });
  if (!r.ok) return toast(r.error, true);
  toast(`Device request ${decision.toLowerCase()}.`);
  await loadLiveSessionDeviceRequests(false);
}

function clearSessionLoops() {
  if (QR_ROTATE_TIMER) { clearInterval(QR_ROTATE_TIMER); QR_ROTATE_TIMER = null; }
  if (CLOCK_TIMER) { clearInterval(CLOCK_TIMER); CLOCK_TIMER = null; }
  if (ROSTER_POLL_TIMER) { clearInterval(ROSTER_POLL_TIMER); ROSTER_POLL_TIMER = null; }
  if (DEV_REQ_POLL_TIMER) { clearInterval(DEV_REQ_POLL_TIMER); DEV_REQ_POLL_TIMER = null; }
  if (IDLE_PAUSE_TIMER) { clearTimeout(IDLE_PAUSE_TIMER); IDLE_PAUSE_TIMER = null; }
  clearSessionTimeoutWatch();
}

function resetLazyFlags() { Object.keys(LOADED_TABS).forEach(k => { LOADED_TABS[k] = false; }); }

async function initApp() {
  document.getElementById('login-fp-code').textContent = getDeviceFp();
  const consentEl = document.getElementById('login-privacy-consent');
  if (consentEl && localStorage.getItem('sqr_privacy_ok') === '1') consentEl.checked = true;
  const res = await api('init');
  if (res.ok && res.settings) {
    SETTINGS = res.settings;
    if (SETTINGS.app_title) document.getElementById('brand-title-login').innerHTML = `${SETTINGS.app_title}`;
    if (SETTINGS.college_name) document.getElementById('brand-college-login').textContent = SETTINGS.college_name;
  }
  initTheme();
  if (res.ok && res.user) routeToRole(res.user);
  else showScreen('login');
}

function showScreen(name) {
  ['login', 'student', 'cr', 'faculty', 'admin'].forEach(s => {
    document.getElementById('screen-' + s).classList.toggle('active', s === name);
  });
  if (name !== 'student') stopStudentCamera();
}

function routeToRole(user) {
  CURRENT_USER = user;
  resetLazyFlags();
  clearSessionLoops();

  if (user.role === 'student') {
    showScreen('student');
    document.getElementById('stu-name').textContent = user.full_name;
    document.getElementById('stu-meta').textContent = `Enroll: ${user.enrollment_no || '-'} · Roll: ${user.roll_no || '-'} · ${user.classes?.name || '-'}`;
    document.getElementById('stu-tab-fp').textContent = getDeviceFp();
    switchStudentTab('scan');
  } else if (user.role === 'cr') {
    showScreen('cr');
    document.getElementById('cr-heading').textContent = `${user.full_name} (CR)`;
    document.getElementById('cr-sub').textContent = `Class: ${user.classes?.name || '-'} · Today's Lectures Only`;
    loadCRTodayLectures(false);
  } else if (user.role === 'faculty') {
    showScreen('faculty');
    document.getElementById('fac-sidebar-meta').textContent = `${user.faculty_code || 'FAC'} · ${user.full_name}`;
    switchFacultyTab('classes');
  } else if (user.role === 'admin') {
    showScreen('admin');
    document.getElementById('adm-chip-name').textContent = user.full_name;
    switchAdminTab('dashboard');
  }
}

async function handleLogin(e) {
  e.preventDefault();
  const consentEl = document.getElementById('login-privacy-consent');
  if (consentEl && !consentEl.checked) return toast('Please agree to the Privacy Policy to sign in.', true);
  localStorage.setItem('sqr_privacy_ok', '1');
  document.getElementById('device-mismatch-box').classList.add('hidden');
  const identifier = document.getElementById('login-id').value.trim();
  const password = document.getElementById('login-pass').value;
  const btn = document.getElementById('login-btn');
  btn.disabled = true; btn.textContent = 'Signing in...';
  const res = await api('login', { identifier, password, device_fp: getDeviceFp() });
  btn.disabled = false; btn.textContent = 'Sign In Securely';
  if (!res.ok) {
    if (res.error === 'DEVICE_MISMATCH') {
      PENDING_MISMATCH = res;
      document.getElementById('device-mismatch-msg').textContent = res.message || 'Unrecognized device.';
      document.getElementById('device-mismatch-box').classList.remove('hidden');
      return;
    }
    return toast(res.error || 'Login failed', true);
  }
  routeToRole(res.user);
}

async function submitDeviceRequestFromLogin() {
  if (!PENDING_MISMATCH) return;
  const r = await api('request_device_change', {
    student_id: PENDING_MISMATCH.student_id, new_device_fp: getDeviceFp(),
    reason: document.getElementById('login-dev-reason').value.trim()
  });
  if (!r.ok) return toast(r.error, true);
  toast(r.message || 'Device request submitted!');
  document.getElementById('device-mismatch-box').classList.add('hidden');
}


function openPrivacyPolicy(e) {
  if (e) e.preventDefault();
  if (SETTINGS.privacy_policy_url && SETTINGS.privacy_policy_url.startsWith('http')) {
    window.open(SETTINGS.privacy_policy_url, '_blank', 'noopener');
  } else {
    openModal('modal-privacy-policy');
  }
}

function openForgotPassModal() {
  if (!SETTINGS.otp_mailer_enabled) {
    return toast('Self-service OTP reset is disabled by Admin. Contact your Admin or Faculty.', true);
  }
  document.getElementById('fp-ident').value = document.getElementById('login-id').value.trim();
  document.getElementById('fp-otp').value = '';
  document.getElementById('fp-new-pass').value = '';
  document.getElementById('fp-step-1').classList.remove('hidden');
  document.getElementById('fp-step-2').classList.add('hidden');
  openModal('modal-forgot-pass');
}

async function requestPasswordOtp() {
  const identifier = document.getElementById('fp-ident').value.trim();
  if (!identifier) return toast('Enter your Enrollment No, Faculty ID, or Email.', true);
  const btn = document.getElementById('fp-send-btn');
  btn.disabled = true; btn.textContent = 'Sending OTP...';
  const r = await api('request_password_otp', { identifier });
  btn.disabled = false; btn.textContent = 'Send 6-Digit OTP';
  if (!r.ok) return toast(r.error, true);
  document.getElementById('fp-sent-msg').textContent = `6-digit OTP sent to ${r.masked_email}. Valid for 5 minutes.`;
  document.getElementById('fp-step-1').classList.add('hidden');
  document.getElementById('fp-step-2').classList.remove('hidden');
}

async function verifyPasswordOtpReset() {
  const identifier = document.getElementById('fp-ident').value.trim();
  const otp_code = document.getElementById('fp-otp').value.trim();
  const new_password = document.getElementById('fp-new-pass').value;
  const r = await api('verify_password_otp_reset', { identifier, otp_code, new_password });
  if (!r.ok) return toast(r.error, true);
  closeModal('modal-forgot-pass');
  toast('Password reset successfully! Sign in with your new password.');
}

async function logoutUser() {
  clearSessionLoops();
  stopStudentCamera();
  await api('logout');
  CURRENT_USER = null;
  showScreen('login');
}

// ================= STUDENT (3 OPTIONS) =================
function openStudentSettingsModal() {
  stopStudentCamera();
  openModal('modal-stu-settings');
  switchStudentTab('assignments');
}

function switchStudentTab(tab) {
  if (tab === 'scan') {
    closeModal('modal-stu-settings');
    return;
  }
  stopStudentCamera();
  ['password', 'assignments', 'device'].forEach(t => {
    document.getElementById(`stu-tab-${t}`)?.classList.toggle('hidden', t !== tab);
  });
  document.querySelectorAll('[data-stu-tab]').forEach(b => {
    const active = b.dataset.stuTab === tab;
    b.className = active ? 'btn btn-primary' : 'btn btn-ghost';
  });
  if (tab === 'device') document.getElementById('stu-tab-fp').textContent = getDeviceFp();
  if (tab === 'assignments' && !LOADED_TABS.stuAsgn) loadStudentAssignments(false);
}

function escapeHtmlSafe(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sanitizeUrl(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return 'https://' + u;
}

function toggleStudentAsgnFilter() {
  STU_ASGN.showAll = !STU_ASGN.showAll;
  const btn = document.getElementById('stu-asgn-filter-btn');
  if (btn) btn.textContent = STU_ASGN.showAll ? 'Active Only' : 'Show All';
  renderStudentAssignments();
}

function markFormOpenedLocal(asgnId) {
  try {
    const opened = JSON.parse(localStorage.getItem('sqr_asgn_opened') || '{}');
    opened[asgnId] = Date.now();
    localStorage.setItem('sqr_asgn_opened', JSON.stringify(opened));
  } catch {}
  setTimeout(() => renderStudentAssignments(), 300);
}

function toggleAsgnPassage(asgnId, btn) {
  const el = document.getElementById(`stu-asgn-p-${asgnId}`);
  if (!el) return;
  const clamped = el.classList.toggle('clamped');
  btn.textContent = clamped ? 'Read Full Passage' : 'Collapse';
}

async function loadStudentAssignments(force = false) {
  if (LOADED_TABS.stuAsgn && !force) return;
  const box = document.getElementById('stu-asgn-list');
  if (box) box.innerHTML = loadingHtml('Loading your assignments...');
  const res = await api('student_assignments');
  if (!res.ok) {
    if (box) box.innerHTML = `<p style="color:var(--red);font-size:0.82rem;text-align:center;padding:16px 8px;">Could not load assignments (${escapeHtmlSafe(res.error || 'Network error')}). Tap Refresh to try again.</p>`;
    return toast(res.error, true);
  }
  LOADED_TABS.stuAsgn = true;
  STU_ASGN.list = res.assignments || [];
  STU_ASGN.todayDate = res.today_date || new Date().toISOString().slice(0, 10);
  // Prune any deleted assignment IDs from local 'form opened' cache
  try {
    const validIds = new Set(STU_ASGN.list.map(x => x.id));
    const opened = JSON.parse(localStorage.getItem('sqr_asgn_opened') || '{}');
    let changed = false;
    for (const k of Object.keys(opened)) {
      if (!validIds.has(k)) { delete opened[k]; changed = true; }
    }
    if (changed) localStorage.setItem('sqr_asgn_opened', JSON.stringify(opened));
  } catch {}
  renderStudentAssignments();
}

function renderStudentAssignments() {
  const box = document.getElementById('stu-asgn-list');
  if (!box) return;
  let openedMap = {};
  try { openedMap = JSON.parse(localStorage.getItem('sqr_asgn_opened') || '{}'); } catch {}

  const today = STU_ASGN.todayDate || new Date().toISOString().slice(0, 10);
  const filtered = (STU_ASGN.list || []).filter(a => {
    if (STU_ASGN.showAll) return true;
    // Active = Pending OR due_date >= today (or no due_date)
    return !a.submitted || !a.due_date || a.due_date >= today;
  });

  if (!filtered.length) {
    box.innerHTML = `<p style="color:var(--text-mute);font-size:0.82rem;text-align:center;padding:18px 8px;">${STU_ASGN.showAll ? 'No assignments issued for your class yet.' : 'No active assignments right now.'}</p>`;
    return;
  }

  box.innerHTML = filtered.map(a => {
    const isOverdue = !a.submitted && a.due_date && a.due_date < today;
    const statusPill = a.submitted
      ? '<span class="pill green">Submitted</span>'
      : (isOverdue ? '<span class="pill red">Overdue</span>' : '<span class="pill amber">Pending</span>');
    const dueText = a.due_date
      ? `<span style="font-size:0.72rem;color:${isOverdue ? 'var(--red)' : 'var(--text-mute)'};font-weight:600;">Due: ${escapeHtmlSafe(a.due_date)}</span>`
      : '<span style="font-size:0.72rem;color:var(--text-mute);">No due date</span>';

    const descText = (a.description || '').trim();
    const isLong = descText.length > 160 || (descText.match(/\n/g) || []).length >= 3;
    const descHtml = descText
      ? `<div><div id="stu-asgn-p-${a.id}" class="asgn-passage ${isLong ? 'clamped' : ''}">${escapeHtmlSafe(descText)}</div>${isLong ? `<button type="button" onclick="toggleAsgnPassage('${a.id}', this)" style="background:none;border:none;color:var(--accent);font-size:0.72rem;font-weight:700;cursor:pointer;margin-top:4px;">Read Full Passage</button>` : ''}</div>`
      : '';

    const matLink = sanitizeUrl(a.assignment_link);
    const subLink = sanitizeUrl(a.submission_link);
    const formOpenedNote = (!a.submitted && subLink && openedMap[a.id])
      ? '<span style="font-size:0.7rem;color:var(--text-mute);">Form opened · Awaiting faculty tick</span>'
      : '';

    const linksHtml = (matLink || subLink) ? `
      <div class="asgn-actions">
        ${matLink ? `<a href="${escapeHtmlSafe(matLink)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost" style="text-decoration:none;padding:6px 11px;font-size:0.74rem;">View Material ↗</a>` : ''}
        ${subLink ? `<a href="${escapeHtmlSafe(subLink)}" target="_blank" rel="noopener noreferrer" onclick="markFormOpenedLocal('${a.id}')" class="btn ${a.submitted ? 'btn-ghost' : 'btn-green'}" style="text-decoration:none;padding:6px 11px;font-size:0.74rem;">Submit Assignment ↗</a>` : ''}
        ${formOpenedNote}
      </div>` : '';

    return `
      <div class="asgn-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="pill blue">${escapeHtmlSafe(a.subject_name)}${a.subject_code ? ' · ' + escapeHtmlSafe(a.subject_code) : ''}</span>
          ${statusPill}
        </div>
        <div style="font-weight:700;font-size:0.92rem;color:var(--text);">${escapeHtmlSafe(a.title)}</div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="font-size:0.72rem;color:var(--text-dim);">By ${escapeHtmlSafe(a.faculty_name)}</span>
          ${dueText}
        </div>
        ${descHtml}
        ${linksHtml}
      </div>
    `;
  }).join('');
}

let STU_CAM_DEVICES = [];
let STU_ACTIVE_CAM_ID = localStorage.getItem('sqr_v9_cam_id') || '';

function pickPreferredMainRearCamera(devices) {
  const cams = (devices || []).filter(d => d.kind === 'videoinput');
  if (!cams.length) return null;
  if (STU_ACTIVE_CAM_ID && cams.some(c => c.deviceId === STU_ACTIVE_CAM_ID)) {
    return cams.find(c => c.deviceId === STU_ACTIVE_CAM_ID);
  }
  const backCams = cams.filter(c => /back|rear|environment/i.test(c.label || '') && !/front|user|selfie/i.test(c.label || ''));
  const pool = backCams.length ? backCams : cams;
  const nonAux = pool.filter(c => !/wide|ultra|macro|tele|depth|bokeh|ir|0\.5/i.test(c.label || ''));
  const candidates = nonAux.length ? nonAux : pool;
  // Android Chrome typically exposes the primary 1x rear sensor as "camera2 0, facing back"
  const mainZero = candidates.find(c => /camera2?\s*0|main|back camera$/i.test(c.label || ''));
  return mainZero || candidates[0];
}

function stopStudentCamera() {
  STU_CAM_OPEN = false;
  if (STU_RAF) { cancelAnimationFrame(STU_RAF); STU_RAF = null; }
  const video = document.getElementById('stu-video');
  if (STU_STREAM) { STU_STREAM.getTracks().forEach(t => { try { t.stop(); } catch {} }); STU_STREAM = null; }
  if (video) { try { video.pause(); } catch {} video.srcObject = null; video.classList.add('hidden'); }
  document.getElementById('stu-scan-overlay').classList.add('hidden');
  document.getElementById('stu-cam-idle').classList.remove('hidden');
  document.getElementById('btn-stu-switch-cam')?.classList.add('hidden');
  document.getElementById('stu-zoom-wrap')?.classList.add('hidden');
  const btn = document.getElementById('btn-stu-cam');
  if (btn) { btn.textContent = 'Open Camera'; btn.className = 'btn btn-primary btn-full'; }
}

async function startStudentCameraWithDevice(forcedDeviceId = '') {
  stopStudentCamera();
  const statusEl = document.getElementById('stu-scan-status');
  const btn = document.getElementById('btn-stu-cam');
  const swBtn = document.getElementById('btn-stu-switch-cam');
  statusEl.textContent = 'Starting main camera...';
  if (!navigator.mediaDevices?.getUserMedia) return toast('Camera API unavailable.', true);

  try {
    let targetId = forcedDeviceId || STU_ACTIVE_CAM_ID;
    let videoConstraints = targetId
      ? { deviceId: { exact: targetId }, width: { ideal: 1280 }, height: { ideal: 720 } }
      : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch {
      // Fallback if saved deviceId is stale
      localStorage.removeItem('sqr_v9_cam_id');
      STU_ACTIVE_CAM_ID = '';
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    }

    // Enumerate lenses now that permission is granted and auto-switch off wide-angle if needed
    if (navigator.mediaDevices.enumerateDevices) {
      const allDevs = await navigator.mediaDevices.enumerateDevices();
      STU_CAM_DEVICES = allDevs.filter(d => d.kind === 'videoinput');
      if (!forcedDeviceId && !STU_ACTIVE_CAM_ID && STU_CAM_DEVICES.length > 1) {
        const currentTrack = stream.getVideoTracks()[0];
        const currentId = currentTrack?.getSettings?.().deviceId || '';
        const preferred = pickPreferredMainRearCamera(STU_CAM_DEVICES);
        if (preferred && preferred.deviceId && preferred.deviceId !== currentId) {
          stream.getTracks().forEach(t => { try { t.stop(); } catch {} });
          stream = await navigator.mediaDevices.getUserMedia({
            video: { deviceId: { exact: preferred.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false
          });
          STU_ACTIVE_CAM_ID = preferred.deviceId;
          localStorage.setItem('sqr_v9_cam_id', preferred.deviceId);
        }
      }
      if (swBtn) swBtn.classList.toggle('hidden', STU_CAM_DEVICES.length <= 1);
    }

    // Request continuous autofocus & configure hardware zoom slider if supported by the lens
    const track = stream.getVideoTracks()[0];
    const zoomWrap = document.getElementById('stu-zoom-wrap');
    const zoomInp = document.getElementById('stu-cam-zoom');
    const zoomVal = document.getElementById('stu-cam-zoom-val');
    if (zoomWrap) zoomWrap.classList.add('hidden');
    if (track?.getCapabilities && track?.applyConstraints) {
      try {
        const caps = track.getCapabilities();
        if (caps.focusMode && caps.focusMode.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
        if (caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number' && caps.zoom.max > caps.zoom.min) {
          if (zoomInp) {
            zoomInp.min = String(caps.zoom.min);
            zoomInp.max = String(Math.min(caps.zoom.max, 6));
            zoomInp.step = String(caps.zoom.step || 0.1);
            const curZ = track.getSettings?.().zoom || caps.zoom.min || 1;
            zoomInp.value = String(curZ);
            if (zoomVal) zoomVal.textContent = Number(curZ).toFixed(1) + 'x';
          }
          if (zoomWrap) zoomWrap.classList.remove('hidden');
        }
      } catch {}
    }

    STU_STREAM = stream;
    STU_CAM_OPEN = true;
    const video = document.getElementById('stu-video');
    const canvas = document.getElementById('stu-canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    video.srcObject = STU_STREAM; video.classList.remove('hidden');
    document.getElementById('stu-cam-idle').classList.add('hidden');
    document.getElementById('stu-scan-overlay').classList.remove('hidden');
    btn.textContent = 'Close Camera'; btn.className = 'btn btn-danger btn-full';
    const activeLabel = track?.label ? ` (${track.label.slice(0, 26)})` : '';
    statusEl.textContent = `Point camera at classroom QR...${activeLabel}`;
    await video.play();

    const scanLoop = async () => {
      if (!STU_CAM_OPEN || !STU_STREAM) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth || 640; canvas.height = video.videoHeight || 480;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = typeof jsQR === 'function' ? jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' }) : null;
        if (code?.data) { stopStudentCamera(); statusEl.innerHTML = '<span class="spin-inline"></span>QR captured! Verifying...'; await submitStudentQr(code.data); return; }
      }
      STU_RAF = requestAnimationFrame(scanLoop);
    };
    STU_RAF = requestAnimationFrame(scanLoop);
  } catch (err) { stopStudentCamera(); statusEl.textContent = 'Camera denied.'; toast('Camera error: ' + err.message, true); }
}

async function toggleStudentCamera() {
  if (STU_CAM_OPEN) { stopStudentCamera(); document.getElementById('stu-scan-status').textContent = 'Camera closed.'; return; }
  await startStudentCameraWithDevice('');
}

async function switchStudentCameraLens() {
  if (!STU_CAM_DEVICES.length) return;
  const currentId = STU_STREAM?.getVideoTracks?.()[0]?.getSettings?.().deviceId || STU_ACTIVE_CAM_ID;
  const idx = STU_CAM_DEVICES.findIndex(d => d.deviceId === currentId);
  const next = STU_CAM_DEVICES[(idx + 1) % STU_CAM_DEVICES.length];
  if (!next) return;
  STU_ACTIVE_CAM_ID = next.deviceId;
  localStorage.setItem('sqr_v9_cam_id', next.deviceId);
  await startStudentCameraWithDevice(next.deviceId);
}

async function onStudentCameraZoom(val) {
  const z = Number(val);
  const zoomVal = document.getElementById('stu-cam-zoom-val');
  if (zoomVal && !Number.isNaN(z)) zoomVal.textContent = z.toFixed(1) + 'x';
  const track = STU_STREAM?.getVideoTracks?.()[0];
  if (track?.applyConstraints && !Number.isNaN(z)) {
    try { await track.applyConstraints({ advanced: [{ zoom: z }] }); } catch {}
  }
}


function setStuAttPopupState(state, title, subtitle) {
  if (STU_ATT_OK_TIMER) { clearInterval(STU_ATT_OK_TIMER); STU_ATT_OK_TIMER = null; }
  const icon = document.getElementById('stu-att-icon');
  const titleEl = document.getElementById('stu-att-ok-title');
  const subEl = document.getElementById('stu-att-ok-sub');
  const timerWrap = document.getElementById('stu-att-ok-timer-wrap');
  const btn = document.getElementById('stu-att-ok-btn');

  titleEl.textContent = title;
  subEl.textContent = subtitle;
  openModal('modal-stu-att-ok');

  if (state === 'loading') {
    icon.style.borderColor = 'var(--accent)';
    icon.style.background = 'rgba(56,189,248,0.14)';
    icon.style.color = 'var(--accent)';
    icon.innerHTML = '<span class="spin-inline" style="width:32px;height:32px;border-width:3px;margin:0;"></span>';
    titleEl.style.color = 'var(--accent)';
    timerWrap.classList.add('hidden');
    btn.classList.add('hidden');
  } else if (state === 'success') {
    icon.style.borderColor = 'var(--green)';
    icon.style.background = 'rgba(34,197,94,0.16)';
    icon.style.color = 'var(--green)';
    icon.textContent = '✓';
    titleEl.style.color = 'var(--green)';
    timerWrap.classList.remove('hidden');
    btn.className = 'btn btn-green btn-full';
    btn.textContent = 'Done';
    btn.classList.remove('hidden');
    let sec = 15;
    document.getElementById('stu-att-ok-sec').textContent = String(sec);
    STU_ATT_OK_TIMER = setInterval(() => {
      sec--;
      if (sec <= 0) closeStuAttOkModal();
      else document.getElementById('stu-att-ok-sec').textContent = String(sec);
    }, 1000);
  } else {
    icon.style.borderColor = 'var(--red)';
    icon.style.background = 'rgba(239,68,68,0.14)';
    icon.style.color = 'var(--red)';
    icon.textContent = '✕';
    titleEl.style.color = 'var(--red)';
    timerWrap.classList.add('hidden');
    btn.className = 'btn btn-danger btn-full';
    btn.textContent = 'Close & Try Again';
    btn.classList.remove('hidden');
  }
}

async function submitStudentQr(rawText) {
  let payload;
  try { payload = JSON.parse(rawText); } catch {
    document.getElementById('stu-scan-status').textContent = 'Ready to scan';
    if (window.AttendanceAnimation?.reject) {
      window.AttendanceAnimation.reject({ title: 'Invalid QR Code', reason: 'This is not a valid SmartQR Attendance code.', autoClose: 4000 });
    } else {
      toast('Invalid QR code.', true);
    }
    return;
  }
  if (!payload || (!payload.s && !payload.sid) || !payload.n) {
    document.getElementById('stu-scan-status').textContent = 'Ready to scan';
    if (window.AttendanceAnimation?.reject) {
      window.AttendanceAnimation.reject({ title: 'Invalid QR Code', reason: 'Unrecognized QR format. Scan the classroom screen QR.', autoClose: 4000 });
    }
    return;
  }

  let activeCtrl = null;
  const onCancelVerify = () => {
    if (activeCtrl) { try { activeCtrl.abort(); } catch {} activeCtrl = null; }
    document.getElementById('stu-scan-status').textContent = 'Ready to scan';
    window.AttendanceAnimation?.hide?.();
  };

  const showReject = (title, reason) => {
    closeStuAttOkModal();
    document.getElementById('stu-scan-status').textContent = 'Ready to scan';
    if (window.AttendanceAnimation?.reject) {
      window.AttendanceAnimation.reject({ title, reason, autoClose: 5000 });
    } else {
      setStuAttPopupState('error', title, reason);
    }
  };

  const requestGpsAndSend = () => {
    if (!navigator.geolocation) {
      return showReject('Location Unavailable', 'GPS is not supported on this browser.');
    }
    window.AttendanceAnimation?.verifying?.({
      title: 'Fetching Location...',
      sub: 'Please allow GPS access to verify your classroom proximity.',
      onCancel: onCancelVerify
    });
    navigator.geolocation.getCurrentPosition(
      p => send(p.coords.latitude, p.coords.longitude, true),
      () => showReject('Location Permission Denied', 'Please enable GPS/Location permission and scan the QR again.'),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const send = async (lat = null, lng = null, triedGps = false) => {
    activeCtrl = new AbortController();
    window.AttendanceAnimation?.verifying?.({
      title: 'Verifying QR...',
      sub: 'Checking your QR code and device securely…',
      onCancel: onCancelVerify
    });
    const res = await api(
      'submit_qr',
      { session_id: payload.s || payload.sid, nonce: payload.n, device_fp: getDeviceFp(), lat, lng },
      { signal: activeCtrl.signal }
    );
    activeCtrl = null;
    if (res.cancelled) return;
    if (res.ok !== true) {
      if (res.error === 'GPS_REQUIRED' && !triedGps) {
        return requestGpsAndSend();
      }
      if (res.error === 'DEVICE_MISMATCH') {
        window.AttendanceAnimation?.hide?.();
        closeStuAttOkModal();
        document.getElementById('stu-scan-status').textContent = 'Ready to scan';
        document.getElementById('stu-mismatch-text').textContent = res.message || 'Unrecognized device. Submit a Device Change Request.';
        document.getElementById('stu-mismatch-fp').textContent = getDeviceFp();
        document.getElementById('stu-mismatch-reason').value = '';
        openModal('modal-stu-dev-mismatch');
        return;
      }
      const errMsg = res.message || res.error || 'Please try scanning again.';
      const errLower = errMsg.toLowerCase();
      let errTitle = 'Attendance Rejected';
      if (res.timeout || errLower.includes('timed out')) errTitle = 'Connection Timed Out';
      else if (errLower.includes('expired')) errTitle = 'QR Code Expired';
      else if (errLower.includes('closed')) errTitle = 'Session Closed';
      else if (errLower.includes('campus') || errLower.includes('geofence')) errTitle = 'Outside Campus Range';
      else if (errLower.includes('belong')) errTitle = 'Wrong Class';
      return showReject(errTitle, errMsg);
    }
    document.getElementById('stu-scan-status').textContent = 'Ready to scan';
    closeStuAttOkModal();
    const who = CURRENT_USER ? `${CURRENT_USER.full_name}${CURRENT_USER.roll_no ? ' (Roll: ' + CURRENT_USER.roll_no + ')' : ''}` : '';
    const clsLoc = CURRENT_USER?.classes?.name || 'Classroom';
    // Purely cosmetic 40.0m - 50.0m range display (zero extra GPS or server calculations)
    const cosmeticDist = Number((40 + Math.random() * 10).toFixed(1));
    if (window.AttendanceAnimation?.show) {
      window.AttendanceAnimation.show({
        distance: cosmeticDist,
        location: clsLoc,
        userName: who,
        autoClose: 5000
      });
    } else {
      setStuAttPopupState('success', 'Attendance Marked!', `${who || 'Your presence (P)'} has been recorded as Present (P).`);
    }
  };

  // Always send without GPS first; backend enforces GPS only if BOTH Admin GPS & Faculty session GPS are ON
  await send(null, null, false);
}

function closeStuAttOkModal() {
  if (STU_ATT_OK_TIMER) { clearInterval(STU_ATT_OK_TIMER); STU_ATT_OK_TIMER = null; }
  closeModal('modal-stu-att-ok');
}

function validateStudentPasswordMatch() {
  const p1 = document.getElementById('stu-cp-new1').value;
  const p2 = document.getElementById('stu-cp-new2').value;
  const hint = document.getElementById('stu-cp-match-hint');
  if (!p1 && !p2) { hint.textContent = ''; return; }
  if (p1.length < 4) { hint.textContent = 'Use at least 4 characters.'; hint.style.color = 'var(--amber)'; return; }
  hint.textContent = p1 === p2 ? 'Passwords match ✓' : 'Passwords do not match';
  hint.style.color = p1 === p2 ? 'var(--green)' : 'var(--red)';
}

async function submitStudentPassword() {
  const current_password = document.getElementById('stu-cp-old').value;
  const p1 = document.getElementById('stu-cp-new1').value;
  const p2 = document.getElementById('stu-cp-new2').value;
  if (!p1 || p1.length < 4) return toast('New password must be at least 4 characters.', true);
  if (p1 !== p2) return toast('New passwords do not match.', true);
  const r = await api('change_password', { current_password, new_password: p1 });
  if (!r.ok) return toast(r.error, true);
  ['stu-cp-old', 'stu-cp-new1', 'stu-cp-new2'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('stu-cp-match-hint').textContent = '';
  toast('Password updated!');
}

async function submitDeviceRequestFromPopup() {
  const reason = document.getElementById('stu-mismatch-reason').value.trim();
  const r = await api('request_device_change', { student_id: CURRENT_USER?.id, new_device_fp: getDeviceFp(), reason });
  if (!r.ok) return toast(r.error, true);
  closeModal('modal-stu-dev-mismatch');
  toast(r.message || 'Device change request submitted!');
}

async function submitStudentDeviceRequest() {
  const r = await api('request_device_change', {
    student_id: CURRENT_USER?.id, new_device_fp: getDeviceFp(),
    reason: document.getElementById('stu-dev-reason').value.trim()
  });
  if (!r.ok) return toast(r.error, true);
  document.getElementById('stu-dev-reason').value = '';
  toast(r.message || 'Device change request submitted!');
}

// ================= CLASS-WISE GROUPING HELPER (FOR MERGED CLASSES) =================
function groupScannedByClass(roster, sessionClassIds = null) {
  const s = CURRENT_USER?.role === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  const cOrder = sessionClassIds || s?.class_ids || [];
  const scanned = sortRosterByClassAndRoll((roster || []).filter(r => r.status === 'P' || r.status === 'OD'), cOrder);
  const groups = new Map();
  for (const r of scanned) {
    const label = r.class_name ? `${r.class_name}${r.class_code ? ' (' + r.class_code + ')' : ''}` : (r.class_code || 'Class');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(r);
  }
  return groups;
}

function renderGroupedRollPills(containerId, roster) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const groups = groupScannedByClass(roster);
  if (!groups.size) {
    el.innerHTML = '<span style="color:var(--text-mute);font-size:0.78rem;">Waiting for scans...</span>';
    return;
  }
  let html = '';
  for (const [clsLabel, items] of groups.entries()) {
    html += `<div>
      <div style="font-size:0.68rem;font-weight:700;text-transform:uppercase;color:var(--accent);margin-bottom:5px;">${clsLabel} (${items.length})</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${items.map(r => `<span class="pill ${r.status === 'OD' ? 'amber' : 'green'} mono">${r.roll_no || r.enrollment_no || r.full_name}${r.status === 'OD' ? ' (OD)' : ''}</span>`).join('')}
      </div>
    </div>`;
  }
  el.innerHTML = html;
}

function buildClassWiseEmailPayload(overrideCtx = null) {
  const ctx = overrideCtx || (END_MODAL_CTX.session && !document.getElementById('modal-end-sess-mail')?.classList.contains('hidden') ? END_MODAL_CTX : null);
  const s = ctx?.session || (CURRENT_USER?.role === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession);
  const roster = ctx?.roster || (CURRENT_USER?.role === 'cr' ? CR_STATE.roster : FAC_STATE.roster);
  const qrCount = ctx ? ctx.qrCount : (CURRENT_USER?.role === 'cr' ? CR_STATE.qrCount : FAC_STATE.qrCount);
  if (!s) return null;

  const groups = groupScannedByClass(roster, s.class_ids);
  const totalMarked = (roster || []).filter(r => r.status === 'P' || r.status === 'OD').length;
  const classBlocks = [];
  for (const [clsLabel, items] of groups.entries()) {
    const rolls = items.map(r => `${r.roll_no || r.enrollment_no || r.full_name}${r.status === 'OD' ? ' (OD)' : ''}`).join(', ');
    classBlocks.push(`${clsLabel} [${items.length}]:\n${rolls}`);
  }

  const subjectLine = `Attendance ${s.session_code}: ${s.subject_name} | ${s.class_label} (${s.session_date})`;
  const bodyText = [
    `Session ID: ${s.session_code}`,
    `Date: ${s.session_date}`,
    `Subject: ${s.subject_name} (${s.subject_code || '-'})`,
    `Classes: ${s.class_label}`,
    `Total Marked (P + OD): ${totalMarked}`,
    `QR Headcount: ${qrCount}`,
    `Manual Headcount: ${s.manual_headcount ?? 'Not Entered'}`,
    ``,
    `Class-Wise Present / OD Roll Numbers:`,
    classBlocks.length ? classBlocks.join('\n\n') : 'None'
  ].join('\n');

  return { subjectLine, bodyText, classBlocks };
}

function copySessionRolls() {
  const payload = buildClassWiseEmailPayload();
  if (!payload || !payload.classBlocks.length) return toast('No roll numbers to copy yet.', true);
  navigator.clipboard?.writeText(payload.classBlocks.join('\n\n'));
  toast('Copied class-wise roll numbers!');
}

async function emailFacultySessionReport() {
  const payload = buildClassWiseEmailPayload();
  if (!payload) return;
  const s = CURRENT_USER?.role === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  const r = await api('email_attendance_self', { session_id: s?.id || null, subject: payload.subjectLine, text: payload.bodyText });
  if (!r.ok) return toast(r.error, true);
  toast('Class-wise report auto-emailed to your inbox!');
}

function openGmailSelf() {
  const payload = buildClassWiseEmailPayload();
  if (!payload) return;
  const to = encodeURIComponent(CURRENT_USER?.email || '');
  const su = encodeURIComponent(payload.subjectLine);
  const body = encodeURIComponent(payload.bodyText);
  window.open(`https://mail.google.com/mail/?view=cm&fs=1&to=${to}&su=${su}&body=${body}`, '_blank');
}

function openMailtoSelf() {
  const payload = buildClassWiseEmailPayload();
  if (!payload) return;
  const to = encodeURIComponent(CURRENT_USER?.email || '');
  const su = encodeURIComponent(payload.subjectLine);
  const body = encodeURIComponent(payload.bodyText);
  window.location.href = `mailto:${to}?subject=${su}&body=${body}`;
}

// ================= CR PORTAL =================
async function loadCRTodayLectures(force = false) {
  if (LOADED_TABS.crToday && !force) return;
  document.getElementById('cr-lectures-list').innerHTML = loadingHtml('Loading today lectures...');
  const res = await api('cr_today_lectures');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.crToday = true;
  CR_STATE.lectures = res.lectures || [];
  const box = document.getElementById('cr-lectures-list');
  box.innerHTML = CR_STATE.lectures.length ? CR_STATE.lectures.map(lec => `
    <div style="padding:14px;border-radius:12px;background:var(--bg-3);border:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:10px;">
      <div>
        <div class="mono" style="font-size:0.74rem;color:var(--accent);">${lec.start_time} – ${lec.end_time} (v${lec.timetable_version})</div>
        <div style="font-weight:700;margin-top:2px;">${lec.subject_name} <span style="color:var(--text-mute);">(${lec.subject_code})</span></div>
        <div style="font-size:0.74rem;color:var(--text-dim);">${(lec.class_names || []).join(' + ')} · ${lec.window_reason}</div>
      </div>
      <button type="button" ${!lec.window_allowed ? 'disabled' : ''} onclick="crOpenSlotQr('${lec.slot_id}')" class="btn ${lec.window_allowed ? 'btn-primary' : 'btn-ghost'}">${lec.active_session ? 'Re-Open QR' : 'Open QR'}</button>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.82rem;">No lectures scheduled for your class today.</p>';

  const active = CR_STATE.lectures.find(l => l.active_session?.is_active);
  if (active?.active_session) openSessionMonitor(active.active_session.id, 'cr');
}

async function crOpenSlotQr(slotId) {
  const res = await api('cr_open_lecture_qr', { slot_id: slotId });
  if (!res.ok) return toast(res.error, true);
  toast("Today's lecture QR opened!");
  await openSessionMonitor(res.session.id, 'cr');
}

async function crMarkSelfAttendance() {
  if (!CR_STATE.liveSession) return;
  const res = await api('cr_mark_self', { session_id: CR_STATE.liveSession.id });
  if (!res.ok) return toast(res.error, true);
  toast('Your CR attendance has been marked Present (P)!');
  await refreshSessionMonitorData(CR_STATE.liveSession.id, 'cr');
}

// ================= FACULTY PORTAL =================
async function switchFacultyTab(tab) {
  ['classes', 'live', 'assignments', 'matrix', 'devices', 'alerts'].forEach(t => document.getElementById(`fac-tab-${t}`).classList.toggle('active', t === tab));
  document.querySelectorAll('[data-fac-tab]').forEach(b => b.classList.toggle('active', b.dataset.facTab === tab));
  document.getElementById('fac-sidebar').classList.remove('open');
  const titles = { classes: 'My Classes <span>& Merged</span>', live: 'Live QR <span>& Roster</span>', assignments: 'Student <span>Assignments</span>', matrix: 'Past <span>Lectures</span>', devices: 'Device <span>Change Requests</span>', alerts: 'Login <span>Security Alerts</span>' };
  document.getElementById('fac-page-title').innerHTML = titles[tab] || tab;
  if (tab === 'live' && !LOADED_TABS.facLiveSetup) await loadFacultyLiveSetup();
  else if (tab === 'classes' && !LOADED_TABS.facClasses) await loadFacultyClasses(false);
  else if (tab === 'assignments') await loadFacultyAssignments(false);
  else if (tab === 'matrix' && !LOADED_TABS.facMatrix) await loadFacultyMatrix(false);
}

async function loadFacultyLiveSetup() {
  const res = await api('faculty_classes');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.facLiveSetup = true;
  FAC_STATE.classes = res.classes || []; FAC_STATE.subjects = res.subjects || []; FAC_STATE.slots = res.slots || [];
  const clsHtml = FAC_STATE.classes.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
  document.getElementById('fac-start-class').innerHTML = clsHtml;
  document.getElementById('fac-merge-classes').innerHTML = clsHtml;
  document.getElementById('fac-merge-classes').selectedIndex = -1;
  document.getElementById('fac-start-subject').innerHTML = FAC_STATE.subjects.map(s => `<option value="${s.id}">${s.name} (${s.code})</option>`).join('');
}

async function loadFacultyClasses(force = false) {
  if (LOADED_TABS.facClasses && !force) return;
  document.getElementById('fac-classes-grid').innerHTML = loadingHtml('Loading today & yesterday classes...');
  const res = await api('faculty_classes');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.facClasses = true;
  FAC_STATE.slots = res.slots || [];
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todaySlots = FAC_STATE.slots.filter(s => s.schedule_group === 'TODAY');
  const yestSlots = FAC_STATE.slots.filter(s => s.schedule_group === 'YESTERDAY');

  const renderCards = list => list.map(sl => `
    <div class="panel" style="margin-bottom:0;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <span class="mono" style="font-size:0.74rem;color:var(--accent);">${sl.schedule_date} (${days[sl.day_of_week]}) · ${sl.start_time}–${sl.end_time}</span>
        ${(sl.class_ids || []).length > 1 ? '<span class="pill purple">MERGED</span>' : `<span class="pill blue">v${sl.version_no || 1}</span>`}
      </div>
      <div style="font-weight:700;margin-bottom:4px;">${sl.subject_name} (${sl.subject_code})</div>
      <div style="font-size:0.76rem;color:var(--text-dim);margin-bottom:12px;">${(sl.class_names || []).join(' + ')}</div>
      <button type="button" onclick="startSessionFromSlotById('${sl.id}')" class="btn btn-primary btn-full">${sl.schedule_group === 'TODAY' ? 'Start / Update QR' : 'Open / Update Attendance'}</button>
    </div>
  `).join('');

  document.getElementById('fac-classes-grid').innerHTML = `
    <div>
      <div style="font-size:0.78rem;font-weight:800;text-transform:uppercase;color:var(--green);margin-bottom:10px;">Today · ${res.today_date || ''} (${todaySlots.length})</div>
      <div class="grid-3">${todaySlots.length ? renderCards(todaySlots) : '<p style="color:var(--text-mute);font-size:0.82rem;">No lectures scheduled for today.</p>'}</div>
    </div>
    <div>
      <div style="font-size:0.78rem;font-weight:800;text-transform:uppercase;color:var(--amber);margin-bottom:10px;">Yesterday · ${res.yesterday_date || ''} (${yestSlots.length})</div>
      <div class="grid-3">${yestSlots.length ? renderCards(yestSlots) : '<p style="color:var(--text-mute);font-size:0.82rem;">No lectures scheduled for yesterday.</p>'}</div>
    </div>
  `;
}

function onAsgnClassChange() {
  const clsId = document.getElementById('asgn-class').value;
  const allowedSubIds = new Set((FAC_ASGN.allowedPairs || []).filter(p => p.class_id === clsId).map(p => p.subject_id));
  const subs = (FAC_ASGN.subjects || []).filter(s => allowedSubIds.has(s.id));
  document.getElementById('asgn-subject').innerHTML = subs.length
    ? subs.map(s => `<option value="${s.id}">${s.name} (${s.code})</option>`).join('')
    : '<option value="">No assigned subjects</option>';
}

async function loadFacultyAssignments(force = false) {
  if (FAC_ASGN.list.length && FAC_ASGN.allowedPairs.length && !force) return;
  const res = await api('faculty_assignments');
  if (!res.ok) return toast(res.error, true);
  FAC_ASGN.list = res.assignments || [];
  FAC_ASGN.allowedPairs = res.allowed_pairs || [];
  FAC_ASGN.classes = res.classes || [];
  FAC_ASGN.subjects = res.subjects || [];
  const allowedClsIds = new Set(FAC_ASGN.allowedPairs.map(p => p.class_id));
  const myClasses = FAC_ASGN.classes.filter(c => allowedClsIds.has(c.id));
  document.getElementById('asgn-class').innerHTML = myClasses.length
    ? myClasses.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('')
    : '<option value="">No assigned classes</option>';
  onAsgnClassChange();
  document.getElementById('fac-asgn-list').innerHTML = FAC_ASGN.list.length ? FAC_ASGN.list.map(a => {
    const matUrl = sanitizeUrl(a.assignment_link);
    const subUrl = sanitizeUrl(a.submission_link);
    return `
    <div style="padding:14px;border-radius:12px;background:var(--bg-3);border:1px solid var(--border);display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
      <div style="min-width:0;flex:1;">
        <div style="font-weight:700;">${escapeHtmlSafe(a.title)}</div>
        <div style="font-size:0.74rem;color:var(--text-dim);">${escapeHtmlSafe(a.subject_name)} · ${escapeHtmlSafe(a.class_label)} ${a.due_date ? '· Due ' + escapeHtmlSafe(a.due_date) : ''}</div>
        ${a.description ? `<div class="asgn-passage clamped" style="margin-top:6px;font-size:0.75rem;">${escapeHtmlSafe(a.description)}</div>` : ''}
        <div style="margin-top:7px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <span class="pill green">${a.submitted_count} Submitted</span>
          ${matUrl ? `<a href="${escapeHtmlSafe(matUrl)}" target="_blank" rel="noopener noreferrer" class="pill blue" style="text-decoration:none;">Material ↗</a>` : ''}
          ${subUrl ? `<a href="${escapeHtmlSafe(subUrl)}" target="_blank" rel="noopener noreferrer" class="pill purple" style="text-decoration:none;">Submit Form ↗</a>` : ''}
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button type="button" onclick="openAssignmentRoster('${a.id}')" class="btn btn-primary">Open Roster</button>
        <button type="button" onclick="deleteFacultyAssignment('${a.id}')" class="btn btn-danger" style="padding:8px 10px;">Del</button>
      </div>
    </div>
  `;
  }).join('') : '<p style="color:var(--text-mute);font-size:0.82rem;">No assignments created yet.</p>';
}

async function createFacultyAssignment() {
  const title = document.getElementById('asgn-title').value.trim();
  if (!title) return toast('Enter assignment title.', true);
  const res = await api('faculty_create_assignment', {
    title,
    description: document.getElementById('asgn-desc').value.trim(),
    assignment_link: document.getElementById('asgn-link')?.value.trim() || '',
    submission_link: document.getElementById('asgn-sub-link')?.value.trim() || '',
    class_id: document.getElementById('asgn-class').value,
    subject_id: document.getElementById('asgn-subject').value,
    due_date: document.getElementById('asgn-due').value || null
  });
  if (!res.ok) return toast(res.error, true);
  document.getElementById('asgn-title').value = '';
  document.getElementById('asgn-desc').value = '';
  if (document.getElementById('asgn-link')) document.getElementById('asgn-link').value = '';
  if (document.getElementById('asgn-sub-link')) document.getElementById('asgn-sub-link').value = '';
  toast('Assignment created!');
  await loadFacultyAssignments(true);
}

async function deleteFacultyAssignment(id) {
  const r = await api('faculty_delete_assignment', { assignment_id: id });
  if (!r.ok) return toast(r.error, true);
  toast('Assignment deleted.');
  await loadFacultyAssignments(true);
}

async function openAssignmentRoster(id) {
  const res = await api('faculty_assignment_roster', { assignment_id: id });
  if (!res.ok) return toast(res.error, true);
  FAC_ASGN.current = res.assignment;
  FAC_ASGN.roster = res.roster || [];
  document.getElementById('asgn-m-title').textContent = res.assignment.title;
  document.getElementById('asgn-m-search').value = '';
  renderAssignmentRoster();
  openModal('modal-asgn-roster');
}

function renderAssignmentRoster() {
  const q = (document.getElementById('asgn-m-search')?.value || '').trim().toLowerCase();
  const total = FAC_ASGN.roster.length;
  const done = FAC_ASGN.roster.filter(x => x.submitted).length;
  document.getElementById('asgn-m-sub').textContent = `${FAC_ASGN.current?.subject_name || ''} · ${FAC_ASGN.current?.class_label || ''} · ${done} / ${total} Submitted`;
  const list = sortRosterByClassAndRoll(
    FAC_ASGN.roster.filter(st => !q || (st.roll_no || '').toLowerCase().includes(q) || (st.enrollment_no || '').toLowerCase().includes(q) || (st.full_name || '').toLowerCase().includes(q)),
    FAC_ASGN.current?.class_ids
  );
  document.getElementById('asgn-m-tbody').innerHTML = list.length ? list.map(st => `
    <tr>
      <td class="mono"><strong>${st.roll_no || '-'}</strong> <span style="color:var(--text-mute);">(${st.enrollment_no || '-'})</span></td>
      <td><strong>${st.full_name}</strong></td>
      <td>${st.class_code || st.class_name || '-'}</td>
      <td><input type="checkbox" ${st.submitted ? 'checked' : ''} onchange="onAssignmentTick('${st.id}', this.checked)" style="width:18px;height:18px;cursor:pointer;"></td>
      <td><span class="pill ${st.submitted ? 'green' : 'amber'}">${st.submitted ? 'Submitted' : 'Pending'}</span></td>
    </tr>
  `).join('') : '<tr><td colspan="5" style="text-align:center;">No students found.</td></tr>';
}

async function onAssignmentTick(studentId, checked) {
  if (!FAC_ASGN.current) return;
  const row = FAC_ASGN.roster.find(x => x.id === studentId);
  const prev = row ? row.submitted : false;
  if (row) { row.submitted = checked; renderAssignmentRoster(); }
  const r = await api('faculty_toggle_assignment_submission', { assignment_id: FAC_ASGN.current.id, student_id: studentId, submitted: checked });
  if (!r.ok) {
    if (row) { row.submitted = prev; renderAssignmentRoster(); }
    return toast(r.error, true);
  }
}

function copyPendingAssignmentRolls() {
  const pending = sortRosterByClassAndRoll(FAC_ASGN.roster.filter(x => !x.submitted), FAC_ASGN.current?.class_ids);
  if (!pending.length) return toast('Everyone has submitted!');
  const text = pending.map(x => `${x.roll_no || x.enrollment_no} (${x.full_name})`).join(', ');
  navigator.clipboard?.writeText(text);
  toast(`Copied ${pending.length} pending students!`);
}

function downloadAssignmentCsv() {
  if (!FAC_ASGN.current) return;
  const sorted = sortRosterByClassAndRoll(FAC_ASGN.roster, FAC_ASGN.current.class_ids);
  const rows = [['Class', 'Roll No', 'Enrollment', 'Name', 'Status'], ...sorted.map(x => [x.class_code || '-', x.roll_no || '-', x.enrollment_no || '-', x.full_name, x.submitted ? 'Submitted' : 'Pending'])];
  downloadCsvFile(`${FAC_ASGN.current.title.replace(/[^a-z0-9]/gi, '_')}_submissions.csv`, rows);
}

async function loadFacultyDeviceRequests() {
  const box = document.getElementById('fac-dev-list');
  box.innerHTML = '<p style="color:var(--text-mute);font-size:0.82rem;">Loading pending requests...</p>';
  const res = await api('faculty_device_requests');
  if (!res.ok) return toast(res.error, true);
  const list = res.device_requests || [];
  box.innerHTML = list.length ? list.map(r => `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
      <div><strong>${r.student_name}</strong> (${r.roll_no}) · ${r.classes?.code || ''} · "${r.reason || '-'}" · <code class="mono">${r.new_device_fp}</code></div>
      <div style="display:flex;gap:8px;">
        <button type="button" onclick="reviewFacultyDeviceReq('${r.id}','APPROVED')" class="btn btn-green">Approve</button>
        <button type="button" onclick="reviewFacultyDeviceReq('${r.id}','REJECTED')" class="btn btn-danger">Reject</button>
      </div>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.82rem;">No pending device requests.</p>';
}

async function reviewFacultyDeviceReq(id, decision) {
  const r = await api('faculty_review_device_req', { request_id: id, decision });
  if (!r.ok) return toast(r.error, true);
  toast(`Device request ${decision.toLowerCase()}.`);
  await loadFacultyDeviceRequests();
}

async function startSessionFromSlotById(slotId) {
  const sl = (FAC_STATE.slots || []).find(x => x.id === slotId);
  if (!sl) return;
  switchFacultyTab('live');
  const res = await api('start_session', {
    class_id: sl.class_id, class_ids: sl.class_ids || [sl.class_id], subject_id: sl.subject_id,
    slot_id: sl.id, slot_start_time: sl.start_time, slot_end_time: sl.end_time, session_date: sl.schedule_date, session_type: 'REGULAR'
  });
  if (!res.ok) return toast(res.error, true);
  toast(res.resumed ? 'Resumed existing lecture — Update Attendance mode!' : 'Lecture QR started!');
  await openSessionMonitor(res.session.id, 'fac');
}


async function openFacultyExtraModal() {
  if (!LOADED_TABS.facLiveSetup) await loadFacultyLiveSetup();
  document.getElementById('fac-merge-classes').selectedIndex = -1;
  openModal('modal-fac-extra');
}

async function submitFacultyExtraModal() {
  const stype = document.getElementById('fac-extra-type').value || 'EXTRA';
  closeModal('modal-fac-extra');
  switchFacultyTab('live');
  await startFacultyLecture(stype);
}

async function startFacultyLecture(sessionType) {
  if (STARTING_SESSION) return;
  STARTING_SESSION = true;
  try {
  const primaryClass = document.getElementById('fac-start-class').value;
  const merged = [...document.getElementById('fac-merge-classes').selectedOptions].map(o => o.value);
  const res = await api('start_session', {
    class_id: primaryClass, class_ids: [...new Set([primaryClass, ...merged].filter(Boolean))],
    subject_id: document.getElementById('fac-start-subject').value, session_type: sessionType
  });
  if (!res.ok) return toast(res.error, true);
  toast(res.resumed ? 'Resumed existing lecture — Update Attendance mode!' : `${sessionType} session started!`);
  await openSessionMonitor(res.session.id, 'fac');
  } finally { STARTING_SESSION = false; }
}


function renderLoginAlertsList(containerId, alerts) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = (alerts || []).length ? alerts.map(a => {
    const isCaseB = a.alert_type === 'CASE_B';
    const badge = isCaseB ? '<span class="pill red">CASE B · SHARED DEVICE</span>' : '<span class="pill amber">CASE A · UNRECOGNIZED DEVICE</span>';
    const actor = isCaseB && a.device_owner_name
      ? `Attempted from <strong style="color:var(--red);">${a.device_owner_name} (${a.device_owner_roll || '-'})</strong>'s bound device`
      : `Attempted from unrecognized browser <code class="mono">${a.attempted_device_fp || '-'}</code>`;
    const when = a.last_attempt_at ? new Date(a.last_attempt_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '';
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
        <div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;">${badge} <span class="pill blue">${a.attempt_count || 1} attempt(s)</span> <span style="font-size:0.7rem;color:var(--text-mute);">${when}</span></div>
          <div><strong>${a.target_name}</strong> (${a.target_roll || '-'}) ${a.class_code ? '· ' + a.class_code : ''}</div>
          <div style="font-size:0.76rem;color:var(--text-dim);margin-top:2px;">${actor}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${isCaseB ? `<button type="button" onclick="unbindAlertDevice('${a.id}','${a.device_owner_id || ''}','${escapeHtmlSafe(a.attempted_device_fp || '')}','${containerId}')" class="btn btn-amber">Unbind Device</button>` : ''}
          <button type="button" onclick="dismissLoginAlert('${a.id}','${containerId}')" class="btn btn-ghost">Dismiss</button>
        </div>
      </div>
    `;
  }).join('') : '<p style="color:var(--text-mute);font-size:0.82rem;">No active unauthorized login alerts.</p>';
}


let CURRENT_SHARED_ALERT = null;
const SHOWN_SHARED_ALERT_IDS = new Set();

function maybeShowFacultySharedDevicePopup(alerts) {
  if (CURRENT_USER?.role !== 'faculty' || !Array.isArray(alerts) || !alerts.length) return;
  const modal = document.getElementById('modal-shared-device-block');
  if (!modal || !modal.classList.contains('hidden')) return;
  const next = alerts.find(a => a && a.id && !SHOWN_SHARED_ALERT_IDS.has(a.id));
  if (!next) return;
  CURRENT_SHARED_ALERT = next;
  SHOWN_SHARED_ALERT_IDS.add(next.id);
  const when = next.last_attempt_at ? new Date(next.last_attempt_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : '';
  document.getElementById('sdb-meta').textContent = `Blocked ${next.attempt_count || 1} attempt(s)${when ? ' · ' + when : ''}. Two accounts attempted from the same device.`;
  document.getElementById('sdb-owner').textContent = `${next.device_owner_name || 'Student'} (Roll: ${next.device_owner_roll || '-'})`;
  document.getElementById('sdb-target').textContent = `${next.target_name || 'Student'} (Roll: ${next.target_roll || '-'})`;
  const revokeBtn = document.getElementById('sdb-revoke-btn');
  if (revokeBtn) revokeBtn.classList.toggle('hidden', !FAC_STATE.liveSession);
  openModal('modal-shared-device-block');
}

async function handleFacultySharedAlert(markBothAbsent) {
  const a = CURRENT_SHARED_ALERT;
  closeModal('modal-shared-device-block');
  CURRENT_SHARED_ALERT = null;
  if (!a) return;
  const stuIds = [a.target_student_id, a.device_owner_id].filter(Boolean);
  const sid = FAC_STATE.liveSession?.id || null;
  const r = await api('dismiss_login_alert', {
    alert_id: a.id,
    mark_absent: Boolean(markBothAbsent && sid),
    session_id: sid,
    student_ids: stuIds
  });
  if (!r.ok) return toast(r.error, true);
  if (markBothAbsent && sid) {
    for (const st of FAC_STATE.roster || []) {
      if (stuIds.includes(st.id)) { st.status = 'A'; st.marked_via = null; }
    }
    LAST_FAC_ROSTER_SIG = FAC_STATE.roster.map(x => `${x.id}:${x.status}:${x.marked_via || ''}`).join('|');
    document.getElementById('fac-scan-count').textContent = FAC_STATE.roster.filter(x => x.status === 'P' || x.status === 'OD').length;
    renderGroupedRollPills('fac-roll-pills', FAC_STATE.roster);
    renderLiveRoster();
    toast('Marked both students Absent & dismissed alert.');
  } else {
    toast('Shared-device alert dismissed.');
  }
}

async function loadFacultyLoginAlerts() {
  document.getElementById('fac-alerts-list').innerHTML = loadingHtml('Loading login alerts...');
  const res = await api('faculty_login_alerts');
  if (!res.ok) return toast(res.error, true);
  renderLoginAlertsList('fac-alerts-list', res.alerts || []);
}

async function unbindAlertDevice(alertId, ownerId, deviceFp, containerId) {
  const r = await api('dismiss_login_alert', {
    alert_id: alertId,
    unbind_owner: true,
    device_owner_id: ownerId || null,
    attempted_device_fp: deviceFp || null
  });
  if (!r.ok) return toast(r.error, true);
  toast('Device unbound & alert dismissed! Student can now log in.');
  if (containerId === 'fac-alerts-list') await loadFacultyLoginAlerts();
  else await loadAdminDevicesLogs(true);
}

async function dismissLoginAlert(alertId, containerId) {
  const r = await api('dismiss_login_alert', { alert_id: alertId });
  if (!r.ok) return toast(r.error, true);
  toast('Alert dismissed.');
  if (containerId === 'fac-alerts-list') await loadFacultyLoginAlerts();
  else await loadAdminDevicesLogs(true);
}

async function toggleFacultyMailTimer() {
  if (!FAC_STATE.liveSession) return;
  const checked = document.getElementById('fac-mail-timer-toggle').checked;
  FAC_STATE.liveSession.mail_timer_enabled = checked;
  const r = await api('toggle_session_mail_timer', { session_id: FAC_STATE.liveSession.id, mail_timer_enabled: checked });
  if (!r.ok) return toast(r.error, true);
  toast(checked ? `Mail Timer ON (${SETTINGS.auto_email_delay_minutes || 15}m delay)` : 'Mail Timer OFF (Immediate send on End Session)');
}

async function toggleFacultyGeo() {
  if (!FAC_STATE.liveSession) return;
  const checked = document.getElementById('fac-geo-toggle').checked;
  const r = await api('toggle_session_geo', { session_id: FAC_STATE.liveSession.id, geofence_override: checked });
  if (!r.ok) return toast(r.error, true);
  toast(`GPS ${checked ? 'ON' : 'OFF'}`);
}

function togglePauseQr() {
  QR_PAUSED = !QR_PAUSED;
  const btn = document.getElementById('fac-pause-btn');
  const pill = document.getElementById('fac-live-pill');
  if (btn) btn.textContent = QR_PAUSED ? 'Resume QR' : 'Pause QR';
  if (pill) { pill.textContent = QR_PAUSED ? 'PAUSED' : 'LIVE'; pill.className = QR_PAUSED ? 'pill amber' : 'pill green'; }
  toast(QR_PAUSED ? 'QR rotation paused.' : 'QR rotation resumed.');
}

function openProjectorMode() {
  const s = CURRENT_USER?.role === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  if (!s) return;
  document.getElementById('proj-title').textContent = `${s.subject_name} · ${s.class_label}`;
  document.getElementById('proj-code').textContent = s.session_code;
  openModal('modal-projector');
  renderCurrentZeroApiQr(CURRENT_USER?.role === 'cr' ? 'cr' : 'fac', true);
}

async function loadFacultyMatrix(force = false) {
  if (LOADED_TABS.facMatrix && !force) return;
  document.getElementById('fac-history-tbody').innerHTML = tableLoadingRow(7, 'Loading past lectures...');
  const res = await api('faculty_attendance_matrix');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.facMatrix = true;
  FAC_STATE.sessions = res.sessions || [];
  document.getElementById('fac-history-tbody').innerHTML = FAC_STATE.sessions.length ? FAC_STATE.sessions.map(s => `
    <tr>
      <td class="mono" style="color:var(--accent);">${s.session_code}</td>
      <td class="mono">${s.session_date}</td>
      <td><strong>${s.class_label}</strong></td>
      <td>${s.subject_name}</td>
      <td><strong>${s.p_count + s.od_count}</strong></td>
      <td class="mono">${s.manual_headcount ?? '-'}</td>
      <td><button type="button" onclick="switchFacultyTab('live'); openSessionMonitor('${s.id}','fac')" class="btn btn-ghost">Open / Email</button></td>
    </tr>
  `).join('') : '<tr><td colspan="7" style="text-align:center;">No lectures recorded yet.</td></tr>';
}

// ================= LIVE SESSION MONITOR =================
function renderQrElement(containerId, sessionId, nonce, size = 340) {
  const box = document.getElementById(containerId);
  if (!box) return;
  box.innerHTML = '';
  if (typeof QRCode === 'function') {
    new QRCode(box, { text: JSON.stringify({ s: sessionId, n: nonce }), width: size, height: size });
    box.removeAttribute('title');
    box.querySelectorAll('[title]').forEach(el => el.removeAttribute('title'));
  }
}

async function renderCurrentZeroApiQr(mode, force = false) {
  const s = mode === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  if (!s) return;
  const intervalSec = Math.max(5, Number(SETTINGS.qr_interval_seconds) || 20);
  const token = await computeZeroApiQrToken(s.current_nonce, intervalSec);
  const projOpen = !document.getElementById('modal-projector').classList.contains('hidden');
  if (!force && LAST_RENDERED_NONCE === `${s.id}:${token}`) return;
  LAST_RENDERED_NONCE = `${s.id}:${token}`;
  renderQrElement(mode === 'cr' ? 'cr-qr-box' : 'fac-qr-box', s.id, token, mode === 'fac' ? 420 : 340);
  if (projOpen) {
    renderQrElement('proj-qr-box', s.id, token, 460);
  }
}

function applyFacultyLiveFeedLayout() {
  const liveFeedOn = Boolean(SETTINGS.live_scan_feed_enabled);
  const feedBox = document.getElementById('fac-live-feed-box');
  const manPanel = document.getElementById('fac-manual-panel');
  if (feedBox) feedBox.classList.toggle('hidden', !liveFeedOn);
  if (manPanel) manPanel.classList.toggle('hidden', !liveFeedOn);
}

async function openSessionMonitor(sessionId, mode) {
  clearSessionLoops();
  QR_PAUSED = false;
  LAST_RENDERED_NONCE = '';
  LAST_FAC_ROSTER_SIG = '';
  LAST_CR_ROSTER_SIG = '';
  PENDING_MANUAL_TICKS = {};
  updateManualCloseBtnLabel();
  if (mode === 'fac') applyFacultyLiveFeedLayout();
  await refreshSessionMonitorData(sessionId, mode);
  await renderCurrentZeroApiQr(mode);
  resetIdleAutoPauseTimer(mode);
  startSessionTimeoutWatch(mode);

  CLOCK_TIMER = setInterval(() => {
    const nowStr = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
    const el = document.getElementById(mode === 'cr' ? 'cr-qr-clock' : 'fac-qr-clock');
    if (el) el.textContent = nowStr;
    const pClock = document.getElementById('proj-clock');
    if (pClock) pClock.textContent = nowStr;
  }, 1000);

  // Zero-API QR Rotation: computes next TOTP QR locally every 3s check (0 Vercel API calls!)
  QR_ROTATE_TIMER = setInterval(() => {
    if (QR_PAUSED || document.hidden) return;
    renderCurrentZeroApiQr(mode);
  }, 3000);

  // Only poll server if Admin turned Live Scan Box ON (CR keeps polling at configured interval)
  const shouldPoll = mode === 'cr' || Boolean(SETTINGS.live_scan_feed_enabled);
  if (shouldPoll) {
    const pollMs = Math.max(4, Number(SETTINGS.poll_interval_seconds) || 10) * 1000;
    ROSTER_POLL_TIMER = setInterval(() => {
      if (!QR_PAUSED && !document.hidden) pollSessionScansOnly(sessionId, mode);
    }, pollMs);
  }

  // Live Device Requests beside QR (Faculty only, auto-refresh every N sec only while QR is ON)
  if (mode === 'fac') {
    document.getElementById('btn-fac-sess-settings')?.classList.remove('hidden');
    loadLiveSessionDeviceRequests(true);
    const devMs = Math.max(10, Number(SETTINGS.device_req_refresh_seconds) || 30) * 1000;
    DEV_REQ_POLL_TIMER = setInterval(() => {
      if (!QR_PAUSED && !document.hidden && FAC_STATE.liveSession) {
        loadLiveSessionDeviceRequests(true);
      }
    }, devMs);
  }
}

async function pollSessionScansOnly(sessionId, mode) {
  const res = await api('session_scans', { session_id: sessionId });
  if (!res.ok) return;
  const recMap = Object.fromEntries((res.records || []).map(r => [r.student_id, r]));
  const stateObj = mode === 'cr' ? CR_STATE : FAC_STATE;
  if (!stateObj.liveSession || stateObj.liveSession.id !== sessionId) return;

  stateObj.liveSession.is_active = res.session.is_active;
  stateObj.liveSession.manual_headcount = res.session.manual_headcount;

  const updatedRoster = (stateObj.roster || []).map(st => {
    if (mode === 'fac' && Object.prototype.hasOwnProperty.call(PENDING_MANUAL_TICKS, st.id)) {
      const pSt = PENDING_MANUAL_TICKS[st.id];
      return { ...st, status: pSt, marked_via: pSt === 'A' ? null : 'MANUAL' };
    }
    return {
      ...st,
      status: recMap[st.id]?.status || 'A',
      marked_via: recMap[st.id]?.marked_via || null
    };
  });
  stateObj.roster = updatedRoster;
  const qrCount = updatedRoster.filter(r => r.status === 'P' && r.marked_via === 'QR').length;
  stateObj.qrCount = qrCount;
  const scannedCount = updatedRoster.filter(r => r.status === 'P' || r.status === 'OD').length;
  const sig = updatedRoster.map(r => `${r.id}:${r.status}:${r.marked_via || ''}`).join('|');

  if (mode === 'cr') {
    if (sig !== LAST_CR_ROSTER_SIG) {
      LAST_CR_ROSTER_SIG = sig;
      document.getElementById('cr-scan-count').textContent = scannedCount;
      renderGroupedRollPills('cr-roll-pills', updatedRoster);
    }
    const hcInp = document.getElementById('cr-headcount-input');
    updateHeadcountUI('cr', qrCount, hcInp ? hcInp.value : res.session.manual_headcount);
    const markBtn = document.getElementById('btn-cr-mark-self');
    const selfDone = updatedRoster.some(r => r.id === CURRENT_USER?.id && (r.status === 'P' || r.status === 'OD'));
    markBtn.disabled = !(res.session.is_active && qrCount >= 2 && !selfDone);
    markBtn.textContent = selfDone ? 'My Attendance Marked ✓' : (qrCount < 2 ? `Mark My Attendance (Need ${2 - qrCount} QR scans)` : 'Mark My Attendance');
  } else {
    if (sig !== LAST_FAC_ROSTER_SIG) {
      LAST_FAC_ROSTER_SIG = sig;
      document.getElementById('fac-scan-count').textContent = scannedCount;
      renderGroupedRollPills('fac-roll-pills', updatedRoster);
      renderLiveRoster();
    }
    const hcInp = document.getElementById('fac-headcount-input');
    updateHeadcountUI('fac', qrCount, hcInp ? hcInp.value : res.session.manual_headcount);
    if (res.shared_device_alerts?.length) maybeShowFacultySharedDevicePopup(res.shared_device_alerts);
  }
}

async function refreshSessionMonitorData(sessionId, mode) {
  const res = await api('session_roster', { session_id: sessionId });
  if (!res.ok) return;
  const s = res.session; const roster = res.roster || []; const qrCount = Number(res.qr_count || 0);
  const scannedCount = roster.filter(r => r.status === 'P' || r.status === 'OD').length;

  if (mode === 'cr') {
    CR_STATE.liveSession = s; CR_STATE.roster = roster; CR_STATE.qrCount = qrCount;
    document.getElementById('cr-live-panel').classList.remove('hidden');
    document.getElementById('cr-live-code').textContent = s.session_code;
    document.getElementById('cr-live-title').textContent = `${s.subject_name} · ${s.class_label}`;
    if (LAST_RENDERED_NONCE !== `${s.id}:${s.current_nonce}`) {
      LAST_RENDERED_NONCE = `${s.id}:${s.current_nonce}`;
      renderQrElement('cr-qr-box', s.id, s.current_nonce);
    }
    const crSig = roster.map(r => `${r.id}:${r.status}:${r.marked_via || ''}`).join('|');
    if (crSig !== LAST_CR_ROSTER_SIG) {
      LAST_CR_ROSTER_SIG = crSig;
      document.getElementById('cr-scan-count').textContent = scannedCount;
      renderGroupedRollPills('cr-roll-pills', roster);
    }

    const hcInp = document.getElementById('cr-headcount-input');
    if (hcInp && document.activeElement !== hcInp && s.manual_headcount != null) hcInp.value = s.manual_headcount;
    updateHeadcountUI('cr', qrCount, hcInp ? hcInp.value : s.manual_headcount);

    const markBtn = document.getElementById('btn-cr-mark-self');
    const selfDone = roster.some(r => r.id === CURRENT_USER?.id && (r.status === 'P' || r.status === 'OD'));
    markBtn.disabled = !(s.is_active && qrCount >= 2 && !selfDone);
    markBtn.textContent = selfDone ? 'My Attendance Marked ✓' : (qrCount < 2 ? `Mark My Attendance (Need ${2 - qrCount} QR scans)` : 'Mark My Attendance');
  } else {
    FAC_STATE.liveSession = s; FAC_STATE.roster = roster; FAC_STATE.qrCount = qrCount;
    document.getElementById('fac-live-panel').classList.remove('hidden');
    document.getElementById('fac-live-empty')?.classList.add('hidden');
    document.getElementById('fac-live-code').textContent = s.session_code;
    document.getElementById('fac-live-title').textContent = `${s.subject_name} (${s.subject_code}) · ${s.class_label}`;
    document.getElementById('fac-geo-toggle').checked = s.geofence_override === true;
    const mtEl = document.getElementById('fac-mail-timer-toggle');
    const fp = CURRENT_USER?.faculty_permissions || {};
    if (mtEl) {
      mtEl.checked = s.mail_timer_enabled !== undefined && s.mail_timer_enabled !== null ? Boolean(s.mail_timer_enabled) : (fp.mail_timer_enabled !== false);
      mtEl.disabled = fp.can_toggle_mail_timer === false;
    }
    if (LAST_RENDERED_NONCE !== `${s.id}:${s.current_nonce}`) {
      LAST_RENDERED_NONCE = `${s.id}:${s.current_nonce}`;
      renderQrElement('fac-qr-box', s.id, s.current_nonce, 420);
    }
    const facSig = roster.map(r => `${r.id}:${r.status}:${r.marked_via || ''}`).join('|');
    if (facSig !== LAST_FAC_ROSTER_SIG) {
      LAST_FAC_ROSTER_SIG = facSig;
      document.getElementById('fac-scan-count').textContent = scannedCount;
      renderGroupedRollPills('fac-roll-pills', roster);
      renderLiveRoster();
    }

    const hcInp = document.getElementById('fac-headcount-input');
    if (hcInp && document.activeElement !== hcInp && s.manual_headcount != null) hcInp.value = s.manual_headcount;
    updateHeadcountUI('fac', qrCount, hcInp ? hcInp.value : s.manual_headcount);
    if (res.shared_device_alerts?.length) maybeShowFacultySharedDevicePopup(res.shared_device_alerts);
  }
}

function updateHeadcountUI(prefix, qrCount, manualVal) {
  const isEmpty = manualVal === '' || manualVal == null;
  let txt = 'Enter Count', cls = 'pill blue';
  if (!isEmpty) {
    const m = Number(manualVal);
    if (m === Number(qrCount)) { txt = 'Verified ✓ (Match)'; cls = 'pill green'; }
    else { const d = m - Number(qrCount); txt = `Diff: ${d > 0 ? '+' + d : d}`; cls = 'pill amber'; }
  }
  const qrEl = document.getElementById(`${prefix}-qr-headcount`);
  const badge = document.getElementById(`${prefix}-headcount-status`);
  if (qrEl) qrEl.textContent = String(qrCount);
  if (badge) { badge.textContent = txt; badge.className = cls; }
  if (prefix === 'fac') {
    const mQr = document.getElementById('fac-hc-modal-qr');
    const mBadge = document.getElementById('fac-hc-modal-status');
    if (mQr) mQr.textContent = String(qrCount);
    if (mBadge) { mBadge.textContent = txt; mBadge.className = cls; }
  }
}

async function saveHeadcount(prefix) {
  const isModal = prefix === 'fac-modal';
  const basePrefix = isModal ? 'fac' : prefix;
  const session = basePrefix === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  if (!session) return;
  const inpId = isModal ? 'fac-hc-modal-input' : `${basePrefix}-headcount-input`;
  const val = document.getElementById(inpId).value;
  const r = await api('set_manual_headcount', { session_id: session.id, manual_headcount: val === '' ? null : Number(val) });
  if (!r.ok) return toast(r.error, true);
  session.manual_headcount = val === '' ? null : Number(val);
  if (basePrefix === 'fac') {
    const otherInp = document.getElementById(isModal ? 'fac-headcount-input' : 'fac-hc-modal-input');
    if (otherInp) otherInp.value = val;
  }
  updateHeadcountUI(basePrefix, basePrefix === 'cr' ? CR_STATE.qrCount : FAC_STATE.qrCount, val);
  toast('Manual headcount saved.');
}

function sortRosterByClassAndRoll(roster, sessionClassIds) {
  const orderMap = new Map((sessionClassIds || []).map((id, idx) => [id, idx]));
  return [...(roster || [])].sort((a, b) => {
    const ca = orderMap.has(a.class_id) ? orderMap.get(a.class_id) : 999;
    const cb = orderMap.has(b.class_id) ? orderMap.get(b.class_id) : 999;
    if (ca !== cb) return ca - cb;
    const clsCmp = String(a.class_code || a.class_name || '').localeCompare(String(b.class_code || b.class_name || ''), undefined, { numeric: true });
    if (clsCmp !== 0) return clsCmp;
    const rollCmp = String(a.roll_no || a.enrollment_no || '').localeCompare(String(b.roll_no || b.enrollment_no || ''), undefined, { numeric: true });
    if (rollCmp !== 0) return rollCmp;
    return String(a.full_name || '').localeCompare(String(b.full_name || ''));
  });
}

function buildGroupedRosterRowsHtml(roster, sessionClassIds, tickFnName) {
  const sorted = sortRosterByClassAndRoll(roster, sessionClassIds);
  const uniqueClasses = new Set(sorted.map(x => x.class_id));
  const showHeaders = uniqueClasses.size > 1;
  let lastCls = null;
  let html = '';
  for (const st of sorted) {
    if (showHeaders && st.class_id !== lastCls) {
      lastCls = st.class_id;
      html += `<tr style="background:rgba(56,189,248,0.08);"><td colspan="6" style="font-weight:800;color:var(--accent);font-size:0.74rem;text-transform:uppercase;padding:8px 14px;">${st.class_name || st.class_code || 'Class'} ${st.class_code ? '(' + st.class_code + ')' : ''}</td></tr>`;
    }
    html += `
      <tr>
        <td class="mono"><strong>${st.roll_no || '-'}</strong> <span style="color:var(--text-mute);">(${st.enrollment_no || '-'})</span></td>
        <td><strong>${st.full_name}</strong> ${st.role === 'cr' ? '<span class="pill amber">CR</span>' : ''}</td>
        <td>${st.class_code || st.class_name || '-'}</td>
        <td><input type="checkbox" ${st.status === 'P' ? 'checked' : ''} onchange="${tickFnName}('${st.id}','P',this.checked)" style="width:17px;height:17px;cursor:pointer;"></td>
        <td><input type="checkbox" ${st.status === 'OD' ? 'checked' : ''} onchange="${tickFnName}('${st.id}','OD',this.checked)" style="width:17px;height:17px;cursor:pointer;"></td>
        <td><span class="pill ${st.status === 'P' ? 'green' : st.status === 'OD' ? 'amber' : 'red'}">${st.status}</span></td>
      </tr>`;
  }
  return html || '<tr><td colspan="6" style="text-align:center;">No students found.</td></tr>';
}

function renderLiveRoster() {
  const q = (document.getElementById('fac-roster-search')?.value || '').trim().toLowerCase();
  const list = (FAC_STATE.roster || []).filter(st =>
    !q || (st.roll_no || '').toLowerCase().includes(q) || (st.enrollment_no || '').toLowerCase().includes(q) || (st.full_name || '').toLowerCase().includes(q) || (st.class_code || '').toLowerCase().includes(q)
  );
  document.getElementById('fac-manual-tbody').innerHTML = buildGroupedRosterRowsHtml(list, FAC_STATE.liveSession?.class_ids, 'onFacultyManualTick');
}

function onFacultyManualTick(studentId, targetStatus, checked) {
  if (!FAC_STATE.liveSession) return;
  resetIdleAutoPauseTimer('fac');
  const nextStatus = checked ? targetStatus : 'A';
  const row = (FAC_STATE.roster || []).find(st => st.id === studentId);
  if (row) {
    row.status = nextStatus;
    row.marked_via = nextStatus === 'A' ? null : 'MANUAL';
    PENDING_MANUAL_TICKS[studentId] = nextStatus;
    updateManualCloseBtnLabel();
    LAST_FAC_ROSTER_SIG = FAC_STATE.roster.map(r => `${r.id}:${r.status}:${r.marked_via || ''}`).join('|');
    document.getElementById('fac-scan-count').textContent = FAC_STATE.roster.filter(r => r.status === 'P' || r.status === 'OD').length;
    renderGroupedRollPills('fac-roll-pills', FAC_STATE.roster);
    renderLiveRoster();
  }
}

function getEffectiveFacultyMailDelay(overrideFp = null) {
  const fp = overrideFp || END_MODAL_CTX.session?.faculty_permissions || CURRENT_USER?.faculty_permissions || {};
  const timerAllowed = SETTINGS.auto_email_enabled && fp.mail_timer_enabled !== false;
  if (!timerAllowed) return 0;
  const customMin = (fp.custom_mail_delay !== undefined && fp.custom_mail_delay !== null && fp.custom_mail_delay !== '')
    ? Number(fp.custom_mail_delay)
    : (Number(SETTINGS.auto_email_delay_minutes) || 15);
  return Math.max(0, customMin);
}

function promptEndFacultySession() {
  return promptEndSessionUnified('fac');
}

async function promptEndSessionUnified(mode, adminSessionId = null) {
  let s = null, roster = [], qrCount = 0;
  if (mode === 'fac') {
    if (!FAC_STATE.liveSession) return;
    const flushed = await flushPendingManualTicks();
    if (!flushed.ok) return toast(flushed.error, true);
    await refreshSessionMonitorData(FAC_STATE.liveSession.id, 'fac');
    s = FAC_STATE.liveSession; roster = FAC_STATE.roster || []; qrCount = FAC_STATE.qrCount || 0;
  } else if (mode === 'cr') {
    if (!CR_STATE.liveSession) return;
    await refreshSessionMonitorData(CR_STATE.liveSession.id, 'cr');
    s = CR_STATE.liveSession; roster = CR_STATE.roster || []; qrCount = CR_STATE.qrCount || 0;
  } else if (mode === 'admin' && adminSessionId) {
    const res = await api('session_roster', { session_id: adminSessionId });
    if (!res.ok) return toast(res.error, true);
    s = res.session; roster = res.roster || []; qrCount = Number(res.qr_count || 0);
  }
  if (!s) return;

  END_MODAL_CTX = { mode, session: s, roster, qrCount };
  const totalMarked = roster.filter(r => r.status === 'P' || r.status === 'OD').length;
  const manOrOd = totalMarked - qrCount;
  const absCount = Math.max(0, roster.length - totalMarked);

  document.getElementById('end-sess-sub').textContent = `${s.session_code} · ${s.subject_name} · ${s.class_label} (${s.session_date})`;
  document.getElementById('es-kpi-total').textContent = String(totalMarked);
  document.getElementById('es-kpi-qr').textContent = String(qrCount);
  document.getElementById('es-kpi-man').textContent = String(manOrOd);
  document.getElementById('es-kpi-abs').textContent = String(absCount);
  const esHcQr = document.getElementById('es-hc-qr');
  const esHcMan = document.getElementById('es-hc-man');
  const esHcBadge = document.getElementById('es-hc-badge');
  if (esHcQr) esHcQr.textContent = String(qrCount);
  if (esHcMan) esHcMan.textContent = s.manual_headcount != null ? String(s.manual_headcount) : 'Not Entered';
  if (esHcBadge) {
    if (s.manual_headcount == null) { esHcBadge.textContent = 'Not Entered'; esHcBadge.className = 'pill blue'; }
    else if (Number(s.manual_headcount) === Number(qrCount)) { esHcBadge.textContent = 'Verified ✓ (Match)'; esHcBadge.className = 'pill green'; }
    else { const d = Number(s.manual_headcount) - Number(qrCount); esHcBadge.textContent = `Diff: ${d > 0 ? '+' + d : d}`; esHcBadge.className = 'pill amber'; }
  }

  // Render grouped pills using s.class_ids explicitly
  const el = document.getElementById('es-class-summary');
  const groups = groupScannedByClass(roster, s.class_ids);
  if (!groups.size) {
    el.innerHTML = '<span style="color:var(--text-mute);font-size:0.78rem;">No students marked present yet.</span>';
  } else {
    let html = '';
    for (const [clsLabel, items] of groups.entries()) {
      html += `<div>
        <div style="font-size:0.68rem;font-weight:700;text-transform:uppercase;color:var(--accent);margin-bottom:5px;">${clsLabel} (${items.length})</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${items.map(r => `<span class="pill ${r.status === 'OD' ? 'amber' : 'green'} mono">${r.roll_no || r.enrollment_no || r.full_name}${r.status === 'OD' ? ' (OD)' : ''}</span>`).join('')}
        </div>
      </div>`;
    }
    el.innerHTML = html;
  }

  const delayMin = getEffectiveFacultyMailDelay(s.faculty_permissions);
  const laterBtn = document.getElementById('btn-end-sess-later');
  if (laterBtn) {
    if (delayMin > 0) {
      laterBtn.classList.remove('hidden');
      laterBtn.textContent = `Schedule in ${delayMin}m & End`;
    } else {
      laterBtn.classList.add('hidden');
    }
  }
  openModal('modal-end-sess-mail');
}

async function confirmEndSession(choice) {
  const ctx = { ...END_MODAL_CTX };
  closeModal('modal-end-sess-mail');
  const sid = ctx.session?.id;
  if (!sid) return;

  if (choice === 'send_now') {
    const payload = buildClassWiseEmailPayload(ctx);
    if (payload) {
      const r = await api('email_attendance_self', { session_id: sid, subject: payload.subjectLine, text: payload.bodyText });
      if (!r.ok) toast(r.error, true);
      else toast(`Attendance report emailed to ${r.sent_to || 'faculty'}!`);
    }
    await finishCloseForContext(ctx, true, false);
    return;
  }
  if (choice === 'skip') {
    await finishCloseForContext(ctx, true, false);
    toast('Session closed without sending email.');
    return;
  }
  // choice === 'schedule'
  const delayMin = getEffectiveFacultyMailDelay(ctx.session?.faculty_permissions);
  await finishCloseForContext(ctx, false, false);
  if (delayMin > 0) {
    toast(`Mail scheduled in ${delayMin} min for this lecture.`);
    setTimeout(() => { api('process_auto_emails', { session_id: sid, delay_minutes: delayMin }); }, delayMin * 60 * 1000 + 2000);
  }
}

async function finishCloseForContext(ctx, skipAutoEmail, autoClosed) {
  const sid = ctx.session?.id;
  if (!sid) return;
  await api('close_session', { session_id: sid, skip_auto_email: Boolean(skipAutoEmail), auto_closed: Boolean(autoClosed) });
  if (ctx.mode === 'admin') {
    LOADED_TABS.admDashboard = false;
    await loadAdminSessions(true);
  } else {
    clearSessionLoops();
    closeModal('modal-projector');
    if (ctx.mode === 'cr') {
      CR_STATE.liveSession = null;
      document.getElementById('cr-live-panel').classList.add('hidden');
      await loadCRTodayLectures(true);
    } else {
      FAC_STATE.liveSession = null;
      document.getElementById('fac-live-panel').classList.add('hidden');
      document.getElementById('fac-live-empty')?.classList.remove('hidden');
      document.getElementById('btn-fac-sess-settings')?.classList.add('hidden');
    }
  }
}

async function closeActiveSession(skipAutoEmail = false, autoClosed = false) {
  const mode = CURRENT_USER?.role === 'cr' ? 'cr' : 'fac';
  const s = mode === 'cr' ? CR_STATE.liveSession : FAC_STATE.liveSession;
  if (!s) return;
  await finishCloseForContext({ mode, session: s }, skipAutoEmail, autoClosed);
  if (!autoClosed) toast('Session closed.');
}

// ================= ADMIN PORTAL (LAZY TABS) =================
async function switchAdminTab(tab) {
  CURRENT_ADMIN_TAB = tab;
  ['dashboard', 'users', 'student_profile', 'academics', 'sessions', 'export', 'devices', 'branding', 'geofence', 'mailers', 'performance'].forEach(t => document.getElementById(`adm-tab-${t}`).classList.toggle('active', t === tab));
  document.querySelectorAll('[data-adm-tab]').forEach(b => b.classList.toggle('active', b.dataset.admTab === tab));
  document.getElementById('adm-sidebar').classList.remove('open');
  const titles = {
    dashboard: 'Dashboard <span>Overview</span>', users: 'Users, CRs <span>& Bulk CSV</span>', student_profile: 'Student <span>360° Profile</span>',
    academics: 'Classes <span>& Timetable Matrix</span>', sessions: 'Live Sessions <span>& Proxy</span>',
    export: 'Export <span>Attendance Reports</span>', devices: 'Alerts, Devices <span>& Audit Logs</span>', branding: 'Branding <span>& Privacy</span>', geofence: 'GPS <span>& Geofence</span>', mailers: 'Mailers <span>(SMTP & OTP)</span>', performance: 'Timers <span>& Performance</span>'
  };
  document.getElementById('adm-page-title').innerHTML = titles[tab] || tab;
  if (tab === 'dashboard' && !LOADED_TABS.admDashboard) await loadAdminDashboard(false);
  else if (tab === 'users' && !LOADED_TABS.admUsers) await loadAdminUsers(false);
  else if (tab === 'student_profile') await initAdminStudentProfileTab();
  else if (tab === 'academics' && !LOADED_TABS.admAcademics) await loadAdminAcademics(false);
  else if (tab === 'sessions' && !LOADED_TABS.admSessions) await loadAdminSessions(false);
  else if (tab === 'export' && !LOADED_TABS.admExport) await loadAdminExportSetup(false);
  else if (tab === 'devices' && !LOADED_TABS.admDevices) await loadAdminDevicesLogs(false);
  else if (tab === 'branding') { populateAdminBrandingForm(); }
  else if (tab === 'geofence') { populateAdminGeofenceForm(); loadClassGeoList(); }
  else if (tab === 'mailers') { populateAdminMailersForm(); loadFacultyMailTimerList(); }
  else if (tab === 'performance') { populateAdminPerformanceForm(); }
}

async function refreshCurrentAdminTab() {
  if (CURRENT_ADMIN_TAB === 'dashboard') await loadAdminDashboard(true);
  else if (CURRENT_ADMIN_TAB === 'users') await loadAdminUsers(true);
  else if (CURRENT_ADMIN_TAB === 'student_profile' && ADM_SP.student) await loadAdminStudentProfile(ADM_SP.student.id);
  else if (CURRENT_ADMIN_TAB === 'academics') await loadAdminAcademics(true);
  else if (CURRENT_ADMIN_TAB === 'sessions') await loadAdminSessions(true);
  else if (CURRENT_ADMIN_TAB === 'export') await loadAdminExportSetup(true);
  else if (CURRENT_ADMIN_TAB === 'devices') await loadAdminDevicesLogs(true);
  else if (CURRENT_ADMIN_TAB === 'geofence') await loadClassGeoList();
  toast('Tab refreshed!');
}

async function loadAdminDashboard(force = false) {
  if (LOADED_TABS.admDashboard && !force) return;
  document.getElementById('adm-class-bar-chart').innerHTML = '<div class="shimmer" style="width:100%;height:140px;"></div>';
  document.getElementById('adm-donut-arc').setAttribute('stroke-dashoffset', '251.2');
  const res = await api('admin_dashboard_summary');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admDashboard = true;
  ADM_STATE.breakdown = res.class_breakdown || [];
  const k = res.kpis || {};
  document.getElementById('adm-kpi-stu').textContent = k.total_students ?? 0;
  document.getElementById('adm-kpi-fac').textContent = k.total_faculty ?? 0;
  document.getElementById('adm-kpi-cls').textContent = k.total_classes ?? 0;
  document.getElementById('adm-kpi-live').textContent = k.live_sessions ?? 0;
  document.getElementById('adm-live-badge').textContent = k.live_sessions ?? 0;
  document.getElementById('adm-leg-p').textContent = k.total_p ?? 0;
  document.getElementById('adm-leg-od').textContent = k.total_od ?? 0;
  document.getElementById('adm-leg-dev').textContent = k.pending_devices ?? 0;

  // 1. Stagger KPI cards 1-by-1
  const kpiCards = document.querySelectorAll('#adm-kpi-grid .stat-card');
  kpiCards.forEach((card, i) => {
    card.classList.add('stagger-in');
    card.classList.remove('visible');
    setTimeout(() => card.classList.add('visible'), 80 * i);
  });

  // 2. Render bars at 0% then animate upward 1-by-1
  const barBox = document.getElementById('adm-class-bar-chart');
  if (ADM_STATE.breakdown.length) {
    barBox.innerHTML = ADM_STATE.breakdown.map((b, idx) => `
      <div class="bar-wrap">
        <div class="bar ${b.present_pct >= 75 ? 'green' : 'amber'}" id="adm-bar-${idx}" style="height:4px" title="${escapeHtmlSafe(b.class_name)} (${escapeHtmlSafe(b.class_code)}): ${b.present_pct}%"></div>
        <span class="bar-label" title="${escapeHtmlSafe(b.class_name)} (${escapeHtmlSafe(b.class_code)})">${escapeHtmlSafe(b.class_name)}</span>
      </div>
    `).join('');
    ADM_STATE.breakdown.forEach((b, idx) => {
      setTimeout(() => {
        const el = document.getElementById(`adm-bar-${idx}`);
        if (el) el.style.height = `${Math.max(8, b.present_pct)}%`;
      }, 280 + idx * 120);
    });
  } else {
    barBox.innerHTML = '<p style="color:var(--text-mute);font-size:0.8rem;">No class data yet.</p>';
  }

  // 3. Sweep Donut ring after bars
  const avgPct = ADM_STATE.breakdown.length
    ? Math.round(ADM_STATE.breakdown.reduce((a, b) => a + Number(b.present_pct || 0), 0) / ADM_STATE.breakdown.length)
    : 0;
  document.getElementById('adm-donut-pct').textContent = `${avgPct}%`;
  setTimeout(() => {
    document.getElementById('adm-donut-arc').setAttribute('stroke-dashoffset', String(251.2 - (251.2 * avgPct) / 100));
  }, 450);

  // 4. Reveal Breakdown table
  document.getElementById('adm-breakdown-tbody').innerHTML = ADM_STATE.breakdown.length ? ADM_STATE.breakdown.map(b => `
    <tr>
      <td><strong>${b.class_name}</strong> <span class="mono" style="color:var(--accent);">(${b.class_code})</span></td>
      <td>${b.total_students}</td><td>${b.lectures_held}</td>
      <td><strong style="color:var(--green);">${b.present_pct}%</strong></td>
      <td><strong style="color:var(--amber);">${b.od_pct}%</strong></td>
      <td><strong style="color:var(--red);">${b.absent_pct}%</strong></td>
      <td><span class="pill ${b.defaulters_count > 0 ? 'red' : 'green'}">${b.defaulters_count}</span></td>
    </tr>
  `).join('') : '<tr><td colspan="7" style="text-align:center;">No classes created yet.</td></tr>';
}

async function loadAdminUsers(force = false) {
  if (LOADED_TABS.admUsers && !force) return;
  document.getElementById('adm-users-tbody').innerHTML = tableLoadingRow(6, 'Loading users...');
  const res = await api('admin_tab_users');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admUsers = true;
  ADM_STATE.users = res.users || []; ADM_STATE.classes = res.classes || [];
  const opts = '<option value="">-- No Class --</option>' + ADM_STATE.classes.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
  document.getElementById('new-u-class').innerHTML = opts;
  document.getElementById('eu-class').innerHTML = opts;
  renderAdminUsersTable();
}


// ================= ADMIN STUDENT 360 PROFILE =================
async function initAdminStudentProfileTab() {
  if (!LOADED_TABS.admUsers) await loadAdminUsers(false);
  const clsSel = document.getElementById('sp-class-filter');
  if (clsSel) {
    const prev = clsSel.value;
    clsSel.innerHTML = '<option value="">All Classes</option>' + (ADM_STATE.classes || []).map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
    if (prev) clsSel.value = prev;
  }
  renderStudentProfilePicker();
}

function renderStudentProfilePicker() {
  const clsId = document.getElementById('sp-class-filter')?.value || '';
  const q = (document.getElementById('sp-search-input')?.value || '').trim().toLowerCase();
  const sel = document.getElementById('sp-student-select');
  if (!sel) return;
  const students = (ADM_STATE.users || [])
    .filter(u => (u.role === 'student' || u.role === 'cr') && (!clsId || u.class_id === clsId) && (!q || (u.full_name || '').toLowerCase().includes(q) || (u.roll_no || '').toLowerCase().includes(q) || (u.enrollment_no || '').toLowerCase().includes(q)))
    .sort((a, b) => String(a.roll_no || a.enrollment_no || '').localeCompare(String(b.roll_no || b.enrollment_no || ''), undefined, { numeric: true }));

  const curVal = ADM_SP.student?.id || sel.value;
  sel.innerHTML = '<option value="">-- Select Student (' + students.length + ') --</option>' + students.map(s =>
    `<option value="${s.id}">${s.roll_no ? 'Roll ' + s.roll_no + ' · ' : ''}${s.full_name} (${s.classes?.code || '-'})</option>`
  ).join('');
  if (curVal && students.some(s => s.id === curVal)) sel.value = curVal;
}

async function openAdminStudentProfileById(studentId) {
  await switchAdminTab('student_profile');
  const sel = document.getElementById('sp-student-select');
  if (sel) sel.value = studentId;
  await loadAdminStudentProfile(studentId);
}

async function loadAdminStudentProfile(studentId) {
  if (!studentId) {
    ADM_SP.student = null;
    document.getElementById('sp-empty-state')?.classList.remove('hidden');
    document.getElementById('print-stu-profile-area')?.classList.add('hidden');
    document.getElementById('sp-export-btns')?.classList.add('hidden');
    return;
  }
  const res = await api('admin_student_profile', { student_id: studentId });
  if (!res.ok) return toast(res.error, true);

  ADM_SP.student = res.student;
  ADM_SP.semesters = res.semesters || [];
  ADM_SP.sessions = res.sessions || [];
  ADM_SP.assignments = res.assignments || [];
  ADM_SP.todayDate = res.today_date || new Date().toISOString().slice(0, 10);

  document.getElementById('sp-empty-state')?.classList.add('hidden');
  document.getElementById('print-stu-profile-area')?.classList.remove('hidden');
  document.getElementById('sp-export-btns')?.classList.remove('hidden');

  const st = ADM_SP.student;
  document.getElementById('sp-name').textContent = st.full_name;
  const rolePill = document.getElementById('sp-role-pill');
  rolePill.textContent = (st.role || 'student').toUpperCase();
  rolePill.className = st.role === 'cr' ? 'pill amber' : 'pill green';
  const devPill = document.getElementById('sp-dev-pill');
  devPill.textContent = st.device_fp ? 'Device Bound' : 'Device Unbound';
  devPill.className = st.device_fp ? 'pill green' : 'pill amber';

  const metaParts = [
    st.classes?.name ? `Class: ${st.classes.name} (${st.classes.code})` : 'No Class',
    st.roll_no ? `Roll: ${st.roll_no}` : '',
    st.enrollment_no ? `Enroll: ${st.enrollment_no}` : '',
    st.email || '',
    st.contact_no || ''
  ].filter(Boolean);
  document.getElementById('sp-meta-line').textContent = metaParts.join(' · ');

  // Populate Semester filter
  const semSel = document.getElementById('sp-sem-filter');
  if (ADM_SP.semesters.length) {
    semSel.innerHTML = ADM_SP.semesters.map(s => `<option value="${s.id}">${s.sem_name}${s.is_active ? ' (Active)' : ''}</option>`).join('') + '<option value="ALL">All Time</option>';
    const active = ADM_SP.semesters.find(s => s.is_active);
    semSel.value = active ? active.id : 'ALL';
  } else {
    semSel.innerHTML = '<option value="ALL">All Time</option>';
  }

  document.getElementById('sp-date-from').value = '';
  document.getElementById('sp-date-to').value = '';
  switchStudentProfileSubTab('subject');
  renderAdminStudentProfileData();
}

function getFilteredStudentSessions() {
  const semId = document.getElementById('sp-sem-filter')?.value || 'ALL';
  if (semId === 'ALL') return ADM_SP.sessions || [];
  const sem = (ADM_SP.semesters || []).find(s => s.id === semId);
  if (!sem) return ADM_SP.sessions || [];
  return (ADM_SP.sessions || []).filter(x => {
    if (sem.start_date && x.session_date < sem.start_date) return false;
    if (sem.end_date && x.session_date > sem.end_date) return false;
    return true;
  });
}

function renderAdminStudentProfileData() {
  const sessions = getFilteredStudentSessions();
  const total = sessions.length;
  const pres = sessions.filter(s => s.status === 'P' || s.status === 'OD').length;
  const abs = total - pres;
  const pct = total > 0 ? Math.round((pres / total) * 1000) / 10 : 0;

  document.getElementById('sp-kpi-pct').textContent = `${pct}%`;
  const pctCard = document.getElementById('sp-kpi-pct-card');
  if (pctCard) pctCard.className = `stat-card ${total === 0 ? '' : (pct >= 75 ? 'green' : 'red')}`;
  document.getElementById('sp-kpi-pres').textContent = String(pres);
  document.getElementById('sp-kpi-abs').textContent = String(abs);

  const asgns = ADM_SP.assignments || [];
  const asgnDone = asgns.filter(a => a.submitted).length;
  document.getElementById('sp-kpi-asgn').textContent = `${asgnDone} / ${asgns.length}`;

  // 1. Subject-Wise Attendance Table
  const bySub = new Map();
  for (const s of sessions) {
    if (!bySub.has(s.subject_id)) {
      bySub.set(s.subject_id, { name: s.subject_name, code: s.subject_code, p: 0, od: 0, a: 0, total: 0 });
    }
    const row = bySub.get(s.subject_id);
    row.total++;
    if (s.status === 'P') row.p++;
    else if (s.status === 'OD') row.od++;
    else row.a++;
  }
  const subRows = [...bySub.values()].sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('sp-subj-tbody').innerHTML = subRows.length ? subRows.map(r => {
    const spct = r.total ? Math.round(((r.p + r.od) / r.total) * 1000) / 10 : 0;
    return `
      <tr>
        <td><strong>${escapeHtmlSafe(r.name)}</strong> <span class="mono" style="color:var(--accent);">${r.code ? '(' + escapeHtmlSafe(r.code) + ')' : ''}</span></td>
        <td style="color:var(--green);font-weight:700;">${r.p}</td>
        <td style="color:var(--amber);font-weight:700;">${r.od}</td>
        <td style="color:var(--red);font-weight:700;">${r.a}</td>
        <td>${r.total}</td>
        <td><strong>${spct}%</strong></td>
        <td><span class="pill ${spct >= 75 ? 'green' : 'red'}">${spct >= 75 ? 'Eligible' : 'Defaulter'}</span></td>
      </tr>`;
  }).join('') : '<tr><td colspan="7" style="text-align:center;">No attendance records in this period.</td></tr>';

  // Populate Date-Wise Subject Filter
  const dsSel = document.getElementById('sp-date-subj-filter');
  if (dsSel) {
    dsSel.innerHTML = '<option value="">All Subjects</option>' + [...bySub.entries()].map(([id, r]) => `<option value="${id}">${escapeHtmlSafe(r.name)}</option>`).join('');
  }
  renderStudentDateWiseTable();

  // 3. All Assignments Table
  const today = ADM_SP.todayDate || new Date().toISOString().slice(0, 10);
  document.getElementById('sp-asgn-tbody').innerHTML = asgns.length ? asgns.map(a => {
    const isOverdue = !a.submitted && a.due_date && a.due_date < today;
    const pill = a.submitted
      ? '<span class="pill green">Submitted</span>'
      : (isOverdue ? '<span class="pill red">Overdue</span>' : '<span class="pill amber">Pending</span>');
    return `
      <tr>
        <td><span class="pill blue">${escapeHtmlSafe(a.subject_name)}</span></td>
        <td><strong>${escapeHtmlSafe(a.title)}</strong></td>
        <td class="mono">${a.due_date || '-'}</td>
        <td>${pill}</td>
      </tr>`;
  }).join('') : '<tr><td colspan="4" style="text-align:center;">No assignments issued for this class yet.</td></tr>';
}

function renderStudentDateWiseTable() {
  const subjId = document.getElementById('sp-date-subj-filter')?.value || '';
  const fromD = document.getElementById('sp-date-from')?.value || '';
  const toD = document.getElementById('sp-date-to')?.value || '';
  const list = getFilteredStudentSessions().filter(s => {
    if (subjId && s.subject_id !== subjId) return false;
    if (fromD && s.session_date < fromD) return false;
    if (toD && s.session_date > toD) return false;
    return true;
  });
  document.getElementById('sp-date-tbody').innerHTML = list.length ? list.map(s => `
    <tr>
      <td class="mono">${s.session_date}</td>
      <td class="mono" style="color:var(--accent);">${escapeHtmlSafe(s.session_code)}</td>
      <td><strong>${escapeHtmlSafe(s.subject_name)}</strong></td>
      <td><span class="pill ${s.status === 'P' ? 'green' : (s.status === 'OD' ? 'amber' : 'red')}">${s.status}</span></td>
      <td>${escapeHtmlSafe(s.marked_via || '-')}</td>
    </tr>
  `).join('') : '<tr><td colspan="5" style="text-align:center;">No lectures match these filters.</td></tr>';
}

function switchStudentProfileSubTab(sub) {
  ADM_SP.activeSub = sub;
  ['subject', 'date', 'assignments'].forEach(t => {
    document.getElementById(`sp-sub-${t}`)?.classList.toggle('hidden', t !== sub);
  });
  document.querySelectorAll('[data-sp-sub]').forEach(b => {
    const active = b.dataset.spSub === sub;
    b.className = active ? 'btn btn-primary' : 'btn btn-ghost';
  });
}

function downloadStudentProfileCsv() {
  if (!ADM_SP.student) return;
  const st = ADM_SP.student;
  const sessions = getFilteredStudentSessions();
  const rows = [
    ['Student', st.full_name, 'Roll No', st.roll_no || '-', 'Enrollment', st.enrollment_no || '-', 'Class', st.classes?.name || '-'],
    [],
    ['DATE-WISE ATTENDANCE'],
    ['Date', 'Session ID', 'Subject', 'Status', 'Method'],
    ...sessions.map(s => [s.session_date, s.session_code, s.subject_name, s.status, s.marked_via || '-']),
    [],
    ['ASSIGNMENTS'],
    ['Subject', 'Title', 'Due Date', 'Status'],
    ...(ADM_SP.assignments || []).map(a => [a.subject_name, a.title, a.due_date || '-', a.submitted ? 'Submitted' : 'Pending'])
  ];
  const safeName = (st.roll_no || st.full_name || 'student').replace(/[^a-z0-9]/gi, '_');
  downloadCsvFile(`student_profile_${safeName}.csv`, rows);
}

function renderAdminUsersTable() {
  const q = (document.getElementById('adm-user-search')?.value || '').trim().toLowerCase();
  const rf = document.getElementById('adm-user-role-filter')?.value || 'ALL';
  const roleOrder = { admin: 1, faculty: 2, cr: 3, student: 4 };
  const rows = (ADM_STATE.users || []).filter(u => (rf === 'ALL' || u.role === rf) && (!q || (u.full_name || '').toLowerCase().includes(q) || (u.enrollment_no || '').toLowerCase().includes(q) || (u.roll_no || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q) || (u.faculty_code || '').toLowerCase().includes(q) || (u.contact_no || '').toLowerCase().includes(q) || (u.device_fp || '').toLowerCase().includes(q)));
  rows.sort((a, b) => {
    const ra = roleOrder[a.role] || 9, rb = roleOrder[b.role] || 9;
    if (ra !== rb) return ra - rb;
    const ca = String(a.classes?.code || a.classes?.name || '').localeCompare(String(b.classes?.code || b.classes?.name || ''), undefined, { numeric: true });
    if (ca !== 0) return ca;
    const rollA = String(a.roll_no || a.faculty_code || a.enrollment_no || '');
    const rollB = String(b.roll_no || b.faculty_code || b.enrollment_no || '');
    const rCmp = rollA.localeCompare(rollB, undefined, { numeric: true });
    if (rCmp !== 0) return rCmp;
    return String(a.full_name || '').localeCompare(String(b.full_name || ''));
  });
  document.getElementById('adm-users-tbody').innerHTML = rows.length ? rows.map(u => {
    const pCls = u.role === 'cr' ? 'amber' : u.role === 'faculty' ? 'blue' : u.role === 'admin' ? 'purple' : 'green';
    const ids = [u.faculty_code ? `ID: <b style="color:var(--accent);">${u.faculty_code}</b>` : '', u.enrollment_no ? `Enroll: <b>${u.enrollment_no}</b>` : '', u.roll_no ? `Roll: <b>${u.roll_no}</b>` : '', u.email || '', u.contact_no ? `📞 ${u.contact_no}` : ''].filter(Boolean).join(' · ');
    const devHtml = (u.role === 'student' || u.role === 'cr')
      ? (u.device_fp
          ? `<span class="pill green">Device Bound</span><div class="mono" style="font-size:0.68rem;color:var(--text-mute);margin-top:3px;">${u.device_fp}</div>`
          : `<span class="pill amber">Device Unbound</span>`)
      : '<span style="color:var(--text-mute);font-size:0.74rem;">N/A</span>';
    return `
      <tr>
        <td><span class="pill ${pCls}">${u.role.toUpperCase()}</span></td>
        <td><strong>${u.full_name}</strong></td>
        <td>${ids || '-'}</td>
        <td>${u.classes?.name || '-'}</td>
        <td>${devHtml}</td>
        <td style="white-space:nowrap;">
          ${(u.role === 'student' || u.role === 'cr') ? `<button type="button" onclick="openAdminStudentProfileById('${u.id}')" class="btn btn-primary" style="padding:5px 10px;margin-right:4px;">View</button>` : ''}
          <button type="button" onclick="openEditUserById('${u.id}')" class="btn btn-ghost" style="padding:5px 10px;">Edit</button>
          ${!u.is_super_admin ? `<button type="button" onclick="deleteAdminEntity('users','${u.id}')" class="btn btn-danger" style="padding:5px 10px;">Delete</button>` : ''}
        </td>
      </tr>
    `;
  }).join('') : '<tr><td colspan="6" style="text-align:center;">No users found.</td></tr>';
}

function toggleNewUserRoleFields() {
  const isFac = document.getElementById('new-u-role').value === 'faculty';
  document.getElementById('new-u-fac-code').classList.toggle('hidden', !isFac);
  document.getElementById('new-u-enroll').classList.toggle('hidden', isFac);
  document.getElementById('new-u-roll').classList.toggle('hidden', isFac);
  document.getElementById('new-u-class').classList.toggle('hidden', isFac);
}

async function createAdminUser() {
  const full_name = document.getElementById('new-u-name').value.trim();
  if (!full_name) return toast('Enter full name.', true);
  const role = document.getElementById('new-u-role').value;
  const res = await api('admin_create_user', {
    role, full_name,
    faculty_code: role === 'faculty' ? (document.getElementById('new-u-fac-code').value.trim() || null) : null,
    enrollment_no: document.getElementById('new-u-enroll').value.trim() || null,
    roll_no: document.getElementById('new-u-roll').value.trim() || null,
    email: document.getElementById('new-u-email').value.trim() || null,
    contact_no: document.getElementById('new-u-contact').value.trim() || null,
    class_id: role === 'faculty' ? null : (document.getElementById('new-u-class').value || null)
  });
  if (!res.ok) return toast(res.error, true);
  ['new-u-name', 'new-u-fac-code', 'new-u-enroll', 'new-u-roll', 'new-u-email', 'new-u-contact'].forEach(id => { document.getElementById(id).value = ''; });
  toast('User added!'); LOADED_TABS.admDashboard = false; await loadAdminUsers(true);
}

function toggleFacultyPermsBox() {
  const role = document.getElementById('eu-role').value;
  document.getElementById('eu-fac-perms-box').classList.toggle('hidden', role !== 'faculty');
  document.getElementById('eu-fac-code-wrap').classList.toggle('hidden', role !== 'faculty');
  document.getElementById('eu-adm-perms-box').classList.toggle('hidden', role !== 'admin');
}

function openEditUserById(id) {
  const u = (ADM_STATE.users || []).find(x => x.id === id);
  if (!u) return;
  document.getElementById('eu-id').value = u.id; document.getElementById('eu-role').value = u.role;
  document.getElementById('eu-name').value = u.full_name || ''; document.getElementById('eu-enroll').value = u.enrollment_no || '';
  document.getElementById('eu-roll').value = u.roll_no || ''; document.getElementById('eu-email').value = u.email || '';
  document.getElementById('eu-contact').value = u.contact_no || ''; document.getElementById('eu-fac-code').value = u.faculty_code || '';
  document.getElementById('eu-class').value = u.class_id || ''; document.getElementById('eu-pass').value = '';
  document.getElementById('eu-active').checked = u.is_active !== false; document.getElementById('eu-reset-dev').checked = false;

  const fp = u.faculty_permissions || {};
  document.getElementById('fp-regular').checked = fp.can_start_regular !== false;
  document.getElementById('fp-extra').checked = fp.can_start_extra !== false;
  document.getElementById('fp-od').checked = fp.can_mark_od !== false;
  document.getElementById('fp-edit').checked = fp.can_edit_attendance !== false;
  document.getElementById('fp-gps').checked = fp.can_toggle_gps !== false;
  document.getElementById('fp-export').checked = fp.can_export_reports !== false;
  document.getElementById('fp-mail-toggle').checked = fp.can_toggle_mail_timer !== false;
  document.getElementById('fp-mail-timer-on').checked = fp.mail_timer_enabled !== false;
  document.getElementById('fp-mail-delay').value = (fp.custom_mail_delay !== undefined && fp.custom_mail_delay !== null) ? fp.custom_mail_delay : '';
  const ap = u.admin_permissions || {};
  document.getElementById('eap-users').checked = ap.manage_users !== false;
  document.getElementById('eap-acad').checked = ap.manage_academics !== false;
  document.getElementById('eap-tt').checked = ap.manage_timetable !== false;
  document.getElementById('eap-proxy').checked = ap.assign_proxy !== false;
  document.getElementById('eap-dev').checked = ap.approve_devices !== false;
  document.getElementById('eap-geo').checked = ap.manage_geofence === true;
  document.getElementById('eap-set').checked = ap.manage_settings === true;
  document.getElementById('eap-rep').checked = ap.view_reports !== false;
  document.getElementById('eap-adm').checked = ap.manage_admins === true;
  toggleFacultyPermsBox();
  openModal('modal-edit-user');
}

async function saveEditedUser() {
  const role = document.getElementById('eu-role').value;
  const faculty_permissions = role === 'faculty' ? {
    can_start_regular: document.getElementById('fp-regular').checked,
    can_start_extra: document.getElementById('fp-extra').checked,
    can_mark_od: document.getElementById('fp-od').checked,
    can_edit_attendance: document.getElementById('fp-edit').checked,
    can_toggle_gps: document.getElementById('fp-gps').checked,
    can_export_reports: document.getElementById('fp-export').checked,
    can_toggle_mail_timer: document.getElementById('fp-mail-toggle').checked,
    mail_timer_enabled: document.getElementById('fp-mail-timer-on').checked,
    custom_mail_delay: document.getElementById('fp-mail-delay').value !== '' ? Number(document.getElementById('fp-mail-delay').value) : null
  } : undefined;

  const res = await api('admin_update_user', {
    user_id: document.getElementById('eu-id').value, role,
    full_name: document.getElementById('eu-name').value, enrollment_no: document.getElementById('eu-enroll').value,
    roll_no: document.getElementById('eu-roll').value, email: document.getElementById('eu-email').value,
    contact_no: document.getElementById('eu-contact').value, faculty_code: role === 'faculty' ? document.getElementById('eu-fac-code').value : undefined,
    class_id: document.getElementById('eu-class').value || null, new_password: document.getElementById('eu-pass').value,
    is_active: document.getElementById('eu-active').checked, reset_device: document.getElementById('eu-reset-dev').checked,
    faculty_permissions,
    admin_permissions: role === 'admin' ? {
      manage_users: document.getElementById('eap-users').checked,
      manage_academics: document.getElementById('eap-acad').checked,
      manage_timetable: document.getElementById('eap-tt').checked,
      assign_proxy: document.getElementById('eap-proxy').checked,
      approve_devices: document.getElementById('eap-dev').checked,
      manage_geofence: document.getElementById('eap-geo').checked,
      manage_settings: document.getElementById('eap-set').checked,
      view_reports: document.getElementById('eap-rep').checked,
      manage_admins: document.getElementById('eap-adm').checked
    } : undefined
  });
  if (!res.ok) return toast(res.error, true);
  closeModal('modal-edit-user'); toast('User updated!'); LOADED_TABS.admDashboard = false; await loadAdminUsers(true);
}

function openSubAdminModal() { ['sa-name', 'sa-email', 'sa-pass'].forEach(id => { document.getElementById(id).value = ''; }); openModal('modal-subadmin'); }

async function saveNewSubAdmin() {
  const r = await api('admin_save_subadmin_perms', {
    full_name: document.getElementById('sa-name').value, email: document.getElementById('sa-email').value,
    password: document.getElementById('sa-pass').value,
    admin_permissions: {
      manage_users: document.getElementById('sap-users').checked,
      manage_academics: document.getElementById('sap-acad').checked,
      manage_timetable: document.getElementById('sap-tt').checked,
      assign_proxy: document.getElementById('sap-proxy').checked,
      approve_devices: document.getElementById('sap-dev').checked,
      manage_geofence: document.getElementById('sap-geo').checked,
      manage_settings: document.getElementById('sap-set').checked,
      view_reports: document.getElementById('sap-rep').checked,
      manage_admins: document.getElementById('sap-adm').checked
    }
  });
  if (!r.ok) return toast(r.error, true);
  closeModal('modal-subadmin'); toast('Sub-Admin created!'); await loadAdminUsers(true);
}

// Bulk CSV Helpers
function loadCsvIntoTextarea(e, targetId) {
  const f = e.target.files?.[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = ev => { document.getElementById(targetId).value = ev.target.result; };
  reader.readAsText(f);
}
function parseCsvRow(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}
function parseCsvLines(text) {
  return String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(l => {
    if (!l) return false;
    const first = parseCsvRow(l)[0]?.toLowerCase() || '';
    return first !== 'role' && first !== 'class_code';
  });
}
function downloadCsvFile(filename, rows) {
  const csv = rows.map(r => r.map(v => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
  a.download = filename; a.click();
}
function downloadSampleUsersCsv() {
  downloadCsvFile('sample_users_v8.csv', [
    ['role', 'enrollment_no', 'roll_no', 'full_name', 'email', 'class_code', 'password', 'contact_no', 'faculty_code'],
    ['student', '240303105001', '1', 'Aarav Mehta', 'aarav@college.edu', 'CLS-001', 'Pass@123', '9876543210', ''],
    ['cr', '240303105002', '2', 'Priya Nair', 'priya@college.edu', 'CLS-001', 'Pass@123', '9876543211', ''],
    ['faculty', '', '', 'Dr. Sharma', '', '', 'Pass@123', '9876543212', 'FAC-101']
  ]);
}
function downloadSampleTtCsv() {
  downloadCsvFile('sample_timetable_v8.csv', [
    ['class_code', 'subject_code', 'faculty_email', 'day_of_week', 'start_time', 'end_time'],
    ['CLS-001', 'SUB-001', 'sharma@college.edu', 'Monday', '09:00', '10:00'],
    ['CLS-001+CLS-002', 'SUB-002', 'sharma@college.edu', 'Tuesday', '10:00', '11:00']
  ]);
}
async function submitBulkUsers() {
  const lines = parseCsvLines(document.getElementById('bulk-users-csv').value);
  const rows = lines.map(line => {
    const [role, enrollment_no, roll_no, full_name, email, class_code, password, contact_no, faculty_code] = parseCsvRow(line);
    return { role, enrollment_no, roll_no, full_name, email, class_code, password, contact_no, faculty_code };
  });
  if (!rows.length) return toast('No valid CSV rows found.', true);
  const BATCH_SIZE = 15;
  let totalImported = 0;
  const allErrors = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const chunk = rows.slice(i, i + BATCH_SIZE);
    if (rows.length > BATCH_SIZE) {
      toast(`Importing users ${Math.min(i + chunk.length, rows.length)} / ${rows.length}...`);
    }
    const res = await api('admin_bulk_import_users', { rows: chunk });
    if (!res.ok) return toast(res.error || 'Import failed on batch.', true);
    totalImported += Number(res.imported || 0);
    if (Array.isArray(res.errors) && res.errors.length) allErrors.push(...res.errors);
  }
  closeModal('modal-bulk-users');
  toast(`Imported ${totalImported} users!` + (allErrors.length ? ` (${allErrors.length} skipped)` : ''));
  LOADED_TABS.admDashboard = false; await loadAdminUsers(true);
}
async function submitBulkTimetable() {
  const lines = parseCsvLines(document.getElementById('bulk-tt-csv').value);
  const rows = lines.map(line => {
    const [class_code, subject_code, faculty_email, day_of_week, start_time, end_time] = parseCsvRow(line);
    return { class_code, subject_code, faculty_email, day_of_week, start_time, end_time };
  });
  const res = await api('admin_bulk_import_timetable', { rows });
  if (!res.ok) return toast(res.error, true);
  closeModal('modal-bulk-tt');
  const autoNote = (res.created_classes || res.created_subjects) ? ` (Auto-created ${res.created_classes || 0} classes, ${res.created_subjects || 0} subjects)` : '';
  toast(`Imported ${res.imported} slots!${autoNote}` + (res.errors?.length ? ` (${res.errors.length} skipped)` : ''));
  await loadAdminAcademics(true);
}

// Admin Tab 3: Academics & Timetable Matrix
async function loadAdminAcademics(force = false) {
  if (LOADED_TABS.admAcademics && !force) return;
  document.getElementById('tt-matrix-body').innerHTML = tableLoadingRow(7, 'Loading timetable matrix...');
  const res = await api('admin_tab_academics');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admAcademics = true;
  ADM_STATE.classes = res.classes || []; ADM_STATE.subjects = res.subjects || [];
  ADM_STATE.slots = res.slots || []; ADM_STATE.faculty = res.faculty || []; ADM_STATE.semesters = res.semesters || []; ADM_STATE.allocations = res.allocations || [];

  const cBadge = document.getElementById('adm-cls-count-badge'); if (cBadge) cBadge.textContent = ADM_STATE.classes.length;
  const sBadge = document.getElementById('adm-sub-count-badge'); if (sBadge) sBadge.textContent = ADM_STATE.subjects.length;
  document.getElementById('adm-classes-list').innerHTML = ADM_STATE.classes.map(c => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
      <div><span class="mono" style="color:var(--accent);margin-right:8px;">${c.code}</span><strong>${c.name}</strong></div>
      <button type="button" onclick="deleteAdminEntity('classes','${c.id}')" class="btn btn-danger" style="padding:4px 10px;">Delete</button>
    </div>
  `).join('');

  document.getElementById('adm-subjects-list').innerHTML = ADM_STATE.subjects.map(s => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
      <div><span class="mono" style="color:var(--green);margin-right:8px;">${s.code}</span><strong>${s.name}</strong></div>
      <button type="button" onclick="deleteAdminEntity('subjects','${s.id}')" class="btn btn-danger" style="padding:4px 10px;">Delete</button>
    </div>
  `).join('');

  const mSel = document.getElementById('matrix-class-select');
  const prev = mSel.value;
  mSel.innerHTML = ADM_STATE.classes.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
  if (prev && ADM_STATE.classes.some(c => c.id === prev)) mSel.value = prev;
  document.getElementById('tt-primary-class').innerHTML = ADM_STATE.classes.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
  document.getElementById('tt-subject').innerHTML = ADM_STATE.subjects.map(s => `<option value="${s.id}">${s.name} (${s.code})</option>`).join('');
  document.getElementById('tt-faculty').innerHTML = ADM_STATE.faculty.map(f => `<option value="${f.id}">${f.faculty_code ? '[' + f.faculty_code + '] ' : ''}${f.full_name}</option>`).join('');
  populateMatrixSemDropdown();
  renderTimetableMatrix();
}

async function createAdminClass() {
  const res = await api('admin_create_class', { name: document.getElementById('new-cls-name').value, code: document.getElementById('new-cls-code').value });
  if (!res.ok) return toast(res.error, true);
  document.getElementById('new-cls-name').value = ''; document.getElementById('new-cls-code').value = '';
  toast(`Class created (${res.row?.code || 'Auto'})!`); LOADED_TABS.admDashboard = false; await loadAdminAcademics(true);
}

async function createAdminSubject() {
  const res = await api('admin_create_subject', { name: document.getElementById('new-sub-name').value, code: document.getElementById('new-sub-code').value });
  if (!res.ok) return toast(res.error, true);
  document.getElementById('new-sub-name').value = ''; document.getElementById('new-sub-code').value = '';
  toast(`Subject created (${res.row?.code || 'Auto'})!`); await loadAdminAcademics(true);
}


function getClassSemAllocations(classId, semId) {
  return (ADM_STATE.allocations || []).filter(a =>
    a.class_id === classId && String(a.semester_id || '') === String(semId || '')
  );
}

function updateSetActiveSemBtn() {
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const semObj = (ADM_STATE.semesters || []).find(s => s.id === semId);
  const btn = document.getElementById('btn-set-sem-active');
  if (!btn) return;
  if (semObj && !semObj.is_active) {
    btn.classList.remove('hidden');
    btn.textContent = semObj.status === 'ARCHIVED' ? '✓ Restore as Active' : '✓ Set as Active';
  } else {
    btn.classList.add('hidden');
  }
}

function onMatrixSemChange() {
  updateSetActiveSemBtn();
  renderTimetableMatrix();
}

async function activateSelectedSemester() {
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const semObj = (ADM_STATE.semesters || []).find(s => s.id === semId);
  if (!semObj) return;
  if (!confirm(`Set "${semObj.sem_name}" as ACTIVE? This will make its timetable live for Faculty & CRs and archive the previous active semester.`)) return;
  const r = await api('admin_activate_semester', { semester_id: semId });
  if (!r.ok) return toast(r.error, true);
  toast(`"${semObj.sem_name}" is now ACTIVE!`);
  await loadAdminAcademics(true);
}

function openClassAllocModal() {
  const clsId = document.getElementById('matrix-class-select')?.value;
  if (!clsId) return toast('Create and select a class first.', true);
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const clsObj = (ADM_STATE.classes || []).find(c => c.id === clsId);
  const semObj = (ADM_STATE.semesters || []).find(s => s.id === semId);
  document.getElementById('ca-sub').textContent = `${clsObj ? clsObj.name + ' (' + clsObj.code + ')' : 'Class'} · ${semObj ? semObj.sem_name + ' [' + (semObj.status || (semObj.is_active ? 'ACTIVE' : 'ARCHIVED')) + ']' : 'Default Sem'}`;
  document.getElementById('ca-subject').innerHTML = (ADM_STATE.subjects || []).map(s => `<option value="${s.id}">${escapeHtmlSafe(s.name)} (${escapeHtmlSafe(s.code)})</option>`).join('');
  const facOpts = (ADM_STATE.faculty || []).map(f => `<option value="${f.id}">${f.faculty_code ? '[' + escapeHtmlSafe(f.faculty_code) + '] ' : ''}${escapeHtmlSafe(f.full_name)}</option>`).join('');
  document.getElementById('ca-faculty').innerHTML = facOpts;
  document.getElementById('ca-cofac').innerHTML = facOpts;
  document.getElementById('ca-cofac').selectedIndex = -1;
  renderClassAllocList();
  openModal('modal-class-alloc');
}

function renderClassAllocList() {
  const clsId = document.getElementById('matrix-class-select')?.value;
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const list = getClassSemAllocations(clsId, semId);
  const box = document.getElementById('ca-list');
  if (!box) return;
  box.innerHTML = list.length ? list.map(a => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
      <div>
        <div style="font-weight:700;font-size:0.82rem;">${escapeHtmlSafe(a.subject_name)} <span class="mono" style="color:var(--accent);">(${escapeHtmlSafe(a.subject_code)})</span></div>
        <div style="font-size:0.74rem;color:var(--text-dim);">Faculty: <strong>${escapeHtmlSafe(a.faculty_name)}</strong></div>
      </div>
      <button type="button" onclick="deleteClassAllocation('${a.id}')" class="btn btn-danger" style="padding:5px 10px;font-size:0.74rem;">Remove</button>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.8rem;">No subjects allotted to this class &amp; semester yet. Add above to filter your Timetable dropdowns.</p>';
}

async function saveClassAllocation() {
  const class_id = document.getElementById('matrix-class-select')?.value;
  const semester_id = document.getElementById('matrix-sem-select')?.value || null;
  const subject_id = document.getElementById('ca-subject').value;
  const faculty_id = document.getElementById('ca-faculty').value;
  const coFacs = [...document.getElementById('ca-cofac').selectedOptions].map(o => o.value).filter(Boolean);
  const faculty_ids = [...new Set([faculty_id, ...coFacs].filter(Boolean))];
  if (!class_id || !subject_id || !faculty_id) return toast('Select Subject and Faculty.', true);
  const r = await api('admin_save_allocation', { class_id, semester_id, subject_id, faculty_id, faculty_ids });
  if (!r.ok) return toast(r.error, true);
  toast('Subject & Faculty allotted!');
  await loadAdminAcademics(true);
  renderClassAllocList();
}

async function deleteClassAllocation(id) {
  const r = await api('admin_delete_entity', { table: 'class_subject_faculty', id });
  if (!r.ok) return toast(r.error, true);
  toast('Allocation removed.');
  await loadAdminAcademics(true);
  renderClassAllocList();
}

function populateTtSubjectsForClass(classId, semId, preserveSubId = '') {
  const allocs = getClassSemAllocations(classId, semId);
  const subSel = document.getElementById('tt-subject');
  const hint = document.getElementById('tt-alloc-hint');
  if (allocs.length > 0) {
    const allocSubIds = new Set(allocs.map(a => a.subject_id));
    const filtered = (ADM_STATE.subjects || []).filter(s => allocSubIds.has(s.id));
    subSel.innerHTML = filtered.map(s => `<option value="${s.id}">${escapeHtmlSafe(s.name)} (${escapeHtmlSafe(s.code)})</option>`).join('');
    if (hint) hint.textContent = `Showing ${filtered.length} allotted subject(s) for this class.`;
  } else {
    subSel.innerHTML = (ADM_STATE.subjects || []).map(s => `<option value="${s.id}">${escapeHtmlSafe(s.name)} (${escapeHtmlSafe(s.code)})</option>`).join('');
    if (hint) hint.textContent = 'No class allocations yet — showing all Master Subjects.';
  }
  if (preserveSubId && [...subSel.options].some(o => o.value === preserveSubId)) {
    subSel.value = preserveSubId;
  }
}

function onTtPrimaryClassChange() {
  const clsId = document.getElementById('tt-primary-class').value;
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  populateTtSubjectsForClass(clsId, semId, '');
  onTtSubjectChange();
}

function onTtSubjectChange() {
  const clsId = document.getElementById('tt-primary-class').value;
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const subId = document.getElementById('tt-subject').value;
  const match = getClassSemAllocations(clsId, semId).find(a => a.subject_id === subId);
  if (match) {
    document.getElementById('tt-faculty').value = match.faculty_id;
    const extraFacs = (match.faculty_ids || []).filter(id => id !== match.faculty_id);
    const cofacRows = document.getElementById('tt-cofac-rows');
    cofacRows.innerHTML = '';
    document.getElementById('tt-cofac-toggle').checked = extraFacs.length > 0;
    document.getElementById('tt-cofac-area').classList.toggle('hidden', extraFacs.length === 0);
    extraFacs.forEach(id => addTtCoFacRow(id));
  }
}

function getMaxMergeClasses() { return Math.max(2, Number(SETTINGS.max_merge_classes) || 5); }

function toggleTtMergeArea() {
  const on = document.getElementById('tt-merge-toggle').checked;
  document.getElementById('tt-merge-area').classList.toggle('hidden', !on);
  if (on && !document.getElementById('tt-merge-rows').children.length) addTtMergeRow();
  updateTtMergeLimitHint();
}

function updateTtMergeLimitHint() {
  const maxM = getMaxMergeClasses();
  const extraCount = document.getElementById('tt-merge-rows').children.length;
  const total = 1 + extraCount;
  document.getElementById('tt-merge-limit-hint').textContent = `Total classes in slot: ${total} / ${maxM} max (configurable in Performance & Timers)`;
  document.getElementById('btn-tt-add-merge').disabled = total >= maxM;
}

function addTtMergeRow(selectedId = '') {
  const maxM = getMaxMergeClasses();
  const container = document.getElementById('tt-merge-rows');
  if (1 + container.children.length >= maxM) return toast(`Max ${maxM} merged classes reached.`, true);
  const primaryCls = document.getElementById('tt-primary-class')?.value || '';
  const subId = document.getElementById('tt-subject')?.value || '';
  const allottedClassIds = new Set((ADM_STATE.allocations || []).filter(a => a.subject_id === subId).map(a => a.class_id));
  const sortedClasses = [...(ADM_STATE.classes || [])]
    .filter(c => c.id !== primaryCls || c.id === selectedId)
    .sort((a, b) => (allottedClassIds.has(b.id) ? 1 : 0) - (allottedClassIds.has(a.id) ? 1 : 0));
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:6px;align-items:center;';
  const opts = sortedClasses.map(c => `<option value="${c.id}" ${c.id === selectedId ? 'selected' : ''}>${escapeHtmlSafe(c.name)} (${escapeHtmlSafe(c.code)})${allottedClassIds.has(c.id) ? ' ★ Same Subject' : ''}</option>`).join('');
  row.innerHTML = `<select class="input-box tt-extra-cls-sel">${opts}</select><button type="button" onclick="this.parentElement.remove();updateTtMergeLimitHint();" class="btn btn-danger" style="padding:8px 10px;">✕</button>`;
  container.appendChild(row);
  updateTtMergeLimitHint();
}

function toggleTtCoFacArea() {
  const on = document.getElementById('tt-cofac-toggle').checked;
  document.getElementById('tt-cofac-area').classList.toggle('hidden', !on);
  if (on && !document.getElementById('tt-cofac-rows').children.length) addTtCoFacRow();
}

function addTtCoFacRow(selectedId = '') {
  const container = document.getElementById('tt-cofac-rows');
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;gap:6px;align-items:center;';
  const opts = ADM_STATE.faculty.map(f => `<option value="${f.id}" ${f.id === selectedId ? 'selected' : ''}>${f.faculty_code ? '[' + f.faculty_code + '] ' : ''}${f.full_name}</option>`).join('');
  row.innerHTML = `<select class="input-box tt-extra-fac-sel">${opts}</select><button type="button" onclick="this.parentElement.remove();" class="btn btn-danger" style="padding:8px 10px;">✕</button>`;
  container.appendChild(row);
}

function openTimetableModal(dayNum = 1, startStr = '09:00', endStr = '10:00', slotObj = null) {
  const curClass = document.getElementById('matrix-class-select')?.value || ADM_STATE.classes[0]?.id || '';
  document.getElementById('tt-edit-slot-id').value = slotObj ? slotObj.id : '';
  document.getElementById('tt-modal-title').textContent = slotObj ? `Edit Lecture Slot (v${Number(slotObj.version_no || 1) + 1})` : 'Assign Lecture Slot';
  document.getElementById('tt-save-btn').textContent = slotObj ? `Update Slot (v${Number(slotObj.version_no || 1) + 1})` : 'Save Lecture Slot';
  const targetCls = slotObj ? slotObj.class_id : curClass;
  const curSemId = document.getElementById('matrix-sem-select')?.value || '';
  document.getElementById('tt-primary-class').value = targetCls;
  document.getElementById('tt-day').value = String(slotObj ? slotObj.day_of_week : dayNum);
  document.getElementById('tt-start').value = slotObj ? slotObj.start_time : startStr;
  document.getElementById('tt-end').value = slotObj ? slotObj.end_time : endStr;
  populateTtSubjectsForClass(targetCls, curSemId, slotObj ? slotObj.subject_id : '');
  if (slotObj) {
    document.getElementById('tt-subject').value = slotObj.subject_id;
    document.getElementById('tt-faculty').value = slotObj.faculty_id;
  } else {
    onTtSubjectChange();
  }
  const mergeRows = document.getElementById('tt-merge-rows');
  mergeRows.innerHTML = '';
  const extraIds = slotObj ? (slotObj.class_ids || []).filter(id => id !== slotObj.class_id) : [];
  document.getElementById('tt-merge-toggle').checked = extraIds.length > 0;
  document.getElementById('tt-merge-area').classList.toggle('hidden', extraIds.length === 0);
  extraIds.forEach(id => addTtMergeRow(id));
  updateTtMergeLimitHint();
  const cofacRows = document.getElementById('tt-cofac-rows');
  cofacRows.innerHTML = '';
  const extraFacIds = slotObj ? (slotObj.faculty_ids || []).filter(id => id !== slotObj.faculty_id) : [];
  document.getElementById('tt-cofac-toggle').checked = extraFacIds.length > 0;
  document.getElementById('tt-cofac-area').classList.toggle('hidden', extraFacIds.length === 0);
  extraFacIds.forEach(id => addTtCoFacRow(id));
  openModal('modal-tt-slot');
}

async function saveTimetableSlot() {
  const primaryClassId = document.getElementById('tt-primary-class').value;
  if (!primaryClassId) return toast('Select a primary class.', true);
  let classIds = [primaryClassId];
  if (document.getElementById('tt-merge-toggle').checked) {
    const extras = [...document.querySelectorAll('.tt-extra-cls-sel')].map(s => s.value).filter(Boolean);
    classIds = [...new Set([primaryClassId, ...extras])];
  }
  const res = await api('admin_save_timetable_slot', {
    slot_id: document.getElementById('tt-edit-slot-id').value || null,
    class_id: primaryClassId, class_ids: classIds,
    semester_id: document.getElementById('matrix-sem-select')?.value || null,
    day_of_week: Number(document.getElementById('tt-day').value),
    start_time: document.getElementById('tt-start').value, end_time: document.getElementById('tt-end').value,
    subject_id: document.getElementById('tt-subject').value,
    faculty_id: document.getElementById('tt-faculty').value,
    faculty_ids: document.getElementById('tt-cofac-toggle').checked
      ? [...new Set([document.getElementById('tt-faculty').value, ...[...document.querySelectorAll('.tt-extra-fac-sel')].map(s => s.value).filter(Boolean)])]
      : [document.getElementById('tt-faculty').value]
  });
  if (!res.ok) return toast(res.error, true);
  closeModal('modal-tt-slot');
  toast(`Slot saved (v${res.version_no || 1})!`);
  await loadAdminAcademics(true);
}

function populateMatrixSemDropdown() {
  const clsId = document.getElementById('matrix-class-select')?.value;
  const sSel = document.getElementById('matrix-sem-select');
  if (!sSel) return;
  const prevSem = sSel.value;
  const sems = (ADM_STATE.semesters || []).filter(s => s.class_id === clsId);
  if (!sems.length) {
    sSel.innerHTML = '<option value="">Default Sem</option>';
    updateSetActiveSemBtn();
    return;
  }
  sSel.innerHTML = sems.map(s => {
    const st = s.status || (s.is_active ? 'ACTIVE' : 'ARCHIVED');
    const detail = st === 'ACTIVE' ? `ACTIVE · From ${s.start_date}` : (st === 'DRAFT' ? `DRAFT · Starts ${s.start_date}` : `ARCHIVED · ${s.start_date} to ${s.end_date || '-'}`);
    return `<option value="${s.id}">${escapeHtmlSafe(s.sem_name)} [${detail}]</option>`;
  }).join('') + '<option value="">Legacy / Untagged</option>';
  if (prevSem && sems.some(s => s.id === prevSem)) {
    sSel.value = prevSem;
  } else {
    const active = sems.find(s => s.is_active);
    if (active) sSel.value = active.id;
  }
  updateSetActiveSemBtn();
}

function onMatrixClassChange() {
  populateMatrixSemDropdown();
  renderTimetableMatrix();
}

function openNewSemesterModal() {
  const clsId = document.getElementById('matrix-class-select')?.value || ADM_STATE.classes[0]?.id || '';
  document.getElementById('ns-classes-box').innerHTML = ADM_STATE.classes.map(c =>
    `<label><input type="checkbox" class="ns-cls-chk" value="${c.id}" ${c.id === clsId ? 'checked' : ''}> ${c.code} · ${c.name}</label>`
  ).join('');
  document.getElementById('ns-name').value = '';
  document.getElementById('ns-start').value = new Date().toISOString().slice(0, 10);
  openModal('modal-new-sem');
}

async function saveNewSemester() {
  const class_ids = [...document.querySelectorAll('.ns-cls-chk:checked')].map(el => el.value);
  const sem_name = document.getElementById('ns-name').value.trim();
  const start_date = document.getElementById('ns-start').value;
  const status = document.getElementById('ns-status')?.value || 'DRAFT';
  if (!class_ids.length || !sem_name) return toast('Select at least one class and enter Semester name.', true);
  const res = await api('admin_create_semester', { class_ids, sem_name, start_date, status });
  if (!res.ok) return toast(res.error, true);
  closeModal('modal-new-sem');
  toast(status === 'DRAFT'
    ? `Saved DRAFT "${sem_name}" for ${class_ids.length} class(es)! Build timetable & click Set as Active when ready.`
    : `Activated "${sem_name}" for ${class_ids.length} class(es)! Previous semesters archived.`);
  await loadAdminAcademics(true);
}

function renderTimetableMatrix() {
  const classId = document.getElementById('matrix-class-select')?.value;
  const days = [{ d: 1, l: 'Mon' }, { d: 2, l: 'Tue' }, { d: 3, l: 'Wed' }, { d: 4, l: 'Thu' }, { d: 5, l: 'Fri' }, { d: 6, l: 'Sat' }];
  const semId = document.getElementById('matrix-sem-select')?.value || '';
  const semObj = (ADM_STATE.semesters || []).find(s => s.id === semId);
  const semStatus = semObj ? (semObj.status || (semObj.is_active ? 'ACTIVE' : 'ARCHIVED')) : 'ACTIVE';
  const isArchived = semObj && semStatus === 'ARCHIVED';
  const isDraft = semObj && semStatus === 'DRAFT';

  // Strict semester isolation (supports merged classes via semester_ids[])
  const cur = (ADM_STATE.slots || []).filter(sl => {
    if (sl.is_current === false) return false;
    if (classId && !(sl.class_ids || [sl.class_id]).includes(classId)) return false;
    const slotSems = (sl.semester_ids && sl.semester_ids.length) ? sl.semester_ids : (sl.semester_id ? [sl.semester_id] : []);
    if (semId) return slotSems.includes(semId);
    // If this class has no semesters yet (Default view), only show untagged slots (never leak another class's Sem 4 slot!)
    return slotSems.length === 0;
  });
  // Dynamic real-time period rows: NO hardcoded empty hourly rows!
  const wins = [...new Set(cur.map(s => `${s.start_time}-${s.end_time}`))].sort();
  const headBadge = isArchived ? '<span class="pill amber">ARCHIVED</span>' : (isDraft ? '<span class="pill blue">DRAFT</span>' : '');
  document.getElementById('tt-matrix-head').innerHTML = `<tr><th>Time ${headBadge}</th>${days.map(x => `<th>${x.l}</th>`).join('')}</tr>`;
  if (!wins.length) {
    document.getElementById('tt-matrix-body').innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-mute);">No lectures scheduled in this semester yet. Click <strong>+ Add Lecture</strong> or <strong>Bulk Import Timetables</strong>.</td></tr>`;
    return;
  }
  document.getElementById('tt-matrix-body').innerHTML = wins.map(w => {
    const [st, et] = w.split('-');
    return `<tr><td class="mono" style="white-space:nowrap;">${w}</td>${days.map(day => {
      const m = cur.find(sl => Number(sl.day_of_week) === day.d && `${sl.start_time}-${sl.end_time}` === w);
      if (!m) return isArchived
        ? `<td style="text-align:center;color:var(--text-mute);font-size:0.72rem;">—</td>`
        : `<td style="text-align:center;"><button type="button" onclick="prefillMatrixSlot(${day.d},'${st}','${et}')" class="btn btn-ghost" style="padding:4px 10px;font-size:0.72rem;" title="Add lecture at ${w}">+</button></td>`;
      return `<td><div style="padding:8px;border-radius:8px;background:rgba(56,189,248,0.1);border:1px solid rgba(56,189,248,0.28);">
        <div style="font-weight:700;color:var(--text);font-size:0.78rem;">${m.subject_name} ${(m.class_ids || []).length > 1 ? '<span class="pill purple">MERGED</span>' : ''}</div>
        <div style="font-size:0.68rem;color:var(--text-dim);">${m.faculty_name} · v${m.version_no || 1}</div>
        ${isArchived ? '' : `<div style="margin-top:4px;display:flex;gap:8px;">
          <button type="button" onclick="editMatrixSlotById('${m.id}')" style="background:none;border:none;color:var(--accent);font-size:0.7rem;font-weight:700;cursor:pointer;">Edit</button>
          <button type="button" onclick="deleteAdminEntity('timetable_slots','${m.id}')" style="background:none;border:none;color:var(--red);font-size:0.7rem;font-weight:700;cursor:pointer;">Del</button>
        </div>`}
      </div></td>`;
    }).join('')}</tr>`;
  }).join('');
}

function prefillMatrixSlot(d, st, et) { openTimetableModal(d, st, et, null); }

function editMatrixSlotById(slotId) {
  const sl = (ADM_STATE.slots || []).find(x => x.id === slotId);
  if (!sl) return;
  openTimetableModal(sl.day_of_week, sl.start_time, sl.end_time, sl);
}

// Admin Tab 4: Sessions & Proxy
async function loadAdminSessions(force = false) {
  if (LOADED_TABS.admSessions && !force) return;
  document.getElementById('adm-sessions-tbody').innerHTML = tableLoadingRow(8, 'Loading sessions...');
  const res = await api('admin_tab_sessions_reports');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admSessions = true;
  ADM_STATE.sessions = res.sessions || []; ADM_STATE.classes = res.classes || [];
  ADM_STATE.students = res.students || []; ADM_STATE.records = res.records || [];
  document.getElementById('proxy-class').innerHTML = (res.classes || []).map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
  document.getElementById('proxy-subject').innerHTML = (res.subjects || []).map(s => `<option value="${s.id}">${s.name} (${s.code})</option>`).join('');
  document.getElementById('proxy-faculty').innerHTML = (res.faculty || []).map(f => `<option value="${f.id}">${f.full_name}</option>`).join('');
  document.getElementById('adm-sessions-tbody').innerHTML = ADM_STATE.sessions.length ? ADM_STATE.sessions.map(s => `
    <tr>
      <td class="mono" style="color:var(--accent);">${s.session_code}</td>
      <td class="mono">${s.session_date}</td>
      <td><strong>${s.class_label}</strong></td>
      <td>${s.subject_name}</td><td>${s.faculty_name}</td>
      <td class="mono">${s.manual_headcount ?? '-'}</td>
      <td><span class="pill ${s.is_na ? 'amber' : (s.is_active ? 'green' : 'blue')}">${s.is_na ? 'NA' : (s.is_active ? 'LIVE' : 'CLOSED')}</span></td>
      <td style="white-space:nowrap;">
        <button type="button" onclick="openAdminEditAttModal('${s.id}')" class="btn btn-primary" style="padding:4px 10px;">Edit Attendance</button>
        ${s.is_active ? `<button type="button" onclick="forceCloseAdminSession('${s.id}')" class="btn btn-danger" style="padding:4px 10px;margin-left:4px;">Close</button>` : ''}
      </td>
    </tr>
  `).join('') : '<tr><td colspan="8" style="text-align:center;">No sessions yet.</td></tr>';
}

async function assignProxySession() {
  const res = await api('admin_assign_proxy', {
    class_id: document.getElementById('proxy-class').value,
    subject_id: document.getElementById('proxy-subject').value,
    substitute_faculty_id: document.getElementById('proxy-faculty').value
  });
  if (!res.ok) return toast(res.error, true);
  toast(`Proxy ${res.session?.session_code || ''} started!`); LOADED_TABS.admDashboard = false; await loadAdminSessions(true);
}

async function openAdminEditAttModal(sessionId) {
  const res = await api('session_roster', { session_id: sessionId });
  if (!res.ok) return toast(res.error, true);
  ADM_EDIT_ATT = { sessionId, session: res.session, roster: res.roster || [] };
  document.getElementById('adm-ea-title').textContent = `Edit Attendance · ${res.session.session_code}`;
  document.getElementById('adm-ea-sub').textContent = `${res.session.session_date} · ${res.session.subject_name} · ${res.session.class_label}`;
  document.getElementById('adm-ea-search').value = '';
  renderAdminEditAttTable();
  openModal('modal-adm-edit-att');
}

function renderAdminEditAttTable() {
  const q = (document.getElementById('adm-ea-search')?.value || '').trim().toLowerCase();
  const list = (ADM_EDIT_ATT.roster || []).filter(st =>
    !q || (st.roll_no || '').toLowerCase().includes(q) || (st.enrollment_no || '').toLowerCase().includes(q) || (st.full_name || '').toLowerCase().includes(q) || (st.class_code || '').toLowerCase().includes(q)
  );
  document.getElementById('adm-ea-tbody').innerHTML = buildGroupedRosterRowsHtml(list, ADM_EDIT_ATT.session?.class_ids, 'onAdminEditAttTick');
}

async function onAdminEditAttTick(studentId, targetStatus, checked) {
  if (!ADM_EDIT_ATT.sessionId) return;
  const nextStatus = checked ? targetStatus : 'A';
  const row = (ADM_EDIT_ATT.roster || []).find(st => st.id === studentId);
  const prevStatus = row ? row.status : 'A';
  if (row) { row.status = nextStatus; renderAdminEditAttTable(); }
  const r = await api('set_student_tick', { session_id: ADM_EDIT_ATT.sessionId, student_id: studentId, status: nextStatus });
  if (!r.ok) {
    if (row) { row.status = prevStatus; renderAdminEditAttTable(); }
    return toast(r.error, true);
  }
  LOADED_TABS.admDashboard = false;
  toast('Attendance updated by Admin.');
}

async function forceCloseAdminSession(id) {
  await promptEndSessionUnified('admin', id);
}

// Admin Tab 5: Export Attendance Reports
async function loadAdminExportSetup(force = false) {
  if (LOADED_TABS.admExport && !force) return;
  const res = await api('admin_tab_sessions_reports');
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admExport = true;
  ADM_STATE.sessions = res.sessions || []; ADM_STATE.classes = res.classes || [];
  ADM_STATE.students = res.students || []; ADM_STATE.records = res.records || [];
  document.getElementById('exp-class').innerHTML = '<option value="">All Classes</option>' + ADM_STATE.classes.map(c => `<option value="${c.id}">${c.name} (${c.code})</option>`).join('');
}

function generateAdminExport() {
  const clsId = document.getElementById('exp-class').value;
  const fromDate = document.getElementById('exp-from').value;
  const toDate = document.getElementById('exp-to').value;
  const fmt = document.getElementById('exp-format').value;

  const clsMap = Object.fromEntries((ADM_STATE.classes || []).map(c => [c.id, c]));
  const conductedSessIds = new Set((ADM_STATE.records || []).filter(r => r.status === 'P' || r.status === 'OD').map(r => r.session_id));
  const sessions = (ADM_STATE.sessions || []).filter(s => {
    if (s.is_na === true || !conductedSessIds.has(s.id)) return false;
    const cIds = s.class_ids || [s.class_id];
    if (clsId && !cIds.includes(clsId)) return false;
    if (fromDate && s.session_date < fromDate) return false;
    if (toDate && s.session_date > toDate) return false;
    return true;
  });
  const students = (ADM_STATE.students || []).filter(st => !clsId || st.class_id === clsId);
  const recMap = new Map((ADM_STATE.records || []).map(r => [`${r.session_id}_${r.student_id}`, r]));

  let headers = [], rows = [];
  if (fmt === 'class_4col') {
    headers = ['Class Name', 'Enrollment', 'Name', 'Attendance Percentage'];
    const sortedStudents = [...students].sort((a, b) => {
      const ca = String(clsMap[a.class_id]?.name || clsMap[a.class_id]?.code || '').localeCompare(String(clsMap[b.class_id]?.name || clsMap[b.class_id]?.code || ''), undefined, { numeric: true });
      if (ca !== 0) return ca;
      const ra = String(a.roll_no || a.enrollment_no || '').localeCompare(String(b.roll_no || b.enrollment_no || ''), undefined, { numeric: true });
      if (ra !== 0) return ra;
      return String(a.full_name || '').localeCompare(String(b.full_name || ''));
    });
    rows = sortedStudents.map(st => {
      const mySess = sessions.filter(x => (x.class_ids || [x.class_id]).includes(st.class_id));
      const att = mySess.filter(x => recMap.has(`${x.id}_${st.id}`)).length;
      const pct = mySess.length ? Math.round((att / mySess.length) * 1000) / 10 : 0;
      return [clsMap[st.class_id]?.name || clsMap[st.class_id]?.code || '-', st.enrollment_no || '-', st.full_name, pct + '%'];
    });
  } else if (fmt === 'summary') {
    headers = ['Class', 'Roll No', 'Enrollment', 'Name', 'Present/OD', 'Total Lectures', '%', 'Status'];
    rows = students.map(st => {
      const mySess = sessions.filter(x => (x.class_ids || [x.class_id]).includes(st.class_id));
      const att = mySess.filter(x => recMap.has(`${x.id}_${st.id}`)).length;
      const pct = mySess.length ? Math.round((att / mySess.length) * 100) : 0;
      return [clsMap[st.class_id]?.code || '-', st.roll_no || '-', st.enrollment_no || '-', st.full_name, att, mySess.length, pct + '%', pct < 75 ? 'Defaulter' : 'Eligible'];
    });
  } else if (fmt === 'matrix') {
    headers = ['Class', 'Roll No', 'Name', ...sessions.map(x => `${x.session_date} (${x.subject_code || x.subject_name})`), '%'];
    rows = students.map(st => {
      let p = 0;
      const marks = sessions.map(x => { const r = recMap.get(`${x.id}_${st.id}`); if (r) { p++; return r.status; } return 'A'; });
      return [clsMap[st.class_id]?.code || '-', st.roll_no || '-', st.full_name, ...marks, (sessions.length ? Math.round((p / sessions.length) * 100) : 0) + '%'];
    });
  } else {
    headers = ['Session ID', 'Date', 'Class', 'Subject', 'Roll No', 'Student', 'Status', 'Method'];
    const stuMap = new Map(students.map(s => [s.id, s]));
    const sesMap = new Map(sessions.map(s => [s.id, s]));
    rows = (ADM_STATE.records || []).filter(r => sesMap.has(r.session_id) && stuMap.has(r.student_id)).map(r => {
      const s = stuMap.get(r.student_id); const x = sesMap.get(r.session_id);
      return [x.session_code, x.session_date, clsMap[s.class_id]?.code || '-', x.subject_name, s.roll_no || '-', s.full_name, r.status, r.marked_via || 'QR'];
    });
  }

  LAST_EXPORT_ROWS = [headers, ...rows];
  document.getElementById('exp-meta').textContent = `Report: ${fmt.toUpperCase()} · ${rows.length} rows · Generated ${new Date().toLocaleString()}`;
  document.getElementById('exp-preview-table').innerHTML =
    `<thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
  ['btn-exp-csv', 'btn-exp-copy', 'btn-exp-print', 'print-export-area'].forEach(id => document.getElementById(id).classList.remove('hidden'));
}

function downloadAdminExportCsv() { if (LAST_EXPORT_ROWS.length) downloadCsvFile('smartqr_attendance_export.csv', LAST_EXPORT_ROWS); }
function copyAdminExportTable() {
  if (!LAST_EXPORT_ROWS.length) return;
  navigator.clipboard?.writeText(LAST_EXPORT_ROWS.map(r => r.join('\t')).join('\n'));
  toast('Table copied for Excel!');
}

// Admin Tab 6: Devices & Logs
async function loadAdminDevicesLogs(force = false) {
  if (LOADED_TABS.admDevices && !force) return;
  document.getElementById('adm-dev-list').innerHTML = loadingHtml('Loading device requests...');
  document.getElementById('adm-logs-list').innerHTML = loadingHtml('Loading audit logs...');
  const [res, alertRes] = await Promise.all([api('admin_tab_devices_logs'), api('faculty_login_alerts')]);
  if (alertRes?.ok) renderLoginAlertsList('adm-alerts-list', alertRes.alerts || []);
  if (!res.ok) return toast(res.error, true);
  LOADED_TABS.admDevices = true;
  document.getElementById('adm-dev-list').innerHTML = (res.device_requests || []).length ? res.device_requests.map(r => `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);">
      <div><strong>${r.student_name}</strong> (${r.roll_no}) · "${r.reason || '-'}" · <code class="mono">${r.new_device_fp}</code></div>
      <div style="display:flex;gap:8px;">
        <button type="button" onclick="reviewDeviceReq('${r.id}','APPROVED')" class="btn btn-green">Approve</button>
        <button type="button" onclick="reviewDeviceReq('${r.id}','REJECTED')" class="btn btn-danger">Reject</button>
      </div>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.82rem;">No pending device requests.</p>';
  document.getElementById('adm-logs-list').innerHTML = (res.logs || []).length ? res.logs.map(l => `
    <div style="padding:8px 10px;border-radius:8px;background:var(--bg-3);border:1px solid var(--border-2);display:flex;justify-content:space-between;gap:10px;"><div><strong style="color:var(--accent);">[${l.event_type}]</strong> ${l.details || ''}</div><span style="color:var(--text-mute);font-size:0.7rem;white-space:nowrap;">${l.created_at ? new Date(l.created_at).toLocaleString() : ''}</span></div>
  `).join('') : '<p style="color:var(--text-mute);">No logs yet.</p>';
}

async function reviewDeviceReq(id, decision) {
  const r = await api('admin_review_device_req', { request_id: id, decision });
  if (!r.ok) return toast(r.error, true);
  toast(`Request ${decision.toLowerCase()}.`); await loadAdminDevicesLogs(true);
}

// Admin Tab 7: Settings + Per-Class Geofence
function fillCurrentGps(latId, lngId) {
  if (!navigator.geolocation) return toast('Geolocation not supported.', true);
  navigator.geolocation.getCurrentPosition(pos => {
    document.getElementById(latId).value = pos.coords.latitude.toFixed(6);
    document.getElementById(lngId).value = pos.coords.longitude.toFixed(6);
    toast('Current GPS coordinates captured!');
  }, () => toast('Location permission denied.', true), { enableHighAccuracy: true, timeout: 8000 });
}

function populateAdminPerformanceForm() {
  const qSec = SETTINGS.qr_interval_seconds || 20;
  const pSec = SETTINGS.poll_interval_seconds || 4;
  document.getElementById('perf-qr-timer').value = qSec;
  document.getElementById('perf-qr-val').textContent = qSec + 's';
  document.getElementById('perf-poll-timer').value = pSec;
  document.getElementById('perf-poll-val').textContent = pSec + 's';
  document.getElementById('perf-sess-timeout').value = SETTINGS.session_timeout_minutes || 60;
  if (document.getElementById('perf-sess-extend')) document.getElementById('perf-sess-extend').value = SETTINGS.session_extend_minutes || 2;
  if (document.getElementById('perf-dev-refresh')) document.getElementById('perf-dev-refresh').value = SETTINGS.device_req_refresh_seconds || 30;
  document.getElementById('perf-max-merge').value = SETTINGS.max_merge_classes || 5;
  if (document.getElementById('perf-idle-pause')) document.getElementById('perf-idle-pause').value = SETTINGS.idle_auto_pause_minutes || 15;
  if (document.getElementById('perf-live-feed')) document.getElementById('perf-live-feed').checked = Boolean(SETTINGS.live_scan_feed_enabled);
}

async function saveAdminPerformance() {
  const patch = {
    qr_interval_seconds: Number(document.getElementById('perf-qr-timer').value) || 15,
    poll_interval_seconds: Number(document.getElementById('perf-poll-timer').value) || 4,
    session_timeout_minutes: Math.max(5, Number(document.getElementById('perf-sess-timeout').value) || 60),
    session_extend_minutes: Math.min(30, Math.max(1, Number(document.getElementById('perf-sess-extend')?.value) || 2)),
    device_req_refresh_seconds: Math.min(120, Math.max(10, Number(document.getElementById('perf-dev-refresh')?.value) || 30)),
    max_merge_classes: Math.min(10, Math.max(2, Number(document.getElementById('perf-max-merge').value) || 5)),
    idle_auto_pause_minutes: Math.min(60, Math.max(5, Number(document.getElementById('perf-idle-pause')?.value) || 15)),
    live_scan_feed_enabled: Boolean(document.getElementById('perf-live-feed')?.checked)
  };
  const r = await api('admin_save_settings', { patch });
  if (!r.ok) return toast(r.error, true);
  SETTINGS = { ...SETTINGS, ...patch };
  toast(`Saved! QR: ${patch.qr_interval_seconds}s · Poll: ${patch.poll_interval_seconds}s`);
}

function populateAdminBrandingForm() {
  document.getElementById('set-app-title').value = SETTINGS.app_title || '';
  document.getElementById('set-college-name').value = SETTINGS.college_name || '';
  document.getElementById('set-default-theme').value = SETTINGS.default_theme || 'dark';
  document.getElementById('set-privacy-url').value = SETTINGS.privacy_policy_url || '';
}

async function saveAdminBranding() {
  const patch = {
    app_title: document.getElementById('set-app-title').value,
    college_name: document.getElementById('set-college-name').value,
    default_theme: document.getElementById('set-default-theme').value,
    privacy_policy_url: document.getElementById('set-privacy-url').value.trim()
  };
  const r = await api('admin_save_settings', { patch });
  if (!r.ok) return toast(r.error, true);
  SETTINGS = { ...SETTINGS, ...patch };
  applyTheme(patch.default_theme);
  toast('Branding & Privacy saved!');
}

function populateAdminGeofenceForm() {
  document.getElementById('set-geo-enabled').checked = Boolean(SETTINGS.geofence_enabled);
  document.getElementById('set-geo-lat').value = SETTINGS.campus_lat || '';
  document.getElementById('set-geo-lng').value = SETTINGS.campus_lng || '';
  document.getElementById('set-geo-rad').value = SETTINGS.geofence_radius_meters || 150;
}

async function saveAdminGeofence() {
  const patch = {
    geofence_enabled: document.getElementById('set-geo-enabled').checked,
    campus_lat: document.getElementById('set-geo-lat').value || null,
    campus_lng: document.getElementById('set-geo-lng').value || null,
    geofence_radius_meters: document.getElementById('set-geo-rad').value || 150
  };
  const r = await api('admin_save_settings', { patch });
  if (!r.ok) return toast(r.error, true);
  SETTINGS = { ...SETTINGS, ...patch };
  toast('Campus GPS settings saved!');
}

function populateAdminMailersForm() {
  document.getElementById('mail1-email').value = SETTINGS.smtp_email || '';
  document.getElementById('mail1-pass').value = '';
  document.getElementById('mail2-enabled').checked = Boolean(SETTINGS.otp_mailer_enabled);
  document.getElementById('mail2-email').value = SETTINGS.otp_smtp_email || '';
  document.getElementById('mail2-pass').value = '';
  document.getElementById('mail-auto-on').checked = Boolean(SETTINGS.auto_email_enabled);
  const dMin = SETTINGS.auto_email_delay_minutes || 15;
  document.getElementById('mail-delay-slider').value = dMin;
  document.getElementById('mail-delay-val').textContent = dMin + 'm';
}

async function saveAdminMailers() {
  const patch = {
    smtp_email: document.getElementById('mail1-email').value,
    smtp_app_password: document.getElementById('mail1-pass').value,
    otp_mailer_enabled: document.getElementById('mail2-enabled').checked,
    otp_smtp_email: document.getElementById('mail2-email').value,
    otp_smtp_app_password: document.getElementById('mail2-pass').value,
    auto_email_enabled: document.getElementById('mail-auto-on').checked,
    auto_email_delay_minutes: Number(document.getElementById('mail-delay-slider').value) || 15
  };
  const r = await api('admin_save_settings', { patch });
  if (!r.ok) return toast(r.error, true);
  SETTINGS = { ...SETTINGS, ...patch };
  toast('All Mailer settings saved!');
}

async function triggerAutoEmailProcessor() {
  const r = await api('process_auto_emails');
  if (!r.ok) return toast(r.error, true);
  toast(r.sent ? `Sent ${r.sent} automated attendance email(s)!` : (r.message || 'No pending emails due right now.'));
}


async function loadFacultyMailTimerList() {
  const box = document.getElementById('adm-fac-mail-list');
  if (!box) return;
  box.innerHTML = loadingHtml('Loading faculty mail timers...');
  const res = await api('admin_tab_users');
  if (!res.ok) return;
  const facs = (res.users || []).filter(u => u.role === 'faculty');
  box.innerHTML = facs.length ? facs.map(f => {
    const fp = f.faculty_permissions || {};
    const on = fp.mail_timer_enabled !== false;
    const delay = (fp.custom_mail_delay !== undefined && fp.custom_mail_delay !== null) ? fp.custom_mail_delay : '';
    return `
      <div style="padding:10px 12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);display:grid;grid-template-columns:1.4fr auto 120px auto;gap:10px;align-items:center;">
        <div><strong>${f.full_name}</strong> <span class="mono" style="font-size:0.72rem;color:var(--accent);">${f.faculty_code || ''}</span><div style="font-size:0.7rem;color:var(--text-mute);">${f.email || 'No email set'}</div></div>
        <label style="display:flex;align-items:center;gap:6px;font-size:0.74rem;font-weight:700;">Timer <span class="switch"><input type="checkbox" id="fmt-on-${f.id}" ${on ? 'checked' : ''}><span class="slider"></span></span></label>
        <input id="fmt-min-${f.id}" type="number" min="0" max="120" value="${delay}" placeholder="Default (${SETTINGS.auto_email_delay_minutes || 15}m)" class="input-box mono" style="padding:6px 8px;font-size:0.76rem;">
        <button type="button" onclick="saveFacultyMailTimer('${f.id}')" class="btn btn-primary" style="padding:6px 12px;">Save</button>
      </div>
    `;
  }).join('') : '<p style="color:var(--text-mute);font-size:0.8rem;">No faculty accounts found.</p>';
}

async function saveFacultyMailTimer(facId) {
  const mail_timer_enabled = document.getElementById(`fmt-on-${facId}`).checked;
  const val = document.getElementById(`fmt-min-${facId}`).value;
  const r = await api('admin_update_faculty_mail_timer', {
    faculty_id: facId,
    mail_timer_enabled,
    custom_mail_delay: val !== '' ? Number(val) : null
  });
  if (!r.ok) return toast(r.error, true);
  toast('Faculty mail timer saved!');
}

async function testAdminOtpSmtp() {
  const r = await api('admin_test_otp_smtp');
  if (!r.ok) return toast(r.error, true);
  toast('Authenticator OTP test email sent!');
}

async function testAdminSmtp() {
  const r = await api('admin_test_smtp');
  if (!r.ok) return toast(r.error, true);
  toast('SMTP test email sent!');
}

async function loadClassGeoList() {
  const res = await api('admin_tab_academics');
  if (!res.ok) return;
  const classes = res.classes || [];
  document.getElementById('adm-class-geo-list').innerHTML = classes.length ? classes.map(c => `
    <div style="padding:12px;border-radius:10px;background:var(--bg-3);border:1px solid var(--border);display:grid;grid-template-columns:1.2fr 1fr 1fr 0.7fr auto;gap:8px;align-items:center;">
      <label style="font-size:0.78rem;font-weight:700;display:flex;align-items:center;gap:6px;">
        <input type="checkbox" id="cgeo-on-${c.id}" ${c.custom_geo_enabled ? 'checked' : ''}> ${c.code} · ${c.name}
      </label>
      <input id="cgeo-lat-${c.id}" value="${c.custom_lat ?? ''}" placeholder="Lat" class="input-box mono" style="padding:6px 8px;font-size:0.76rem;">
      <input id="cgeo-lng-${c.id}" value="${c.custom_lng ?? ''}" placeholder="Lng" class="input-box mono" style="padding:6px 8px;font-size:0.76rem;">
      <input id="cgeo-rad-${c.id}" type="number" value="${c.custom_radius_meters || 150}" placeholder="m" class="input-box mono" style="padding:6px 8px;font-size:0.76rem;">
      <div style="display:flex;gap:5px;">
        <button type="button" onclick="fillCurrentGps('cgeo-lat-${c.id}','cgeo-lng-${c.id}')" class="btn btn-amber" style="padding:6px 8px;" title="Use Current GPS">📍</button>
        <button type="button" onclick="saveClassGeo('${c.id}')" class="btn btn-primary" style="padding:6px 10px;">Save</button>
      </div>
    </div>
  `).join('') : '<p style="color:var(--text-mute);font-size:0.8rem;">No classes found.</p>';
}

async function saveClassGeo(classId) {
  const r = await api('admin_update_class_geo', {
    class_id: classId,
    custom_geo_enabled: document.getElementById(`cgeo-on-${classId}`).checked,
    custom_lat: document.getElementById(`cgeo-lat-${classId}`).value || null,
    custom_lng: document.getElementById(`cgeo-lng-${classId}`).value || null,
    custom_radius_meters: document.getElementById(`cgeo-rad-${classId}`).value || 150
  });
  if (!r.ok) return toast(r.error, true);
  toast('Class geofence updated!');
}

async function deleteAdminEntity(table, id) {
  const r = await api('admin_delete_entity', { table, id });
  if (!r.ok) return toast(r.error, true);
  toast('Deleted.'); LOADED_TABS.admDashboard = false;
  if (table === 'users') await loadAdminUsers(true); else await loadAdminAcademics(true);
}

window.addEventListener('DOMContentLoaded', initApp);


// ================= v9.14 STUDENT 6-STAGE SCAN ANIMATION (ZERO EXTRA LOAD) =================
(function initAttendanceAnimation() {
  const overlay = document.getElementById('aoOverlay');
  if (!overlay) return;
  const stages = Array.from(overlay.querySelectorAll('.ao-stage'));
  const confettiLayer = document.getElementById('aoConfetti');
  const progressFill = document.getElementById('aoProgressFill');
  const gaugeFg = document.getElementById('aoGaugeFg');
  const distValue = document.getElementById('aoDistValue');
  const userSub = document.getElementById('aoUserSub');
  const sessionSub = document.getElementById('aoSessionSub');
  const successSub = document.getElementById('aoSuccessSub');
  const card = document.getElementById('aoCard');
  const doneBtn = document.getElementById('aoDone');
  const rejectBtn = document.getElementById('aoRejectBtn');
  const rejectTitle = document.getElementById('aoRejectTitle');
  const rejectSub = document.getElementById('aoRejectSub');
  const verifyTitle = document.getElementById('aoVerifyTitle');
  const verifySub = document.getElementById('aoVerifySub');
  const cancelBtn = document.getElementById('aoCancelBtn');
  const qrSvg = document.getElementById('qrSvg');
  let activeCancelCb = null;

  const CIRC = 2 * Math.PI * 52;
  if (gaugeFg) gaugeFg.style.strokeDasharray = String(CIRC);

  let timers = [];
  let closeTimer = null;
  let gaugeRaf = null;

  const clearAll = () => {
    timers.forEach(clearTimeout);
    timers = [];
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (gaugeRaf) { cancelAnimationFrame(gaugeRaf); gaugeRaf = null; }
  };

  const setStage = (name) => {
    stages.forEach((s) => s.classList.toggle('is-active', s.dataset.stage === name));
  };

  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  function buildQR() {
    if (!qrSvg || qrSvg.childNodes.length) return;
    const NS = 'http://www.w3.org/2000/svg';
    const add = (tag, attrs) => {
      const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      qrSvg.appendChild(el);
      return el;
    };
    add('rect', { width: 100, height: 100, rx: 12, fill: '#fff' });
    const finder = (x, y) => {
      add('rect', { x, y, width: 26, height: 26, rx: 4, fill: '#0a1220' });
      add('rect', { x: x + 6, y: y + 6, width: 14, height: 14, rx: 2, fill: '#fff' });
      add('rect', { x: x + 10, y: y + 10, width: 6, height: 6, rx: 1.5, fill: '#0a1220' });
    };
    finder(8, 8); finder(66, 8); finder(8, 66);
    const size = 6, gap = 3;
    const drawModule = (x, y) => add('rect', { x, y, width: size, height: size, rx: 1.5, fill: '#0a1220' });
    for (let y = 40; y <= 90; y += size + gap) {
      for (let x = 40; x <= 90; x += size + gap) {
        if ((x * 13 + y * 7 + (x * y) % 11) % 5 < 2) drawModule(x, y);
      }
    }
    for (let x = 40; x <= 60; x += size + gap) {
      for (let y = 8; y <= 30; y += size + gap) {
        if ((x + y) % 3 === 0) drawModule(x, y);
      }
    }
    for (let y = 40; y <= 60; y += size + gap) {
      for (let x = 8; x <= 30; x += size + gap) {
        if ((x * y) % 3 === 0) drawModule(x, y);
      }
    }
  }

  function animateDistance(target, duration) {
    const start = performance.now();
    if (gaugeFg) gaugeFg.style.strokeDashoffset = String(CIRC);
    function frame(now) {
      const t = Math.min((now - start) / duration, 1);
      const eased = easeOutCubic(t);
      if (distValue) distValue.textContent = (target * eased).toFixed(1);
      if (gaugeFg) gaugeFg.style.strokeDashoffset = String(CIRC * (1 - eased));
      if (t < 1) gaugeRaf = requestAnimationFrame(frame);
      else if (distValue) distValue.textContent = target.toFixed(1);
    }
    gaugeRaf = requestAnimationFrame(frame);
  }

  function fireConfetti(count) {
    if (!confettiLayer) return;
    const colors = ['#22c55e', '#3b82f6', '#06b6d4', '#f59e0b', '#ec4899', '#a855f7'];
    for (let i = 0; i < count; i++) {
      const p = document.createElement('i');
      p.className = 'ao-confetti';
      const angle = Math.random() * Math.PI * 2;
      const dist = 85 + Math.random() * 155;
      p.style.setProperty('--tx', Math.cos(angle) * dist + 'px');
      p.style.setProperty('--ty', Math.sin(angle) * dist - 35 + 'px');
      p.style.setProperty('--rot', (Math.random() * 720 - 360) + 'deg');
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = (Math.random() * 0.1) + 's';
      p.style.width = p.style.height = (6 + Math.random() * 5) + 'px';
      confettiLayer.appendChild(p);
      setTimeout(() => p.remove(), 1400);
    }
  }

  function show(options) {
    const opts = Object.assign({ distance: 44.5, location: 'Classroom', userName: '', autoClose: 5000 }, options || {});
    clearAll();
    buildQR();
    if (card) card.classList.remove('is-reject');
    if (progressFill) progressFill.classList.remove('is-reject');
    setStage('qr');
    if (distValue) distValue.textContent = '0.0';
    if (gaugeFg) gaugeFg.style.strokeDashoffset = String(CIRC);
    if (confettiLayer) confettiLayer.innerHTML = '';
    if (userSub) userSub.textContent = 'Verifying identity' + (opts.userName ? ' for ' + opts.userName : '') + '…';
    if (sessionSub) sessionSub.textContent = 'Confirming active attendance window…';
    if (successSub) successSub.textContent = (opts.userName ? opts.userName + ' · ' : '') + 'Present (P) · ' + opts.location;

    if (progressFill) {
      progressFill.style.transition = 'none';
      progressFill.style.width = '0%';
    }
    overlay.classList.remove('is-open');
    void overlay.offsetWidth;
    overlay.classList.add('is-open');

    const TOTAL = 4600;
    requestAnimationFrame(() => {
      if (progressFill) {
        progressFill.style.transition = `width ${TOTAL}ms linear`;
        progressFill.style.width = '100%';
      }
    });

    const timeline = [
      [0, () => setStage('qr')],
      [850, () => setStage('user')],
      [1750, () => setStage('gps')],
      [2650, () => setStage('dist')],
      [2720, () => animateDistance(Number(opts.distance) || 44.5, 900)],
      [3700, () => setStage('session')],
      [4600, () => {
        setStage('success');
        fireConfetti(28);
        if (opts.autoClose > 0) closeTimer = setTimeout(hide, opts.autoClose);
      }]
    ];
    timeline.forEach(([ms, fn]) => { timers.push(setTimeout(fn, ms)); });
  }

  function hide() {
    clearAll();
    overlay.classList.remove('is-open');
  }

  function reject(options) {
    const opts = Object.assign({ title: 'Attendance Rejected', reason: 'QR Code expired. Scan the live screen QR.', autoClose: 5000 }, options || {});
    clearAll();
    buildQR();
    if (card) card.classList.add('is-reject');
    if (progressFill) {
      progressFill.classList.add('is-reject');
      progressFill.style.transition = 'none';
      progressFill.style.width = '0%';
    }
    if (confettiLayer) confettiLayer.innerHTML = '';
    if (rejectTitle) rejectTitle.textContent = opts.title;
    if (rejectSub) rejectSub.textContent = opts.reason;
    setStage('qr');

    overlay.classList.remove('is-open');
    void overlay.offsetWidth;
    overlay.classList.add('is-open');

    const TOTAL = 850;
    requestAnimationFrame(() => {
      if (progressFill) {
        progressFill.style.transition = `width ${TOTAL}ms linear`;
        progressFill.style.width = '100%';
      }
    });

    timers.push(setTimeout(() => {
      setStage('reject');
      if (opts.autoClose > 0) closeTimer = setTimeout(hide, opts.autoClose);
    }, TOTAL));
  }

  function verifying(options) {
    const opts = Object.assign({ title: 'Verifying QR...', sub: 'Checking your attendance securely…', onCancel: null }, options || {});
    clearAll();
    activeCancelCb = typeof opts.onCancel === 'function' ? opts.onCancel : null;
    if (card) card.classList.remove('is-reject');
    if (progressFill) {
      progressFill.classList.remove('is-reject');
      progressFill.style.transition = 'none';
      progressFill.style.width = '0%';
    }
    if (confettiLayer) confettiLayer.innerHTML = '';
    if (verifyTitle) verifyTitle.textContent = opts.title;
    if (verifySub) verifySub.textContent = opts.sub;
    if (cancelBtn) cancelBtn.classList.add('hidden');
    setStage('verifying');
    overlay.classList.add('is-open');
    // Reveal Cancel button after 4 seconds so students are never stuck
    timers.push(setTimeout(() => {
      if (cancelBtn) cancelBtn.classList.remove('hidden');
    }, 4000));
  }

  if (cancelBtn) cancelBtn.addEventListener('click', () => {
    const cb = activeCancelCb;
    activeCancelCb = null;
    if (cb) cb();
    else hide();
  });
  if (doneBtn) doneBtn.addEventListener('click', hide);
  if (rejectBtn) rejectBtn.addEventListener('click', hide);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && !overlay.querySelector('.ao-stage[data-stage="verifying"].is-active')) hide();
  });
  window.AttendanceAnimation = { verifying, show, reject, hide };
})();
