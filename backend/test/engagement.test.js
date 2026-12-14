const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classifyEngagement}=require('../src/controller/engagement.controller');
const browser='Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36';
const campaign={provider:'sendgrid',compliance:{},html:'<a data-tb-button="true" href="https://example.com/button">Button</a><a href="https://example.com/article">Article</a>'};
test('browser evidence is estimated; proxy IP alone does not prove automation',()=>{
  assert.equal(classifyEngagement({event:'open',useragent:browser},{networkProxy:true},campaign,{}).engagementStatus,'estimated');
  assert.equal(classifyEngagement({event:'open',useragent:browser,sg_machine_open:true},{},campaign,{}).engagementStatus,'automated');
  assert.equal(classifyEngagement({event:'open',useragent:'GoogleImageProxy'},{},campaign,{}).engagementStatus,'uncertain');
  assert.equal(classifyEngagement({event:'click',useragent:browser,url:'https://example.com/article'},{},campaign,{}).engagementStatus,'non_button');
});
test('button matching uses the actual campaign override and treats shared destinations as uncertain',()=>{
  const overridden={...campaign,redirectUrl:'https://example.com/new'};
  const event={event:'click',useragent:browser,url:'https://example.com/new#section'};
  assert.equal(classifyEngagement(event,{},overridden,{}).engagementStatus,'estimated');
  assert.equal(classifyEngagement({...event,url:'https://example.com/button'},{},overridden,{}).engagementStatus,'non_button');
  const ambiguous={...campaign,html:campaign.html+'<a href="https://example.com/button">Ordinary link</a>'};
  assert.equal(classifyEngagement({...event,url:'https://example.com/button'},{},ambiguous,{}).engagementReason,'shared_button_destination');
});
