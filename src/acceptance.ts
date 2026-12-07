import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './core/store.js';
import { Service } from './service.js';
import { closingDesk } from './market/handover.js';
import { reconcile } from './finance/reconcile.js';
import { checkSales } from './sales/queries.js';
import { merchantStatement } from './finance/merchant.js';
import { cupTimeline } from './market/audit-item.js';
import { marketHoldDesk } from './sales/holds.js';

const directory=mkdtempSync(join(tmpdir(),'market-cups-'));
const path=join(directory,'event.sqlite');
let store=new Store(path);
let service=new Service(store);
const actor={id:'chief',role:'manager' as const,scope:'all'};
let sequence=0;
function run(action:string,data:Record<string,unknown>,at=0) {
  return service.submit({id:'demo-'+(++sequence),action,data,at,actor});
}
try {
  run('create-market',{marketId:'winter',name:'冬日站台',starts:10,ends:100});
  for(const kind of ['vendor','return','wash']) {
    run('add-station',{marketId:'winter',stationId:kind+'-desk',name:kind,kind,operator:kind+'-staff'});
  }
  run('add-plan',{planId:'mug',marketId:'winter',kind:'mug',deposit:800,graceMinutes:10,washLimit:4});
  run('market-rate',{marketId:'winter',commissionBps:250});
  run('register-cups',{stationId:'vendor-desk',kind:'mug',cupIds:['cup-a','cup-b']});
  run('add-product',{productId:'coffee',stationId:'vendor-desk',name:'热饮',cents:1500,cupKind:'mug'});
  run('receive-lot',{lotId:'pot',productId:'coffee',quantity:4,expiresAt:90});
  run('open-market',{marketId:'winter'});
  run('pay-order',{orderId:'order-a',stationId:'vendor-desk',customerRef:'buyer-a',saleRef:'sale-a',
    paidCents:1500,lines:[{productId:'coffee',revision:1,quantity:1}],
    cups:[{cupId:'cup-a',loanId:'loan-a',paymentId:'dep-a',paymentRef:'paper-a'}]},12);
  run('collect-order',{orderId:'order-a',revision:1,customerRef:'buyer-a'},15);
  const active=store.snapshot();
  store.close();
  store=new Store(path);
  service=new Service(store);
  assert.deepEqual(store.snapshot(),active);
  run('return-cup',{loanId:'loan-a',revision:1,cupId:'cup-a',stationId:'return-desk',customerRef:'buyer-a',
    refundId:'refund-a',refundRef:'paper-b'},45);
  run('start-transfer',{transferId:'trip-a',source:'return-desk',target:'wash-desk',cupIds:['cup-a']},46);
  run('receive-transfer',{transferId:'trip-a',revision:1,cupIds:['cup-a']},50);
  run('start-wash',{batchId:'wash-a',stationId:'wash-desk',cupIds:['cup-a']},51);
  run('finish-wash',{batchId:'wash-a',revision:1,outcomes:[{cupId:'cup-a',result:'clean'}]},56);
  run('pay-order',{orderId:'order-b',stationId:'vendor-desk',customerRef:'buyer-b',saleRef:'sale-b',
    paidCents:1500,lines:[{productId:'coffee',revision:1,quantity:1}],
    cups:[{cupId:'cup-b',loanId:'loan-b',paymentId:'dep-b',paymentRef:'paper-c'}]},57);
  run('collect-order',{orderId:'order-b',revision:1,customerRef:'buyer-b'},58);
  run('hold-cup',{holdId:'hold-b',stationId:'return-desk',cupId:'cup-b',customerRef:'buyer-b',
    note:'取货凭证遗失'},60);
  run('supplement-hold',{holdId:'hold-b',revision:1,stationId:'return-desk',customerRef:'buyer-b',
    evidence:{kind:'payment',reference:'paper-c',paymentId:'dep-b'}},62);
  run('settle-hold',{holdId:'hold-b',revision:2,stationId:'return-desk',outcome:'refund',
    refundId:'refund-b',refundRef:'paper-d',note:'补交回单后退还押金'},65);
  run('start-transfer',{transferId:'trip-b',source:'return-desk',target:'wash-desk',cupIds:['cup-b']},66);
  run('receive-transfer',{transferId:'trip-b',revision:1,cupIds:['cup-b']},70);
  run('start-wash',{batchId:'wash-b',stationId:'wash-desk',cupIds:['cup-b']},71);
  run('finish-wash',{batchId:'wash-b',revision:1,outcomes:[{cupId:'cup-b',result:'clean'}]},76);
  run('sign-closing',{closingId:'close-v',stationId:'vendor-desk',from:0,until:100,counted:1600,
    expectedPayments:['dep-a','dep-b']},100);
  run('sign-closing',{closingId:'close-r',stationId:'return-desk',from:0,until:100,counted:-1600,
    expectedPayments:['refund-a','refund-b']},100);
  run('issue-merchant-bill',{billId:'bill-v',stationId:'vendor-desk',from:0,until:100,
    references:['sale-a','sale-b'],expectedPayable:2925},100);
  const ready=store.snapshot();
  assert.equal(closingDesk(ready,actor,'winter').mayClose,true);
  assert.equal(merchantStatement(ready,actor,'vendor-desk').bills[0].commission,75);
  assert.equal(ready.cups['cup-a'].cycles,1);
  assert.equal(ready.cups['cup-b'].cycles,1);
  assert.equal(cupTimeline(ready,actor,'cup-a',0,100).entries.length,6);
  assert.deepEqual(marketHoldDesk(ready,actor,'winter').resolved.map(x=>[x.holdId,x.status,x.closedBy]),
    [['hold-b','refunded','chief']]);
  assert.equal(checkSales(ready,actor,'winter').consistent,true);
  assert.equal(reconcile(ready,actor,'winter').consistent,true);
  run('close-market',{marketId:'winter'},101);
  const final=store.snapshot();
  assert.deepEqual({ status:final.markets.winter.status,stock:final.lots.pot.remaining,
    loan:final.loans['loan-a'].status,held:final.loans['loan-b'].status },{status:'closed',stock:2,loan:'returned',held:'returned'});
  process.stdout.write(JSON.stringify({market:final.markets.winter,charge:final.merchantBills['bill-v'].payable,
    cash:reconcile(final,actor,'winter').ledger})+'\n');
} finally {
  store.close();
  rmSync(directory,{recursive:true,force:true});
}
