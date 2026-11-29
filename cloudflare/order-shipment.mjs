import {readCheckoutBody} from './customer-checkout.mjs';

const previousStatus = {shipped: ['pending', 'preparing'], delivered: ['shipped']};
const adminOrigin = 'https://orka-orders-admin.pages.dev';

export async function handleOrderFulfillment(request, rateLimit, nextStatus, {
  authenticate, root, getToken, fetcher = fetch
}) {
  const headers = {'Cache-Control': 'no-store', Vary: 'Origin'};
  const json = (body, status = 200) => Response.json(body, {status, headers});
  if (request.headers.get('Origin') !== adminOrigin) return json({error: 'ORIGIN_DENIED'}, 403);
  headers['Access-Control-Allow-Origin'] = adminOrigin;
  headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
  headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
  if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
  if (request.method !== 'POST') return json({error: 'METHOD_NOT_ALLOWED'}, 405);

  let uid;
  try {
    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || !request.headers.has('Authorization')) return json({error: 'AUTH_REQUIRED'}, 401);
    if (!rateLimit || !(await rateLimit.limit({key: 'ship:' + ip})).success) {
      return json({error: 'RATE_LIMIT'}, 429);
    }
    uid = await authenticate(request);
  } catch {
    return json({error: 'AUTH_REQUIRED'}, 401);
  }

  let orderId;
  try {
    ({orderId} = await readCheckoutBody(request));
    if (typeof orderId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(orderId)) throw Error();
  } catch {
    return json({error: 'INVALID_ORDER'}, 400);
  }

  try {
    const admin = await fetcher(root + '/admins/' + encodeURIComponent(uid) + '?mask.fieldPaths=role', {
      headers: {Authorization: request.headers.get('Authorization')},
      signal: AbortSignal.timeout(8000)
    });
    if (admin.status === 404 || admin.status === 403 || admin.status === 401) {
      await admin.body?.cancel();
      return json({error: 'ADMIN_REQUIRED'}, 403);
    }
    if (!admin.ok) {
      await admin.body?.cancel();
      throw Error();
    }
    if ((await admin.json()).fields?.role?.stringValue !== 'admin') {
      return json({error: 'ADMIN_REQUIRED'}, 403);
    }

    const token = await getToken();
    const auth = {Authorization: 'Bearer ' + token};
    const orderUrl = root + '/orders/' + orderId;
    const statusFields = ['status', 'isTest', 'test', 'orderType', 'environment', 'localOnly', 'preview', 'synthetic'];
    const read = await fetcher(orderUrl + '?' + new URLSearchParams(statusFields.map(field => ['mask.fieldPaths', field])), {
      headers: auth,
      signal: AbortSignal.timeout(8000)
    });
    if (read.status === 404) {
      await read.body?.cancel();
      return json({error: 'ORDER_NOT_FOUND'}, 404);
    }
    if (!read.ok) {
      await read.body?.cancel();
      throw Error();
    }
    const {fields = {}, updateTime} = await read.json();
    const status = fields.status?.stringValue;
    const isTest = ['isTest', 'test', 'localOnly', 'preview', 'synthetic']
      .some(field => fields[field]?.booleanValue === true) ||
      fields.orderType?.stringValue === 'test' || fields.environment?.stringValue === 'test';
    if (isTest || (status !== nextStatus && !previousStatus[nextStatus].includes(status))) {
      return json({error: 'INVALID_TRANSITION'}, 409);
    }
    if (status === nextStatus) return json({status});
    if (!updateTime) throw Error();

    const params = new URLSearchParams({
      'updateMask.fieldPaths': 'status',
      'currentDocument.updateTime': updateTime,
      'mask.fieldPaths': 'status'
    });
    const updated = await fetcher(orderUrl + '?' + params, {
      method: 'PATCH',
      headers: {...auth, 'Content-Type': 'application/json'},
      body: JSON.stringify({fields: {status: {stringValue: nextStatus}}}),
      signal: AbortSignal.timeout(8000)
    });
    if (!updated.ok) {
      const result = await updated.json().catch(() => null);
      if (result?.error?.status === 'FAILED_PRECONDITION' || updated.status === 409) {
        return json({error: 'ORDER_CHANGED'}, 409);
      }
      throw Error();
    }
    const saved = await updated.json();
    if (saved.fields?.status?.stringValue !== nextStatus) throw Error();
    return json({status: nextStatus});
  } catch {
    return json({error: 'FULFILLMENT_UPDATE_FAILED'}, 503);
  }
}
