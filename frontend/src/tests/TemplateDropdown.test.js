import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import axios from 'axios';
import TemplateDropdown from '../component/TemplateDropdown';
jest.mock('axios',()=>({__esModule:true,default:{get:jest.fn()}}));
const template={_id:'original',name:'Original template',html:'Original content',css:''};
test('selects the existing original template after options load without replacing copied content',async()=>{
  axios.get.mockResolvedValue({data:[template]});const onSelect=jest.fn();
  render(<TemplateDropdown value="original" onSelect={onSelect}/>);
  await waitFor(()=>expect(screen.getByLabelText('Email template')).toHaveValue('original'));
  expect(onSelect).not.toHaveBeenCalled();
});
test('deleted original templates show Select template and clear the missing reference',async()=>{
  axios.get.mockResolvedValue({data:[]});const onMissing=jest.fn();
  render(<TemplateDropdown value="deleted" onSelect={()=>{}} onMissing={onMissing}/>);
  await waitFor(()=>expect(onMissing).toHaveBeenCalled());
  expect(screen.getByLabelText('Email template')).toHaveValue('');
  expect(screen.getByRole('option',{name:'Select template'})).toBeInTheDocument();
});
test('choosing a replacement still supplies its content',async()=>{
  axios.get.mockResolvedValue({data:[template]});const onSelect=jest.fn();
  render(<TemplateDropdown onSelect={onSelect}/>);
  await waitFor(()=>expect(screen.getByLabelText('Email template')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Email template'),{target:{value:'original'}});
  expect(onSelect).toHaveBeenCalledWith(template);
});
