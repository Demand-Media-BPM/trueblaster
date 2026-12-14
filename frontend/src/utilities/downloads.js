import { API_URL } from "./api";
import { authFetch } from "./apiAuth";

// Check the authenticated response before turning it into a downloadable CSV file.
export async function downloadCampaignCsv(emailId, view) {
  const response = await authFetch(
    API_URL + "/api/campaign/campaign-csv?emailId=" + encodeURIComponent(emailId) + (view ? "&view=" + encodeURIComponent(view) : "")
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || "Unable to download this campaign.");
  }
  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = String(emailId).replace(/[^a-z0-9_-]/gi, "_") + "_data.csv";
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    window.URL.revokeObjectURL(url);
  }
}

// A single authenticated request returns the complete workbook or a clear API error.
export async function downloadBulkCampaignReports(emailIds, { signal } = {}) {
  const response = await authFetch(API_URL + "/api/campaign/bulk-report", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emailIds }), signal,
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || "Unable to export the selected campaigns.");
  }
  if (!response.headers.get("Content-Type")?.includes("spreadsheetml.sheet")) throw new Error("The server did not return an Excel report. Please try again.");
  const blob = await response.blob();
  if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
  if (!blob.size) throw new Error("The Excel report is empty. Please try again.");
  const filename = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/i)?.[1] || "trueblaster_reports.xlsx";
  const url = window.URL.createObjectURL(blob), link = document.createElement("a");
  try {
    link.href = url; link.download = filename.replace(/[\\/:*?"<>|]/g,"_"); document.body.appendChild(link); link.click();
  } finally {
    link.remove(); const revoke = window.URL.revokeObjectURL.bind(window.URL); setTimeout(() => revoke(url),1000);
  }
}
