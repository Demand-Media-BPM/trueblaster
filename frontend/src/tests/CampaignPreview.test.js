import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import axios from 'axios';
import CampaignPreviewDialog from '../component/CampaignPreviewDialog';
import CampaignAnalytics from '../component/CampaignAnalytics';
import { campaignPreviewDocument } from '../utilities/campaignPreviewDocument';
jest.mock('axios', () => ({ __esModule:true, default:{get:jest.fn(),post:jest.fn()} }));
beforeEach(() => {
  axios.get.mockReset();axios.post.mockReset();
  axios.get.mockImplementation(url=>Promise.resolve({data:url.endsWith('test-recipients')?[{_id:'test-one',firstName:'Client',lastName:'Tester',email:'client@example.com'}]:url.endsWith('preview-contacts')?[{_id:'contact-one',email:'ada@example.com'}]:{html:'<p>Hello Ada</p>',subject:'Campaign subject',senderEmail:'sender@example.com'}}));
  axios.post.mockResolvedValue({data:{results:[{id:'test-one',email:'client@example.com',status:'accepted',message:'Accepted for sending'}]}});
});
test('opens from the existing campaign header and displays a sandboxed responsive preview', async()=>{
  render(<CampaignAnalytics summary={{emailId:'Demo'}} rows={[]} onClose={()=>{}} onExport={()=>{}} />);
  expect(axios.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Open campaign preview'}));
  await waitFor(()=>expect(screen.getByTitle('Full campaign email preview')).toBeInTheDocument());
  const frame=screen.getByTitle('Full campaign email preview');
  expect(frame).toHaveAttribute('sandbox','');expect(frame.srcdoc).toContain('Hello Ada');
  fireEvent.click(screen.getByRole('button',{name:'Mobile preview'}));expect(frame).toHaveClass('is-mobile');
  expect(axios.post).not.toHaveBeenCalled();
});
test('selected contact renders server-side and an explicit send supplies only campaign identity and recipient',async()=>{
  render(<CampaignPreviewDialog open campaignName="Demo" onClose={()=>{}} />);
  await screen.findByTitle('Full campaign email preview');
  fireEvent.change(screen.getByLabelText('Search contact email'),{target:{value:'ada@'}});
  fireEvent.click(await screen.findByRole('option',{name:'ada@example.com'}));
  await waitFor(()=>expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/preview'),expect.objectContaining({params:{emailId:'Demo',contactId:'contact-one'}})));
  await waitFor(()=>expect(screen.getByTitle('Full campaign email preview')).toBeInTheDocument());
  await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());
  fireEvent.mouseDown(screen.getByLabelText('Test recipients'));
  fireEvent.click(await screen.findByRole('option',{name:/Client Tester/}));
  fireEvent.click(screen.getByRole('button',{name:'Send preview email'}));
  await screen.findByText('client@example.com: Accepted for sending');
  expect(axios.post).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[0][1]).toEqual({emailId:'Demo',testRecipientIds:['test-one']});
});
test('preview failures are visible and prevent sends',async()=>{
  axios.get.mockRejectedValue(new Error('Preview unavailable'));
  render(<CampaignPreviewDialog open campaignName="Demo" onClose={()=>{}} />);
  await waitFor(()=>expect(screen.getAllByText('Preview unavailable').length).toBeGreaterThan(0));
  expect(screen.getByRole('button',{name:'Send preview email'})).toBeDisabled();
});
test('on-screen documents remove known engagement pixels and active embedded content',()=>{
  const html=campaignPreviewDocument('<img width="1" height="1" src="https://example.com/pixel"><img src="https://api.example.com/api/campaign/track-pixel?token=old"><script>alert(1)</script><iframe src="https://example.com"></iframe><img src="https://example.com/logo.png" width="200">');
  expect(html).not.toContain('track-pixel');expect(html).not.toContain('alert(1)');expect(html).not.toContain('<iframe');
  expect(html).toContain('logo.png');expect(html).toContain("script-src 'none'");
});

test('saving a test user inside preview never submits the surrounding send form',async()=>{
  render(<CampaignPreviewDialog open campaignName="Demo" onClose={()=>{}} />);
  await screen.findByTitle('Full campaign email preview');
  await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());
  fireEvent.mouseDown(screen.getByLabelText('Test recipients'));
  fireEvent.click(await screen.findByRole('option',{name:/Client Tester/}));
  fireEvent.click(screen.getByRole('button',{name:'Manage test list'}));
  fireEvent.click(screen.getByRole('button',{name:'Add test user'}));
  fireEvent.change(screen.getByLabelText(/First name/),{target:{value:'New'}});
  fireEvent.change(screen.getByLabelText(/Last name/),{target:{value:'Tester'}});
  fireEvent.change(within(screen.getByRole('dialog',{name:'Add test user'})).getByLabelText(/Email/),{target:{value:'new@example.com'}});
  fireEvent.click(screen.getByRole('button',{name:'Save test user'}));
  await waitFor(()=>expect(axios.post).toHaveBeenCalledTimes(1));
  expect(axios.post.mock.calls[0][0]).toContain('/test-recipients');
}, 15000);

test('contact preview fetches typed email searches from the server',async()=>{
  render(<CampaignPreviewDialog open campaignName="Demo" onClose={()=>{}} />);
  await screen.findByTitle('Full campaign email preview');
  fireEvent.change(screen.getByLabelText('Search contact email'),{target:{value:'ada@'}});
  await waitFor(()=>expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/preview-contacts'),expect.objectContaining({params:{search:'ada@'}})));
});

test('an empty contact dropdown does not fetch or list contacts',async()=>{
  render(<CampaignPreviewDialog open campaignName="Demo" onClose={()=>{}} />);
  await screen.findByTitle('Full campaign email preview');
  fireEvent.mouseDown(screen.getByLabelText('Search contact email'));
  expect(screen.getByText('Start typing an email to search your contact lists')).toBeInTheDocument();
  expect(axios.get.mock.calls.some(([url])=>url.endsWith('/preview-contacts'))).toBe(false);
  expect(screen.queryByRole('option',{name:'ada@example.com'})).not.toBeInTheDocument();
});
