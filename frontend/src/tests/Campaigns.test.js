import { downloadBulkCampaignReports } from "../utilities/downloads";
import { subscribeCampaignAnalytics } from "../utilities/campaignLive";
jest.mock("../utilities/campaignLive", () => ({ subscribeCampaignAnalytics: jest.fn(() => () => {}) }));
import React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import Campaigns from "../pages/Campaigns";
import axios from "axios";
jest.mock("axios", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock("../utilities/downloads", () => ({ downloadCampaignCsv: jest.fn(), downloadBulkCampaignReports: jest.fn() }));
jest.mock("../component/TestMailDialog", () => () => null);
jest.mock("../component/TemplateDropdown", () => (props) => (
  <button onClick={() => props.onSelect({ html: "Hello {{firstName}}", css: "" })}>
    Choose template
  </button>
));
jest.mock("@mui/x-date-pickers/DateTimePicker", () => ({ DateTimePicker: () => null }));
jest.mock("@mui/x-date-pickers/LocalizationProvider", () => ({
  LocalizationProvider: (props) => props.children,
}));
jest.mock("@mui/x-date-pickers/AdapterDayjs", () => ({ AdapterDayjs: () => null }));
// Adapt existing action/report fixtures to the new paginated list contract.
function mockCampaignRequests(implementation) {
  axios.get.mockImplementation(async (url, options) => {
    if (!url.endsWith('/campaigns')) return implementation(url, options);
    const { data: ids } = await implementation(url.replace(/campaigns$/, 'campaign-ids'), options);
    const params = options.params;
    const names = ids.slice().reverse().filter(name => name.toLowerCase().includes(params.search.toLowerCase()));
    const offset = (params.page - 1) * params.pageSize + (params.offset || 0);
    const items = await Promise.all(names.slice(offset, offset + Math.min(10, params.pageSize - (params.offset || 0))).map(emailId => implementation(url.replace(/campaigns$/, 'campaign-analytics'), { params: { emailId } }).then(response => response.data)));
    return { data: { items, total: names.length, page: params.page, pageSize: params.pageSize, hasMore: false } };
  });
}
beforeEach(() => {
  subscribeCampaignAnalytics.mockImplementation(() => () => {});
  subscribeCampaignAnalytics.mockClear();
  axios.get.mockReset();
  downloadBulkCampaignReports.mockReset(); downloadBulkCampaignReports.mockResolvedValue();
  axios.post.mockReset();
  axios.delete.mockReset();
  mockCampaignRequests((url) =>
    Promise.resolve({
      data: url.endsWith("/me")
        ? { workspace: { mailConfigured: true } }
        : url.endsWith("/contact-lists")
          ? ["Customers"]
          : [],
    })
  );
  axios.post.mockResolvedValue({ data: { message: "Campaign queued", status: "queued" } });
});
async function fillCampaign() {
  render(<Campaigns />);
  fireEvent.click(screen.getByRole("button", { name: "Create campaign" }));
  fireEvent.change(screen.getByLabelText("Campaign name"), { target: { value: "Welcome" } });
  fireEvent.change(screen.getByLabelText("Subject"), { target: { value: "Hello" } });
  fireEvent.mouseDown(screen.getByRole("combobox"));
  fireEvent.click(await screen.findByRole("option", { name: "Customers" }));
  fireEvent.click(screen.getByText("Choose template"));
}
test("Send now submits null schedule time and reports backend queue acceptance", async () => {
  await fillCampaign();
  await waitFor(() => expect(screen.getByRole("button", { name: "Send now" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Send now" }));
  await waitFor(() => expect(axios.post).toHaveBeenCalled());
  expect(axios.post.mock.calls[0][1]).toMatchObject({
    emailId: "Welcome",
    listName: "Customers",
    scheduleTime: null,
  });
  expect(await screen.findByText("Campaign queued")).toBeInTheDocument();
});
test("Schedule submits a future ISO timestamp", async () => {
  await fillCampaign();
  await waitFor(() => expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
  await waitFor(() => expect(axios.post).toHaveBeenCalled());
  expect(new Date(axios.post.mock.calls[0][1].scheduleTime).getTime()).toBeGreaterThan(Date.now());
});

test("campaign reports show real delivery metrics, SMTP reasons, and the privacy limitation", async () => {
  const summary = { emailId: "Delivery test", status: "completed", subject: "Fixture subject", senderEmail: "sender@example.com", replyTo: "replies@example.com", listName: "Customers", html: "<p>Saved campaign HTML</p>", createdAt: "2026-11-24T10:00:00.000Z", completedAt: "2026-11-24T10:05:00.000Z", totalSent: 3, attemptedCount: 4,
    deliveredCount: 2, deferredCount: 1, droppedCount: 0, spamReportCount: 1,
    hardBounceCount: 1, softBounceCount: 0, uniqueOpens: 1, totalOpens: 2,
    uniqueClicks: 1, totalClicks: 1, openRate: 33.33, clickRate: 33.33, bounceRate: 33.33,
    unsubscribeCount: 1, unsubscribeRate: 33.33, deliveryRate: 66.67, totalRecipients: 4 };
  mockCampaignRequests(url => Promise.resolve({ data:
    url.endsWith("/me") ? { workspace: { mailConfigured: true } } :
    url.endsWith("/campaign-ids") ? ["Delivery test"] :
    url.endsWith("/campaign-analytics") ? summary :
    url.endsWith("/campaign-details") ? [{ recipient: "demo@example.com", deliveryStatus: "deferred", deliveryReason: "Try again later", smtpStatus: "421", bounceStatus: "NA", organization: "Fixture ISP", asn: "AS123", userAgent: "Fixture agent" }] :
    url.endsWith("/send-campaign-progress") ? { sent: 3, processed: 4, total: 4, status: "completed" } : [] }));
  render(<Campaigns />);
  fireEvent.click(await screen.findByRole("button", { name: "View details" }));
  expect(await screen.findByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("heading", { name: "Campaign performance" })).toBeInTheDocument();
  expect(screen.getByText("replies@example.com")).toBeInTheDocument();
  expect(screen.getByTitle("Campaign email preview")).toHaveAttribute("sandbox", "");
  expect(screen.getByRole("heading", { name: "Timeline" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Opens" }));
  expect(screen.getByText("Total opens")).toBeInTheDocument();
  expect(screen.queryByText("Privacy proxy opens")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Clicks" }));
  expect(screen.getByText("Total clicks")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Unsubscribes" }));
  expect(screen.getByText("Unsubscribe rate")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Deliverability" }));
  expect(screen.queryByText("Accepted by provider")).not.toBeInTheDocument();
  expect(screen.getByText("66.67%")).toBeInTheDocument();
  for (const label of ["Deferred (current)", "Dropped", "Spam reports", "Blocked", "Permanent message blocks", "Unclassified failures", "Ever deferred", "Ever soft bounced", "Privacy proxy opens"]) {
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  }
  expect(screen.queryByText(/Opens and button clicks are estimates/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Contact details" }));
  expect(screen.getByRole("columnheader", { name: "Last activity" })).toBeInTheDocument();
  expect(screen.getByText("Deferred")).toHaveAttribute("title", "Try again later · 421");
  expect(screen.getByText("Deferred")).toBeInTheDocument();
  expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(["Email","Delivery status","Bounced","Unsubscribed","Sent at","Last activity","Open count","Click count","Last opened","Last clicked","IP","City","Region","Country","Device","Browser","OS"]);
  expect(screen.queryByText('Fixture ISP')).not.toBeInTheDocument();
  expect(screen.queryByText('AS123')).not.toBeInTheDocument();
  expect(screen.queryByText('Fixture agent')).not.toBeInTheDocument();
  expect(screen.queryByText(/Location is approximate network information/)).not.toBeInTheDocument();
});

test('live snapshots update the existing report without visible connection controls', async () => {
  const name='Live fixture';const cleanup=jest.fn();
  subscribeCampaignAnalytics.mockImplementation(()=>cleanup);
  const summary={emailId:name,trackingSource:'first_party',reportView:'all',totalSent:2,uniqueOpens:0,totalOpens:0};
  mockCampaignRequests(url=>Promise.resolve({data:url.endsWith('/me')?{workspace:{mailConfigured:true}}:url.endsWith('/campaign-ids')?[name]:url.endsWith('/campaign-analytics')?summary:[]}));
  const rendered=render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('button',{name:'View details'}));
  await waitFor(()=>expect(subscribeCampaignAnalytics).toHaveBeenCalled());
  const handlers=subscribeCampaignAnalytics.mock.calls[0][1];
  await act(async()=>{handlers.onSnapshot({summary:{...summary,uniqueOpens:1,totalOpens:3},details:[]});});
  fireEvent.click(screen.getByRole('tab',{name:'Opens'}));
  expect(screen.getByText('Total opens').closest('.analytics-metric')).toHaveTextContent('3');
  await act(async()=>{handlers.onSnapshot({summary:{...summary,uniqueOpens:1,totalOpens:3},details:[]});});
  expect(screen.getByText('Total opens').closest('.analytics-metric')).toHaveTextContent('3');
  expect(screen.queryByLabelText('Engagement view')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(subscribeCampaignAnalytics.mock.calls.at(-1)[0]).toContain('view=all');
  rendered.unmount();
  expect(cleanup).toHaveBeenCalled();
});

function campaignActionFixture() {
  const campaign={emailId:'Original',status:'completed',totalSent:1};
  mockCampaignRequests(url=>Promise.resolve({data:url.endsWith('/me')?{workspace:{mailConfigured:true}}:url.endsWith('/campaign-ids')?(campaign.deleted?[]:['Original']):url.endsWith('/contact-lists')?['Customers']:url.endsWith('/duplicate-campaign')?{emailId:'Original_copy',subject:'Copied subject',html:'<p>Original body</p>',css:'p{color:purple}',listName:'Customers',redirectUrl:'https://example.com/offer'}:url.endsWith('/campaign-analytics')?campaign:{}}));
  return campaign;
}
test('duplicate opens a prefilled draft and only sends when explicitly submitted',async()=>{
  campaignActionFixture();render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('button',{name:'Actions for Original'}));
  fireEvent.click(screen.getByRole('menuitem',{name:'Duplicate'}));
  await screen.findByRole('dialog',{name:'Duplicate campaign'});
  expect(screen.getByLabelText('Campaign name')).toHaveValue('Original_copy');expect(screen.getByLabelText('Subject')).toHaveValue('Copied subject');
  expect(screen.getByLabelText('Redirect URL')).toHaveValue('https://example.com/offer');expect(axios.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Schedule'}));await waitFor(()=>expect(screen.getAllByText('Choose a future date and time to schedule this campaign.').length).toBeGreaterThan(0));expect(axios.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Send now'}));await waitFor(()=>expect(axios.post).toHaveBeenCalledTimes(1));
  expect(axios.post.mock.calls[0][1]).toMatchObject({emailId:'Original_copy',subject:'Copied subject',body:'<p>Original body</p>',style:'p{color:purple}',listName:'Customers',scheduleTime:null});
});
test('campaign deletion requires confirmation and removes the row only after success',async()=>{
  const fixture=campaignActionFixture();axios.delete.mockImplementation(async()=>{fixture.deleted=true;return {data:{success:true}};});render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('button',{name:'Actions for Original'}));fireEvent.click(screen.getByRole('menuitem',{name:'Delete campaign'}));
  await screen.findByRole('dialog',{name:'Permanently delete campaign?'});expect(axios.delete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Delete permanently'}));
  await screen.findByText('Campaign permanently deleted.');expect(screen.queryByRole('button',{name:'Actions for Original'})).not.toBeInTheDocument();
  expect(axios.delete.mock.calls[0][1]).toEqual({data:{emailId:'Original'}});
});
test('a failed campaign deletion keeps the row and shows the server explanation',async()=>{
  campaignActionFixture();axios.delete.mockRejectedValue(new Error('Campaign is sending'));render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('button',{name:'Actions for Original'}));fireEvent.click(screen.getByRole('menuitem',{name:'Delete campaign'}));
  fireEvent.click(screen.getByRole('button',{name:'Delete permanently'}));await screen.findByText('Campaign is sending');
  expect(document.body.textContent).toContain('Original');expect(screen.getByRole('dialog',{name:'Permanently delete campaign?'})).toBeInTheDocument();
});

function bulkFixture() {
  mockCampaignRequests((url,options)=>Promise.resolve({data:url.endsWith('/me')?{workspace:{mailConfigured:true}}:url.endsWith('/campaign-ids')?['Alpha','Beta','Gamma']:url.endsWith('/campaign-analytics')?{emailId:options.params.emailId,status:'completed'}:[]}));
}
test('bulk selection respects search and exports selected campaigns in screen order',async()=>{
  bulkFixture();render(<Campaigns/>);
  await screen.findByRole('checkbox',{name:'Select campaign Alpha'});
  expect(screen.getByRole('button',{name:'Export reports (0)'})).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Search campaigns'),{target:{value:'Alpha'}});
  await waitFor(() => expect(screen.queryByRole('checkbox',{name:'Select campaign Beta'})).not.toBeInTheDocument(), { timeout: 4000 });
  await screen.findByRole('checkbox',{name:'Select campaign Alpha'});
  fireEvent.click(screen.getByRole('checkbox',{name:'Select loaded campaigns'}));
  expect(screen.getByRole('button',{name:'Export reports (1)'})).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Search campaigns'),{target:{value:''}});
  expect(await screen.findByRole('checkbox',{name:'Select campaign Beta'})).not.toBeChecked();
  fireEvent.click(screen.getByRole('checkbox',{name:'Select campaign Beta'}));
  fireEvent.click(screen.getByRole('button',{name:'Export reports (2)'}));
  await screen.findByText('Excel report download started.');
  expect(downloadBulkCampaignReports).toHaveBeenCalledWith(['Beta','Alpha'],expect.objectContaining({signal:expect.anything()}));
  fireEvent.click(screen.getByRole('button',{name:'Clear selection'}));expect(screen.getByRole('button',{name:'Export reports (0)'})).toBeDisabled();
});
test('bulk export shows progress and blocks repeat requests while preparing the workbook',async()=>{
  bulkFixture();let finish;downloadBulkCampaignReports.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('checkbox',{name:'Select campaign Alpha'}));
  fireEvent.click(screen.getByRole('button',{name:'Export reports (1)'}));
  expect(screen.getByRole('button',{name:'Preparing Excel...'})).toBeDisabled();expect(screen.getByRole('checkbox',{name:'Select campaign Alpha'})).toBeDisabled();
  expect(downloadBulkCampaignReports).toHaveBeenCalledTimes(1);
  await act(async()=>finish());await screen.findByText('Excel report download started.');
});
test('bulk export errors retain selection instead of claiming an incomplete report succeeded',async()=>{
  bulkFixture();downloadBulkCampaignReports.mockRejectedValue(new Error('A selected campaign was deleted'));render(<Campaigns/>);
  fireEvent.click(await screen.findByRole('checkbox',{name:'Select campaign Alpha'}));fireEvent.click(screen.getByRole('button',{name:'Export reports (1)'}));
  await screen.findByText('A selected campaign was deleted');expect(screen.getByRole('checkbox',{name:'Select campaign Alpha'})).toBeChecked();expect(screen.queryByText('Excel report download started.')).not.toBeInTheDocument();
});


function performanceFixture(status = 'completed') {
  mockCampaignRequests(url => Promise.resolve({ data:
    url.endsWith('/me') ? { workspace: { mailConfigured: true } } :
    url.endsWith('/campaign-ids') ? ['Performance'] :
    url.endsWith('/campaign-analytics') ? { emailId: 'Performance', status, totalRecipients: 2, totalSent: 2 } :
    url.endsWith('/send-campaign-progress') ? { status, total: 2, processed: 2, sent: 2 } : [] }));
}
const requestCount = suffix => axios.get.mock.calls.filter(([url]) => url.endsWith(suffix)).length;
async function settlePolling() { await act(async () => { await Promise.resolve(); }); }
async function advancePolling(ms) { await act(async () => { jest.advanceTimersByTime(ms); }); }
function setVisibility(value) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  act(() => document.dispatchEvent(new Event('visibilitychange')));
}
test('completed campaigns retain final progress without recurring progress requests', async () => {
  jest.useFakeTimers();
  try {
    performanceFixture(); render(<Campaigns />); await settlePolling();
    expect(requestCount('/send-campaign-progress')).toBe(1);
    for (let step = 0; step < 6; step++) await advancePolling(5000);
    expect(requestCount('/campaigns')).toBe(7);
    expect(requestCount('/send-campaign-progress')).toBe(1);
  } finally { jest.useRealTimers(); }
});
test('running campaigns still refresh progress every two seconds', async () => {
  jest.useFakeTimers();
  try {
    performanceFixture('running'); render(<Campaigns />); await settlePolling();
    await advancePolling(2000); expect(requestCount('/send-campaign-progress')).toBe(2);
    await advancePolling(2000); expect(requestCount('/send-campaign-progress')).toBe(3);
  } finally { jest.useRealTimers(); }
});
test('hidden tabs pause requests and refresh immediately when visible', async () => {
  jest.useFakeTimers();
  try {
    performanceFixture('running'); render(<Campaigns />); await settlePolling();
    setVisibility('hidden'); await settlePolling(); const before = axios.get.mock.calls.length;
    await advancePolling(30000); expect(axios.get.mock.calls.length).toBe(before);
    const lists = requestCount('/campaigns'); setVisibility('visible'); await settlePolling();
    expect(requestCount('/campaigns')).toBe(lists + 1);
    expect(requestCount('/send-campaign-progress')).toBe(2);
  } finally { setVisibility('visible'); jest.useRealTimers(); }
});
test('analytics pauses the underlying list, keeps live updates, and reconnects on return', async () => {
  jest.useFakeTimers(); const stop = jest.fn(); subscribeCampaignAnalytics.mockImplementation(() => stop);
  try {
    performanceFixture(); render(<Campaigns />); await settlePolling();
    fireEvent.click(screen.getByRole('button', { name: 'View details' })); await settlePolling();
    expect(subscribeCampaignAnalytics).toHaveBeenCalledTimes(1);
    const lists = requestCount('/campaigns'); await advancePolling(10000);
    expect(requestCount('/campaigns')).toBe(lists);
    const callbacks = subscribeCampaignAnalytics.mock.calls[0][1];
    act(() => callbacks.onSnapshot({ summary: { emailId: 'Performance', uniqueOpens: 9, totalOpens: 12 }, details: [] }));
    expect(screen.getByText('9')).toBeInTheDocument();
    setVisibility('hidden'); await settlePolling(); expect(stop).toHaveBeenCalledTimes(1);
    const before = axios.get.mock.calls.length; await advancePolling(30000);
    expect(axios.get.mock.calls.length).toBe(before);
    setVisibility('visible'); await settlePolling(); expect(subscribeCampaignAnalytics).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Campaigns' })); await settlePolling();
    expect(requestCount('/campaigns')).toBe(lists + 1);
  } finally { setVisibility('visible'); jest.useRealTimers(); }
});
