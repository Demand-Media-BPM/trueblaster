import useCampaignPage from "../utilities/useCampaignPage";
import { subscribeCampaignAnalytics } from "../utilities/campaignLive";
import PageHeader from "../component/PageHeader";
import { Search, Plus, Mail, Megaphone, MoreVertical, Download, ChevronLeft, ChevronRight, ChevronDown } from "lucide-react";
import CampaignAnalytics from "../component/CampaignAnalytics";
import { API_URL, getErrorMessage, formatDate, statusLabel } from "../utilities/api";
import { downloadCampaignCsv, downloadBulkCampaignReports } from "../utilities/downloads";
import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Box,
  Checkbox,
  CircularProgress,
  Pagination,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Typography,
  Menu,
  IconButton,
  MenuItem,
  Select,
  FormControl,
  InputLabel,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Alert,
  AlertTitle,
} from "@mui/material";
import axios from "axios";
import TemplateDropdown from "../component/TemplateDropdown";
import TestMailDialog from "../component/TestMailDialog";
import LinearProgress from "@mui/material/LinearProgress";
import { DateTimePicker } from "@mui/x-date-pickers/DateTimePicker";
import dayjs from "dayjs";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";

// Poll one campaign without overlapping requests or updating an unmounted component.
function CampaignProgress({ emailId, campaignStatus, visible, initialProgress }) {
  const [progress, setProgress] = React.useState(0);
  const [status, setStatus] = React.useState("Waiting...");

  React.useEffect(() => {
    if (initialProgress) {
      setProgress(initialProgress.total ? Math.round(initialProgress.processed / initialProgress.total * 100) : 0);
      setStatus(statusLabel(initialProgress.status) + ": " + initialProgress.sent + "/" + initialProgress.total + " accepted");
    }
  }, [initialProgress]);
  const hasInitialProgress = !!initialProgress;
  React.useEffect(() => {
    let disposed = false;
    let busy = false;
    let finished = false;
    const terminal = value => ["completed", "failed", "needs_review"].includes(value);
    if (!visible || (terminal(campaignStatus) && hasInitialProgress)) return;
    const poll = async () => {
      if (busy || finished || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const { data } = await axios.get(`${API_URL}/api/campaign/send-campaign-progress`, {
          params: { emailId },
        });
        if (!disposed) {
          finished = terminal(data.status) || terminal(campaignStatus);
          if (finished) clearInterval(interval);
          setProgress(data.total ? Math.round((data.processed / data.total) * 100) : 0);
          setStatus(`${statusLabel(data.status)}: ${data.sent}/${data.total} accepted`);
        }
      } catch (error) {
        if (!disposed) setStatus("Unable to load progress");
      } finally {
        busy = false;
      }
    };
    // Fetch final progress once, then stop polling after submission finishes.
    const interval = terminal(campaignStatus) ? undefined : setInterval(poll, 2000);
    poll();
    return () => {
      disposed = true;
      clearInterval(interval);
    };
  }, [emailId, campaignStatus, visible, hasInitialProgress]);

  return (
    <Box sx={{ width: "100%", mt: 1 }}>
      <LinearProgress variant="determinate" value={progress} />
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {status}
      </Typography>
    </Box>
  );
}

export default function Campaigns() {
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", updateVisibility);
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);
  const [selectedCampaigns, setSelectedCampaigns] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false), [bulkError, setBulkError] = useState(""), [bulkNotice, setBulkNotice] = useState("");
  const bulkController = useRef(null), bulkMounted = useRef(true);
  useEffect(() => { bulkMounted.current = true; return () => { bulkMounted.current = false; bulkController.current?.abort(); }; }, []);
  const [campaignSearch, setCampaignSearch] = useState("");
  const [error, setError] = useState("");
  const [mailReady, setMailReady] = useState(null);
  const [mailConfigurationMessage, setMailConfigurationMessage] = useState("");
  const actionGuard = useRef(false);
  const [actionMenu, setActionMenu] = useState(null), [deleteTarget, setDeleteTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false), [actionError, setActionError] = useState("");
  const [duplicateMode, setDuplicateMode] = useState(false), [draftWarning, setDraftWarning] = useState("");
  const [listOptions, setListOptions] = useState([]);
  const [open, setOpen] = useState(false);
  const [campaignName, setCampaignName] = useState("");
  const [selectedList, setSelectedList] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [style, setStyle] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [testOpen, setTestOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [analyticsView, setAnalyticsView] = useState("all");

  const [dialogData, setDialogData] = useState([]);
  const [campaignSummary, setCampaignSummary] = useState(null);
  const [selectedEmailId, setSelectedEmailId] = useState(null);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [scheduleTime, setScheduleTime] = useState(dayjs().add(5, "minute")); // Start with a future time so scheduling is valid.

  const BASE_URL = API_URL;

  const { campaigns, total, page, pageSize, setPage, changeSize, loading: listLoading, loadingMore,
    listError, hasMore, loadMore, retry, refresh: fetchCampaigns } = useCampaignPage({ search: campaignSearch, visible: pageVisible, active: !analyticsOpen });
  const loadSentinel = useRef(null);
  useEffect(() => {
    if (!hasMore || listError || loadingMore || !pageVisible || analyticsOpen || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) loadMore(); });
    if (loadSentinel.current) observer.observe(loadSentinel.current);
    return () => observer.disconnect();
  }, [hasMore, listError, loadingMore, loadMore, pageVisible, analyticsOpen]);

  const fetchLists = useCallback(async () => {
    try {
      const res = await axios.get(`${BASE_URL}/api/campaign/contact-lists`, {
        headers: { "ngrok-skip-browser-warning": "true" },
      });
      setListOptions(Array.isArray(res.data) ? res.data.sort() : []);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }, [BASE_URL]);

  useEffect(() => {
    const controller = new AbortController();
    axios
      .get(API_URL + "/me", { signal: controller.signal })
      .then(({ data }) => {
        setMailReady(data.workspace.campaignConfigured ?? data.workspace.mailConfigured);
        setMailConfigurationMessage(data.workspace.mailConfigurationMessage || "");
      })
      .catch((err) => {
        if (err.code !== "ERR_CANCELED") setError(getErrorMessage(err));
      });
    return () => controller.abort();
  }, []);

  // Queue immediate delivery or submit the selected future time to the backend worker.
  const sendCampaign = async (sendNow = false) => {
    if (!mailReady) {
      setError("Email sending is not configured for this workspace.");
      return;
    }
    if (!campaignName || !subject || !body || !selectedList) {
      setError("Enter a campaign name, subject, template, and contact list.");
      return;
    }
    if (!sendNow && (!scheduleTime?.isValid() || !scheduleTime.isAfter(dayjs()))) {
      setError("Choose a future date and time to schedule this campaign.");
      return;
    }

    try {
      setLoading(true);
      setError("");
      setStatusText("Preparing campaign...");

      const { data } = await axios.post(
        `${BASE_URL}/api/campaign/send-campaign`,
        {
          emailId: campaignName,
          subject,
          body,
          ...(selectedTemplateId ? { templateId: selectedTemplateId } : {}),
          style,
          listName: selectedList,
          redirectUrl,
          scheduleTime: !sendNow && scheduleTime ? scheduleTime.toISOString() : null,
        },
        { headers: { "ngrok-skip-browser-warning": "true" } }
      );

      setStatusText(data.message || "Campaign accepted for sending.");
      setLoading(false);
      setOpen(false);
      fetchCampaigns();
    } catch (err) {
      setLoading(false);
      setError(getErrorMessage(err));
    }
  };

  const openAnalytics = async (emailId) => {
    try {
      setSelectedEmailId(emailId);
      const [summaryRes, detailsRes] = await Promise.all([
        axios.get(`${BASE_URL}/api/campaign/campaign-analytics`, {
          params: { emailId, includeContent: true },
          headers: { "ngrok-skip-browser-warning": "true" },
        }),
        axios.get(`${BASE_URL}/api/campaign/campaign-details`, {
          params: { emailId },
          headers: { "ngrok-skip-browser-warning": "true" },
        }),
      ]);
      setAnalyticsView(summaryRes.data.reportView || (summaryRes.data.trackingSource === "first_party" ? "all" : "filtered"));
      setCampaignSummary(summaryRes.data);
      setDialogData(detailsRes.data);
      setAnalyticsOpen(true);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  };

  useEffect(() => { fetchLists(); }, [fetchLists]);

  useEffect(() => {
    if (!analyticsOpen || !selectedEmailId || !pageVisible) return;
    let disposed = false, busy = false, live = false, revision = 0;
    const controller = new AbortController();
    const applySnapshot = snapshot => {
      if (disposed || snapshot.summary.emailId !== selectedEmailId) return;
      setCampaignSummary(previous => ({ ...previous, ...snapshot.summary }));
      setDialogData(snapshot.details);
    };
    const fetchDetails = async () => {
      if (disposed || busy || document.visibilityState === "hidden") return;
      busy = true;
      const requestedRevision = ++revision;
      try {
        const params = { emailId: selectedEmailId, view: analyticsView };
        const [summaryRes, detailsRes] = await Promise.all([
          axios.get(BASE_URL + '/api/campaign/campaign-analytics', { params, signal: controller.signal }),
          axios.get(BASE_URL + '/api/campaign/campaign-details', { params, signal: controller.signal }),
        ]);
        if (requestedRevision === revision) applySnapshot({ summary: summaryRes.data, details: detailsRes.data });
      } catch (error) {
        if (!disposed && error.code !== 'ERR_CANCELED') setError(getErrorMessage(error));
      } finally { busy = false; }
    };
    fetchDetails();
    const url = BASE_URL + '/api/campaign/campaign-analytics?emailId=' + encodeURIComponent(selectedEmailId) + '&view=' + analyticsView;
    const stop = subscribeCampaignAnalytics(url, {
      onSnapshot: snapshot => { revision++; applySnapshot(snapshot); },
      onState: value => { if (!disposed) { live = value === 'live'; if (live) fetchDetails(); } },
    });
    const fallback = setInterval(() => { if (!live) fetchDetails(); }, 5000);
    const reconcile = setInterval(fetchDetails, 30000);
    window.addEventListener('focus', fetchDetails);
    window.addEventListener('online', fetchDetails);
    return () => {
      disposed = true; stop(); controller.abort(); clearInterval(fallback); clearInterval(reconcile);
      window.removeEventListener('focus', fetchDetails); window.removeEventListener('online', fetchDetails);
    };
  }, [analyticsOpen, selectedEmailId, analyticsView, BASE_URL, pageVisible]);

  const openCreate = () => {
    setSelectedTemplateId(""); setDuplicateMode(false); setDraftWarning(""); setError(""); setStatusText("");
    setCampaignName(""); setSubject(""); setBody(""); setStyle(""); setSelectedList(""); setRedirectUrl("");
    setScheduleTime(dayjs().add(5, "minute")); setOpen(true);
  };
  const duplicate = async campaign => {
    if (actionGuard.current) return;
    actionGuard.current = true; setActionBusy(true); setActionMenu(null); setActionError("");
    try {
      const [{ data }, lists] = await Promise.all([
        axios.get(BASE_URL + "/api/campaign/duplicate-campaign", { params: { emailId: campaign.emailId } }),
        axios.get(BASE_URL + "/api/campaign/contact-lists"),
      ]);
      setSelectedTemplateId(data.templateId || ""); setListOptions(lists.data); setCampaignName(data.emailId); setSubject(data.subject); setBody(data.html); setStyle(data.css);
      setRedirectUrl(data.redirectUrl); setSelectedList(lists.data.includes(data.listName) ? data.listName : "");
      setDraftWarning(data.warning || ""); setScheduleTime(null); setDuplicateMode(true);
      setError(""); setStatusText(""); setOpen(true);
    } catch (err) { setActionError(getErrorMessage(err)); }
    finally { actionGuard.current = false; setActionBusy(false); }
  };
  const confirmDelete = async () => {
    if (actionGuard.current || !deleteTarget) return;
    actionGuard.current = true; setActionBusy(true); setActionError("");
    try {
      await axios.delete(BASE_URL + "/api/campaign/campaign", { data: { emailId: deleteTarget.emailId } });
      fetchCampaigns();
      setSelectedCampaigns(previous => previous.filter(name => name !== deleteTarget.emailId));
      setDeleteTarget(null); setStatusText("Campaign permanently deleted.");
    } catch (err) { setActionError(getErrorMessage(err)); }
    finally { actionGuard.current = false; setActionBusy(false); }
  };

  const orderedCampaigns = campaigns;
  const visibleCampaigns = campaigns;
  const allMatchingSelected = visibleCampaigns.length > 0 && visibleCampaigns.every(campaign => selectedCampaigns.includes(campaign.emailId));
  const someMatchingSelected = visibleCampaigns.some(campaign => selectedCampaigns.includes(campaign.emailId));
  const exportSelected = async () => {
    if (bulkController.current || !selectedCampaigns.length || selectedCampaigns.length > 500) return;
    const controller = new AbortController(); bulkController.current = controller;
    setBulkBusy(true); setBulkError(""); setBulkNotice("");
    const ordered = orderedCampaigns.filter(campaign => selectedCampaigns.includes(campaign.emailId)).map(campaign => campaign.emailId);
    // Keep externally deleted selections in the request so missing reports cannot be silently skipped.
    const names = [...ordered, ...selectedCampaigns.filter(name => !ordered.includes(name))];
    try {
      await downloadBulkCampaignReports(names, { signal: controller.signal });
      if (bulkMounted.current) setBulkNotice("Excel report download started.");
    } catch (err) { if (bulkMounted.current && err.name !== "AbortError") setBulkError(err.message || "Unable to export reports."); }
    finally { bulkController.current = null; if (bulkMounted.current) setBulkBusy(false); }
  };

  if (analyticsOpen && campaignSummary) {
    return <CampaignAnalytics summary={campaignSummary} rows={dialogData} error={error} view={analyticsView}
      onClose={() => setAnalyticsOpen(false)}
      onExport={async () => {
        try { await downloadCampaignCsv(campaignSummary.emailId, analyticsView); }
        catch (error) { setError(getErrorMessage(error)); }
      }} />;
  }

  return (
    <Box className="page">
      {bulkError && <Alert severity="error" sx={{ mb:2 }}>{bulkError}</Alert>}
      {bulkNotice && <Alert severity="success" sx={{ mb:2 }}>{bulkNotice}</Alert>}
      {selectedCampaigns.length > 500 && <Alert severity="warning">Select at most 500 campaigns per export.</Alert>}
      {actionError && !deleteTarget && <Alert severity="error" sx={{ mb:2 }}>{actionError}</Alert>}
      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}
      {mailReady === false && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {mailConfigurationMessage || "Email sending is not configured for this workspace."}
        </Alert>
      )}
      {statusText && !open && (
        <Alert severity="info" sx={{ mb: 2 }}>
          {statusText}
        </Alert>
      )}
      <PageHeader title="Email campaigns" section="Marketing" description="Create meaningful messages. Keep an eye on every send." actions={<><Button variant="outlined" startIcon={<Download size={16} />} onClick={exportSelected} disabled={!selectedCampaigns.length || bulkBusy || selectedCampaigns.length > 500}>{bulkBusy ? "Preparing Excel..." : "Export reports (" + selectedCampaigns.length + ")"}</Button><Button variant="outlined" startIcon={<Mail size={16} />} onClick={() => setTestOpen(true)}>Send Test Mail</Button><Button variant="contained" startIcon={<Plus size={17} />} onClick={openCreate}>Create Campaign</Button></>} />

      {loading && (
        <Alert severity="info" sx={{ mb: 2 }}>
          <AlertTitle>Sending...</AlertTitle>
          {statusText}
        </Alert>
      )}

      <Menu anchorEl={actionMenu?.anchor} open={!!actionMenu} onClose={() => setActionMenu(null)}>
        <MenuItem onClick={() => duplicate(actionMenu.campaign)}>Duplicate</MenuItem>
        <MenuItem disabled={['running','needs_review'].includes(actionMenu?.campaign.status)} onClick={() => { setDeleteTarget(actionMenu.campaign); setActionMenu(null); setActionError(""); }} sx={{ color:'error.main' }}>Delete campaign</MenuItem>
      </Menu>
      <Dialog open={!!deleteTarget} onClose={actionBusy ? undefined : () => setDeleteTarget(null)} fullWidth maxWidth="sm" aria-labelledby="delete-campaign-title">
        <DialogTitle id="delete-campaign-title">Permanently delete campaign?</DialogTitle>
        <DialogContent>{actionError && <Alert severity="error">{actionError}</Alert>}<p><strong>{deleteTarget?.emailId}</strong></p><p>This permanently deletes the campaign, recipient sending records and analytics. This cannot be undone.</p><p>Contacts, contact lists, saved templates and suppression records stay intact. Minimal routing records keep old unsubscribe and button links working.</p></DialogContent>
        <DialogActions><Button disabled={actionBusy} onClick={() => setDeleteTarget(null)}>Cancel</Button><Button variant="contained" color="error" disabled={actionBusy} onClick={confirmDelete}>{actionBusy ? "Deleting..." : "Delete permanently"}</Button></DialogActions>
      </Dialog>
      <TestMailDialog open={testOpen} onClose={() => setTestOpen(false)} />

      <Dialog open={open} onClose={loading ? undefined : () => setOpen(false)} fullWidth>
        <DialogTitle>{duplicateMode ? "Duplicate campaign" : "Create New Campaign"}</DialogTitle>
        <DialogContent>
          {error && <Alert severity="error">{error}</Alert>}
          {draftWarning && <Alert severity="warning">{draftWarning}</Alert>}
          <p className="field-hint">Set up your audience and content, then send now or choose a time.</p>
          <h3 className="form-section-title"><span>1</span>Campaign &amp; audience</h3>
          <TextField
            fullWidth
            label="Campaign Name"
            value={campaignName}
            onChange={(e) => setCampaignName(e.target.value)}
            margin="normal"
          />
          <FormControl fullWidth margin="normal">
            <InputLabel id="receiver-list-label">Receiver List</InputLabel>
            <Select
              labelId="receiver-list-label"
              label="Receiver List"
              value={selectedList}
              onChange={(e) => { setSelectedList(e.target.value); setDraftWarning(""); }}
            >
              {listOptions.map((name) => (
                <MenuItem key={name} value={name}>
                  {name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <h3 className="form-section-title"><span>2</span>Message details</h3>
          <TextField
            fullWidth
            label="Subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            margin="normal"
          />
          <TextField
            fullWidth
            label="Redirect URL"
            helperText="Optional. Overrides all template button URLs. Leave blank to keep their own URLs. Other links and unsubscribe stay unchanged."
            value={redirectUrl}
            onChange={(e) => setRedirectUrl(e.target.value)}
            margin="normal"
          />

          <div className="template-field"><p className="field-hint">Email template</p>
            <TemplateDropdown
              value={selectedTemplateId}
              onMissing={() => setSelectedTemplateId("")}
              onSelect={(template) => {
                setSelectedTemplateId(template?._id || "");

                setBody(template?.html || "");
                setStyle(template?.css || "");
              }}
            />
          </div>

          <h3 className="form-section-title"><span>3</span>Delivery</h3>
          <LocalizationProvider dateAdapter={AdapterDayjs}>
            <FormControl fullWidth margin="normal">
              <DateTimePicker
                label="Schedule Time"
                value={scheduleTime}
                onChange={(newValue) => setScheduleTime(newValue)}
                slotProps={{ textField: { fullWidth: true } }}
              />
            </FormControl>
          </LocalizationProvider>


        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>

          {/* Send Now (force immediate send) */}
          <Button
            variant="contained"
            color="success"
            onClick={() => {
              setScheduleTime(null); // override scheduling
              sendCampaign(true);
            }}
            disabled={loading || mailReady !== true}
          >
            Send Now
          </Button>

          {/* Schedule (respects selected date/time) */}
          <Button variant="contained" onClick={() => sendCampaign(false)} disabled={loading || mailReady !== true}>
            Schedule
          </Button>
        </DialogActions>
      </Dialog>

      <div className="toolbar"><label className="search-control"><Search size={17} /><input aria-label="Search campaigns" maxLength={150} placeholder="Search campaigns..." value={campaignSearch} onChange={event => setCampaignSearch(event.target.value)} /></label><span className="toolbar-meta">{total === null ? "Loading campaigns" : total + (total === 1 ? " campaign" : " campaigns")} · {selectedCampaigns.length} selected</span>{selectedCampaigns.length > 0 && <Button disabled={bulkBusy} onClick={() => { setSelectedCampaigns([]); setBulkError(""); }}>Clear selection</Button>}</div>
      {listError && <Alert severity="error" action={<Button onClick={retry}>Retry</Button>}>{listError}</Alert>}
      {listLoading && !campaigns.length ? <Box sx={{ p: 4, textAlign: "center" }}><CircularProgress size={26} aria-label="Loading campaigns" /></Box> : !listError && total === 0 && !campaignSearch.trim() ? <div className="empty-state"><Megaphone size={34} /><h3>Your next connection starts here</h3><p>Create your first campaign, choose a contact list, and make it yours.</p></div> :
        <div className="surface" style={{ overflowX: "auto" }}><Table className="campaign-table" aria-label="Email campaigns"><TableHead><TableRow><TableCell padding="checkbox"><Checkbox inputProps={{ "aria-label":"Select loaded campaigns" }} checked={allMatchingSelected} indeterminate={someMatchingSelected && !allMatchingSelected} disabled={bulkBusy || !visibleCampaigns.length} onChange={event => setSelectedCampaigns(previous => event.target.checked ? [...new Set([...previous,...visibleCampaigns.map(campaign => campaign.emailId)])] : previous.filter(name => !visibleCampaigns.some(campaign => campaign.emailId === name)))} /></TableCell><TableCell>Campaign</TableCell><TableCell>Status</TableCell><TableCell align="right">Accepted</TableCell><TableCell align="right">Delivered</TableCell><TableCell align="right">Opens</TableCell><TableCell align="right">Clicks</TableCell><TableCell align="right">Bounces</TableCell><TableCell align="right">Report</TableCell><TableCell align="right">Actions</TableCell></TableRow></TableHead><TableBody>
        {visibleCampaigns.map(campaign => <TableRow key={campaign.emailId}>
          <TableCell padding="checkbox"><Checkbox inputProps={{ "aria-label":"Select campaign " + campaign.emailId }} checked={selectedCampaigns.includes(campaign.emailId)} disabled={bulkBusy} onChange={event => setSelectedCampaigns(previous => event.target.checked ? [...new Set([...previous,campaign.emailId])] : previous.filter(name => name !== campaign.emailId))} /></TableCell>
          <TableCell><span className="campaign-name">{campaign.emailId}</span><span className="campaign-date">Created {formatDate(campaign.lastActivity)}</span></TableCell>
          <TableCell><span className={"status-badge status-" + campaign.status}>{statusLabel(campaign.status)}</span><div className="campaign-progress"><CampaignProgress emailId={campaign.emailId} campaignStatus={campaign.status} visible={pageVisible} initialProgress={campaign.progress} /></div></TableCell>
          <TableCell align="right"><span className="metric-value">{campaign.totalSent ?? 0}</span></TableCell>
          <TableCell align="right">{campaign.deliveredCount ?? 0}</TableCell>
          <TableCell align="right">{campaign.totalOpens ?? 0}</TableCell><TableCell align="right">{campaign.totalClicks ?? 0}</TableCell>
          <TableCell align="right">{(campaign.hardBounceCount || 0) + (campaign.softBounceCount || 0)}</TableCell>
          <TableCell align="right"><Button variant="outlined" size="small" onClick={() => openAnalytics(campaign.emailId)}>View Details</Button></TableCell>
          <TableCell align="right"><IconButton aria-label={"Actions for " + campaign.emailId} aria-haspopup="menu" onClick={event => { setActionError(""); setActionMenu({ anchor:event.currentTarget, campaign }); }} disabled={actionBusy || bulkBusy}><MoreVertical size={19} /></IconButton></TableCell>
        </TableRow>)}
        {!campaigns.length && !listError && total !== null && <TableRow><TableCell colSpan={10}>No campaigns match your search.</TableCell></TableRow>}
        </TableBody></Table></div>}
      {hasMore && <Box ref={loadSentinel} className="campaign-load-more">
        {loadingMore ? <><CircularProgress size={18} aria-label="Loading more campaigns" /><span>Loading more campaigns...</span></> : <><span>{campaigns.length} loaded on this page</span><Button size="small" endIcon={<ChevronDown size={15} />} onClick={loadMore} disabled={!!listError}>Load remaining campaigns</Button></>}
      </Box>}
      <Box component="nav" aria-label="Campaign pagination" className="campaign-pagination">
        <div className="campaign-pagination-summary" aria-live="polite" aria-atomic="true">
          <span className="campaign-pagination-eyebrow">Campaigns</span>
          <Typography component="span" className="campaign-pagination-range">{total === null ? "Loading..." : total === 0 ? "0 campaigns" : ((page - 1) * pageSize + 1) + " - " + Math.min(page * pageSize, total) + " of " + total + " campaigns"}</Typography>
          {total > 0 && hasMore && <span className="campaign-pagination-hint">{campaigns.length} of {Math.min(pageSize, total - (page - 1) * pageSize)} on this page loaded</span>}
        </div>
        <div className="campaign-pagination-controls">
          <FormControl size="small" className="campaign-pagination-size"><InputLabel id="campaign-page-size-label">Campaigns per page</InputLabel><Select labelId="campaign-page-size-label" label="Campaigns per page" value={pageSize} onChange={event => changeSize(Number(event.target.value))}>{[5,10,15,20].map(size => <MenuItem key={size} value={size}>{size}</MenuItem>)}</Select></FormControl>
          <div className="campaign-pagination-navigation">
            <Button className="campaign-page-step" variant="outlined" startIcon={<ChevronLeft size={16} />} onClick={() => setPage(page - 1)} disabled={page === 1 || listLoading}>Previous</Button>
            <Pagination className="campaign-page-numbers" count={Math.max(1, Math.ceil((total || 0) / pageSize))} page={page} onChange={(_, value) => setPage(value)} disabled={listLoading || total === null || total === 0} hidePrevButton hideNextButton siblingCount={1} boundaryCount={1} shape="rounded" />
            <Button className="campaign-page-step" variant="outlined" endIcon={<ChevronRight size={16} />} onClick={() => setPage(page + 1)} disabled={total === null || page * pageSize >= total || listLoading}>Next</Button>
          </div>
        </div>
      </Box>


    </Box>
  );
}
