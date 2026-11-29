import {createRemoteJWKSet, jwtVerify} from 'jose';

const project = 'orka-homewear-e63db';
const projectNumber = '437918635024';
const appId = '1:437918635024:web:72d53d2a9d3109728fe695';
const authKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));
const appCheckKeys = createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks'));

export async function verifyCheckoutIdentity(request) {
  const auth = request.headers.get('Authorization');
  const appCheck = request.headers.get('X-Firebase-AppCheck');
  if (!auth?.startsWith('Bearer ') || !appCheck) throw Error('AUTH_REQUIRED');

  const [identity, attestation] = await Promise.all([
    jwtVerify(auth.slice(7), authKeys, {
      algorithms: ['RS256'],
      issuer: 'https://securetoken.google.com/' + project,
      audience: project,
      requiredClaims: ['sub', 'exp', 'iat', 'auth_time']
    }),
    jwtVerify(appCheck, appCheckKeys, {
      algorithms: ['RS256'],
      typ: 'JWT',
      issuer: 'https://firebaseappcheck.googleapis.com/' + projectNumber,
      audience: 'projects/' + projectNumber,
      subject: appId,
      requiredClaims: ['exp']
    })
  ]);
  const {sub, iat, auth_time, firebase} = identity.payload;
  const now = Math.floor(Date.now() / 1000);
  if (!sub || sub.length > 128 || !Number.isFinite(iat) || iat > now ||
      !Number.isFinite(auth_time) || auth_time > now || !firebase?.sign_in_provider ||
      attestation.payload.sub !== appId) throw Error('INVALID_IDENTITY');
  return {uid: sub, mode: firebase.sign_in_provider === 'anonymous' ? 'guest' : 'registered'};
}
