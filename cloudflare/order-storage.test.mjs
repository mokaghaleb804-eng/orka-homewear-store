import test from "node:test";
import assert from "node:assert/strict";
import {persistStagingOrder} from "./order-storage.mjs";
import {buildOrderDraft} from "./order-draft.mjs";
const root="https://example.invalid/documents";
const body={requestId:"synthetic-test-0001",customer:"Test Customer",phone:"01000000000",address:"Synthetic address only",gov:"الجيزة",items:[{productId:"101",size:"6",qty:1}]};
const quote=()=>({items:[{productId:"101",size:"6",qty:1,unitPriceEGP:520}],subtotalEGP:520,shippingEGP:80,totalEGP:600});
test("create once and verify identical retry; reject changed payload",async()=>{
 const order=await buildOrderDraft(body,"test-user",quote);
 let stored;
 const fetcher=async(url,opts)=>{
  assert.ok(url.startsWith(root+"/checkoutStagingOrders"));
  if(opts.method==="POST"){
   if(stored)return new Response(null,{status:409});
   stored=JSON.parse(opts.body);return new Response(null,{status:200});
  }
  return Response.json(stored);
 };
 const args={root,token:"test",order,fetcher};
 assert.equal((await persistStagingOrder(args)).created,true);
 assert.equal(stored.fields.totalEGP.integerValue,"600");
 assert.equal((await persistStagingOrder(args)).created,false);
 const changed=await buildOrderDraft({...body,address:"Different synthetic address"},"test-user",quote);
 await assert.rejects(persistStagingOrder({...args,order:changed}),/REQUEST_CONFLICT/);
});
test("reject non-preview order before network",async()=>{
 const order=await buildOrderDraft(body,"test-user",quote);
 await assert.rejects(persistStagingOrder({root,token:"test",order:{...order,preview:false},fetcher:()=>assert.fail("network")}),/INVALID_STAGING_ORDER/);
});
