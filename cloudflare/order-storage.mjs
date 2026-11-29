function field(v) {
  if(typeof v==="string")return {stringValue:v};
  if(typeof v==="boolean")return {booleanValue:v};
  if(Number.isSafeInteger(v))return {integerValue:String(v)};
  if(Array.isArray(v))return {arrayValue:{values:v.map(field)}};
  if(v && typeof v==="object")return {mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,field(x)]))}};
  throw Error("INVALID_FIELD");
}
export async function persistStagingOrder({root,token,order,fetcher=fetch}) {
  if(!/^[a-f0-9]{64}$/.test(order.orderId)||!/^[a-f0-9]{64}$/.test(order.requestHash)||order.preview!==true)throw Error("INVALID_STAGING_ORDER");
  const collection="checkoutStagingOrders";
  const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
  const fields=Object.fromEntries(Object.entries(order).map(([k,v])=>[k,field(v)]));
  const response=await fetcher(root+"/"+collection+"?documentId="+order.orderId,{method:"POST",headers,body:JSON.stringify({fields}),signal:AbortSignal.timeout(8000)});
  if(response.ok){await response.body?.cancel();return {orderId:order.orderId,created:true};}
  if(response.status!==409){await response.body?.cancel();throw Error("ORDER_WRITE_FAILED");}
  await response.body?.cancel();
  const existing=await fetcher(root+"/"+collection+"/"+order.orderId,{headers,signal:AbortSignal.timeout(8000)});
  if(!existing.ok)throw Error("ORDER_READ_FAILED");
  const doc=await existing.json();
  if(doc.fields?.requestHash?.stringValue!==order.requestHash||doc.fields?.uid?.stringValue!==order.uid)throw Error("REQUEST_CONFLICT");
  return {orderId:order.orderId,created:false};
}
