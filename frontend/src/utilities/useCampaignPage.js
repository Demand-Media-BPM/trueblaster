import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { API_URL, getErrorMessage } from "./api";

// Keep each page bounded; scrolling fetches only the remainder of a 15/20-row page.
export default function useCampaignPage({ search, visible, active }) {
  const [page, setPage] = useState(1), [pageSize, setSize] = useState(10);
  const [query, setQuery] = useState(search), [revision, setRevision] = useState(0);
  const [campaigns, setCampaigns] = useState([]), [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(true), [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState(""), [hasMore, setHasMore] = useState(false);
  const current = useRef(null), keyRef = useRef(""), rowsRef = useRef([]);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const changeSize = value => { setSize(value); setPage(1); };
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = setTimeout(() => { setPage(1); setQuery(search.trim()); }, 250);
    return () => clearTimeout(timer);
  }, [search, query]);

  useEffect(() => {
    const key = JSON.stringify([page, pageSize, query]);
    if (keyRef.current !== key) {
      keyRef.current = key; rowsRef.current = []; setCampaigns([]); setTotal(null); setHasMore(false); setListError(""); setLoading(true);
    }
    if (!visible || !active) return;
    const controller = new AbortController();
    let disposed = false, busy = false, snapshot = null, failed = false;
    const request = params => axios.get(API_URL + "/api/campaign/campaigns", {
      params: { page, pageSize, search: query, ...params }, signal: controller.signal,
    }).then(response => {
      if (!Array.isArray(response.data.items) || !Number.isInteger(response.data.total)) throw new Error("Unable to load campaigns. Please retry.");
      return response.data;
    });
    const apply = (data, rows) => {
      if (disposed) return;
      if (data.page !== page) { setPage(data.page); return; }
      snapshot = data; rowsRef.current = rows; setCampaigns(rows); setTotal(data.total); setHasMore(data.hasMore); setListError(""); failed = false;
    };
    const refreshPage = async () => {
      if (busy || disposed || document.visibilityState === "hidden") return;
      busy = true;
      try {
        const previousCount = rowsRef.current.length;
        let data = await request({ offset: 0 }), rows = data.items;
        if (data.page === page && previousCount > 10 && data.hasMore) {
          const next = await request({ offset: 10, anchor: data.anchor, after: data.nextCursor });
          rows = [...rows, ...next.items]; data = { ...next, total: data.total };
        }
        apply(data, rows);
      } catch (error) { if (!disposed && !controller.signal.aborted) { setListError(getErrorMessage(error)); failed = true; } }
      finally { busy = false; if (!disposed) setLoading(false); }
    };
    const more = async (retry = false) => {
      if (busy || disposed || !snapshot?.hasMore || (failed && !retry) || document.visibilityState === "hidden") return;
      busy = true; setLoadingMore(true);
      try {
        const data = await request({ offset: 10, anchor: snapshot.anchor, after: snapshot.nextCursor });
        const seen = new Set(rowsRef.current.map(row => row.campaignId || row.emailId));
        apply(data, [...rowsRef.current, ...data.items.filter(row => !seen.has(row.campaignId || row.emailId))]);
      } catch (error) { if (!disposed && !controller.signal.aborted) { setListError(getErrorMessage(error)); failed = true; } }
      finally { busy = false; if (!disposed) setLoadingMore(false); }
    };
    current.current = { more, refreshPage };
    refreshPage();
    const timer = setInterval(() => { if (!failed) refreshPage(); }, 5000);
    return () => { disposed = true; controller.abort(); clearInterval(timer); current.current = null; setLoadingMore(false); };
  }, [page, pageSize, query, visible, active, revision]);
  return { campaigns, total, page, pageSize, setPage, changeSize, loading, loadingMore, listError, hasMore, refresh,
    loadMore: useCallback(() => current.current?.more(), []),
    retry: () => { if (rowsRef.current.length && hasMore) current.current?.more(true); else refresh(); },
  };
}
