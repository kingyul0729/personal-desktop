// 보고서 '피부관리 인원'(2027-01-02 사용자 손글씨 '팀장 근무 기준: 예약표 기준 / 팀장 휴무·연차·상담·기타: 총 피부관리 인원 = 한 달 기록',
// '휴무·연차·상담·기타 등으로 예약표 기록이 비어 있을 시 그날은 재고체크의 총 피부관리 인원으로 대체'). 날짜마다 한 곳에서만 세어 겹치지 않는다. 읽기만.
// - 팀장 근무일(정상근무·출퇴근 기타): 예약표 줄 수(예약 + 당일예약 + 신환, 취소 뺌 · 담당을 안 고른 줄도 셈).
//     예약표가 없던 날은 성과에 적은 관리 수, 그것도 없으면 재고체크. 담당을 아무도 안 고른 예약표가 성과에 직접 적은 수보다 적으면
//     (신환 한 줄만 더한 날 등) 성과 수 — 담당을 안 고른 날은 성과에 적은 값 그대로라는 bookSync 규칙과 같게.
// - 팀장이 근무하지 않은 날(휴무·연차·상담·미기록·무급 기타·근태 미입력): 재고체크 총 피부관리 인원. 안 적은 날만 예약표 줄 수.
// - 병원 휴무일(빨간 날·병원휴무·휴일)은 세지 않는다. 0명인 날은 날 수에 넣지 않는다.
import { isRedDay } from './redDays.js';

const works = r => !!r && (r.attendance === '정상근무' || (r.attendance === '기타' && r.etc_type === 'time'));

export async function carePatients(db, from, to) {
  try {
    const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results || [];
    const lead = await db.prepare(`SELECT id FROM staff WHERE is_leader = 1 LIMIT 1`).first();
    const closed = new Set((await all(`SELECT work_date FROM staff_day_status WHERE status = 'clinic_off' AND work_date BETWEEN ? AND ?`, from, to)).map(r => r.work_date));
    const days = new Map();
    const of = d => { if (!days.has(d)) days.set(d, { lead: null, perf: 0, book: 0, linked: 0, stock: 0 }); return days.get(d); };
    for (const r of await all(`SELECT staff_id, work_date, attendance, etc_type, managed_count FROM staff_attendance WHERE work_date BETWEEN ? AND ?`, from, to)) {
      const x = of(r.work_date);
      if (lead && r.staff_id === lead.id) x.lead = r;
      if (works(r)) x.perf += r.managed_count || 0;
    }
    for (const r of await all(`SELECT date, sum(cancelled = 0) AS n, count(staff_id) AS linked FROM staff_book WHERE date BETWEEN ? AND ? GROUP BY date`, from, to)) Object.assign(of(r.date), { book: r.n || 0, linked: r.linked });
    for (const r of await all(`SELECT date, patients FROM inv_daily WHERE patients > 0 AND date BETWEEN ? AND ?`, from, to)) of(r.date).stock = r.patients;
    let patients = 0, count = 0;
    for (const [d, x] of days) {
      if (closed.has(d) || isRedDay(d) || ['병원휴무', '공휴일'].includes(x.lead?.attendance)) continue;
      const n = works(x.lead) ? (x.linked ? x.book : Math.max(x.book, x.perf)) || x.stock : x.stock || x.book;
      if (n > 0) { patients += n; count++; }
    }
    return { patients, days: count };
  } catch { return null; }
}
