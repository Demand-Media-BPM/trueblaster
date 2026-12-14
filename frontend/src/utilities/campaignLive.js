import { authFetch } from './apiAuth';

// Fetch-based SSE keeps bearer tokens in headers, not URLs. Snapshots replace counts.
export function subscribeCampaignAnalytics(url, { onSnapshot, onState }, fetcher = authFetch) {
  let stopped = false, controller, reader, retryTimer, watchdog, failures = 0, lastId = '';
  const state = value => { if (!stopped) onState(value); };
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => controller?.abort(), 35000);
  };
  const connect = async () => {
    if (stopped) return;
    controller = new AbortController();
    state(failures ? 'reconnecting' : 'connecting');
    let polling = false;
    try {
      armWatchdog();
      const response = await fetcher(url, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
      if (!response.ok) throw new Error('Live connection unavailable');
      if (!response.body?.getReader || typeof TextDecoder === 'undefined' || !response.headers.get('content-type')?.includes('text/event-stream')) {
        polling = true;
        throw new Error('Streaming unavailable');
      }
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      failures = 0;
      state('live'); // The page reconciles with an authenticated GET on every connection.
      while (!stopped) {
        const { done, value } = await reader.read();
        if (done) break;
        armWatchdog();
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > 64 * 1024 * 1024) throw new Error('Live frame too large');
        let boundary;
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          let event = 'message', id = '', data = [];
          for (const line of frame.split(/\r?\n/)) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            if (line.startsWith('id:')) id = line.slice(3).trim();
            if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
          }
          if (event === 'auth-expired' || event === 'reconnect') throw new Error('Reconnect requested');
          if (event !== 'analytics' || !data.length || (id && id === lastId)) continue;
          let snapshot;
          try { snapshot = JSON.parse(data.join('\n')); } catch { continue; }
          if (!snapshot.summary || !Array.isArray(snapshot.details)) continue;
          if (id) lastId = id;
          if (!stopped) onSnapshot(snapshot);
        }
      }
    } catch {
      // The owning page continues periodic authenticated polling during interruption.
    } finally {
      clearTimeout(watchdog);
      if (reader) { await reader.cancel().catch(() => {}); reader = undefined; }
      if (!stopped) {
        failures++;
        state(polling ? 'polling' : 'reconnecting');
        retryTimer = setTimeout(connect, polling ? 10000 : Math.min(1000 * (2 ** Math.min(failures - 1, 4)), 10000));
      }
    }
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retryTimer); clearTimeout(watchdog);
    controller?.abort();
    reader?.cancel().catch(() => {});
  };
}
