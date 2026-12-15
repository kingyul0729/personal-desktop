import { announceTrash } from '../trash';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, FilePlus, FolderPlus, ImagePlus, Lock, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useDesktop, type SettingsTab } from '../useDesktop';
import { iconArt, parentChain, type UserFile } from '../desktopModel';
import { programs } from '../programs';
import { DEFAULT_ICONS, libraryIconSrc } from '../iconLibrary';
import { DesktopIconArt } from './DesktopIcon';
import { EntryBadge } from './EntryIcon';
import { InlineRename } from './InlineRename';
import { DEFAULT_FONT, FONTS } from '../fonts';

// 앱 화면에는 배경화면·바탕화면 아이콘이 없어서 그 두 탭은 보이지 않는다(저장된 설정은 그대로).
const TABS: [SettingsTab, string][] = [['font', '글씨체'], ['files', '파일 설정'], ['security', '보안 설정']];
const DEFAULT_WALLPAPER = '/wallpapers/plain-gray.svg';

export function ControlPanel() {
  const { data, loaded, settingsTab: chosen, setSettingsTab } = useDesktop();
  const settingsTab = TABS.some(([tab]) => tab === chosen) ? chosen : 'font';
  return <div className="settings">
    <nav className="settings-nav" role="tablist" aria-label="환경설정 메뉴">
      {TABS.map(([tab, label]) => <button key={tab} type="button" role="tab" id={`settings-tab-${tab}`} aria-selected={settingsTab === tab} aria-controls="settings-panel" onClick={() => setSettingsTab(tab)}>{label}</button>)}
    </nav>
    <section className="settings-body" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${settingsTab}`}>
      {loaded && !data.authenticated ? <p className="settings-empty">로그인하면 설정이 저장되고 다른 기기에서도 그대로 보입니다. <a href="/signin-with-chatgpt?return_to=%2F" target="_top">로그인</a></p>
        : settingsTab === 'wallpaper' ? <WallpaperSettings />
          : settingsTab === 'font' ? <FontSettings />
          : settingsTab === 'desktop' ? <DesktopSettings />
            : settingsTab === 'files' ? <FileSettings /> : <SecuritySettings />}
    </section>
  </div>;
}

function useFeedback() {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<{ ok: boolean; error?: string }>, done = '') => {
    setBusy(true); setMessage('');
    const result = await work();
    setBusy(false); setMessage(result.ok ? done : result.error ?? '');
    return result.ok;
  };
  return { message, busy, run, view: message ? <p className="settings-message" role="status">{message}</p> : null };
}

function WallpaperSettings() {
  const { data, act, upload } = useDesktop();
  const input = useRef<HTMLInputElement>(null);
  const feedback = useFeedback();
  const { wallpaper, fit } = data.settings;
  const wallpapers = data.assets.filter(asset => asset.kind === 'wallpaper');
  return <>
    <div className="settings-wallpaper-preview" style={{ backgroundImage: `url(${wallpaper?.src ?? DEFAULT_WALLPAPER})`, backgroundSize: fit }} role="img" aria-label="현재 배경화면" />
    <div className="settings-row">
      <button type="button" disabled={feedback.busy} onClick={() => input.current?.click()}><ImagePlus size={17} />이미지 업로드</button>
      <button type="button" disabled={feedback.busy || !wallpaper} onClick={() => feedback.run(() => act({ action: 'set-wallpaper', assetId: null }), '기본 배경으로 바꿨습니다.')}><RotateCcw size={16} />기본 배경으로 복원</button>
    </div>
    <div className="settings-segment" role="group" aria-label="표시 방식">
      {([['cover', '화면 채우기'], ['contain', '맞춤']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={fit === value} disabled={feedback.busy}
        onClick={() => fit !== value && feedback.run(() => act({ action: 'set-fit', fit: value }))}>{label}</button>)}
    </div>
    <div className="settings-gallery" role="group" aria-label="등록한 배경">
      <button type="button" aria-label="기본 배경" aria-pressed={!wallpaper} onClick={() => wallpaper && feedback.run(() => act({ action: 'set-wallpaper', assetId: null }))}><img src={DEFAULT_WALLPAPER} alt="" /></button>
      {wallpapers.map(asset => <button key={asset.id} type="button" aria-label="등록한 배경" aria-pressed={wallpaper?.assetId === asset.id}
        onClick={() => wallpaper?.assetId !== asset.id && feedback.run(() => act({ action: 'set-wallpaper', assetId: asset.id }))}><img src={asset.src} alt="" loading="lazy" /></button>)}
    </div>
    {feedback.view}
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={event => {
      const file = event.target.files?.[0]; event.target.value = '';
      if (file) void feedback.run(async () => {
        const uploaded = await upload(file, 'wallpaper');
        return uploaded.ok ? act({ action: 'set-wallpaper', assetId: uploaded.data.id }) : uploaded;
      }, '배경화면을 바꿨습니다.');
    }} />
  </>;
}

const FONT_SAMPLE = '가나다라 안녕하세요 ABC 123';

function FontSettings() {
  const { data, act } = useDesktop();
  const feedback = useFeedback();
  const current = data.settings.font ?? DEFAULT_FONT;
  const choose = (font: string, label: string) => current !== font && feedback.run(() => act({ action: 'set-font', font }), `글씨체를 ${label.replace(' (기본)', '')}(으)로 바꿨습니다.`);
  return <>
    <div className="font-options" role="group" aria-label="글씨체">
      {FONTS.map(font => <button key={font.id} type="button" className="font-preview" aria-pressed={current === font.id} disabled={feedback.busy} onClick={() => choose(font.id, font.label)}>
        <strong>{font.label}</strong><span style={{ fontFamily: `"${font.family}", Pretendard, "Noto Sans KR", system-ui, sans-serif` }}>{FONT_SAMPLE}</span>
      </button>)}
    </div>
    {feedback.view}
  </>;
}

function targetOptions(files: UserFile[]) {
  return [...programs.map(program => ({ value: `program:${program.id}`, label: program.label })),
    ...files.map(file => ({ value: `file:${file.id}`, label: `${file.kind === 'folder' ? '폴더' : '파일'} · ${parentChain(files, file.id).map(item => item.name).join(' / ')}` }))];
}

function DesktopSettings() {
  const { data, act, pickIcon } = useDesktop();
  const feedback = useFeedback();
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ label: '', icon: null as string | null, target: 'program:notepad', visible: true });
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await feedback.run(() => act({ action: 'add-shortcut', label: form.label, icon: form.icon, target: form.target, hidden: !form.visible }), '항목을 추가했습니다.')) {
      setAdding(false); setForm({ label: '', icon: null, target: 'program:notepad', visible: true });
    }
  };
  return <>
    <ul className="settings-list">
      {data.items.map((item, index) => {
        const art = iconArt(item, data.assets, { trashFull: data.trash.length > 0 });
        return <li key={item.id} className={item.hidden ? 'is-hidden' : undefined}>
          <DesktopIconArt icon={<EntryBadge target={item.target} fileKind={item.fileKind} />} variant={art.variant} image={art.image} locked={item.locked} />
          <div className="settings-name">
            {editing === item.id ? <InlineRename value={item.label} label="표시 이름" onCancel={() => setEditing(null)}
              onSave={name => { setEditing(null); void feedback.run(() => act({ action: 'update-item', id: item.id, label: name })); }} />
              : <><strong>{item.label}</strong><small>{item.kind === 'program' ? '프로그램' : item.kind === 'shortcut' ? (item.missing ? '바로가기 · 대상 없음' : '바로가기') : '파일 · 이름은 파일 설정에서 변경'}</small></>}
          </div>
          <label className="settings-toggle"><input type="checkbox" checked={!item.hidden} disabled={feedback.busy}
            onChange={event => feedback.run(() => act({ action: 'update-item', id: item.id, hidden: !event.target.checked }))} />표시</label>
          <div className="settings-actions">
            {item.kind !== 'file' && <button type="button" aria-label={`${item.label} 표시 이름 변경`} onClick={() => setEditing(item.id)}><Pencil size={15} /></button>}
            <button type="button" aria-label={`${item.label} 아이콘 변경`} onClick={async () => {
              const icon = await pickIcon(item.icon);
              if (icon !== undefined) void feedback.run(() => act({ action: 'update-item', id: item.id, icon }));
            }}>아이콘</button>
            <button type="button" aria-label={`${item.label} 위로`} disabled={index === 0 || feedback.busy} onClick={() => feedback.run(() => act({ action: 'move-item', id: item.id, direction: -1 }))}><ArrowUp size={15} /></button>
            <button type="button" aria-label={`${item.label} 아래로`} disabled={index === data.items.length - 1 || feedback.busy} onClick={() => feedback.run(() => act({ action: 'move-item', id: item.id, direction: 1 }))}><ArrowDown size={15} /></button>
            {item.kind === 'shortcut' && <button type="button" aria-label={`${item.label} 바탕화면에서 제거`} onClick={() => feedback.run(() => act({ action: 'remove-shortcut', id: item.id }), '바탕화면에서 제거했습니다. 연결된 원본은 그대로입니다.')}>제거</button>}
          </div>
        </li>;
      })}
    </ul>
    {adding ? <form className="settings-form" onSubmit={add}>
      <label>이름<input required maxLength={100} value={form.label} onChange={event => setForm({ ...form, label: event.target.value })} /></label>
      <label>연결할 대상<select value={form.target} onChange={event => setForm({ ...form, target: event.target.value })}>
        {targetOptions(data.files).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
      <div className="settings-row">
        <button type="button" onClick={async () => { const icon = await pickIcon(form.icon); if (icon !== undefined) setForm(current => ({ ...current, icon })); }}>
          {(() => { const fileKind = data.files.find(file => form.target === `file:${file.id}`)?.kind; const art = iconArt({ icon: form.icon, target: form.target, fileKind }, data.assets); return <DesktopIconArt icon={<EntryBadge target={form.target} fileKind={fileKind} />} variant={art.variant} image={art.image} />; })()}아이콘
        </button>
        <label className="settings-toggle"><input type="checkbox" checked={form.visible} onChange={event => setForm({ ...form, visible: event.target.checked })} />바탕화면에 표시</label>
      </div>
      <div className="settings-row"><button type="button" onClick={() => setAdding(false)}>취소</button><button type="submit" className="is-primary" disabled={feedback.busy || !form.label.trim()}>추가</button></div>
    </form> : <button type="button" className="settings-add" onClick={() => setAdding(true)}><Plus size={17} />항목 추가</button>}
    {feedback.view}
  </>;
}

function FileSettings() {
  const { data, act, unlock, openTarget, openSettings } = useDesktop();
  const feedback = useFeedback();
  const [folderId, setFolderId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const folder = data.files.find(file => file.id === folderId) ?? null;
  const current = folder ? folderId : null;
  const children = data.files.filter(file => file.parentId === current);
  const folders = data.files.filter(file => file.kind === 'folder');
  const enter = async (file: UserFile) => {
    if (file.locked && !file.unlocked && !(await unlock(file.id))) return;
    setFolderId(file.id);
  };
  const create = (kind: 'file' | 'folder') => feedback.run(async () => {
    const result = await act({ action: 'create-file', kind, name: kind === 'file' ? '새 파일' : '새 폴더', parentId: current });
    if (result.ok) setRenaming(result.data.created as string);
    return result;
  });
  const blockedTargets = (file: UserFile) => {
    const inside = new Set([file.id]);
    for (let grew = true; grew;) { grew = false; for (const item of data.files) if (item.parentId && inside.has(item.parentId) && !inside.has(item.id)) { inside.add(item.id); grew = true; } }
    return inside;
  };
  return <>
    <nav className="settings-path" aria-label="위치">
      <button type="button" onClick={() => setFolderId(null)}>바탕화면</button>
      {parentChain(data.files, current).map(item => <span key={item.id}><ChevronRight size={14} /><button type="button" onClick={() => setFolderId(item.id)}>{item.name}</button></span>)}
    </nav>
    <div className="settings-row">
      <button type="button" disabled={feedback.busy} onClick={() => create('file')}><FilePlus size={16} />새 파일</button>
      <button type="button" disabled={feedback.busy} onClick={() => create('folder')}><FolderPlus size={16} />새 폴더</button>
      <button type="button" onClick={() => openTarget('program:trash')}><Trash2 size={16} />휴지통 {data.trash.length ? `(${data.trash.length})` : ''}</button>
    </div>
    <ul className="settings-list">
      {children.map(file => {
        const blocked = blockedTargets(file);
        return <li key={file.id}>
          <DesktopIconArt icon={<EntryBadge target={`file:${file.id}`} fileKind={file.kind} />} image={libraryIconSrc(DEFAULT_ICONS[file.kind])} locked={file.locked} />
          <div className="settings-name">
            {renaming === file.id ? <InlineRename value={file.name} label="파일 이름" onCancel={() => setRenaming(null)}
              onSave={name => { setRenaming(null); void feedback.run(() => act({ action: 'rename-file', id: file.id, name })); }} />
              : <button type="button" className="settings-link" onClick={() => file.kind === 'folder' ? void enter(file) : openTarget(`file:${file.id}`)}>{file.name}</button>}
            <small>{file.kind === 'folder' ? '폴더' : '파일'}{file.locked ? ' · 잠금' : ''}</small>
          </div>
          <div className="settings-actions">
            <button type="button" aria-label={`${file.name} 파일 이름 변경`} onClick={() => setRenaming(file.id)}><Pencil size={15} /></button>
            <select aria-label={`${file.name} 위치`} value={file.parentId ?? ''} disabled={feedback.busy}
              onChange={event => feedback.run(() => act({ action: 'move-file', id: file.id, parentId: event.target.value || null }), '옮겼습니다.')}>
              <option value="">바탕화면</option>
              {folders.filter(item => !blocked.has(item.id)).map(item => <option key={item.id} value={item.id}>{parentChain(data.files, item.id).map(part => part.name).join(' / ')}</option>)}
            </select>
            <button type="button" aria-label={`${file.name} 보안 설정`} onClick={() => openSettings('security', file.id)}><Lock size={15} /></button>
            <button type="button" aria-label={`${file.name} 휴지통으로 이동`} onClick={() => feedback.run(() => act({ action: 'trash-file', id: file.id }), '휴지통으로 이동했습니다.')}><Trash2 size={15} /></button>
          </div>
        </li>;
      })}
      {!children.length && <li className="settings-empty">비어 있습니다.</li>}
    </ul>
    {feedback.view}
    <TrashPriceImages />
    <TrashUploads />
  </>;
}

// 가격표를 다시 올리기 전에 가격표 이미지만 한 번에 지운다(폴더는 남는다).
function TrashPriceImages() {
  const { act } = useDesktop();
  const feedback = useFeedback();
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState('');
  const run = () => feedback.run(async () => {
    const result = await act({ action: 'trash-price-images' });
    if (result.ok) announceTrash('price');
    if (result.ok) setDone(`가격표 이미지 ${(result.data as { trashedPriceImages?: number }).trashedPriceImages ?? 0}개를 지웠습니다.`);
    setConfirming(false);
    return result;
  });
  return <section className="settings-danger" aria-label="가격표 이미지 모두 삭제">
    <div>
      <strong>가격표 이미지 모두 삭제</strong>
      <p>올린 가격표 이미지를 전부 지웁니다. 폴더는 그대로 남아서 바로 다시 올릴 수 있습니다. 지운 이미지는 휴지통에서 되돌릴 수 있습니다.</p>
    </div>
    {confirming
      ? <div className="settings-row"><button type="button" className="is-danger" disabled={feedback.busy} onClick={() => void run()}><Trash2 size={16} />모두 삭제</button><button type="button" disabled={feedback.busy} onClick={() => setConfirming(false)}>취소</button></div>
      : <div className="settings-row"><button type="button" onClick={() => { setDone(''); setConfirming(true); }}><Trash2 size={16} />모두 삭제…</button></div>}
    {done && <p className="settings-message" role="status">{done}</p>}
    {feedback.view}
  </section>;
}

// 다시 올리기 전에 업로드한 자료를 한 번에 지운다. 확인을 한 번 더 받고, 휴지통으로만 보낸다.
function TrashUploads() {
  const { act } = useDesktop();
  const feedback = useFeedback();
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState('');
  const run = () => feedback.run(async () => {
    const result = await act({ action: 'trash-uploads' });
    if (result.ok) {
      announceTrash('price');
      const n = (result.data as { trashedUploads?: { price: number; work: number; study: number } }).trashedUploads ?? { price: 0, work: 0, study: 0 };
      setDone(`가격표 이미지 ${n.price}개, 업무 자료 ${n.work}개, 공부 기록 ${n.study}개를 지웠습니다.`);
    }
    setConfirming(false);
    return result;
  });
  return <section className="settings-danger" aria-label="업로드 자료 모두 삭제">
    <div>
      <strong>업로드 자료 모두 삭제</strong>
      <p>가격표 이미지 전부와 파일이 첨부된 업무 자료·공부 기록을 지웁니다. 글만 있는 기록은 남습니다. 지운 자료는 각 화면의 삭제 목록과 휴지통에서 되돌릴 수 있습니다.</p>
    </div>
    {confirming
      ? <div className="settings-row"><button type="button" className="is-danger" disabled={feedback.busy} onClick={() => void run()}><Trash2 size={16} />모두 삭제</button><button type="button" disabled={feedback.busy} onClick={() => setConfirming(false)}>취소</button></div>
      : <div className="settings-row"><button type="button" onClick={() => { setDone(''); setConfirming(true); }}><Trash2 size={16} />모두 삭제…</button></div>}
    {done && <p className="settings-message" role="status">{done}</p>}
    {feedback.view}
  </section>;
}

function SecuritySettings() {
  const { data, act, securityId, setSecurityId } = useDesktop();
  const feedback = useFeedback();
  const [fields, setFields] = useState({ password: '', confirm: '', current: '', next: '' });
  const selected = data.files.find(file => file.id === securityId) ?? null;
  const reset = () => setFields({ password: '', confirm: '', current: '', next: '' });
  const set = (key: keyof typeof fields) => ({ value: fields[key], onChange: (event: { target: { value: string } }) => setFields({ ...fields, [key]: event.target.value }) });
  const submit = (body: Record<string, unknown>, done: string) => async (event: FormEvent) => {
    event.preventDefault();
    if (await feedback.run(() => act(body), done)) reset();
  };
  return <>
    <div className="settings-row"><a className="settings-logout" href="/auth/signout" target="_top">로그아웃</a></div>
    <AccountSettings />
    <label className="settings-form">잠글 파일·폴더<select value={selected?.id ?? ''} onChange={event => { setSecurityId(event.target.value || null); reset(); }}>
      <option value="">선택해 주세요</option>
      {data.files.map(file => <option key={file.id} value={file.id}>{parentChain(data.files, file.id).map(item => item.name).join(' / ')}{file.locked ? ' (잠금)' : ''}</option>)}
    </select></label>
    {selected && (!selected.locked ? <form className="settings-form" onSubmit={submit({ action: 'lock-set', id: selected.id, password: fields.password }, '잠금을 켰습니다.')}>
      <p className="settings-status">잠금 꺼짐</p>
      <label>비밀번호<input type="password" autoComplete="new-password" minLength={4} maxLength={64} required {...set('password')} /></label>
      <label>비밀번호 확인<input type="password" autoComplete="new-password" minLength={4} maxLength={64} required {...set('confirm')} /></label>
      {fields.confirm && fields.confirm !== fields.password && <p className="settings-message" role="alert">비밀번호가 서로 다릅니다.</p>}
      <button type="submit" className="is-primary" disabled={feedback.busy || fields.password.length < 4 || fields.password !== fields.confirm}><Lock size={15} />잠금 켜기</button>
    </form> : <>
      <p className="settings-status is-on"><Lock size={15} />잠금 켜짐</p>
      <form className="settings-form" onSubmit={submit({ action: 'lock-change', id: selected.id, current: fields.current, next: fields.next }, '비밀번호를 바꿨습니다.')}>
        <label>현재 비밀번호<input type="password" autoComplete="current-password" required {...set('current')} /></label>
        <label>새 비밀번호<input type="password" autoComplete="new-password" minLength={4} maxLength={64} {...set('next')} /></label>
        <div className="settings-row">
          <button type="submit" disabled={feedback.busy || !fields.current || fields.next.length < 4}>비밀번호 변경</button>
          <button type="button" disabled={feedback.busy || !fields.current} onClick={async () => {
            if (await feedback.run(() => act({ action: 'lock-remove', id: selected.id, password: fields.current }), '잠금을 껐습니다.')) reset();
          }}>잠금 끄기</button>
        </div>
      </form>
    </>)}
    {feedback.view}
  </>;
}

// 로그인 계정 바꾸기(2026-12-15 사용자 '나') — dauril.com 관리자(admin) 로그인일 때만 보임(같은 날 사용자 '나만 바꿀 수 있게').
// 관리 비밀번호(같은 날 사용자 고른 안): 로그인 비밀번호와 다른 두 번째 비밀번호 — 없으면 먼저 만들고, 계정을 바꿀 때 같이 넣음.
async function authPost(path: string, body: object) {
  try {
    const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok && !!d.ok, error: d.error as string | undefined, name: d.name as string | undefined };
  } catch { return { ok: false, error: undefined, name: undefined }; }
}

function AccountSettings() {
  const [name, setName] = useState<string | null>(null);
  const [hasApw, setHasApw] = useState(false);
  const [f, setF] = useState({ current: '', id: '', pw: '', pw2: '', apw: '', apwNew: '', apwNew2: '' });
  const [changingApw, setChangingApw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let live = true;
    fetch('/auth/state', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(d => {
      if (live && d?.user?.name && d.user.role === 'admin') { setName(d.user.name); setHasApw(!!d.user.admin_pw); setF(v => ({ ...v, id: d.user.name })); }
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  if (!name) return null;
  const set = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setMsg(''); } });
  const clear = (id = name) => setF({ current: '', id, pw: '', pw2: '', apw: '', apwNew: '', apwNew2: '' });

  // 관리 비밀번호 만들기(처음) · 바꾸기
  const apwForm = !hasApw || changingApw;
  const apwShort = f.apwNew.length > 0 && f.apwNew.length < 6;
  const apwMismatch = f.apwNew2.length > 0 && f.apwNew !== f.apwNew2;
  const apwReady = !busy && f.apwNew.length >= 6 && f.apwNew === f.apwNew2 && (hasApw ? !!f.apw : !!f.current);
  const submitApw = async (e: FormEvent) => {
    e.preventDefault(); if (!apwReady) return;
    setBusy(true); setMsg('');
    const r = await authPost('/auth/admin-pw', hasApw ? { admin_pw: f.apw, new_admin_pw: f.apwNew } : { current: f.current, new_admin_pw: f.apwNew });
    if (r.ok) { setHasApw(true); setChangingApw(false); clear(); setMsg(hasApw ? '관리 비밀번호를 바꿨습니다.' : '관리 비밀번호를 만들었습니다.'); }
    else setMsg(r.error || '저장하지 못했습니다');
    setBusy(false);
  };
  if (apwForm) return <form className="settings-form settings-account" onSubmit={submitApw}>
    <p className="settings-status">로그인 계정 · {name}</p>
    <label>{hasApw ? '새 관리 비밀번호' : '관리 비밀번호'}<input type="password" autoComplete="new-password" maxLength={64} {...set('apwNew')} /></label>
    <label>{hasApw ? '새 관리 비밀번호 확인' : '관리 비밀번호 확인'}<input type="password" autoComplete="new-password" maxLength={64} {...set('apwNew2')} /></label>
    {apwShort && <p className="settings-message" role="alert">관리 비밀번호는 6자 이상이어야 합니다.</p>}
    {apwMismatch && <p className="settings-message" role="alert">관리 비밀번호가 서로 다릅니다.</p>}
    {hasApw
      ? <label>지금 관리 비밀번호<input type="password" autoComplete="off" maxLength={64} {...set('apw')} /></label>
      : <label>로그인 비밀번호<input type="password" autoComplete="current-password" maxLength={64} {...set('current')} /></label>}
    <div className="settings-row">
      <button type="submit" className="is-primary" disabled={!apwReady}>{hasApw ? '관리 비밀번호 바꾸기' : '관리 비밀번호 만들기'}</button>
      {hasApw && <button type="button" onClick={() => { setChangingApw(false); clear(); setMsg(''); }}>취소</button>}
    </div>
    {msg && <p className="settings-message" role="status">{msg}</p>}
  </form>;

  // 계정 바꾸기
  const idNew = f.id.trim();
  const changed = (idNew && idNew !== name) || f.pw;
  const pwBad = f.pw.length > 0 && f.pw.length < 6;
  const mismatch = f.pw2.length > 0 && f.pw !== f.pw2;
  const ready = !busy && f.current && f.apw && idNew && changed && !pwBad && f.pw === f.pw2;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!ready) return;
    setBusy(true); setMsg('');
    const r = await authPost('/auth/account', { current: f.current, admin_pw: f.apw, new_name: idNew, new_password: f.pw || undefined });
    if (r.ok && r.name) { setName(r.name); clear(r.name); setMsg('바꿨습니다.'); }
    else setMsg(r.error || '바꾸지 못했습니다');
    setBusy(false);
  };
  return <form className="settings-form settings-account" onSubmit={submit}>
    <p className="settings-status">로그인 계정 · {name}</p>
    <label>새 아이디<input autoComplete="username" maxLength={40} required {...set('id')} /></label>
    <label>새 비밀번호<input type="password" autoComplete="new-password" maxLength={64} {...set('pw')} /></label>
    {f.pw && <label>새 비밀번호 확인<input type="password" autoComplete="new-password" maxLength={64} {...set('pw2')} /></label>}
    {pwBad && <p className="settings-message" role="alert">비밀번호는 6자 이상이어야 합니다.</p>}
    {mismatch && <p className="settings-message" role="alert">비밀번호가 서로 다릅니다.</p>}
    <label>현재 비밀번호<input type="password" autoComplete="current-password" required {...set('current')} /></label>
    <label>관리 비밀번호<input type="password" autoComplete="off" maxLength={64} required {...set('apw')} /></label>
    <div className="settings-row">
      <button type="submit" className="is-primary" disabled={!ready}>계정 바꾸기</button>
      <button type="button" onClick={() => { setChangingApw(true); clear(); setMsg(''); }}>관리 비밀번호 바꾸기</button>
    </div>
    {msg && <p className="settings-message" role="status">{msg}</p>}
  </form>;
}
