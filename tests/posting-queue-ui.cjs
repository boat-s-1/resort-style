const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),swc=require('next/dist/build/swc');
const text=n=>typeof n==='string'?n:Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):'';
function all(n,p){if(!n||typeof n!=='object')return [];if(Array.isArray(n))return n.flatMap(x=>all(x,p));return [...(p(n)?[n]:[]),...all(n.props?.children,p)]}

function mount(){
  const channels=[
    {brand:'marron',channel:'ranking',display_name:'エステランキング',post_url:'https://www.esthe-ranking.jp/shop/news/',is_active:true},
    {brand:'marron',channel:'estama',display_name:'エスタマ',post_url:'https://estama.jp/admin/news/',is_active:true},
    {brand:'resort-style',channel:'ranking',display_name:'エステランキング',post_url:'https://www.esthe-ranking.jp/shop/news/',is_active:true},
    {brand:'resort-style',channel:'estama',display_name:'エスタマ',post_url:'https://estama.jp/admin/news/',is_active:true},
  ];
  const items=channels.map(ch=>({business_date:'2030-12-27',brand:ch.brand,channel:ch.channel,pattern:'attendance',theme:'weekday',
    title:'タイトル',body:'本文',status:'pending',version:1,generated_at:'2030-12-27T00:30:00Z',warning:null,applied_price:null}));
  const result={business_date:'2030-12-27',view_date:'2030-12-27',notice:null,items,channels,prices:[
    {brand:'marron',newcomer_price:11500,newcomer_label:'新規70分'},
    {brand:'resort-style',newcomer_price:null,newcomer_label:''},
  ]};
  const supabase={rpc:async()=>({data:result,error:null})};
  let values=[],refs=[],effects=[],callbacks=[],i=0,ri=0,ei=0,ci=0;
  const react={
    useState(v){const k=i++;if(!(k in values))values[k]=typeof v==='function'?v():v;return [values[k],x=>values[k]=typeof x==='function'?x(values[k]):x]},
    useRef(v){const k=ri++;if(!(k in refs))refs[k]={current:v};return refs[k]},
    useCallback(f){const k=ci++;if(!(k in callbacks))callbacks[k]=f;return callbacks[k]},
    useEffect(f,deps){const k=ei++;const prev=effects[k];
      const changed=!prev||!deps||deps.some((d,j)=>d!==prev.deps?.[j]);
      if(changed){prev?.cleanup?.();effects[k]={deps,cleanup:f()||undefined}}},
  };
  const styles=new Proxy({},{get:(_,k)=>String(k)});
  const mod={exports:{}};
  vm.runInNewContext(swc.transformSync(fs.readFileSync('app/admin/PostingQueue.js','utf8'),
    {jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'automatic'}}},module:{type:'commonjs'}}).code,
    {module:mod,exports:mod.exports,console,URL,
     require:n=>n==='react'?react:n.includes('supabase')?{supabase}:n.endsWith('.css')?{__esModule:true,default:styles}:require(n),
     window:{setInterval:()=>1,clearInterval(){},addEventListener(){},removeEventListener(){}},
     document:{visibilityState:'visible',addEventListener(){},removeEventListener(){}},
     navigator:{clipboard:{writeText:async()=>{}}}});
  const render=()=>{i=0;ri=0;ei=0;ci=0;return mod.exports.default({visible:true,revision:0,userId:'admin'})};
  return {render};
}

test('posting destination requires store confirmation before opening, cancel keeps it closed',async()=>{
  const m=mount();
  m.render();
  await new Promise(r=>setTimeout(r,20));
  let tree=m.render();
  // No direct link to the destination before confirmation.
  assert.equal(all(tree,n=>n.type==='a'&&String(n.props.href).includes('esthe-ranking')).length,0);
  const open=()=>all(m.render(),n=>n.type==='button'&&text(n)==='投稿先を開く')[0];
  assert.ok(open(), 'buttons: '+all(tree,n=>n.type==='button').map(text).join(' | ')+' text: '+text(tree).slice(0,600));
  open().props.onClick();
  tree=m.render();
  const dialog=all(tree,n=>n.props?.role==='alertdialog')[0];
  assert.ok(dialog);
  assert.equal(dialog.props['aria-modal'],'true');
  assert.match(text(dialog),/エステランキング側で Esthe de MarroN のアカウントにログインしているか確認してください/);
  assert.match(text(dialog),/違う店舗にログインしていると、その店舗へ投稿されてしまいます/);
  const confirm=all(dialog,n=>n.type==='a')[0];
  assert.equal(confirm.props.href,'https://www.esthe-ranking.jp/shop/news/');
  assert.equal(confirm.props.target,'_blank');
  assert.match(confirm.props.rel,/noopener/);
  // Cancel closes without opening.
  all(dialog,n=>n.type==='button'&&text(n)==='キャンセル')[0].props.onClick();
  assert.equal(all(m.render(),n=>n.props?.role==='alertdialog').length,0);
  // Switching channel changes the warning's store/media wording.
  all(m.render(),n=>n.type==='button'&&text(n).includes('Resort-style')&&text(n).includes('エスタマ'))[0].props.onClick();
  open().props.onClick();
  tree=m.render();
  const dialog2=all(tree,n=>n.props?.role==='alertdialog')[0];
  assert.match(text(dialog2),/エスタマ側で Resort-style のアカウントにログインしているか確認してください/);
  assert.equal(all(dialog2,n=>n.type==='a')[0].props.href,'https://estama.jp/admin/news/');
});
