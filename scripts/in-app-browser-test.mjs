import assert from 'node:assert/strict';
import inAppBrowser from '../electron/inAppBrowser.cjs';

const { isAllowedBrowserUrl, isAllowedBrowserPreviewUrl } = inAppBrowser;

assert.equal(isAllowedBrowserUrl('https://www.youtube.com/results?search_query=demo'), true);
assert.equal(isAllowedBrowserUrl('http://localhost:5174/'), true);
assert.equal(isAllowedBrowserUrl('https://www.wikipedia.org/wiki/Electron'), true);
assert.equal(isAllowedBrowserUrl('https://example.org/any/path?query=anything'), true);
assert.equal(isAllowedBrowserUrl('file:///C:/Windows/win.ini'), false);
assert.equal(isAllowedBrowserUrl('javascript:alert(1)'), false);
assert.equal(isAllowedBrowserUrl('https://user:pass@example.com'), false);

assert.equal(isAllowedBrowserPreviewUrl('http://localhost:5000/'), true);
assert.equal(isAllowedBrowserPreviewUrl('http://127.0.0.1:5173/path?mode=dev'), true);
assert.equal(isAllowedBrowserPreviewUrl('https://localhost:5000/'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://localhost/'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://localhost:0/'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://localhost:65536/'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://localhost.evil.invalid:5000/'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://192.168.1.10:5000/'), false);
assert.equal(isAllowedBrowserPreviewUrl('file:///C:/Windows/win.ini'), false);
assert.equal(isAllowedBrowserPreviewUrl('javascript:alert(1)'), false);
assert.equal(isAllowedBrowserPreviewUrl('http://user:pass@localhost:5000/'), false);

console.log('In-app browser tests passed.');
