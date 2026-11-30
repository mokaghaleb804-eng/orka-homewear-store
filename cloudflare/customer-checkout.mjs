import {SignJWT, jwtVerify} from 'jose';
import {buildOrderDraft} from './order-draft.mjs';
import {createCustomerOrder, findCustomerOrder} from './order-storage.mjs';
import {verifyCheckoutIdentity} from './checkout-auth.mjs';

const quoteIssuer = 'orka-checkout';
const quoteAudience = 'orka-order-confirmation';
const maxBodyBytes = 8192;
const encoder = new TextEncoder();

export async function readCheckoutBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') {
    throw Error('INVALID_CONTENT_TYPE');
  }
  const reader = request.body?.getReader();
  if (!reader) throw Error('EMPTY_BODY');
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBodyBytes) throw Error('BODY_TOO_LARGE');
      text += decoder.decode(value, {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

async function inputHash(order) {
  const items = order.items.map(({productId, size, qty}) => [productId, size, qty]);
  const input = [order.uid, order.customer, order.phone, order.address, order.notes, order.gov, items];
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(input)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function checkoutIsEnabled(env) {
  return env.CHECKOUT_LIVE_ENABLED === 'true' && !!env.CHECKOUT_RATE_LIMIT &&
    typeof env.CHECKOUT_QUOTE_SECRET === 'string' && env.CHECKOUT_QUOTE_SECRET.length >= 32;
}

export async function handleCustomerCheckout(request, env, {
  headers,
  quote,
  orderStore,
  acceptingOrders = checkoutIsEnabled(env),
  authenticate = verifyCheckoutIdentity,
  now = Date.now
}) {
  const json = (body, status=200) => Response.json(body, {headers,status});
  if (!acceptingOrders) {
    return json({error:'CHECKOUT_DISABLED'}, 503);
  }
  if (request.method !== 'POST') return json({error:'METHOD_NOT_ALLOWED'}, 405);

  const clientAddress = request.headers.get('CF-Connecting-IP');
  if (!clientAddress) return json({error:'AUTH_REQUIRED'}, 401);
  let identity;
  try {
    if (!(await env.CHECKOUT_RATE_LIMIT.limit({key:'ip:'+clientAddress})).success) {
      return json({error:'RATE_LIMIT'}, 429);
    }
    identity = await authenticate(request);
    if (!(await env.CHECKOUT_RATE_LIMIT.limit({key:'uid:'+identity.uid})).success) {
      return json({error:'RATE_LIMIT'}, 429);
    }
  } catch {
    return json({error:'AUTH_REQUIRED'}, 401);
  }

  let body;
  let draft;
  let pricingAvailable = true;
  const creating = new URL(request.url).pathname === '/orders';
  try {
    body = await readCheckoutBody(request);
    if (body?.checkoutMode !== identity.mode || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId)) throw Error('INVALID_SESSION');
    draft = await buildOrderDraft(body, identity.uid, input => {
      if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 20) throw Error('INVALID_ITEMS');
      const items = input.items.map(item => {
        if (!item || typeof item.productId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(item.productId) ||
            typeof item.size !== 'string' || !/^\d{1,3}$/.test(item.size) ||
            !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 10) throw Error('INVALID_ITEM');
        const {productId, size, qty} = item;
        return {productId, size, qty};
      }).sort((a,b) => a.productId.localeCompare(b.productId,'en') || a.size.localeCompare(b.size,'en'));
      try {
        return quote({...input, items});
      } catch (error) {
        if (!creating) throw error;
        pricingAvailable = false;
        return {items};
      }
    });
  } catch {
    return json({error:'INVALID_ORDER'}, 400);
  }
  const hash = await inputHash(draft);
  const key = encoder.encode(env.CHECKOUT_QUOTE_SECRET);
  const currentDate = new Date(now());
  if (!creating) {
    const expiresAtMs = currentDate.getTime() + 300000;
    const quoteId = await new SignJWT({orderId:draft.orderId, input:hash, pricing:draft.requestHash})
      .setProtectedHeader({alg:'HS256',typ:'JWT'})
      .setIssuer(quoteIssuer).setAudience(quoteAudience).setSubject(identity.uid)
      .setIssuedAt(Math.floor(currentDate.getTime()/1000)).setExpirationTime(Math.floor(expiresAtMs/1000))
      .sign(key);
    return json({quoteId,expiresAtMs,subtotalEGP:draft.subtotalEGP,shippingEGP:draft.shippingEGP,totalEGP:draft.totalEGP});
  }

  if (typeof body.quoteId !== 'string' || body.quoteId.length > 2048) return json({error:'QUOTE_REQUIRED'}, 412);
  let proof;
  // Verify authentic expired quotes to recover receipts, while rejecting expiry for new writes.
  try {
    const parts = body.quoteId.split('.');
    if (parts.length !== 3) throw Error('INVALID_QUOTE');
    ({payload:proof} = await jwtVerify(body.quoteId, key, {
      algorithms:['HS256'],typ:'JWT',issuer:quoteIssuer,audience:quoteAudience,subject:identity.uid,
      requiredClaims:['exp','iat'],currentDate,clockTolerance:0
    }));
  } catch (error) {
    if (error.code !== 'ERR_JWT_EXPIRED' || !error.payload) return json({error:'QUOTE_REQUIRED'}, 412);
    proof = error.payload;
  }
  if (proof.iss !== quoteIssuer || proof.aud !== quoteAudience || !Number.isFinite(proof.exp) ||
      proof.sub !== identity.uid || proof.orderId !== draft.orderId || proof.input !== hash) {
    return json({error:'QUOTE_REQUIRED'}, 412);
  }
  try {
    const storage = await orderStore();
    const args = {...storage, orderId:draft.orderId, uid:identity.uid, hash};
    const existing = await findCustomerOrder(args);
    if (existing) return json(existing);
    if (proof.exp <= Math.floor(currentDate.getTime()/1000) || !pricingAvailable || proof.pricing !== draft.requestHash) {
      return json({error:'QUOTE_EXPIRED_OR_CHANGED'}, 412);
    }
    const {preview, ...order} = draft;
    return json(await createCustomerOrder({...args, order:{
      ...order,
      total:order.totalEGP,
      inputHash:hash,
      checkoutMode:identity.mode,
      paymentMethod:'cod',
      loyaltyEligible:false,
      pointsAwarded:false,
      createdAt:currentDate
    }}));
  } catch (error) {
    if (error.message === 'REQUEST_CONFLICT') return json({error:'REQUEST_CONFLICT'}, 409);
    return json({error:'ORDER_UNCERTAIN'}, 503);
  }
}
