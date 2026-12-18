import React, { useEffect, useState } from "react";
import axios from "axios";
import { API_URL, getErrorMessage } from "../utilities/api";

const TemplateDropdown = ({ onSelect, disabled = false, value, onMissing }) => {
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    axios.get(API_URL + "/api/preview", { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setTemplates(Array.isArray(data) ? data : []); })
      .catch(err => { if (!controller.signal.aborted) setError(getErrorMessage(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!loading && !error && value && !templates.some(template => template._id === value)) onMissing?.();
  }, [loading, error, templates, value, onMissing]);

  return <>
    <select className="template-select" aria-label="Email template" disabled={disabled || loading}
      {...(value === undefined ? { defaultValue: "" } : { value: templates.some(template => template._id === value) ? value : "" })}
      onChange={event => onSelect(templates.find(template => template._id === event.target.value))}>
      <option value="">{loading ? "Loading templates..." : "Select template"}</option>
      {templates.map(template => <option key={template._id} value={template._id}>{template.name}</option>)}
    </select>
    {error && <p role="alert">{error}</p>}
  </>;
};
export default TemplateDropdown;
