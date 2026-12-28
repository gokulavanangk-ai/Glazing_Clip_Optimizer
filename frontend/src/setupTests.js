// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';

const nodeCrypto = require('crypto');
const nodeUtil = require('util');

if (typeof global.TextEncoder === 'undefined') {
  global.TextEncoder = nodeUtil.TextEncoder;
}
if (typeof global.TextDecoder === 'undefined') {
  global.TextDecoder = nodeUtil.TextDecoder;
}
if (!global.crypto || !global.crypto.subtle) {
  Object.defineProperty(global, 'crypto', {
    value: nodeCrypto.webcrypto,
    configurable: true,
  });
}
