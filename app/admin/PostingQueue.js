'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import styles from './PostingQueue.module.css';

const brands = { marron: 'Esthe de MarroN', 'resort-style': 'Resort-style' };
const patterns = { attendance: '出勤', price: '料金', discount: '割引' };
const themes = { weekday: '平日', weekend: '週末', year_end: '年末', new_year: '年始', season: '季節', rain: '雨の日（手動）' };
const statuses = { pending: '未投稿', needs_revision: '要修正', posted: '投稿済み', expired: '期限切れ' };
const fmt = value => value ? new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }) : '—';
const yen = value => value == null ? '未設定' : Number(value).toLocaleString('ja-JP') + '円';
const keyOf = row => `${row.brand}/${row.channel}`;
const urlAllowed = value => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash;
  } catch { return false; }
};
function priceAvailable(price, day) {
  return !!price?.newcomer_price && !!price?.newcomer_label &&
    (!price.valid_from || price.valid_from <= day) && (!price.valid_until || price.valid_until >= day);
}

function PriceForm({ price, brand, busy, request }) {
  const formKey = price?.updated_at || 'new';
  return <form className={styles.settingsForm} key={formKey} onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const nullable = name => fields.get(name) || null;
    request('price', {
      brand, lowest_price: nullable('lowest_price'), lowest_price_label: fields.get('lowest_price_label'),
      newcomer_price: nullable('newcomer_price'), newcomer_label: fields.get('newcomer_label'),
      valid_from: nullable('valid_from'), valid_until: nullable('valid_until'),
    });
  }}>
    <h3>{brands[brand]}</h3>
    <div className={styles.fields}>
      <label>最安値（円）<input name="lowest_price" type="number" min="1" max="9999999" step="1" defaultValue={price?.lowest_price ?? ''}/></label>
      <label>最安値条件<input name="lowest_price_label" maxLength={100} defaultValue={price?.lowest_price_label || ''}/></label>
      <label>新規様価格（円）<input name="newcomer_price" type="number" min="1" max="9999999" step="1" defaultValue={price?.newcomer_price ?? ''}/></label>
      <label>新規様条件<input name="newcomer_label" maxLength={100} defaultValue={price?.newcomer_label || ''}/></label>
      <label>適用開始日<input name="valid_from" type="date" defaultValue={price?.valid_from || ''}/></label>
      <label>有効期限（当日を含む）<input name="valid_until" type="date" defaultValue={price?.valid_until || ''}/></label>
    </div>
    <small>空欄の適用日は期間制限なし。価格の空欄は未設定扱いです。予約・会計の料金には反映されません。</small>
    <button type="submit" disabled={busy}>投稿用価格を保存</button>
  </form>;
}

export default function PostingQueue({ visible, revision, userId }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState('marron/ranking');
  const [destinationConfirm, setDestinationConfirm] = useState(false);
  const destinationTrigger = useRef(null);
  const destinationCancel = useRef(null);
  const viewDate = useRef(null);
  const prevRevision = useRef(revision);
  const pending = useRef(Promise.resolve());
  const mounted = useRef(false);
  const queued = useRef(0);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!destinationConfirm) return;
    destinationCancel.current?.focus();
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        setDestinationConfirm(false);
        destinationTrigger.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [destinationConfirm]);

  // Queue requests inside this tab as well as the DB-side serialization.
  // No queue failure can roll back or be reported as a failed attendance save.
  const request = useCallback((action='sync', payload={}) => {
    if (!mounted.current) return Promise.resolve();
    // Periodic reads never pile up behind a user action.
    if (action === 'sync' && queued.current && !payload.schedule_changed && !Object.hasOwn(payload,'date')) return pending.current;
    queued.current++;
    setBusy(true);
    const work = async () => {
      if (!mounted.current) return;
      try {
        const date = Object.hasOwn(payload,'date') ? payload.date : viewDate.current;
        const args = { ...payload };
        if (date) args.date = date; else delete args.date;
        const { data: result, error: rpcError } = await supabase.rpc('resort_posting_queue_action', { p_action: action, p_data: args });
        if (rpcError || !result || !Array.isArray(result.items)) throw rpcError || new Error('応答を確認できませんでした');
        if (!mounted.current) return;
        if (action === 'sync' && Object.hasOwn(payload,'date')) viewDate.current = payload.date || null;
        setData(result);
        setError('');
        if (result.notice) setNotice(result.notice);
        else if (action !== 'sync') setNotice('変更を保存しました。');
      } catch {
        if (mounted.current) {
          setError('投稿キューを更新できませんでした。権限とSQLの適用状況を確認し、再読み込みしてください。');
          setData(null);
        }
      }
    };
    pending.current = pending.current.then(work, work).finally(() => {
      queued.current--;
      if (mounted.current && !queued.current) setBusy(false);
    });
    return pending.current;
  }, []);

  // Opening the admin page and successful shift/attendance writes reconcile
  // the queue even while another tab is shown. No cron or external request.
  useEffect(() => {
    const changed = revision !== prevRevision.current;
    prevRevision.current = revision;
    request('sync', changed ? { schedule_changed: true } : {});
  }, [revision, visible, request]);
  useEffect(() => {
    if (!visible) return;
    const refresh = () => { if (document.visibilityState === 'visible') request(); };
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [visible, request]);

  if (!visible) return null;
  const current = data?.view_date === data?.business_date;
  const items = data?.items || [];
  const channels = data?.channels || [];
  const prices = data?.prices || [];
  const item = items.find(row => keyOf(row) === selected);
  const channel = channels.find(row => keyOf(row) === selected);
  const price = prices.find(row => row.brand === item?.brand);
  const posted = items.filter(row => row.status === 'posted').length;
  const revisionCount = items.filter(row => row.status === 'needs_revision').length;
  const blocked = !current || busy || !!error || !channel?.is_active || !item || item.status === 'expired';
  const copyBlocked = blocked || !!item?.warning;
  function change(action, fields={}) {
    if (blocked) return;
    setNotice('');
    request(action, { date: item.business_date, brand: item.brand, channel: item.channel, version: item.version, ...fields });
  }
  function closeDestinationConfirm() {
    setDestinationConfirm(false);
    destinationTrigger.current?.focus();
  }
  async function copy(value, label) {
    if (copyBlocked) return;
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + 'をコピーしました。');
    } catch {
      setNotice('コピーできませんでした。原稿欄から手動で選択してコピーしてください。');
    }
  }

  return <section className={styles.queue} aria-label="投稿キュー">
    <header className={styles.heading}>
      <div><h2>投稿キュー</h2><p>両店舗 × 2媒体　スタッフによる確認・手動投稿専用</p></div>
      <button type="button" onClick={()=>{setNotice('');request();}} disabled={busy}>最新に更新</button>
    </header>
    <p className={styles.help}>原稿は毎日09:30に無人生成され、18:00に変更再チェックされます。出勤変更後と、表示中の1分ごとにも再照合します。</p>
    {error&&<p role="alert" className={styles.warning}>{error}</p>}
    {notice&&<p role="status" className={styles.notice}>{notice}</p>}
    {busy&&<p role="status">最新の原稿を確認中…</p>}
    {data&&<>
      <div className={styles.dateBar}>
        <label>営業日 <input type="date" max={data.business_date} value={data.view_date}
          disabled={busy} onChange={e=>{ if (e.target.value) request('sync',{date:e.target.value}); }}/></label>
        {!current&&<button type="button" disabled={busy} onClick={()=>request('sync',{date:null})}>当営業日へ戻る</button>}
        {!current&&<small>過去の原稿は閲覧のみです。</small>}
      </div>
      <div className={styles.metrics}>
        <article><span>投稿済み</span><strong>{posted}/4</strong></article>
        <article><span>残り</span><strong>{4-posted}</strong></article>
        <article><span>要修正</span><strong>{revisionCount}</strong></article>
      </div>
      <div className={styles.layout}>
        <div className={styles.list} aria-label="投稿先一覧">
          {channels.map(ch => {
            const row = items.find(x => keyOf(x) === keyOf(ch));
            return <button type="button" key={keyOf(ch)} aria-pressed={selected === keyOf(ch)}
              className={styles.channel} onClick={()=>{setNotice('');setDestinationConfirm(false);setSelected(keyOf(ch));}}>
              <strong>{brands[ch.brand]}</strong><span>{ch.display_name}</span>
              <span>{row ? patterns[row.pattern] : '原稿未生成'} · <b data-status={row?.status}>{row ? statuses[row.status] : ch.is_active ? '生成待ち' : '停止中'}</b></span>
              <small>生成：{fmt(row?.generated_at)}</small>
              {row?.posted_at&&<small>最終投稿：{fmt(row.posted_at)}<br/>投稿者：{row.posted_by===userId?'自分':row.posted_by}</small>}
            </button>;
          })}
        </div>
        <article className={styles.detail} aria-label="原稿詳細">
          <h3>{channel ? brands[channel.brand] + ' ／ ' + channel.display_name : '投稿先を選択'}</h3>
          {!item ? <p>{current ? '09:30以降の生成、または出勤変更の反映をお待ちください。' : 'この営業日の原稿はありません。'}</p> : <>
            {item.status==='needs_revision'&&<p role="alert" className={styles.warning}>出勤情報または原稿条件が変更されました。以下の訂正原稿を確認してください。</p>}
            <div className={styles.fields}>
              <label>文章パターン<select value={item.pattern} disabled={blocked}
                onChange={e=>change('pattern',{pattern:e.target.value,theme:item.theme})}>
                {Object.entries(patterns).map(([id,label])=><option key={id} value={id} disabled={id==='discount'&&!priceAvailable(price,data.business_date)}>
                  {label}{id==='discount'&&!priceAvailable(price,data.business_date)?'（要確認）':''}
                </option>)}
              </select></label>
              {item.pattern==='attendance'&&<label>文言テーマ<select value={item.theme} disabled={blocked}
                onChange={e=>change('pattern',{pattern:item.pattern,theme:e.target.value})}>
                {Object.entries(themes).map(([id,label])=><option key={id} value={id}>{label}</option>)}
              </select></label>}
            </div>
            {item.applied_price&&<p className={styles.help}>適用価格：{yen(item.applied_price.price)}　{item.applied_price.label || '条件未設定'}<br/>
              適用期間：{item.applied_price.valid_from || '開始日指定なし'} 〜 {item.applied_price.valid_until || '期限指定なし'}</p>}
            {item.warning&&<p role="alert" className={styles.warning}>{item.warning}。コピー・投稿済み操作は停止中です。</p>}
            <label>タイトル<textarea readOnly rows={2} value={item.title}/></label>
            <button type="button" disabled={copyBlocked} onClick={()=>copy(item.title,'タイトル')}>タイトルをコピー</button>
            <label>本文<textarea readOnly rows={10} value={item.body}/></label>
            <button type="button" disabled={copyBlocked} onClick={()=>copy(item.body,'本文')}>本文をコピー</button>
            <div className={styles.actions}>
              {channel?.post_url&&urlAllowed(channel.post_url)&&!blocked?
                <button type="button" ref={destinationTrigger} aria-haspopup="dialog"
                  onClick={()=>setDestinationConfirm(true)}>投稿先を開く</button>:
                <button type="button" disabled>投稿先を開く（{channel?.post_url ? '利用不可' : 'URL未設定'}）</button>}
              <button type="button" className={styles.primary} disabled={copyBlocked||item.status==='posted'}
                onClick={()=>change('posted')}>投稿済みにする</button>
              <button type="button" disabled={blocked||!['posted','needs_revision'].includes(item.status)}
                onClick={()=>change('unposted')}>未投稿に戻す</button>
            </div>
            <small>「投稿済み」はスタッフの手動記録です。媒体への送信や投稿結果の自動確認は行いません。</small>
          </>}
        </article>
      </div>
      {destinationConfirm&&channel?.post_url&&urlAllowed(channel.post_url)&&!blocked&&
        <div className={styles.confirmOverlay} onMouseDown={event=>{ if (event.target === event.currentTarget) closeDestinationConfirm(); }}>
          <div className={styles.confirmDialog} role="alertdialog" aria-modal="true"
            aria-labelledby="posting-destination-confirm-title" aria-describedby="posting-destination-confirm-body">
            <h3 id="posting-destination-confirm-title">投稿先の店舗を確認してください</h3>
            <p id="posting-destination-confirm-body">
              {channel.display_name}側で <strong>{brands[channel.brand]}</strong> のアカウントにログインしているか確認してください。
              投稿先URLでは店舗が特定できないため、違う店舗にログインしていると、その店舗へ投稿されてしまいます。
            </p>
            <div className={styles.confirmActions}>
              <button type="button" ref={destinationCancel} onClick={closeDestinationConfirm}>キャンセル</button>
              <a href={channel.post_url} target="_blank" rel="noopener noreferrer"
                onClick={()=>setDestinationConfirm(false)}>確認しました。投稿先を開く</a>
            </div>
          </div>
        </div>}
      {current&&<details className={styles.settings}>
        <summary>投稿先URL・投稿用価格の設定</summary>
        <p>公開済みの投稿管理ページのHTTPS URLのみを指定してください。ID・パスワード・トークン・URLのクエリやフラグメントは登録しないでください。両媒体ともURLでは店舗が特定できず、ログインアカウントで店舗が決まるため、投稿先を開く前に店舗確認の警告を表示します。</p>
        <div className={styles.settingsGrid}>
          {channels.map(ch=><form className={styles.settingsForm} key={keyOf(ch)+':'+(ch.post_url||'')} onSubmit={e=>{
            e.preventDefault();
            request('channel',{brand:ch.brand,channel:ch.channel,post_url:new FormData(e.currentTarget).get('post_url')});
          }}>
            <label>{brands[ch.brand]} ／ {ch.display_name}<input name="post_url" type="url" maxLength={500} defaultValue={ch.post_url||''} placeholder="https://…"/></label>
            <button type="submit" disabled={busy}>URLを保存</button>
          </form>)}
          {Object.keys(brands).map(brand=><PriceForm key={brand} brand={brand} price={prices.find(p=>p.brand===brand)} busy={busy} request={request}/>)}
        </div>
      </details>}
    </>}
  </section>;
}
