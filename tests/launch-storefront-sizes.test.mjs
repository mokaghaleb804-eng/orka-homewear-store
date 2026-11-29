import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

test('customer-facing size choices match the server catalog even when a model has no legacy sizes',()=>{
  const html=readFileSync('index.html','utf8');
  const launch=JSON.parse(readFileSync('config/catalog-launch-draft.json','utf8'));
  const browser=vm.createContext({window:{openOrkaNativeCheckout(){}}});
  const priceMap=html.match(/const orkaLaunchPrices=[^;]+;/)?.[0];
  const sizeFunction=html.match(/function orkaProductSizes\(product\)\{[\s\S]+?\n\}/)?.[0];
  assert.ok(priceMap && sizeFunction);
  vm.runInContext(priceMap+'\n'+sizeFunction,browser);
  const command=`Object.entries(${JSON.stringify(launch.catalog)}).map(([id, product])=>[
    id, orkaProductSizes({id,comingSoon:true,sizes:[]}), orkaLaunchPrices[id], product.sizes, product.priceEGPBySize
  ])`;
  for(const [id,sizes,prices,approvedSizes,approvedPrices] of JSON.parse(vm.runInContext('JSON.stringify('+command+')',browser))){
    assert.deepEqual(sizes,approvedSizes,id);
    assert.deepEqual(prices,approvedPrices,id);
  }
});
