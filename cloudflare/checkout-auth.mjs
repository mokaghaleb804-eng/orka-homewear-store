import {createRemoteJWKSet, jwtVerify} from 'jose';

const project = 'orka-homewear-e63db';
const projectNumber = '437918635024';
const appId = '1:437918635024:web:72d53d2a9d3109728fe695';
const authKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const appCheckKeys = createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks'));

async function verifyFirebaseIdentity(request) {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) throw Error('AUTH_REQUIRED');
  const {payload} = await jwtVerify(auth.slice(7), authKeys, {
    algorithms: ['RS256'],
    issuer: 'https://securetoken.google.com/' + project,
    audience: project,
    requiredClaims: ['sub', 'exp', 'iat', 'auth_time']
  });
  const {sub, iat, auth_time, firebase} = payload;
  const now = Math.floor(Date.now() / 1000);
  if (!sub || sub.length > 128 || !Number.isFinite(iat) || iat > now ||
      !Number.isFinite(auth_time) || auth_time > now || !firebase?.sign_in_provider) {
    throw Error('INVALID_IDENTITY');
  }
  return {uid: sub, provider: firebase.sign_in_provider};
}

export async function verifyAdminIdentity(request) {
  const {uid, provider} = await verifyFirebaseIdentity(request);
  if (provider !== 'google.com') throw Error('INVALID_IDENTITY');
  return uid;
}

export async function verifyCheckoutIdentity(request) {
  const appCheck = request.headers.get('X-Firebase-AppCheck');
  if (!appCheck) throw Error('AUTH_REQUIRED');
  const [identity, attestation] = await Promise.all([
    verifyFirebaseIdentity(request),
    jwtVerify(appCheck, appCheckKeys, {
      algorithms: ['RS256'],
      typ: 'JWT',
      issuer: 'https://firebaseappcheck.googleapis.com/' + projectNumber,
      audience: 'projects/' + projectNumber,
      subject: appId,
      requiredClaims: ['exp']
    })
  ]);
  if (attestation.payload.sub !== appId) throw Error('INVALID_IDENTITY');
  return {uid: identity.uid, mode: identity.provider === 'anonymous' ? 'guest' : 'registered'};
}
