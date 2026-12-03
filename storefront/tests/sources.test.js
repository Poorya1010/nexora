import test from "node:test";
import assert from "node:assert/strict";
import {fixtureProducts,quoteToman,normalizeSupplierCatalog,parseNobitexRateToman,fetchSupplierCatalog,fetchNobitexRateToman} from "../src/sources.js";
const now=1798000000000, readOnlyKey="fixture-read-only-key-not-secret";
test("rate units, clock and real 10% margin versus markup",()=>{
 assert.equal(fixtureProducts.length,1);
 assert.equal(quoteToman({costUsdt:"1",rateToman:"99000"}),110000);
 assert.equal(quoteToman({costUsdt:"1.2",rateToman:"99000.5",feeToman:1200,roundTo:1000}),134000);
 assert.equal(quoteToman({costUsdt:"1",rateToman:"100",marginPct:100}),null);
 const body={status:"ok",lastUpdate:now,asks:[["990005","8"]]};
 assert.equal(parseNobitexRateToman(body,{priceUnit:"IRR",now}).rateToman,"99000.5");
 assert.equal(parseNobitexRateToman(body,{priceUnit:"TOMAN",now}).rateToman,"990005");
 assert.equal(parseNobitexRateToman(body,{priceUnit:"IRR",now:now+121000}),null);
 assert.equal(parseNobitexRateToman(body,{now}),null);
});
test("supplier cap is not inferred from stock, and redirects are never followed",async()=>{
 const sample={status:"success",services:[{service_id:"p",name:"Alpha",available_stock:"9",limit_per_order:"4"}, {service_id:"none",name:"No stock",available_stock:0}]};
 assert.equal(normalizeSupplierCatalog(sample)[0].maxQuantity,1);
 assert.equal(normalizeSupplierCatalog(sample,{perOrderCapField:"limit_per_order"})[0].maxQuantity,4);
 assert.equal(normalizeSupplierCatalog(sample)[1].maxQuantity,0);
 const calls=[];
 const b={readOnlyKey,reserveSlot:async()=>{},now:()=>now,fetchImpl:async(url,o)=>{calls.push(url);assert.equal(o.method,"GET");assert.equal(o.redirect,"manual");assert.equal(o.headers["X-API-Key"],readOnlyKey);return Response.json(sample);}};
 assert.equal(await fetchSupplierCatalog(b),null);
 assert.equal(await fetchNobitexRateToman({priceUnit:"IRR",fetchImpl:b.fetchImpl}),null);
 assert.deepEqual(calls,[]);
 assert.equal((await fetchSupplierCatalog({...b,approved:true})).products.length,2);
 assert.deepEqual(calls,["https://lootpaglu.in/api/v1/products"]);
 assert.equal(await fetchSupplierCatalog({...b,approved:true,fetchImpl:async()=>new Response("",{status:307,headers:{Location:"https://other.invalid"}})}),null);
});
