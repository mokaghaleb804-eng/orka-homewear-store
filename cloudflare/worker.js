const project = "orka-homewear-e63db";
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const enc = value => b64(new TextEncoder().encode(JSON.stringify(value)));
let cached = null, pending = null;
async function probe(env) {
  try {
    const a = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    if(a.project_id !== project || a.client_email !== "orka-checkout@orka-homewear-e63db.iam.gserviceaccount.com") return false;
    const pem = a.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");
    const key = await crypto.subtle.importKey("pkcs8",Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
    const now = Math.floor(Date.now()/1000);
    const assertion = enc({alg:"RS256",typ:"JWT"})+"."+enc({iss:a.client_email,scope:"https://www.googleapis.com/auth/datastore",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+300});
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(assertion));
    const token = await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:assertion+"."+b64(new Uint8Array(signature))}),signal:AbortSignal.timeout(8000)});
    if(!token.ok) return false;
    const {access_token} = await token.json();
    if(!access_token) return false;
    const response = await fetch("https://firestore.googleapis.com/v1/projects/"+project+"/databases/(default)/documents:batchGet",{method:"POST",headers:{Authorization:"Bearer "+access_token,"Content-Type":"application/json"},body:JSON.stringify({documents:["projects/"+project+"/databases/(default)/documents/_health/orka-checkout-probe"],mask:{fieldPaths:["probe"]}}),signal:AbortSignal.timeout(8000)});
    if(response.body) await response.body.cancel();
    return response.ok;
  } catch { return false; }
}
export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const headers = {"Cache-Control":"no-store"};
    if(request.method === "GET" && url.pathname === "/health") return Response.json({service:"orka-checkout",checkoutEnabled:false},{headers});
    if(request.method === "GET" && url.pathname === "/health/firebase") {
      if(!cached || Date.now()-cached.time>60000) {
        if(!pending) pending = probe(env).then(ok=>{cached={ok,time:Date.now()};return ok;}).finally(()=>{pending=null;});
        await pending;
      }
      return Response.json({service:"orka-checkout",firebaseConnected:cached.ok,checkoutEnabled:false},{status:cached.ok?200:503,headers});
    }
    return Response.json({error:"CHECKOUT_DISABLED"},{status:503,headers});
  }
};
