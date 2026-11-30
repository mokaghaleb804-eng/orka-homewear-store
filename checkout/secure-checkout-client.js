import {getAuth,signInAnonymously} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js';
import {getToken} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app-check.js';
import {getFunctions,httpsCallable} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-functions.js';
import {checkoutAttempt,saveAttempt} from './attempt-store.mjs';
import {checkoutWorkerOrigin} from './release-config.mjs';

async function requestCheckout(app,name,input,user,appCheck) {
  if(app.options.projectId==='demo-orka-checkout' && app.name==='orka-emulator-preview') {
    const callable=httpsCallable(getFunctions(app,location.origin+'/__functions'),name);
    return (await callable(input)).data;
  }
  if(app.options.projectId!=='orka-homewear-e63db' || app.name!=='[DEFAULT]') {
    throw Error('إعداد خدمة الطلب غير صالح');
  }
  const [idToken, attestation]=await Promise.all([user.getIdToken(),getToken(appCheck)]);
  const route=name==='quoteOrkaOrder'?'/checkout/quote':'/orders';
  const response=await fetch(checkoutWorkerOrigin+route,{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+idToken,'X-Firebase-AppCheck':attestation.token},
    body:JSON.stringify(input),
    credentials:'omit',
    cache:'no-store',
    signal:AbortSignal.timeout(18000)
  });
  const result=await response.json();
  if(!response.ok){
    const codes={400:'invalid-argument',401:'unauthenticated',403:'permission-denied',412:'failed-precondition',429:'resource-exhausted'};
    const error=Error('تعذر إكمال الطلب.');
    if(result?.error==='CHECKOUT_DISABLED') error.code='checkout-disabled';
    if(result?.error==='QUOTE_REQUIRED') error.code='quote-review-required';
    if(codes[response.status] && (response.status!==412 || result?.error==='QUOTE_EXPIRED_OR_CHANGED')) {
      error.code='functions/'+codes[response.status];
    }
    throw error;
  }
  return result;
}
function payload(mode,customer,cart) {
  if(!['registered','guest'].includes(mode) || !Array.isArray(cart) || !cart.length) throw Error('بيانات الطلب غير مكتملة');
  const items=cart.map(i=>({productId:String(i.productId||'').trim(),size:String(i.size||'').trim(),qty:Number(i.qty)})).sort((a,b)=>a.productId.localeCompare(b.productId,'en') || a.size.localeCompare(b.size,'en'));
  if(items.some(i=>!i.productId || !i.size || !Number.isInteger(i.qty) || i.qty<1)) throw Error('اربط الموديلات بالكتالوج أولًا');
  let phone=String(customer.phone||'').replace(/[+() -]/g,'');
  if(phone.startsWith('0020')) phone='0'+phone.slice(4);else if(phone.startsWith('20')) phone='0'+phone.slice(2);
  return {checkoutMode:mode,customer:String(customer.name||'').trim(),phone,gov:String(customer.gov||'').trim(),address:String(customer.address||'').trim(),notes:String(customer.notes||'').trim(),items};
}
async function context(app,mode,customer,cart) {
  const auth=getAuth(app);
  if(mode==='guest' && !auth.currentUser) await signInAnonymously(auth);
  const user=auth.currentUser;
  if(!user || user.isAnonymous!==(mode==='guest')) throw Error('جلسة الشراء لا تطابق الاختيار');
  const input=payload(mode,customer,cart);
  const attempt=await checkoutAttempt(sessionStorage,user.uid,input);
  if(getAuth(app).currentUser?.uid!==user.uid) throw Error('تغير الحساب؛ أعد مراجعة الطلب');
  return {input,attempt,user,uid:user.uid};
}
export async function quoteOrkaCheckoutOrder(app,mode,customer,cart,appCheck) {
  const {input,attempt,user,uid}=await context(app,mode,customer,cart);
  if(attempt.receipt) return {receipt:attempt.receipt};
  if(attempt.quote && (attempt.quote.expiresAtMs>Date.now() || attempt.stage==='submitting')) return attempt.quote;
  const quote=await requestCheckout(app,'quoteOrkaOrder',{...input,requestId:attempt.requestId},user,appCheck);
  if(getAuth(app).currentUser?.uid!==uid) throw Error('تغير الحساب؛ أعد مراجعة الطلب');
  if(!quote?.quoteId || !Number.isSafeInteger(quote.totalEGP)) throw Error('تعذر استلام عرض السعر');
  attempt.quote=quote;saveAttempt(sessionStorage,attempt);return quote;
}
export async function createOrkaCheckoutOrder(app,mode,customer,cart,acceptedQuoteId,appCheck) {
  const {input,attempt,user,uid}=await context(app,mode,customer,cart);
  if(attempt.receipt) return attempt.receipt;
  if(!attempt.quote || attempt.quote.quoteId!==acceptedQuoteId) throw Error('راجع عرض السعر ووافق عليه أولًا');
  attempt.stage='submitting';saveAttempt(sessionStorage,attempt);
  try {
    const receipt=await requestCheckout(app,'createOrkaOrder',{...input,requestId:attempt.requestId,quoteId:acceptedQuoteId},user,appCheck);
    if(!receipt?.orderId || !Number.isSafeInteger(receipt.totalEGP)) throw Error('لم نتأكد من نتيجة الطلب؛ أعد نفس المحاولة');
    attempt.receipt=receipt;attempt.stage='complete';saveAttempt(sessionStorage,attempt);
    if(getAuth(app).currentUser?.uid!==uid) throw Error('تغير الحساب؛ النتيجة محفوظة للحساب السابق');
    return receipt;
  } catch(error) {
    // Only a definite atomic rejection permits a fresh quote; unknown failures retain the key.
    const noOrderWasCreated=['functions/failed-precondition','quote-review-required'].includes(error.code) ||
      (app.options.projectId==='demo-orka-checkout' &&
       ['functions/invalid-argument','functions/resource-exhausted','functions/permission-denied','functions/unauthenticated'].includes(error.code));
    if(noOrderWasCreated) {
      attempt.stage='draft';delete attempt.quote;saveAttempt(sessionStorage,attempt);
    }
    throw error;
  }
}
