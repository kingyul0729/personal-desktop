import { syncBookManaged, bookLinkedDates } from './bookSync.js';
import { ensureInvSchema } from './invSchema.js';
import { isRedDay } from './redDays.js';
import { handleBook } from './staffBook.js';
// 직원 스케줄·성과·연차 — 예전 재고관리 앱(webapp, src/staff.ts)의 서버 계산을 그대로 옮김.
// 데이터는 팀 공용 D1(바인딩 INV_DB, 표는 invSchema.js가 만든다). 주문·결제 표는 없다.
// 근무시간·연차 차감은 원본과 같다. 성과 집계는 사용자 규칙(2026-11-08: 풀상담일 제외·원본 보존)만 반영했다.
function kstCurrentMonth() {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}
// Hono 대신 쓰는 작은 라우터(원본 코드의 c.req.query/param/json, c.json 만 사용)
function router() {
  const routes = [];
  const add = method => (path, fn) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, fn });
  };
  return {
    get: add('GET'), post: add('POST'),
    async handle(request, env, sub) {
      for (const r of routes) {
        if (r.method !== request.method) continue;
        const m = sub.match(r.re); if (!m) continue;
        const url = new URL(request.url);
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const c = {
          env: { DB: env.INV_DB },
          req: { query: k => url.searchParams.get(k) ?? undefined, param: k => params[k], json: () => request.json() },
          json: (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } }),
        };
        return r.fn(c);
      }
      return Response.json({ error: 'not found' }, { status: 404 });
    },
  };
}
const staff = router();
const STD = {
  weekday: { start: "10:00", end: "19:30" },
  saturday: { start: "09:30", end: "15:30" }
};
const NO_WORK_TIME = ["\uD734\uBB34", "\uC5F0\uCC28", "\uACF5\uD734\uC77C", "\uBCD1\uC6D0\uD734\uBB34", "\uC0C1\uB2F4", "\uBBF8\uAE30\uB85D"];
const DEFAULT_COLOR_PALETTE = ["#8FA3D9", "#8FCBB0", "#E0BB6B", "#7FB3D9", "#A990D9", "#D98F7A", "#6FBFBF", "#B39B7A"];
const isHexColor = (v) => typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v.trim());
const ETC_TIME_DETAILS = ["2\uC2DC \uCD9C\uADFC", "\uC624\uBC84\uD0C0\uC784 \uC0AC\uC6A9", "\uC870\uD1F4", "\uAC1C\uC778 \uC0AC\uC720", "\uAD50\uC721", "\uAE30\uD0C0"];
const RECORD_MODES = ["stock", "perf"];
function toMin(t) {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}
function diffMin(start, end) {
  const s = toMin(start), e = toMin(end);
  if (s == null || e == null) return null;
  const d = e - s;
  return d > 0 ? d : null;
}
function dayOfWeek(workDate) {
  return (/* @__PURE__ */ new Date(workDate + "T00:00:00")).getDay();
}
function calcWorkMinutes(row, workDate) {
  const att = row.attendance;
  if (row.manual_adjust === 1 && row.work_minutes != null) return row.work_minutes;
  if (att === "\uAE30\uD0C0") {
    if (row.etc_type === "time") return diffMin(row.start_time, row.end_time);
    return null;
  }
  if (NO_WORK_TIME.includes(att)) return null;
  const sat = dayOfWeek(workDate) === 6;
  if (att === "\uC815\uC0C1\uADFC\uBB34") {
    if (row.start_time && row.end_time) return diffMin(row.start_time, row.end_time);
    const std = sat ? STD.saturday : STD.weekday;
    return diffMin(std.start, std.end);
  }
  return null;
}
function allowManagedInput(att, etcType) {
  if (att === "\uC815\uC0C1\uADFC\uBB34") return true;
  if (att === "\uAE30\uD0C0" && etcType === "time") return true;
  return false;
}
function allowDesignatedInput(att, etcType) {
  if (att === "\uAE30\uD0C0" && etcType === "unpaid") return false;
  if (att === "\uBCD1\uC6D0\uD734\uBB34") return false;
  // 본인이 휴무·연차·휴일이면 지정 환자 수도 받지 않는다(팀장·직원 공통, 사용자 지정 2026-11-08)
  if (att === "\uD734\uBB34" || att === "\uC5F0\uCC28" || att === "\uACF5\uD734\uC77C") return false;
  return true;
}
// 총 피부관리 인원(일일재고) = 그날 직원들이 성과에 적은 관리 인원 합계(사용자 지정 2026-11-08, 예전 앱도 같은 숫자).
// 관리 인원이 한 명이라도 적힌 날만 자동으로 채운다(풀상담일처럼 관리 인원이 없는 날은 일일재고에서 직접 적은 값을 둔다).
export async function dailyPatientsAuto(db, date) {
  const r = await db.prepare(`SELECT count(managed_count) AS n, sum(managed_count) AS s FROM staff_attendance WHERE work_date = ?`).bind(date).first();
  return r && r.n > 0 ? r.s : null;
}
async function syncDailyPatients(db, date) {
  const auto = await dailyPatientsAuto(db, date);
  if (auto == null) return;
  await db.prepare(`INSERT INTO inv_daily (date, patients, updated_by, updated_at) VALUES (?, ?, '성과 입력', ?) ON CONFLICT(date) DO UPDATE SET patients = excluded.patients, updated_at = excluded.updated_at`).bind(date, auto, Date.now()).run();
}
function remainLeave(total, used) {
  return (total || 0) - (used || 0);
}
function isFutureMonthLeave(workDate) {
  const leaveMonth = (workDate || "").slice(0, 7);
  if (leaveMonth.length !== 7) return false;
  return leaveMonth > kstCurrentMonth();
}
const DAY_FULL = [0, 24 * 60];
function leaderWorkContext(leaderRow, workDate, isClinicOff) {
  const EXCLUDED = { intervals: [], designatedEligible: false };
  if (isClinicOff) return EXCLUDED;
  if (!leaderRow) return EXCLUDED;
  const att = leaderRow.attendance;
  const etcType = leaderRow.etc_type;
  const ps = toMin(leaderRow.partial_start), pe = toMin(leaderRow.partial_end);
  if (att === "\uBCD1\uC6D0\uD734\uBB34" || att === "\uACF5\uD734\uC77C") return EXCLUDED;
  if (att === "\uD734\uBB34" || att === "\uC5F0\uCC28") return EXCLUDED;
  if (att === "\uC0C1\uB2F4") return EXCLUDED;
  if (att === "\uBBF8\uAE30\uB85D") return EXCLUDED;
  const ws = toMin(leaderRow.start_time), we = toMin(leaderRow.end_time);
  let base = ws != null && we != null && we > ws ? [ws, we] : DAY_FULL;
  let intervals = [base];
  if (ps != null && pe != null && pe > ps) {
    intervals = subtractInterval(base, [ps, pe]);
  }
  return { intervals, designatedEligible: true };
}
function subtractInterval(base, cut) {
  const [bs, be] = base, [cs, ce] = cut;
  const res = [];
  if (cs > bs) res.push([bs, Math.min(cs, be)]);
  if (ce < be) res.push([Math.max(ce, bs), be]);
  return res.filter(([s, e]) => e > s);
}
function overlapMinutes(staffInterval, leaderIntervals) {
  let sum = 0;
  for (const [ls, le] of leaderIntervals) {
    const s = Math.max(staffInterval[0], ls);
    const e = Math.min(staffInterval[1], le);
    if (e > s) sum += e - s;
  }
  return sum;
}
function sortStaff(list) {
  return list.slice().sort((a, b) => {
    const ar = a.status === "retired" ? 1 : 0;
    const br = b.status === "retired" ? 1 : 0;
    if (ar !== br) return ar - br;
    if (ar === 0) {
      if (a.is_leader !== b.is_leader) return b.is_leader - a.is_leader;
    }
    const ad = a.hire_date || "9999-12-31";
    const bd = b.hire_date || "9999-12-31";
    if (ad !== bd) return ad < bd ? -1 : 1;
    return a.id - b.id;
  });
}
async function backfillDueLeave(env, staff2) {
  if (!staff2 || staff2.is_leader === void 0) return staff2?.used_leave || 0;
  const curMonthEnd = kstCurrentMonth() + "-31";
  const pendingDays = (await env.DB.prepare(
    `SELECT DISTINCT log_date FROM staff_leave_log
     WHERE staff_id=? AND log_type='pending' AND log_date <= ?`
  ).bind(staff2.id, curMonthEnd).all()).results;
  if (!pendingDays.length) return staff2.used_leave || 0;
  for (const row of pendingDays) {
    const wd = String(row.log_date);
    const del = await env.DB.prepare(
      `DELETE FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type='pending'`
    ).bind(staff2.id, wd).run();
    if (!del.meta?.changes) continue;
    const cond = `EXISTS (SELECT 1 FROM staff_attendance WHERE staff_id=? AND work_date=? AND attendance='\uC5F0\uCC28')
      AND (SELECT COALESCE(SUM(amount),0) FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')) <= 0`;
    await env.DB.batch([
      env.DB.prepare(`UPDATE staff SET used_leave=used_leave+1, updated_at=CURRENT_TIMESTAMP WHERE id=? AND ${cond}`).bind(staff2.id, staff2.id, wd, staff2.id, wd),
      env.DB.prepare(`INSERT INTO staff_leave_log
        (staff_id, log_type, log_date, amount, before_used, after_used, after_remain, reason, editor)
        SELECT id, 'use', ?, 1, used_leave-1, used_leave, COALESCE(total_leave,0)-used_leave, '\uD574\uB2F9 \uC6D4 \uB3C4\uB798 \uC5F0\uCC28 \uC790\uB3D9 \uBC18\uC601', '\uC2DC\uC2A4\uD15C'
        FROM staff WHERE id=? AND ${cond}`).bind(wd, staff2.id, staff2.id, wd, staff2.id, wd)
    ]);
  }
  const fresh = await env.DB.prepare(`SELECT used_leave FROM staff WHERE id=?`).bind(staff2.id).first();
  const used = Number(fresh?.used_leave || 0);
  return used;
}

// ── 기준일 리셋(2026-11-25 사용자 '재계약 날짜가 되면 그 날 이후로 자동 리셋', 근속연수표 그림, '올해부터') ──
// 기준일은 직원마다 앱에서 한 번 적는다(연차 이력 창의 기준일 칸, 저장 = staff_leave_log 'base' 줄 — 공개 저장소라 코드에 날짜를 적지 않음).
// 해마다 기준일(월·일)에: 남은 연차 없어짐 · 사용연차 = 그 날부터 쓴 연차 날짜 수(다음 달 이후 예정은 그 달이 되면 더해짐) · 지급연차 = 근속연수표.
// 년차 = 기준일부터 꽉 채운 햇수(이람 22.07.01 → 26.07.01부터 4년차 — 사용자 확인). 1~2년차 15 … 21년차 이상 25, 첫 해(0년)는 리셋 안 함.
export const leaveByYears = (y) => Math.min(25, 15 + Math.floor((Math.max(1, y) - 1) / 2));
export function leavePeriodStart(base, day) {
  if (!base || !/^\d{4}-\d{2}-\d{2}$/.test(base)) return null;
  const md = base.slice(5) === '02-29' ? '02-28' : base.slice(5);
  let y = Number(day.slice(0, 4));
  if (`${y}-${md}` > day) y -= 1;
  return y < Number(base.slice(0, 4)) ? base : `${y}-${md}`;
}
async function leaveBaseOf(env, staffId) {
  const r = await env.DB.prepare(`SELECT log_date FROM staff_leave_log WHERE staff_id=? AND log_type='base' AND cancelled_at IS NULL ORDER BY id DESC LIMIT 1`).bind(staffId).first();
  return r?.log_date || null;
}
async function applyLeaveReset(env, s) {
  const base = await leaveBaseOf(env, s.id);
  if (!base) return null;
  const today = new Date(Date.now() + 9 * 3600 * 1e3).toISOString().slice(0, 10);
  const ps = leavePeriodStart(base, today);
  const years = Number(ps.slice(0, 4)) - Number(base.slice(0, 4));
  if (years < 1) return base;
  const done = await env.DB.prepare(`SELECT 1 FROM staff_leave_log WHERE staff_id=? AND log_type='reset' AND log_date=? AND cancelled_at IS NULL`).bind(s.id, ps).first();
  if (done) return base;
  const monthEnd = kstCurrentMonth() + '-31';
  const cnt = await env.DB.prepare(`SELECT count(*) AS n FROM staff_attendance WHERE staff_id=? AND attendance='\uC5F0\uCC28' AND work_date BETWEEN ? AND ?`).bind(s.id, ps, monthEnd).first();
  const cur = await env.DB.prepare(`SELECT total_leave, used_leave FROM staff WHERE id=?`).bind(s.id).first();
  const total = leaveByYears(years), used = Number(cnt?.n || 0);
  const ins = await env.DB.prepare(`INSERT INTO staff_leave_log (staff_id, log_type, log_date, amount, before_total, after_total, before_used, after_used, after_remain, reason, editor)
    SELECT ?, 'reset', ?, NULL, ?, ?, ?, ?, ?, ?, '\uC2DC\uC2A4\uD15C' WHERE NOT EXISTS (SELECT 1 FROM staff_leave_log WHERE staff_id=? AND log_type='reset' AND log_date=? AND cancelled_at IS NULL)`)
    .bind(s.id, ps, Number(cur?.total_leave || 0), total, Number(cur?.used_leave || 0), used, total - used, `\uAE30\uC900\uC77C \uB9AC\uC14B \u00B7 ${years}\uB144\uCC28`, s.id, ps).run();
  if (ins.meta?.changes) {
    await env.DB.prepare(`UPDATE staff SET total_leave=?, used_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(total, used, s.id).run();
    s.total_leave = total; s.used_leave = used;
  }
  return base;
}
staff.get("/list", async (c) => {
  const includeRetired = c.req.query("include_retired") === "1";
  const rows = (await c.env.DB.prepare(`SELECT * FROM staff`).all()).results;
  const filtered = includeRetired ? rows : rows.filter((r) => r.status !== "retired");
  for (const s of filtered) {
    const newUsed = await backfillDueLeave(c.env, s);
    s.used_leave = newUsed;
    s.leave_base = await applyLeaveReset(c.env, s);
    if (s.leave_base) { const t = new Date(Date.now() + 9 * 3600 * 1e3).toISOString().slice(0, 10); s.leave_period = leavePeriodStart(s.leave_base, t); }
  }
  const sorted = sortStaff(filtered).map((s) => ({
    ...s,
    remain_leave: remainLeave(s.total_leave, s.used_leave)
  }));
  return c.json(sorted);
});
staff.get("/leave-dates", async (c) => {
  const year = String(c.req.query("year") || "").match(/^\d{4}$/) ? c.req.query("year") : String((/* @__PURE__ */ new Date()).getFullYear());
  const from = `${Number(year) - 1}-01-01`, to = `${year}-12-31`; // 기준일 기간이 앞 해에서 시작할 수 있어 앞 해도 같이(화면이 기간으로 순번을 셈)
  const rows = (await c.env.DB.prepare(
    `SELECT staff_id, work_date, memo FROM staff_attendance WHERE attendance='\uC5F0\uCC28' AND work_date BETWEEN ? AND ? ORDER BY staff_id, work_date`
  ).bind(from, to).all()).results;
  const byStaff = {}, marks = {};
  for (const r of rows) {
    (byStaff[r.staff_id] = byStaff[r.staff_id] || []).push(r.work_date);
    // 직원연차 화면용: 예전 앱 순번 표기(memo '예전 앱 표기 7/17')를 함께 준다
    (marks[r.staff_id] = marks[r.staff_id] || []).push({ date: r.work_date, memo: r.memo || null });
  }
  const bases = {};
  for (const r of (await c.env.DB.prepare(`SELECT staff_id, log_date FROM staff_leave_log WHERE log_type='base' AND cancelled_at IS NULL ORDER BY id`).all()).results || []) bases[r.staff_id] = r.log_date;
  return c.json({ year, leave_dates: byStaff, leave_marks: marks, leave_bases: bases });
});
staff.get("/month", async (c) => {
  const staffId = Number(c.req.query("staff_id"));
  const month = c.req.query("month");
  if (!staffId || !month) return c.json({ error: "\uC9C1\uC6D0\uACFC \uC6D4\uC744 \uC9C0\uC815\uD558\uC138\uC694" }, 400);
  const from = month + "-01";
  const to = month + "-31";
  await syncBookManaged(c.env.DB, from, to); // 예약표 → 당일 관리 수(2026-12-01)
  const att = (await c.env.DB.prepare(
    `SELECT * FROM staff_attendance WHERE staff_id=? AND work_date BETWEEN ? AND ? ORDER BY work_date`
  ).bind(staffId, from, to).all()).results;
  const days = (await c.env.DB.prepare(
    `SELECT * FROM staff_day_status WHERE work_date BETWEEN ? AND ?`
  ).bind(from, to).all()).results;
  const leaderForMonth = await c.env.DB.prepare(`SELECT * FROM staff WHERE is_leader=1 LIMIT 1`).first();
  const leaderAttMonth = {};
  if (leaderForMonth) {
    const lr = (await c.env.DB.prepare(
      `SELECT * FROM staff_attendance WHERE staff_id=? AND work_date BETWEEN ? AND ?`
    ).bind(leaderForMonth.id, from, to).all()).results;
    for (const r of lr) leaderAttMonth[r.work_date] = r;
  }
  const clinicOffSet = new Set(days.filter((d) => d.status === "clinic_off").map((d) => d.work_date));
  const leaderExcludedDates = [];
  const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  for (let d = 1; d <= lastDay; d++) {
    const ds = `${month}-${String(d).padStart(2, "0")}`;
    const ctx = leaderWorkContext(leaderAttMonth[ds] || null, ds, clinicOffSet.has(ds));
    if (!ctx.designatedEligible) leaderExcludedDates.push(ds);
  }
  let workDays = 0, totalMin = 0, mgSum = 0, mgCnt = 0;
  for (const r of att) {
    if (r.work_minutes != null) {
      workDays++;
      totalMin += r.work_minutes;
    }
    if (r.managed_count != null) {
      mgSum += r.managed_count;
      mgCnt++;
    }
  }
  const summary = {
    work_days: workDays,
    total_hours: totalMin > 0 ? Math.round(totalMin / 6) / 10 : null,
    // 1자리 시간
    avg_managed: mgCnt > 0 ? Math.round(mgSum / mgCnt * 10) / 10 : null
  };
  return c.json({ attendance: att, day_status: days, summary, leader_excluded_dates: leaderExcludedDates, book_linked: await bookLinkedDates(c.env.DB, from, to) });
});
staff.post("/attendance", async (c) => {
  const b = await c.req.json();
  const staffId = Number(b.staff_id);
  const workDate = String(b.work_date || "");
  const att = String(b.attendance || "");
  if (!staffId || !workDate || !att) return c.json({ error: "\uD544\uC218 \uAC12\uC774 \uB204\uB77D\uB418\uC5C8\uC2B5\uB2C8\uB2E4" }, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) return c.json({ error: "\uB0A0\uC9DC \uD615\uC2DD(YYYY-MM-DD)\uC774 \uC62C\uBC14\uB974\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4" }, 400);
  const badNum = (v) => v !== "" && v != null && !(Number.isFinite(Number(v)) && Number(v) >= 0);
  if (badNum(b.managed_count) || badNum(b.designated_count) || b.manual_adjust === 1 && badNum(b.work_minutes)) {
    return c.json({ error: "\uC778\uC6D0\xB7\uADFC\uBB34\uC2DC\uAC04\uC740 0 \uC774\uC0C1\uC758 \uC22B\uC790\uB85C \uC785\uB825\uD558\uC138\uC694" }, 400);
  }
  if (b.manual_adjust === 1 && b.work_minutes != null && b.work_minutes !== "") b.work_minutes = Number(b.work_minutes);
  const sf = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(staffId).first();
  if (!sf) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  if (sf.status === "retired" && sf.retire_date && workDate > sf.retire_date) {
    return c.json({ error: "\uD1F4\uC0AC\uC77C \uC774\uD6C4\uC5D0\uB294 \uC785\uB825\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 400);
  }
  const etcType = att === "\uAE30\uD0C0" ? b.etc_type || null : null;
  let etcDetail = att === "\uAE30\uD0C0" && etcType === "time" ? b.etc_detail || null : null;
  if (etcDetail && !ETC_TIME_DETAILS.includes(etcDetail)) etcDetail = null;
  const recordMode = att === "\uBBF8\uAE30\uB85D" && RECORD_MODES.includes(b.record_mode) ? b.record_mode : null;
  const manualAdjust = b.manual_adjust === 1 ? 1 : 0;
  if (manualAdjust === 1 && !b.adjust_reason) {
    return c.json({ error: "\uADFC\uBB34\uC2DC\uAC04 \uC218\uB3D9 \uBCF4\uC815 \uC2DC \uC0AC\uC720 \uC785\uB825\uC740 \uD544\uC218\uC785\uB2C8\uB2E4" }, 400);
  }
  const isTimeEtc = att === "\uAE30\uD0C0" && etcType === "time";
  const workMin = calcWorkMinutes({
    attendance: att,
    etc_type: etcType,
    start_time: b.start_time,
    end_time: b.end_time,
    manual_adjust: manualAdjust,
    work_minutes: b.work_minutes
  }, workDate);
  // 원본 보존(사용자 지정 2026-11-08): 상태를 바꿔도 이미 적힌 출퇴근시간·관리인원·지정환자수를 지우거나 0으로 바꾸지 않는다.
  // 입력할 수 없는 상태(휴무·연차·상담 등)에서는 새 값을 받지 않고 기존 값을 그대로 둔다. 성과 계산은 상태로 거른다.
  const prior = await c.env.DB.prepare(`SELECT managed_count, designated_count, start_time, end_time FROM staff_attendance WHERE staff_id=? AND work_date=?`).bind(staffId, workDate).first();
  const numOrNull = (v) => v !== "" && v != null ? Math.max(0, Number(v)) : null;
  // 풀상담일(팀장 '상담')에는 팀장·직원 모두 관리 인원을 새로 받지 않는다(사용자 지정 2026-11-08) — 기존 값은 보존
  const leaderRow = await c.env.DB.prepare(`SELECT id FROM staff WHERE is_leader=1 LIMIT 1`).first();
  const leaderDay = leaderRow ? await c.env.DB.prepare(`SELECT attendance, etc_type FROM staff_attendance WHERE staff_id=? AND work_date=?`).bind(leaderRow.id, workDate).first() : null;
  const fullConsultDay = att === "\uC0C1\uB2F4" && sf.is_leader === 1 || leaderDay?.attendance === "\uC0C1\uB2F4" && sf.is_leader !== 1;
  // 팀장이 휴무·연차 등으로 근무하지 않은 날에는 직원 관리 인원도 받지 않는다(0 처리). 팀장 근태가 아직 없으면 막지 않는다(입력 순서 때문)
  const leaderOff = sf.is_leader !== 1 && !!leaderDay && !(leaderDay.attendance === "\uC815\uC0C1\uADFC\uBB34" || leaderDay.attendance === "\uAE30\uD0C0" && leaderDay.etc_type === "time") && leaderDay.attendance !== "\uC0C1\uB2F4";
  // 빨간 날(일요일·공휴일·대체공휴일)은 병원 휴무(2026-11-11 사용자 '무조건'): 근무·성과 작성 대상이 아님 — 새 관리 인원·지정 환자 수는 받지 않고 기존 값만 보존
  const redDay = isRedDay(workDate);
  const allowMg = allowManagedInput(att, etcType) && !fullConsultDay && !leaderOff && !redDay;
  const managed = allowMg && b.managed_count !== undefined ? numOrNull(b.managed_count) : prior?.managed_count ?? null;
  const allowDg = allowDesignatedInput(att, etcType) && !redDay;
  const designated = allowDg && b.designated_count !== undefined ? numOrNull(b.designated_count) : prior?.designated_count ?? null;
  const workTime = att === "\uC815\uC0C1\uADFC\uBB34" || isTimeEtc;
  const startT = workTime ? b.start_time || null : prior?.start_time ?? null;
  const endT = workTime ? b.end_time || null : prior?.end_time ?? null;
  const partialStart = b.partial_start || null;
  const partialEnd = b.partial_end || null;
  const prev = await c.env.DB.prepare(
    `SELECT * FROM staff_attendance WHERE staff_id=? AND work_date=?`
  ).bind(staffId, workDate).first();
  const wasLeave = prev && prev.attendance === "\uC5F0\uCC28";
  const isLeave = att === "\uC5F0\uCC28";
  const leaveStmts = [];
  if (!wasLeave && isLeave) {
    if (isFutureMonthLeave(workDate)) {
      const hasPending = await c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM staff_leave_log
         WHERE staff_id=? AND log_date=? AND log_type='pending'`
      ).bind(staffId, workDate).first();
      if (Number(hasPending?.cnt || 0) === 0) {
        await c.env.DB.prepare(`INSERT INTO staff_leave_log
          (staff_id, log_type, log_date, amount, before_used, after_used, after_remain, reason, editor)
          VALUES (?,?,?,?,?,?,?,?,?)`).bind(
          staffId,
          "pending",
          workDate,
          0,
          sf.used_leave || 0,
          sf.used_leave || 0,
          remainLeave(sf.total_leave, sf.used_leave || 0),
          "\uBBF8\uB798\uC6D4 \uC5F0\uCC28 \uBBF8\uB9AC \uB4F1\uB85D(\uB3C4\uB798 \uC2DC \uC790\uB3D9 \uCC28\uAC10)",
          b.editor || "\uAD00\uB9AC\uC790"
        ).run();
      }
    } else {
      leaveStmts.push(
        c.env.DB.prepare(`UPDATE staff SET used_leave=used_leave+1, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND (SELECT COALESCE(SUM(amount),0) FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')) <= 0`).bind(staffId, staffId, workDate),
        c.env.DB.prepare(`INSERT INTO staff_leave_log
          (staff_id, log_type, log_date, amount, before_used, after_used, after_remain, editor)
          SELECT id, 'use', ?, 1, used_leave-1, used_leave, COALESCE(total_leave,0)-used_leave, ? FROM staff
          WHERE id=? AND (SELECT COALESCE(SUM(amount),0) FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')) <= 0`).bind(workDate, b.editor || "\uAD00\uB9AC\uC790", staffId, staffId, workDate)
      );
    }
  } else if (wasLeave && !isLeave) {
    const netRow = await c.env.DB.prepare(
      `SELECT COALESCE(SUM(amount),0) AS net FROM staff_leave_log
       WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')`
    ).bind(staffId, workDate).first();
    const net = Number(netRow?.net || 0);
    if (net > 0) {
      leaveStmts.push(
        c.env.DB.prepare(`UPDATE staff SET used_leave=MAX(0, used_leave-1), updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND (SELECT COALESCE(SUM(amount),0) FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')) > 0`).bind(staffId, staffId, workDate),
        c.env.DB.prepare(`INSERT INTO staff_leave_log
          (staff_id, log_type, log_date, amount, before_used, after_used, after_remain, reason, editor)
          SELECT id, 'revert', ?, -1, used_leave+1, used_leave, COALESCE(total_leave,0)-used_leave, '\uADFC\uD0DC \uC0C1\uD0DC \uBCC0\uACBD(\uC5F0\uCC28 \uD574\uC81C)', ? FROM staff
          WHERE id=? AND (SELECT COALESCE(SUM(amount),0) FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')) > 0`).bind(workDate, b.editor || "\uAD00\uB9AC\uC790", staffId, staffId, workDate)
      );
    } else {
      const pendingRow = await c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM staff_leave_log
         WHERE staff_id=? AND log_date=? AND log_type='pending'`
      ).bind(staffId, workDate).first();
      const hasPending = Number(pendingRow?.cnt || 0) > 0;
      if (hasPending) {
        await c.env.DB.prepare(
          `DELETE FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type='pending'`
        ).bind(staffId, workDate).run();
      } else if (!isFutureMonthLeave(workDate) && (sf.used_leave || 0) > 0) {
        const newUsed = Math.max(0, (sf.used_leave || 0) - 1);
        const remain = remainLeave(sf.total_leave, newUsed);
        await c.env.DB.prepare(`UPDATE staff SET used_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(newUsed, staffId).run();
        await c.env.DB.prepare(`INSERT INTO staff_leave_log
          (staff_id, log_type, log_date, amount, before_used, after_used, after_remain, reason, editor)
          VALUES (?,?,?,?,?,?,?,?,?)`).bind(staffId, "revert", workDate, -1, sf.used_leave || 0, newUsed, remain, "\uADFC\uD0DC \uC0C1\uD0DC \uBCC0\uACBD(\uC5F0\uCC28 \uD574\uC81C\xB7\uAE30\uC874 \uBC18\uC601\uBD84)", b.editor || "\uAD00\uB9AC\uC790").run();
      }
    }
  }
  const isDemo = b.is_demo === true || b.is_demo === 1 ? 1 : 0;
  await c.env.DB.batch([c.env.DB.prepare(`
    INSERT INTO staff_attendance
      (staff_id, work_date, attendance, etc_type, etc_detail, record_mode, start_time, end_time,
       work_minutes, manual_adjust, adjust_reason, managed_count, designated_count,
       partial_start, partial_end, memo, editor, is_demo, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(staff_id, work_date) DO UPDATE SET
      attendance=excluded.attendance, etc_type=excluded.etc_type, etc_detail=excluded.etc_detail,
      record_mode=excluded.record_mode,
      start_time=excluded.start_time, end_time=excluded.end_time, work_minutes=excluded.work_minutes,
      manual_adjust=excluded.manual_adjust, adjust_reason=excluded.adjust_reason,
      managed_count=excluded.managed_count, designated_count=excluded.designated_count,
      partial_start=excluded.partial_start, partial_end=excluded.partial_end,
      memo=excluded.memo, editor=excluded.editor, is_demo=excluded.is_demo, updated_at=CURRENT_TIMESTAMP
  `).bind(
    staffId,
    workDate,
    att,
    etcType,
    etcDetail,
    recordMode,
    startT,
    endT,
    workMin,
    manualAdjust,
    manualAdjust === 1 ? b.adjust_reason || null : null,
    managed,
    designated,
    partialStart,
    partialEnd,
    b.memo || null,
    b.editor || "\uAD00\uB9AC\uC790",
    isDemo
  ), ...leaveStmts]);
  await syncDailyPatients(c.env.DB, workDate);
  await syncBookManaged(c.env.DB, workDate, workDate); // 예약표에서 관리담당을 고른 날은 그 수가 당일 관리 수(2026-12-01)
  const updated = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(staffId).first();
  return c.json({
    ok: true,
    work_minutes: workMin,
    remain_leave: remainLeave(updated.total_leave, updated.used_leave),
    used_leave: updated.used_leave
  });
});
staff.post("/attendance/move", async (c) => {
  const b = await c.req.json();
  const staffId = Number(b.staff_id);
  const fromDate = String(b.from_date || "");
  const toDate = String(b.to_date || "");
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (!staffId || !dateRe.test(fromDate) || !dateRe.test(toDate)) {
    return c.json({ error: "\uC9C1\uC6D0/\uC6D0\uB798 \uB0A0\uC9DC/\uC774\uB3D9\uD560 \uB0A0\uC9DC\uB97C \uC62C\uBC14\uB974\uAC8C \uC9C0\uC815\uD558\uC138\uC694" }, 400);
  }
  if (fromDate === toDate) return c.json({ error: "\uAC19\uC740 \uB0A0\uC9DC\uB85C\uB294 \uC774\uB3D9\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 400);
  const sf = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(staffId).first();
  if (!sf) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  if (sf.status === "retired" && sf.retire_date && toDate > sf.retire_date) {
    return c.json({ error: "\uD1F4\uC0AC\uC77C \uC774\uD6C4\uB85C\uB294 \uC774\uB3D9\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 400);
  }
  const src = await c.env.DB.prepare(
    `SELECT * FROM staff_attendance WHERE staff_id=? AND work_date=?`
  ).bind(staffId, fromDate).first();
  if (!src) return c.json({ error: "\uC774\uB3D9\uD560 \uADFC\uD0DC \uAE30\uB85D\uC774 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  const dst = await c.env.DB.prepare(
    `SELECT id FROM staff_attendance WHERE staff_id=? AND work_date=?`
  ).bind(staffId, toDate).first();
  if (dst) return c.json({ error: "\uC774\uB3D9\uD560 \uB0A0\uC9DC\uC5D0 \uC774\uBBF8 \uADFC\uD0DC \uAE30\uB85D\uC774 \uC788\uC2B5\uB2C8\uB2E4" }, 409);
  await c.env.DB.prepare(
    `UPDATE staff_attendance SET work_date=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`
  ).bind(toDate, src.id).run();
  await c.env.DB.prepare(
    `UPDATE staff_leave_log SET log_date=? WHERE staff_id=? AND log_date=? AND log_type IN ('use','pending')`
  ).bind(toDate, staffId, fromDate).run();
  const updated = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(staffId).first();
  return c.json({
    ok: true,
    moved: { attendance: src.attendance, from: fromDate, to: toDate },
    remain_leave: remainLeave(updated.total_leave, updated.used_leave),
    used_leave: updated.used_leave
  });
});
staff.post("/day-status", async (c) => {
  const b = await c.req.json();
  const workDate = String(b.work_date || "");
  if (!workDate) return c.json({ error: "\uB0A0\uC9DC\uB97C \uC9C0\uC815\uD558\uC138\uC694" }, 400);
  if (b.clear) {
    await c.env.DB.prepare(`DELETE FROM staff_day_status WHERE work_date=?`).bind(workDate).run();
    return c.json({ ok: true, cleared: true });
  }
  await c.env.DB.prepare(`
    INSERT INTO staff_day_status (work_date, status, memo, updated_at)
    VALUES (?,?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(work_date) DO UPDATE SET status=excluded.status, memo=excluded.memo, updated_at=CURRENT_TIMESTAMP
  `).bind(workDate, b.status || "clinic_off", b.memo || null).run();
  return c.json({ ok: true });
});
staff.post("/add", async (c) => {
  const b = await c.req.json();
  if (!b.name || !b.hire_date) return c.json({ error: "\uC9C1\uC6D0 \uC774\uB984\uACFC \uC785\uC0AC\uC77C\uC790\uB294 \uD544\uC218\uC785\uB2C8\uB2E4" }, 400);
  const staffType = b.staff_type === "newbie" ? "newbie" : "regular";
  if (b.is_leader) {
    const lead = await c.env.DB.prepare(`SELECT id FROM staff WHERE is_leader=1 AND status != 'retired' LIMIT 1`).first();
    if (lead) return c.json({ error: "\uD300\uC7A5\uC740 \uC774\uBBF8 \uB4F1\uB85D\uB3FC \uC788\uC2B5\uB2C8\uB2E4" }, 409);
  }
  const totalLeave = staffType === "newbie" ? 0 : Number(b.total_leave) || 0;
  const usedLeave = staffType === "newbie" ? 0 : Number(b.used_leave) || 0;
  let personalColor = isHexColor(b.personal_color) ? b.personal_color.trim() : null;
  if (!personalColor) {
    const cnt = (await c.env.DB.prepare(`SELECT COUNT(*) as n FROM staff`).first())?.n || 0;
    personalColor = DEFAULT_COLOR_PALETTE[cnt % DEFAULT_COLOR_PALETTE.length];
  }
  const res = await c.env.DB.prepare(`
    INSERT INTO staff (name, position, is_leader, hire_date, status, staff_type, total_leave, used_leave, second_shift_count, memo, personal_color)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `).bind(
    b.name,
    b.position || "\uC9C1\uC6D0",
    b.is_leader ? 1 : 0,
    b.hire_date,
    "active",
    staffType,
    totalLeave,
    usedLeave,
    Number(b.second_shift_count) || 0,
    b.memo || null,
    personalColor
  ).run();
  return c.json({ ok: true, id: res.meta.last_row_id });
});
staff.post("/update/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json();
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!cur) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  const fields = ["name", "position", "hire_date", "total_leave", "used_leave", "second_shift_count", "memo", "personal_color"];
  const changes = {};
  for (const f of fields) {
    if (b[f] !== void 0 && String(b[f]) !== String(cur[f] ?? "")) {
      changes[f] = { before: cur[f], after: b[f] };
    }
  }
  const newColor = b.personal_color !== void 0 ? isHexColor(b.personal_color) ? b.personal_color.trim() : cur.personal_color : cur.personal_color;
  await c.env.DB.prepare(`
    UPDATE staff SET name=?, position=?, hire_date=?, total_leave=?, used_leave=?, second_shift_count=?, memo=?, personal_color=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).bind(
    b.name ?? cur.name,
    b.position ?? cur.position,
    b.hire_date ?? cur.hire_date,
    Number(b.total_leave ?? cur.total_leave),
    Number(b.used_leave ?? cur.used_leave),
    Number(b.second_shift_count ?? cur.second_shift_count),
    b.memo ?? cur.memo,
    newColor,
    id
  ).run();
  if (Object.keys(changes).length > 0) {
    await c.env.DB.prepare(`INSERT INTO staff_info_log (staff_id, changes, editor) VALUES (?,?,?)`).bind(id, JSON.stringify(changes), b.editor || "\uAD00\uB9AC\uC790").run();
  }
  const updated = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  return c.json({ ok: true, remain_leave: remainLeave(updated.total_leave, updated.used_leave) });
});
staff.post("/leave-adjust/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json();
  if (!b.reason) return c.json({ error: "\uC218\uC815 \uC0AC\uC720 \uC120\uD0DD\uC740 \uD544\uC218\uC785\uB2C8\uB2E4" }, 400);
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!cur) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  const newTotal = b.total_leave != null ? Number(b.total_leave) : cur.total_leave;
  const newUsed = b.used_leave != null ? Number(b.used_leave) : cur.used_leave;
  const remain = remainLeave(newTotal, newUsed);
  await c.env.DB.prepare(`UPDATE staff SET total_leave=?, used_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(newTotal, newUsed, id).run();
  await c.env.DB.prepare(`INSERT INTO staff_leave_log
    (staff_id, log_type, before_total, after_total, before_used, after_used, after_remain, reason, memo, editor)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(id, "adjust", cur.total_leave, newTotal, cur.used_leave, newUsed, remain, b.reason, b.memo || null, b.editor || "\uAD00\uB9AC\uC790").run();
  return c.json({ ok: true, total_leave: newTotal, used_leave: newUsed, remain_leave: remain });
});
staff.post("/leave-grant/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json();
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!cur) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  if (b.action === "convert") {
    const newTotal2 = b.total_leave != null ? Number(b.total_leave) : 15;
    const remain2 = remainLeave(newTotal2, cur.used_leave);
    await c.env.DB.prepare(`UPDATE staff SET total_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(newTotal2, id).run();
    await c.env.DB.prepare(`INSERT INTO staff_leave_log
      (staff_id, log_type, before_total, after_total, after_remain, reason, memo, editor)
      VALUES (?,?,?,?,?,?,?,?)`).bind(id, "convert", cur.total_leave, newTotal2, remain2, "\uC815\uC9C1\uC6D0 \uC5F0\uCC28 \uAE30\uC900 \uC804\uD658", b.memo || null, b.editor || "\uAD00\uB9AC\uC790").run();
    return c.json({ ok: true, total_leave: newTotal2, remain_leave: remain2 });
  }
  if (b.approve === false) {
    await c.env.DB.prepare(`INSERT INTO staff_leave_log
      (staff_id, log_type, amount, before_total, after_total, reason, editor)
      VALUES (?,?,?,?,?,?,?)`).bind(id, "grant", 0, cur.total_leave, cur.total_leave, b.reason || "\uB2F9\uC6D4 \uC5F0\uCC28 \uBC1C\uC0DD \uC5C6\uC74C", b.editor || "\uAD00\uB9AC\uC790").run();
    return c.json({ ok: true, total_leave: cur.total_leave });
  }
  const newTotal = (cur.total_leave || 0) + 1;
  const remain = remainLeave(newTotal, cur.used_leave);
  await c.env.DB.prepare(`UPDATE staff SET total_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(newTotal, id).run();
  await c.env.DB.prepare(`INSERT INTO staff_leave_log
    (staff_id, log_type, amount, before_total, after_total, after_remain, reason, editor)
    VALUES (?,?,?,?,?,?,?,?)`).bind(id, "grant", 1, cur.total_leave, newTotal, remain, "\uC6D4 \uC5F0\uCC28 \uBC1C\uC0DD \uC9C0\uAE09 \uC2B9\uC778", b.editor || "\uAD00\uB9AC\uC790").run();
  return c.json({ ok: true, total_leave: newTotal, remain_leave: remain });
});
// 수동 수정 기록 지우기(2026-11-19 사용자 '잘못 누름, 삭제하는 방법 없나'): '수동 수정'(adjust) 기록만. 그 수정으로 지급·사용연차가 바뀌었으면 수정 전 값으로 되돌리고 기록을 지운다.
// 그 뒤에 연차가 또 바뀌었으면(지금 값 ≠ 그 수정의 결과) 되돌리면 꼬이므로 막음. 숫자를 안 바꾼 수정은 기록만 지움.
staff.post("/leave-log-delete/:log_id", async (c) => {
  const log = await c.env.DB.prepare(`SELECT * FROM staff_leave_log WHERE id=?`).bind(Number(c.req.param("log_id"))).first();
  if (!log) return c.json({ error: "\uAE30\uB85D\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC5B4\uC694" }, 404);
  if (log.log_type !== "adjust") return c.json({ error: "\uC218\uB3D9 \uC218\uC815 \uAE30\uB85D\uB9CC \uC9C0\uC6B8 \uC218 \uC788\uC5B4\uC694" }, 400);
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(log.staff_id).first();
  const changed = log.before_total !== log.after_total || log.before_used !== log.after_used;
  if (changed) {
    if (!cur || cur.total_leave !== log.after_total || cur.used_leave !== log.after_used) return c.json({ error: "\uADF8 \uB4A4\uC5D0 \uC5F0\uCC28\uAC00 \uB610 \uBC14\uB00C\uC5B4\uC11C \uC9C0\uC6B8 \uC218 \uC5C6\uC5B4\uC694. \uC5F0\uCC28 \uC218\uC815\uC73C\uB85C \uB9DE\uCDB0 \uC8FC\uC138\uC694." }, 409);
    await c.env.DB.prepare(`UPDATE staff SET total_leave=?, used_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(log.before_total, log.before_used, log.staff_id).run();
  }
  await c.env.DB.prepare(`DELETE FROM staff_leave_log WHERE id=?`).bind(log.id).run();
  return c.json({ ok: true, reverted: changed });
});
// ── 연차 기록 수정·취소(2026-11-20 사용자 지정) ──
// 기록은 지우지 않는다: 고친 기록은 바뀐 값, 취소한 기록은 취소 표시(cancelled_at·cancel_reason), 그리고 '정정'(fix) 줄 하나(변경 전후 지급·사용·잔여, 사유).
// 지급연차·사용연차는 지금 값에 차이만 더하고 빼서(뒤 기록은 그대로) 잔여연차 = 지급 − 사용이 저절로 다시 계산된다. 0보다 적어지면 막음. 취소된 기록·정정 줄은 다시 고칠 수 없음.
// 연차 사용은 직원스케줄의 '연차'와 한 몸이라 화면이 먼저 스케줄을 바꾸고(같은 POST /attendance 길) 여기서는 표시·연결만(use-cancel / use-move).
const leaveDelta = (l) => {
  if (l.log_type === "pending") return { dT: 0, dU: 0 };
  const n = (v) => (v == null ? null : Number(v));
  const dT = n(l.after_total) != null && n(l.before_total) != null ? n(l.after_total) - n(l.before_total) : (l.log_type === "grant" ? Number(l.amount || 0) : 0);
  const dU = n(l.after_used) != null && n(l.before_used) != null ? n(l.after_used) - n(l.before_used) : (l.log_type === "use" || l.log_type === "revert" ? Number(l.amount || 0) : 0);
  return { dT, dU };
};
const kstDay = () => new Date(Date.now() + 9 * 3600 * 1e3).toISOString().slice(0, 10);
const mdOf = (d) => `${Number(String(d).slice(5, 7))}/${Number(String(d).slice(8, 10))}`;
const okDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
staff.post("/leave-fix/:log_id", async (c) => {
  const db = c.env.DB, b = await c.req.json();
  const reason = String(b.reason || "").trim();
  if (!reason) return c.json({ error: "사유를 적어 주세요" }, 400);
  const log = await db.prepare(`SELECT * FROM staff_leave_log WHERE id=?`).bind(Number(c.req.param("log_id"))).first();
  if (!log) return c.json({ error: "기록을 찾을 수 없어요" }, 404);
  if (log.cancelled_at) return c.json({ error: "취소된 기록은 고칠 수 없어요" }, 409);
  const cur = await db.prepare(`SELECT * FROM staff WHERE id=?`).bind(log.staff_id).first();
  if (!cur) return c.json({ error: "직원을 찾을 수 없어요" }, 404);
  const T = Number(cur.total_leave || 0), U = Number(cur.used_leave || 0);
  const act = String(b.action || "");
  let nT = T, nU = U, memo = "", logUpd = null, cancel = false;
  if (log.log_type === "grant" && Number(log.amount || 0) > 0) {
    const amt = Number(log.amount), od = log.log_date || String(log.created_at || "").slice(0, 10);
    if (act === "cancel") { nT = T - amt; cancel = true; memo = `연차 지급 취소 · ${mdOf(od)} ${amt}일`; }
    else if (act === "edit") {
      const na = Number(b.amount), nd = b.date || od;
      if (!Number.isInteger(na) || na < 1 || na > 30) return c.json({ error: "지급일수를 확인해 주세요" }, 400);
      if (!okDay(nd)) return c.json({ error: "지급일을 확인해 주세요" }, 400);
      if (na === amt && nd === od) return c.json({ error: "바뀐 것이 없어요" }, 400);
      nT = T + (na - amt);
      memo = "연차 지급 수정 · " + [nd !== od ? `지급일 ${mdOf(od)} → ${mdOf(nd)}` : "", na !== amt ? `지급일수 ${amt} → ${na}` : ""].filter(Boolean).join(" · ");
      logUpd = db.prepare(`UPDATE staff_leave_log SET amount=?, log_date=? WHERE id=?`).bind(na, nd, log.id);
    } else return c.json({ error: "잘못된 요청이에요" }, 400);
  } else if (log.log_type === "adjust") {
    const { dT, dU } = leaveDelta(log);
    if (act === "cancel") { nT = T - dT; nU = U - dU; cancel = true; memo = "수동 수정 취소"; }
    else if (act === "edit") {
      const at = Number(b.total), au = Number(b.used);
      if (!Number.isInteger(at) || !Number.isInteger(au) || at < 0 || au < 0) return c.json({ error: "지급·사용연차를 확인해 주세요" }, 400);
      const ndT = at - Number(log.before_total ?? at), ndU = au - Number(log.before_used ?? au);
      if (ndT === dT && ndU === dU) return c.json({ error: "바뀐 것이 없어요" }, 400);
      nT = T + (ndT - dT); nU = U + (ndU - dU);
      memo = "수동 수정 정정 · " + [ndT !== dT ? `지급연차 ${log.after_total} → ${at}` : "", ndU !== dU ? `사용연차 ${log.after_used} → ${au}` : ""].filter(Boolean).join(" · ");
      logUpd = db.prepare(`UPDATE staff_leave_log SET after_total=?, after_used=?, after_remain=? WHERE id=?`).bind(at, au, at - au, log.id);
    } else return c.json({ error: "잘못된 요청이에요" }, 400);
  } else if (log.log_type === "use" && (act === "use-cancel" || act === "use-move")) {
    // 화면이 스케줄을 먼저 바꾼 뒤(연차 해제 → 서버가 '사용 되돌림'을 남김) 부른다. 그날이 아직 연차로 셈해져 있으면 막음.
    const net = await db.prepare(`SELECT COALESCE(SUM(amount),0) AS n FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type IN ('use','revert')`).bind(log.staff_id, log.log_date).first();
    if (Number(net?.n || 0) > 0) return c.json({ error: "그날 스케줄이 아직 연차예요" }, 409);
    if (act === "use-move" && !okDay(b.date)) return c.json({ error: "사용일을 확인해 주세요" }, 400);
    const rev = await db.prepare(`SELECT * FROM staff_leave_log WHERE staff_id=? AND log_date=? AND log_type='revert' AND id>? AND ref_id IS NULL ORDER BY id DESC LIMIT 1`).bind(log.staff_id, log.log_date, log.id).first();
    memo = act === "use-move" ? `연차 사용일 ${mdOf(log.log_date)} → ${mdOf(b.date)}` : `연차 사용 취소 · ${mdOf(log.log_date)}`;
    // 숫자는 스케줄 저장이 이미 바꿨다: 정정 줄의 '전'은 되돌림 전 값, '후'는 지금 값(사용일 수정은 같음)
    const bU = act === "use-move" ? U : rev ? Number(rev.before_used ?? U) : U;
    const ins = await db.prepare(`INSERT INTO staff_leave_log (staff_id, log_type, log_date, amount, before_total, after_total, before_used, after_used, after_remain, reason, memo, editor, ref_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(log.staff_id, "fix", kstDay(), 0, T, T, bU, U, T - U, reason, memo, "관리자", log.id).run();
    const fixId = ins.meta?.last_row_id ?? log.id;
    await db.batch([
      db.prepare(`UPDATE staff_leave_log SET cancelled_at=?, cancel_reason=? WHERE id=?`).bind(kstDay(), act === "use-move" ? `사용일 수정 · ${reason}` : reason, log.id),
      ...(rev ? [db.prepare(`UPDATE staff_leave_log SET ref_id=? WHERE id=?`).bind(fixId, rev.id)] : []),
    ]);
    return c.json({ ok: true, total_leave: T, used_leave: U, remain_leave: T - U });
  } else return c.json({ error: "이 기록은 고칠 수 없어요" }, 400);
  if (nT < 0 || nU < 0) return c.json({ error: "지급·사용연차가 0보다 적어져요" }, 409);
  if (nT - nU < 0 && nT - nU < T - U) return c.json({ error: "잔여연차가 0보다 적어져요" }, 409);
  await db.batch([
    db.prepare(`UPDATE staff SET total_leave=?, used_leave=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND total_leave=? AND used_leave=?`).bind(nT, nU, log.staff_id, T, U),
    ...(logUpd ? [logUpd] : []),
    ...(cancel ? [db.prepare(`UPDATE staff_leave_log SET cancelled_at=?, cancel_reason=? WHERE id=?`).bind(kstDay(), reason, log.id)] : []),
    db.prepare(`INSERT INTO staff_leave_log (staff_id, log_type, log_date, amount, before_total, after_total, before_used, after_used, after_remain, reason, memo, editor, ref_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(log.staff_id, "fix", kstDay(), 0, T, nT, U, nU, nT - nU, reason, memo, "관리자", log.id),
  ]);
  return c.json({ ok: true, total_leave: nT, used_leave: nU, remain_leave: nT - nU });
});
// 연차 이력: 줄마다 지금 기준 잔여연차(remain_now = 지금 잔여 − 그 뒤 기록들의 증감)와 고칠 수 있는지(can_fix)를 붙여 보낸다.
// 앞 기록을 고치면 뒤 줄 잔여연차도 이 계산으로 함께 바뀐다.
staff.post("/leave-base/:id", async (c) => {
  const id = Number(c.req.param("id")), b = await c.req.json();
  const date = String(b.date || "");
  if (!okDay(date)) return c.json({ error: "\uB0A0\uC9DC\uB97C \uACE8\uB77C \uC8FC\uC138\uC694" }, 400);
  if (date > kstDay()) return c.json({ error: "\uC624\uB298 \uB4A4 \uB0A0\uC9DC\uB294 \uC548 \uB3FC\uC694" }, 400);
  const s = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!s) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  const old = await leaveBaseOf(c.env, id);
  if (old === date) return c.json({ ok: true, base: date });
  // 기준일을 바꾸면 그 기준으로 다시 리셋(예전 기준의 리셋 줄은 취소 표시만, 지우지 않음)
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE staff_leave_log SET cancelled_at=?, cancel_reason='\uAE30\uC900\uC77C \uBCC0\uACBD' WHERE staff_id=? AND log_type IN ('base','reset') AND cancelled_at IS NULL`).bind(kstDay(), id),
    c.env.DB.prepare(`INSERT INTO staff_leave_log (staff_id, log_type, log_date, reason, editor) VALUES (?, 'base', ?, ?, ?)`).bind(id, date, old ? `\uAE30\uC900\uC77C ${old} \u2192 ${date}` : '\uAE30\uC900\uC77C', b.editor || '\uAD00\uB9AC\uC790'),
  ]);
  await applyLeaveReset(c.env, s);
  return c.json({ ok: true, base: date });
});
staff.get("/leave-log/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const logs = (await c.env.DB.prepare(
    `SELECT * FROM staff_leave_log WHERE staff_id=? ORDER BY created_at DESC, id DESC`
  ).bind(id).all()).results;
  const sf = await c.env.DB.prepare(`SELECT total_leave, used_leave FROM staff WHERE id=?`).bind(id).first();
  let remain = Number(sf?.total_leave || 0) - Number(sf?.used_leave || 0);
  const net = {}, lastUse = {};
  for (const l of logs) if (l.log_type === "use" || l.log_type === "revert") {
    net[l.log_date] = (net[l.log_date] || 0) + Number(l.amount || 0);
    if (l.log_type === "use" && lastUse[l.log_date] == null && !l.cancelled_at) lastUse[l.log_date] = l.id;
  }
  for (const l of logs) {
    l.remain_now = remain;
    const { dT, dU } = leaveDelta(l);
    remain -= dT - dU;
    l.can_fix = !l.cancelled_at && ((l.log_type === "grant" && Number(l.amount || 0) > 0) || l.log_type === "adjust"
      || (l.log_type === "use" && net[l.log_date] > 0 && lastUse[l.log_date] === l.id && !isFutureMonthLeave(l.log_date)));
  }
  return c.json(logs);
});
staff.get("/info-log/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const logs = (await c.env.DB.prepare(
    `SELECT * FROM staff_info_log WHERE staff_id=? ORDER BY created_at DESC, id DESC`
  ).bind(id).all()).results;
  return c.json(logs);
});
staff.post("/retire/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json();
  if (!b.retire_date) return c.json({ error: "\uD1F4\uC0AC\uC77C\uC790\uB294 \uD544\uC218\uC785\uB2C8\uB2E4" }, 400);
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!cur) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  await c.env.DB.prepare(`UPDATE staff SET status='retired', retire_date=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(b.retire_date, id).run();
  await c.env.DB.prepare(`INSERT INTO staff_info_log (staff_id, changes, editor) VALUES (?,?,?)`).bind(id, JSON.stringify({ retire: { before: cur.status, after: "retired", retire_date: b.retire_date } }), b.editor || "\uAD00\uB9AC\uC790").run();
  return c.json({ ok: true });
});
staff.post("/restore/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const b = await c.req.json();
  const cur = await c.env.DB.prepare(`SELECT * FROM staff WHERE id=?`).bind(id).first();
  if (!cur) return c.json({ error: "\uC9C1\uC6D0\uC744 \uCC3E\uC744 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4" }, 404);
  await c.env.DB.prepare(`UPDATE staff SET status='active', retire_date=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?`).bind(id).run();
  await c.env.DB.prepare(`INSERT INTO staff_info_log (staff_id, changes, editor) VALUES (?,?,?)`).bind(id, JSON.stringify({ restore: { before: "retired", after: "active" } }), b.editor || "\uAD00\uB9AC\uC790").run();
  return c.json({ ok: true });
});
staff.get("/performance", async (c) => {
  const month = c.req.query("month");
  const includeRetired = c.req.query("include_retired") === "1";
  if (!month) return c.json({ error: "\uC6D4\uC744 \uC9C0\uC815\uD558\uC138\uC694" }, 400);
  // 2026-12-12 사용자 '중간 집계는 전월 같은 기간과 비교': to=YYYY-MM-DD(그 달 안)를 주면 그 날까지만
  const toQ = c.req.query("to") || "";
  const from = month + "-01", to = /^\d{4}-\d{2}-\d{2}$/.test(toQ) && toQ.startsWith(month) ? toQ : month + "-31";
  await syncBookManaged(c.env.DB, from, to); // 예약표 → 당일 관리 수(2026-12-01)
  const leader = await c.env.DB.prepare(`SELECT * FROM staff WHERE is_leader=1 LIMIT 1`).first();
  const leaderAtt = {};
  if (leader) {
    const rows = (await c.env.DB.prepare(
      `SELECT * FROM staff_attendance WHERE staff_id=? AND work_date BETWEEN ? AND ?`
    ).bind(leader.id, from, to).all()).results;
    for (const r of rows) leaderAtt[r.work_date] = r;
  }
  const clinicOffRows = (await c.env.DB.prepare(
    `SELECT work_date FROM staff_day_status WHERE status='clinic_off' AND work_date BETWEEN ? AND ?`
  ).bind(from, to).all()).results;
  const clinicOff = new Set(clinicOffRows.map((r) => r.work_date));
  // 빨간 날은 무조건 병원 휴무(2026-11-11 사용자): 근무·성과에서 빼고 사유 '휴일'
  for (let d = new Date(from + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= to && d.toISOString().slice(0, 7) === month; d.setUTCDate(d.getUTCDate() + 1)) { const k = d.toISOString().slice(0, 10); if (isRedDay(k)) clinicOff.add(k); }
  const isFullConsultDay = (date) => leaderAtt[date]?.attendance === "\uC0C1\uB2F4";
  // 팀장 그날 상태 이름(성과 확인 사유에 그대로 보여 줌)
  const leaderLabel = (date) => {
    const l = leaderAtt[date];
    if (clinicOff.has(date)) return isRedDay(date) ? "휴일" : "병원휴무일";
    if (!l) return "팀장 근태 미입력";
    if (l.attendance === "기타" && l.etc_type === "time") return l.etc_detail === "2시 출근" ? "팀장 2출" : "팀장 출퇴근 기타";
    if (l.attendance === "공휴일") return "팀장 휴일";
    return "팀장 " + l.attendance;
  };
  const ctxCache = {};
  const ctxOf = (date) => {
    if (!ctxCache[date]) ctxCache[date] = leaderWorkContext(leaderAtt[date] || null, date, clinicOff.has(date));
    return ctxCache[date];
  };
  const staffRows = (await c.env.DB.prepare(`SELECT * FROM staff`).all()).results;
  const monthEnd = to, monthStart = from;
  const allAttRows = (await c.env.DB.prepare(
    `SELECT * FROM staff_attendance WHERE work_date BETWEEN ? AND ? ORDER BY work_date`
  ).bind(from, to).all()).results;
  const attByStaff = {};
  for (const r of allAttRows) {
    if (!attByStaff[r.staff_id]) attByStaff[r.staff_id] = [];
    attByStaff[r.staff_id].push(r);
  }
  // 성과 미작성일(2026-11-12 사용자 지정): 팀장이 출근한 날(정상근무·출퇴근 기타)인데 그날 근무한 팀장·직원 모두의 당일 관리 수가 비었거나 0명이면
  // 그 날짜는 성과를 적지 않은 날로 본다 — 지정 환자 수는 적힌 대로 집계하고, 당일 관리 수와 근무시간(근무일수·실근무시간·시간당 관리 수)은 팀장·직원 모두 집계에서 뺀다.
  // 한 명이라도 1명 이상 적었으면 미작성일이 아니다. 병원 휴무·풀상담일은 기존 사유를 그대로 쓴다.
  const worksOwn = (r) => r.attendance === "정상근무" || r.attendance === "기타" && r.etc_type === "time";
  const attByDate = {};
  for (const r of allAttRows) (attByDate[r.work_date] || (attByDate[r.work_date] = [])).push(r);
  const unwrittenDays = new Set();
  for (const [d, rows] of Object.entries(attByDate)) {
    if (clinicOff.has(d) || isFullConsultDay(d)) continue;
    const l = leaderAtt[d];
    if (!l || !worksOwn(l)) continue;
    const workers = rows.filter(worksOwn);
    if (workers.length && workers.every((r) => !(r.managed_count > 0))) unwrittenDays.add(d);
  }
  const result = [];
  for (const s of staffRows) {
    const hiredBefore = !s.hire_date || s.hire_date <= monthEnd;
    const notRetiredBeforeMonth = s.status !== "retired" || !s.retire_date || s.retire_date >= monthStart;
    const wasActive = hiredBefore && notRetiredBeforeMonth;
    if (!wasActive) continue;
    if (s.status === "retired" && !includeRetired && (!s.retire_date || s.retire_date < monthStart)) continue;
    const att = attByStaff[s.id] || [];
    const isLeaderSelf = s.is_leader === 1;
    let workDays = 0, totalMin = 0, totalMgSum = 0, totalMgCnt = 0, dgSum = 0, dgCnt = 0, leaveUsed = 0, rateMg = 0, rateDg = 0;
    const mgDates = []; // 관리 수가 집계에 들어간 날(보고서 기록일수 = 직원 모두의 이 날짜를 겹치지 않게 센 수, 2026-12-12 사용자)

    let consultCount = 0;
    const exclusions = [];
    let satOffCount = 0;
    let earlyLeaveCount = 0;
    let unpaidCount = 0;
    for (const r of att) {
      if (r.attendance === "\uC5F0\uCC28") leaveUsed++;
      if (r.attendance === "\uC0C1\uB2F4") consultCount++;
      {
        const dow = (/* @__PURE__ */ new Date(r.work_date + "T00:00:00Z")).getUTCDay();
        if (dow === 6 && (r.attendance === "\uC5F0\uCC28" || r.attendance === "\uD734\uBB34")) satOffCount++;
        if (r.attendance === "\uAE30\uD0C0" && r.etc_type === "time" && r.etc_detail === "\uC870\uD1F4") earlyLeaveCount++;
        if (r.attendance === "\uAE30\uD0C0" && r.etc_type === "unpaid") unpaidCount++;
      }
      const ctx = isLeaderSelf ? (() => {
        if (clinicOff.has(r.work_date)) return { intervals: [], designatedEligible: false };
        const a = r.attendance;
        const eligible2 = a === "\uC815\uC0C1\uADFC\uBB34" || a === "\uAE30\uD0C0" && r.etc_type === "time";
        return eligible2 ? { intervals: [DAY_FULL], designatedEligible: true } : { intervals: [], designatedEligible: false };
      })() : ctxOf(r.work_date);
      const eligible = ctx.designatedEligible;
      {
        const a = r.attendance;
        const isUnpaidEtc = a === "\uAE30\uD0C0" && r.etc_type === "unpaid";
        const selfEligibleStatus = a === "\uC815\uC0C1\uADFC\uBB34" || a === "\uAE30\uD0C0" && r.etc_type === "time";
        let reason = null;
        if (isRedDay(r.work_date) && (selfEligibleStatus || a === "\uC0C1\uB2F4")) {
          reason = "휴일 · 병원 휴무";
        } else if (a === "\uC0C1\uB2F4") {
          reason = "\uC0C1\uB2F4 \uC81C\uC678";
        } else if (a === "\uBBF8\uAE30\uB85D") {
          reason = "\uBBF8\uAE30\uB85D \uD655\uC778 \uD544\uC694";
        } else if (isUnpaidEtc) {
          reason = "\uC131\uACFC \uC81C\uC678";
        } else if (selfEligibleStatus && !isLeaderSelf && !eligible) {
          // 성과는 팀장 기준(팀장만 관리): 팀장이 근무하지 않았거나 팀장 근태가 비면 그날 근무시간·관리수 0
          reason = leaderLabel(r.work_date) + " \u00B7 \uD300\uC7A5 \uAE30\uC900 \uC81C\uC678";
        } else if (selfEligibleStatus && unwrittenDays.has(r.work_date)) {
          reason = "성과 미작성일";
        } else if (selfEligibleStatus && !isLeaderSelf && eligible && leaderAtt[r.work_date]?.attendance === "\uAE30\uD0C0") {
          reason = leaderLabel(r.work_date) + " \u00B7 \uD300\uC7A5 \uADFC\uBB34\uC2DC\uAC04\uB9CC \uC778\uC815";
        }
        if (reason) exclusions.push({ date: r.work_date, reason });
      }
      if (eligible && r.work_minutes != null && !unwrittenDays.has(r.work_date)) {
        const ws = toMin(r.start_time), we = toMin(r.end_time);
        let creditedMin;
        if (isLeaderSelf) {
          creditedMin = r.work_minutes;
        } else if (ws != null && we != null && we > ws) {
          creditedMin = overlapMinutes([ws, we], ctx.intervals);
        } else {
          creditedMin = ctx.intervals.reduce((a, [ss, ee]) => a + (ee - ss), 0);
          creditedMin = Math.min(creditedMin, r.work_minutes);
        }
        if (creditedMin > 0) {
          workDays++;
          totalMin += creditedMin;
        }
      }
      const ownWork = r.attendance === "\uC815\uC0C1\uADFC\uBB34" || r.attendance === "\uAE30\uD0C0" && r.etc_type === "time";
      // 관리수 = 관리 인원(일반 + 본인 지정 환자 모두 포함, 사용자 지정 2026-11-10). 팀장이 근무한 날만(팀장 기준).
      // 지정 환자 수는 관리수에 이미 들어 있는 환자 중 본인 지정만 따로 적는 원장님 확인용 숫자 — 관리수·시간당·평균에 더하지 않는다.
      if (eligible && ownWork && !isFullConsultDay(r.work_date) && !unwrittenDays.has(r.work_date) && r.managed_count != null) {
        totalMgSum += r.managed_count;
        totalMgCnt++;
        mgDates.push(r.work_date);
        // 지정률 분모(2026-12-15 사용자): 지정 환자 수를 적은 날(0명 포함, 미입력 null 제외)의 관리 수 합 — 분자는 total_designated(표의 '지정 환자' 그대로).
        //   rate_designated = 같은 날들의 지정 환자 수(검증용 — 관리 수가 안 잡히는 상담·미기록 날의 지정 환자는 여기엔 없음)
        if (r.designated_count != null) { rateMg += r.managed_count; rateDg += r.designated_count; }
      }
      // 지정 환자 수 월 합계(원장님 확인용): 본인이 근무(정상근무·출퇴근 기타)했거나 상담한 날의 값. 풀상담일 값도 같은 칸에 합친다(2026-11-10 '풀상담 지정' 열 없앰).
      // 휴무·연차·휴일·병원휴무·미기록·무급 날의 보존된 값은 넣지 않는다
      // 미기록 날도 지정 환자 수는 따로 적을 수 있다(2026-11-11 사용자). 빨간 날(병원 휴무)은 넣지 않는다.
      const dgCounts = (ownWork || r.attendance === "\uC0C1\uB2F4" || r.attendance === "\uBBF8\uAE30\uB85D") && !isRedDay(r.work_date);
      if (dgCounts && r.designated_count != null) {
        dgSum += r.designated_count;
        dgCnt++;
      }
    }
    result.push({
      id: s.id,
      name: s.name,
      position: s.position,
      is_leader: s.is_leader,
      staff_type: s.staff_type,
      status: s.status,
      retire_date: s.retire_date,
      work_days: workDays,
      total_hours: totalMin > 0 ? Math.round(totalMin / 6) / 10 : null,
      // 시간당 관리수 = 관리수 합계 ÷ 실근무시간(팀장 근무시간과 겹친 시간). 팀장 2출 날은 관리 인원도 2시 이후만 적는다(사용자 지정 2026-11-08).
      //   관리인원 기록 일수(totalMgCnt)로 나누지 않는다(2026-08 확정) — 총근무시간이 0이면 계산하지 않음.
      avg_managed: totalMgCnt > 0 && totalMin > 0 ? Math.round(totalMgSum / (totalMin / 60) * 10) / 10 : null,
      // 관리수(지정 포함) = 관리 인원 합계(팀장 근무일만)
      total_managed: totalMgCnt > 0 ? totalMgSum : null,
      // 지정 환자 수 월 합계(원장님 확인용, 성과 계산과 무관)
      total_designated: dgCnt > 0 ? dgSum : null,
      avg_designated: dgCnt > 0 ? Math.round(dgSum / dgCnt * 10) / 10 : null,
      leave_used: leaveUsed,
      mg_dates: mgDates,
      // 일평균 관리 수 = 관리 수 ÷ 관리 수가 집계된 날(mg_days), 지정률 = total_designated ÷ rate_managed × 100 (2026-12-15 사용자, 표시용)
      mg_days: totalMgCnt,
      rate_managed: rateMg,
      rate_designated: rateDg,
      remain_leave: remainLeave(s.total_leave, s.used_leave),
      // 지급연차(화면 '지급연차' 표시용)
      total_leave: s.total_leave,
      // 사용연차 누적(표시 전용, 계산 로직과 무관): 달이 바뀌어도 유지·재계약 전까지 누적
      used_leave: s.used_leave,
      // 비고 표시용 메타 (성과 계산 로직과 무관): 해당 월 상담 일수
      consult_count: consultCount,
      // 화면/PDF 표시 전용 카운트 (계산 로직과 무관)
      sat_off_count: satOffCount,
      // 토요 휴무 N회 (토요일 연차/휴무)
      early_leave_count: earlyLeaveCount,
      // 조퇴 N회
      unpaid_count: unpaidCount,
      // 무급 N회
      // 성과 제외 사유(표시 전용, 계산 로직과 무관) — 날짜순
      exclusions: exclusions.slice().sort((a, b) => a.date.localeCompare(b.date))
    });
  }
  return c.json(sortStaff(result));
});


export async function handleStaff(request, env, url) {
  if (!env.INV_DB) return Response.json({ error: '직원 자료(예전 재고관리 DB)가 아직 연결되지 않았어요.', unavailable: true }, { status: 503 });
  try { await ensureInvSchema(env.INV_DB); const sub = url.pathname.slice('/api/staff'.length) || '/';
    if (sub === '/book' || sub.startsWith('/book/')) return await handleBook(request, env.INV_DB, sub, url); // 일일 예약표
    return await staff.handle(request, env, sub); }
  catch (e) {
    // 원인을 화면에서 바로 볼 수 있게(로그인한 직원에게만) DB 오류 문구와 예전 DB의 표 이름을 함께 돌려준다.
    let tables = [];
    try { tables = ((await env.INV_DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all()).results || []).map(r => r.name); } catch (t) { tables = ['(표 목록도 읽지 못함: ' + String(t?.message || t).slice(0, 120) + ')']; }
    return Response.json({ error: '직원 자료를 처리하지 못했어요.', detail: String(e?.message || e).slice(0, 300), tables: tables.slice(0, 80) }, { status: 500 });
  }
}
