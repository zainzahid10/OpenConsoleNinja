'use strict';
// Logpoint messages use VS Code's own syntax: "total is {total}".
const vm = require('vm');

// -> code that gives an array: plain strings, and values as [value].
function toCode(message) {
  const parts = [];
  const re = /\{((?:[^{}]|\{[^{}]*\})*)\}/g;
  let last = 0;
  for (let m; (m = re.exec(message)); last = re.lastIndex) {
    if (m.index > last) parts.push(JSON.stringify(message.slice(last, m.index)));
    if (!m[1].trim()) continue;
    new vm.Script(`async () => [(${m[1]}\n)]`); // throws when it is not valid code
    parts.push(`[(${m[1]}\n)]`);
  }
  if (last < message.length) parts.push(JSON.stringify(message.slice(last)));
  return `[${parts.join(',')}]`;
}

module.exports = { toCode };
