import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import axios from 'axios';
import MailPreview from '../pages/MailPreview';
let mockEditorLoads = 0;
jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('../component/TemplateEditor', () => {
  mockEditorLoads++;
  return { __esModule: true, default: ({ template, onClose }) => <div role="dialog" aria-label="Loaded editor">{template.name}<button onClick={onClose}>Close editor</button></div> };
});
test('gallery downloads the editor only when editing is requested', async () => {
  axios.get.mockResolvedValue({ data: [{ _id: 'one', name: 'Welcome', html: '<p>Original</p>', css: '' }] });
  render(<MailPreview />); await screen.findByTitle('Preview: Welcome');
  expect(mockEditorLoads).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Edit template' }));
  expect(await screen.findByRole('dialog', { name: 'Loaded editor' })).toHaveTextContent('Welcome');
  expect(mockEditorLoads).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Close editor' }));
  expect(screen.queryByRole('dialog', { name: 'Loaded editor' })).not.toBeInTheDocument();
  expect(screen.getByTitle('Preview: Welcome')).toBeInTheDocument();
});
