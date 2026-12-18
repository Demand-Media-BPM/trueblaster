import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TestMailDialog from '../component/TestMailDialog';
import axios from 'axios';
jest.mock('axios', () => ({ __esModule:true, default:{ get:jest.fn(),post:jest.fn(),put:jest.fn(),delete:jest.fn() } }));
jest.mock('../component/TemplateDropdown', () => props => <button onClick={()=>props.onSelect({html:'Hello {{firstName}}',css:''})}>Choose template</button>);
const users=[{_id:'one',firstName:'Ada',lastName:'Reader',email:'ada@example.com'},{_id:'two',firstName:'Bob',lastName:'Reader',email:'bob@example.com'}];
beforeEach(()=>{
  axios.get.mockReset();axios.post.mockReset();
  axios.get.mockImplementation(url=>Promise.resolve({data:url.endsWith('/me')?{workspace:{senderEmail:'configured@example.com',mailConfigured:true,campaignConfigured:false}}:users}));
  axios.post.mockResolvedValue({data:{results:users.map(user=>({id:user._id,email:user.email,status:'accepted',message:'Accepted for sending'}))}});
});
async function select(name){await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());fireEvent.mouseDown(screen.getByRole('combobox'));fireEvent.click(await screen.findByRole('option',{name}));}
test('sends multiple saved test user IDs and leaves personalization and sender to the backend',async()=>{
  render(<TestMailDialog open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByLabelText('Sender email')).toHaveValue('configured@example.com'));
  await select(/Ada Reader/);await select(/Bob Reader/);
  fireEvent.change(screen.getByLabelText('Subject'),{target:{value:'Test subject'}});fireEvent.click(screen.getByText('Choose template'));
  fireEvent.click(screen.getByRole('button',{name:'Send test email'}));
  await screen.findByText('ada@example.com: Accepted for sending');
  expect(axios.post.mock.calls[0][1]).toEqual({testRecipientIds:['one','two'],subject:'Test subject',body:'Hello {{firstName}}',style:''});
  expect(screen.getByRole('button',{name:'Send test email'})).toBeDisabled();
});
test('sending is disabled when backend mail configuration is missing',async()=>{
  axios.get.mockImplementation(url=>Promise.resolve({data:url.endsWith('/me')?{workspace:{senderEmail:'',mailConfigured:false}}:users}));
  render(<TestMailDialog open onClose={()=>{}}/>);
  await screen.findByText('Email sending is not configured for this workspace.');
  expect(screen.getByRole('button',{name:'Send test email'})).toBeDisabled();expect(axios.post).not.toHaveBeenCalled();
});
test('reopening clears recipients and previous template selection',async()=>{
  const {rerender}=render(<TestMailDialog open onClose={()=>{}}/>);await select(/Ada Reader/);
  fireEvent.click(screen.getByText('Choose template'));fireEvent.change(screen.getByLabelText('Subject'),{target:{value:'Subject'}});
  rerender(<TestMailDialog open={false} onClose={()=>{}}/>);rerender(<TestMailDialog open onClose={()=>{}}/>);
  expect(screen.getByRole('button',{name:'Send test email'})).toBeDisabled();await select(/Ada Reader/);
  fireEvent.click(screen.getByRole('button',{name:'Send test email'}));
  await screen.findByText('Select saved test users, a subject, and an email template.');expect(axios.post).not.toHaveBeenCalled();
});
test('unknown emails cannot be selected and explain how to add a test user',async()=>{
  render(<TestMailDialog open onClose={()=>{}}/>);
  await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'missing@example.com'}});
  await waitFor(()=>expect(screen.getAllByText(/This email is not in your test list/).length).toBeGreaterThan(0));
  expect(screen.getByRole('button',{name:'Send test email'})).toBeDisabled();expect(axios.post).not.toHaveBeenCalled();
});
