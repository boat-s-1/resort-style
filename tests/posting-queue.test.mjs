import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const migration = await readFile(new URL('../db/posting-queue.sql', import.meta.url),'utf8');
const rollback = await readFile(new URL('../db/posting-queue.rollback.sql', import.meta.url),'utf8');
const admin = '00000000-0000-0000-0000-000000000001';
const other = '00000000-0000-0000-0000-000000000002';
const shift = '00000000-0000-0000-0000-000000000011';
const therapist = '00000000-0000-0000-0000-000000000021';
const day = '2030-12-27'; // Injected fixture, never compared to the wall clock.
const fixture = `
 create role anon; create role authenticated;
 create schema auth;
 create function auth.uid() returns uuid language sql stable as $f$
   select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
 $f$;
 grant usage on schema auth to authenticated,anon;
 create table public.resort_admins(user_id uuid primary key);
 grant select on public.resort_admins to authenticated;
 create table public.resort_stores(id smallint primary key,brand_code text);
 create table public.resort_therapists(id uuid primary key,name text,brand_codes text[],is_published boolean);
 create table public.resort_schedules(id uuid primary key,therapist_id uuid,store_id smallint,work_date date,
   start_time time,end_time time,note text,is_published boolean);
 create table public.resort_schedule_attendance(schedule_id uuid primary key,status text,actual_start_time time,actual_end_time time,note text);
 insert into public.resort_admins values ('${admin}');
 insert into public.resort_stores values (1,'marron'),(2,'resort-style');
 insert into public.resort_therapists values
   ('${therapist}','合成スタッフA',array['marron'],true),
   ('00000000-0000-0000-0000-000000000022','非公開スタッフ',array['marron'],false),
   ('00000000-0000-0000-0000-000000000023','別店舗スタッフ',array['resort-style'],true);
 insert into public.resort_schedules values
   ('${shift}','${therapist}',1,'${day}','19:00','02:00','内部連絡を転記しない',true),
   ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000022',1,'${day}','12:00','15:00','秘密',true),
   ('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000023',2,'${day}','10:00','13:00','秘密',true);
`;
async function setup(t) {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(fixture);
  await db.exec(migration);
  return db;
}
const one = async (db, sql, params=[]) => (await db.query(sql,params)).rows[0];
const sync = (db,when,early=false) => db.query('select posting_queue_internal.sync($1,$2)',[when,early]);
const row = (db,date=day) => one(db,"select * from posting_queue_items where business_date=$1 and brand='marron' and channel='ranking'",[date]);
const render = async (db,pattern,brand='marron',date=day,theme='weekday',channel='ranking') =>
  (await one(db,`select posting_queue_internal.render($1,$2,$3,$4,posting_queue_internal.snapshot($1,$2),
   (select p from posting_price_settings p where brand=$2),$5) as value`,[date,brand,pattern,theme,channel])).value;
async function role(db,user) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
  await db.exec('set role authenticated');
}
async function action(db,action,args={}) {
  return (await one(db,'select public.resort_posting_queue_action($1,$2) as result',[action,JSON.stringify(args)])).result;
}

test('three patterns, brand isolation, public-only roster, overnight and no notes',async t=>{
  const db=await setup(t);
  const a=await render(db,'attendance'),p=await render(db,'price'),d=await render(db,'discount');
  assert.match(a.title,/出勤情報|営業中/);
  assert.match(a.body,/・合成スタッフA 19:00〜翌2:00/);
  assert.match(a.body,/ご予約・空き状況は店舗までお問い合わせください。\nEsthe de MarroN$/);
  assert.doesNotMatch(a.body,/内部連絡|非公開スタッフ|別店舗スタッフ/);
  assert.match(p.title,/12,000円/); assert.match(p.body,/通常60分/); assert.match(p.body,/12,000円/);
  assert.match(d.title,/新規様/); assert.match(d.body,/11,500円/);
  for (const v of [p,d]) assert.match(v.body,/ルーム料金・指名料は別料金です。/);
  const r=await render(db,'price','resort-style');
  assert.match(r.body,/ノーマル60分/); assert.match(r.body,/10,000円/); assert.doesNotMatch(r.body,/合成スタッフA/);
  const rt=await one(db,"select posting_queue_internal.shift_time('00:00','02:00') as v");
  assert.equal(rt.v,'翌0:00〜翌2:00');
});
test('date-injected themes, rotation and business boundary',async t=>{
  const db=await setup(t);
  for (const [date,expected] of [['2030-02-05','weekday'],['2030-02-09','weekend'],['2030-12-19','weekday'],['2030-12-20','year_end'],['2030-12-28','year_end'],['2031-01-02','new_year'],['2030-04-01','weekday']]) {
    assert.equal((await one(db,'select posting_queue_internal.suggest_theme($1) as theme',[date])).theme,expected);
  }
  const a=await render(db,'attendance','marron','2030-02-05','weekday');
  const b=await render(db,'attendance','marron','2030-02-06','weekday');
  assert.notEqual(a.body.split('\n')[0],b.body.split('\n')[0]);
  assert.match((await render(db,'attendance','marron',day,'rain')).body,/雨|足元|天気/);
  assert.equal((await one(db,"select posting_queue_internal.business_day('2030-12-28 05:00+09')::text as d")).d,day);
  assert.equal((await one(db,"select posting_queue_internal.business_day('2030-12-28 05:00:01+09')::text as d")).d,'2030-12-28');
});
test('approved initial copy set: counts, season by month, brand/channel rotation',async t=>{
  const db=await setup(t);
  const lead=v=>v.body.split('\n')[0];
  const dates=(start,n)=>Array.from({length:n},(_,i)=>{
    const d=new Date(start+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+i);
    return d.toISOString().slice(0,10);
  });
  // Attendance themes: 5 phrases each (season: 3 per season), all distinct
  // over consecutive days, so the same store/media never repeats next day.
  for (const theme of ['weekday','weekend','year_end','new_year','rain']) {
    const leads=[];
    for (const date of dates('2030-02-04',5)) leads.push(lead(await render(db,'attendance','marron',date,theme)));
    assert.equal(new Set(leads).size,5,theme);
    for (const text of leads) assert.doesNotMatch(text,/\{store\}|\{weekday\}|\{date\}/);
  }
  for (const [start,marker] of [['2030-04-01',/春|新生活|暖かく/],['2030-07-01',/暑|夏/],
      ['2030-10-01',/秋|過ごしやすい|肌寒く/],['2030-01-15',/寒い|冬|冷えた/]]) {
    const leads=[];
    for (const date of dates(start,3)) leads.push(lead(await render(db,'attendance','marron',date,'season')));
    assert.equal(new Set(leads).size,3,start);
    for (const text of leads) assert.match(text,marker);
  }
  // Attendance titles rotate over the approved 3.
  const titles=[];
  for (const date of dates('2030-02-04',3)) titles.push((await render(db,'attendance','marron',date,'weekday')).title);
  assert.equal(new Set(titles).size,3);
  for (const title of titles) assert.match(title,/Esthe de MarroN/);
  // Price / discount titles and leads rotate over the approved 3 each.
  for (const pattern of ['price','discount']) {
    const seenTitles=new Set(),seenLeads=new Set();
    for (const date of dates('2030-02-04',3)) {
      const v=await render(db,pattern,'marron',date,'weekday');
      seenTitles.add(v.title); seenLeads.add(lead(v));
      assert.match(v.body,/ルーム料金・指名料は別料金です。/);
      assert.doesNotMatch(v.body,/\{price\}|\{price_label\}|\{store\}/);
    }
    assert.equal(seenTitles.size,3,pattern+' titles');
    assert.equal(seenLeads.size,3,pattern+' leads');
  }
  // Same day, different store/media: phrases are offset, not identical.
  const sameDay=[];
  for (const [brand,channel] of [['marron','ranking'],['marron','estama'],['resort-style','ranking'],['resort-style','estama']]) {
    sameDay.push(lead(await render(db,'attendance',brand,'2030-02-04','weekday',channel)));
  }
  assert.equal(new Set(sameDay).size,4);
  // Resort-style discount stays unavailable while its newcomer price is unset.
  const blocked=await render(db,'discount','resort-style');
  assert.match(blocked.warning,/未設定/);
  assert.doesNotMatch(blocked.body,/新規様[0-9,]+円/);
});
test('09:30 generation, early shift change, no-op at 18:00 and uniqueness',async t=>{
  const db=await setup(t);
  await sync(db,day+' 09:29+09'); assert.equal(await row(db),undefined);
  await sync(db,day+' 09:30+09'); const before=await row(db);
  assert.ok(before);
  assert.equal((await one(db,'select count(*)::int as n from posting_queue_items')).n,4);
  await sync(db,day+' 18:00+09'); assert.equal((await row(db)).version,before.version);
  await sync(db,day+' 18:01+09'); assert.equal((await one(db,'select count(*)::int as n from posting_queue_items')).n,4);
  await assert.rejects(db.exec("insert into posting_queue_items select * from posting_queue_items limit 1"),/duplicate key/);
  await sync(db,'2030-12-28 08:00+09',true);
  assert.equal((await row(db,'2030-12-28')).status,'pending');
  assert.equal((await row(db)).status,'expired');
});
test('absence refreshes pending, post-change produces correction, no absent name',async t=>{
  const db=await setup(t);
  await sync(db,day+' 09:30+09');
  const first=await row(db);
  await db.query("insert into resort_schedule_attendance values ($1,'absent',null,null,'非公開備考')",[shift]);
  await sync(db,day+' 12:00+09');
  const absent=await row(db);
  assert.equal(absent.status,'pending'); assert.notEqual(absent.source_hash,first.source_hash);
  assert.doesNotMatch(absent.body,/合成スタッフA|非公開備考/);
  await db.query('delete from resort_schedule_attendance where schedule_id=$1',[shift]);
  await sync(db,day+' 12:01+09');
  await db.query("update posting_queue_items set status='posted',posted_at=$1,posted_by=$2 where business_date=$3 and brand='marron' and channel='ranking'",[day+' 12:01+09',admin,day]);
  await db.query("insert into resort_schedule_attendance values ($1,'absent',null,null,'非公開備考')",[shift]);
  await sync(db,day+' 12:02+09');
  const correction=await row(db);
  assert.equal(correction.status,'needs_revision'); assert.equal(correction.posted_by,admin);
  assert.doesNotMatch(correction.body,/合成スタッフA/);
  assert.notEqual(correction.content_hash,first.content_hash);
});
test('price warnings: unset, expired, not yet valid; Resort discount is rejected by RPC',async t=>{
  const db=await setup(t);
  assert.match((await render(db,'discount','resort-style')).warning,/未設定/);
  await db.exec("update posting_price_settings set valid_until='2030-12-26' where brand='marron'");
  assert.match((await render(db,'price')).warning,/期限切れ/);
  await db.exec("update posting_price_settings set valid_until=null,valid_from='2030-12-28' where brand='marron'");
  assert.match((await render(db,'price')).warning,/開始前/);
  await role(db,admin);
  const current=await action(db,'sync',{schedule_changed:true});
  const r=current.items.find(x=>x.brand==='resort-style'&&x.channel==='ranking');
  const result=await action(db,'pattern',{date:r.business_date,brand:r.brand,channel:r.channel,version:r.version,pattern:'discount',theme:r.theme});
  assert.match(result.notice,/未設定/);
  assert.equal(result.items.find(x=>x.brand===r.brand&&x.channel===r.channel).pattern,'attendance');
});
test('RLS and RPC deny non-admin and anon, admin writes only via RPC, actor/time audit, stale clicks',async t=>{
  const db=await setup(t);
  await role(db,admin);
  const result=await action(db,'sync',{schedule_changed:true});
  let item=result.items.find(x=>x.brand==='marron'&&x.channel==='ranking');
  const args={date:item.business_date,brand:item.brand,channel:item.channel,version:item.version};
  await assert.rejects(action(db,'posted',{brand:item.brand,channel:item.channel,version:item.version}),/営業日/);
  const updated=await action(db,'pattern',{...args,pattern:'price',theme:'rain'});
  item=updated.items.find(x=>x.brand==='marron'&&x.channel==='ranking');
  assert.equal(item.pattern,'price');
  assert.equal((await one(db,"select actor from posting_queue_audit where action='pattern'")).actor,admin);
  assert.match((await action(db,'posted',args)).notice,/更新されました/);
  const posted=await action(db,'posted',{...args,version:item.version,posted_by:other});
  item=posted.items.find(x=>x.brand==='marron'&&x.channel==='ranking');
  assert.equal(item.posted_by,admin); assert.equal(item.status,'posted');
  assert.ok(item.posted_at);
  await action(db,'unposted',{...args,version:item.version});
  await action(db,'price',{brand:'marron',lowest_price:12000,lowest_price_label:'通常60分',newcomer_price:11500,newcomer_label:'新規70分'});
  assert.equal((await one(db,"select actor from posting_queue_audit where action='price'")).actor,admin);
  await action(db,'channel',{brand:'marron',channel:'ranking',post_url:'https://example.test/post'});
  await assert.rejects(action(db,'channel',{brand:'marron',channel:'ranking',post_url:'https://user:password@example.test/'}),/check constraint/);
  await assert.rejects(db.exec("update posting_queue_items set status='posted'"),/permission denied/);
  await role(db,other);
  for (const table of ['posting_queue_items','posting_channels','posting_price_settings','posting_queue_audit']) {
    assert.equal((await one(db,`select count(*)::int as n from ${table}`)).n,0);
  }
  await assert.rejects(action(db,'sync'),/管理者権限/);
  await db.exec('reset role; set role anon');
  await assert.rejects(db.exec('select * from posting_queue_items'),/permission denied/);
  await assert.rejects(action(db,'sync'),/permission denied/);
});
test('unattended pg_cron jobs: UTC schedules, idempotent registration, rollback unschedules, wrapper not client-callable',async t=>{
  const db=await setup(t); // No pg_cron here: migration must skip registration, not fail.
  await role(db,admin);
  await assert.rejects(db.exec('select posting_queue_internal.run_scheduled_sync()'),/permission denied/);
  await db.exec('reset role; set role anon');
  await assert.rejects(db.exec('select posting_queue_internal.run_scheduled_sync()'),/permission denied/);
  await db.exec('reset role');
  await db.exec('select posting_queue_internal.run_scheduled_sync()'); // Owner/cron path runs.
  // Stub pg_cron (PGlite has no such extension) to exercise registration logic.
  await db.exec(`
   create schema cron;
   create table cron.job(jobid bigint generated always as identity primary key,
     jobname text unique, schedule text, command text, active boolean not null default true);
   create function cron.schedule(text,text,text) returns bigint language sql as $f$
     insert into cron.job(jobname,schedule,command) values ($1,$2,$3)
     on conflict (jobname) do update set schedule=excluded.schedule,command=excluded.command
     returning jobid $f$;
   create function cron.unschedule(bigint) returns boolean language sql as $f$
     delete from cron.job where jobid=$1 returning true $f$;
   insert into pg_catalog.pg_extension(oid,extname,extowner,extnamespace,extrelocatable,extversion)
     values ((select (max(oid::bigint)+1000)::oid from pg_catalog.pg_extension),'pg_cron',
       (select oid from pg_roles where rolname=current_user),
       (select oid from pg_namespace where nspname='pg_catalog'),false,'stub');
  `);
  await db.exec(migration);
  await db.exec(migration); // Reapplying must not duplicate jobs.
  const jobs=(await db.query('select jobname,schedule,command,active from cron.job order by jobname')).rows;
  assert.deepEqual(jobs.map(j=>[j.jobname,j.schedule]),[
    ['posting-queue-generate-0930-jst','30 0 * * *'],   // 09:30 JST = 00:30 UTC
    ['posting-queue-recheck-1800-jst','0 9 * * *'],     // 18:00 JST = 09:00 UTC
  ]);
  for (const j of jobs) { assert.match(j.command,/run_scheduled_sync/); assert.equal(j.active,true); }
  await db.exec(rollback);
  assert.equal((await one(db,'select count(*)::int as n from cron.job')).n,0);
  assert.equal((await one(db,"select to_regprocedure('posting_queue_internal.run_scheduled_sync()') as name")).name,null);
});
test('migration can be reapplied without resetting user settings; rollback leaves source tables intact',async t=>{
  const db=await setup(t);
  // Confirmed URLs are seeded for both brands (store is decided by login account).
  const urls=(await db.query('select brand,channel,post_url from posting_channels order by brand,channel')).rows;
  assert.deepEqual(urls.map(r=>[r.brand,r.channel,r.post_url]),[
    ['marron','estama','https://estama.jp/admin/news/'],
    ['marron','ranking','https://www.esthe-ranking.jp/shop/news/'],
    ['resort-style','estama','https://estama.jp/admin/news/'],
    ['resort-style','ranking','https://www.esthe-ranking.jp/shop/news/'],
  ]);
  await db.exec("update posting_price_settings set lowest_price=12345 where brand='marron'");
  await db.exec("update posting_channels set post_url='https://example.test/custom' where brand='marron' and channel='ranking'");
  await db.exec(migration);
  assert.equal((await one(db,"select lowest_price from posting_price_settings where brand='marron'")).lowest_price,12345);
  // Reapplying never overwrites an admin-changed URL.
  assert.equal((await one(db,"select post_url from posting_channels where brand='marron' and channel='ranking'")).post_url,'https://example.test/custom');
  await db.exec(rollback);
  assert.equal((await one(db,"select to_regclass('public.posting_queue_items') as name")).name,null);
  assert.equal((await one(db,'select count(*)::int as n from resort_schedules')).n,3);
});
