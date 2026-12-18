import { formatDate, statusLabel } from './api';

export function contactValue(value) {
  if (value === undefined || value === null) return 'NA';
  if (typeof value === 'string' && (!value.trim() || /^(?:n\/?a|unknown|\?)$/i.test(value.trim()))) return 'NA';
  return value;
}
export const contactDate = value => value && Number.isFinite(Date.parse(value)) ? formatDate(value) : 'NA';
export const contactEmail = row => contactValue(row.recipientId || row.recipient);
export function lastContactActivity(row) {
  return contactDate([row.sendAt, row.processedAt, row.lastDeliveryEventAt, row.lastOpen, row.lastClick, row.lastEngagementAt]
    .filter(value => value && Number.isFinite(Date.parse(value)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0]);
}

// The popup and PNG use the same values as the contact table. No new metadata is inferred.
export function contactReportGroups(row) {
  const field = (label, value) => ({ label, value: String(value) });
  return [
    { title: 'Delivery', fields: [
      field('Delivery status', contactValue(row.deliveryStatus || row.status) === 'NA' ? 'NA' : statusLabel(row.deliveryStatus || row.status)),
      field('Bounced', contactValue(row.bounceStatus) === 'NA' ? 'NA' : row.bounceStatus.charAt(0).toUpperCase() + row.bounceStatus.slice(1)),
      field('Unsubscribed', row.unsubscribe === true ? 'Yes' : row.unsubscribe === false ? 'No' : 'NA'),
      field('Sent at', contactDate(row.sendAt)),
    ] },
    { title: 'Engagement', fields: [
      field('Open count', contactValue(row.totalOpen)), field('Click count', contactValue(row.totalClick)),
      field('Last opened', contactDate(row.lastOpen)), field('Last clicked', contactDate(row.lastClick)),
      field('Last activity', lastContactActivity(row)),
    ] },
    { title: 'Location', fields: [
      field('IP', contactValue(row.ip)), field('Country', contactValue(row.country)),
      field('City', contactValue(row.city)), field('Region', contactValue(row.region)),
    ] },
    { title: 'Device', fields: [
      field('Device', contactValue(row.device)), field('Browser', contactValue(row.browser)), field('OS', contactValue(row.os)),
    ] },
  ];
}

export const reportViewLabel = view => view === 'filtered' ? 'Filtered estimates' : 'All recorded';
export function createContactReport({ campaign, rows, view = 'all', filterLabel = 'All recipients', search = '', kind = 'contacts' }, capturedAt = new Date().toISOString()) {
  return Object.freeze({
    campaignName: String(campaign.emailId || 'Campaign'), view, filterLabel, search, kind, capturedAt,
    // Freeze a snapshot so live updates cannot change values between exported pages.
    rows: Object.freeze(rows.map(row => Object.freeze({ ...row }))),
  });
}
