'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import MarronBookingFields from './MarronBookingFields';
import { bookingBusinessDate, inBusinessHours, japanBusinessDate, japanTimeStamp } from '../../lib/businessDay.mjs';
import ExpensesPanel from './ExpensesPanel';
import MonthlyReport from './MonthlyReport';
import RoomTimeline from './RoomTimeline';
import { roomDisplayName } from '../../lib/roomDisplayName.mjs';
import customerSearch from '../../lib/customerSearch.cjs';
import attendanceMath from '../../lib/attendance.cjs';
const {attendanceDetails}=attendanceMath;
const {filterCustomers,customerOptions}=customerSearch;
import pricing from '../../lib/marronPricing.cjs';
const { calculateMarron } = pricing;

const jpDate = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
const yen = (n) => `¥${Number(n || 0).toLocaleString('ja-JP')}`;
async function loadAllCustomers() {
  const rows=[];
  for(let offset=0;;offset+=1000){
    const {data,error}=await supabase.from('resort_customers').select('*')
      .order('created_at',{ascending:false}).order('id').range(offset,offset+999);
    if(error)return {data:null,error};
    rows.push(...(data||[]));
    if(!data||data.length<1000)return {data:rows,error:null};
  }
}
async function loadAllBookings(storeIds) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.from('resort_bookings')
      .select('*, resort_stores(name), resort_therapists(name), resort_customers(name, phone)')
      .in('store_id', storeIds).order('booking_date', { ascending: false })
      .order('start_time', { ascending: false }).order('id').range(offset, offset + 999);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) return { data: rows, error: null };
  }
}
async function loadCompletedCustomerHistory() {
  const rows=[];
  for(let offset=0;;offset+=1000){
    const {data,error}=await supabase.from('resort_bookings')
      .select('customer_id, store_id, booking_date, total_amount')
      .eq('status','completed').order('id').range(offset,offset+999);
    if(error)return {data:null,error};
    rows.push(...(data||[]));
    if(!data||data.length<1000)return {data:rows,error:null};
  }
}

const blankCustomer = { id: '', name: '', phone: '', line_name: '', notes: '', caution: '', is_blocked: false, uses_marron: false, uses_resort_style: false };
const blankBooking = { id: '', store_id: '', room_number: '1', therapist_id: '', customer_id: '', booking_date: jpDate(), start_time: '', duration_minutes: 90, course_name: '90分コース', base_price: 0, nomination_fee: 0, extension_fee: 0, discount: 0, therapist_payout: 0, payment_method: 'unpaid', status: 'reserved', is_first_visit: true, notes: '' };
const resortCourses = [
  ['ノーマルコース 60分',60,10000,6000],
  ['ノーマルコース 90分',90,14000,8000],
  ['ノーマルコース 120分',120,18000,11000],
  ['とろふわコース 90分',90,18000,11000],
  ['とろふわコース 120分',120,23000,14000],
  ['マイクロコース 90分',90,22000,15000],
  ['マイクロコース 120分',120,27000,18000],
];
const resortNominations = [['なし','F',0,0],['P500','P500',500,0],['P1000','P1000',1000,0],['R1000','R1000',1000,1000],['R2000','R2000',2000,2000]];
const quarterHours=Array.from({length:96},(_,i)=>{const t=`${String(Math.floor(i/4)).padStart(2,'0')}:${String(i%4*15).padStart(2,'0')}`;return [t,t]});
const resortExtensions=[[0,'なし'],[4000,'20分 4,000円'],[8000,'40分 8,000円'],[12000,'60分 12,000円']];
const resortOptionFees = Array.from({ length: 31 }, (_, index) => [index * 500, yen(index * 500)]);
const resortAdjustments=Array.from({length:21},(_,i)=>{const n=(i-10)*500;return [n,n===0?'なし':`${n<0?'割引':'割増'} ${yen(Math.abs(n))}`]});
function savedOption(options,value){return options.some(([v])=>String(v)===String(value))?options:[[value,`${value}（保存済み）`],...options]}
const labels = { reserved: '予約', completed: '会計済み', cancelled: 'キャンセル', no_show: '無断キャンセル' };
const csv = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
// Booking dates are local calendar dates. Early morning belongs to the previous business day.
function dailySalesRows(bookings, month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const days = new Map(Array.from({ length: daysInMonth }, (_, index) => [
    `${month}-${String(index + 1).padStart(2, '0')}`,
    { count: 0, sales: 0, payout: 0 },
  ]));

  for (const booking of bookings) {
    if (booking.status !== 'completed' || !booking.start_time) continue;
    if (!inBusinessHours(booking.start_time)) continue;
    const day = days.get(bookingBusinessDate(booking));
    if (!day) continue;
    day.count += 1;
    day.sales += Number(booking.total_amount || 0);
    day.payout += Number(booking.therapist_payout || 0);
  }

  return Array.from(days, ([date, day]) => [
    date, `${day.count}件`, yen(day.sales), yen(day.payout), yen(day.sales - day.payout),
  ]);
}

export default function Operations({ stores, allStores, therapists, schedules, attendance = [], notify, brand, view: controlledView, onViewChange, onNavigate, onDirtyChange }) {
  const [internalView, setInternalView] = useState('dashboard');
  const view = controlledView || internalView;
  const setView = next => { setInternalView(next); onViewChange?.(next); };
  const [month, setMonth] = useState(() => japanBusinessDate().slice(0, 7));
  const [customers, setCustomers] = useState([]);
  const [customerHistory, setCustomerHistory] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [inquiries, setInquiries] = useState([]);
  const [inquiryMode, setInquiryMode] = useState(false);
  const [inquiryId, setInquiryId] = useState('');
  const [expenses,setExpenses]=useState([]),[expensesReady,setExpensesReady]=useState(false);
  const newCustomer = () => ({ ...blankCustomer, [brand === 'marron' ? 'uses_marron' : 'uses_resort_style']: true });
  const [customer, setCustomer] = useState(newCustomer);
  const newBooking=()=>({...blankBooking,booking_date:jpDate(),...(brand==='marron'?{course_name:'',nomination_code:'なし',extension_minutes:0,option_fee:0,price_adjustment:0,payout_adjustment:0}: {course_name:'',duration_minutes:0,nomination_code:'なし',extension_minutes:0,price_adjustment:0,option_fee:0,payout_adjustment:0})});
  const [booking, setBooking] = useState(newBooking);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickCustomer, setQuickCustomer] = useState(newCustomer);
  const [search, setSearch] = useState('');
  const [customerFilter,setCustomerFilter]=useState('all');
  const [customerPage,setCustomerPage]=useState(1);
  const [bookingCustomerSearch,setBookingCustomerSearch]=useState('');
  const [saving, setSaving] = useState(false);
  const formDirty = Boolean(
    booking.id || booking.store_id || booking.therapist_id || booking.customer_id || booking.start_time ||
    booking.course_name || booking.notes || booking.inquiry_reason || Number(booking.base_price || 0) ||
    Number(booking.nomination_fee || 0) || Number(booking.extension_fee || 0) || Number(booking.discount || 0) ||
    Number(booking.price_adjustment || 0) || Number(booking.option_fee || 0) || Number(booking.payout_adjustment || 0) ||
    booking.room_number !== '1' || ![0, 90].includes(Number(booking.duration_minutes || 0)) || booking.payment_method !== 'unpaid' ||
    booking.status !== 'reserved' || booking.is_first_visit === false ||
    customer.id || customer.name || customer.phone || customer.line_name || customer.notes || customer.caution || customer.is_blocked ||
    quickCustomer.name || quickCustomer.phone || quickCustomer.line_name || quickCustomer.notes || quickCustomer.caution
  );
  useEffect(() => { onDirtyChange?.(formDirty); }, [formDirty, onDirtyChange]);

  const load = useCallback(async () => {
    const [c, b, expensesResult, inquiryResult, historyResult] = await Promise.all([
      loadAllCustomers(),
      loadAllBookings(stores.map(s => s.id)),
      supabase.from('resort_expenses').select('*').in('store_id',stores.map(s=>s.id)).eq('is_archived',false).order('created_at',{ascending:false}),
      supabase.from('resort_booking_inquiries').select('*, resort_stores(name), resort_therapists(name), resort_customers(name, phone)').in('store_id', stores.map(s=>s.id)).order('inquiry_date',{ascending:false}),
      loadCompletedCustomerHistory(),
    ]);
    if(expensesResult.error){setExpensesReady(false);notify('経費を読み込めませんでした。利益は未確認です。');}else{setExpenses(expensesResult.data||[]);setExpensesReady(true);}
    if (c.error || b.error || inquiryResult.error || historyResult.error) return notify(`データを読み込めませんでした：${(c.error || b.error || inquiryResult.error || historyResult.error).message}`);
    setCustomers(c.data || []); setBookings(b.data || []); setInquiries(inquiryResult.data || []); setCustomerHistory(historyResult.data || []);
  }, [notify, stores]);
  useEffect(() => { load(); }, [load]);

  const todayBusiness = japanBusinessDate();
  const monthRows = useMemo(() => bookings.filter((b) => bookingBusinessDate(b).startsWith(month)), [bookings, month]);
  const unpaidRows = bookings.filter(b => b.payment_method === 'unpaid' && !['cancelled', 'no_show'].includes(b.status));
  const monthInquiries=inquiries.filter(i=>i.inquiry_date.startsWith(month));
  const inquiryCount=monthRows.length+monthInquiries.length;
  const completed = monthRows.filter(b => b.status === 'completed' && inBusinessHours(b.start_time));
  const monthSales = completed.reduce((s, b) => s + b.total_amount, 0);
  const cardSales = completed.filter(b => b.payment_method === 'card').reduce((sum, b) => sum + Number(b.total_amount || 0), 0);
  const paypaySales = completed.filter(b => b.payment_method === 'paypay').reduce((sum, b) => sum + Number(b.total_amount || 0), 0);
  const monthPayout = completed.reduce((s, b) => s + b.therapist_payout, 0);
  const monthExpenses=expenses.filter(e=>e.expense_month===month&&!e.is_archived);
  const expenseTotal=monthExpenses.reduce((sum,e)=>sum+Number(e.amount),0);
  const metrics = {
    today: bookings.filter((b) => bookingBusinessDate(b) === todayBusiness && inBusinessHours(b.start_time) && b.status === 'completed').reduce((s, b) => s + b.total_amount, 0),
    unpaid: monthRows.filter((b) => b.payment_method === 'unpaid' && !['cancelled', 'no_show'].includes(b.status)).length,
    workers: new Set(schedules.filter((s) => s.work_date === todayBusiness).map((s) => s.therapist_id)).size,
  };
  const todayBookings = bookings.filter(b => bookingBusinessDate(b) === todayBusiness && !['cancelled', 'no_show'].includes(b.status));
  const todaySchedules = schedules.filter(row => row.work_date === todayBusiness);
  const absentToday = todaySchedules.filter(row => attendance.some(item => item.schedule_id === row.id && item.status === 'absent'));
  const missingAttendance = schedules.filter(row => row.work_date < todayBusiness && !attendance.some(item => item.schedule_id === row.id));
  const businessMinutes = time => {
    if (!time) return 9999;
    const [hours, minutes] = time.slice(0, 5).split(':').map(Number);
    const total = hours * 60 + minutes;
    return total < 600 ? total + 840 : total - 600;
  };
  const storeRows = stores.map((s) => {
    const rows = completed.filter((b) => b.store_id === s.id);
    const sales = rows.reduce((n, b) => n + b.total_amount, 0);
    const payout = rows.reduce((n, b) => n + b.therapist_payout, 0);
    const card = rows.filter(b => b.payment_method === 'card').reduce((n,b) => n + Number(b.total_amount || 0), 0);
    const paypay = rows.filter(b => b.payment_method === 'paypay').reduce((n,b) => n + Number(b.total_amount || 0), 0);
    const cost=monthExpenses.filter(e=>e.store_id===s.id).reduce((sum,e)=>sum+Number(e.amount),0);
    return { ...s, count: rows.length, inquiries:monthRows.filter(b=>b.store_id===s.id).length+monthInquiries.filter(i=>i.store_id===s.id).length, lost:monthInquiries.filter(i=>i.store_id===s.id).length, sales, payout,card,paypay,cost };
  });
  const activity = therapists.map((t) => {
    const rows = completed.filter((b) => b.therapist_id === t.id);
    const minutes = rows.reduce((n, b) => n + b.duration_minutes, 0);
    const shifts=schedules.filter(s=>s.therapist_id===t.id && s.work_date.startsWith(month));
    const attended=shifts.map(s=>attendanceDetails(s,attendance.find(a=>a.schedule_id===s.id)));
    const workMinutes=attended.reduce((n,a)=>n+a.minutes,0);
    const pending=attended.filter(a=>!a.recorded).length;
    return { ...t, count: rows.length, minutes, workMinutes, pending,
      utilization:workMinutes?Math.round(minutes/workMinutes*100):null, sales: rows.reduce((n, b) => n + b.total_amount, 0), payout: rows.reduce((n, b) => n + b.therapist_payout, 0), nomination: rows.filter((b) => b.nomination_fee > 0).length, repeat: rows.filter((b) => !b.is_first_visit).length };
  }).sort((a, b) => b.sales - a.sales);
  const bookingCustomerMatches=filterCustomers(customers,bookingCustomerSearch);
  const bookingCustomerOptions=customerOptions(customers,bookingCustomerMatches,booking.customer_id);
  const selectedBookingCustomer=customers.find(c=>c.id===booking.customer_id);
  const storeBrands=new Map(allStores.map(s=>[s.id,s.brand_code]));
  const historyByCustomer=new Map();
  for(const row of customerHistory){
    if(!row.customer_id)continue;
    const brandCode=storeBrands.get(row.store_id);
    if(!['marron','resort-style'].includes(brandCode))continue;
    if(!historyByCustomer.has(row.customer_id))historyByCustomer.set(row.customer_id,{marron:[], 'resort-style':[]});
    historyByCustomer.get(row.customer_id)[brandCode].push(row);
  }
  const customerRows=filterCustomers(customers,search).map(c=>{
    const history=historyByCustomer.get(c.id)||{marron:[], 'resort-style':[]};
    const marron=history.marron, resort=history['resort-style'];
    const rows=[...marron,...resort];
    return {...c, visits:rows.length, last:rows.map(b=>b.booking_date).sort().at(-1)||'—',
      total:rows.reduce((n,b)=>n+Number(b.total_amount||0),0),
      marronVisits:marron.length,resortVisits:resort.length,
      marronTotal:marron.reduce((n,b)=>n+Number(b.total_amount||0),0),
      resortTotal:resort.reduce((n,b)=>n+Number(b.total_amount||0),0)};
  }).filter(c=>{
    if(customerFilter==='both')return c.marronVisits>0&&c.resortVisits>0;
    if(customerFilter==='marron')return c.marronVisits>0&&c.resortVisits===0;
    if(customerFilter==='resort')return c.resortVisits>0&&c.marronVisits===0;
    if(customerFilter==='none')return c.visits===0;
    return true;
  }).sort((a,b)=>(b.last==='—'?'':b.last).localeCompare(a.last==='—'?'':a.last)||String(b.created_at||'').localeCompare(String(a.created_at||''))||a.id.localeCompare(b.id));
  const customerPageCount=Math.max(1,Math.ceil(customerRows.length/20));
  const currentCustomerPage=Math.min(customerPage,customerPageCount);
  const visibleCustomers=customerRows.slice((currentCustomerPage-1)*20,currentCustomerPage*20);
  let marronCalculation=null, pricingError='';
  if(brand==='marron'&&booking.course_name){try{marronCalculation=calculateMarron(booking)}catch(error){pricingError=error.message}}
  const total = Math.max(0, Number(booking.base_price || 0) + Number(booking.nomination_fee || 0) + Number(booking.extension_fee || 0) + Number(booking.option_fee || 0) + (brand==='marron'?0:Number(booking.price_adjustment||0)) - Number(booking.discount || 0));
  const resortCourse=resortCourses.find(([name])=>name===booking.course_name);
  const resortNomination=resortNominations.find(([code,,fee])=>code===(booking.nomination_code||'なし')&&fee===Number(booking.nomination_fee||0));
  const resortAutoPayout=Boolean(resortCourse&&resortNomination&&resortExtensions.some(([fee])=>fee===Number(booking.extension_fee||0)));
  const resortBasePayout=resortAutoPayout?resortCourse[3]+Number(booking.extension_fee||0)/4000*3000+resortNomination[3]:Number(booking.therapist_payout||0);
  const payoutAdjustment = Number(booking.payout_adjustment || 0);
  const resortPayout = resortBasePayout + payoutAdjustment;
  const resortNominationValue=resortNominations.some(([code,,fee])=>code===(booking.nomination_code||'なし')&&fee===Number(booking.nomination_fee||0))?(booking.nomination_code||'なし'):'saved';
  const resortNominationOptions=[...(resortNominationValue==='saved'?[['saved',`${yen(booking.nomination_fee)}（保存済み）`]]:[]),...resortNominations.map(([code,label])=>[code,label])];
  const now = Date.now();
  const roomRows = stores.flatMap(store => [1, 2].map(roomNumber => {
    const rows = bookings.filter(b => b.store_id === store.id && b.room_number === roomNumber &&
      !['cancelled', 'no_show'].includes(b.status) && b.start_time)
      .map(booking => ({ booking, start: japanTimeStamp(booking.booking_date, booking.start_time) }))
      .sort((a, b) => a.start - b.start);
    const active = rows.find(({ booking, start }) => start <= now && now < start + booking.duration_minutes * 60000)?.booking;
    const next = rows.find(({ booking, start }) => start > now && bookingBusinessDate(booking) === todayBusiness)?.booking;
    return { store, roomNumber, active, next };
  }));

  const nextMovements = [
    ...roomRows.flatMap(room => [
      ...(room.active ? [{ key: `active-${room.active.id}`, time: room.active.start_time?.slice(0, 5), title: room.active.resort_therapists?.name || '接客中', detail: `${roomDisplayName(room.store.id, room.roomNumber, `${room.store.name} ルーム${room.roomNumber}`)}・${room.active.duration_minutes}分`, status: '接客中', destination: 'bookings' }] : []),
      ...(room.next ? [{ key: `next-${room.next.id}`, time: room.next.start_time?.slice(0, 5), title: room.next.resort_therapists?.name || '次の予約', detail: `${roomDisplayName(room.store.id, room.roomNumber, `${room.store.name} ルーム${room.roomNumber}`)}・${room.next.duration_minutes}分`, status: '次の予約', destination: 'bookings' }] : []),
    ]),
    ...todaySchedules.map(row => ({
      key: `schedule-${row.id}`,
      time: row.start_time?.slice(0, 5) || '未定',
      title: row.resort_therapists?.name || therapists.find(t => t.id === row.therapist_id)?.name || '出勤予定',
      detail: `${row.resort_stores?.name || stores.find(store => store.id === row.store_id)?.name || ''}${row.room_number ? `・${roomDisplayName(row.store_id, row.room_number, `ルーム${row.room_number}`)}` : '・ルーム未指定'}`,
      status: attendance.some(item => item.schedule_id === row.id && item.status === 'absent') ? '欠勤' : '出勤予定',
      destination: 'schedules',
    })),
  ].sort((a, b) => businessMinutes(a.time) - businessMinutes(b.time)).slice(0, 8);
  const todayAlerts = [
    ...(unpaidRows.length ? [{ key: 'unpaid', tone: 'danger', label: `未会計が${unpaidRows.length}件あります`, action: '確認する', run: () => setView('bookings') }] : []),
    ...(absentToday.length ? [{ key: 'absent', tone: 'danger', label: `本日の欠勤が${absentToday.length}件あります`, action: '出勤を確認', run: () => onNavigate?.('schedules') }] : []),
    ...(missingAttendance.length ? [{ key: 'missing', tone: '', label: `過去の実績未入力が${missingAttendance.length}件あります`, action: '入力する', run: () => onNavigate?.('schedules') }] : []),
  ];

  async function saveCustomer(e) {
    e.preventDefault();
    if(saving)return;
    if(!customer.name.trim()||!customer.phone.trim())return notify('名前と電話番号を入力してください。');
    if (!customer.uses_marron && !customer.uses_resort_style) return notify('利用店舗を1つ以上選択してください。');
    setSaving(true);
    try {
      const payload = { name: customer.name.trim(), phone: customer.phone.trim(), line_name: customer.line_name?.trim() || null, notes: customer.notes, caution: customer.caution, is_blocked: customer.is_blocked, uses_marron: customer.uses_marron, uses_resort_style: customer.uses_resort_style };
      const q = customer.id ? supabase.from('resort_customers').update(payload).eq('id', customer.id) : supabase.from('resort_customers').insert(payload);
      const { data, error } = await q.select('id');
      if(error){notify(error.code === '23505' ? '同じ電話番号の顧客が登録済みです。' : `保存できませんでした：${error.message}`);return;}
      if(!data?.length){notify('保存結果を確認できませんでした。再ログインしてお試しください。');return;}
      setCustomer(newCustomer());setSearch('');await load();
      notify('顧客情報を保存しました。顧客は両店舗の予約で選択できます。');
    } catch { notify('通信に失敗しました。登録一覧を確認してから再度お試しください。'); }
    finally { setSaving(false); }
  }
  async function saveQuickCustomer() {
    const name = quickCustomer.name.trim();
    const phone = quickCustomer.phone.trim();
    if (!quickCustomer.uses_marron && !quickCustomer.uses_resort_style) return notify('利用店舗を1つ以上選択してください。');
    if (!name || !phone) return notify('名前と電話番号を入力してください。');
    setSaving(true);
    const { data: existing, error: findError } = await supabase.from('resort_customers').select('*').eq('phone', phone).maybeSingle();
    if (findError) { notify(`顧客を確認できませんでした：${findError.message}`); setSaving(false); return; }
    if (existing) {
      const { error: attachError } = await supabase.from('resort_customers').update({ [brand === 'marron' ? 'uses_marron' : 'uses_resort_style']: true }).eq('id', existing.id);
      if (attachError) { notify('既存顧客の利用店舗を更新できませんでした。'); setSaving(false); return; }
      await load();
      setBooking((prev) => ({ ...prev, customer_id: existing.id }));
      setQuickCustomer(newCustomer()); setQuickCustomerOpen(false);
      notify('同じ電話番号の顧客が登録済みのため、既存顧客を選択しました。');
      setSaving(false); return;
    }
    const payload = { name, phone, line_name: quickCustomer.line_name?.trim() || null, notes: quickCustomer.notes || '', caution: quickCustomer.caution || '', is_blocked: false, uses_marron: quickCustomer.uses_marron, uses_resort_style: quickCustomer.uses_resort_style };
    const { data, error } = await supabase.from('resort_customers').insert(payload).select('*').single();
    if (error) { notify(error.code === '23505' ? '同じ電話番号の顧客が登録済みです。' : `保存できませんでした：${error.message}`); setSaving(false); return; }
    setCustomers((prev) => [data, ...prev.filter((c) => c.id !== data.id)]);
    setBooking((prev) => ({ ...prev, customer_id: data.id, is_first_visit: true }));
    setQuickCustomer(newCustomer()); setQuickCustomerOpen(false);
    notify('新規顧客を登録し、この予約の顧客に選択しました。');
    setSaving(false);
  }
  async function saveBooking(e) {
    e.preventDefault();
    if(inquiryMode)return saveInquiry();
    if (!stores.some(s => s.id === Number(booking.store_id))) return notify('選択中の店舗の拠点を指定してください。');
    if (!therapists.some(t => t.id === booking.therapist_id)) return notify('選択中の店舗の女の子を指定してください。');
    if (brand !== 'marron' && (!Number.isSafeInteger(payoutAdjustment) || !Number.isSafeInteger(resortPayout) || resortPayout < 0 || resortPayout > 2147483647 || payoutAdjustment < -2147483648 || payoutAdjustment > 2147483647)) {
      return notify('キャストバック調整は整数で、調整後の女子給料が0円以上になるように入力してください。');
    }
    let computed;
    if(brand==='marron'){try{computed=calculateMarron(booking)}catch(error){return notify(error.message)}}
    setSaving(true);
    const payload = { store_id: Number(booking.store_id), room_number: Number(booking.room_number), therapist_id: booking.therapist_id, customer_id: booking.customer_id, booking_date: booking.booking_date, start_time: booking.start_time, duration_minutes: Number(booking.duration_minutes), course_name: booking.course_name, base_price: Number(booking.base_price || 0), nomination_fee: Number(booking.nomination_fee || 0), extension_fee: Number(booking.extension_fee || 0), discount: Number(booking.discount || 0), therapist_payout: Number(booking.therapist_payout || 0), payment_method: booking.payment_method, status: booking.status, is_first_visit: booking.is_first_visit, notes: booking.notes };
    if(brand==='marron') Object.assign(payload,computed,{nomination_code:booking.nomination_code,extension_minutes:Number(booking.extension_minutes),option_fee:Number(booking.option_fee||0),price_adjustment:Number(booking.price_adjustment||0),payout_adjustment:Number(booking.payout_adjustment||0),pricing_version:1});
    if(brand!=='marron') Object.assign(payload,{therapist_payout:resortPayout,total_amount:total,option_fee:Number(booking.option_fee||0),payout_adjustment:payoutAdjustment,price_adjustment:Number(booking.price_adjustment||0),nomination_code:booking.nomination_code||'なし',extension_minutes:Number(booking.extension_minutes||0)});
    delete payload.store_amount;
    const q = booking.id ? supabase.from('resort_bookings').update(payload).eq('id', booking.id) : supabase.from('resort_bookings').insert(payload);
    const { error } = await q; notify(error ? `保存できませんでした：${error.message}` : '予約・会計情報を保存しました。');
    if (!error) {
      const { error: customerError } = await supabase.from('resort_customers').update({ [brand === 'marron' ? 'uses_marron' : 'uses_resort_style']: true }).eq('id', booking.customer_id);
      if (customerError) notify('予約は保存しましたが、顧客の利用店舗を更新できませんでした。顧客管理で確認してください。');
      setBooking(newBooking());setBookingCustomerSearch(''); await load();
    } setSaving(false);
  }
  function resetInquiry() {
    setInquiryId('');setInquiryMode(false);setBooking(newBooking());setBookingCustomerSearch('');
  }
  async function saveInquiry() {
    if(saving)return;
    if(!stores.some(s=>s.id===Number(booking.store_id)))return notify('問い合わせ先の店舗を選択してください。');
    if(booking.customer_id&&!customers.some(c=>c.id===booking.customer_id))return notify('登録済みの顧客を選択してください。');
    if(booking.therapist_id&&!therapists.some(t=>t.id===booking.therapist_id))return notify('選択中の店舗の女の子を選択してください。');
    const reason=(booking.inquiry_reason||'').trim();
    if(!reason||reason.length>500)return notify('不成約の理由を500文字以内で入力してください。');
    setSaving(true);
    try{
      const payload={store_id:Number(booking.store_id),customer_id:booking.customer_id||null,therapist_id:booking.therapist_id||null,inquiry_date:booking.booking_date,reason,notes:booking.notes||'',updated_at:new Date().toISOString()};
      const q=inquiryId?supabase.from('resort_booking_inquiries').update(payload).eq('id',inquiryId).in('store_id',stores.map(s=>s.id)):supabase.from('resort_booking_inquiries').insert(payload);
      const {data,error}=await q.select('id');
      if(error)return notify(`不成約を保存できませんでした：${error.message}`);
      if(!data?.length)return notify('保存結果を確認できませんでした。再ログインしてお試しください。');
      resetInquiry();await load();notify('不成約の問い合わせを保存しました。');
    }catch{notify('通信に失敗しました。登録一覧を確認してから再度お試しください。');}
    finally{setSaving(false);}
  }
  async function removeInquiry(id) {
    if(!confirm('この不成約の問い合わせを削除しますか？'))return;
    const {data,error}=await supabase.from('resort_booking_inquiries').delete().eq('id',id).in('store_id',stores.map(s=>s.id)).select('id');
    if(error||!data?.length)return notify('削除できませんでした。再ログインしてお試しください。');
    if(inquiryId===id)resetInquiry();await load();notify('不成約の問い合わせを削除しました。');
  }
  async function removeBooking(id) {
    if (!confirm('この予約を削除しますか？')) return;
    const { error } = await supabase.from('resort_bookings').delete().eq('id', id);
    notify(error ? `削除できませんでした：${error.message}` : '予約を削除しました。'); if (!error) await load();
  }
  function exportCsv() {
    const head = ['日付','開始','店舗','ルーム','女の子','顧客','電話','コース','分','売上','バック','実質売上','支払','状態','不成約理由','メモ'];
    const rows = monthRows.map((b) => [b.booking_date,b.start_time?.slice(0,5),b.resort_stores?.name,roomDisplayName(b.store_id, b.room_number, `ルーム${b.room_number}`),b.resort_therapists?.name,b.resort_customers?.name,b.resort_customers?.phone,b.course_name,b.duration_minutes,b.total_amount,b.therapist_payout,b.total_amount-b.therapist_payout,b.payment_method,labels[b.status],'',b.notes]);
    rows.push(...monthInquiries.map(i=>[i.inquiry_date,'',i.resort_stores?.name,'',i.resort_therapists?.name||'',i.resort_customers?.name||'',i.resort_customers?.phone||'','', '',0,0,0,'','不成約',i.reason,i.notes]));
    const blob = new Blob(['\ufeff' + [head, ...rows].map((r) => r.map(csv).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${brand}-${month}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  return <section>
    <nav className="admin-subtabs">{[['dashboard','今日'],['bookings','予約・会計'],['customers','顧客管理'],['activity','稼働状況'],['report','集計・月報']].map(([k,l]) => <button key={k} className={view === k ? 'active' : ''} onClick={() => setView(k)}>{l}</button>)}</nav>
    {['bookings','activity'].includes(view) && <div className="admin-toolbar"><label>対象月<input type="month" value={month} onChange={(e) => {if(/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value))setMonth(e.target.value)}} /></label>{view === 'bookings' && <button onClick={exportCsv}>CSV出力</button>}</div>}
    {view === 'report' && <MonthlyReport stores={allStores} />}
    {view === 'dashboard' && <>
      {todayAlerts.length > 0 && <div className="admin-today-alerts" aria-label="要対応">
        {todayAlerts.map(alert => <button key={alert.key} type="button" className={`admin-today-alert ${alert.tone}`} onClick={alert.run}>
          <span>{alert.label}</span><span>{alert.action} ›</span>
        </button>)}
      </div>}
      <div className="admin-metrics admin-today-metrics">
        <Metric label="本営業日の売上" value={yen(metrics.today)} />
        <Metric label="本営業日の予約" value={`${todayBookings.length}件`} />
        <Metric label="本営業日の出勤" value={`${metrics.workers}人`} />
        <Metric label="未会計" value={`${unpaidRows.length}件`} warn={unpaidRows.length > 0} />
      </div>
      <div className="admin-quick-actions" aria-label="クイックアクション">
        <button type="button" onClick={() => setView('bookings')}>＋ 予約を追加</button>
        <button type="button" onClick={() => setView('customers')}>顧客検索</button>
        <button type="button" onClick={() => onNavigate?.('schedules')}>出勤確認</button>
        <button type="button" onClick={() => onNavigate?.('media')}>投稿・媒体</button>
      </div>
      <section className="admin-panel admin-next-panel">
        <div className="admin-panel-title"><h2>次の動き</h2><span>{todayBusiness} 営業分</span></div>
        {nextMovements.length ? <div className="admin-next-list">
          {nextMovements.map(item => <button key={item.key} type="button" className="admin-next-row"
            onClick={() => item.destination === 'bookings' ? setView('bookings') : onNavigate?.('schedules')}>
            <time>{item.time}</time>
            <span><strong>{item.title}</strong><small>{item.detail}</small></span>
            <span className="admin-next-status">{item.status}</span>
          </button>)}
        </div> : <p className="admin-empty">本営業日の予約・出勤予定はありません。</p>}
      </section>
      <RoomTimeline stores={stores} bookings={bookings} schedules={schedules} />
      <details className="admin-booking-accordion admin-monthly-details">
        <summary>月次の詳細数字<span>{month}・開く／閉じる</span></summary>
        <div className="admin-monthly-details-body">
          <div className="admin-toolbar">
            <label>対象月<input type="month" value={month} onChange={(e) => {if(/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value))setMonth(e.target.value)}} /></label>
          </div>
          <div className="admin-metrics admin-finance-metrics">
            <Metric label={`${month} 売上`} value={yen(monthSales)} />
            <Metric label="クレジット売上" value={yen(cardSales)} />
            <Metric label="PayPay売上" value={yen(paypaySales)} />
            <Metric label="店舗実質売上" value={yen(monthSales-monthPayout)} />
            <Metric label="利益" value={expensesReady?yen(monthSales-monthPayout-expenseTotal):'—'} />
            <Metric label="予約件数" value={`${monthRows.length}件`} />
            <Metric label="問い合わせ件数" value={`${inquiryCount}件`} />
            <Metric label="不成約件数" value={`${monthInquiries.length}件`} />
            <Metric label="経費合計" value={expensesReady?yen(expenseTotal):'—'} />
          </div>
          <Table head={['店舗','問い合わせ','不成約','会計件数','売上','クレジット','PayPay','バック','店舗実質売上','利益','経費']} rows={storeRows.map((s) => [s.name,`${s.inquiries}件`,`${s.lost}件`,`${s.count}件`,yen(s.sales),yen(s.card),yen(s.paypay),yen(s.payout),yen(s.sales-s.payout),expensesReady?yen(s.sales-s.payout-s.cost):'—',expensesReady?yen(s.cost):'—'])} />
          <p>問い合わせ件数＝登録された予約件数＋不成約件数。同じ問い合わせを重複登録しないでください。</p>
          <p>利益＝対象月の店舗実質売上−対象月の経費</p>
          <section className="admin-panel">
            <h2>営業日別の売上</h2>
            <p>日別・月別の売上は、予約開始時刻が各日10:00〜翌朝5:00の会計済み予約を集計します（日本時間）。</p>
            <Table head={['営業日', '会計件数', '売上', 'バック', '店舗実質売上']} rows={dailySalesRows(bookings, month)} />
          </section>
          <details className="admin-booking-accordion">
            <summary>経費の入力・明細<span>対象月の経費合計：{expensesReady?yen(expenseTotal):'—'}</span></summary>
            <ExpensesPanel key={`${brand}-${month}`} stores={stores} month={month} rows={monthExpenses} ready={expensesReady} onSaved={load}/>
          </details>
        </div>
      </details>
    </>}
    {['bookings','activity'].includes(view) && <div className="admin-toolbar"><label>対象月<input type="month" value={month} onChange={(e) => {if(/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value))setMonth(e.target.value)}} /></label>{view === 'bookings' && <button onClick={exportCsv}>CSV出力</button>}</div>}
    {view === 'report' && <MonthlyReport stores={allStores} />}
    {view === 'dashboard' && <><RoomTimeline stores={stores} bookings={bookings} schedules={schedules} /><div className="admin-metrics admin-finance-metrics"><Metric label="本営業日の売上" value={yen(metrics.today)} /><Metric label={`${month} 売上`} value={yen(monthSales)} /><Metric label="クレジット売上" value={yen(cardSales)} /><Metric label="PayPay売上" value={yen(paypaySales)} /><Metric label="店舗実質売上" value={yen(monthSales-monthPayout)} /><Metric label="利益" value={expensesReady?yen(monthSales-monthPayout-expenseTotal):'—'} /><Metric label="予約件数" value={`${monthRows.length}件`} /><Metric label="問い合わせ件数" value={`${inquiryCount}件`} /><Metric label="不成約件数" value={`${monthInquiries.length}件`} /><Metric label="本営業日の出勤" value={`${metrics.workers}人`} /><Metric label="未会計" value={`${metrics.unpaid}件`} warn={metrics.unpaid > 0} /><Metric label="経費合計" value={expensesReady?yen(expenseTotal):'—'}/></div><Table head={['店舗','問い合わせ','不成約','会計件数','売上','クレジット','PayPay','バック','店舗実質売上','利益','経費']} rows={storeRows.map((s) => [s.name,`${s.inquiries}件`,`${s.lost}件`,`${s.count}件`,yen(s.sales),yen(s.card),yen(s.paypay),yen(s.payout),yen(s.sales-s.payout),expensesReady?yen(s.sales-s.payout-s.cost):'—',expensesReady?yen(s.cost):'—'])} /><p>問い合わせ件数＝登録された予約件数＋不成約件数。同じ問い合わせを重複登録しないでください。</p><p>利益＝対象月の店舗実質売上−対象月の経費</p><details className="admin-booking-accordion"><summary>経費の入力・明細<span>対象月の経費合計：{expensesReady?yen(expenseTotal):'—'}</span></summary><ExpensesPanel key={`${brand}-${month}`} stores={stores} month={month} rows={monthExpenses} ready={expensesReady} onSaved={load}/></details></>}
    {view === 'dashboard' && <section className="admin-panel">
      <h2>営業日別の売上</h2>
      <p>日別・月別の売上は、予約開始時刻が各日10:00〜翌朝5:00の会計済み予約を集計します（日本時間）。</p>
      <Table head={['営業日', '会計件数', '売上', 'バック', '店舗実質売上']} rows={dailySalesRows(bookings, month)} />
    </section>}
    {view === 'bookings' && <><p>対象月は営業日で絞り込みます。深夜の予約は実際の開始日で入力してください（例：11月7日2:00は11月6日の営業分）。</p><form className="admin-panel admin-form" onSubmit={saveBooking}><div className="admin-panel-title"><h2>{inquiryId?'不成約を編集':booking.id ? '予約・会計を編集' : inquiryMode?'不成約を登録':'予約を登録'}</h2>{(booking.id||inquiryId) && <button type="button" onClick={resetInquiry}>新規登録に戻る</button>}</div>
      <label className="admin-switch"><input type="checkbox" checked={inquiryMode} disabled={Boolean(booking.id||inquiryId||saving)} onChange={e=>{setInquiryMode(e.target.checked);setBooking({...newBooking(),store_id:booking.store_id,customer_id:booking.customer_id,booking_date:booking.booking_date});}}/>不成約（問い合わせのみ・予約枠や売上に含めない）</label>
      {!booking.id&&!inquiryId && <div style={{marginBottom:'18px'}}><button type="button" onClick={()=>setQuickCustomerOpen((v)=>!v)}>{quickCustomerOpen ? '新規顧客登録を閉じる' : '＋ 新規顧客登録'}</button></div>}
      {quickCustomerOpen && !booking.id&&!inquiryId && <div className="admin-panel" style={{marginBottom:'22px',padding:'18px'}}><div className="admin-panel-title"><h3>新規顧客を登録</h3></div><div className="admin-grid"><Input label="名前" value={quickCustomer.name} set={(v)=>setQuickCustomer({...quickCustomer,name:v})}/><Input label="電話番号" type="tel" value={quickCustomer.phone} set={(v)=>setQuickCustomer({...quickCustomer,phone:v})}/><Input label="LINE名（任意）" required={false} value={quickCustomer.line_name||''} set={(v)=>setQuickCustomer({...quickCustomer,line_name:v})}/></div><CustomerBrands value={quickCustomer} set={setQuickCustomer}/><label>接客メモ<textarea rows="2" value={quickCustomer.notes} onChange={(e)=>setQuickCustomer({...quickCustomer,notes:e.target.value})}/></label><label>注意事項<textarea rows="2" value={quickCustomer.caution} onChange={(e)=>setQuickCustomer({...quickCustomer,caution:e.target.value})}/></label><button className="admin-primary" type="button" disabled={saving} onClick={saveQuickCustomer}>顧客を登録して予約に選択</button></div>}
      <div className="booking-customer-search">
        <label>顧客検索<input type="search" placeholder="名前・電話番号・LINE名で検索" value={bookingCustomerSearch} onChange={e=>setBookingCustomerSearch(e.target.value)} autoComplete="off"/></label>
        <div className="admin-row-actions"><button type="button" onClick={()=>setBookingCustomerSearch('')} disabled={!bookingCustomerSearch}>検索をクリア</button><span role="status">{bookingCustomerMatches.length}件の候補</span></div>
        {bookingCustomerSearch&&!bookingCustomerMatches.length&&<p>一致する顧客がいません。検索条件を変えるか、新規顧客を登録してください。</p>}
        {selectedBookingCustomer&&<p>選択中：{selectedBookingCustomer.name}（{selectedBookingCustomer.phone}）</p>}
      </div>
      {inquiryMode?<><div className="admin-grid admin-grid-3"><Select label="店舗" value={booking.store_id} set={v=>setBooking({...booking,store_id:v})} options={stores.map(s=>[s.id,s.name])}/><Input label="問い合わせ日" type="date" value={booking.booking_date} set={v=>setBooking({...booking,booking_date:v})}/><label>顧客（任意）<select value={booking.customer_id||''} onChange={e=>setBooking({...booking,customer_id:e.target.value})}><option value="">未登録・未選択</option>{bookingCustomerOptions.map(c=><option key={c.id} value={c.id}>{c.name}（{c.phone}）</option>)}</select></label><label>女の子（任意）<select value={booking.therapist_id||''} onChange={e=>setBooking({...booking,therapist_id:e.target.value})}><option value="">未定</option>{therapists.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label></div><label>不成約の理由（必須）<textarea required maxLength={500} rows={3} value={booking.inquiry_reason||''} onChange={e=>setBooking({...booking,inquiry_reason:e.target.value})}/></label><label>メモ<textarea rows={3} maxLength={2000} value={booking.notes||''} onChange={e=>setBooking({...booking,notes:e.target.value})}/></label><button className="admin-primary" disabled={saving}>不成約を保存</button></>:brand==='marron'?<MarronBookingFields booking={booking} setBooking={setBooking} customers={bookingCustomerOptions} stores={stores} therapists={therapists} labels={labels}/>:<>
      <div className="admin-grid marron-booking-grid">
      <Select label="顧客" value={booking.customer_id} set={(v)=>setBooking({...booking,customer_id:v})} options={bookingCustomerOptions.map((c)=>[c.id,`${c.name}（${c.phone}）${c.is_blocked?' ⚠':''}`])} />
      <Select label="店舗" value={booking.store_id} set={(v)=>setBooking({...booking,store_id:v})} options={stores.map((s)=>[s.id,s.name])} />
      <Select label="ルーム" value={booking.room_number} set={(v)=>setBooking({...booking,room_number:v})} options={[[1,roomDisplayName(booking.store_id, 1, 'ルーム1')],[2,'ルーム2']]} />
      <Select label="女の子" value={booking.therapist_id} set={(v)=>setBooking({...booking,therapist_id:v})} options={therapists.map((t)=>[t.id,t.name])} />
      <Input label="日付" type="date" value={booking.booking_date} set={(v)=>setBooking({...booking,booking_date:v})} /><Select label="開始時間" value={booking.start_time} set={(v)=>setBooking({...booking,start_time:v})} options={savedOption(quarterHours,booking.start_time).filter(([v])=>v!=='')} />
      <Select label="コース名" value={booking.course_name} set={(v)=>{const course=resortCourses.find(([name])=>name===v);setBooking({...booking,course_name:v,...(course?{duration_minutes:course[1]+Number(booking.extension_minutes||0),base_price:course[2]}:{})});}} options={[...(booking.course_name&&!resortCourses.some(([name])=>name===booking.course_name)?[[booking.course_name,`${booking.course_name}（保存済み）`]]:[]),...resortCourses.map(([name,,price])=>[name,`${name}（${yen(price)}）`])]} /><Select label="延長料金" value={booking.extension_fee} set={(v)=>{const minutes=Number(v)/4000*20;setBooking({...booking,extension_fee:Number(v),extension_minutes:minutes,duration_minutes:Number(booking.duration_minutes)-Number(booking.extension_minutes||0)+minutes});}} options={savedOption(resortExtensions,booking.extension_fee)} /><Select label="割引・割増" value={Number(booking.price_adjustment||0)-Number(booking.discount||0)} set={(v)=>setBooking({...booking,price_adjustment:Math.max(0,Number(v)),discount:Math.max(0,-Number(v))})} options={savedOption(resortAdjustments,Number(booking.price_adjustment||0)-Number(booking.discount||0))} />
      <Select label="オプション料金" value={booking.option_fee ?? 0} set={value=>setBooking({...booking,option_fee:Number(value)})}
        options={savedOption(resortOptionFees, booking.option_fee ?? 0)} />
      <label>キャストバック調整<input type="number" step="1" value={booking.payout_adjustment ?? 0}
        onChange={event=>setBooking({...booking,payout_adjustment:event.target.value})} /><small>＋で増額／−で減額</small></label>
      <div aria-hidden="true" className="marron-grid-spacer" />
      <Select label="指名料" value={resortNominationValue} set={(v)=>{const choice=resortNominations.find(([code])=>code===v);if(choice)setBooking({...booking,nomination_code:v,nomination_fee:choice[2]});}} options={resortNominationOptions} />
      <Select label="支払方法" value={booking.payment_method} set={(v)=>setBooking({...booking,payment_method:v})} options={[['unpaid','未会計'],['cash','現金'],['card','カード'],['paypay','PayPay'],['other','その他']]} />
      <Select label="状態" value={booking.status} set={(v)=>setBooking({...booking,status:v})} options={Object.entries(labels)} />
      <Input label="施術時間（分）" type="number" value={booking.duration_minutes} set={(v)=>setBooking({...booking,duration_minutes:v})} />
      <Input label="コース料金" type="number" value={booking.base_price} set={(v)=>setBooking({...booking,base_price:v})} />
      {resortAutoPayout?<label>女子給料（自動計算）<input type="number" readOnly value={resortPayout}/></label>:<Input label="女子給料（調整前・手入力）" type="number" value={booking.therapist_payout} set={(v)=>setBooking({...booking,therapist_payout:v})} />}
    </div>
      <label className="admin-switch"><input type="checkbox" checked={booking.is_first_visit} onChange={(e)=>setBooking({...booking,is_first_visit:e.target.checked})}/>初回来店</label>
    </>}
    {!inquiryMode&&<>{brand==='marron'&&<p className="marron-duration">施術時間：<strong>{marronCalculation?`${marronCalculation.duration_minutes}分`:'コースを選択してください'}</strong>（コース＋延長）</p>}
    <label>メモ<textarea rows="3" value={booking.notes} onChange={(e)=>setBooking({...booking,notes:e.target.value})}/></label>{brand==='marron'?<><div className="marron-totals" aria-live="polite"><Metric label="支払い額" value={marronCalculation?yen(marronCalculation.total_amount):'—'}/><Metric label="キャストバック" value={marronCalculation?yen(marronCalculation.therapist_payout):'—'}/><Metric label="店落ち" value={marronCalculation?yen(marronCalculation.store_amount):'—'}/></div>{pricingError&&<p role="alert">{pricingError}</p>}</>:<><div className="marron-totals" aria-live="polite"><Metric label="売上" value={yen(total)}/><Metric label="女子給料" value={yen(resortPayout)}/><Metric label="店落ち" value={yen(total-resortPayout)}/></div><p>オプション料金は売上に加算します。女子給料にはキャストバック調整を加え、店落ちは売上から調整後の女子給料を引いた金額です。</p>{booking.course_name&&!resortAutoPayout&&<p>保存済みの料金です。指定のコース・延長・指名料を選び直すと女子給料を自動計算します。</p>}</>}<button className="admin-primary" disabled={saving}>保存</button></>}</form>
    <section className="admin-panel"><h2>未会計（全期間・${unpaidRows.length}件）</h2><p>対象月に関係なく未会計の予約を表示します。会計後は支払方法を変更してください。</p><div className="admin-table-wrap"><table className="admin-table admin-card-table"><thead><tr><th>日時</th><th>店舗・女の子</th><th>顧客</th><th>金額</th><th>状態</th><th>操作</th></tr></thead><tbody>{unpaidRows.map(b=><tr key={b.id}><td data-label="日時">{b.booking_date}<small>{b.start_time?.slice(0,5)}</small></td><td data-label="店舗・女の子">{b.resort_stores?.name}<small>{b.resort_therapists?.name}</small></td><td data-label="顧客">{b.resort_customers?.name}<small>{b.resort_customers?.phone}</small></td><td data-label="金額">{yen(b.total_amount)}</td><td data-label="状態"><span className="admin-badge reserved">未会計</span><small>{labels[b.status]}</small></td><td data-label="操作"><button type="button" onClick={()=>{setInquiryMode(false);setInquiryId('');setBooking({...newBooking(),...b,...(brand==='marron'?{}:{therapist_payout:Number(b.therapist_payout||0)-Number(b.payout_adjustment||0)}),store_id:String(b.store_id),room_number:String(b.room_number),start_time:b.start_time?.slice(0,5)||''});setMonth(bookingBusinessDate(b).slice(0,7));scrollTo({top:0,behavior:'smooth'});}}>編集</button></td></tr>)}</tbody></table>{!unpaidRows.length&&<p className="admin-empty">未会計の予約はありません。</p>}</div></section>
    <details className="admin-booking-accordion"><summary>予約・会計一覧（{monthRows.length}件）<span>開く／閉じる</span></summary><div className="admin-table-wrap admin-table-section"><table className="admin-table admin-card-table"><thead><tr>{['日時','店舗・ルーム・女の子','顧客','コース','売上','状態','操作'].map((h)=><th key={h}>{h}</th>)}</tr></thead><tbody>{monthRows.map((b)=><tr key={b.id}><td data-label="日時">{b.booking_date}<small>{b.start_time?.slice(0,5)}</small></td><td data-label="店舗・ルーム・女の子">{roomDisplayName(b.store_id, b.room_number, `${b.resort_stores?.name} ルーム${b.room_number}`)}<small>{b.resort_therapists?.name}</small></td><td data-label="顧客">{b.resort_customers?.name}<small>{b.resort_customers?.phone}</small></td><td data-label="コース">{b.course_name}<small>{b.duration_minutes}分</small></td><td data-label="売上">{yen(b.total_amount)}<small>実質 {yen(b.total_amount-b.therapist_payout)}</small></td><td data-label="状態"><span className={`admin-badge ${b.status}`}>{b.payment_method==='unpaid'?'未会計':labels[b.status]}</span></td><td data-label="操作"><div className="admin-row-actions"><button onClick={()=>{setInquiryMode(false);setInquiryId('');setBooking({...newBooking(),...b,...(brand==='marron'?{}:{therapist_payout:Number(b.therapist_payout||0)-Number(b.payout_adjustment||0)}),store_id:String(b.store_id),room_number:String(b.room_number),start_time:b.start_time?.slice(0,5)||''});scrollTo({top:0,behavior:'smooth'});}}>編集</button><button className="danger" onClick={()=>removeBooking(b.id)}>削除</button></div></td></tr>)}</tbody></table>{!monthRows.length&&<p className="admin-empty">対象月の予約はありません。</p>}</div></details><details className="admin-booking-accordion"><summary>不成約の問い合わせ（{monthInquiries.length}件）<span>開く／閉じる</span></summary><div className="admin-table-wrap admin-table-section"><table className="admin-table admin-card-table"><thead><tr>{['日付','店舗','顧客','女の子','理由・メモ','操作'].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{monthInquiries.map(i=><tr key={i.id}><td data-label="日付">{i.inquiry_date}</td><td data-label="店舗">{i.resort_stores?.name}</td><td data-label="顧客">{i.resort_customers?.name||'未登録'}<small>{i.resort_customers?.phone||''}</small></td><td data-label="女の子">{i.resort_therapists?.name||'未定'}</td><td data-label="理由・メモ">{i.reason}<small>{i.notes}</small></td><td data-label="操作"><div className="admin-row-actions"><button onClick={()=>{setInquiryMode(true);setInquiryId(i.id);setBooking({...newBooking(),store_id:String(i.store_id),customer_id:i.customer_id||'',therapist_id:i.therapist_id||'',booking_date:i.inquiry_date,inquiry_reason:i.reason,notes:i.notes});scrollTo({top:0,behavior:'smooth'});}}>編集</button><button className="danger" onClick={()=>removeInquiry(i.id)}>削除</button></div></td></tr>)}</tbody></table>{!monthInquiries.length&&<p className="admin-empty">対象月の不成約はありません。</p>}</div></details></>}
    {view === 'customers' && <><form className="admin-panel admin-form" onSubmit={saveCustomer}><div className="admin-panel-title"><h2>{customer.id?'顧客情報を編集':'顧客を新規登録'}</h2>{customer.id&&<button type="button" onClick={()=>setCustomer(newCustomer())}>新規登録に戻る</button>}</div><div className="admin-grid"><Input label="名前" value={customer.name} set={(v)=>setCustomer({...customer,name:v})}/><Input label="電話番号" type="tel" value={customer.phone} set={(v)=>setCustomer({...customer,phone:v})}/><Input label="LINE名（任意）" required={false} value={customer.line_name||''} set={(v)=>setCustomer({...customer,line_name:v})}/><label className="admin-switch"><input type="checkbox" checked={customer.is_blocked} onChange={(e)=>setCustomer({...customer,is_blocked:e.target.checked})}/>要注意・受付不可</label></div><CustomerBrands value={customer} set={setCustomer}/><label>接客メモ<textarea rows="3" value={customer.notes} onChange={(e)=>setCustomer({...customer,notes:e.target.value})}/></label><label>注意事項<textarea rows="3" value={customer.caution} onChange={(e)=>setCustomer({...customer,caution:e.target.value})}/></label><button className="admin-primary" disabled={saving}>顧客情報を保存</button></form><div className="admin-toolbar"><label>顧客検索<input type="search" placeholder="名前・電話番号・LINE名で検索" value={search} onChange={(e)=>{setSearch(e.target.value);setCustomerPage(1);}}/></label><label>利用履歴<select value={customerFilter} onChange={e=>{setCustomerFilter(e.target.value);setCustomerPage(1);}}><option value="all">すべて</option><option value="both">両店舗利用</option><option value="marron">MarroNのみ</option><option value="resort">Resort-styleのみ</option><option value="none">来店履歴なし</option></select></label><span role="status">{customerRows.length}件中 {customerRows.length?(currentCustomerPage-1)*20+1:0}〜{Math.min(currentCustomerPage*20,customerRows.length)}件を表示（直近の来店順）</span></div><div className="admin-table-wrap"><table className="admin-table admin-card-table"><thead><tr>{['顧客','電話番号','利用店舗・来店','最終来店','累計利用額','操作'].map((h)=><th key={h}>{h}</th>)}</tr></thead><tbody>{visibleCustomers.map((c)=><tr key={c.id} className={c.is_blocked?'blocked':''}><td data-label="顧客"><strong>{c.name}</strong>{c.is_blocked&&<span className="admin-badge danger">要注意</span>}<small>{c.line_name? `LINE: ${c.line_name}`:''}</small></td><td data-label="電話番号">{c.phone}</td><td data-label="利用店舗・来店">MarroN {c.marronVisits}回<small>Resort-style {c.resortVisits}回</small></td><td data-label="最終来店">{c.last}</td><td data-label="累計利用額">{yen(c.total)}<small>MarroN {yen(c.marronTotal)}／Resort-style {yen(c.resortTotal)}</small></td><td data-label="操作"><button onClick={()=>{setCustomer({...blankCustomer,...c});scrollTo({top:0,behavior:'smooth'});}}>編集</button></td></tr>)}</tbody></table></div>{!customerRows.length&&<p className="admin-empty">該当する顧客はいません。</p>}<div className="admin-row-actions" aria-label="顧客一覧のページ切り替え"><button type="button" disabled={currentCustomerPage===1} onClick={()=>setCustomerPage(currentCustomerPage-1)}>前へ</button><span>{currentCustomerPage} / {customerPageCount} ページ</span><button type="button" disabled={currentCustomerPage===customerPageCount} onClick={()=>setCustomerPage(currentCustomerPage+1)}>次へ</button></div></>}
    {view === 'activity' && <><h2 className="admin-section-heading">本営業日のルーム稼働状況</h2><div className="admin-room-grid">{roomRows.map((room) => <article className={`admin-room-card ${room.active ? 'in-use' : ''}`} key={`${room.store.id}-${room.roomNumber}`}><div className="admin-room-card-head"><h3>{roomDisplayName(room.store.id, room.roomNumber, `${room.store.name.replace('店','')}ルーム${room.roomNumber}`)}</h3><span>{room.active ? '利用中' : '空き'}</span></div>{room.active ? <><strong>{room.active.resort_therapists?.name}</strong><p>{room.active.start_time?.slice(0,5)}〜（{room.active.duration_minutes}分）</p><small>お客様：{room.active.resort_customers?.name}</small></> : <p className="admin-room-empty">現在は空いています</p>}{room.next && room.next.id !== room.active?.id && <p className="admin-room-next">次回 {room.next.start_time?.slice(0,5)}〜　{room.next.resort_therapists?.name}</p>}</article>)}</div><h2 className="admin-section-heading">女の子別 月間稼働</h2><p>稼働率＝完了した施術時間 ÷ 実働時間。未入力の出勤は予定時間で暫定計算し、当日欠勤は0分です。100%を超える場合は予約と出勤実績を確認してください。</p><Table head={['女の子','接客','施術時間','実働時間','稼働率','売上','バック','指名','リピート']} rows={activity.map((t)=>[t.name,`${t.count}件`,`${t.minutes}分`,<>{t.workMinutes}分{t.pending>0&&<small>予定ベース {t.pending}件含む</small>}</>,t.utilization===null?'—':`${t.utilization}%${t.pending?'（暫定）':''}`,yen(t.sales),yen(t.payout),`${t.nomination}件`,`${t.repeat}件`])} /></>}
  </section>;
}

function Metric({ label, value, warn }) { return <article className={warn?'warning':''}><span>{label}</span><strong>{value}</strong></article>; }
function Input({ label, value, set, type='text', required=true }) { return <label>{label}<input required={required} type={type} min={type==='number'?'0':undefined} value={value} onChange={(e)=>set(e.target.value)}/></label>; }
function Select({ label, value, set, options }) { return <label>{label}<select required value={value} onChange={(e)=>set(e.target.value)}><option value="">選択してください</option>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>; }
function Table({ head, rows }) { return <div className="admin-table-wrap"><table className="admin-table admin-card-table"><thead><tr>{head.map((h)=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=><td key={j} data-label={head[j]}>{v}</td>)}</tr>)}</tbody></table></div>; }


function CustomerBrands({ value, set }) { return <fieldset><legend>利用店舗の登録（予約時にも自動で記録）</legend>{[['uses_marron','MarroN利用'],['uses_resort_style','Resort-style利用']].map(([key,label]) => <label key={key} className="admin-switch"><input type="checkbox" checked={Boolean(value[key])} onChange={e => set({...value,[key]:e.target.checked})}/>{label}</label>)}</fieldset>; }

