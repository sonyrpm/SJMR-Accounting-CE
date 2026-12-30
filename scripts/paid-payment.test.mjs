import test from 'node:test';
import assert from 'node:assert/strict';
import {rememberPaidPayment,readPaidPayment,restorePaidPayment} from '../src/lib/paid-payment.ts';
import {bindCompany,resetBoundCompany} from '../src/lib/company-binding.ts';
const storage=()=>{const map=new Map();return {map,getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};};
const accounts=[{code:'C1',name:'Cash',isActive:true,accountKind:'cash'},{code:'B1',name:'Bank',isActive:true,accountKind:'bank'},{code:'OLD',name:'Inactive',isActive:false,accountKind:'cash'}];
test('first use proposes Cash without inventing a payment account or changing a document',()=>{
 assert.deepEqual(restorePaidPayment('invoice',accounts,'new-company',storage()),{method:'CASH',account:''});
});
test('remembers mode/account independently by stable company id and document kind',()=>{
 const store=storage();rememberPaidPayment('invoice',{method:'BANK_TRANSFER',account:'B1'},'one',store);rememberPaidPayment('bill',{method:'CASH',account:'C1'},'one',store);
 assert.deepEqual(restorePaidPayment('invoice',accounts,'one',store),{method:'BANK_TRANSFER',account:'B1'});
 assert.deepEqual(restorePaidPayment('bill',accounts,'one',store),{method:'CASH',account:'C1'});
 assert.deepEqual(restorePaidPayment('invoice',accounts,'two',store),{method:'CASH',account:''});
});
test('Credit, empty account, and unsupported modes never replace the last paid selection',()=>{
 const store=storage();rememberPaidPayment('bill',{method:'CASH',account:'C1'},'valid',store);
 for(const choice of [{method:'CREDIT',account:'B1'},{method:'CASH',account:''},{method:'CARD',account:'B1'},{method:'anything',account:'B1'}])rememberPaidPayment('bill',choice,'valid',store);
 assert.deepEqual(readPaidPayment('bill','valid',store),{method:'CASH',account:'C1'});
});
test('inactive, deleted and incompatible accounts are never silently restored',()=>{
 for(const [method,account] of [['CASH','OLD'],['CASH','B1'],['BANK_TRANSFER','C1'],['CASH','deleted']]){
  const store=storage();rememberPaidPayment('invoice',{method,account},method+account,store);
  assert.deepEqual(restorePaidPayment('invoice',accounts,method+account,store),{method,account:''});
 }
});
test('bound-company identity is used and unbound forms cannot share a global payment preference',()=>{
 const store=storage();bindCompany('bound-one');rememberPaidPayment('invoice',{method:'CARD',account:'B1'},undefined,store);
 assert.equal(readPaidPayment('invoice',undefined,store).method,'CARD');bindCompany('bound-two');assert.equal(readPaidPayment('invoice',undefined,store),null);
 resetBoundCompany();rememberPaidPayment('invoice',{method:'CASH',account:'C1'},undefined,store);assert.equal(readPaidPayment('invoice',undefined,store),null);
});
test('storage failure cannot fail a committed save and fallback stays company-scoped',()=>{
 const blocked={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};
 assert.doesNotThrow(()=>rememberPaidPayment('invoice',{method:'CASH',account:'C1'},'blocked',blocked));
 assert.equal(readPaidPayment('invoice','blocked',blocked).account,'C1');assert.equal(readPaidPayment('invoice','other-blocked',blocked),null);
});
test('malformed values and values for unsupported methods cannot force an account',()=>{
 const store=storage();store.setItem('sjmr-paid-payment:v1:malformed:bill',JSON.stringify({method:'CARD',account:'B1'}));
 assert.equal(readPaidPayment('bill','malformed',store),null);
});
