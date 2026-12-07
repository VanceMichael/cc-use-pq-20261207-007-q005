import type { MerchantBill } from '../finance/merchant.js';
import type { Recall } from '../fulfillment/recall.js';
import type { Product, Lot } from '../sales/catalogue.js';
import type { Order } from '../sales/orders.js';
export type Role = 'manager' | 'vendor' | 'return-desk' | 'wash-desk';
export interface Actor {
  id: string;
  role: Role;
  scope: string;
}
export interface Market {
  id: string;
  name: string;
  starts: number;
  ends: number;
  status: 'planned' | 'open' | 'closed';
}
export interface Station {
  id: string;
  marketId: string;
  kind: 'vendor' | 'return' | 'wash';
  name: string;
  operator: string;
  active: boolean;
}
export interface Plan {
  id: string;
  marketId: string;
  kind: string;
  deposit: number;
  graceMinutes: number;
  washLimit: number;
  currency: 'CNY';
}
export type CupStatus = 'clean' | 'issued' | 'held' | 'dirty' | 'washing' | 'quarantine' | 'retired';
export interface Cup {
  id: string;
  marketId: string;
  kind: string;
  status: CupStatus;
  stationId: string;
  revision: number;
  cycles: number;
  loanId?: string;
  transferId?: string;
  batchId?: string;
  holdId?: string;
}
export interface Loan {
  id: string;
  marketId: string;
  vendorId: string;
  planId: string;
  cupId: string;
  customerRef: string;
  amount: number;
  issuedAt: number;
  dueAt: number;
  status: 'open' | 'returned' | 'forfeited';
  revision: number;
  returnStation?: string;
  returnedAt?: number;
  refundId?: string;
}
export interface HoldEvidence {
  kind: 'payment' | 'refund-paid' | 'vendor-confirm' | 'manager-review';
  stationId: string;
  originStationId?: string;
  actorId: string;
  at: number;
  reference: string;
  paymentId?: string;
  loanId?: string;
  refundAt?: number;
  result: 'verified' | 'already-refunded' | 'review';
  note?: string;
}
export interface Hold {
  id: string;
  marketId: string;
  holdStationId: string;
  cupId: string;
  customerRef: string;
  loanId?: string;
  status: 'pending' | 'verified' | 'review' | 'already-refunded' |
    'refunded' | 'settled-elsewhere' | 'forfeited';
  evidence: HoldEvidence[];
  refundStationId?: string;
  refundPaymentId?: string;
  closedBy?: string;
  closedAt?: number;
  note?: string;
  openedAt: number;
  revision: number;
}
export interface Payment {
  id: string;
  marketId: string;
  loanId: string;
  stationId: string;
  amount: number;
  at: number;
  kind: 'deposit' | 'refund' | 'forfeit';
  reference: string;
}
export interface Transfer {
  id: string;
  marketId: string;
  source: string;
  target: string;
  items: string[];
  status: 'pending' | 'received' | 'cancelled';
  createdAt: number;
  completedAt?: number;
  revision: number;
}
export interface WashBatch {
  id: string;
  marketId: string;
  stationId: string;
  items: string[];
  startedAt: number;
  finishedAt?: number;
  status: 'washing' | 'complete';
  outcomes: Array<{ cupId: string; result: 'clean' | 'quarantine'; reason?: string }>;
  revision: number;
}
export interface Incident {
  id: string;
  marketId: string;
  cupId: string;
  stationId: string;
  reason: string;
  state: 'open' | 'resolved';
  reportedAt: number;
  resolvedAt?: number;
  outcome?: 'repair' | 'retire';
  revision: number;
}
export interface Closing {
  id: string;
  stationId: string;
  marketId: string;
  from: number;
  until: number;
  deposits: number;
  refunds: number;
  forfeits: number;
  counted: number;
  variance: number;
  payments: string[];
  signedAt: number;
}
export interface State {
  markets: Record<string,Market>;
  stations: Record<string,Station>;
  plans: Record<string,Plan>;
  cups: Record<string,Cup>;
  loans: Record<string,Loan>;
  payments: Record<string,Payment>;
  holds: Record<string,Hold>;
  transfers: Record<string,Transfer>;
  washes: Record<string,WashBatch>;
  incidents: Record<string,Incident>;
  closings: Record<string,Closing>;
  products: Record<string,Product>;
  lots: Record<string,Lot>;
  orders: Record<string,Order>;
  merchantBills: Record<string,MerchantBill>;
  marketRates: Record<string,number>;
  recalls: Record<string,Recall>;
  clock: number;
}
export function empty(): State {
  return {
    markets: {},
    stations: {},
    plans: {},
    cups: {},
    loans: {},
    payments: {},
    holds: {},
    transfers: {},
    washes: {},
    incidents: {},
    closings: {},
    products: {},
    lots: {},
    orders: {},
    merchantBills: {},
    marketRates: {},
    recalls: {},
    clock: 0
  };
}
export interface Command {
  id: string;
  actor: Actor;
  at: number;
  action: string;
  data: Record<string, unknown>;
}
export interface Result<T = unknown> {
  subject: string;
  value: T;
}
export function result<T>(subject: string, value: T): Result<T> {
  return { subject, value };
}
export interface Receipt {
  id: string;
  sequence: number;
  subject: string;
  action: string;
  actor: string;
  at: number;
  value: unknown;
}
