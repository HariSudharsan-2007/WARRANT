'use strict';
const button = label => `<button class="acme">${String(label).replace(/[<>&]/g, '')}</button>`;
module.exports = { button };
