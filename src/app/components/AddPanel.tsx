import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search, X } from 'lucide-react';
import { pickItems, uniq } from '../programPick';
import { dupWith, type Add, type Prog } from '../addOns';
import { manwon as won } from '../eventCompare';

// 추가 시술 고르기(2026-12-11 사용자 03): 오른쪽에서 열리는 패널 — 위 검색 · 왼쪽 카테고리 · 오른쪽 그 카테고리 프로그램(등록된 옵션 = 줄마다) · 아래 고른 목록 · 합계 · 적용
// 모든 시술을 한꺼번에 보이지 않음: 검색어가 없으면 고른 카테고리만
const sv = (n: string) => n.replace(/\bS\s?[./]\s?V\b\.?/g, '서비스');
export function AddPanel({ pool, value, side, baseItems, resolve, onApply, onClose }: { pool: Prog[]; value: string[]; side: string; baseItems: Prog['items']; resolve: (p: Prog) => Add; onApply: (ids: string[]) => void; onClose: () => void }) {
  const [sel, setSel] = useState<string[]>(value);
  const [q, setQ] = useState('');
  const cats = useMemo(() => uniq(pool.map(p => p.category)), [pool]);
  const [cat, setCat] = useState(() => pool.find(p => p.id === value[0])?.category ?? cats[0] ?? '');
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const query = q.trim().replace(/\s+/g, '').toLowerCase();
  const shown = query ? pool.filter(p => p.name.replace(/\s+/g, '').toLowerCase().includes(query) || p.category.includes(q.trim())) : pool.filter(p => p.category === cat);
  // 시술 종류마다 묶음 머리(등록 옵션 — 횟수·샷·원장님 등은 줄마다 그대로)
  const items = pickItems(shown.map(p => ({ id: p.id, name: p.name })));
  const kinds = uniq(items.map(x => x.kind));
  const byId = new Map(pool.map(p => [p.id, p]));
  const picked = sel.map(id => byId.get(id)).filter((p): p is Prog => !!p).map(resolve);
  const total = picked.some(p => p.price == null) ? null : picked.reduce((s, p) => s + (p.price ?? 0), 0);
  const toggle = (id: string) => setSel(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));
  return createPortal(<>
    <div className="ap-scrim" onClick={onClose} />
    <aside className="ap-panel" role="dialog" aria-label="시술 추가">
      <div className="ap-head"><b>시술 추가</b><small>{side}</small><button type="button" aria-label="닫기" onClick={onClose}><X size={20} /></button></div>
      <label className="ap-search"><Search size={17} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="시술명 검색" /></label>
      <div className="ap-body">
        {query ? null : <nav className="ap-cats">{cats.map(c => <button key={c} type="button" className={c === cat ? 'is-on' : undefined} onClick={() => setCat(c)}>{c}</button>)}</nav>}
        <ul className="ap-list">
          {!items.length ? <li className="ap-empty">기록 없음</li> : kinds.map(k => <li key={k || '-'}>
            {kinds.length > 1 && k ? <div className="ap-kind">{k}</div> : null}
            <ul>{items.filter(x => x.kind === k).map(x => { const p = resolve(byId.get(x.id)!); const on = sel.includes(x.id); return <li key={x.id}><button type="button" className={on ? 'is-on' : undefined} aria-pressed={on} onClick={() => toggle(x.id)}>
              <span>{sv(p.name)}{query ? <small>{p.category}</small> : null}</span><em>{p.joint ? '병행 고객가 ' : ''}{won(p.price)}</em>{on ? <Check size={17} /> : <i />}
            </button></li>; })}</ul>
          </li>)}
        </ul>
      </div>
      <div className="ap-foot">
        {picked.length ? <ul className="ap-picked">{picked.map(p => { const dup = dupWith(baseItems, p); return <li key={p.id}><span>{sv(p.name)}{dup.length ? <small>기본 포함: {dup.join(', ')}</small> : null}</span><em>{won(p.price)}</em><button type="button" aria-label={`${p.name} 빼기`} onClick={() => toggle(p.id)}><X size={15} /></button></li>; })}</ul> : null}
        <div className="ap-sum"><span>추가 시술 합계</span><b>{picked.length ? won(total) : '—'}</b></div>
        <div className="ap-btns"><button type="button" onClick={onClose}>취소</button><button type="button" className="is-main" onClick={() => onApply(sel)}>적용</button></div>
      </div>
    </aside>
  </>, document.body);
}
