import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chief,drink,products,refund,returns,setup,vendor,wash } from './setup.js';
import { marketHoldDesk,stationHoldDesk } from '../src/sales/holds.js';
import { reconcile } from '../src/finance/reconcile.js';
import { closingDesk } from '../src/market/handover.js';
import { cupTimeline } from '../src/market/audit-item.js';
import { stationInventory } from '../src/market/queries.js';

const counterTwo={id:'return-two',scope:'return-b',role:'return-desk' as const};

function addSecondReturn(h:ReturnType<typeof setup>) {
  h.send('add-station',{marketId:'market',stationId:'return-b',kind:'return',operator:counterTwo.id,name:'return-b'});
}

test('无凭证暂收不投下一轮、不按杯号退押，补证后可退回并进入洗消',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  products(h);
  h.send('pay-order',drink('a'),12,vendor);
  h.send('collect-order',{orderId:'a',revision:1,customerRef:'customer-a'},12,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',
    customerRef:'customer-a',note:'顾客未带凭证'},13,returns);
  let state=h.store.snapshot();
  assert.equal(state.cups['cup-a'].status,'held');
  assert.equal(state.cups['cup-a'].holdId,'hold-a');
  assert.equal(state.cups['cup-a'].stationId,'return-a');
  assert.equal(state.loans['loan-a'].status,'open');
  assert.equal(stationInventory(state,returns,'return-a').totals.available,0);
  assert.throws(()=>h.send('start-wash',{batchId:'early',stationId:'wash-a',cupIds:['cup-a']},14,wash),
    {code:'wash_unavailable'});
  assert.throws(()=>h.send('start-transfer',{transferId:'t1',source:'return-a',target:'wash-a',
    cupIds:['cup-a']},14,returns),{code:'transfer_unavailable'});
  h.send('supplement-hold',{holdId:'hold-a',revision:1,stationId:'return-a',customerRef:'customer-a',
    evidence:{kind:'payment',reference:'pay-paper-a',paymentId:'dep-a'}},15,returns);
  state=h.store.snapshot();
  assert.equal(state.holds['hold-a'].status,'verified');
  h.send('settle-hold',{holdId:'hold-a',revision:2,stationId:'return-a',outcome:'refund',
    refundId:'refund-a',refundRef:'return-a-paper',note:'补齐回单后退回押金'},16,returns);
  state=h.store.snapshot();
  assert.equal(state.loans['loan-a'].status,'returned');
  assert.equal(state.loans['loan-a'].returnStation,'return-a');
  assert.equal(state.cups['cup-a'].status,'dirty');
  assert.equal(state.cups['cup-a'].holdId,undefined);
  assert.equal(state.holds['hold-a'].status,'refunded');
  assert.equal(state.holds['hold-a'].closedBy,'return-staff');
  assert.equal(state.holds['hold-a'].holdStationId,'return-a');
  assert.equal(state.holds['hold-a'].refundStationId,'return-a');
  assert.equal(reconcile(state,chief,'market').consistent,true);
  h.send('start-transfer',{transferId:'wash-trip',source:'return-a',target:'wash-a',cupIds:['cup-a']},
    17,returns);
  h.send('receive-transfer',{transferId:'wash-trip',revision:1,cupIds:['cup-a']},18,wash);
  h.send('start-wash',{batchId:'soap',stationId:'wash-a',cupIds:['cup-a']},19,wash);
  h.send('finish-wash',{batchId:'soap',revision:1,outcomes:[{cupId:'cup-a',result:'clean'}]},24,wash);
  state=h.store.snapshot();
  assert.equal(reconcile(state,chief,'market').consistent,true);
  assert.equal(cupTimeline(state,chief,'cup-a',0,100).entries.map(x=>x.kind).join(','),
    'loan,hold,hold-settled,return,dispatch,receive,wash-start,wash-finish');
});

test('普通归还经办人可对暂收杯具按材料齐全流程办理',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  products(h);
  h.send('pay-order',drink('a'),12,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',customerRef:'customer-a'},13,returns);
  h.send('return-cup',refund('a'),14,returns);
  const state=h.store.snapshot();
  assert.equal(state.loans['loan-a'].status,'returned');
  assert.equal(state.holds['hold-a'].status,'refunded');
  assert.equal(state.holds['hold-a'].closedBy,'return-staff');
  assert.equal(state.holds['hold-a'].note,'材料齐全，按普通归还流程办理');
  assert.equal(state.cups['cup-a'].status,'dirty');
  assert.equal(state.cups['cup-a'].holdId,undefined);
  assert.equal(reconcile(state,chief,'market').consistent,true);
});

test('同一轮已在另一柜台付清时不重复付款，暂收仍有明确实物去向',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  addSecondReturn(h);
  products(h);
  h.send('pay-order',drink('a'),12,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',customerRef:'customer-a'},13,returns);
  h.send('refund-held-loan',{holdId:'hold-a',loanId:'loan-a',revision:1,stationId:'return-b',
    customerRef:'customer-a',refundId:'refund-b',refundRef:'paper-b'},14,counterTwo);
  let state=h.store.snapshot();
  assert.equal(state.loans['loan-a'].status,'returned');
  assert.equal(state.loans['loan-a'].returnStation,'return-b');
  assert.equal(state.holds['hold-a'].status,'already-refunded');
  assert.equal(state.holds['hold-a'].holdStationId,'return-a');
  assert.equal(state.holds['hold-a'].refundStationId,'return-b');
  assert.equal(state.cups['cup-a'].holdId,'hold-a');
  assert.equal(state.cups['cup-a'].stationId,'return-a');
  assert.throws(()=>h.send('settle-hold',{holdId:'hold-a',revision:2,stationId:'return-a',
    outcome:'refund',refundId:'refund-dup',refundRef:'dup-paper',note:'重复退款'},15,returns),
    {code:'hold_not_verified'});
  h.send('settle-hold',{holdId:'hold-a',revision:2,stationId:'return-a',outcome:'settle-elsewhere',
    note:'实物由暂收站接收，原押金已由他柜退还'},15,returns);
  state=h.store.snapshot();
  assert.equal(state.holds['hold-a'].status,'settled-elsewhere');
  assert.equal(state.holds['hold-a'].holdStationId,'return-a');
  assert.equal(state.holds['hold-a'].refundStationId,'return-b');
  assert.equal(state.holds['hold-a'].refundPaymentId,'refund-b');
  assert.equal(state.holds['hold-a'].closedBy,'return-staff');
  assert.equal(state.cups['cup-a'].status,'dirty');
  assert.equal(state.cups['cup-a'].holdId,undefined);
  assert.equal(Object.values(state.payments).filter(x=>x.loanId==='loan-a'&&x.kind==='refund').length,1);
  assert.equal(reconcile(state,chief,'market').consistent,true);
});

test('旧凭据按借用轮次核对：上一轮凭证不能结清本轮暂收',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  products(h);
  h.send('pay-order',drink('old'),12,vendor);
  h.send('return-cup',refund('old'),13,returns);
  h.send('start-transfer',{transferId:'d1',source:'return-a',target:'wash-a',cupIds:['cup-a']},14,returns);
  h.send('receive-transfer',{transferId:'d1',revision:1,cupIds:['cup-a']},15,wash);
  h.send('start-wash',{batchId:'w1',stationId:'wash-a',cupIds:['cup-a']},16,wash);
  h.send('finish-wash',{batchId:'w1',revision:1,outcomes:[{cupId:'cup-a',result:'clean'}]},21,wash);
  h.send('start-transfer',{transferId:'c1',source:'wash-a',target:'vendor-a',cupIds:['cup-a']},22,wash);
  h.send('receive-transfer',{transferId:'c1',revision:1,cupIds:['cup-a']},23,vendor);
  h.send('pay-order',drink('new'),24,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',customerRef:'customer-new'},25,returns);
  h.send('supplement-hold',{holdId:'hold-a',revision:1,stationId:'return-a',customerRef:'customer-new',
    evidence:{kind:'payment',reference:'paper-new',paymentId:'dep-old'}},26,returns);
  const state=h.store.snapshot();
  assert.equal(state.holds['hold-a'].status,'review');
  assert.equal(state.holds['hold-a'].evidence[0].result,'review');
  assert.match(state.holds['hold-a'].evidence[0].note??'',/另一轮借用/);
  assert.equal(state.cups['cup-a'].status,'held');
  assert.throws(()=>h.send('settle-hold',{holdId:'hold-a',revision:2,stationId:'return-a',
    outcome:'refund',refundId:'x',refundRef:'y',note:'重复退押'},27,returns),{code:'hold_not_verified'});
  assert.equal(h.store.snapshot().loans['loan-new'].status,'open');
  assert.equal(reconcile(state,chief,'market').consistent,true);
});

test('原经营站确认实际售卖可作为补证，避免无回单卡住',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  products(h);
  h.send('pay-order',drink('a'),12,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',customerRef:'customer-a'},13,returns);
  h.send('supplement-hold',{holdId:'hold-a',revision:1,stationId:'vendor-a',customerRef:'customer-a',
    evidence:{kind:'vendor-confirm',reference:'vendor-note-a',loanId:'loan-a'}},14,vendor);
  let state=h.store.snapshot();
  assert.equal(state.holds['hold-a'].status,'verified');
  assert.equal(state.holds['hold-a'].evidence[0].originStationId,'vendor-a');
  assert.equal(state.holds['hold-a'].evidence[0].stationId,'vendor-a');
  // 非原经营站不得出具售卖确认
  assert.throws(()=>h.send('supplement-hold',{holdId:'hold-a',revision:2,stationId:'vendor-b',
    customerRef:'customer-a',evidence:{kind:'vendor-confirm',reference:'x',loanId:'loan-a'}},
    14,{id:'other-staff-b',scope:'vendor-b',role:'vendor'}),{code:'forbidden'});
  h.send('settle-hold',{holdId:'hold-a',revision:2,stationId:'return-a',outcome:'refund',
    refundId:'refund-a',refundRef:'refund-paper-a',note:'站方确认后补退押金'},15,returns);
  state=h.store.snapshot();
  assert.equal(state.loans['loan-a'].status,'returned');
  assert.equal(reconcile(state,chief,'market').consistent,true);
});

test('主管工作台分出缺证、已退过、待核对与可结算',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  addSecondReturn(h);
  h.send('register-cups',{stationId:'vendor-a',kind:'mug',cupIds:['cup-d']},1);
  products(h);
  for(const [order,cup,at] of [['a','cup-a',12],['b','cup-b',13],['c','cup-c',14],['d','cup-d',15]] as const) {
    h.send('pay-order',drink(order,cup),at,vendor);
    h.send('collect-order',{orderId:order,revision:1,customerRef:'customer-'+order},at,vendor);
  }
  for(const [hold,cup,order] of [['h1','cup-a','a'],['h2','cup-b','b'],
    ['h3','cup-c','c'],['h4','cup-d','d']] as const) {
    h.send('hold-cup',{holdId:hold,stationId:'return-a',cupId:cup,customerRef:'customer-'+order},16,returns);
  }
  h.send('supplement-hold',{holdId:'h2',revision:1,stationId:'return-a',customerRef:'customer-b',
    evidence:{kind:'payment',reference:'k2',paymentId:'dep-b'}},17,returns);
  h.send('supplement-hold',{holdId:'h3',revision:1,stationId:'return-a',customerRef:'customer-c',
    evidence:{kind:'payment',reference:'k3',paymentId:'dep-c'}},17,returns);
  h.send('refund-held-loan',{holdId:'h3',loanId:'loan-c',revision:2,stationId:'return-b',
    customerRef:'customer-c',refundId:'refund-c',refundRef:'refund-paper-c'},18,counterTwo);
  h.send('refund-held-loan',{holdId:'h4',loanId:'loan-d',revision:1,stationId:'return-b',
    customerRef:'customer-d',refundId:'refund-d',refundRef:'refund-paper-d'},18,counterTwo);
  const state=h.store.snapshot();
  const desk=marketHoldDesk(state,chief,'market');
  assert.deepEqual(desk.awaitingEvidence.map(x=>x.holdId),['h1']);
  assert.deepEqual(desk.readyToSettle.map(x=>x.holdId),['h2']);
  assert.deepEqual(desk.alreadyRefunded.map(x=>x.holdId).sort(),['h3','h4']);
  assert.deepEqual(desk.needsReview,[]);
  const counter=stationHoldDesk(state,returns,'return-a');
  assert.deepEqual(counter.heldHere.map(x=>x.holdId).sort(),['h1','h2','h3','h4']);
  assert.equal(counter.readyToSettle[0].holdId,'h2');
  assert.throws(()=>h.send('settle-hold',{holdId:'h1',revision:1,stationId:'return-a',outcome:'refund',
    refundId:'r1',refundRef:'rr1',note:'无证'},19,returns),{code:'hold_not_verified'});
  h.send('adjudicate-hold',{holdId:'h4',revision:2,result:'review',note:'回单与实物需继续核对'},19);
  assert.deepEqual(marketHoldDesk(h.store.snapshot(),chief,'market').needsReview.map(x=>x.holdId),['h4']);
});

test('未处理暂收挡住闭场，缺证时主管按实物去向结清并关闭',t=>{
  const h=setup();
  t.after(()=>h.store.close());
  products(h);
  h.send('pay-order',drink('a'),12,vendor);
  h.send('hold-cup',{holdId:'hold-a',stationId:'return-a',cupId:'cup-a',customerRef:'customer-a'},13,returns);
  assert.throws(()=>h.send('close-market',{marketId:'market'},110),{code:'open_loans'});
  const hand=closingDesk(h.store.snapshot(),chief,'market');
  assert.equal(hand.mayClose,false);
  assert.deepEqual(hand.holds.map(x=>[x.holdId,x.status]),[['hold-a','pending']]);
  h.send('settle-hold',{holdId:'hold-a',revision:1,stationId:'return-a',outcome:'forfeit',
    refundId:'forfeit-a',refundRef:'loss-paper',note:'宽限期满未补证'},111);
  const state=h.store.snapshot();
  assert.equal(state.holds['hold-a'].status,'forfeited');
  assert.equal(state.holds['hold-a'].closedBy,'chief');
  assert.equal(state.cups['cup-a'].status,'retired');
  assert.equal(state.cups['cup-a'].holdId,undefined);
  assert.equal(reconcile(state,chief,'market').consistent,true);
  assert.throws(()=>h.send('close-market',{marketId:'market'},112),{code:'open_orders'});
});
