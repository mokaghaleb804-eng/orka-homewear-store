export async function buildOrderDraft(body, uid, quote) {
  if(typeof uid!=="string" || !uid || uid.length>128) throw Error("INVALID_UID");
  if(!body || typeof body.requestId!=="string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(body.requestId)) throw Error("INVALID_REQUEST");
  const clean=(v,min,max)=>{if(typeof v!=="string")throw Error("INVALID_CUSTOMER");v=v.trim();if(v.length<min||v.length>max||/[\u0000-\u001f]/.test(v))throw Error("INVALID_CUSTOMER");return v;};
  const customer=clean(body.customer,2,100),phone=clean(body.phone,11,11),address=clean(body.address,10,300);
  if(!/^01[0125][0-9]{8}$/.test(phone))throw Error("INVALID_PHONE");
  const notes=body.notes==null||body.notes===""?"":clean(body.notes,0,300);
  const priced=quote(body);
  const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)))),x=>x.toString(16).padStart(2,"0")).join("");
  const orderId=await digest([uid,body.requestId]);
  const payload={uid,customer,phone,address,notes,gov:body.gov,items:priced.items,subtotalEGP:priced.subtotalEGP,shippingEGP:priced.shippingEGP,totalEGP:priced.totalEGP,paymentMethod:"COD"};
  return {orderId,requestHash:await digest(payload),...payload,status:"pending",preview:true};
}
