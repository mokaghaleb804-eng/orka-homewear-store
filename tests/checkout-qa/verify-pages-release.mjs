import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';

const moduleUrl = pathToFileURL(process.env.ORKA_BROWSER_TOOLS+'/node_modules/playwright/index.mjs');
const {chromium} = await import(moduleUrl.href);
const browser = await chromium.launch();
const mode = process.argv[2];
try {
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  if (mode === 'admin') {
    const response = await page.goto('https://orka-orders-admin.pages.dev/');
    assert.ok(response?.ok(), 'The independent admin dashboard is unavailable');
    assert.equal(await page.locator('#app').isVisible(),false,'Orders are visible before authentication');
    const apiKey=readFileSync('orka-orders.html','utf8').match(/apiKey:"([^"]+)"/)[1];
    const config=await fetch('https://identitytoolkit.googleapis.com/v1/projects?key='+apiKey,{signal:AbortSignal.timeout(10000)});
    const authConfig=await config.json();
    assert.ok(config.ok && authConfig.authorizedDomains?.includes('orka-orders-admin.pages.dev'));
    const login = page.locator('#login');
    const [popup] = await Promise.all([page.waitForEvent('popup'),login.click()]);
    await popup.close();
    console.log('Separate dashboard opened the Google sign-in popup and Firebase allows the hostname.');
  } else if (mode === 'staging') {
    const response = await page.goto('https://checkout-qa.orka-homewear-store-47h.pages.dev/');
    assert.ok(response?.ok(), 'The checkout diagnostic is unavailable');
    await page.getByRole('button',{name:'تشغيل الاختبار'}).click();
    await page.waitForFunction(() => /^(نجح|تعذّر)/.test(document.getElementById('result').textContent), undefined, {timeout:45000});
    const message = await page.locator('#result').innerText();
    console.log(message);
    assert.match(message,/^نجح.*80 جنيه.*600 جنيه/);
  } else if (mode === 'production' || mode === 'official' || mode === 'cart') {
    const origin = mode === 'official' ? 'https://www.orkahomewear.com' : 'https://orka-homewear-store-47h.pages.dev';
    const response = await page.goto(origin+'/', {waitUntil:'domcontentloaded'});
    assert.equal(new URL(page.url()).origin, origin);
    assert.ok(response?.ok(), 'The production storefront is unavailable');
    await page.waitForFunction(() => typeof window.openOrkaNativeCheckout === 'function');
    await page.locator('#orka-product-101 .details-btn').click();
    await page.locator('#detailSize').selectOption('6');
    await page.locator('#detailAdd').click();
    await page.locator('button[onclick="openCart()"]').first().click();
    const checkout=page.getByRole('button',{name:'إتمام الطلب من الموقع'});
    await checkout.waitFor({state:'visible'});
    await checkout.click();
    await page.locator('.orka-native-checkout').waitFor({state:'visible'});
    if (mode === 'cart') {
      assert.equal(await page.locator('#orkaAdminModal').count(),0);
      console.log('Storefront cart opens direct checkout and the admin board is separate.');
    } else {
      const form=page.locator('.orka-native-checkout form');
      await form.locator('[name=customer]').fill('ORKA QA Synthetic');
      await form.locator('[name=phone]').fill('01000000000');
      await form.locator('[name=gov]').selectOption('الجيزة');
      await form.locator('[name=address]').fill('Synthetic checkout address for quote only');
      const quoteResponse = page.waitForResponse(response => response.url().endsWith('/checkout/quote'));
      await form.locator('button[type=submit]').click();
      const quote = await quoteResponse;
      const details = await quote.json();
      assert.ok(quote.ok(), 'The storefront quote failed (HTTP '+quote.status()+'): '+details.error);
      assert.deepEqual([details.subtotalEGP,details.shippingEGP,details.totalEGP],[520,80,600]);
      await form.locator('[data-confirm]').waitFor({state:'visible'});
      console.log('Live checkout quote verified: items 520 EGP, shipping 80 EGP, total 600 EGP.');
    }
  } else {
    throw Error('Specify admin, staging, production, official, or cart.');
  }
} finally {
  await browser.close();
}
