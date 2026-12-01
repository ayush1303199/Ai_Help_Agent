function isAllowedBrowserUrl(targetUrl) {
  if (typeof targetUrl !== 'string') return false;

  try {
    const parsedUrl = new URL(targetUrl);
    return (
      (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') &&
      Boolean(parsedUrl.hostname) &&
      !parsedUrl.username &&
      !parsedUrl.password
    );
  } catch {
    return false;
  }
}

function isAllowedBrowserPreviewUrl(targetUrl) {
  if (typeof targetUrl !== 'string' || targetUrl !== targetUrl.trim()) return false;

  try {
    const parsedUrl = new URL(targetUrl);
    const port = Number(parsedUrl.port);
    return (
      parsedUrl.protocol === 'http:' &&
      (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1') &&
      parsedUrl.port !== '' &&
      Number.isInteger(port) &&
      port >= 1 &&
      port <= 65535 &&
      !parsedUrl.username &&
      !parsedUrl.password
    );
  } catch {
    return false;
  }
}

module.exports = {
  isAllowedBrowserUrl,
  isAllowedBrowserPreviewUrl,
};
