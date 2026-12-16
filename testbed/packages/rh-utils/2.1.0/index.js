'use strict';
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const title = s => String(s).replace(/\b\w/g, c => c.toUpperCase());
module.exports = { slug, title };
