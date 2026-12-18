import CampaignPreviewDialog from './CampaignPreviewDialog';
import RecipientReportDialog from './RecipientReportDialog';
import { contactValue, contactDate, contactEmail, lastContactActivity, createContactReport } from '../utilities/contactReport';
import { downloadContactImages } from '../utilities/contactImage';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, FormControl, InputLabel, MenuItem, Select, Tab, Tabs, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip } from '@mui/material';
import { ArrowLeft, Download, Users, CalendarDays, Send, FileText } from 'lucide-react';
import { formatDate, statusLabel } from '../utilities/api';
import { campaignPreviewDocument } from '../utilities/campaignPreviewDocument';
import '../styling/CampaignAnalytics.css';

const tabs = ['Overview', 'Deliverability', 'Opens', 'Clicks', 'Unsubscribes', 'Contact details'];
const percentage = value => (Number(value) || 0).toFixed(2) + '%';
const count = value => Number(value) || 0;
const availableDate = value => value ? formatDate(value) : 'Not available';

function Metric({ label, value, rateLabel, rate, onView, recorded }) {
  return <div className="analytics-metric">
    <Tooltip title={["Opens", "Clicks", "Open rate", "Click rate", "Total opens", "Total clicks"].includes(label) ? (recorded ? "Observed tracking requests, including automated or uncertain activity. Not a count of guaranteed human actions." : "Estimated engagement: identifiable automated activity and uncertain events are excluded.") : ""}><span className="analytics-metric-label">{label}</span></Tooltip>
    <div className="analytics-metric-value">{value ?? 0}{onView && <Button size="small" startIcon={<Users size={15} />} onClick={onView} aria-label={'View ' + label + ' contacts'}>View</Button>}</div>
    {rateLabel && <div className="analytics-metric-rate"><span>{rateLabel}</span><strong>{rate}</strong></div>}
  </div>;
}

export default function CampaignAnalytics({ summary: c, rows, onClose, onExport, error, view = "all" }) {
  const reportReady = !c.reportView || c.reportView === view;
  const [tab, setTab] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [recipientReport, setRecipientReport] = useState(null);
  const [imageProgress, setImageProgress] = useState(null);
  const [imageError, setImageError] = useState('');
  const [imageNotice, setImageNotice] = useState('');
  const exportController = useRef(null), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; exportController.current?.abort(); }; }, []);
  const exportImages = async report => {
    if (exportController.current) return;
    const controller = new AbortController(); exportController.current = controller;
    setImageError(''); setImageNotice(''); setImageProgress('Preparing report…');
    try {
      const result = await downloadContactImages(report, { signal: controller.signal, onProgress: progress => {
        if (mounted.current) setImageProgress(progress.phase === 'zip' ? 'Packaging PNG pages…' : 'Preparing image ' + progress.page + ' of ' + progress.pages + '…');
      } });
      if (mounted.current) setImageNotice(result.format === 'ZIP' ? result.pages + ' PNG pages packaged into one ZIP. Download started.' : 'PNG download started.');
    } catch (error) {
      if (mounted.current) { if (error.name === 'AbortError') setImageNotice('Image export cancelled.'); else setImageError(error.message || 'Unable to export the report image.'); }
    } finally { exportController.current = null; if (mounted.current) setImageProgress(null); }
  };
  const filterLabels = { all:'All recipients', delivered:'Delivered', opens:'Opened', clicks:'Clicked', unsubscribed:'Unsubscribed', soft:'Soft bounce', hard:'Hard bounce' };
  const openRecipient = row => { setImageError(''); setRecipientReport(createContactReport({campaign:c,rows:[row],view,kind:'recipient'})); };
  const preview = useMemo(() => c.html ? campaignPreviewDocument('<style>' + (c.css || '') + '</style>' + c.html) : '', [c.html, c.css]);
  const showContacts = value => { setFilter(value); setSearch(''); setTab(5); };
  const filters = {
    all: () => true,
    delivered: row => (row.deliveryStatus || row.status) === 'delivered',
    opens: row => count(row.totalOpen) > 0,
    clicks: row => count(row.totalClick) > 0,
    unsubscribed: row => row.unsubscribe,
    soft: row => row.bounceStatus === 'soft',
    hard: row => row.bounceStatus === 'hard',
  };
  const filteredRows = rows.filter(row => filters[filter](row) && String(row.recipientId || row.recipient || '').toLowerCase().includes(search.toLowerCase()));
  const delivered = { label: 'Delivered', value: count(c.deliveredCount), rateLabel: 'Delivery rate', rate: percentage(c.deliveryRate), filter: 'delivered' };
  const opens = { label: 'Opens', value: count(c.uniqueOpens), rateLabel: 'Open rate', rate: percentage(c.openRate), filter: 'opens' };
  const clicks = { label: 'Clicks', value: count(c.uniqueClicks), rateLabel: 'Click rate', rate: percentage(c.clickRate), filter: 'clicks' };
  const unsubscribed = { label: 'Unsubscribed', value: count(c.unsubscribeCount), rateLabel: 'Unsubscribe rate', rate: percentage(c.unsubscribeRate), filter: 'unsubscribed' };
  const metricGroups = [
    [delivered, opens, clicks, unsubscribed],
    [{label:'Sent to',value:count(c.totalSent)}, {...delivered,rateLabel:null},
      {label:'Delivery rate',value:percentage(c.deliveryRate)},
      {label:'Soft bounce',value:count(c.softBounceCount),filter:'soft'}, {label:'Hard bounce',value:count(c.hardBounceCount),filter:'hard'}],
    [{...opens,rateLabel:null}, {label:'Open rate',value:percentage(c.openRate)}, {label:'Total opens',value:count(c.totalOpens)}],
    [{label:'Click rate',value:percentage(c.clickRate)}, {label:'Total clicks',value:count(c.totalClicks)}, {...clicks,rateLabel:null}],
    [{...unsubscribed,rateLabel:null}, {label:'Unsubscribe rate',value:percentage(c.unsubscribeRate)}],
  ];
  const headings = ['Campaign performance', 'Deliverability details', 'Opens details', 'Clicks details', 'Unsubscribes details', 'Contact details'];
  const timeline = [
    c.completedAt && {title:c.status === 'completed' ? 'Sending completed' : 'Sending finished with issues',date:c.completedAt,text:'Campaign submissions finished. Recipient delivery outcomes appear in the report.',icon:Send},
    c.scheduleTime && {title:'Scheduled',date:c.scheduleTime,text:'Scheduled sending time for this campaign.',icon:CalendarDays},
    (c.createdAt || c.lastActivity) && {title:'Campaign created',date:c.createdAt || c.lastActivity,text:'Campaign content and audience were saved.',icon:FileText},
  ].filter(Boolean).sort((a,b) => new Date(b.date)-new Date(a.date));

  return <section className="campaign-analytics" aria-label="Campaign analytics">
    {error && <Alert severity="error">{error}</Alert>}
    {imageError && !recipientReport && <Alert severity="error">{imageError}</Alert>}
    {imageNotice && <Alert severity="success">{imageNotice}</Alert>}
    {imageProgress && !recipientReport && <Alert severity="info" action={<Button onClick={() => exportController.current?.abort()}>Cancel</Button>}>{imageProgress}</Alert>}
    <header className="analytics-header">
      <Button className="analytics-back" startIcon={<ArrowLeft size={17} />} onClick={onClose}>Campaigns</Button>
      <div className="analytics-hero">
        <button type="button" className="analytics-thumbnail" aria-label="Open campaign preview" onClick={() => setPreviewOpen(true)}>{preview ? <iframe title="Campaign email preview" srcDoc={preview} sandbox="" referrerPolicy="no-referrer" tabIndex={-1} /> : <div className="analytics-preview-empty"><FileText size={30} /><span>Email preview unavailable</span></div>}</button>
        <div className="analytics-heading">
        <div className="analytics-title-row"><h1>{c.emailId}</h1><Button variant="text" startIcon={<Download size={18} />} onClick={onExport}>Export report</Button></div>
          <div className="analytics-meta"><span>{c.campaignId ? '#' + c.campaignId : 'Campaign report'}</span><span>Created {availableDate(c.createdAt || c.lastActivity)}</span><Chip size="small" label={statusLabel(c.status)} /></div>
          <dl className="analytics-envelope"><div><dt>Subject</dt><dd>{c.subject || 'Not available'}</dd></div><div><dt>From</dt><dd>{[c.senderName,c.senderEmail].filter(Boolean).join(' · ') || 'Not available'}</dd></div><div><dt>Reply to</dt><dd>{c.replyTo || 'Not available'}</dd></div></dl>
        </div>
      </div>
      <Tabs value={tab} onChange={(_,value)=>setTab(value)} variant="scrollable" scrollButtons="auto" aria-label="Campaign analytics tabs">
        {tabs.map((label,index)=><Tab key={label} label={label} id={'analytics-tab-'+index} aria-controls={'analytics-panel-'+index} />)}
      </Tabs>
    </header>
    <div className="analytics-body" role="tabpanel" id={'analytics-panel-'+tab} aria-labelledby={'analytics-tab-'+tab}>
      <div className="analytics-section-title"><h2>{headings[tab]}</h2>{[0,2,3].includes(tab) && <span className="analytics-tracking-note">{view === "all" ? "Recorded activity" : "Estimated engagement"}</span>}</div>
      {!reportReady && <Alert severity="info">Updating engagement view…</Alert>}
      {tab < 5 && reportReady && <div className="analytics-metric-strip">{metricGroups[tab].map(metric=><Metric key={metric.label} {...metric} recorded={view === "all"} onView={metric.filter ? ()=>showContacts(metric.filter) : undefined} />)}</div>}
      {tab === 0 && <>
        <h2 className="analytics-section-heading">Campaign audience</h2>
        <div className="analytics-audience"><div><h3>Included list</h3><span>{c.listName || 'List not available'}</span></div><span>{count(c.totalRecipients)} contacts</span><Button startIcon={<Users size={17} />} onClick={()=>showContacts('all')}>View audience</Button></div>
        <h2 className="analytics-section-heading">Timeline</h2>
        <ol className="analytics-timeline">{timeline.map(item=><li key={item.title}><span className="analytics-timeline-icon"><item.icon size={18} /></span><div><h3>{item.title}</h3><p>{item.text}</p><time dateTime={item.date}>{availableDate(item.date)}</time></div></li>)}</ol>
        {!timeline.length && <p className="analytics-muted">Timeline dates are not available for this campaign.</p>}
      </>}
      {tab === 5 && reportReady && <>
        <div className="analytics-contact-tools"><TextField size="small" label="Search recipient email" value={search} onChange={event=>setSearch(event.target.value)} /><FormControl size="small"><InputLabel id="analytics-filter-label">Recipients</InputLabel><Select labelId="analytics-filter-label" label="Recipients" value={filter} onChange={event=>setFilter(event.target.value)}>{Object.entries(filterLabels).map(([value,label])=><MenuItem key={value} value={value}>{label}</MenuItem>)}</Select></FormControl><span className="analytics-muted">{filteredRows.length} recipients</span><Button variant="outlined" startIcon={<Download size={16} />} disabled={!filteredRows.length || !!imageProgress} onClick={() => exportImages(createContactReport({campaign:c,rows:filteredRows,view,filterLabel:filterLabels[filter],search}))}>Download as image</Button></div>
        <Box className="analytics-table-scroll">
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>Email</TableCell>
                  <TableCell>Delivery status</TableCell>
                  <TableCell>Bounced</TableCell>
                  <TableCell>Unsubscribed</TableCell>
                  <TableCell>Sent at</TableCell>
                  <TableCell>Last activity</TableCell>
                  <TableCell>Open count</TableCell>
                  <TableCell>Click count</TableCell>
                  <TableCell>Last opened</TableCell>
                  <TableCell>Last clicked</TableCell>
                  <TableCell>IP</TableCell>
                  <TableCell>City</TableCell>
                  <TableCell>Region</TableCell>
                  <TableCell>Country</TableCell>
                  <TableCell>Device</TableCell>
                  <TableCell>Browser</TableCell>
                  <TableCell>OS</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredRows.map((row, i) => (
                  <TableRow key={row.recipientId || row.recipient || i}>
                    <TableCell><button className="recipient-email-button" type="button" disabled={contactEmail(row) === 'NA'} onClick={() => openRecipient(row)} aria-label={'View details for ' + contactEmail(row)}>{contactEmail(row)}</button></TableCell>
                    <TableCell title={[row.deliveryReason, row.smtpStatus, row.error].filter(Boolean).join(' · ')}>{contactValue(row.deliveryStatus || row.status) === 'NA' ? 'NA' : statusLabel(row.deliveryStatus || row.status)}</TableCell>
                    <TableCell sx={{ color: row.bounceStatus === 'hard' ? 'error.main' : row.bounceStatus === 'soft' ? 'warning.main' : 'text.secondary', fontWeight: 600 }}>
                      {contactValue(row.bounceStatus) === 'NA' ? 'NA' : row.bounceStatus.charAt(0).toUpperCase() + row.bounceStatus.slice(1)}
                    </TableCell>
                    <TableCell sx={{ color: row.unsubscribe ? 'error.main' : 'text.secondary' }}>{row.unsubscribe === true ? 'Yes' : row.unsubscribe === false ? 'No' : 'NA'}</TableCell>
                    <TableCell>{contactDate(row.sendAt)}</TableCell>
                    <TableCell>{lastContactActivity(row)}</TableCell>
                    <TableCell>{contactValue(row.totalOpen)}</TableCell>
                    <TableCell>{contactValue(row.totalClick)}</TableCell>
                    <TableCell>{contactDate(row.lastOpen)}</TableCell>
                    <TableCell>{contactDate(row.lastClick)}</TableCell>
                    <TableCell>{contactValue(row.ip)}</TableCell>
                    <TableCell>{contactValue(row.city)}</TableCell>
                    <TableCell>{contactValue(row.region)}</TableCell>
                    <TableCell>{contactValue(row.country)}</TableCell>
                    <TableCell>{contactValue(row.device)}</TableCell>
                    <TableCell>{contactValue(row.browser)}</TableCell>
                    <TableCell>{contactValue(row.os)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        {!filteredRows.length && <p className="analytics-empty">No recipients match this filter.</p>}
      </>}

    </div>
    <CampaignPreviewDialog open={previewOpen} campaignName={c.emailId} onClose={() => setPreviewOpen(false)} />
    <RecipientReportDialog report={recipientReport} onClose={() => { exportController.current?.abort(); setRecipientReport(null); }} onDownload={() => exportImages(recipientReport)} busy={!!imageProgress} progress={imageProgress} error={imageError} onCancel={() => exportController.current?.abort()} />
  </section>;
}
