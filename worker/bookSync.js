// 예약표 → 성과 '당일 관리 수' 자동(2026-12-01 사용자 '숫자가 같아 보이게 연동 설정을 맞추자', 고른 안 '예약표 → 성과 자동').
// 예약표에서 관리담당을 한 줄이라도 고른 날은, 직원마다 그날 담당 줄 수(예약 + 당일예약 + 신환, 취소 뺌)가 그 직원의 당일 관리 수가 된다.
// 관리담당을 아무도 안 고른 날(예약표를 안 올린 날 포함)은 성과에서 직접 적은 값을 그대로 둔다. 지정 환자 수는 늘 직접 적는다.
// 성과 입력 규칙은 그대로: 본인이 정상근무·출퇴근 기타가 아니거나, 풀상담일, 팀장이 근무하지 않은 날(직원), 빨간 날은 바꾸지 않는다(기존 값 보존).
// 성과 계산(팀장 기준·미작성일 등)과 월말 '총 피부관리 인원'(성과 규칙)은 그대로 — 이 함수는 입력값만 맞춘다.
import { isRedDay } from './redDays.js';

const KINDS = `('book','day_book','day_care')`;
const working = r => r && (r.attendance === '정상근무' || (r.attendance === '기타' && r.etc_type === 'time'));

// from~to(YYYY-MM-DD) 사이 날짜를 맞춘다. 읽기 2~3번 + 바뀐 것만 batch 한 번. 바꾼 날짜 목록을 돌려준다.
export async function syncBookManaged(db, from, to) {
  const counts = (await db.prepare(`SELECT date, staff_id, sum(CASE WHEN cancelled = 0 AND kind IN ${KINDS} THEN 1 ELSE 0 END) AS n
    FROM staff_book WHERE date BETWEEN ? AND ? AND staff_id IS NOT NULL GROUP BY date, staff_id`).bind(from, to).all()).results || [];
  if (!counts.length) return [];
  const byDate = new Map();
  for (const r of counts) { if (!byDate.has(r.date)) byDate.set(r.date, new Map()); byDate.get(r.date).set(Number(r.staff_id), Number(r.n) || 0); }
  const leader = await db.prepare(`SELECT id FROM staff WHERE is_leader = 1 LIMIT 1`).first();
  const att = (await db.prepare(`SELECT staff_id, work_date, attendance, etc_type, managed_count FROM staff_attendance WHERE work_date BETWEEN ? AND ?`).bind(from, to).all()).results || [];
  const dayRows = new Map();
  for (const r of att) { if (!dayRows.has(r.work_date)) dayRows.set(r.work_date, []); dayRows.get(r.work_date).push(r); }
  const stmts = [], changed = [];
  for (const [date, per] of byDate) {
    if (isRedDay(date)) continue;
    const rows = dayRows.get(date) || [];
    const lead = leader ? rows.find(r => r.staff_id === leader.id) : null;
    const fullConsult = lead?.attendance === '상담';
    const leaderOff = !!lead && !working(lead) && !fullConsult;
    let dirty = false;
    for (const r of rows) {
      const isLeader = leader && r.staff_id === leader.id;
      if (!working(r) || fullConsult || (leaderOff && !isLeader)) continue;
      const n = per.get(r.staff_id) || 0;
      if (r.managed_count === n) continue;
      r.managed_count = n; dirty = true;
      stmts.push(db.prepare(`UPDATE staff_attendance SET managed_count = ?, updated_at = CURRENT_TIMESTAMP WHERE staff_id = ? AND work_date = ?`).bind(n, r.staff_id, date));
    }
    if (!dirty) continue;
    changed.push(date);
    // 일일재고 '총 피부관리 인원'도 성과 저장 때처럼 그날 관리 수 합으로(dailyPatientsAuto와 같은 기준)
    const filled = rows.filter(r => r.managed_count != null);
    if (filled.length) stmts.push(db.prepare(`INSERT INTO inv_daily (date, patients, updated_by, updated_at) VALUES (?, ?, '성과 입력', ?) ON CONFLICT(date) DO UPDATE SET patients = excluded.patients, updated_at = excluded.updated_at`)
      .bind(date, filled.reduce((s, r) => s + r.managed_count, 0), Date.now()));
  }
  if (stmts.length) await db.batch(stmts);
  return changed;
}

// 관리담당을 한 줄이라도 고른 날짜(성과 화면에서 그날 당일 관리 수 칸을 닫는 데 씀)
export async function bookLinkedDates(db, from, to) {
  return ((await db.prepare(`SELECT DISTINCT date FROM staff_book WHERE date BETWEEN ? AND ? AND staff_id IS NOT NULL ORDER BY date`).bind(from, to).all()).results || []).map(r => r.date);
}
