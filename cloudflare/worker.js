import {handleOrderFulfillment} from './order-shipment.mjs';
import {verifyAdminIdentity, verifyCheckoutIdentity} from './checkout-auth.mjs';
import {checkoutIsEnabled, handleCustomerCheckout, readCheckoutBody} from './customer-checkout.mjs';
import {persistStagingOrder} from "./order-storage.mjs";
import {buildOrderDraft} from "./order-draft.mjs";
import launchDraft from "../config/catalog-launch-draft.json" with {type:"json"};
import shippingDraft from "../config/shipping-launch-draft.json" with {type:"json"};

function priceCart(body,{catalog,fees,live=false}) {
  if (!body || !Array.isArray(body.items) || body.items.length<1 || body.items.length>20 || typeof body.gov!=="string" || !Object.hasOwn(fees,body.gov)) throw Error("INVALID_CART");
  let subtotal=0,totalQty=0;
  const seen=new Set();
  const quantitiesByProduct=new Map();
  const items=body.items.map(item=>{
    if(!item || typeof item.productId!=="string" || typeof item.size!=="string" || !Number.isSafeInteger(item.qty) || item.qty<1 || item.qty>10) throw Error("INVALID_ITEM");
    if(!Object.hasOwn(catalog,item.productId)) throw Error("INVALID_PRODUCT");
    const p=catalog[item.productId], k=item.productId+":"+item.size;
    if(seen.has(k)||!p.sizes.includes(item.size)||(live&&p.active!==true)) throw Error("INVALID_VARIANT");
    const productQty=(quantitiesByProduct.get(item.productId)||0)+item.qty;
    if(live&&(!Number.isInteger(p.maxPerOrder)||productQty>p.maxPerOrder)) throw Error("INVALID_QUANTITY");
    quantitiesByProduct.set(item.productId,productQty);
    seen.add(k);
    const unitPriceEGP=p.priceEGPBySize[item.size];
    if(!Number.isSafeInteger(unitPriceEGP)||unitPriceEGP<=0) throw Error("INVALID_PRICE");
    totalQty+=item.qty; subtotal+=unitPriceEGP*item.qty;
    return {productId:item.productId,name:p.name,size:item.size,qty:item.qty,unitPriceEGP};
  });
  if(totalQty>30) throw Error("INVALID_QUANTITY");
  const shippingEGP=fees[body.gov];
  return {preview:true,checkoutEnabled:false,items,subtotalEGP:subtotal,shippingEGP,totalEGP:subtotal+shippingEGP,paymentMethod:"COD"};
}
const fulfillmentRoutes = new Map([
  ['/admin/orders/ship', 'shipped'],
  ['/admin/orders/deliver', 'delivered']
]);
const project = "orka-homewear-e63db";
const firestoreRoot = "https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents";
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const enc = value => b64(new TextEncoder().encode(JSON.stringify(value)));
let cached = null, pending = null;
async function getAccessToken(env) {
    const a = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    if(a.project_id !== project || a.client_email !== "orka-checkout@orka-homewear-e63db.iam.gserviceaccount.com") throw Error("INVALID_ACCOUNT");
    const pem = a.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
    const key = await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
    const now = Math.floor(Date.now()/1000);
    const assertion = enc({alg:"RS256",typ:"JWT"})+"."+enc({iss:a.client_email,scope:"https://www.googleapis.com/auth/datastore",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+300});
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(assertion));
    const token = await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:assertion+"."+b64(new Uint8Array(signature))}),signal:AbortSignal.timeout(8000)});
    if(!token.ok) throw Error("TOKEN_FAILED");
    const {access_token} = await token.json();
    if(!access_token) throw Error("TOKEN_MISSING");
    return access_token;
}
async function saveSyntheticOrder(env, order) {
  const token=await getAccessToken(env);
  const root="https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents";
  const path="_checkoutDiagnostics/"+order.orderId;
  const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
  const fields={requestHash:{stringValue:order.requestHash},totalEGP:{integerValue:String(order.totalEGP)},synthetic:{booleanValue:true}};
  const created=await fetch(root+"/_checkoutDiagnostics?documentId="+order.orderId,{method:"POST",headers,body:JSON.stringify({fields}),signal:AbortSignal.timeout(8000)});
  if(!created.ok && created.status!==409) throw Error("WRITE_FAILED");
  if(created.body) await created.body.cancel();
  const read=await fetch(root+"/"+path,{headers,signal:AbortSignal.timeout(8000)});
  if(!read.ok) throw Error("READ_FAILED");
  const doc=await read.json();
  if(doc.fields?.requestHash?.stringValue!==order.requestHash || doc.fields?.synthetic?.booleanValue!==true || Number(doc.fields?.totalEGP?.integerValue)!==order.totalEGP) throw Error("MISMATCH");
  return created.status===409?"existing":"created";
}
async function probe(env) {
  try {
    const access_token=await getAccessToken(env);
    const response = await fetch("https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents:batchGet",{method:"POST",headers:{Authorization:"Bearer "+access_token,"Content-Type":"application/json"},body:JSON.stringify({documents:["projects/"+project+"/databases/(default)/documents/_health/orka-checkout-probe"],mask:{fieldPaths:["probe"]}}),signal:AbortSignal.timeout(8000)});
    if(response.body) await response.body.cancel();
    return response.ok;
  } catch { return false; }
}
export function createCheckoutWorker({launch=launchDraft,shipping=shippingDraft}={}) {
  const {catalog}=launch;
  const fees=shipping.carrierEGPByGovernorate;
  const previewQuote=body=>priceCart(body,{catalog,fees});
  const coveredGovernorates=shipping.coveredGovernorates.filter(gov =>
    Object.hasOwn(fees,gov) && Number.isSafeInteger(fees[gov]) && fees[gov]>0
  );
  const releaseApproved=launch.catalogApproved===true && shipping.shippingApproved===true &&
    coveredGovernorates.length>0 && Object.values(catalog).some(product=>product.active===true);
  return {fetch:async(request,env)=>{

    const url = new URL(request.url);
    const acceptingOrders = releaseApproved && checkoutIsEnabled(env);
    const headers = {"Cache-Control":"no-store"};
    const nextStatus = fulfillmentRoutes.get(url.pathname);
    if (nextStatus) {
      return handleOrderFulfillment(request, env.CHECKOUT_RATE_LIMIT, nextStatus, {
        authenticate: verifyAdminIdentity,
        root: firestoreRoot,
        getToken: () => getAccessToken(env)
      });
    }
    if(request.method === "GET" && url.pathname === "/health") return Response.json({service:"orka-checkout",checkoutEnabled:acceptingOrders},{headers});
    if(request.method === "GET" && url.pathname === "/health/firebase") {
      if(!cached || Date.now()-cached.time>60000) {
        if(!pending) pending = probe(env).then(ok=>{cached={ok,time:Date.now()};return ok;}).finally(()=>{pending=null;});
        await pending;
      }
      return Response.json({service:"orka-checkout",firebaseConnected:cached.ok,checkoutEnabled:acceptingOrders},{status:cached.ok?200:503,headers});
    }
    if(request.method==="POST" && url.pathname==="/internal/staging-order-status") {
      if(!env.CHECKOUT_TEST_TOKEN || request.headers.get("Authorization")!=="Bearer "+env.CHECKOUT_TEST_TOKEN) return Response.json({error:"NOT_FOUND"},{status:404,headers});
      try {
        const order=await buildOrderDraft({requestId:"synthetic-test-0001",customer:"Test Customer",phone:"01000000000",address:"Synthetic address only",gov:"الجيزة",items:[{productId:"101",size:"6",qty:1}]},"synthetic-test",previewQuote);
        const token=await getAccessToken(env);
        const response=await fetch("https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents/checkoutStagingOrders/"+order.orderId,{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(8000)});
        if(!response.ok) return Response.json({found:false,checkoutEnabled:false},{status:response.status===404?404:503,headers});
        const {fields}=await response.json();
        if(fields?.preview?.booleanValue!==true || fields?.requestHash?.stringValue!==order.requestHash) throw Error("INVALID_ORDER");
        return Response.json({found:true,orderId:order.orderId,status:fields.status?.stringValue,totalEGP:Number(fields.totalEGP?.integerValue),checkoutEnabled:false},{headers});
      } catch {return Response.json({found:false,checkoutEnabled:false},{status:503,headers});}
    }
    if(request.method==="GET" && url.pathname==="/internal/test") {
      return new Response(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ORKA Storage Test</title><body style="font:18px system-ui;max-width:480px;margin:40px auto;padding:20px"><h2>اختبار حفظ طلب ORKA</h2><form id="form"><label for="token">مفتاح الاختبار</label><input id="token" type="password" required autocomplete="off" style="display:block;width:100%;margin:16px 0;padding:10px"><button type="submit">اختبار الحفظ</button></form><pre id="result" dir="ltr" style="white-space:pre-wrap"></pre><script>document.getElementById("form").addEventListener("submit",async e=>{e.preventDefault();const t=document.getElementById("token"),out=document.getElementById("result"),button=e.target.querySelector("button");const token=t.value;t.value="";button.disabled=true;out.textContent="Testing...";try{const r=await fetch("/internal/order-storage-test",{method:"POST",headers:{Authorization:"Bearer "+token},cache:"no-store"});const result=await r.json();if(result.fullOrderStored){const s=await fetch("/internal/staging-order-status",{method:"POST",headers:{Authorization:"Bearer "+token},cache:"no-store"});result.orderReadback=await s.json();}out.textContent=JSON.stringify(result,null,2);}catch{out.textContent="Network error";}finally{button.disabled=false;}});</script></body></html>`,{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY","Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'"}});
    }
    if(request.method==="POST" && url.pathname==="/internal/order-storage-test") {
      if(!env.CHECKOUT_TEST_TOKEN || request.headers.get("Authorization")!=="Bearer "+env.CHECKOUT_TEST_TOKEN) return Response.json({error:"NOT_FOUND"},{status:404,headers});
      try {
        const body={requestId:"synthetic-test-0001",customer:"Test Customer",phone:"01000000000",address:"Synthetic address only",gov:"الجيزة",items:[{productId:"101",size:"6",qty:1}]};
        const order=await buildOrderDraft(body,"synthetic-test",previewQuote);
        const token=await getAccessToken(env);
        const root="https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents";
        const args={root,token,order};
        await persistStagingOrder(args);
        const repeat=await persistStagingOrder(args);
        return Response.json({storageVerified:true,fullOrderStored:true,duplicatePrevented:repeat.created===false,checkoutEnabled:false},{headers});
      } catch {return Response.json({storageVerified:false,checkoutEnabled:false},{status:503,headers});}
    }
    if(request.method==="GET" && url.pathname==="/health/order-validation") {
      try {
        const body={requestId:"synthetic-test-0001",customer:"Test Customer",phone:"01000000000",address:"Synthetic address only",gov:"الجيزة",items:[{productId:"101",size:"6",qty:1}]};
        const a=await buildOrderDraft(body,"synthetic-test",previewQuote);
        const b=await buildOrderDraft(body,"synthetic-test",previewQuote);
        return Response.json({validated:a.totalEGP===600,idempotencyKeyStable:a.orderId===b.orderId,checkoutEnabled:false},{headers});
      } catch {return Response.json({validated:false,checkoutEnabled:false},{status:503,headers});}
    }
    if(url.pathname === "/checkout/diagnostic") {
      const origin = "https://checkout-qa.orka-homewear-store-47h.pages.dev";
      if(request.headers.get("Origin") !== origin) return Response.json({error:"ORIGIN_DENIED"},{status:403,headers});
      Object.assign(headers,{
        "Access-Control-Allow-Origin":origin,
        "Vary":"Origin",
        "Access-Control-Allow-Methods":"POST, OPTIONS",
        "Access-Control-Allow-Headers":"Authorization, X-Firebase-AppCheck"
      });
      if(request.method === "OPTIONS") return new Response(null,{status:204,headers});
      if(request.method !== "POST") return Response.json({error:"METHOD_NOT_ALLOWED"},{status:405,headers});
      const ip = request.headers.get("CF-Connecting-IP");
      if (!ip || !env.CHECKOUT_RATE_LIMIT ||
          !(await env.CHECKOUT_RATE_LIMIT.limit({key:"diagnostic:"+ip})).success) {
        return Response.json({error:"RATE_LIMIT"},{status:429,headers});
      }
      try {
        await verifyCheckoutIdentity(request);
      } catch {
        return Response.json({error:"VERIFICATION_FAILED"},{status:401,headers});
      }
      try {
        const order = await buildOrderDraft({
          requestId:"synthetic-app-check-01",
          customer:"ORKA Checkout Test",
          phone:"01000000000",
          address:"Synthetic address only",
          gov:"الجيزة",
          items:[{productId:"101",size:"6",qty:1}]
        },"synthetic-app-check",previewQuote);
        const args = {
          root:"https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents",
          token:await getAccessToken(env),
          order
        };
        await persistStagingOrder(args);
        const retry = await persistStagingOrder(args);
        return Response.json({
          appCheckVerified:true,
          stored:true,
          oneOrder:!retry.created,
          shippingEGP:order.shippingEGP,
          totalEGP:order.totalEGP
        },{headers});
      } catch {
        return Response.json({error:"STAGING_WRITE_FAILED"},{status:503,headers});
      }
    }
    const quotePreview = url.pathname === "/preview/quote";
    const customerCheckout = url.pathname === "/checkout/quote" || url.pathname === "/orders";
    const availability = url.pathname === "/checkout/availability";
    if(quotePreview || customerCheckout || availability) {
      const origin=request.headers.get("Origin");
      const allowed=[
        "https://orkahomewear.com",
        "https://www.orkahomewear.com",
        "https://orka-homewear-store-47h.pages.dev"
      ];
      if((origin && !allowed.includes(origin)) || (customerCheckout && !origin && acceptingOrders)) return Response.json({error:"ORIGIN_DENIED"},{status:403,headers});
      if(origin) Object.assign(headers,{"Access-Control-Allow-Origin":origin,"Vary":"Origin","Access-Control-Allow-Methods":availability?"GET, OPTIONS":"POST, OPTIONS","Access-Control-Allow-Headers":customerCheckout?"Content-Type, Authorization, X-Firebase-AppCheck":"Content-Type"});
      if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
    }
    if(availability) {
      if(request.method!=="GET") return Response.json({error:"METHOD_NOT_ALLOWED"},{status:405,headers});
      return Response.json({checkoutEnabled:acceptingOrders,governorates:acceptingOrders?coveredGovernorates:[]},{headers});
    }
    if(customerCheckout) {
      return handleCustomerCheckout(request, env, {
        headers,
        acceptingOrders,
        quote(body){
          if(!coveredGovernorates.includes(body.gov)) throw Error("SHIPPING_UNAVAILABLE");
          return priceCart(body,{catalog,fees,live:true});
        },
        orderStore:async()=>({
          root:firestoreRoot,
          token:await getAccessToken(env)
        })
      });
    }
    if(request.method==="POST" && quotePreview) {
      try {
        return Response.json(previewQuote(await readCheckoutBody(request)),{headers});
      } catch {return Response.json({error:"INVALID_PREVIEW_CART"},{status:400,headers});}
    }
    return Response.json({error:"CHECKOUT_DISABLED"},{status:503,headers});
  }};
}

export default createCheckoutWorker();
