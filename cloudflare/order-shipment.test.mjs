import assert from 'node:assert/strict';
import test from 'node:test';
import {handleOrderFulfillment} from './order-shipment.mjs';

const origin = 'https://orka-orders-admin.pages.dev';
const orderId = 'abc123';

async function attempt({
  orderStatus = 'pending', isTest = false, authenticated = true, role = 'admin',
  authorization = 'Bearer verified-user', requestOrigin = origin, writeConflict = false,
  nextStatus = 'shipped'
} = {}) {
  const requests = [];
  const root = 'https://firestore.example/documents';
  const request = new Request('https://checkout.example/admin/orders/ship', {
    method: 'POST',
    headers: {Origin: requestOrigin, 'Content-Type': 'application/json',
      'CF-Connecting-IP': '192.0.2.1', ...(authorization && {Authorization: authorization})},
    body: JSON.stringify({orderId})
  });
  const result = await handleOrderFulfillment(request, {limit: async () => ({success: true})}, nextStatus, {
    root,
    authenticate: async () => {
      if (!authenticated) throw Error('Invalid token');
      return 'manager';
    },
    getToken: async () => 'service-token',
    fetcher: async (url, options) => {
      requests.push({url, ...options});
      if (url.startsWith(root + '/admins/')) {
        assert.equal(options.headers.Authorization, authorization);
        return Response.json({fields: {role: {stringValue: role}}});
      }
      assert.equal(options.headers.Authorization, 'Bearer service-token');
      if (options.method === 'PATCH') {
        if (writeConflict) return Response.json({error: {status: 'FAILED_PRECONDITION'}}, {status: 400});
        return Response.json({fields: {status: {stringValue: nextStatus}}});
      }
      return Response.json({updateTime: '2026-11-29T18:00:00Z', fields: {
        status: {stringValue: orderStatus}, isTest: {booleanValue: isTest}
      }});
    }
  });
  return {requests, status: result.status, body: await result.json()};
}

test('admin shipment changes only status with an update-time precondition', async () => {
  const {requests, status, body} = await attempt();
  assert.equal(status, 200);
  assert.deepEqual(body, {status: 'shipped'});
  const write = requests.find(request => request.method === 'PATCH');
  const url = new URL(write.url);
  assert.equal(url.pathname, '/documents/orders/' + orderId);
  assert.equal(url.searchParams.get('currentDocument.updateTime'), '2026-11-29T18:00:00Z');
  assert.deepEqual(url.searchParams.getAll('updateMask.fieldPaths'), ['status']);
  assert.deepEqual(JSON.parse(write.body), {fields: {status: {stringValue: 'shipped'}}});
});

test('shipment retries do not write twice and cannot overwrite concurrent changes', async () => {
  const alreadyShipped = await attempt({orderStatus: 'shipped'});
  assert.equal(alreadyShipped.status, 200);
  assert.equal(alreadyShipped.requests.length, 2);
  const conflict = await attempt({writeConflict: true});
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, 'ORDER_CHANGED');
});

test('non-admin, invalid identities, test orders and terminal statuses cannot write', async () => {
  for (const [options, status, requests] of [
    [{role: 'customer'}, 403, 1],
    [{authorization: ''}, 401, 0],
    [{authenticated: false}, 401, 0],
    [{requestOrigin: 'https://www.orkahomewear.com'}, 403, 0],
    [{orderStatus: 'delivered'}, 409, 2],
    [{orderStatus: 'cancelled'}, 409, 2],
    [{isTest: true}, 409, 2]
  ]) {
    const result = await attempt(options);
    assert.equal(result.status, status);
    assert.equal(result.requests.length, requests);
    assert.ok(!result.requests.some(request => request.method === 'PATCH'));
  }
});

test('delivery requires a shipped order, changes only status, and is safe to retry', async () => {
  const delivered = await attempt({orderStatus: 'shipped', nextStatus: 'delivered'});
  assert.equal(delivered.status, 200);
  assert.deepEqual(delivered.body, {status: 'delivered'});
  const write = delivered.requests.find(request => request.method === 'PATCH');
  assert.deepEqual(JSON.parse(write.body), {fields: {status: {stringValue: 'delivered'}}});
  assert.deepEqual(new URL(write.url).searchParams.getAll('updateMask.fieldPaths'), ['status']);

  const repeated = await attempt({orderStatus: 'delivered', nextStatus: 'delivered'});
  assert.equal(repeated.status, 200);
  assert.equal(repeated.requests.length, 2);

  for (const options of [{orderStatus: 'pending'}, {orderStatus: 'cancelled'}, {orderStatus: 'shipped', isTest: true}]) {
    const blocked = await attempt({...options, nextStatus: 'delivered'});
    assert.equal(blocked.status, 409);
    assert.equal(blocked.requests.length, 2);
  }
});
