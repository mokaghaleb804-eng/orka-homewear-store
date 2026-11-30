const {after, before, test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {initializeTestEnvironment, assertFails, assertSucceeds} = require('@firebase/rules-unit-testing');
const {collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where} = require('firebase/firestore');

const projectId = 'demo-orka-checkout';
if (!process.env.FIRESTORE_EMULATOR_HOST?.startsWith('127.0.0.1:') || process.env.GCLOUD_PROJECT !== projectId) {
  throw Error('Only the isolated demo emulator is allowed');
}

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {rules: readFileSync('firestore.rules','utf8'), host:'127.0.0.1', port:8080}
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db,'admins','manager'),{role:'admin'});
    await setDoc(doc(db,'orders','own-order'),{uid:'buyer',status:'pending',totalEGP:600});
    await setDoc(doc(db,'orders','other-order'),{uid:'other',status:'pending',totalEGP:600});
    await setDoc(doc(db,'orders','guest-order'),{uid:'guest',status:'pending',totalEGP:600});
  });
});

after(() => env?.cleanup());

const session = (uid, provider='google.com') =>
  env.authenticatedContext(uid,{firebase:{sign_in_provider:provider}}).firestore();

test('the production candidate supports the dashboard and the registered owner query',async()=>{
  const buyer=session('buyer');
  const manager=session('manager');
  const guest=session('guest','anonymous');
  const own=await assertSucceeds(getDocs(query(collection(buyer,'orders'),where('uid','==','buyer'))));
  assert.deepEqual(own.docs.map(order=>order.id),['own-order']);
  await assertSucceeds(getDocs(collection(manager,'orders')));
  await assertFails(getDoc(doc(buyer,'orders','other-order')));
  await assertFails(getDoc(doc(guest,'orders','guest-order')));
  await assertFails(getDocs(collection(buyer,'orders')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(),'orders','own-order')));
  await assertFails(setDoc(doc(buyer,'orders','new-order'),{uid:'buyer',totalEGP:1}));
  await assertFails(updateDoc(doc(manager,'orders','own-order'),{status:'delivered',pointsAwarded:true}));
});

test('registered profile updates preserve balances and allow social sign-in fields',async()=>{
  const buyer=session('buyer');
  const manager=session('manager');
  const profile=doc(buyer,'customers','buyer');
  await assertSucceeds(setDoc(profile,{
    displayName:'Test customer',email:'buyer@example.test',phoneNumber:'',points:0,
    rewardCredit:0,lifetimeSpend:0,createdAt:serverTimestamp()
  }));
  await assertSucceeds(updateDoc(profile,{shippingGov:'الجيزة',shippingAddress:'عنوان اختبار'}));
  await assertFails(updateDoc(profile,{rewardCredit:100}));
  await assertFails(updateDoc(doc(manager,'customers','buyer'),{points:100}));
  await assertFails(setDoc(doc(session('guest','anonymous'),'customers','guest'),{
    displayName:'Guest',phoneNumber:'',createdAt:serverTimestamp()
  }));
});
