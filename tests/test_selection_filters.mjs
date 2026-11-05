import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultFilters, matchesSelection, quadrant} from '../frontend/src/selection.ts';

const product={today:121,hot_score:18.35,value_score:13.12,price:1.99,score_partial:false,growth_days:2,is_focus:1,research_status:'observing'};
test('new candidate uses minimum volume, hot score and a complete midnight baseline',()=>{
  assert.equal(matchesSelection(product,'new',defaultFilters),true);
  assert.equal(matchesSelection({...product,today:1},'new',defaultFilters),false);
  assert.equal(matchesSelection({...product,score_partial:true},'new',defaultFilters),false);
  assert.equal(matchesSelection({...product,today_suspect:true},'new',defaultFilters),false);
  assert.equal(matchesSelection({...product,hot_score:null},'new',defaultFilters),false);
});
test('numeric filters combine rather than replace each other',()=>{
  const filters={...defaultFilters,minSales:'100',maxHot:'20',minValue:'10',minPrice:'1',maxPrice:'2'};
  assert.equal(matchesSelection(product,'all',filters),true);
  assert.equal(matchesSelection({...product,price:3},'all',filters),false);
  assert.equal(matchesSelection({...product,value_score:null},'all',filters),false);
});
test('quadrants use configurable boundaries and unknown metrics remain unclassified',()=>{
  assert.equal(quadrant(product,defaultFilters),'priority');
  assert.equal(quadrant({...product,value_score:5},defaultFilters),'observe');
  assert.equal(quadrant({...product,hot_score:100},defaultFilters),'mature');
  assert.equal(quadrant({...product,hot_score:100,value_score:1},defaultFilters),'low');
  assert.equal(quadrant({...product,hot_score:null},defaultFilters),null);
  assert.equal(quadrant(product,{...defaultFilters,hotBoundary:'10'}),'mature');
});
test('focus, workflow stage and real consecutive increases filter independently',()=>{
  assert.equal(matchesSelection(product,'focus',defaultFilters),true);
  assert.equal(matchesSelection({...product,is_focus:0},'focus',defaultFilters),false);
  assert.equal(matchesSelection({...product,growth_days:1},'growing',defaultFilters),false);
  assert.equal(matchesSelection(product,'all',{...defaultFilters,stage:'testing'}),false);
  assert.equal(matchesSelection({...product,score_partial:true},'all',{...defaultFilters,completeOnly:true}),false);
});
