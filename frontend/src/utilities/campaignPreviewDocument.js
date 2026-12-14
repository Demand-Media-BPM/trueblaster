import { previewDocument } from './templateContent';

// Never load TrueBlaster/SendGrid pixels while showing an on-screen campaign copy.
export function campaignPreviewDocument(html) {
  const document = new DOMParser().parseFromString(html || '', 'text/html');
  document.querySelectorAll('img').forEach(image => {
    if (image.hasAttribute('data-tb-tracking-pixel') || /track-pixel|trackingPixelUrl|\/wf\/open/i.test(image.getAttribute('src') || '') ||
        (Number(image.getAttribute('width')) === 1 && Number(image.getAttribute('height')) === 1)) image.remove();
  });
  document.querySelectorAll('script, iframe, object, embed, base, meta[http-equiv], link[rel="preload"], link[rel="prefetch"]').forEach(element => element.remove());
  return previewDocument(document.documentElement.outerHTML, '', false);
}
