import React from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { Download } from 'lucide-react';
import { contactEmail, contactReportGroups, reportViewLabel } from '../utilities/contactReport';

export default function RecipientReportDialog({ report, onClose, onDownload, busy, progress, error, onCancel }) {
  const row = report?.rows[0];
  return <Dialog open={!!report} onClose={onClose} fullWidth maxWidth="md" aria-labelledby="recipient-report-title">
    <DialogTitle id="recipient-report-title">Recipient details</DialogTitle>
    {row && <DialogContent>
      <div className="recipient-report-summary"><span className="recipient-report-campaign">{report.campaignName}</span><h2>{contactEmail(row)}</h2><p>{reportViewLabel(report.view)} · Captured {new Date(report.capturedAt).toLocaleString()}</p></div>
      <div className="recipient-report-groups">{contactReportGroups(row).map(group => <section key={group.title} className="recipient-report-group"><h3>{group.title}</h3><dl>{group.fields.map(field => <div key={field.label}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl></section>)}</div>
      {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      {progress && <Alert severity="info" sx={{ mt: 2 }} action={<Button onClick={onCancel}>Cancel</Button>}>{progress}</Alert>}
    </DialogContent>}
    <DialogActions><Button onClick={onClose}>Close</Button><Button variant="contained" startIcon={<Download size={16} />} onClick={onDownload} disabled={busy || !report}>{busy ? 'Preparing image…' : 'Download as image'}</Button></DialogActions>
  </Dialog>;
}
