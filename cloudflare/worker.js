export default {
  async fetch(request) {
    const url = new URL(request.url);
    const health = request.method === "GET" && url.pathname === "/health";
    return Response.json(health ? {service:"orka-checkout", checkoutEnabled:false} : {error:"CHECKOUT_DISABLED"}, {status:health ? 200 : 503, headers:{"Cache-Control":"no-store"}});
  }
};
