import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';

const moduleUrl = pathToFileURL(process.env.ORKA_BROWSER_TOOLS+'/node_modules/playwright/index.mjs');
const {chromium} = await import(moduleUrl.href);
const browser = await chromium.launch();
const mode = process.argv[2];
try {
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  page.on('console', message => {
    if (message.text().startsWith('ORKA checkout error:')) console.log(message.text());
  });
  page.on('pageerror', error => console.log('Browser error: '+error.message));
  page.on('requestfailed', request => console.log('Request failed: '+new URL(request.url()).hostname+' '+request.failure()?.errorText));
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
    if (mode === 'cart') {
      assert.equal(await page.locator('#orkaSizeGuide').getAttribute('open'),null);
      assert.equal(await page.locator('.wa-float,.orka-backtop').count(),0);
      assert.equal(await page.locator('#mojeeb-chat-widget').getAttribute('data-mode'),'headless');
      await page.locator('#orkaLanguageToggle').click();
      assert.equal(await page.locator('html').getAttribute('lang'),'ar');
      assert.equal(await page.locator('#home').getAttribute('lang'),'en');
      assert.match(await page.locator('#home h1').innerText(),/Warm winters,\s*and a story\s*in every home/);
      assert.match(await page.locator('#home .signature-cta').innerText(),/EXPLORE THE COLLECTION/);
      assert.match(await page.locator('.sports-editorial-categories h2').innerText(),/تسوّق حسب الفئة/);
      const card = page.locator('#orka-product-107');
      assert.equal(await card.locator('.orka-card-counter').getAttribute('dir'),'ltr');
      assert.equal(await card.locator('.orka-card-counter').innerText(),'1/7');
      await card.locator('.orka-card-next').click();
      await card.getByText('2/7',{exact:true}).waitFor();
      const category = page.locator('.sports-category-card').first();
      const image = await category.locator('img').boundingBox();
      const caption = await category.locator('.category-card-caption').boundingBox();
      assert.ok(image && caption && caption.y >= image.y+image.height-1);
      await page.locator('#orkaLanguageToggle').click();
    }
    await page.locator('#orka-product-101 .details-btn').click();
    await page.waitForURL(/\/products\/ork-k01-bl\/?$/);
    await page.locator('#detailAdd').waitFor({state:'visible'});
    assert.match(await page.locator('h1#detailName').innerText(), /MILANO ITALIA/);
    assert.match(await page.locator('.detail-buy-info').innerText(), /EGP 80/);
    assert.equal(await page.locator('#detailFitGuide').getAttribute('open'),null);
    assert.equal(await page.locator('#detailViewers').isVisible(),false);
    assert.equal(await page.locator('#detailSku bdi').innerText(),'ORK-K01-BL');
    assert.equal(await page.locator('#detailSku bdi').getAttribute('dir'),'ltr');
    assert.equal(await page.locator('#productModal [data-orka-chat]').innerText(),'Ask Jasmine');
    if (mode === 'cart') {
      const share = page.locator('#detailShare');
      await share.getByText('Share this style',{exact:true}).click();
      const facebook = new URL(await share.getByRole('link',{name:'Share on Facebook'}).getAttribute('href'));
      const productUrl = 'https://www.orkahomewear.com/products/ork-k01-bl/';
      assert.equal(facebook.origin,'https://www.facebook.com');
      assert.equal(facebook.searchParams.get('u'),productUrl);
      assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'),productUrl);
      const pinkProduct = await page.request.get(origin+'/products/ork-k07-pk/');
      assert.ok(pinkProduct.ok(),'The Explorer Pink product page is unavailable');
      const pinkHtml = await pinkProduct.text();
      const preview = new URL(pinkHtml.match(/<meta property="og:image" content="([^"]+)">/)?.[1]);
      assert.equal(preview.origin,'https://www.orkahomewear.com');
      assert.match(preview.pathname,/^\/images\/share\/ork-k07-pk-.*\.jpg$/);
      assert.ok(pinkHtml.includes('<meta property="og:image:width" content="1200">'));
      assert.ok(pinkHtml.includes('<meta property="og:image:height" content="630">'));
      const previewResponse = await page.request.get(origin+preview.pathname,{
        headers:{'User-Agent':'facebookexternalhit/1.1'}
      });
      assert.ok(previewResponse.ok(),'The Explorer Pink social preview is unavailable');
      assert.match(previewResponse.headers()['content-type'],/^image\/jpeg\b/);
      assert.equal((await previewResponse.body()).subarray(0,3).toString('hex'),'ffd8ff');
      await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin});
      await share.getByRole('button',{name:'Copy link'}).click();
      await share.getByText('Product link copied.',{exact:true}).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()),productUrl);
    }
    await page.locator('#detailSize').selectOption('6');
    await page.locator('#detailFitGuide summary').click();
    const offeredSizes = await page.locator('#detailSize option').evaluateAll(options => options.map(option => option.value).filter(Boolean));
    assert.deepEqual(offeredSizes,['2','4','6','8','10']);
    assert.deepEqual(await page.locator('#detailFitRows tbody th').allTextContents(),offeredSizes);
    assert.match(await page.locator('#detailFitRows tbody tr[data-selected-size]').innerText(), /50\D+67/);
    await page.locator('#detailAdd').click();
    assert.match(await page.locator('#cartSummary').innerText(), /Total including shipping/);
    const checkout=page.locator('#checkoutArea button.btn');
    await checkout.waitFor({state:'visible'});
    assert.equal(await page.locator('#checkoutArea a[href*="wa.me"]').count(),0);
    await checkout.click();
    await page.locator('.orka-native-checkout').waitFor({state:'visible'});
    assert.equal(await page.locator('.orka-native-checkout h2').innerText(), 'Checkout');
    assert.equal(await page.locator('.orka-native-checkout').getAttribute('dir'), 'ltr');
    assert.equal(await page.locator('.orka-native-checkout button[type=submit]').innerText(), 'Review order total');
    if (mode === 'cart') {
      assert.equal(await page.locator('#orkaAdminModal').count(),0);
      const referenceModule = await page.request.get(origin+'/checkout/order-reference.mjs');
      assert.ok(referenceModule.ok(), 'The shared order reference module was not published');
      assert.match(await referenceModule.text(), /export function formatOrderReference/);
      await page.locator('.orka-native-checkout [data-close]').click();
      await page.locator('#cartOverlay button[onclick="closeCart()"]').click();
      await page.locator('#orkaLanguageToggle').click();
      await page.locator('button[onclick="openCart()"]').first().click();
      assert.match(await page.locator('#cartSummary').innerText(), /الإجمالي شامل الشحن/);
      await checkout.click();
      await page.getByRole('button',{name:'راجع إجمالي الطلب'}).waitFor({state:'visible'});
      assert.equal(await page.locator('.orka-native-checkout').getAttribute('dir'), 'rtl');
      console.log('Product page, filtered size guide, purchase information and bilingual checkout verified.');
    } else {
      const form=page.locator('.orka-native-checkout form');
      await form.locator('[name=customer]').fill('ORKA QA Synthetic');
      await form.locator('[name=phone]').fill('01000000000');
      await form.locator('[name=gov]').selectOption('الجيزة');
      await form.locator('[name=address]').fill('Synthetic checkout address for quote only');
      const dialogStatus = page.locator('.orka-native-checkout [role=status]');
      assert.deepEqual(await form.locator(':invalid').evaluateAll(inputs => inputs.map(input => input.name)), []);
      const quote = await Promise.all([
        Promise.race([
          page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/checkout/quote', {timeout:18000}),
          dialogStatus.getByText(/تعذر|تغيّر|couldn’t complete/).waitFor({timeout:18000}).then(() => { throw Error('Checkout form reported a failure'); })
        ]),
        form.locator('button[type=submit]').click()
      ]).then(([response]) => response).catch(async error => {
        throw Error('Checkout quote did not respond: ' + await dialogStatus.innerText(), {cause:error});
      });
      const details = await quote.json();
      assert.ok(quote.ok(), 'The storefront quote failed (HTTP '+quote.status()+'): '+details.error);
      assert.deepEqual([details.subtotalEGP,details.shippingEGP,details.totalEGP],[520,80,600]);
      await form.locator('[data-confirm]').waitFor({state:'visible'});
      console.log('Live checkout quote verified: items 520 EGP, shipping 80 EGP, total 600 EGP.');
      if (mode === 'official') {
        const sampleOrderId = '123456abcdef' + '0'.repeat(52);
        const expectedReference = 'ORKA-123456-ABCDEF';
        const confirmation = page.waitForRequest(request =>
          request.method() === 'POST' && new URL(request.url()).pathname === '/orders'
        );
        await page.route('**/orders', async route => {
          if (route.request().method() !== 'POST') return route.continue();
          await route.fulfill({
            status: 201,
            headers: {'Access-Control-Allow-Origin': origin},
            json: {orderId: sampleOrderId, totalEGP: 600}
          });
        });
        await form.locator('[data-confirm]').click();
        const submitted = (await confirmation).postDataJSON();
        assert.equal(submitted.quoteId, details.quoteId);
        await page.getByText(new RegExp('Order placed.*' + expectedReference)).waitFor();
        assert.equal(await form.isVisible(),false);
        assert.equal(await page.locator('#cartCount').innerText(),'0');
        assert.equal(new URL(page.url()).origin,origin);
        console.log('The checkout confirmation posts to the order service and displays the receipt on-site (simulated receipt, no production test order).');
      }
    }
  } else {
    throw Error('Specify admin, staging, production, official, or cart.');
  }
} finally {
  await browser.close();
}
