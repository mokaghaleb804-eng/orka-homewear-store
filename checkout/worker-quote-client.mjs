import {normalizeCatalogCart} from "./catalog-cart-adapter.mjs";
export async function requestWorkerQuote(rawCart,gov,{fetcher=fetch,endpoint="https://orka-checkout.ghalb-38.workers.dev/preview/quote"}={}) {
  const items=normalizeCatalogCart(rawCart);
  const response=await fetcher(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({items,gov}),credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error("QUOTE_FAILED");
  const q=await response.json();
  if(q.preview!==true||q.checkoutEnabled!==false||q.paymentMethod!=="COD"||!Array.isArray(q.items)||q.items.length!==items.length)throw Error("INVALID_QUOTE");
  const expected=new Map(items.map(i=>[i.productId+":"+i.size,i.qty]));
  let subtotal=0;
  for(const i of q.items){
    const k=i.productId+":"+i.size;
    if(expected.get(k)!==i.qty||!Number.isSafeInteger(i.unitPriceEGP)||i.unitPriceEGP<=0)throw Error("INVALID_QUOTE_ITEM");
    expected.delete(k);subtotal+=i.qty*i.unitPriceEGP;
  }
  if(expected.size||q.subtotalEGP!==subtotal||q.shippingEGP!==80||q.totalEGP!==subtotal+80)throw Error("INVALID_QUOTE_TOTAL");
  return q;
}
