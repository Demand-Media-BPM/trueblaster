import TestRecipientPicker from "./TestRecipientPicker";
import TestSendResults, { remainingTestUsers } from "./TestSendResults";
import React, { useState, useEffect, useRef } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Alert,
} from "@mui/material";
import axios from "axios";
import TemplateDropdown from "./TemplateDropdown";
import { API_URL, getErrorMessage } from "../utilities/api";

export default function TestMailDialog({ open, onClose }) {
  const [sender, setSender] = useState("");
  const [ready, setReady] = useState(false);
  const [checking, setChecking] = useState(true);
  const [recipients, setRecipients] = useState([]);
  const sendBusy = useRef(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [style, setStyle] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState([]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setChecking(true);
    setReady(false);
    setError("");
    setResults([]);
    setRecipients([]);
    setBody("");
    setStyle("");
    axios
      .get(API_URL + "/me", { signal: controller.signal })
      .then(({ data }) => {
        setSender(data.workspace.senderEmail || "");
        setReady(data.workspace.mailConfigured);
      })
      .catch((err) => {
        if (err.code !== "ERR_CANCELED") setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [open]);
  // The backend selects the workspace sender; the form supplies the test recipient and content.
  const send = async () => {
    if (sendBusy.current) return;
    if (!recipients.length || !subject.trim() || !body) {
      setError("Select saved test users, a subject, and an email template.");
      return;
    }
    sendBusy.current = true;
    setSending(true);
    setError("");
    setResults([]);
    try {
      const { data } = await axios.post(API_URL + "/api/campaign/send-test-mail", {
        testRecipientIds: recipients.map(user => user._id),
        subject,
        body,
        style,
      });
      setResults(data.results);
      setRecipients(remainingTestUsers(recipients, data.results));
    } catch (err) {
      setError(err.response ? getErrorMessage(err) : "Test send status could not be confirmed. Check recipient inboxes before retrying.");
    } finally {
      sendBusy.current = false;
      setSending(false);
    }
  };
  return (
    <Dialog open={open} onClose={sending ? undefined : onClose} fullWidth>
      <DialogTitle>Send test email</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error">{error}</Alert>}
        {!checking && !ready && !error && (
          <Alert severity="info">Email sending is not configured for this workspace.</Alert>
        )}
        <TestSendResults results={results} />
        <TextField
          label="Sender email"
          value={sender}
          fullWidth
          margin="normal"
          InputProps={{ readOnly: true }}
          helperText="Uses your workspace sender."
        />
        <TestRecipientPicker open={open} value={recipients} onChange={setRecipients} disabled={sending} />
        <TextField
          label="Subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          disabled={sending}
          fullWidth
          margin="normal"
        />
        <TemplateDropdown
          disabled={sending}
          onSelect={(template) => {
            setBody(template?.html || "");
            setStyle(template?.css || "");
          }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={sending}>
          Close
        </Button>
        <Button onClick={send} variant="contained" disabled={checking || !ready || sending || !recipients.length}>
          {sending ? "Sending..." : "Send test email"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
