import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import axios from 'axios';
import TestRecipientPicker from '../component/TestRecipientPicker';
import { remainingTestUsers } from '../component/TestSendResults';
jest.mock('axios',()=>({__esModule:true,default:{get:jest.fn(),post:jest.fn(),put:jest.fn(),delete:jest.fn()}}));
const first={_id:'one',firstName:'Ada',lastName:'Reader',email:'ada@example.com'};
let saved;
function Fixture(){const[value,setValue]=useState([]);return <TestRecipientPicker open value={value} onChange={setValue}/>;}
beforeEach(()=>{saved=[first];axios.get.mockImplementation(()=>Promise.resolve({data:[...saved]}));axios.post.mockReset();axios.put.mockReset();axios.delete.mockReset();});
test('add, edit and delete refresh the picker immediately without a page refresh',async()=>{
  render(<Fixture/>);await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'Manage test list'}));
  const manager=screen.getByRole('dialog',{name:'Test list'});
  fireEvent.click(within(manager).getByRole('button',{name:'Add test user'}));
  let editor=screen.getByRole('dialog',{name:'Add test user'});
  fireEvent.change(within(editor).getByLabelText(/First name/),{target:{value:'Bob'}});
  fireEvent.change(within(editor).getByLabelText(/Last name/),{target:{value:'Tester'}});
  fireEvent.change(within(editor).getByLabelText(/Email/),{target:{value:'bob@example.com'}});
  axios.post.mockImplementation(async()=>{saved.push({_id:'two',firstName:'Bob',lastName:'Tester',email:'bob@example.com'});return {data:saved[1]};});
  fireEvent.click(within(editor).getByRole('button',{name:'Save test user'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Add test user'})).not.toBeInTheDocument());
  expect(within(manager).getByText('bob@example.com')).toBeInTheDocument();
  fireEvent.click(within(manager).getByRole('button',{name:'Edit bob@example.com'}));editor=screen.getByRole('dialog',{name:'Edit test user'});
  fireEvent.change(within(editor).getByLabelText(/First name/),{target:{value:'Robert'}});
  axios.put.mockImplementation(async()=>{saved[1]={...saved[1],firstName:'Robert'};return {data:saved[1]};});
  fireEvent.click(within(editor).getByRole('button',{name:'Save test user'}));
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Edit test user'})).not.toBeInTheDocument());
  await waitFor(()=>expect(within(manager).getByText('Robert')).toBeInTheDocument());
  fireEvent.click(await within(manager).findByRole('button',{name:'Delete bob@example.com'}));
  axios.delete.mockImplementation(async()=>{saved=[first];return {data:{success:true}};});
  fireEvent.click(within(screen.getByRole('dialog',{name:'Remove test user?'})).getByRole('button',{name:'Remove'}));
  await waitFor(()=>expect(within(manager).queryByText('bob@example.com')).not.toBeInTheDocument());
}, 15000);
test('server validation errors remain visible in the editor',async()=>{
  render(<Fixture/>);await waitFor(()=>expect(screen.getByLabelText('Test recipients')).toBeEnabled());
  fireEvent.click(screen.getByRole('button',{name:'Manage test list'}));fireEvent.click(screen.getByRole('button',{name:'Edit ada@example.com'}));
  axios.put.mockRejectedValue(new Error('This email is already in your test list'));
  fireEvent.click(screen.getByRole('button',{name:'Save test user'}));
  await screen.findByText('This email is already in your test list');expect(screen.getByRole('dialog',{name:'Edit test user'})).toBeInTheDocument();
});
test('accepted and uncertain sends are removed from retry selection while failures remain',()=>{
  const users=[first,{_id:'two'},{_id:'three'}];
  expect(remainingTestUsers(users,[{id:'one',status:'accepted'},{id:'two',status:'unknown'},{id:'three',status:'failed'}])).toEqual([{_id:'three'}]);
});
