'use client';

import { japanBusinessDate } from '../../lib/businessDay.mjs';
import { scheduleTimeRange } from '../../lib/scheduleBusinessDay.mjs';
import { roomDisplayName } from '../../lib/roomDisplayName.mjs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, therapistImageUrl } from '../../lib/supabase';
import Operations from './Operations';
import MediaAccounts from './MediaAccounts';
import PostingQueue from './PostingQueue';
import ShiftRequests from './ShiftRequests';
import AttendancePanel from './AttendancePanel';
import Manual from './Manual';
import Interviews from './Interviews';

const emptyTherapist = { id:'',name:'',slug:'',age:'',height:'',nomination_fee:0,profile_text:'',manager_comment:'',image_path:'',x_url:'',instagram_url:'',bluesky_url:'',is_published:true,display_order:0,store_ids:[] };
const scheduleTimes = Array.from({ length: 48 }, (_, index) =>
  `${String(Math.floor(index / 2)).padStart(2, '0')}:${index % 2 ? '30' : '00'}`
);

function ScheduleTimeSelect({ label, value, onChange }) {
  return <label>{label}
    <select value={value} onChange={event => onChange(event.target.value)}>
      <option value="">未指定</option>
      {value && !scheduleTimes.includes(value) && <option value={value}>{value}（登録済み）</option>}
      {scheduleTimes.map(time => <option key={time} value={time}>{time}</option>)}
    </select>
  </label>;
}

const scheduleDateLabel = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Tokyo',
});

function RegisteredSchedules({ schedules, stores, attendance, saving, onEdit, onAttendance, onSchedule }) {
  const [therapist, setTherapist] = useState('');
  const [store, setStore] = useState('');
  const [showPast, setShowPast] = useState(false);
  const today = japanBusinessDate();
  const names = new Map();
  const days = new Map();

  for (const row of schedules) {
    if (row.resort_therapists?.name) names.set(row.therapist_id, row.resort_therapists.name);
    if ((!showPast && row.work_date < today) ||
        (therapist && row.therapist_id !== therapist) ||
        (store && String(row.store_id) !== store)) continue;
    if (!days.has(row.work_date)) days.set(row.work_date, []);
    days.get(row.work_date).push(row);
  }

  return <section className="admin-panel">
    <h2>登録済みの出勤</h2>
    <div className="admin-toolbar">
      <label>名前<select value={therapist} onChange={event => setTherapist(event.target.value)}>
        <option value="">すべて</option>
        {[...names].sort((a, b) => a[1].localeCompare(b[1], 'ja')).map(([id, name]) =>
          <option key={id} value={id}>{name}</option>
        )}
      </select></label>
      <label>店舗<select value={store} onChange={event => setStore(event.target.value)}>
        <option value="">すべて</option>
        {stores.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label className="admin-switch"><input type="checkbox" checked={showPast}
        onChange={event => setShowPast(event.target.checked)}/>過去の出勤も表示</label>
    </div>
    {!days.size && <p className="admin-empty">表示する出勤予定がありません。</p>}
    {[...days].map(([date, rows]) => <section key={date}>
      <h3 className="admin-section-heading">{scheduleDateLabel.format(new Date(date + 'T00:00:00Z'))}{date === today && '（今日）'}</h3>
      <div className="admin-table-wrap"><table className="admin-table admin-card-table">
        <thead><tr><th>名前</th><th>店舗</th><th>ルーム</th><th>出勤時間（営業日基準）</th><th>実績</th><th>操作</th></tr></thead>
        <tbody>{rows.map(row => {
          return <tr key={row.id}>
            <td data-label="名前">{row.resort_therapists?.name || '—'}</td>
            <td data-label="店舗">{row.resort_stores?.name || '—'}</td>
            <td data-label="ルーム">{row.room_number ? roomDisplayName(row.store_id, row.room_number, `ルーム${row.room_number}`) : '未指定'}</td>
            <td data-label="出勤時間">{scheduleTimeRange(row.start_time,row.end_time)}</td>
            <td data-label="実績">{attendance.find(item=>item.schedule_id===row.id)?.status==='absent'?'当日欠勤':
              attendance.find(item=>item.schedule_id===row.id)?.status==='worked'?'実績入力済み':'未入力'}</td>
            <td data-label="操作"><div className="admin-row-actions"><button type="button" disabled={saving} onClick={() => onEdit(row)}>予定を編集</button>
              {!attendance.some(item => item.schedule_id === row.id) && row.work_date <= today && row.start_time && row.end_time && row.start_time !== row.end_time &&
                <button type="button" disabled={saving} onClick={() => onSchedule(row)}>予定通り</button>}
              <button type="button" disabled={saving} onClick={() => onAttendance(row.id)}>実績を入力</button></div></td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>)}
  </section>;
}

const emptySchedule = { id:'',therapist_id:'',store_id:'',room_number:'',work_date:'',start_time:'',end_time:'',note:'',is_published:true };
function slugify(v){return v.trim().toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'')||`therapist-${Date.now()}`}


const brandLabels = { marron: 'MarroN', 'resort-style': 'Resort-style' };
const destinationTitles = {
  today: '今日', bookings: '予約・会計', schedules: '出勤・店舗管理', media: '投稿・媒体',
  more: 'その他', customers: '顧客管理', activity: '稼働状況', report: '集計・月報',
  therapists: 'プロフィール管理', interviews: '面接', manual: 'マニュアル',
};

function BrandSwitch({ brand, saving, onChange }) {
  return <div className="admin-brand-switch" role="group" aria-label="店舗切替">
    {Object.entries(brandLabels).map(([key, label]) =>
      <button key={key} type="button" aria-pressed={brand === key} disabled={saving}
        className={brand === key ? 'active' : ''} onClick={() => onChange(key)}>{label}</button>)}
  </div>;
}

function AdminNavigation({ brand, destination, saving, onBrandChange, onNavigate, onLogout }) {
  const main = [
    ['today', '今日'], ['bookings', '予約・会計'], ['schedules', '出勤'],
    ['media', '投稿・媒体'], ['more', 'その他'],
  ];
  const secondary = [
    ['customers', '顧客管理'], ['activity', '稼働状況'], ['report', '集計・月報'],
    ['therapists', 'プロフィール管理'], ['media', '媒体一覧'],
    ['interviews', '面接'], ['manual', 'マニュアル'],
  ];
  const isMainActive = key => key === 'more'
    ? ['more', 'customers', 'activity', 'report', 'therapists', 'interviews', 'manual'].includes(destination)
    : destination === key;
  return <aside className="admin-sidebar">
    <div className="admin-brand-mark">
      <p className="admin-kicker">STORE ADMIN</p>
      <strong>店舗運営</strong>
    </div>
    <BrandSwitch brand={brand} saving={saving} onChange={onBrandChange} />
    <p className="admin-current-brand">管理中：{brandLabels[brand]}</p>
    <nav className="admin-primary-nav" aria-label="管理画面メニュー">
      {main.map(([key, label]) =>
        <button key={key} type="button" aria-current={isMainActive(key) ? 'page' : undefined}
          className={isMainActive(key) ? 'active' : ''} onClick={() => onNavigate(key)}>
          {label}{key === 'schedules' && <span className="admin-sr-only">・店舗管理</span>}
        </button>)}
    </nav>
    <nav className="admin-secondary-nav" aria-label="その他の管理メニュー">
      {secondary.map(([key, label]) =>
        <button key={key} type="button" aria-current={destination === key ? 'page' : undefined}
          className={destination === key ? 'active' : ''} onClick={() => onNavigate(key)}>{label}</button>)}
      <a href={`/admin/mypage-accounts?brand=${brand}`}>女の子マイページ管理</a>
    </nav>
    <div className="admin-sidebar-actions">
      <a href="/" target="_blank" rel="noreferrer">サイトを確認</a>
      <button type="button" onClick={onLogout}>ログアウト</button>
    </div>
  </aside>;
}

function MoreMenu({ brand, onNavigate, onLogout }) {
  const items = [
    ['customers', '顧客管理', '顧客検索・登録・来店履歴'],
    ['activity', '稼働状況', 'ルームと女の子別の稼働'],
    ['report', '集計・月報', '売上・給与・経費の集計'],
    ['therapists', 'プロフィール管理', '女の子のプロフィールと写真'],
    ['media', '投稿・媒体', '投稿キューと媒体アカウント一覧'],
    ['interviews', '面接', '面接記録と質問票'],
    ['manual', 'マニュアル', '店舗運営マニュアル'],
  ];
  return <section className="admin-panel">
    <div className="admin-panel-title"><h2>その他</h2><span>管理中：{brandLabels[brand]}</span></div>
    <div className="admin-more-grid">
      {items.map(([key, label, description]) =>
        <button key={key} type="button" onClick={() => onNavigate(key)}>
          <strong>{label}</strong><span>{description}</span>
        </button>)}
      <a href={`/admin/mypage-accounts?brand=${brand}`}>
        <strong>女の子マイページ管理</strong><span>ログインIDとパスワードの発行</span>
      </a>
      <button type="button" onClick={onLogout}>
        <strong>ログアウト</strong><span>管理画面からログアウト</span>
      </button>
    </div>
  </section>;
}

export default function AdminPage(){
 const [session,setSession]=useState(null),[email,setEmail]=useState('uuu1946@gmail.com'),[password,setPassword]=useState(''),[isAdmin,setIsAdmin]=useState(false),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[message,setMessage]=useState(''),[stores,setStores]=useState([]),[therapists,setTherapists]=useState([]),[schedules,setSchedules]=useState([]),[attendance,setAttendance]=useState([]),[attendanceId,setAttendanceId]=useState(''),[therapistForm,setTherapistForm]=useState(emptyTherapist),[scheduleForm,setScheduleForm]=useState(emptySchedule),[tab,setTab]=useState('operations'),[brand,setBrand]=useState('resort-style'),[operationsView,setOperationsView]=useState('dashboard'),[operationsDirty,setOperationsDirty]=useState(false);
 const [postingRevision,setPostingRevision]=useState(0);
 const scopedStores=useMemo(()=>stores.filter(s=>s.brand_code===brand),[stores,brand]);
 const scopedTherapists=useMemo(()=>therapists.filter(t=>(t.brand_codes||[]).includes(brand)),[therapists,brand]);
 const scopedSchedules=useMemo(()=>schedules.filter(s=>scopedStores.some(t=>t.id===s.store_id)),[schedules,scopedStores]);
  const scopedAttendance=useMemo(()=>attendance.filter(a=>scopedSchedules.some(s=>s.id===a.schedule_id)),[attendance,scopedSchedules]);
 const therapistDirty=Boolean(therapistForm.id||therapistForm.name||therapistForm.slug||therapistForm.age||therapistForm.height||Number(therapistForm.nomination_fee||0)||therapistForm.profile_text||therapistForm.manager_comment||therapistForm.image_path||therapistForm.store_ids?.length||therapistForm.brand_codes||therapistForm.is_published===false||Number(therapistForm.display_order||0));
 const scheduleDirty=Boolean(scheduleForm.id||scheduleForm.therapist_id||scheduleForm.store_id||scheduleForm.room_number||scheduleForm.work_date||scheduleForm.start_time||scheduleForm.end_time||scheduleForm.note||scheduleForm.is_published===false);
 const hasUnsaved=operationsDirty||therapistDirty||scheduleDirty;
 function confirmDiscard(){return !hasUnsaved||typeof window==='undefined'||typeof window.confirm!=='function'||window.confirm('未保存の入力があります。破棄して移動しますか？');}
 function switchBrand(value){if(saving||value===brand)return;if(!confirmDiscard())return;if(tab==='manual'||tab==='interviews')setTab('operations');setBrand(value);setTherapistForm(emptyTherapist);setScheduleForm(emptySchedule);setAttendanceId('');setOperationsDirty(false);setMessage('');}
 const destination=tab==='operations'?({dashboard:'today',bookings:'bookings',customers:'customers',activity:'activity',report:'report'}[operationsView]||'today'):tab;
 function navigate(next){
   const operationViews={today:'dashboard',bookings:'bookings',customers:'customers',activity:'activity',report:'report'};
   const staysInOperations=tab==='operations'&&next in operationViews;
   if(!staysInOperations&&!confirmDiscard())return;
   if(next in operationViews){setOperationsView(operationViews[next]);setTab('operations');}
   else setTab(next);
   setMessage('');
   if(typeof window!=='undefined')window.scrollTo({top:0,behavior:'smooth'});
 }
 const logout=()=>supabase.auth.signOut().then(()=>location.reload());

 const loadData=useCallback(async()=>{const [{data:a,error:storeError},{data:b,error:e},{data:c,error:scheduleError},{data:d,error:attendanceError},{data:rooms,error:roomsError}]=await Promise.all([supabase.from('resort_stores').select('*').order('display_order'),supabase.from('resort_therapists').select('*, resort_therapist_stores(store_id)').order('display_order').order('name'),supabase.from('resort_schedules').select('*, resort_therapists(name), resort_stores(name)').order('work_date').order('start_time'),supabase.from('resort_schedule_attendance').select('*'),supabase.from('resort_schedule_rooms').select('schedule_id,room_number')]);if(storeError||e||scheduleError||attendanceError||roomsError)throw storeError||e||scheduleError||attendanceError||roomsError;setStores(a||[]);setTherapists((b||[]).map(x=>({...x,store_ids:(x.resort_therapist_stores||[]).map(r=>r.store_id)})));const roomBySchedule=new Map((rooms||[]).map(x=>[x.schedule_id,x.room_number]));setSchedules((c||[]).map(x=>({...x,room_number:roomBySchedule.get(x.id)||null})));setAttendance(d||[])},[]);
 const refreshAfterShiftChange=useCallback(()=>{setPostingRevision(value=>value+1);return loadData();},[loadData]);
 useEffect(()=>{let m=true;supabase.auth.getSession().then(async({data})=>{if(!m)return;setSession(data.session);if(data.session){const{data:a}=await supabase.from('resort_admins').select('user_id').eq('user_id',data.session.user.id).maybeSingle();if(a){setIsAdmin(true);await loadData()}}setLoading(false)});const{data:l}=supabase.auth.onAuthStateChange((_e,s)=>setSession(s));return()=>{m=false;l.subscription.unsubscribe()}},[loadData]);
 const login=async e=>{e.preventDefault();setMessage('ログイン中…');const{data,error}=await supabase.auth.signInWithPassword({email,password});if(error)return setMessage('メールアドレスまたはパスワードを確認してください。');const{data:a}=await supabase.from('resort_admins').select('user_id').eq('user_id',data.user.id).maybeSingle();if(!a){await supabase.auth.signOut();return setMessage('このアカウントにはResort-styleの管理権限がありません。')}setSession(data.session);setIsAdmin(true);await loadData();setMessage('')};
 const saveTherapist=async e=>{e.preventDefault();if(!(therapistForm.brand_codes||[brand]).length){setMessage('在籍ブランドを1つ以上選択してください。');return;}setSaving(true);try{const p={brand_codes:therapistForm.brand_codes||[brand],name:therapistForm.name.trim(),slug:therapistForm.slug?slugify(therapistForm.slug):slugify(therapistForm.name),age:therapistForm.age?Number(therapistForm.age):null,height:therapistForm.height?Number(therapistForm.height):null,nomination_fee:Number(therapistForm.nomination_fee||0),profile_text:therapistForm.profile_text,manager_comment:therapistForm.manager_comment,image_path:therapistForm.image_path||null,x_url:therapistForm.x_url||null,instagram_url:therapistForm.instagram_url||null,bluesky_url:therapistForm.bluesky_url||null,is_published:therapistForm.is_published,display_order:Number(therapistForm.display_order||0)};const q=therapistForm.id?supabase.from('resort_therapists').update(p).eq('id',therapistForm.id).select().single():supabase.from('resort_therapists').insert(p).select().single();const{data:s,error}=await q;if(error)throw error;const {error:deleteError}=await supabase.from('resort_therapist_stores').delete().eq('therapist_id',s.id);if(deleteError)throw deleteError;if(therapistForm.store_ids.length){const {error:linkError}=await supabase.from('resort_therapist_stores').insert(therapistForm.store_ids.map(store_id=>({therapist_id:s.id,store_id})));if(linkError)throw linkError;}setTherapistForm(emptyTherapist);await loadData();setMessage('プロフィールを保存しました。')}catch(x){setMessage(`保存できませんでした：${x.message}`)}setSaving(false)};
 const uploadImage=async e=>{const f=e.target.files?.[0];if(!f)return;setSaving(true);const ext=f.name.split('.').pop()||'jpg',path=`${session.user.id}/${crypto.randomUUID()}.${ext}`;const{error}=await supabase.storage.from('resort-therapists').upload(path,f);if(error)setMessage(`画像をアップロードできませんでした：${error.message}`);else setTherapistForm(x=>({...x,image_path:path}));setSaving(false)};
 const saveSchedule=async e=>{
  e.preventDefault();if(saving)return;
  if(!scopedStores.some(s=>s.id===Number(scheduleForm.store_id))||!scopedTherapists.some(t=>t.id===scheduleForm.therapist_id)){setMessage('選択中の店舗の拠点と女の子を選択してください。');return;}
  if(scheduleForm.start_time&&scheduleForm.end_time&&scheduleForm.start_time.slice(0,5)===scheduleForm.end_time.slice(0,5)){setMessage('開始時間と終了時間を別の時刻にしてください。終了が開始より早い場合は翌日扱いです。');return;}
  if(scheduleForm.id&&!scopedSchedules.some(s=>s.id===scheduleForm.id)){setMessage('編集する出勤予定を選び直してください。');return;}
  setSaving(true);
  try{
   const p={therapist_id:scheduleForm.therapist_id,store_id:Number(scheduleForm.store_id),work_date:scheduleForm.work_date,start_time:scheduleForm.start_time||null,end_time:scheduleForm.end_time||null,note:scheduleForm.note,is_published:scheduleForm.is_published};
   const q=scheduleForm.id?supabase.from('resort_schedules').update(p).eq('id',scheduleForm.id):supabase.from('resort_schedules').upsert(p,{onConflict:'therapist_id,work_date'});
   const {data,error}=await q.select('id');
   if(error){setMessage(error.code==='23505'?'その女の子は同じ日に出勤予定が登録済みです。日付か女の子を確認してください。':`出勤予定を保存できませんでした：${error.message}`);return;}
   if(!data?.length){setMessage('保存結果を確認できませんでした。出勤一覧を確認してから再度お試しください。');return;}
   const roomQuery=scheduleForm.room_number
     ?supabase.from('resort_schedule_rooms').upsert({schedule_id:data[0].id,room_number:Number(scheduleForm.room_number)},{onConflict:'schedule_id'})
     :supabase.from('resort_schedule_rooms').delete().eq('schedule_id',data[0].id);
   const {error:roomError}=await roomQuery;
   if(roomError){await refreshAfterShiftChange();setMessage('出勤予定は保存されましたが、ルーム割当を保存できませんでした：'+roomError.message);return;}
   setScheduleForm(emptySchedule);await refreshAfterShiftChange();setMessage('出勤店舗・ルームと時間を保存しました。');
  }catch{setMessage('通信に失敗しました。出勤一覧を確認してから再度お試しください。');}finally{setSaving(false)}
 };
 const markOnSchedule=async row=>{
  if(saving||row.work_date>japanBusinessDate()||!row.start_time||!row.end_time||row.start_time===row.end_time)return;
  if(attendance.some(item=>item.schedule_id===row.id)){setMessage('すでに実績があります。変更は「実績を入力」から行ってください。');return;}
  setSaving(true);
  try{
   const {data,error}=await supabase.from('resort_schedule_attendance').upsert({
    schedule_id:row.id,status:'worked',actual_start_time:row.start_time,actual_end_time:row.end_time,note:''
   },{onConflict:'schedule_id'}).select('schedule_id');
   if(error)throw error;
   if(!data?.length)throw new Error('保存結果を確認できませんでした。');
   await refreshAfterShiftChange();
   setMessage('予定通りの出勤実績を保存しました。');
  }catch(error){setMessage('出勤実績を保存できませんでした：'+error.message);}
  finally{setSaving(false);}
 };
 const sortedSchedules=useMemo(()=>[...scopedSchedules].sort((a,b)=>`${a.work_date}${a.start_time||''}`.localeCompare(`${b.work_date}${b.start_time||''}`)),[scopedSchedules]);
 if(loading)return <main className="admin-shell"><p>確認中…</p></main>;
 if(!session||!isAdmin)return <main className="admin-shell admin-login-shell"><form className="admin-panel admin-login" onSubmit={login}><p className="admin-kicker">RESORT-STYLE</p><h1>管理画面ログイン</h1><label>メールアドレス<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label><label>パスワード<input type="password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><button className="admin-primary">ログイン</button>{message&&<p className="admin-message">{message}</p>}<a href="/forgot-password">パスワードを忘れた方</a><a href="/">← サイトへ戻る</a></form></main>;
 return <main className={`admin-shell admin-app brand-${brand}`}>
 <AdminNavigation brand={brand} destination={destination} saving={saving} onBrandChange={switchBrand} onNavigate={navigate} onLogout={logout} />
 <div className="admin-content">
 <header className="admin-header"><div><p className="admin-kicker">{brandLabels[brand]} 管理中</p><h1>{destinationTitles[destination]||'店舗運営'}</h1></div><div className="admin-header-actions"><a href="/" target="_blank" rel="noreferrer">サイトを確認</a><button type="button" onClick={logout}>ログアウト</button></div></header>
 <div className="admin-mobile-brand-switch"><BrandSwitch brand={brand} saving={saving} onChange={switchBrand} /><p>管理中：{brandLabels[brand]}</p></div>
 {message&&<p className="admin-message" role="status">{message}</p>}
 {tab==='more'&&<MoreMenu brand={brand} onNavigate={navigate} onLogout={logout} />}
 <PostingQueue key={session.user.id} visible={tab==='media'} revision={postingRevision} userId={session.user.id}/>
 {tab==='media'&&<MediaAccounts key={brand} brand={brand}/>} 
 {tab==='manual'&&<Manual/>}
 {tab==='interviews'&&<Interviews/>}
 {tab==='operations'&&<Operations key={brand} brand={brand} stores={scopedStores} allStores={stores} therapists={scopedTherapists} schedules={scopedSchedules} attendance={scopedAttendance} notify={setMessage} view={operationsView} onViewChange={setOperationsView} onNavigate={navigate} onDirtyChange={setOperationsDirty}/>}
 {tab==='therapists'&&<><form className="admin-panel admin-form" onSubmit={saveTherapist}><div className="admin-panel-title"><h2>{therapistForm.id?'プロフィール編集':'女の子を新規登録'}</h2></div><div className="admin-grid"><label>名前<input value={therapistForm.name} onChange={e=>setTherapistForm({...therapistForm,name:e.target.value})} required/></label><label>URL用ID<input value={therapistForm.slug} onChange={e=>setTherapistForm({...therapistForm,slug:e.target.value})}/></label><label>年齢<input type="number" min="18" value={therapistForm.age} onChange={e=>setTherapistForm({...therapistForm,age:e.target.value})}/></label><label>身長<input type="number" value={therapistForm.height} onChange={e=>setTherapistForm({...therapistForm,height:e.target.value})}/></label><label>指名料<input type="number" value={therapistForm.nomination_fee} onChange={e=>setTherapistForm({...therapistForm,nomination_fee:e.target.value})}/></label></div><fieldset><legend>在籍ブランド</legend>{[['marron','MarroN'],['resort-style','Resort-style']].map(([code,label])=><label key={code}><input type="checkbox" checked={(therapistForm.brand_codes||[brand]).includes(code)} onChange={e=>{const codes=therapistForm.brand_codes||[brand];setTherapistForm({...therapistForm,brand_codes:e.target.checked?[...codes,code]:codes.filter(c=>c!==code)})}}/>{label}</label>)}</fieldset><fieldset><legend>在籍拠点</legend>{stores.map(s=><label key={s.id}><input type="checkbox" checked={therapistForm.store_ids.includes(s.id)} onChange={e=>setTherapistForm({...therapistForm,store_ids:e.target.checked?[...therapistForm.store_ids,s.id]:therapistForm.store_ids.filter(id=>id!==s.id)})}/>{s.name}</label>)}</fieldset><label>プロフィール画像<input type="file" onChange={uploadImage}/></label><label>店長からの紹介<textarea value={therapistForm.manager_comment} onChange={e=>setTherapistForm({...therapistForm,manager_comment:e.target.value})}/></label><label>プロフィール本文<textarea value={therapistForm.profile_text} onChange={e=>setTherapistForm({...therapistForm,profile_text:e.target.value})}/></label><button className="admin-primary" disabled={saving}>プロフィールを保存</button></form><section className="admin-card-list">{scopedTherapists.map(x=><article className="admin-person-card" key={x.id}><img src={therapistImageUrl(x.image_path)} alt={x.name}/><div><h3>{x.name}</h3></div><button onClick={()=>{setTherapistForm({...emptyTherapist,...x});window.scrollTo({top:0,behavior:'smooth'})}}>編集</button></article>)}</section></>}
 {tab==='schedules'&&<><ShiftRequests key={`requests-${brand}`} brand={brand} onApproved={refreshAfterShiftChange}/><form className="admin-panel admin-form" onSubmit={saveSchedule}><div className="admin-panel-title"><h2>{scheduleForm.id?'出勤予定を編集':'出勤予定を追加'}</h2>{scheduleForm.id&&<button type="button" disabled={saving} onClick={()=>{setScheduleForm(emptySchedule);setMessage('');}}>編集をやめる</button>}</div><p>営業日を選びます。00:00〜05:00は選んだ営業日の翌朝です（例：11/21を選ぶと11/22の00:00〜05:00）。開始・終了は別の時刻を指定してください。</p>{scheduleForm.work_date && scheduleForm.start_time && <p role="status"><strong>{scheduleForm.work_date} 営業分</strong>のルーム使用状況に表示されます。時刻：{scheduleTimeRange(scheduleForm.start_time,scheduleForm.end_time)}。</p>}<div className="admin-grid"><label>女の子<select value={scheduleForm.therapist_id} onChange={e=>setScheduleForm({...scheduleForm,therapist_id:e.target.value})} required><option value="">選択</option>{scopedTherapists.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>出勤店舗<select value={scheduleForm.store_id} onChange={e=>setScheduleForm({...scheduleForm,store_id:e.target.value,room_number:''})} required><option value="">選択</option>{scopedStores.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>ルーム（任意）<select value={scheduleForm.room_number||''} onChange={e=>setScheduleForm({...scheduleForm,room_number:e.target.value})}><option value="">未指定</option>{scheduleForm.store_id&&[1,2].map(room=><option key={room} value={room}>{roomDisplayName(scheduleForm.store_id, room, `${scopedStores.find(store=>store.id===Number(scheduleForm.store_id))?.name} ルーム${room}`)}</option>)}</select></label><label>営業日<input type="date" value={scheduleForm.work_date} onChange={e=>setScheduleForm({...scheduleForm,work_date:e.target.value})} required/></label><ScheduleTimeSelect label="開始" value={scheduleForm.start_time} onChange={value=>setScheduleForm({...scheduleForm,start_time:value})}/><ScheduleTimeSelect label="終了" value={scheduleForm.end_time} onChange={value=>setScheduleForm({...scheduleForm,end_time:value})}/></div><button className="admin-primary" disabled={saving}>{saving?'保存中…':scheduleForm.id?'変更を保存':'出勤予定を保存'}</button></form><AttendancePanel key={`attendance-${brand}`} schedules={sortedSchedules} records={scopedAttendance} selectedId={attendanceId} setSelectedId={setAttendanceId} onSaved={refreshAfterShiftChange} notify={setMessage} onSchedule={markOnSchedule} shortcutSaving={saving}/><RegisteredSchedules key={`registered-${brand}`} schedules={sortedSchedules} stores={scopedStores} attendance={scopedAttendance} saving={saving} onAttendance={setAttendanceId} onSchedule={markOnSchedule} onEdit={x=>{setScheduleForm({...emptySchedule,...x,store_id:String(x.store_id),start_time:x.start_time?.slice(0,5)||'',end_time:x.end_time?.slice(0,5)||''});setMessage('');window.scrollTo({top:0,behavior:'smooth'});}}/></>}
 </div>
 </main>;
}

