import TestRecipientPicker from "./TestRecipientPicker";
import TestSendResults, { remainingTestUsers } from "./TestSendResults";
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Autocomplete, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { Monitor, Smartphone, Send, X } from 'lucide-react';
import axios from 'axios';
import { API_URL, getErrorMessage } from '../utilities/api';
import { campaignPreviewDocument } from '../utilities/campaignPreviewDocument';
import '../styling/CampaignPreview.css';

export default function CampaignPreviewDialog({ open, campaignName, onClose }) {
  const [contact, setContact] = useState(null), [search, setSearch] = useState(''), [contacts, setContacts] = useState([]);
  const [searchingContacts, setSearchingContacts] = useState(false);
  const [preview, setPreview] = useState(null), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [recipients, setRecipients] = useState([]), [sending, setSending] = useState(false), [results, setResults] = useState([]);
  const [device, setDevice] = useState('desktop');
  const mounted = useRef(true), sendBusy = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!open) return;
    setContact(null); setSearch(''); setRecipients([]); setResults([]); setError(''); setDevice('desktop');
  }, [open, campaignName]);

  // Cancel stale contact searches and renders when the selection or dialog changes.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    if (!search.trim()) { setContacts([]); setSearchingContacts(false); return; }
    setSearchingContacts(true); setContacts([]);
    const timer = setTimeout(() => {
      axios.get(API_URL + '/api/campaign/preview-contacts', { params: { search }, signal: controller.signal })
        .then(({ data }) => { if (!controller.signal.aborted) setContacts(data); })
        .catch(err => { if (!controller.signal.aborted) setError(getErrorMessage(err)); })
        .finally(() => { if (!controller.signal.aborted) setSearchingContacts(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, search]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController(); setLoading(true); setPreview(null); setError(''); setResults([]);
    axios.get(API_URL + '/api/campaign/preview', { params: { emailId: campaignName, ...(contact ? { contactId: contact._id } : {}) }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setPreview(data); })
      .catch(err => { if (!controller.signal.aborted) setError(getErrorMessage(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, campaignName, contact]);

  const sendPreview = async event => {
    event.preventDefault();
    if (sendBusy.current || !preview || loading || !recipients.length) return;
    sendBusy.current = true; setSending(true); setError(''); setResults([]);
    try {
      const { data } = await axios.post(API_URL + '/api/campaign/send-test-mail', { emailId: campaignName, testRecipientIds: recipients.map(user => user._id) });
      if (mounted.current) { setResults(data.results); setRecipients(remainingTestUsers(recipients, data.results)); }
    } catch (err) { if (mounted.current) setError(err.response ? getErrorMessage(err) : "Test send status could not be confirmed. Check recipient inboxes before retrying."); }
    finally { sendBusy.current = false; if (mounted.current) setSending(false); }
  };
  return <Dialog open={open} onClose={sending ? undefined : onClose} fullWidth maxWidth="lg" aria-labelledby="campaign-preview-title">
    <DialogTitle id="campaign-preview-title" className="campaign-preview-title">Preview &amp; test<Button aria-label="Close preview" onClick={onClose} disabled={sending}><X size={19} /></Button></DialogTitle>
    <DialogContent dividers>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      <TestSendResults results={results} />
      <div className="campaign-preview-layout">
        <section className="campaign-preview-main" aria-label="Email preview">
          <div className="campaign-preview-envelope"><strong>{campaignName}</strong><p><span>From</span> {preview ? `${preview.senderName || ''} <${preview.senderEmail}>` : 'Loading...'}</p><p><span>Subject</span> {preview?.subject || 'NA'}</p>{preview?.replyTo && <p><span>Reply to</span> {preview.replyTo}</p>}</div>
          <ToggleButtonGroup value={device} exclusive onChange={(_, value) => value && setDevice(value)} size="small" aria-label="Preview size">
            <ToggleButton value="desktop" aria-label="Desktop preview"><Monitor size={16} />Desktop</ToggleButton>
            <ToggleButton value="mobile" aria-label="Mobile preview"><Smartphone size={16} />Mobile</ToggleButton>
          </ToggleButtonGroup>
          <div className="campaign-preview-stage">{loading ? <p role="status">Loading preview...</p> : preview && <iframe title="Full campaign email preview" sandbox="" referrerPolicy="no-referrer" className={'campaign-preview-frame is-' + device} srcDoc={campaignPreviewDocument(preview.html)} />}</div>
        </section>
        <aside className="campaign-preview-options">
          <h3>Preview as a contact</h3>
          <Autocomplete loading={searchingContacts} noOptionsText={search.trim() ? "No matching contacts in your contact lists" : "Start typing an email to search your contact lists"} options={contacts} value={contact} inputValue={search} disabled={sending} filterOptions={options => options} getOptionLabel={option => option.email} isOptionEqualToValue={(a,b) => a._id === b._id} onChange={(_, value) => { setContact(value); setSearch(value?.email || ""); }} onInputChange={(_, value, reason) => { if (reason === "input" || reason === "clear") setSearch(value); }} renderInput={params => <TextField {...params} label="Search contact email" size="small" />} />
          <p className="campaign-preview-help">Search emails across all your workspace contact lists to preview personalization. This does not change the campaign or contact.</p>
          <form onSubmit={sendPreview}><h3>Send preview email</h3><TestRecipientPicker open={open} value={recipients} onChange={setRecipients} disabled={sending} />
            <p className="campaign-preview-help">Each selected test user receives a copy personalized with their own name. Campaign statistics are unaffected. Tracking and unsubscribe actions are disabled in this copy.</p>
            <Button type="submit" variant="contained" startIcon={<Send size={16} />} disabled={sending || loading || !preview || !recipients.length}>{sending ? 'Sending...' : 'Send preview email'}</Button>
          </form>
        </aside>
      </div>
    </DialogContent><DialogActions><Button onClick={onClose} disabled={sending}>Close</Button></DialogActions>
  </Dialog>;
}
