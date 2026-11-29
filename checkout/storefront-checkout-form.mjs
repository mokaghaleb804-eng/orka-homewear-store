import {initializeApp, getApps} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js';
import {checkoutAppCheckAppId} from './release-config.mjs';
import {getAuth} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js';
import {initializeAppCheck, ReCaptchaEnterpriseProvider} from 'https://www.gstatic.com/firebasejs/13.0.0/firebase-app-check.js';
import {quoteOrkaCheckoutOrder, createOrkaCheckoutOrder} from './secure-checkout-client.js';
import {createStorefrontCheckout} from './storefront-checkout.mjs';
import {formatOrderReference} from './order-reference.mjs';

export function createCheckoutDialog({app, siteKey, governorates, readCart, onOrder}) {
  const attestationAppName = 'orkaCheckoutAppCheck';
  const attestationApp = getApps().find(candidate => candidate.name === attestationAppName) ||
    initializeApp({...app.options,appId:checkoutAppCheckAppId},attestationAppName);
  const appCheck = initializeAppCheck(attestationApp, {
    provider: new ReCaptchaEnterpriseProvider(siteKey),
    isTokenAutoRefreshEnabled: true
  });
  const auth = getAuth(app);
  const flow = createStorefrontCheckout({
    app,
    readCart,
    quoteOrder: (app, mode, customer, items) => quoteOrkaCheckoutOrder(app, mode, customer, items, appCheck),
    createOrder: (app, mode, customer, items, quoteId) => createOrkaCheckoutOrder(app, mode, customer, items, quoteId, appCheck)
  });

  const dialog = document.createElement('dialog');
  dialog.className = 'orka-native-checkout';
  dialog.setAttribute('aria-labelledby', 'orka-native-checkout-title');
  dialog.innerHTML = `
    <div class="orka-native-checkout-heading">
      <h2 id="orka-native-checkout-title">إتمام الطلب</h2>
      <button type="button" data-close aria-label="إغلاق">×</button>
    </div>
    <form class="checkout-form" dir="rtl">
      <label>الاسم<input name="customer" autocomplete="name" required minlength="2" maxlength="80"></label>
      <label>رقم الموبايل<input name="phone" type="tel" autocomplete="tel" inputmode="tel" required maxlength="24"></label>
      <label>المحافظة<select name="gov" autocomplete="address-level1" required><option value="">اختار المحافظة</option></select></label>
      <label>العنوان بالتفصيل<textarea name="address" autocomplete="street-address" required minlength="10" maxlength="300"></textarea></label>
      <label>ملاحظات للتوصيل <small>(اختياري)</small><textarea name="notes" maxlength="300"></textarea></label>
      <p>الدفع عند الاستلام. تجهيز الطلب خلال ٣–٥ أيام قبل الشحن.</p>
      <button class="btn" type="submit">راجع إجمالي الطلب</button>
      <section data-quote hidden>
        <p data-amount></p>
        <button class="btn" type="button" data-confirm>أكد الطلب</button>
      </section>
    </form>
    <p role="status" aria-live="polite"></p>
  `;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const close = dialog.querySelector('[data-close]');
  const confirm = dialog.querySelector('[data-confirm]');
  const quotePanel = dialog.querySelector('[data-quote]');
  const quoteAmount = dialog.querySelector('[data-amount]');
  const status = dialog.querySelector('[role="status"]');
  const fields = form.elements;
  for (const name of governorates) fields.gov.add(new Option(name, name));

  const mode = () => auth.currentUser && !auth.currentUser.isAnonymous ? 'registered' : 'guest';
  const customer = () => ({
    name: fields.customer.value,
    phone: fields.phone.value,
    gov: fields.gov.value,
    address: fields.address.value,
    notes: fields.notes.value
  });
  const money = amount => new Intl.NumberFormat('ar-EG').format(amount) + ' جنيه';
  let quoteId = null;
  let busy = false;

  function invalidate() {
    flow.invalidate();
    quoteId = null;
    quotePanel.hidden = true;
  }

  function receipt(order, cart) {
    form.reset();
    form.hidden = true;
    invalidate();
    const reference = document.createElement('bdi');
    reference.dir = 'ltr';
    reference.textContent = formatOrderReference(order.orderId);
    status.replaceChildren('تم تسجيل طلبك. رقم الطلب: ', reference, ' · الإجمالي ' + money(order.totalEGP));
    onOrder(cart);
  }

  async function run(action, onError = () => {}) {
    if (busy) return;
    busy = true;
    close.disabled = true;
    for (const field of fields) field.disabled = true;
    try {
      await auth.authStateReady();
      await action();
    } catch (error) {
      console.warn('ORKA checkout error:', error.code || error.name);
      onError(error);
      status.textContent = error.code
        ? 'تعذر إكمال العملية. راجع بياناتك وحاول مرة تانية بنفس السلة.'
        : error.message || 'تعذر إكمال العملية. حاول تاني.';
    } finally {
      for (const field of fields) field.disabled = false;
      close.disabled = false;
      busy = false;
    }
  }

  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  form.addEventListener('input', () => {
    invalidate();
    status.textContent = '';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      invalidate();
      const cart = readCart();
      status.textContent = 'جاري حساب السعر والشحن…';
      const quote = await flow.review(mode(), customer());
      if (quote.receipt) {
        receipt(quote.receipt, cart);
        return;
      }
      quoteId = quote.quoteId;
      quoteAmount.textContent = 'المنتجات ' + money(quote.subtotalEGP) + ' · الشحن ' + money(quote.shippingEGP) + ' · الإجمالي ' + money(quote.totalEGP);
      quotePanel.hidden = false;
      status.textContent = 'راجع الإجمالي قبل تأكيد الطلب.';
    });
  });
  confirm.addEventListener('click', () => {
    run(async () => {
      const cart = readCart();
      status.textContent = 'جاري تسجيل الطلب…';
      const order = await flow.confirm(mode(), customer(), quoteId);
      receipt(order, cart);
    }, error => {
      if (error.code === 'functions/failed-precondition') invalidate();
    });
  });

  return {
    open() {
      if (dialog.open) return;
      invalidate();
      form.hidden = false;
      status.textContent = '';
      if (!fields.customer.value) fields.customer.value = auth.currentUser?.displayName || '';
      dialog.showModal();
    }
  };
}
