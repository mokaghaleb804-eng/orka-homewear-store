import test from 'node:test';
import assert from 'node:assert/strict';
import {handleCustomerCheckout} from './customer-checkout.mjs';
import worker, {createCheckoutWorker} from './worker.js';
import launchDraft from '../config/catalog-launch-draft.json' with {type:'json'};
import shippingDraft from '../config/shipping-launch-draft.json' with {type:'json'};

const origin = 'https://orka-homewear-store-47h.pages.dev';
const root = 'https://firestore.test/documents';
const orderInput = {
  requestId: '3ae074ac-d464-46e9-a276-f6e63128f954',
  checkoutMode: 'registered',
  customer: 'اختبار أوركا',
  phone: '01000000000',
  address: 'عنوان تجريبي للاختبار',
  gov: 'الجيزة',
  items: [{productId:'101',size:'6',qty:1}]
};
function fixture() {
  const stored = new Map();
  let time = Date.now();
  let price = 520;
  let user = 'customer-1';
  const env = {
    CHECKOUT_LIVE_ENABLED:'true',
    CHECKOUT_QUOTE_SECRET:'only-for-local-test-0000000000000000',
    CHECKOUT_RATE_LIMIT:{limit:async()=>({success:true})}
  };
  async function fetcher(input, init) {
    const url = new URL(input);
    const id = url.searchParams.get('documentId') ?? url.pathname.split('/').at(-1);
    if (init.method !== 'POST') {
      return stored.has(id)?Response.json(stored.get(id)):Response.json({}, {status:404});
    }
    if (stored.has(id)) return Response.json({}, {status:409});
    stored.set(id,JSON.parse(init.body));
    return Response.json(stored.get(id),{status:201});
  }
  const invoke = (path,body) => handleCustomerCheckout(new Request('https://worker.test'+path,{
    method:'POST',
    headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.1'},
    body:JSON.stringify(body)
  }),env,{
    headers:{},
    now:()=>time,
    authenticate:async()=>({uid:user,mode:'registered'}),
    quote({items}){
      if (!price) throw Error('UNAVAILABLE');
      return {items:items.map(item=>({...item,name:'طقم أوركا',unitPriceEGP:price})),subtotalEGP:price,shippingEGP:80,totalEGP:price+80};
    },
    orderStore:async()=>({root,token:'local-only',fetcher})
  });
  return {invoke,stored,env,advance:()=>{time+=360000;},changePrice:value=>{price=value;},switchUser:()=>{user='customer-2';}};
}

test('confirmation saves one admin-readable order and returns the same receipt after an expired quote',async()=>{
  const {invoke,stored,advance,changePrice}=fixture();
  const quote=await (await invoke('/checkout/quote',{...orderInput,totalEGP:1})).json();
  assert.equal(quote.totalEGP,600);
  let request={...orderInput,quoteId:quote.quoteId};
  const responses=await Promise.all([invoke('/orders',request),invoke('/orders',request)]);
  const [first,second]=await Promise.all(responses.map(response=>response.json()));
  assert.equal(first.orderId,second.orderId);
  assert.equal(stored.size,1);
  const {fields}=stored.get(first.orderId);
  assert.equal(fields.total.integerValue,'600');
  assert.equal(fields.shippingEGP.integerValue,'80');
  assert.equal(fields.loyaltyEligible.booleanValue,false);
  assert.ok(fields.createdAt.timestampValue);
  advance();
  changePrice(null);
  const retry=await (await invoke('/orders',request)).json();
  assert.deepEqual(retry,{orderId:first.orderId,totalEGP:600,reused:true});
});

test('confirmation rejects changed prices, address, identities, and expiry before any write',async()=>{
  const {invoke,stored,changePrice,switchUser,advance}=fixture();
  const quote=await (await invoke('/checkout/quote',orderInput)).json();
  const request={...orderInput,quoteId:quote.quoteId};
  assert.equal((await invoke('/orders',{...request,address:'عنوان تجريبي مختلف'})).status,412);
  changePrice(535);
  assert.equal((await invoke('/orders',request)).status,412);
  changePrice(520);
  advance();
  assert.equal((await invoke('/orders',request)).status,412);
  switchUser();
  assert.equal((await invoke('/orders',request)).status,412);
  assert.equal(stored.size,0);
});

test('deployed entry points remain guarded and accept the Pages origin only for allowed routes',async()=>{
  const url='https://worker.test/orders';
  const post=new Request(url,{method:'POST',headers:{Origin:origin}});
  assert.equal((await worker.fetch(post,{})).status,503);
  const preflight=await worker.fetch(new Request(url,{method:'OPTIONS',headers:{Origin:origin}}),{});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),origin);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'),/X-Firebase-AppCheck/);
  const blocked=await worker.fetch(new Request(url,{method:'OPTIONS',headers:{Origin:origin+'.example'}}),{});
  assert.equal(blocked.status,403);
});

test('a live flag alone cannot open customer checkout with draft launch data',async()=>{
  const {env}=fixture();
  const worker=createCheckoutWorker({
    launch:{...launchDraft,catalogApproved:false},
    shipping:{...shippingDraft,shippingApproved:false,coveredGovernorates:[]}
  });
  const response=await worker.fetch(new Request('https://worker.test/checkout/availability',{
    headers:{Origin:origin}
  }),env);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),origin);
  assert.deepEqual(await response.json(),{checkoutEnabled:false,governorates:[]});
  const health=await worker.fetch(new Request('https://worker.test/health'),env);
  assert.equal((await health.json()).checkoutEnabled,false);
  for(const path of ['/checkout/quote','/orders']){
    const request=new Request('https://worker.test'+path,{method:'POST',headers:{Origin:origin}});
    assert.equal((await worker.fetch(request,env)).status,503);
  }
  const preview=await worker.fetch(new Request('https://worker.test/preview/quote',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify(orderInput)
  }),env);
  const quote=await preview.json();
  assert.equal(quote.totalEGP,600);
  assert.equal(quote.checkoutEnabled,false);
});

test('availability advertises only explicitly covered governorates for an approved launch',async()=>{
  const {env}=fixture();
  const worker=createCheckoutWorker({
    launch:{catalogApproved:true,catalog:{101:{...launchDraft.catalog[101],active:true,maxPerOrder:10}}},
    shipping:{...shippingDraft,shippingApproved:true,coveredGovernorates:['الجيزة','غير معروفة']}
  });
  const response=await worker.fetch(new Request('https://worker.test/checkout/availability',{
    headers:{Origin:origin}
  }),env);
  assert.deepEqual(await response.json(),{checkoutEnabled:true,governorates:['الجيزة']});
});
