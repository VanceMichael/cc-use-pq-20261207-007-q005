import { result } from '../core/model.js';
import type { Actor, Command, Hold, HoldEvidence, State } from '../core/model.js';
import { manager, station } from '../core/access.js';
import { check, choice, found, id, object, only, string, unused, version } from '../core/validate.js';
import { advance } from '../market/stock.js';
import { post } from '../finance/ledger.js';

const OPEN_STATUS: Hold['status'][] = ['pending','verified','review','already-refunded'];
const OUTCOMES = ['refund','settle-elsewhere','forfeit'] as const;

export function holdOpen(hold: Hold): boolean {
  return OPEN_STATUS.includes(hold.status);
}

export function activeHold(state: State, cupId: string): Hold | undefined {
  return Object.values(state.holds).find(row=>row.cupId===cupId && holdOpen(row));
}

function depositFor(state: State, loanId: string) {
  return Object.values(state.payments).find(row=>row.loanId===loanId && row.kind==='deposit');
}

function refundFor(state: State, loanId: string) {
  return Object.values(state.payments).find(row=>row.loanId===loanId && row.kind==='refund');
}

interface Classification {
  result: HoldEvidence['result'];
  note: string;
  loanId?: string;
  refundAt?: number;
}

function classifyLoan(state: State, hold: Hold, loanId: string): Classification {
  const loan=state.loans[loanId];
  if(!loan) return {result:'review',note:'找不到凭证对应的借用'};
  if(loan.marketId!==hold.marketId) return {result:'review',loanId,note:'凭证属于其它市集轮次'};
  if(loan.id!==hold.loanId) {
    return {result:'review',loanId,
      note:'凭证属另一轮借用（实际发放于 '+loan.issuedAt+'，本轮于 '+
        (state.loans[hold.loanId!]?.issuedAt??hold.openedAt)+'），须按轮次核对'};
  }
  if(loan.cupId!==hold.cupId) return {result:'review',loanId,note:'凭证对应的杯具与暂收实物不同'};
  const deposit=depositFor(state,loan.id);
  if(!deposit) return {result:'review',loanId,note:'借用缺少押金流水'};
  if(deposit.stationId!==loan.vendorId||deposit.amount!==loan.amount) {
    return {result:'review',loanId,note:'押金流水与借用约定不符'};
  }
  if(deposit.at!==loan.issuedAt) {
    return {result:'review',loanId,note:'押金登记时间与实际发放时间不符'};
  }
  const refund=refundFor(state,loan.id);
  if(loan.status==='returned'||refund) {
    return {result:'already-refunded',loanId,refundAt:refund?.at,
      note:'同一轮押金已由 '+(refund?.stationId??loan.returnStation??'其他柜台')+
        ' 于 '+(refund?.at??loan.returnedAt??'未知时间')+' 退还'};
  }
  if(loan.status!=='open') return {result:'review',loanId,note:'借用已经结清或没收，需继续核对'};
  return {result:'verified',loanId,note:'同轮押金尚未退还，可办理退款'};
}

function classifyPayment(state: State, hold: Hold, paymentId: string): Classification {
  const payment=state.payments[paymentId];
  if(!payment) return {result:'review',note:'找不到该支付回单'};
  const base=classifyLoan(state,hold,payment.loanId);
  if(base.result!=='verified'&&base.result!=='already-refunded') return base;
  if(payment.kind==='deposit') return base;
  if(payment.kind==='refund') {
    if(base.result!=='already-refunded'||payment.loanId!==hold.loanId) {
      return {result:'review',loanId:payment.loanId,
        note:'该退款回单不属于本轮未结的押金'};
    }
    return {result:'already-refunded',loanId:payment.loanId,refundAt:payment.at,
      note:'同一轮押金已由 '+payment.stationId+' 于 '+payment.at+' 退还'};
  }
  return {result:'review',loanId:payment.loanId,note:'该流水不是押金收取或退还记录'};
}

export function holdCup(state: State, cmd: Command) {
  const data=cmd.data;
  only(data,['holdId','stationId','cupId','customerRef','note']);
  const holdStation=station(state,cmd.actor,id(data.stationId,'暂收站'),'return');
  check(found(state.markets,holdStation.marketId,'市集').status==='open',
    'market_closed','市集当前不办理暂收');
  const cup=found(state.cups,id(data.cupId,'杯具'),'杯具');
  check(cup.marketId===holdStation.marketId,'cross_market','杯具不属于本站市集');
  check(cup.status==='issued'&&cup.loanId,'hold_unavailable','只能暂收在借且未归还的杯具');
  const loan=found(state.loans,cup.loanId,'借用');
  check(loan.status==='open'&&loan.cupId===cup.id,'loan_stock_mismatch','借用关联的杯具状态异常',500);
  check(!activeHold(state,cup.id),'duplicate_hold','该杯具已有未处理的暂收');
  const holdId=id(data.holdId,'暂收单');
  unused(state.holds,holdId,'暂收单');
  const note=data.note===undefined?undefined:string(data.note,'暂收说明');
  const hold: Hold={
    id:holdId,marketId:holdStation.marketId,holdStationId:holdStation.id,
    cupId:cup.id,customerRef:id(data.customerRef,'顾客收据'),loanId:loan.id,
    status:'pending',evidence:[],openedAt:cmd.at,revision:1,note
  };
  state.holds[holdId]=hold;
  cup.holdId=hold.id;
  cup.stationId=holdStation.id;
  advance(cup,'held');
  return result(holdId,{hold,cup,loan});
}

function pendingHold(state: State, cmd: Command) {
  const hold=found(state.holds,id(cmd.data.holdId,'暂收单'),'暂收单');
  version(cmd.data.revision,hold.revision);
  check(holdOpen(hold),'hold_closed','暂收事项已经终结');
  return hold;
}

export function supplementHold(state: State, cmd: Command) {
  const data=cmd.data;
  only(data,['holdId','revision','stationId','customerRef','evidence']);
  const hold=pendingHold(state,cmd);
  check(hold.customerRef===id(data.customerRef,'顾客收据'),'wrong_customer','顾客凭证不匹配');
  const raw=object(data.evidence);
  only(raw,['kind','reference','paymentId','loanId','note']);
  const kind=choice(raw.kind,'补证种类',['payment','vendor-confirm']);
  const reference=id(raw.reference,'凭证');
  const note=raw.note===undefined?undefined:string(raw.note,'补证说明');
  let evidence: HoldEvidence;
  if(kind==='payment') {
    const at=station(state,cmd.actor,id(data.stationId,'受理站'),'return');
    check(at.marketId===hold.marketId,'cross_market','受理站与暂收不属于同一市集');
    const paymentId=id(raw.paymentId,'支付流水');
    const classified=classifyPayment(state,hold,paymentId);
    evidence={kind,stationId:at.id,actorId:cmd.actor.id,at:cmd.at,reference,
      paymentId,loanId:classified.loanId??hold.loanId,refundAt:classified.refundAt,
      result:classified.result,note:classified.note};
  } else {
    const at=station(state,cmd.actor,id(data.stationId,'经营站'),'vendor');
    const loanId=id(raw.loanId??hold.loanId,'借用');
    check(loanId===hold.loanId,'wrong_loan','经营站确认的借用与暂收不一致');
    const loan=found(state.loans,loanId,'借用');
    check(loan.marketId===hold.marketId&&loan.cupId===hold.cupId,
      'wrong_loan','借用与暂收实物不符');
    check(at.id===loan.vendorId,'wrong_vendor','售卖确认须由原经营站出具');
    const deposit=depositFor(state,loan.id);
    check(deposit&&deposit.amount===loan.amount&&deposit.at===loan.issuedAt,
      'sale_unconfirmed','该借用缺少与实际发放时间相符的押金记录');
    const refund=refundFor(state,loan.id);
    const result=refund||loan.status==='returned'?'already-refunded':'verified';
    evidence={kind,stationId:at.id,originStationId:at.id,actorId:cmd.actor.id,at:cmd.at,
      reference,loanId,refundAt:refund?.at,result,
      note:note??(result==='verified'?'原经营站确认实际售卖':'本轮押金已退还，勿重复付款')};
  }
  hold.evidence.push(evidence);
  hold.status=evidence.result;
  hold.revision+=1;
  return result(hold.id,{hold,evidence});
}

export function adjudicateHold(state: State, cmd: Command) {
  manager(cmd.actor);
  only(cmd.data,['holdId','revision','result','note']);
  const hold=pendingHold(state,cmd);
  check(hold.evidence.length>0,'hold_no_evidence','需先补交回单或取得经营站确认');
  const verdict=choice(cmd.data.result,'核对结论',['verified','review','already-refunded']);
  const note=string(cmd.data.note,'核对说明');
  hold.evidence.push({kind:'manager-review',stationId:hold.holdStationId,actorId:cmd.actor.id,
    at:cmd.at,reference:cmd.id,result:verdict,note});
  hold.status=verdict;
  hold.revision+=1;
  return result(hold.id,{hold,result:verdict,note});
}

function closeHold(hold: Hold, actorId: string, at: number, note: string, status: Hold['status']) {
  hold.status=status;
  hold.closedBy=actorId;
  hold.closedAt=at;
  hold.note=note;
  hold.revision+=1;
}

function releaseCup(state: State, hold: Hold, status: 'dirty'|'retired') {
  const cup=found(state.cups,hold.cupId,'杯具');
  delete cup.holdId;
  delete cup.loanId;
  advance(cup,status);
  return cup;
}

export function settleHold(state: State, cmd: Command) {
  const data=cmd.data;
  only(data,['holdId','revision','stationId','outcome','refundId','refundRef','note']);
  const hold=pendingHold(state,cmd);
  const at=station(state,cmd.actor,id(data.stationId,'办理站'));
  check(at.marketId===hold.marketId,'cross_market','办理站与暂收不属于同一市集');
  const loan=found(state.loans,hold.loanId!,'借用');
  const cup=found(state.cups,hold.cupId,'杯具');
  check(loan.cupId===hold.cupId&&cup.holdId===hold.id&&cup.status==='held',
    'hold_stock_mismatch','暂收实物与记录不一致',500);
  const outcome=choice(data.outcome,'处理方式',OUTCOMES);
  const note=string(data.note,'处理说明');
  if(outcome==='refund') {
    check(at.kind==='return','station_kind','退款须由退杯站办理');
    check(cmd.actor.role==='manager'||(cmd.actor.role==='return-desk'&&cmd.actor.id===at.operator),
      'forbidden','需要本站经办人或主管办理退款',403);
    check(hold.status==='verified','hold_not_verified','补证尚未核对通过');
    check(loan.status==='open'&&!refundFor(state,loan.id),'loan_closed','借用已经结清');
    check(cmd.at<=loan.dueAt,'late_return','借用已过归还时限，需主管办理结清');
    const payment=post(state,loan,at.id,'refund',id(data.refundRef,'退款凭证'),
      id(data.refundId,'退款流水'),cmd.at);
    loan.status='returned';
    loan.returnStation=at.id;
    loan.returnedAt=cmd.at;
    loan.refundId=payment.id;
    loan.revision+=1;
    const released=releaseCup(state,hold,'dirty');
    hold.refundStationId=at.id;
    hold.refundPaymentId=payment.id;
    closeHold(hold,cmd.actor.id,cmd.at,note,'refunded');
    return result(hold.id,{hold,loan,payment,cup:released});
  }
  if(outcome==='settle-elsewhere') {
    check(at.kind==='return','station_kind','结算核对须由退杯站办理');
    check(cmd.actor.role==='manager'||(cmd.actor.role==='return-desk'&&cmd.actor.id===at.operator),
      'forbidden','需要本站经办人或主管办理结算核对',403);
    check(hold.status==='already-refunded','hold_not_verified','缺少已在其它柜台退款的凭证');
    const evidence=hold.evidence.filter(row=>row.result==='already-refunded').at(-1);
    const payment=evidence?.paymentId?state.payments[evidence.paymentId]:undefined;
    check(payment&&payment.kind==='refund'&&payment.loanId===loan.id,
      'refund_unverified','已在其它柜台结清的凭证与借用不符');
    if(loan.status==='open') {
      loan.status='returned';
      loan.returnStation=payment.stationId;
      loan.returnedAt=payment.at;
      loan.refundId=payment.id;
      loan.revision+=1;
    }
    const released=releaseCup(state,hold,'dirty');
    hold.refundStationId=payment.stationId;
    hold.refundPaymentId=payment.id;
    closeHold(hold,cmd.actor.id,cmd.at,note,'settled-elsewhere');
    return result(hold.id,{hold,loan,payment,cup:released});
  }
  manager(cmd.actor);
  check(at.kind==='return','station_kind','结清须由退杯站办理');
  check(loan.status==='open'&&!refundFor(state,loan.id),'loan_closed','借用已经结清');
  check(cmd.at>=loan.dueAt,'forfeit_early','归还宽限期尚未到期');
  const payment=post(state,loan,loan.vendorId,'forfeit',id(data.refundRef,'结清凭证'),
    id(data.refundId,'结清流水'),cmd.at);
  loan.status='forfeited';
  loan.revision+=1;
  const released=releaseCup(state,hold,'retired');
  closeHold(hold,cmd.actor.id,cmd.at,note,'forfeited');
  return result(hold.id,{hold,loan,payment,cup:released});
}

export function refundHeldLoan(state: State, cmd: Command) {
  const data=cmd.data;
  only(data,['holdId','loanId','revision','stationId','customerRef','refundId','refundRef']);
  const hold=pendingHold(state,cmd);
  const loan=found(state.loans,id(data.loanId,'借用'),'借用');
  check(loan.id===hold.loanId,'wrong_loan','借用与暂收不一致');
  check(loan.customerRef===id(data.customerRef,'顾客收据'),'wrong_customer','顾客凭证不匹配');
  const at=station(state,cmd.actor,id(data.stationId,'退款站'),'return');
  check(at.marketId===hold.marketId,'cross_market','退款站与暂收不属于同一市集');
  const cup=found(state.cups,hold.cupId,'杯具');
  check(cup.holdId===hold.id&&cup.status==='held','hold_stock_mismatch','暂收实物与记录不一致',500);
  check(loan.status==='open','loan_closed','借用已经结清');
  check(hold.status==='pending'||hold.status==='review'||hold.status==='verified',
    'hold_not_verified','暂收已经标记重复退款或已终结');
  const refundId=id(data.refundId,'退款流水');
  const refundRef=id(data.refundRef,'退款凭证');
  const payment=post(state,loan,at.id,'refund',refundRef,refundId,cmd.at);
  loan.status='returned';
  loan.returnStation=at.id;
  loan.returnedAt=cmd.at;
  loan.refundId=payment.id;
  loan.revision+=1;
  hold.evidence.push({kind:'refund-paid',stationId:at.id,actorId:cmd.actor.id,at:cmd.at,
    reference:refundRef,paymentId:payment.id,loanId:loan.id,refundAt:cmd.at,
    result:'already-refunded',
    note:'同一轮押金已由 '+at.id+' 退还；实物仍在 '+hold.holdStationId+' 暂收'});
  hold.status='already-refunded';
  hold.refundStationId=at.id;
  hold.refundPaymentId=payment.id;
  hold.revision+=1;
  return result(hold.id,{hold,loan,payment,cup});
}

function groupRows(state: State, rows: Hold[]) {
  return rows.map(hold=>{
    const cup=state.cups[hold.cupId];
    const loan=hold.loanId?state.loans[hold.loanId]:undefined;
    return {
      holdId:hold.id,status:hold.status,revision:hold.revision,
      cupId:hold.cupId,cupKind:cup?.kind,loanId:hold.loanId,
      holdStationId:hold.holdStationId,refundStationId:hold.refundStationId,
      refundPaymentId:hold.refundPaymentId,closedBy:hold.closedBy,closedAt:hold.closedAt,
      customerRef:hold.customerRef,openedAt:hold.openedAt,age:state.clock-hold.openedAt,
      vendorId:loan?.vendorId,amount:loan?.amount,dueAt:loan?.dueAt,
      evidence:hold.evidence.map(row=>({kind:row.kind,result:row.result,stationId:row.stationId,
        at:row.at,reference:row.reference,paymentId:row.paymentId,note:row.note}))
    };
  }).sort((a,b)=>a.openedAt-b.openedAt||a.holdId.localeCompare(b.holdId));
}

export function marketHoldDesk(state: State, who: Actor, marketId: string) {
  manager(who);
  found(state.markets,marketId,'市集');
  const rows=Object.values(state.holds).filter(row=>row.marketId===marketId);
  return {
    marketId,clock:state.clock,
    awaitingEvidence:groupRows(state,rows.filter(row=>row.status==='pending')),
    alreadyRefunded:groupRows(state,rows.filter(row=>row.status==='already-refunded')),
    needsReview:groupRows(state,rows.filter(row=>row.status==='review')),
    readyToSettle:groupRows(state,rows.filter(row=>row.status==='verified')),
    resolved:groupRows(state,rows.filter(row=>!holdOpen(row))
      .sort((a,b)=>(a.closedAt??0)-(b.closedAt??0)||a.id.localeCompare(b.id)))
  };
}

export function stationHoldDesk(state: State, who: Actor, stationId: string) {
  const at=station(state,who,stationId,'return');
  const rows=Object.values(state.holds).filter(row=>row.marketId===at.marketId && holdOpen(row));
  return {
    stationId,clock:state.clock,
    heldHere:groupRows(state,rows.filter(row=>row.holdStationId===at.id)),
    awaitingEvidence:groupRows(state,rows.filter(row=>row.status==='pending')),
    readyToSettle:groupRows(state,rows.filter(row=>row.status==='verified')),
    alreadyRefunded:groupRows(state,rows.filter(row=>row.status==='already-refunded')),
    needsReview:groupRows(state,rows.filter(row=>row.status==='review'))
  };
}
