-- Review-only migration. No external calls or schedule/attendance triggers.
-- Unattended generation uses in-database pg_cron only (see the end of this file);
-- no service-role key, admin JWT or media credentials are involved.
begin;
create schema if not exists posting_queue_internal;
revoke all on schema posting_queue_internal from public, anon, authenticated;

create table if not exists public.posting_channels (
  brand text not null check (brand in ('marron','resort-style')),
  channel text not null check (channel in ('ranking','estama')),
  display_name text not null,
  post_url text check (post_url is null or (length(post_url)<=500 and post_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^?#@[:space:]]*)?$')),
  is_active boolean not null default true,
  primary key (brand,channel)
);
create table if not exists public.posting_price_settings (
  brand text primary key check (brand in ('marron','resort-style')),
  lowest_price integer check (lowest_price between 1 and 9999999),
  lowest_price_label text not null default '' check (length(lowest_price_label)<=100),
  newcomer_price integer check (newcomer_price between 1 and 9999999),
  newcomer_label text not null default '' check (length(newcomer_label)<=100),
  valid_from date, valid_until date,
  updated_by uuid, updated_at timestamptz not null default now(),
  check (valid_from is null or valid_until is null or valid_from<=valid_until),
  check (lowest_price is null or length(trim(lowest_price_label))>0),
  check (newcomer_price is null or length(trim(newcomer_label))>0)
);
create table if not exists public.posting_queue_items (
  business_date date not null,
  brand text not null,
  channel text not null,
  pattern text not null default 'attendance' check (pattern in ('attendance','price','discount')),
  theme text not null check (theme in ('weekday','weekend','year_end','new_year','season','rain')),
  title text not null, body text not null,
  source_snapshot jsonb not null check (jsonb_typeof(source_snapshot)='array'),
  source_hash text not null,
  content_hash text not null,
  applied_price jsonb, warning text,
  status text not null default 'pending' check (status in ('pending','needs_revision','posted','expired')),
  generated_at timestamptz not null, posted_at timestamptz, posted_by uuid, posted_url text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  version bigint not null default 1,
  primary key (business_date,brand,channel),
  foreign key (brand,channel) references public.posting_channels(brand,channel),
  check (status <> 'posted' or (posted_at is not null and posted_by is not null))
);
create table if not exists public.posting_queue_audit (
  id bigint generated always as identity primary key,
  actor uuid not null, occurred_at timestamptz not null default now(),
  action text not null, business_date date, brand text not null, channel text,
  detail jsonb not null default '{}'::jsonb
);
-- Only admin reads; all changes go through the checked RPC. No client-supplied actor.
do $$
declare t text;
begin
  foreach t in array array['posting_channels','posting_price_settings','posting_queue_items','posting_queue_audit'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('drop policy if exists posting_admin_read on public.%I',t);
    execute format('create policy posting_admin_read on public.%I for select to authenticated using (exists (select 1 from public.resort_admins a where a.user_id=(select auth.uid())))',t);
  end loop;
end $$;

-- Confirmed posting URLs (2026-12-20). Both media use the same URL for both
-- brands; the store is determined by the logged-in media account, so the UI
-- shows a store-confirmation warning before opening the destination.
-- on conflict do nothing: reapplying never overwrites an admin-changed URL.
insert into public.posting_channels(brand,channel,display_name,post_url) values
 ('marron','ranking','エステランキング','https://www.esthe-ranking.jp/shop/news/'),
 ('marron','estama','エスタマ','https://estama.jp/admin/news/'),
 ('resort-style','ranking','エステランキング','https://www.esthe-ranking.jp/shop/news/'),
 ('resort-style','estama','エスタマ','https://estama.jp/admin/news/')
on conflict (brand,channel) do nothing;
-- The supplied posting prices only. They do not change any booking/accounting prices.
-- NULL validity denotes an open-ended bound; administrators can set both dates.
insert into public.posting_price_settings(brand,lowest_price,lowest_price_label,newcomer_price,newcomer_label) values
 ('marron',12000,'通常60分',11500,'新規70分'),
 ('resort-style',10000,'ノーマル60分',null,'')
on conflict (brand) do nothing;

create or replace function posting_queue_internal.business_day(p_now timestamptz)
returns date language sql stable set search_path='' as $$
 select (p_now at time zone 'Asia/Tokyo')::date -
   case when (p_now at time zone 'Asia/Tokyo')::time <= time '05:00' then 1 else 0 end
$$;
create or replace function posting_queue_internal.suggest_theme(p_day date)
returns text language sql immutable set search_path='' as $$
 select case
   when extract(month from p_day)=12 and extract(day from p_day)>=20 then 'year_end'
   when extract(month from p_day)=1 and extract(day from p_day)<=7 then 'new_year'
   when extract(isodow from p_day) in (6,7) then 'weekend'
   else 'weekday' end
$$;
create or replace function posting_queue_internal.shift_time(p_start time,p_end time)
returns text language sql immutable set search_path='' as $$
 select (case when p_start<time '10:00' then '翌' else '' end) ||
   extract(hour from p_start)::int || ':' || lpad(extract(minute from p_start)::int::text,2,'0') || '〜' ||
   (case when p_start<time '10:00' or p_end<=p_start then '翌' else '' end) ||
   extract(hour from p_end)::int || ':' || lpad(extract(minute from p_end)::int::text,2,'0')
$$;
create or replace function posting_queue_internal.hash(p_value jsonb)
returns text language sql immutable set search_path='' as $$
 select encode(sha256(convert_to(p_value::text,'UTF8')),'hex')
$$;
-- This is the entire source snapshot: no notes, room assignments, private IDs
-- other than the schedule key, or contact information. Unpublished profiles
-- and shifts and absent staff are intentionally excluded.
create or replace function posting_queue_internal.snapshot(p_day date,p_brand text)
returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('schedule_id',x.id,'name',x.name,'start_time',x.st,'end_time',x.en)
   order by (case when x.st<time '10:00' then 1 else 0 end),x.st,x.name,x.id),'[]'::jsonb)
 from (
   select s.id,t.name,coalesce(a.actual_start_time,s.start_time) st,coalesce(a.actual_end_time,s.end_time) en
   from public.resort_schedules s
   join public.resort_stores st on st.id=s.store_id
   join public.resort_therapists t on t.id=s.therapist_id
   left join public.resort_schedule_attendance a on a.schedule_id=s.id
   where s.work_date=p_day and st.brand_code=p_brand and p_brand=any(t.brand_codes)
     and s.is_published and t.is_published and a.status is distinct from 'absent'
 ) x
 where x.st is not null and x.en is not null and x.st<>x.en
   and (x.st>=time '10:00' or x.st<=time '05:00')
   and (x.en>=time '10:00' or x.en<=time '05:00')
$$;
-- Template boundary: date/theme/pattern + sanitized snapshot + one price record.
-- Approved initial copy set (2026-12-20). Rotation is deterministic by
-- business date with a brand/channel offset, so the same store/media does not
-- repeat a phrase on consecutive days and the four drafts are not identical.
-- May later be replaced by an editable template table without changing the RPC.
drop function if exists posting_queue_internal.render(date,text,text,text,jsonb,public.posting_price_settings);
create or replace function posting_queue_internal.render(
 p_day date,p_brand text,p_pattern text,p_theme text,p_snapshot jsonb,p_price public.posting_price_settings,
 p_channel text default 'ranking'
) returns jsonb language plpgsql stable set search_path='' as $$
declare
 brand_name text := case p_brand when 'marron' then 'Esthe de MarroN' else 'Resort-style' end;
 rotation_offset int := (case p_brand when 'marron' then 0 else 2 end) +
   (case p_channel when 'estama' then 1 else 0 end);
 date_label text := to_char(p_day,'FMMM月FMDD日');
 weekday_label text := (array['月曜日','火曜日','水曜日','木曜日','金曜日','土曜日','日曜日'])[extract(isodow from p_day)::int];
 titles text[];
 phrases text[];
 lead_text text;
 roster text;
 title_text text;
 body_text text;
 price_value integer;
 price_label text;
 price_text text;
 applied jsonb;
 warning_text text;
begin
 phrases := case p_theme
   when 'weekday' then array[
     'お仕事の合間や帰り道に、ほっと一息つきませんか。本日も{store}でお待ちしております。',
     '忙しい平日こそ、短い時間のリフレッシュを。本日の出勤情報をお知らせします。',
     '今日も一日お疲れさまです。{store}でゆっくり羽を伸ばしていってください。',
     '平日のご褒美に。落ち着いた空間で、心も体もほぐれるひとときをどうぞ。',
     '週の途中、疲れがたまってくる頃ですね。本日も{store}は元気に営業しております。']
   when 'weekend' then array[
     '{weekday}のご褒美に。ゆっくりリフレッシュして、また新しい一週間を迎えませんか。',
     '週末は自分へのご褒美時間を。{store}でお待ちしております。',
     'お休みの日は、時間を気にせずゆったりと。本日の出勤情報をお知らせします。',
     '{weekday}の予定に、癒しのひとときをプラスしませんか。',
     '週末の夜は{store}で。落ち着いた空間でおくつろぎください。']
   when 'year_end' then array[
     '年末の慌ただしさの合間に、ゆっくりリフレッシュしませんか。本日も{store}でお待ちしております。',
     '今年の疲れは今年のうちに。年末のご褒美に、{store}へどうぞ。',
     '仕事納め前のラストスパート、無理は禁物です。短い時間でもほっと一息ついていってください。',
     '忘年会シーズンの合間に、心も体も整えるひとときを。',
     '年の瀬も{store}は元気に営業中です。本日の出勤情報をお知らせします。']
   when 'new_year' then array[
     '新しい一年の始まりに、心も体もすっきり整えませんか。{store}でお待ちしております。',
     '年始のご挨拶とともに、本日の出勤情報をお知らせします。今年もよろしくお願いいたします。',
     'お正月疲れのリセットに。ゆったりとした時間をお過ごしください。',
     '新年のスタートを、リフレッシュした体で迎えましょう。',
     '年始も{store}は元気に営業しております。お気軽にお問い合わせください。']
   when 'rain' then array[
     '雨の日は、店内でゆっくり過ごすのがおすすめです。本日も{store}でお待ちしております。',
     '足元の悪い中ですが、ほっと一息つきにいらしてください。',
     '雨音を聞きながら、落ち着いた時間をお過ごしください。',
     '天気が悪い日こそ、自分へのご褒美時間をどうぞ。',
     '雨の日も{store}は元気に営業中です。お気軽にお問い合わせください。']
   else case
     when extract(month from p_day) in (3,4,5) then array[
       '暖かくなってきましたね。春の訪れとともに、体もほぐしていきませんか。',
       '新生活で疲れがたまる季節です。{store}でほっと一息どうぞ。',
       '春風が心地よい季節になりました。本日も{store}でお待ちしております。']
     when extract(month from p_day) in (6,7,8) then array[
       '暑い日が続きますね。涼しい店内で、ゆっくりリフレッシュしていってください。',
       '夏の疲れはこまめにリセットを。本日の出勤情報をお知らせします。',
       '暑さでたまった疲れを、{store}でほぐしませんか。']
     when extract(month from p_day) in (9,10,11) then array[
       '過ごしやすい季節になりました。秋の夜長に、ゆったりとしたひとときをどうぞ。',
       '食欲の秋、リフレッシュの秋。{store}でお待ちしております。',
       '肌寒くなってきましたね。温かい空間でおくつろぎください。']
     else array[
       '寒い日が続きますね。温かい店内で、心も体もほぐれていってください。',
       '冬の疲れは{store}でリセットを。本日の出勤情報をお知らせします。',
       '冷えた体をゆっくり温めて、リフレッシュしませんか。']
   end end;
 select string_agg(
   '・' || replace(replace(x.value->>'name',chr(10),' '),chr(13),' ') || ' ' ||
     posting_queue_internal.shift_time((x.value->>'start_time')::time,(x.value->>'end_time')::time),
   chr(10) order by x.ordinality)
 into roster from jsonb_array_elements(p_snapshot) with ordinality x(value,ordinality);
 roster := coalesce(roster,'出勤予定は店舗へお問い合わせください。');

 if p_pattern in ('price','discount') then
   price_value := case p_pattern when 'price' then p_price.lowest_price else p_price.newcomer_price end;
   price_label := case p_pattern when 'price' then p_price.lowest_price_label else p_price.newcomer_label end;
   if price_value is null or coalesce(trim(price_label),'')='' then
     warning_text := '価格未設定：要確認';
   elsif p_price.valid_from is not null and p_day<p_price.valid_from then
     warning_text := '価格の適用開始前：要確認';
   elsif p_price.valid_until is not null and p_day>p_price.valid_until then
     warning_text := '価格の有効期限切れ：要確認';
   end if;
   applied := jsonb_build_object('price',price_value,'label',price_label,'valid_from',p_price.valid_from,'valid_until',p_price.valid_until);
 end if;

 if p_pattern='price' and warning_text is null then
   price_text := to_char(price_value,'FM9,999,990');
   titles := array['最安値{price}円でご案内｜{store}','{price_label} {price}円から｜{store}','本日も{price}円からご案内中｜{store}'];
   phrases := array[
     '本日は最安値{price}円（{price_label}）からご案内しております。初めての方も、まずはお気軽にお問い合わせください。',
     '{store}は{price_label} {price}円から。短い時間でもしっかりリフレッシュしていただけます。',
     'お試しにもおすすめの{price_label} {price}円からご案内中です。'];
 elsif p_pattern='discount' and warning_text is null then
   price_text := to_char(price_value,'FM9,999,990');
   titles := array['新規様{price}円でご案内｜{store}','初めての方へ 新規様{price}円｜{store}','新規様限定 {price_label} {price}円｜{store}'];
   phrases := array[
     '初めてご利用の新規様へ。本日は新規様{price}円（{price_label}）でご案内しております。',
     '{store}が初めての方に、新規様{price}円（{price_label}）をご用意しております。お気軽にお問い合わせください。',
     '新規様限定価格{price}円（{price_label}）でご案内中です。この機会にぜひお試しください。'];
 elsif p_pattern in ('price','discount') then
   titles := array['価格要確認｜{store}'];
   phrases := array[warning_text];
 else
   titles := array['本日の出勤情報｜{store}','{date}（{weekday}）の出勤情報｜{store}','本日も元気に営業中｜{store}'];
 end if;

 title_text := titles[((p_day-date '2000-01-01'+rotation_offset)%cardinality(titles)+cardinality(titles))%cardinality(titles)+1];
 lead_text := phrases[((p_day-date '2000-01-01'+rotation_offset)%cardinality(phrases)+cardinality(phrases))%cardinality(phrases)+1];
 title_text := replace(replace(replace(replace(replace(title_text,
   '{store}',brand_name),'{weekday}',weekday_label),'{date}',date_label),
   '{price}',coalesce(price_text,'')),'{price_label}',coalesce(price_label,''));
 lead_text := replace(replace(replace(replace(replace(lead_text,
   '{store}',brand_name),'{weekday}',weekday_label),'{date}',date_label),
   '{price}',coalesce(price_text,'')),'{price_label}',coalesce(price_label,''));

 body_text := lead_text;
 if p_pattern in ('price','discount') then
   body_text := body_text || chr(10) || 'ルーム料金・指名料は別料金です。';
 end if;
 body_text := body_text || chr(10) || chr(10) || roster || chr(10) || chr(10) ||
   'ご予約・空き状況は店舗までお問い合わせください。' || chr(10) || brand_name;
 return jsonb_build_object('title',title_text,'body',body_text,'applied_price',applied,'warning',warning_text);
end $$;
-- Serialized by the public entrypoint. An immutable date can be injected in local
-- tests, but the client cannot supply the server clock or source snapshot.
create or replace function posting_queue_internal.sync(p_now timestamptz,p_early boolean default false)
returns void language plpgsql set search_path='' as $$
declare
 d date := posting_queue_internal.business_day(p_now);
 local_time time := (p_now at time zone 'Asia/Tokyo')::time;
 c public.posting_channels%rowtype;
 q public.posting_queue_items%rowtype;
 price public.posting_price_settings%rowtype;
 snap jsonb; sh text; rendered jsonb; ch text;
 chosen_pattern text; chosen_theme text;
begin
 update public.posting_queue_items set status='expired',updated_at=p_now,version=version+1
 where business_date<d and status in ('pending','needs_revision');
 for c in select * from public.posting_channels where is_active order by brand,channel loop
   select * into q from public.posting_queue_items
    where business_date=d and brand=c.brand and channel=c.channel;
   if not found and local_time>time '05:00' and local_time<time '09:30' and not p_early then continue; end if;
   chosen_pattern := coalesce(q.pattern,'attendance');
   chosen_theme := coalesce(q.theme,posting_queue_internal.suggest_theme(d));
   select * into price from public.posting_price_settings where brand=c.brand;
   snap := posting_queue_internal.snapshot(d,c.brand);
   sh := posting_queue_internal.hash(snap);
   rendered := posting_queue_internal.render(d,c.brand,chosen_pattern,chosen_theme,snap,price,c.channel);
   ch := posting_queue_internal.hash(jsonb_build_array(rendered->>'title',rendered->>'body'));
   if q.business_date is null then
     insert into public.posting_queue_items(business_date,brand,channel,pattern,theme,title,body,source_snapshot,source_hash,content_hash,applied_price,warning,generated_at,created_at,updated_at)
       values(d,c.brand,c.channel,chosen_pattern,chosen_theme,rendered->>'title',rendered->>'body',snap,sh,ch,
         nullif(rendered->'applied_price','null'::jsonb),rendered->>'warning',p_now,p_now,p_now)
       on conflict(business_date,brand,channel) do nothing;
   elsif q.source_hash is distinct from sh or q.content_hash is distinct from ch
     or q.applied_price is distinct from nullif(rendered->'applied_price','null'::jsonb)
     or q.warning is distinct from rendered->>'warning' then
     update public.posting_queue_items set
       title=rendered->>'title',body=rendered->>'body',source_snapshot=snap,source_hash=sh,content_hash=ch,
       applied_price=nullif(rendered->'applied_price','null'::jsonb),warning=rendered->>'warning',
       status=case when status='posted' then 'needs_revision' else status end,
       generated_at=p_now,updated_at=p_now,version=version+1
     where business_date=d and brand=c.brand and channel=c.channel;
   end if;
 end loop;
end $$;

-- Unattended entrypoint for pg_cron (09:30 / 18:00 JST). Runs inside the
-- database as the job owner, so no service-role key or admin JWT is needed.
-- SECURITY DEFINER (owner = the role applying this SQL, normally postgres)
-- lets it maintain the queue tables despite RLS; EXECUTE is revoked from
-- public/anon/authenticated below, and the internal schema itself is not
-- usable by them, so clients cannot call it. The public RPC keeps its own
-- admin-JWT check and is not weakened. The advisory lock matches the RPC's,
-- so a cron run and an admin click can never interleave.
create or replace function posting_queue_internal.run_scheduled_sync()
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(32791,92017);
 perform posting_queue_internal.sync(clock_timestamp(),false);
end $$;

create or replace function public.resort_posting_queue_action(p_action text,p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid := auth.uid();
 instant timestamptz;
 d date;
 view_day date;
 b text := p_data->>'brand';
 c text := p_data->>'channel';
 q public.posting_queue_items%rowtype;
 price public.posting_price_settings%rowtype;
 rendered jsonb; msg text;
 chosen_pattern text; chosen_theme text;
 new_url text;
begin
 if actor is null or not exists(select 1 from public.resort_admins where user_id=actor) then
   raise exception '管理者権限が必要です' using errcode='42501';
 end if;
 if p_action is null or p_action not in ('sync','pattern','posted','unposted','price','channel') then raise exception '操作が不正です'; end if;
 -- Across admin tabs/sessions: do not let a stale click overwrite a newer draft.
 perform pg_advisory_xact_lock(32791,92017);
 instant := clock_timestamp();
 d := posting_queue_internal.business_day(instant);
 view_day := coalesce((p_data->>'date')::date,d);
 if p_action in ('pattern','posted','unposted') and p_data->>'date' is null then raise exception '原稿の営業日が必要です'; end if;
 if view_day>d then raise exception '未来の営業日は指定できません'; end if;
 if p_action<>'sync' and view_day<>d then raise exception '過去の原稿は変更できません'; end if;
 perform posting_queue_internal.sync(instant,p_action='sync' and coalesce((p_data->>'schedule_changed')::boolean,false));
 if p_action in ('pattern','posted','unposted') then
   select * into q from public.posting_queue_items where business_date=d and brand=b and channel=c;
   if not found then raise exception '投稿キューが未生成です'; end if;
   if q.version is distinct from (p_data->>'version')::bigint then
     msg := '原稿が更新されました。最新の内容を確認してください。';
   elsif not exists(select 1 from public.posting_channels where brand=b and channel=c and is_active) then
     msg := '停止中の媒体です。';
   elsif p_action='pattern' then
     chosen_pattern := p_data->>'pattern'; chosen_theme := p_data->>'theme';
     if chosen_pattern is null or chosen_pattern not in ('attendance','price','discount') or
       chosen_theme is null or chosen_theme not in ('weekday','weekend','year_end','new_year','season','rain') then
       raise exception 'パターン・テーマが不正です';
     end if;
     select * into price from public.posting_price_settings where brand=b;
     rendered := posting_queue_internal.render(d,b,chosen_pattern,chosen_theme,q.source_snapshot,price,c);
     if chosen_pattern='discount' and rendered->>'warning' is not null then
       msg := '新規様価格が未設定、または適用期間外です。';
     elsif (q.pattern,q.theme) is distinct from (chosen_pattern,chosen_theme) then
       update public.posting_queue_items set pattern=chosen_pattern,theme=chosen_theme,title=rendered->>'title',body=rendered->>'body',
         content_hash=posting_queue_internal.hash(jsonb_build_array(rendered->>'title',rendered->>'body')),
         applied_price=nullif(rendered->'applied_price','null'::jsonb),warning=rendered->>'warning',
         status=case when status='posted' then 'needs_revision' else status end,
         generated_at=instant,updated_at=instant,version=version+1
       where business_date=d and brand=b and channel=c;
       insert into public.posting_queue_audit(actor,action,business_date,brand,channel,detail)
       values(actor,'pattern',d,b,c,jsonb_build_object('from',q.pattern,'to',chosen_pattern,'theme_from',q.theme,'theme_to',chosen_theme));
     end if;
   elsif p_action='posted' then
     if q.warning is not null then
       msg := '価格条件を確認するまで投稿済みにできません。';
     elsif q.status in ('pending','needs_revision') then
       update public.posting_queue_items set status='posted',posted_by=actor,posted_at=instant,updated_at=instant,version=version+1
       where business_date=d and brand=b and channel=c;
       insert into public.posting_queue_audit(actor,action,business_date,brand,channel,detail)
       values(actor,'posted',d,b,c,jsonb_build_object('source_hash',q.source_hash,'content_hash',q.content_hash));
     end if;
   elsif q.status in ('posted','needs_revision') then
     update public.posting_queue_items set status='pending',posted_at=null,posted_by=null,posted_url=null,updated_at=instant,version=version+1
     where business_date=d and brand=b and channel=c;
     insert into public.posting_queue_audit(actor,action,business_date,brand,channel,detail)
     values(actor,'unposted',d,b,c,jsonb_build_object('previous_status',q.status));
   end if;
 elsif p_action='price' then
   if b is null or b not in ('marron','resort-style') then raise exception '店舗が不正です'; end if;
   select * into price from public.posting_price_settings where brand=b;
   insert into public.posting_price_settings(brand,lowest_price,lowest_price_label,newcomer_price,newcomer_label,valid_from,valid_until,updated_by,updated_at)
     values(b,(p_data->>'lowest_price')::integer,coalesce(trim(p_data->>'lowest_price_label'),''),(p_data->>'newcomer_price')::integer,
       coalesce(trim(p_data->>'newcomer_label'),''),(p_data->>'valid_from')::date,(p_data->>'valid_until')::date,actor,instant)
     on conflict(brand) do update set lowest_price=excluded.lowest_price,lowest_price_label=excluded.lowest_price_label,
       newcomer_price=excluded.newcomer_price,newcomer_label=excluded.newcomer_label,valid_from=excluded.valid_from,
       valid_until=excluded.valid_until,updated_by=actor,updated_at=instant;
   insert into public.posting_queue_audit(actor,action,business_date,brand,detail)
     values(actor,'price',d,b,jsonb_build_object('before',to_jsonb(price),'after',(select to_jsonb(p) from public.posting_price_settings p where brand=b)));
   perform posting_queue_internal.sync(instant,false);
 elsif p_action='channel' then
   new_url := nullif(trim(p_data->>'post_url'),'');
   update public.posting_channels set post_url=new_url where brand=b and channel=c;
   if not found then raise exception '媒体が不正です'; end if;
   insert into public.posting_queue_audit(actor,action,business_date,brand,channel)
     values(actor,'channel',d,b,c);
 end if;
 return jsonb_build_object('business_date',d,'view_date',view_day,'notice',msg,
   'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.brand,i.channel) from public.posting_queue_items i where i.business_date=view_day),'[]'::jsonb),
   'channels',coalesce((select jsonb_agg(to_jsonb(ch) order by ch.brand,ch.channel) from public.posting_channels ch),'[]'::jsonb),
   'prices',coalesce((select jsonb_agg(to_jsonb(p) order by p.brand) from public.posting_price_settings p),'[]'::jsonb));
end $$;
revoke all on all functions in schema posting_queue_internal from public,anon,authenticated;
revoke all on function public.resort_posting_queue_action(text,jsonb) from public,anon,authenticated;
grant execute on function public.resort_posting_queue_action(text,jsonb) to authenticated;

-- Unattended generation via pg_cron. Schedules are UTC: 09:30 JST = 00:30 UTC,
-- 18:00 JST = 09:00 UTC. Job names carry the JST time to avoid confusion.
-- Registration is idempotent: any existing job with the same name is removed
-- first, so reapplying this SQL never duplicates jobs. If the pg_cron
-- extension is not enabled (local tests, or production before it is switched
-- on), registration is skipped with a notice instead of failing; enable
-- pg_cron (Supabase Dashboard > Integrations > Cron, or
-- "create extension pg_cron with schema pg_catalog;") and reapply this SQL.
-- Dynamic SQL keeps this block parseable where the cron schema does not exist.
-- Even if these jobs stop, opening the admin screen still generates/reconciles
-- drafts, so unattended failure degrades to the previous manual-open flow.
do $$
declare j record;
begin
 if not exists (select 1 from pg_catalog.pg_extension where extname='pg_cron') then
   raise notice 'pg_cron extension is not enabled: unattended posting-queue jobs were not registered. Enable pg_cron and reapply db/posting-queue.sql.';
   return;
 end if;
 for j in select * from (values
   ('posting-queue-generate-0930-jst','30 0 * * *'),
   ('posting-queue-recheck-1800-jst','0 9 * * *')
 ) as v(jobname,schedule) loop
   execute 'select cron.unschedule(jobid) from cron.job where jobname=$1' using j.jobname;
   execute 'select cron.schedule($1,$2,$3)'
     using j.jobname, j.schedule, 'select posting_queue_internal.run_scheduled_sync()';
 end loop;
end $$;
commit;
