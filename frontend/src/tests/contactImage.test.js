import JSZip from 'jszip';
import { createContactReport, contactReportGroups, contactEmail } from '../utilities/contactReport';
import { renderContactImagePage, wrapImageText, downloadContactImages } from '../utilities/contactImage';

const mockZipFile = jest.fn();
const mockZipGenerate = jest.fn(async (options, update) => { update?.({ percent: 100 }); return new Blob(['ZIP'], { type: 'application/zip' }); });
jest.mock('jszip', () => ({ __esModule: true, default: jest.fn().mockImplementation(() => ({ file: mockZipFile, generateAsync: mockZipGenerate })) }));
const capturedAt = '2026-12-03T10:30:00.000Z';
const row = { recipient: 'person@example.com', deliveryStatus: 'delivered', totalOpen: 0, totalClick: 2, unsubscribe: false, ip: '2401:4900:c0d2:a39c:418:2a19:4f3c:1145', city: 'Pune', region: 'Maharashtra', country: 'IN', device: 'mobile', browser: 'Chrome', os: 'Android' };
const snapshot = (rows = [row], extra = {}) => createContactReport({ campaign: { emailId: 'Client / campaign' }, rows, view: 'filtered', ...extra }, capturedAt);
let context, click;
beforeEach(() => {
  JSZip.mockImplementation(() => ({ file: mockZipFile, generateAsync: mockZipGenerate }));
  mockZipGenerate.mockImplementation(async () => new Blob(['ZIP'], { type: 'application/zip' }));
  context = Object.fromEntries(['beginPath','moveTo','lineTo','quadraticCurveTo','closePath','fill','stroke','fillRect','fillText','scale'].map(key => [key,jest.fn()]));
  context.measureText = text => ({ width: Array.from(String(text)).length * 9 });
  jest.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(context);
  jest.spyOn(HTMLCanvasElement.prototype,'toBlob').mockImplementation(callback => callback(new Blob(['PNG'],{type:'image/png'})));
  URL.createObjectURL = jest.fn(()=>'blob:report'); URL.revokeObjectURL = jest.fn();
  click = jest.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
  mockZipFile.mockClear(); mockZipGenerate.mockClear();
});
afterEach(() => { jest.restoreAllMocks(); });

test('report fields preserve NA, zero counts and No and are frozen against live updates', () => {
  const source={recipient:'zero@example.com',totalOpen:0,unsubscribe:false};const report=snapshot([source]);
  source.totalOpen=99;
  const fields=contactReportGroups(report.rows[0]).flatMap(group=>group.fields);
  expect(fields.find(field=>field.label==='Open count').value).toBe('0');
  expect(fields.find(field=>field.label==='Unsubscribed').value).toBe('No');
  expect(fields.find(field=>field.label==='IP').value).toBe('NA');
  expect(report.capturedAt).toBe(capturedAt);expect(report.view).toBe('filtered');
});

test('long email addresses and IPv6 values wrap completely rather than being cropped', () => {
  const value='long-address'.repeat(12)+'@example.com';
  expect(wrapImageText(context,value,160).join('')).toBe(value);
  expect(wrapImageText(context,row.ip,120).join('')).toBe(row.ip);
  const report=snapshot([{...row,recipient:value,city:'Long city name '.repeat(15)}]);
  const canvas=renderContactImagePage(report,report.rows);
  const scale=context.scale.mock.calls[0][0];
  expect(canvas.width).toBeGreaterThanOrEqual(1200);
  for(const [,x,y]of context.fillText.mock.calls){expect(x).toBeGreaterThanOrEqual(0);expect(y).toBeLessThan(canvas.height/scale);}
  expect(context.fillText.mock.calls.some(([text])=>text==='Open count')).toBe(true);
});

test('one recipient downloads a PNG with campaign metadata and a safe filename', async () => {
  const report=snapshot([row],{kind:'recipient'});
  const result=await downloadContactImages(report);
  expect(result).toEqual({pages:1,format:'PNG'});
  expect(URL.createObjectURL.mock.calls[0][0].type).toBe('image/png');
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.instances[0].download).toMatch(/^trueblaster_Client_campaign_person_example_com_.*\.png$/);
  expect(context.fillText.mock.calls.some(([text])=>text.includes('Filtered estimates'))).toBe(true);
  expect(contactEmail(report.rows[0])).toBe(row.recipient);
});

test('multi-page contact reports are packaged as ordered PNGs in one ZIP download', async () => {
  const rows=Array.from({length:9},(_,i)=>({...row,recipient:'person'+i+'@example.com'}));
  const progress=jest.fn();const result=await downloadContactImages(snapshot(rows),{onProgress:progress});
  expect(result).toEqual({pages:3,format:'ZIP'});
  expect(mockZipFile.mock.calls.map(call=>call[0])).toEqual(['page-0001.png','page-0002.png','page-0003.png']);
  expect(mockZipFile.mock.calls.every(call=>call[1].type==='image/png')).toBe(true);
  expect(mockZipGenerate.mock.calls[0][0]).toMatchObject({type:'blob',compression:'STORE'});
  expect(click).toHaveBeenCalledTimes(1);expect(click.mock.instances[0].download).toMatch(/\.zip$/);
  expect(progress).toHaveBeenCalledWith({phase:'image',page:3,pages:3});
});

test('empty, cancelled and failed canvas exports do not download misleading files', async () => {
  await expect(downloadContactImages(snapshot([]))).rejects.toThrow('no recipients');
  const controller=new AbortController();controller.abort();
  await expect(downloadContactImages(snapshot(),{signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
  HTMLCanvasElement.prototype.toBlob.mockImplementation(callback=>callback(null));
  await expect(downloadContactImages(snapshot())).rejects.toThrow('Unable to create');
  expect(click).not.toHaveBeenCalled();
});

test('cancelling during archive packaging never starts a download', async () => {
  const controller=new AbortController();
  mockZipGenerate.mockImplementationOnce(async()=>{controller.abort();return new Blob(['ZIP'],{type:'application/zip'});});
  const rows=Array.from({length:5},(_,index)=>({...row,recipient:'archive'+index+'@example.com'}));
  await expect(downloadContactImages(snapshot(rows),{signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
  expect(click).not.toHaveBeenCalled();
});
