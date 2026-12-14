jest.mock("axios", () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
import { downloadContactImages } from "../utilities/contactImage";
jest.mock("../utilities/contactImage", () => ({ downloadContactImages: jest.fn() }));
import React from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import CampaignAnalytics from '../component/CampaignAnalytics';
beforeEach(() => { downloadContactImages.mockReset(); downloadContactImages.mockResolvedValue({pages:1,format:'PNG'}); });

test('metric actions filter real recipients and export remains available', () => {
  const onExport=jest.fn(); const onClose=jest.fn();
  render(<CampaignAnalytics summary={{emailId:'Welcome report',deliveredCount:1,uniqueOpens:1,totalSent:2}} rows={[
    {recipient:'opened@example.com',deliveryStatus:'delivered',totalOpen:2},
    {recipient:'pending@example.com',deliveryStatus:'accepted',totalOpen:0},
  ]} onExport={onExport} onClose={onClose} />);
  fireEvent.click(screen.getByRole('button',{name:'View Opens contacts'}));
  expect(screen.getByText('opened@example.com')).toBeInTheDocument();
  expect(screen.queryByText('pending@example.com')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search recipient email'),{target:{value:'missing'}});
  expect(screen.getByText('No recipients match this filter.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Export report'}));expect(onExport).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button',{name:'Campaigns'}));expect(onClose).toHaveBeenCalledTimes(1);
});

test('empty report displays zero rates without inventing timeline dates', () => {
  render(<CampaignAnalytics summary={{emailId:'Queued report',totalSent:0}} rows={[]} onClose={()=>{}} onExport={()=>{}} />);
  expect(screen.getAllByText('0.00%')).toHaveLength(4);
  expect(screen.getByText('Timeline dates are not available for this campaign.')).toBeInTheDocument();
  expect(screen.queryByRole('tab',{name:'Conversions'})).not.toBeInTheDocument();
});

test('contact table uses NA for absent fields and retains genuine zero counts and No', () => {
  render(<CampaignAnalytics summary={{emailId:'Contact report'}} rows={[
    {}, {recipient:'zero@example.com',unsubscribe:false,totalOpen:0,totalClick:0,sendAt:'invalid-date',city:'  ',device:'unknown'},
  ]} onClose={()=>{}} onExport={()=>{}} />);
  fireEvent.click(screen.getByRole('tab',{name:'Contact details'}));
  expect(screen.queryByRole('columnheader',{name:'Campaign'})).not.toBeInTheDocument();
  const rows=screen.getAllByRole('row');
  expect(within(rows[1]).getAllByRole('cell').map(cell=>cell.textContent)).toEqual(Array(17).fill('NA'));
  const cells=within(rows[2]).getAllByRole('cell');
  expect(cells[3]).toHaveTextContent('No');
  expect(cells[4]).toHaveTextContent('NA');
  expect(cells[6]).toHaveTextContent('0');
  expect(cells[7]).toHaveTextContent('0');
  expect(cells[11]).toHaveTextContent('NA');
  expect(cells[14]).toHaveTextContent('NA');
});

test('engagement selector and live connection indicator stay hidden', () => {
  const changed=jest.fn();
  const rendered=render(<CampaignAnalytics summary={{emailId:'Modes'}} rows={[]} onClose={()=>{}} onExport={()=>{}} view="all" onViewChange={changed} liveState="live"/>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Engagement view')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', {name:'Preview & test'})).not.toBeInTheDocument();
  rendered.rerender(<CampaignAnalytics summary={{emailId:'Modes'}} rows={[]} onClose={()=>{}} onExport={()=>{}} view="filtered" onViewChange={changed} liveState="reconnecting"/>);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('a pending view change does not label old recorded counts as filtered estimates', () => {
  render(<CampaignAnalytics summary={{emailId:'Pending',reportView:'all',uniqueOpens:9}} rows={[]} onClose={()=>{}} onExport={()=>{}} view="filtered" onViewChange={()=>{}} liveState="connecting"/>);
  expect(screen.getByText('Updating engagement view…')).toBeInTheDocument();
  expect(screen.queryByText('9')).not.toBeInTheDocument();
});

test('clicking an email opens readable recipient details and downloads a frozen image report', async () => {
  const row={recipient:'client@example.com',deliveryStatus:'delivered',totalOpen:0,totalClick:2,unsubscribe:false,city:'Pune',country:'IN',device:'desktop',browser:'Chrome',os:'Windows'};
  const props={summary:{emailId:'Client campaign'},rows:[row],onClose:()=>{},onExport:()=>{},view:'filtered'};
  const rendered=render(<CampaignAnalytics {...props}/>);
  fireEvent.click(screen.getByRole('tab',{name:'Contact details'}));
  fireEvent.click(screen.getByRole('button',{name:'View details for client@example.com'}));
  const dialog=await screen.findByRole('dialog',{name:'Recipient details'});
  expect(within(dialog).getByText('Pune')).toBeInTheDocument();
  expect(within(dialog).getByText('No')).toBeInTheDocument();
  rendered.rerender(<CampaignAnalytics {...props} rows={[{...row,totalOpen:99}]}/>);
  fireEvent.click(within(dialog).getByRole('button',{name:'Download as image'}));
  await waitFor(()=>expect(downloadContactImages).toHaveBeenCalledTimes(1));
  const captured=downloadContactImages.mock.calls[0][0];
  expect(captured.rows[0].totalOpen).toBe(0);expect(captured.view).toBe('filtered');expect(captured.kind).toBe('recipient');
  fireEvent.click(within(dialog).getByRole('button',{name:'Close'}));
});

test('table image export includes only matching recipients and the selected engagement view', async () => {
  render(<CampaignAnalytics summary={{emailId:'Filtered campaign'}} rows={[
    {recipient:'alice@example.com',totalOpen:1},{recipient:'bob@example.com',totalOpen:0},{recipient:'charlie@example.com',totalOpen:2},
  ]} onClose={()=>{}} onExport={()=>{}} view="filtered"/>);
  fireEvent.click(screen.getByRole('button',{name:'View Opens contacts'}));
  fireEvent.change(screen.getByLabelText('Search recipient email'),{target:{value:'charlie'}});
  fireEvent.click(screen.getByRole('button',{name:'Download as image'}));
  await waitFor(()=>expect(downloadContactImages).toHaveBeenCalledTimes(1));
  expect(downloadContactImages.mock.calls[0][0]).toMatchObject({view:'filtered',search:'charlie',filterLabel:'Opened',rows:[{recipient:'charlie@example.com',totalOpen:2}]});
});

test('image export supports cancellation and disables empty selections', async () => {
  downloadContactImages.mockImplementation((report,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{const error=new Error('Cancelled');error.name='AbortError';reject(error);}))); 
  render(<CampaignAnalytics summary={{emailId:'Cancel report'}} rows={[{recipient:'one@example.com'}]} onClose={()=>{}} onExport={()=>{}}/>);
  fireEvent.click(screen.getByRole('tab',{name:'Contact details'}));
  fireEvent.click(screen.getByRole('button',{name:'Download as image'}));
  fireEvent.click(await screen.findByRole('button',{name:'Cancel'}));
  expect(await screen.findByText('Image export cancelled.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search recipient email'),{target:{value:'no match'}});
  expect(screen.getByRole('button',{name:'Download as image'})).toBeDisabled();
});
