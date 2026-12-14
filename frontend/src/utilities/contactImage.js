import { contactEmail, contactReportGroups, reportViewLabel } from './contactReport';

export const CONTACTS_PER_IMAGE = 4;
const WIDTH = 1200, MARGIN = 40, GAP = 24;
const ink = '#22332d', muted = '#6f7e73', border = '#dde5da', green = '#176448';
const font = (context, size, bold = false) => { context.font = `${bold ? '600' : '400'} ${size}px Arial, sans-serif`; };

// Split long email addresses/IPv6 strings as well as ordinary sentences without truncating data.
export function wrapImageText(context, value, maxWidth) {
  const output = [];
  for (const paragraph of String(value).split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (line && context.measureText(line + ' ' + word).width <= maxWidth) { line += ' ' + word; continue; }
      if (line) { output.push(line); line = ''; }
      for (const character of Array.from(word)) {
        if (line && context.measureText(line + character).width > maxWidth) { output.push(line); line = ''; }
        line += character;
      }
    }
    output.push(line);
  }
  return output.length ? output : [''];
}
function drawLines(context, lines, x, y, lineHeight) {
  lines.forEach((line, index) => context.fillText(line, x, y + index * lineHeight));
}
function roundedBox(context, x, y, width, height, radius = 14) {
  context.beginPath(); context.moveTo(x + radius, y); context.lineTo(x + width - radius, y);
  context.quadraticCurveTo(x + width, y, x + width, y + radius); context.lineTo(x + width, y + height - radius);
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height); context.lineTo(x + radius, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - radius); context.lineTo(x, y + radius);
  context.quadraticCurveTo(x, y, x + radius, y); context.closePath();
  context.fillStyle = '#fff'; context.fill(); context.strokeStyle = border; context.lineWidth = 1; context.stroke();
}
function header(context, report, draw) {
  let y = MARGIN;
  const text = (value, size, color, bold, spacing) => {
    font(context, size, bold); const lines = wrapImageText(context, value, WIDTH - 2 * MARGIN);
    if (draw) { context.fillStyle = color; drawLines(context, lines, MARGIN, y, size + 8); }
    y += lines.length * (size + 8) + spacing;
  };
  text('TRUEBLASTER  /  ' + (report.kind === 'recipient' ? 'RECIPIENT REPORT' : 'CONTACT REPORT'), 15, green, true, 10);
  text(report.campaignName, 28, ink, true, 8);
  const contextLabel = [reportViewLabel(report.view), report.kind === 'recipient' ? '1 recipient' : `${report.rows.length} recipients`,
    report.kind !== 'recipient' && report.filterLabel, report.search && `Search: ${report.search}`].filter(Boolean).join('  |  ');
  text(contextLabel, 15, muted, false, 3);
  text('Captured ' + new Date(report.capturedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }), 14, muted, false, 12);
  if (draw) {
    context.strokeStyle = border; context.beginPath(); context.moveTo(MARGIN, y); context.lineTo(WIDTH - MARGIN, y); context.stroke();
  }
  return y + 24;
}
function cardLayout(context, row, width, index) {
  const inner = width - 48, half = (inner - 20) / 2;
  font(context, 20, true); const email = wrapImageText(context, contactEmail(row), inner);
  let y = 24 + 20 + email.length * 27 + 20;
  const groups = contactReportGroups(row).map(group => {
    const top = y; y += 28;
    const fields = [];
    for (let offset = 0; offset < group.fields.length; offset += 2) {
      const fieldTop = y;
      const pair = group.fields.slice(offset, offset + 2).map((field, column) => {
        font(context, 17); return { ...field, lines: wrapImageText(context, field.value, half), x: 24 + column * (half + 20), y: fieldTop };
      });
      y += 20 + Math.max(...pair.map(field => field.lines.length)) * 23 + 15;
      fields.push(...pair);
    }
    y += 12;
    return { title: group.title, top, fields };
  });
  return { email, groups, height: y + 10, index };
}
function drawCard(context, card, x, y, width) {
  roundedBox(context, x, y, width, card.height);
  font(context, 12, true); context.fillStyle = muted; context.fillText('RECIPIENT ' + (card.index + 1), x + 24, y + 24);
  font(context, 20, true); context.fillStyle = ink; drawLines(context, card.email, x + 24, y + 44, 27);
  for (const group of card.groups) {
    font(context, 14, true); context.fillStyle = green; context.fillText(group.title, x + 24, y + group.top);
    for (const field of group.fields) {
      font(context, 12); context.fillStyle = muted; context.fillText(field.label, x + field.x, y + field.y);
      font(context, 17); context.fillStyle = ink; drawLines(context, field.lines, x + field.x, y + field.y + 20, 23);
    }
  }
}

// This draws only report data. No sidebar, dialog buttons, remote images or HTML are captured.
export function renderContactImagePage(report, pageRows, pageIndex = 0, pages = 1) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Your browser cannot create report images.');
  const columns = pageRows.length === 1 ? 1 : 2;
  const cardWidth = (WIDTH - 2 * MARGIN - GAP * (columns - 1)) / columns;
  const top = header(context, report, false);
  const cards = pageRows.map((row, index) => cardLayout(context, row, cardWidth, pageIndex * CONTACTS_PER_IMAGE + index));
  let bottom = top;
  const positioned = cards.map((card, index) => {
    if (index % columns === 0 && index) bottom += Math.max(...cards.slice(index - columns, index).map(item => item.height)) + GAP;
    return { card, x: MARGIN + (index % columns) * (cardWidth + GAP), y: bottom };
  });
  const height = Math.max(top, ...positioned.map(item => item.y + item.card.height)) + 76;
  const scale = Math.min(2, 8192 / height, Math.sqrt(16000000 / (WIDTH * height)));
  if (scale < 1) throw new Error('This report contains too much text for one image. Use a smaller selection or CSV.');
  canvas.width = Math.ceil(WIDTH * scale); canvas.height = Math.ceil(height * scale);
  context.scale(scale, scale); context.textBaseline = 'top';
  context.fillStyle = '#f6f8f3'; context.fillRect(0, 0, WIDTH, height);
  header(context, report, true);
  positioned.forEach(({ card, x, y }) => drawCard(context, card, x, y, cardWidth));
  font(context, 13); context.fillStyle = muted;
  context.fillText(`TrueBlaster  |  ${reportViewLabel(report.view)}  |  Page ${pageIndex + 1} of ${pages}`, MARGIN, height - 38);
  return canvas;
}
const aborted = signal => { if (signal?.aborted) { const error = new Error('Image export cancelled.'); error.name = 'AbortError'; throw error; } };
const pngBlob = canvas => new Promise((resolve, reject) => {
  if (!canvas.toBlob) return reject(new Error('PNG export is not supported by this browser.'));
  canvas.toBlob(blob => blob?.size ? resolve(blob) : reject(new Error('Unable to create the report image. Try a smaller selection.')), 'image/png');
});
function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  try { link.href = url; link.download = fileName; document.body.appendChild(link); link.click(); }
  finally { link.remove(); const revoke = URL.revokeObjectURL.bind(URL); setTimeout(() => revoke(url), 1000); }
}
const safeName = value => String(value).replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'report';

export async function downloadContactImages(report, { signal, onProgress = () => {} } = {}) {
  if (!report.rows.length) throw new Error('There are no recipients to export.');
  aborted(signal);
  const pages = Math.ceil(report.rows.length / CONTACTS_PER_IMAGE);
  const name = 'trueblaster_' + safeName(report.campaignName) + (report.kind === 'recipient' ? '_' + safeName(contactEmail(report.rows[0])) : '_contacts') + '_' + report.capturedAt.replace(/[^0-9TZ]/g, '');
  let zip;
  if (pages > 1) { const module = await import(/* webpackChunkName: "contact-report-zip" */ 'jszip'); const JSZip = module.default || module; zip = new JSZip(); }
  for (let index = 0; index < pages; index++) {
    aborted(signal); onProgress({ phase: 'image', page: index + 1, pages });
    const canvas = renderContactImagePage(report, report.rows.slice(index * CONTACTS_PER_IMAGE, (index + 1) * CONTACTS_PER_IMAGE), index, pages);
    let blob;
    try { blob = await pngBlob(canvas); } finally { canvas.width = 0; canvas.height = 0; }
    aborted(signal);
    if (!zip) { saveBlob(blob, name + '.png'); return { pages, format: 'PNG' }; }
    zip.file('page-' + String(index + 1).padStart(4, '0') + '.png', blob, { date: new Date(report.capturedAt) });
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  onProgress({ phase: 'zip', page: pages, pages });
  // JSZip packaging finishes asynchronously; cancellation still prevents any download.
  const archive = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
  aborted(signal); saveBlob(archive, name + '.zip');
  return { pages, format: 'ZIP' };
}
