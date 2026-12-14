import React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import axios from "axios";
import Campaigns from "../pages/Campaigns";
import { downloadBulkCampaignReports } from "../utilities/downloads";
jest.mock("axios", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock("../utilities/campaignLive", () => ({ subscribeCampaignAnalytics: jest.fn(() => () => {}) }));
jest.mock("../utilities/downloads", () => ({ downloadCampaignCsv: jest.fn(), downloadBulkCampaignReports: jest.fn() }));
jest.mock("../component/TestMailDialog", () => () => null);
jest.mock("../component/TemplateDropdown", () => () => null);
jest.mock("@mui/x-date-pickers/DateTimePicker", () => ({ DateTimePicker: () => null }));
jest.mock("@mui/x-date-pickers/LocalizationProvider", () => ({ LocalizationProvider: props => props.children }));
jest.mock("@mui/x-date-pickers/AdapterDayjs", () => ({ AdapterDayjs: () => null }));
let observer, records;
const listCalls = () => axios.get.mock.calls.filter(([url]) => url.endsWith('/campaigns'));
function pageResponse(params) {
  const names = records.filter(name => name.toLowerCase().includes(params.search.toLowerCase()));
  const page = Math.min(params.page, Math.max(1,Math.ceil(names.length/params.pageSize)));
  const start=(page-1)*params.pageSize+(params.offset||0), limit=Math.min(10,params.pageSize-(params.offset||0));
  const items=names.slice(start,start+limit).map(emailId => ({emailId,campaignId:emailId,status:'completed',totalSent:1,progress:{total:1,sent:1,processed:1,status:'completed'}}));
  return {items,total:names.length,page,pageSize:params.pageSize,anchor:'fixture-anchor',nextCursor:'fixture-cursor',hasMore:(params.offset||0)+items.length<Math.min(params.pageSize,names.length-(page-1)*params.pageSize)};
}
function api(url,options) {
  return Promise.resolve({data:url.endsWith('/campaigns')?pageResponse(options.params):url.endsWith('/me')?{workspace:{mailConfigured:true}}:[]});
}
beforeEach(() => {
  records=Array.from({length:43},(_,i)=>'Campaign '+String(43-i).padStart(2,'0'));
  axios.get.mockReset();axios.get.mockImplementation(api);downloadBulkCampaignReports.mockReset();downloadBulkCampaignReports.mockResolvedValue();
  window.IntersectionObserver=jest.fn(callback=>{observer=callback;return {observe:jest.fn(),disconnect:jest.fn()};});
});
afterEach(()=>{delete window.IntersectionObserver;});
async function chooseSize(size) {
  fireEvent.mouseDown(screen.getByRole('combobox',{name:'Campaigns per page'}));
  fireEvent.click(await screen.findByRole('option',{name:String(size)}));
  await waitFor(()=>expect(listCalls().at(-1)[1].params.pageSize).toBe(size));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});
}
test('initial loading never claims the workspace has no campaigns; one bounded request loads the first page',async()=>{
  let finish;axios.get.mockImplementation((url,options)=>url.endsWith('/campaigns')?new Promise(resolve=>{finish=()=>resolve({data:pageResponse(options.params)});}):api(url,options));
  render(<Campaigns/>);expect(screen.getByLabelText('Loading campaigns')).toBeInTheDocument();
  expect(screen.queryByText('Your next connection starts here')).not.toBeInTheDocument();
  await act(async()=>finish());await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});
  expect(screen.getByText('1 - 10 of 43 campaigns')).toBeInTheDocument();
  expect(screen.getAllByRole('checkbox')).toHaveLength(11);
  expect(listCalls()).toHaveLength(1);
  expect(axios.get.mock.calls.some(([url])=>/campaign-ids|campaign-analytics|send-campaign-progress/.test(url))).toBe(false);
});
test('Next and Previous fetch only their page and preserve selections for bulk reports',async()=>{
  render(<Campaigns/>);fireEvent.click(await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'}));
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  fireEvent.click(await screen.findByRole('checkbox',{name:'Select campaign Campaign 33'}));
  expect(screen.queryByRole('checkbox',{name:'Select campaign Campaign 43'})).not.toBeInTheDocument();
  expect(screen.getByText('11 - 20 of 43 campaigns')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Export reports (2)'}));await screen.findByText('Excel report download started.');
  expect(new Set(downloadBulkCampaignReports.mock.calls[0][0])).toEqual(new Set(['Campaign 43','Campaign 33']));
  fireEvent.click(screen.getByRole('button',{name:'Previous'}));
  expect(await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'})).toBeChecked();
});
test.each([15,20])('%i per page fetches ten first and the exact remainder on scroll',async size=>{
  render(<Campaigns/>);await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});await chooseSize(size);
  expect(screen.getAllByRole('checkbox')).toHaveLength(11);
  expect(screen.queryByRole('checkbox',{name:'Select campaign Campaign 33'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox',{name:'Select loaded campaigns'}));
  await act(async()=>observer([{isIntersecting:true}]));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign '+String(44-size).padStart(2,'0')});
  expect(screen.getAllByRole('checkbox')).toHaveLength(size+1);
  expect(listCalls().at(-1)[1].params).toMatchObject({page:1,pageSize:size,offset:10,anchor:'fixture-anchor',after:'fixture-cursor'});
  expect(screen.getByRole('checkbox',{name:'Select campaign Campaign 33'})).not.toBeChecked();
  expect(screen.getByRole('button',{name:'Export reports (10)'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign '+String(43-size).padStart(2,'0')});
  expect(listCalls().at(-1)[1].params).toMatchObject({page:2,pageSize:size,offset:0});
});
test('five per page loads five; search finds an older campaign and resets to page one',async()=>{
  render(<Campaigns/>);await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});await chooseSize(5);
  expect(screen.getAllByRole('checkbox')).toHaveLength(6);
  fireEvent.click(screen.getByRole('button',{name:'Next'}));await screen.findByRole('checkbox',{name:'Select campaign Campaign 38'});
  fireEvent.change(screen.getByLabelText('Search campaigns'),{target:{value:'Campaign 01'}});
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 01'});
  expect(listCalls().at(-1)[1].params).toMatchObject({page:1,pageSize:5,search:'Campaign 01'});
  expect(screen.getByRole('button',{name:'Next'})).toBeDisabled();
});
test('load failures show Retry rather than a false empty state',async()=>{
  axios.get.mockImplementation((url,options)=>url.endsWith('/campaigns')?Promise.reject(new Error('List unavailable')):api(url,options));
  render(<Campaigns/>);await screen.findByText('List unavailable');
  expect(screen.queryByText('Your next connection starts here')).not.toBeInTheDocument();
  axios.get.mockImplementation(api);fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});
});
test('failed scroll batch retains loaded rows and can retry',async()=>{
  render(<Campaigns/>);await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});await chooseSize(20);
  axios.get.mockImplementation((url,options)=>url.endsWith('/campaigns')&&options.params.offset===10?Promise.reject(new Error('Batch unavailable')):api(url,options));
  await act(async()=>observer([{isIntersecting:true}]));await screen.findByText('Batch unavailable');
  expect(screen.getByRole('checkbox',{name:'Select campaign Campaign 43'})).toBeInTheDocument();
  axios.get.mockImplementation(api);fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 24'});
});
test('a successful empty response alone shows the create-first-campaign message',async()=>{
  records=[];render(<Campaigns/>);expect(await screen.findByText('Your next connection starts here')).toBeInTheDocument();
});

test('a stale response from the previous page cannot replace the current page',async()=>{
  let finish;
  axios.get.mockImplementation((url,options)=>url.endsWith('/campaigns')&&options.params.page===1?new Promise(resolve=>{finish=()=>resolve({data:pageResponse(options.params)});}):api(url,options));
  render(<Campaigns/>);await act(async()=>finish());
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});
  // Refresh page one, leave it pending, then move to page two.
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
  fireEvent(document,new Event('visibilitychange'));
  Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
  fireEvent(document,new Event('visibilitychange'));
  fireEvent.click(screen.getByRole('button',{name:'Next'}));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 33'});
  await act(async()=>finish());
  expect(screen.getByRole('checkbox',{name:'Select campaign Campaign 33'})).toBeInTheDocument();
  expect(screen.queryByRole('checkbox',{name:'Select campaign Campaign 43'})).not.toBeInTheDocument();
});

test('themed pagination exposes the current page and supports direct page navigation',async()=>{
  render(<Campaigns/>);await screen.findByRole('checkbox',{name:'Select campaign Campaign 43'});
  expect(screen.getByRole('navigation',{name:'Campaign pagination'})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'page 1'})).toHaveAttribute('aria-current','page');
  fireEvent.click(screen.getByRole('button',{name:'Go to page 3'}));
  await screen.findByRole('checkbox',{name:'Select campaign Campaign 23'});
  expect(screen.getByText('21 - 30 of 43 campaigns')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'page 3'})).toHaveAttribute('aria-current','page');
});
