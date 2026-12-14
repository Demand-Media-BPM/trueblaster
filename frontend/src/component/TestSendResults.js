import React from 'react';
import { Alert, Box } from '@mui/material';

export function remainingTestUsers(users, results) {
  const attempted = new Set(results.filter(result => ['accepted','unknown'].includes(result.status)).map(result => result.id));
  return users.filter(user => !attempted.has(user._id));
}
export default function TestSendResults({ results }) {
  if (!results?.length) return null;
  return <Box sx={{ my:2 }} aria-label="Test send results">{results.map(result => <Alert key={result.id} sx={{ mb:1 }} severity={result.status === 'accepted' ? 'success' : 'warning'}>{result.email}: {result.message}</Alert>)}</Box>;
}
