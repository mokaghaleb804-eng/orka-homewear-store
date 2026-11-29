import {createStorefrontCheckout} from './storefront-checkout.mjs';

export function createStorefrontCheckoutPreview(options) {
  const {app}=options;
  if(app?.options?.projectId!=='demo-orka-checkout'||app.name!=='orka-emulator-preview') throw Error('المحاكي فقط');
  return createStorefrontCheckout(options);
}
