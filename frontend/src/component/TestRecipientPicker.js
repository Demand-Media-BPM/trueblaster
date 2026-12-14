import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Autocomplete, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Table, TableBody, TableCell, TableHead, TableRow, TextField } from '@mui/material';
import { Pencil, Trash2, Plus } from 'lucide-react';
import axios from 'axios';
import { API_URL, getErrorMessage } from '../utilities/api';

const url = API_URL + '/api/campaign/test-recipients';
const label = user => `${user.firstName} ${user.lastName} <${user.email}>`;
export default function TestRecipientPicker({ open, value, onChange, disabled = false }) {
  const [users, setUsers] = useState([]), [search, setSearch] = useState(''), [manager, setManager] = useState(false);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const current = useRef({ value, onChange }), mounted = useRef(true), revision = useRef(0);
  current.current = { value, onChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const load = useCallback(async () => {
    const request = ++revision.current; setLoading(true); setError('');
    try {
      const { data } = await axios.get(url);
      if (mounted.current && revision.current === request) {
        setUsers(data);
        current.current.onChange(current.current.value.map(user => data.find(saved => saved._id === user._id)).filter(Boolean));
      }
    } catch (err) { if (mounted.current && revision.current === request) setError(getErrorMessage(err)); }
    finally { if (mounted.current && revision.current === request) setLoading(false); }
  }, []);
  useEffect(() => { if (open) { setSearch(''); load(); } else { revision.current++; setManager(false); } }, [open, load]);
  const query = search.trim().toLowerCase();
  const missing = query && !loading && !error && !users.some(user => label(user).toLowerCase().includes(query));
  return <Box sx={{ my: 2 }}>
    {error && <Alert severity="error" action={<Button onClick={load}>Retry</Button>}>{error}</Alert>}
    <Autocomplete multiple options={users} value={value} inputValue={search} loading={loading} disabled={disabled || loading}
      getOptionLabel={label} isOptionEqualToValue={(a,b) => a._id === b._id}
      onChange={(_, selected) => { onChange(selected); setSearch(''); }} onInputChange={(_, text, reason) => { if (reason === 'input' || reason === 'clear') setSearch(text); }}
      noOptionsText="This email is not in your test list. Click Manage test list to add it."
      renderInput={params => <TextField {...params} label="Test recipients" error={!!missing} helperText={missing ? 'This email is not in your test list. Click Manage test list to add it.' : 'Select one or more saved test users. Each receives their own personalized copy.'} />} />
    <Button onClick={() => setManager(true)} disabled={disabled}>Manage test list</Button>
    <TestListManager open={manager} users={users} onClose={() => setManager(false)} onSaved={load} />
  </Box>;
}

function TestListManager({ open, users, onClose, onSaved }) {
  const [editor, setEditor] = useState(null), [removing, setRemoving] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { if (open) { setError(''); setEditor(null); setRemoving(null); } }, [open]);
  const remove = async () => {
    setBusy(true); setError('');
    try { await axios.delete(url + '/' + removing._id); await onSaved(); setRemoving(null); }
    catch (err) { setError(getErrorMessage(err)); }
    finally { setBusy(false); }
  };
  return <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="md" aria-labelledby="test-list-title">
    <DialogTitle id="test-list-title">Test list</DialogTitle>
    <DialogContent dividers>
      {error && <Alert severity="error">{error}</Alert>}
      <Box sx={{ display:'flex', gap:2, justifyContent:'space-between', alignItems:'center', flexWrap:'wrap', mb:2 }}>
        <span>{users.length} / 20 test users</span><Button variant="contained" startIcon={<Plus size={16} />} onClick={() => setEditor({ firstName:'', lastName:'', email:'' })} disabled={users.length >= 20 || busy}>Add test user</Button>
      </Box>
      <Box sx={{ overflowX:'auto' }}><Table size="small"><TableHead><TableRow><TableCell>First name</TableCell><TableCell>Last name</TableCell><TableCell>Email</TableCell><TableCell>Actions</TableCell></TableRow></TableHead>
        <TableBody>{users.map(user => <TableRow key={user._id}><TableCell>{user.firstName}</TableCell><TableCell>{user.lastName}</TableCell><TableCell>{user.email}</TableCell><TableCell>
          <IconButton aria-label={'Edit ' + user.email} onClick={() => setEditor(user)} disabled={busy}><Pencil size={16} /></IconButton>
          <IconButton aria-label={'Delete ' + user.email} onClick={() => setRemoving(user)} disabled={busy} color="error"><Trash2 size={16} /></IconButton>
        </TableCell></TableRow>)}</TableBody></Table></Box>
      {!users.length && <p>Your test list is empty. Add a test user to get started.</p>}
    </DialogContent><DialogActions><Button onClick={onClose} disabled={busy}>Close</Button></DialogActions>
    <TestUserEditor user={editor} onClose={() => setEditor(null)} onSaved={onSaved} />
    <Dialog open={!!removing} onClose={busy ? undefined : () => setRemoving(null)} aria-labelledby="delete-test-user-title"><DialogTitle id="delete-test-user-title">Remove test user?</DialogTitle><DialogContent>{removing?.email} will be removed from this test list. Marketing contacts are unaffected.</DialogContent><DialogActions><Button disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button><Button color="error" disabled={busy} onClick={remove}>Remove</Button></DialogActions></Dialog>
  </Dialog>;
}

function TestUserEditor({ user, onClose, onSaved }) {
  const [fields, setFields] = useState({ firstName:'', lastName:'', email:'' }), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const saving = useRef(false);
  useEffect(() => { if (user) { setFields({ firstName:user.firstName, lastName:user.lastName, email:user.email }); setError(''); } }, [user]);
  const save = async event => {
    event.preventDefault(); event.stopPropagation(); if (saving.current) return; saving.current = true; setBusy(true); setError('');
    try { if (user._id) await axios.put(url + '/' + user._id, fields); else await axios.post(url, fields); await onSaved(); onClose(); }
    catch (err) { setError(getErrorMessage(err)); }
    finally { saving.current = false; setBusy(false); }
  };
  return <Dialog open={!!user} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" aria-labelledby="test-user-editor-title"><form onSubmit={save}>
    <DialogTitle id="test-user-editor-title">{user?._id ? 'Edit test user' : 'Add test user'}</DialogTitle><DialogContent>
      {error && <Alert severity="error">{error}</Alert>}
      {['firstName','lastName','email'].map(key => <TextField key={key} fullWidth required margin="normal" disabled={busy} label={{ firstName:'First name', lastName:'Last name', email:'Email' }[key]} type={key === 'email' ? 'email' : 'text'} inputProps={{ maxLength:key === 'email' ? 254 : 100 }} value={fields[key]} onChange={event => setFields({ ...fields, [key]:event.target.value })} />)}
    </DialogContent><DialogActions><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="contained" type="submit" disabled={busy}>{busy ? 'Saving...' : 'Save test user'}</Button></DialogActions>
  </form></Dialog>;
}
