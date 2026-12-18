const { readFileSync } = require('node:fs')
const { imageSize } = require('image-size')

// Metro 0.83.3 expects a synchronous function for both paths and buffers. Image-size 2 accepts only bytes.
module.exports = input => imageSize(typeof input === 'string' ? readFileSync(input) : input)
