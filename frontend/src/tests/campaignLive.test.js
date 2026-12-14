import { subscribeCampaignAnalytics } from '../utilities/campaignLive';
jest.mock('../utilities/apiAuth', () => ({ authFetch: jest.fn() }));
const { TextEncoder, TextDecoder } = require('util');
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

function channel() {
  const queue = []; let waiting;
  const deliver = part => { if (waiting) { const resolve = waiting; waiting = undefined; resolve(part); } else queue.push(part); };
  const reader = {
    read: jest.fn(() => queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => { waiting = resolve; })),
    cancel: jest.fn(async () => { if (waiting) { waiting({ done: true }); waiting = undefined; } }),
  };
  return { reader, response: { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } },
    push: text => deliver({ value: new TextEncoder().encode(text), done: false }), end: () => deliver({ done: true }) };
}
beforeEach(() => { global.TextDecoder = TextDecoder; jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('split frames and duplicate event IDs replace authoritative counts without double updates', async () => {
  const stream = channel(), snapshots = jest.fn(), states = jest.fn();
  const fetcher = jest.fn().mockResolvedValue(stream.response);
  const stop = subscribeCampaignAnalytics('http://localhost:5000/api/campaign/campaign-analytics?emailId=Fixture', { onSnapshot: snapshots, onState: states }, fetcher);
  await flush();
  const frame = 'id: revision-one\nevent: analytics\ndata: {"summary":{"totalOpens":2},"details":[]}\n\n';
  stream.push(frame.slice(0, 25)); stream.push(frame.slice(25)); stream.push(frame); await flush();
  expect(snapshots).toHaveBeenCalledTimes(1); expect(snapshots.mock.calls[0][0].summary.totalOpens).toBe(2);
  expect(fetcher.mock.calls[0][1].headers).toEqual({ Accept: 'text/event-stream' });
  expect(fetcher.mock.calls[0][0]).not.toContain('token='); expect(states).toHaveBeenCalledWith('live');
  stop(); await flush(); expect(stream.reader.cancel).toHaveBeenCalled();
});

test('dropped streams reconnect and accept a fresh current snapshot', async () => {
  const first = channel(), second = channel(), snapshots = jest.fn(), states = jest.fn();
  const fetcher = jest.fn().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response);
  const stop = subscribeCampaignAnalytics('/report', { onSnapshot: snapshots, onState: states }, fetcher);
  await flush(); first.end(); await flush();
  expect(states).toHaveBeenCalledWith('reconnecting');
  jest.advanceTimersByTime(1000); await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
  second.push('id: current\nevent: analytics\ndata: {"summary":{"totalClicks":7},"details":[]}\n\n'); await flush();
  expect(snapshots.mock.calls[0][0].summary.totalClicks).toBe(7);
  stop(); await flush(); jest.advanceTimersByTime(60000); expect(fetcher).toHaveBeenCalledTimes(2);
});

test('unavailable streaming falls back and a silent connection is aborted for reconnect', async () => {
  const states = jest.fn();
  const stop = subscribeCampaignAnalytics('/report', { onSnapshot: jest.fn(), onState: states }, jest.fn().mockResolvedValue({ ok: true, headers: { get: () => 'text/event-stream' } }));
  await flush(); expect(states).toHaveBeenCalledWith('polling'); stop();
  const stream = channel(), fetcher = jest.fn().mockResolvedValue(stream.response);
  const stopLive = subscribeCampaignAnalytics('/report', { onSnapshot: jest.fn(), onState: jest.fn() }, fetcher);
  await flush(); jest.advanceTimersByTime(35000);
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  stopLive(); await flush();
});
