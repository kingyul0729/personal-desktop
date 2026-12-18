// 가격표 장마다 연결한 비용 비교(2026-12-19 사용자 — 아래 페이지 표시 바를 0.6초 길게 누르면 그 장의 프로그램과 비교할 수 있는 조합).
// 조합은 양방향 하나씩·3종 비교도 하나로(사용자 '각각 하나의 조합으로 관리'). 자료는 코드에 없음 — Claude가 파일
// {format:'dachaeum-compare-pairs', programs:[{key, label, cat, find}], combos:[{keys:[a, b] | [a, b, c], label?}], sheets:[{folder, sheet, keys}]}로 만들고
// [편집] '묶음 파일로 넣기'로 올림(/api/unit-prices?kind=pairs).
// label = 창에 보일 이름('스페셜 토닝 3'), cat = 프로그램 비교 탭, find = 등록 프로그램 이름을 찾는 낱말('스페셜 토닝 03').
export type CostProg = { key: string; label: string; cat: string; find: string };
export type CostImage = { name: string; label?: string };
export type CostCombo = { keys: string[]; label?: string; images?: CostImage[] };
export type CostSheet = { folder: string; sheet: string; keys: string[] };
export type CostData = { programs: CostProg[]; combos: CostCombo[]; sheets: CostSheet[] };
export type CostRow = { text: string; members: CostProg[]; label?: string; images?: CostImage[] };
export const EMPTY_COST: CostData = { programs: [], combos: [], sheets: [] };

// 띄어쓰기·대소문자·'01'의 앞 0은 무시
export const looseName = (s: string) => s.replace(/\s+/g, '').replace(/(^|\D)0+(\d)/g, '$1$2').toLowerCase();

// 길게 누른 장의 창: 프로그램이 하나인 장 = 위에 그 이름 한 번 + 줄마다 상대 이름(3종은 조합 이름),
// 여러 프로그램이 함께 있는 장(스킨부스터 3종 등) = 위 이름 없이 줄마다 조합 전체 이름(사용자 '3종이 한 페이지에 표시되는 경우에만 전체 명칭')
export function costMenu(data: CostData, folder: string, sheet: string): { title: string | null; rows: CostRow[] } {
  const f = looseName(folder), s = looseName(sheet);
  const here = data.sheets.find(x => looseName(x.folder) === f && looseName(x.sheet) === s);
  if (!here) return { title: null, rows: [] };
  const prog = (k: string) => data.programs.find(p => p.key === k);
  const mine = here.keys.filter(k => prog(k));
  const one = mine.length === 1 ? prog(mine[0])! : null;
  const rows: CostRow[] = [];
  for (const c of data.combos) {
    if (!c.keys.some(k => mine.includes(k))) continue;
    const members = c.keys.map(prog).filter((p): p is CostProg => !!p);
    if (members.length !== c.keys.length) continue;
    const full = c.label?.trim() || members.map(m => m.label).join(' ↔ ');
    const text = one && members.length === 2 ? members.find(m => m.key !== one.key)!.label : full;
    rows.push({ text, members, label: c.label?.trim() || undefined, images: c.images?.length ? c.images : undefined });
  }
  return { title: one ? one.label : null, rows };
}

// 이름 낱말로 등록 프로그램 찾기 — 낱말이 모두 든 것 중 정확히 같은 이름 → 원장님이 같은 것 → 가장 짧은 이름
export function pickProgram<T extends { id: string; name: string }>(list: T[], find: string, doc?: string | null): T | undefined {
  const parts = find.split(/\s+/).filter(Boolean);
  const words = parts.filter(w => !w.startsWith('-')).map(looseName), not = parts.filter(w => w.startsWith('-') && w.length > 1).map(w => looseName(w.slice(1)));
  const want = words.join(''); // '-낱말' = 그 낱말이 든 이름은 뺌(보톡스 -스킨)
  const hits = list.filter(p => { const n = looseName(p.name); return words.every(w => n.includes(w)) && !not.some(w => n.includes(w)); });
  if (!hits.length) return undefined;
  const exact = hits.find(p => looseName(p.name) === want);
  if (exact) return exact;
  const docOk = (p: T) => !doc || !/(대표|부원장)/.test(p.name) || p.name.includes(doc);
  return [...hits].sort((x, y) => Number(docOk(y)) - Number(docOk(x)) || x.name.length - y.name.length)[0];
}

// 가격표 이름에서 원장님 낱말(리프팅 대표·부원장 장)
export const docHint = (sheet: string) => (/부원장/.test(sheet) ? '부원장' : /대표/.test(sheet) ? '대표' : null);
