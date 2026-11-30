import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js';
import {getAuth, signInAnonymously} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js';
import {initializeAppCheck, ReCaptchaEnterpriseProvider, getToken} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app-check.js';
import {checkoutAppCheckSiteKey,checkoutAppCheckAppId} from './release-config.mjs';

const app = initializeApp({
  apiKey: 'AIzaSyB3O_4JMgRni_EUWCaQzQ9dVuK4dRjJwtQ',
  authDomain: 'orka-homewear-e63db.firebaseapp.com',
  projectId: 'orka-homewear-e63db',
  appId: checkoutAppCheckAppId
});
const auth = getAuth(app);
const check = initializeAppCheck(app,{provider:new ReCaptchaEnterpriseProvider(checkoutAppCheckSiteKey)});
const button = document.getElementById('run');
const result = document.getElementById('result');
button.addEventListener('click',async()=>{
  button.disabled=true;
  result.textContent='جاري التحقق من الجلسة…';
  try {
    await auth.authStateReady();
    const user=auth.currentUser || (await signInAnonymously(auth)).user;
    const [identity,attestation] = await Promise.all([user.getIdToken(),getToken(check)]);
    result.textContent='جاري تسجيل الطلب التجريبي والتحقق من الإعادة…';
    const response=await fetch('https://orka-checkout.ghalb-38.workers.dev/checkout/diagnostic',{
      method:'POST',
      headers:{Authorization:'Bearer '+identity,'X-Firebase-AppCheck':attestation.token},
      credentials:'omit',
      signal:AbortSignal.timeout(25000)
    });
    const order=await response.json();
    if(!response.ok || !order.appCheckVerified || !order.stored || !order.oneOrder) {
      throw Error(order.error || 'ORDER_TEST_FAILED');
    }
    result.textContent='نجح التحقق وحفظ الطلب التجريبي مرة واحدة. الشحن '+order.shippingEGP+' جنيه، الإجمالي '+order.totalEGP+' جنيه.';
  } catch(error) {
    result.textContent='تعذّر إكمال الاختبار. '+(error.code || error.message);
  } finally {
    button.disabled=false;
  }
});
